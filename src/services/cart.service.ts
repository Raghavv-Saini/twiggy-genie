import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { getPool } from '../db/pool.js';
import { AppError } from '../contracts/errors.js';
import {
  MAX_CART_ITEM_QUANTITY,
  addToCartInputSchema,
  removeFromCartInputSchema,
  updateCartItemInputSchema,
} from '../contracts/schemas.js';
import type {
  CartData,
  CartItemView,
  CartView,
  City,
  NullableCartData,
  UserRow,
  VegType,
} from '../contracts/types.js';
import {
  cartEtaMinutes,
  haversineKm,
  resolveUserCoordinates,
  travelMinutes,
} from '../domain/eta.js';
import { assertDishAllowed } from '../domain/guardrails.js';

type Queryable = Pick<PoolClient, 'query'>;

function parseInput<T>(schema: z.ZodType<T>, rawInput: unknown): T {
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new AppError(
      'INVALID_ARGUMENTS',
      first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input arguments.',
      {
        field: first?.path.join('.') || undefined,
        reason: first?.message || 'validation_failed',
        expected: first?.code,
      },
    );
  }
  return parsed.data;
}

async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface CartRowWithRestaurant {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  lat: number | string;
  lng: number | string;
}

interface CartItemDbRow {
  dish_id: string;
  name: string;
  quantity: number | string;
  unit_price: number | string;
  prep_minutes: number | string;
}

async function loadCartView(
  db: Queryable,
  user: UserRow,
): Promise<CartView | null> {
  const cartRes = await db.query<CartRowWithRestaurant>(
    `
      SELECT
        c.id,
        c.restaurant_id,
        r.name AS restaurant_name,
        r.lat,
        r.lng
      FROM carts c
      INNER JOIN restaurants r ON r.id = c.restaurant_id
      WHERE c.user_id = $1
    `,
    [user.id],
  );

  const cartRow = cartRes.rows[0];
  if (cartRow === undefined) {
    return null;
  }

  const itemsRes = await db.query<CartItemDbRow>(
    `
      SELECT
        ci.dish_id,
        d.name,
        ci.quantity,
        ci.unit_price,
        d.prep_minutes
      FROM cart_items ci
      INNER JOIN dishes d ON d.id = ci.dish_id
      WHERE ci.cart_id = $1
      ORDER BY d.name ASC, ci.dish_id ASC
    `,
    [cartRow.id],
  );

  if (itemsRes.rows.length === 0) {
    return null;
  }

  let totalPrice = 0;
  const prepMinutesList: number[] = [];
  const items: CartItemView[] = itemsRes.rows.map((row) => {
    const quantity = Number(row.quantity);
    const unitPrice = Number(row.unit_price);
    const lineTotal = quantity * unitPrice;
    totalPrice += lineTotal;
    prepMinutesList.push(Number(row.prep_minutes));

    return {
      dish_id: row.dish_id,
      name: row.name,
      quantity,
      unit_price: unitPrice,
      line_total: lineTotal,
    };
  });

  const userCoords = resolveUserCoordinates(user);
  const distanceKm = haversineKm(userCoords, {
    lat: Number(cartRow.lat),
    lng: Number(cartRow.lng),
  });
  const travelMins = travelMinutes(distanceKm);

  return {
    restaurant_id: cartRow.restaurant_id,
    restaurant_name: cartRow.restaurant_name,
    items,
    total_price: totalPrice,
    eta_minutes: cartEtaMinutes(prepMinutesList, travelMins),
  };
}

export async function viewCart(user: UserRow): Promise<NullableCartData> {
  const cart = await loadCartView(getPool(), user);
  return { cart };
}

interface DishWithRestaurantDbRow {
  dish_id: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  price: number | string;
  restaurant_id: string;
  is_open: boolean;
  open_hours: string;
  city: City;
}

function notFoundDish(dishId: string): AppError {
  return new AppError('NOT_FOUND', `Dish ${dishId} was not found.`, {
    dish_id: dishId,
  });
}

export async function addToCart(
  user: UserRow,
  rawInput: unknown,
): Promise<CartData> {
  const input = parseInput(addToCartInputSchema, rawInput);

  return withTransaction(async (client) => {
    const dishRes = await client.query<DishWithRestaurantDbRow>(
      `
        SELECT
          d.id AS dish_id,
          d.veg_type,
          d.jain_friendly,
          d.allergens,
          d.price,
          r.id AS restaurant_id,
          r.is_open,
          r.open_hours,
          r.city
        FROM dishes d
        INNER JOIN restaurants r ON r.id = d.restaurant_id
        WHERE d.id = $1
      `,
      [input.dish_id],
    );

    const dishRow = dishRes.rows[0];
    if (dishRow === undefined) {
      throw notFoundDish(input.dish_id);
    }
    if (dishRow.city !== user.city) {
      // Restaurants outside the user's city are out of scope and reported as not found.
      throw notFoundDish(input.dish_id);
    }

    assertDishAllowed({
      dish: {
        id: dishRow.dish_id,
        veg_type: dishRow.veg_type,
        jain_friendly: Boolean(dishRow.jain_friendly),
        allergens: dishRow.allergens ?? [],
      },
      restaurant: {
        id: dishRow.restaurant_id,
        is_open: Boolean(dishRow.is_open),
        open_hours: dishRow.open_hours,
      },
      user: {
        diet: user.diet,
        allergens: user.allergens ?? [],
      },
    });

    // Lock or create the user's cart row
    let cartId: string;
    const existingRes = await client.query<{ id: string; restaurant_id: string }>(
      `SELECT id, restaurant_id FROM carts WHERE user_id = $1 FOR UPDATE`,
      [user.id],
    );
    const existing = existingRes.rows[0];

    if (existing !== undefined) {
      if (existing.restaurant_id !== dishRow.restaurant_id) {
        throw new AppError(
          'CART_RESTAURANT_CONFLICT',
          `Your cart already contains items from restaurant ${existing.restaurant_id}. Clear your cart before adding from ${dishRow.restaurant_id}.`,
          {
            current_restaurant_id: existing.restaurant_id,
            requested_restaurant_id: dishRow.restaurant_id,
          },
        );
      }
      cartId = existing.id;
      await client.query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cartId]);
    } else {
      const insertedRes = await client.query<{ id: string; restaurant_id: string }>(
        `
          INSERT INTO carts (id, user_id, restaurant_id, updated_at)
          VALUES ($1, $2, $3, now())
          ON CONFLICT (user_id) DO NOTHING
          RETURNING id, restaurant_id
        `,
        [crypto.randomUUID(), user.id, dishRow.restaurant_id],
      );
      const inserted = insertedRes.rows[0];
      if (inserted !== undefined) {
        cartId = inserted.id;
      } else {
        const retryRes = await client.query<{ id: string; restaurant_id: string }>(
          `SELECT id, restaurant_id FROM carts WHERE user_id = $1 FOR UPDATE`,
          [user.id],
        );
        const retryCart = retryRes.rows[0]!;
        if (retryCart.restaurant_id !== dishRow.restaurant_id) {
          throw new AppError(
            'CART_RESTAURANT_CONFLICT',
            `Your cart already contains items from restaurant ${retryCart.restaurant_id}. Clear your cart before adding from ${dishRow.restaurant_id}.`,
            {
              current_restaurant_id: retryCart.restaurant_id,
              requested_restaurant_id: dishRow.restaurant_id,
            },
          );
        }
        cartId = retryCart.id;
        await client.query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cartId]);
      }
    }

    const upsertRes = await client.query(
      `
        INSERT INTO cart_items (cart_id, dish_id, quantity, unit_price)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (cart_id, dish_id)
        DO UPDATE SET
          quantity = cart_items.quantity + EXCLUDED.quantity,
          unit_price = EXCLUDED.unit_price
        WHERE cart_items.quantity::bigint + EXCLUDED.quantity::bigint <= $5
        RETURNING quantity
      `,
      [cartId, dishRow.dish_id, input.quantity, Number(dishRow.price), MAX_CART_ITEM_QUANTITY],
    );
    if (upsertRes.rowCount === 0) {
      throw new AppError(
        'INVALID_ARGUMENTS',
        `Quantity for dish ${input.dish_id} cannot exceed ${MAX_CART_ITEM_QUANTITY} per line.`,
        {
          field: 'quantity',
          reason: 'quantity_limit_exceeded',
          max_quantity: MAX_CART_ITEM_QUANTITY,
        },
      );
    }

    const cart = await loadCartView(client, user);
    return { cart: cart! };
  });
}

export async function updateCartItem(
  user: UserRow,
  rawInput: unknown,
): Promise<CartData> {
  const input = parseInput(updateCartItemInputSchema, rawInput);

  return withTransaction(async (client) => {
    const cartRes = await client.query<{ id: string; restaurant_id: string; city: City }>(
      `SELECT c.id, c.restaurant_id, r.city
       FROM carts c
       INNER JOIN restaurants r ON r.id = c.restaurant_id
       WHERE c.user_id = $1
       FOR UPDATE OF c`,
      [user.id],
    );
    const cartRow = cartRes.rows[0];
    if (cartRow === undefined || cartRow.city !== user.city) {
      throw new AppError(
        'NOT_FOUND',
        `Dish ${input.dish_id} is not in your cart.`,
        { dish_id: input.dish_id },
      );
    }

    const itemRes = await client.query<DishWithRestaurantDbRow>(
      `
        SELECT
          d.id AS dish_id,
          d.veg_type,
          d.jain_friendly,
          d.allergens,
          d.price,
          r.id AS restaurant_id,
          r.is_open,
          r.open_hours,
          r.city
        FROM cart_items ci
        INNER JOIN dishes d ON d.id = ci.dish_id
        INNER JOIN restaurants r ON r.id = d.restaurant_id
        WHERE ci.cart_id = $1 AND ci.dish_id = $2
      `,
      [cartRow.id, input.dish_id],
    );

    const dishRow = itemRes.rows[0];
    if (dishRow === undefined || dishRow.city !== user.city) {
      throw new AppError(
        'NOT_FOUND',
        `Dish ${input.dish_id} is not in your cart.`,
        { dish_id: input.dish_id },
      );
    }

    // Re-check all guardrails including closed restaurant
    assertDishAllowed({
      dish: {
        id: dishRow.dish_id,
        veg_type: dishRow.veg_type,
        jain_friendly: Boolean(dishRow.jain_friendly),
        allergens: dishRow.allergens ?? [],
      },
      restaurant: {
        id: dishRow.restaurant_id,
        is_open: Boolean(dishRow.is_open),
        open_hours: dishRow.open_hours,
      },
      user: {
        diet: user.diet,
        allergens: user.allergens ?? [],
      },
    });

    await client.query(
      `
        UPDATE cart_items
        SET quantity = $1, unit_price = $2
        WHERE cart_id = $3 AND dish_id = $4
      `,
      [input.quantity, Number(dishRow.price), cartRow.id, dishRow.dish_id],
    );

    await client.query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cartRow.id]);

    const cart = await loadCartView(client, user);
    return { cart: cart! };
  });
}

export async function removeFromCart(
  user: UserRow,
  rawInput: unknown,
): Promise<NullableCartData> {
  const input = parseInput(removeFromCartInputSchema, rawInput);

  return withTransaction(async (client) => {
    const cartRes = await client.query<{ id: string; city: City }>(
      `SELECT c.id, r.city
       FROM carts c
       INNER JOIN restaurants r ON r.id = c.restaurant_id
       WHERE c.user_id = $1
       FOR UPDATE OF c`,
      [user.id],
    );
    const cartRow = cartRes.rows[0];
    if (cartRow === undefined || cartRow.city !== user.city) {
      throw new AppError(
        'NOT_FOUND',
        `Dish ${input.dish_id} is not in your cart.`,
        { dish_id: input.dish_id },
      );
    }

    const deleteRes = await client.query(
      `DELETE FROM cart_items WHERE cart_id = $1 AND dish_id = $2 RETURNING dish_id`,
      [cartRow.id, input.dish_id],
    );
    if (deleteRes.rowCount === 0) {
      throw new AppError(
        'NOT_FOUND',
        `Dish ${input.dish_id} is not in your cart.`,
        { dish_id: input.dish_id },
      );
    }

    const remainingRes = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM cart_items WHERE cart_id = $1`,
      [cartRow.id],
    );
    const remainingCount = remainingRes.rows[0]?.count ?? 0;

    if (remainingCount === 0) {
      await client.query(`DELETE FROM carts WHERE id = $1`, [cartRow.id]);
      return { cart: null };
    }

    await client.query(`UPDATE carts SET updated_at = now() WHERE id = $1`, [cartRow.id]);
    const cart = await loadCartView(client, user);
    return { cart };
  });
}
