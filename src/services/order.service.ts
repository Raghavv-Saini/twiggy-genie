import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { z } from 'zod';
import { getEnv } from '../config/env.js';
import { getPool } from '../db/pool.js';
import { AppError } from '../contracts/errors.js';
import {
  cancelOrderInputSchema,
  placeOrderInputSchema,
  trackOrderInputSchema,
} from '../contracts/schemas.js';
import {
  HIGH_VALUE_THRESHOLD_INR,
  type CancelOrderData,
  type DishRow,
  type ListOrdersData,
  type OrderItemView,
  type OrderPreviewData,
  type OrderRow,
  type OrderStatus,
  type OrderSummary,
  type PlaceOrderData,
  type RestaurantRow,
  type TrackOrderData,
  type UserRow,
} from '../contracts/types.js';
import {
  cartEtaMinutes,
  haversineKm,
  resolveUserCoordinates,
  travelMinutes,
} from '../domain/eta.js';
import {
  assertDishAllowed,
  requiresHighValueConfirmation,
} from '../domain/guardrails.js';
import { computeCartSnapshotHash } from '../domain/hash.js';
import { isUuid } from '../domain/normalize.js';
import {
  buildOrderTimeline,
  deriveAndPersistOrderStatus,
} from './simulator.service.js';

interface LoadedCartItem {
  dish: DishRow;
  quantity: number;
  unit_price: number;
}

type LoadedRestaurant = Omit<RestaurantRow, 'description'>;

interface LoadedCart {
  cart_id: string;
  restaurant: LoadedRestaurant;
  items: LoadedCartItem[];
}

const CONFIRMATION_SWEEP_LIMIT = 500;
// Keep recently expired confirmations around so expired IDs still report CONFIRMATION_EXPIRED.
const CONFIRMATION_SWEEP_GRACE_SECONDS = 24 * 60 * 60;

async function sweepExpiredConfirmations(pool: Pool): Promise<void> {
  await pool
    .query(
      `DELETE FROM order_confirmations
       WHERE id IN (
         SELECT id
         FROM order_confirmations
         WHERE used_at IS NULL
           AND expires_at < now() - ($1::integer * interval '1 second')
         LIMIT $2
       )`,
      [CONFIRMATION_SWEEP_GRACE_SECONDS, CONFIRMATION_SWEEP_LIMIT],
    )
    .catch(() => undefined);
}

interface JoinedCartItemRow {
  quantity: number;
  unit_price: number;
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: DishRow['veg_type'];
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: string | number;
}

interface OrderWithRestaurantRow extends OrderRow {
  restaurant_name: string;
}

interface JoinedOrderItemRow {
  order_id: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
}

interface LockedConfirmationRow {
  id: string;
  user_id: string;
  cart_snapshot_hash: string;
  total_price: number;
  expires_at: Date;
  used_at: Date | null;
  order_id: string | null;
  is_expired: boolean;
}

function parseOrThrow<T>(schema: z.ZodType<T>, rawInput: unknown): T {
  const result = schema.safeParse(rawInput);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new AppError(
      'INVALID_ARGUMENTS',
      issue?.message ?? 'Invalid arguments.',
      {
        ...(issue?.path && issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        ...(issue?.code ? { reason: issue.code } : {}),
        issues: result.error.issues,
      },
    );
  }
  return result.data;
}

async function loadUserCart(
  db: Pool | PoolClient,
  userId: string,
  lockForUpdate: boolean,
): Promise<LoadedCart | null> {
  const cartResult = await db.query<{ id: string; restaurant_id: string }>(
    `SELECT id, restaurant_id
     FROM carts
     WHERE user_id = $1${lockForUpdate ? ' FOR UPDATE' : ''}`,
    [userId],
  );

  const cartRow = cartResult.rows[0];
  if (cartRow === undefined) {
    return null;
  }

  const restaurantResult = await db.query<
    Omit<LoadedRestaurant, 'rating'> & { rating: string | number }
  >(
    `SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
     FROM restaurants
     WHERE id = $1`,
    [cartRow.restaurant_id],
  );

  const rawRestaurant = restaurantResult.rows[0];
  if (rawRestaurant === undefined) {
    return null;
  }

  const restaurant: LoadedRestaurant = {
    ...rawRestaurant,
    lat: Number(rawRestaurant.lat),
    lng: Number(rawRestaurant.lng),
    rating: Number(rawRestaurant.rating),
    price_band: Number(rawRestaurant.price_band),
  };

  const itemsResult = await db.query<JoinedCartItemRow>(
    `SELECT
       ci.quantity,
       ci.unit_price,
       d.id,
       d.restaurant_id,
       d.name,
       d.veg_type,
       d.jain_friendly,
       d.spice_level,
       d.allergens,
       d.price,
       d.prep_minutes,
       d.rating
     FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id
     WHERE ci.cart_id = $1
     ORDER BY ci.dish_id ASC`,
    [cartRow.id],
  );

  if (itemsResult.rows.length === 0) {
    return null;
  }

  const items: LoadedCartItem[] = itemsResult.rows.map((row) => ({
    quantity: Number(row.quantity),
    unit_price: Number(row.unit_price),
    dish: {
      id: row.id,
      restaurant_id: row.restaurant_id,
      name: row.name,
      veg_type: row.veg_type,
      jain_friendly: Boolean(row.jain_friendly),
      spice_level: Number(row.spice_level),
      allergens: Array.isArray(row.allergens) ? row.allergens : [],
      price: Number(row.price),
      prep_minutes: Number(row.prep_minutes),
      rating: Number(row.rating),
    },
  }));

  return {
    cart_id: cartRow.id,
    restaurant,
    items,
  };
}

function buildCartMetrics(user: UserRow, loaded: LoadedCart): {
  items: OrderItemView[];
  totalPrice: number;
  etaMinutes: number;
  snapshotHash: string;
} {
  const items: OrderItemView[] = loaded.items.map((item) => ({
    dish_id: item.dish.id,
    name: item.dish.name,
    quantity: item.quantity,
    unit_price: item.unit_price,
    line_total: item.quantity * item.unit_price,
  }));

  const totalPrice = items.reduce((sum, item) => sum + item.line_total, 0);

  const userCoords = resolveUserCoordinates(user);
  const distanceKm = haversineKm(userCoords, {
    lat: loaded.restaurant.lat,
    lng: loaded.restaurant.lng,
  });
  const travelMins = travelMinutes(distanceKm);
  const etaMinutes = cartEtaMinutes(
    loaded.items.map((item) => item.dish.prep_minutes),
    travelMins,
  );

  const snapshotHash = computeCartSnapshotHash(
    loaded.restaurant.id,
    loaded.items.map((item) => ({
      dish_id: item.dish.id,
      quantity: item.quantity,
      unit_price: item.unit_price,
    })),
  );

  return { items, totalPrice, etaMinutes, snapshotHash };
}

export async function previewOrder(user: UserRow): Promise<OrderPreviewData> {
  const pool = getPool();
  const loaded = await loadUserCart(pool, user.id, false);
  if (loaded === null) {
    throw new AppError('CART_EMPTY', 'Your cart is empty. Add items before previewing an order.');
  }
  if (loaded.restaurant.city !== user.city) {
    throw new AppError(
      'NOT_FOUND',
      'Your cart contains items that are not available in your city.',
      { restaurant_id: loaded.restaurant.id },
    );
  }

  for (const item of loaded.items) {
    assertDishAllowed({
      dish: item.dish,
      restaurant: loaded.restaurant,
      user,
    });
  }

  const { items, totalPrice, etaMinutes, snapshotHash } = buildCartMetrics(user, loaded);
  const confirmationId = randomUUID();
  const expiresAt = new Date(Date.now() + getEnv().confirmationTtlSeconds * 1000);

  await sweepExpiredConfirmations(pool);

  await pool.query(
    `INSERT INTO order_confirmations (id, user_id, cart_snapshot_hash, total_price, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [confirmationId, user.id, snapshotHash, totalPrice, expiresAt],
  );

  const exceedsProfileBudget =
    user.default_budget !== null && totalPrice > user.default_budget;
  const requiresHighValue = requiresHighValueConfirmation(totalPrice);

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant_id: loaded.restaurant.id,
    restaurant_name: loaded.restaurant.name,
    items,
    total_price: totalPrice,
    eta_minutes: etaMinutes,
    exceeds_profile_budget: exceedsProfileBudget,
    profile_budget: user.default_budget,
    requires_high_value_confirmation: requiresHighValue,
  };
}

export async function placeOrder(
  user: UserRow,
  rawInput: unknown,
): Promise<PlaceOrderData> {
  const input = parseOrThrow(placeOrderInputSchema, rawInput);

  // Step 1: Reject non-UUID confirmation_id before querying Postgres (prevents 22P02).
  if (!isUuid(input.confirmation_id)) {
    throw new AppError(
      'CONFIRMATION_INVALID',
      'Invalid confirmation_id format. Call preview_order to obtain a valid confirmation_id.',
      { confirmation_id: input.confirmation_id },
    );
  }

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');

    // Step 2: Lock order_confirmations row scoped to user_id.
    const confirmationResult = await client.query<LockedConfirmationRow>(
      `SELECT
         id,
         user_id,
         cart_snapshot_hash,
         total_price,
         expires_at,
         used_at,
         order_id,
         (expires_at <= now()) AS is_expired
       FROM order_confirmations
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.confirmation_id, user.id],
    );

    const confirmation = confirmationResult.rows[0];
    if (confirmation === undefined) {
      throw new AppError(
        'CONFIRMATION_INVALID',
        'Confirmation ID was not found or does not belong to you.',
        { confirmation_id: input.confirmation_id },
      );
    }

    // Step 3: Check replay BEFORE CART_EMPTY so replays never misreport an empty cart.
    if (confirmation.used_at !== null) {
      throw new AppError(
        'CONFIRMATION_ALREADY_USED',
        'This confirmation_id has already been used to place an order.',
        { order_id: confirmation.order_id },
      );
    }

    // Step 4: Reject expired confirmation_id.
    if (confirmation.is_expired) {
      throw new AppError(
        'CONFIRMATION_EXPIRED',
        'This confirmation_id has expired. Please run preview_order again.',
        { confirmation_id: confirmation.id },
      );
    }

    // Step 5: Re-read user row with FOR SHARE so concurrent PATCH /api/profile cannot race.
    const freshUserResult = await client.query<UserRow>(
      `SELECT id, email, password_hash, address, city, lat, lng, diet, allergens, default_budget, created_at
       FROM users
       WHERE id = $1
       FOR SHARE`,
      [user.id],
    );
    const freshUser = freshUserResult.rows[0];
    if (freshUser === undefined) {
      throw new AppError('UNAUTHORIZED', 'User account no longer exists.');
    }

    // Lock/read cart, validate hash, re-check guardrails, budget, & high-value gate.
    const loaded = await loadUserCart(client, freshUser.id, true);
    if (loaded === null) {
      throw new AppError(
        'CART_EMPTY',
        'Your cart is empty. Add items and call preview_order before placing an order.',
      );
    }
    if (loaded.restaurant.city !== freshUser.city) {
      throw new AppError(
        'NOT_FOUND',
        'Your cart contains items that are not available in your city.',
        { restaurant_id: loaded.restaurant.id },
      );
    }

    const { items, totalPrice, etaMinutes, snapshotHash } = buildCartMetrics(freshUser, loaded);
    if (snapshotHash !== confirmation.cart_snapshot_hash) {
      throw new AppError(
        'CART_CHANGED',
        'Your cart has changed since preview_order. Please call preview_order again.',
        { confirmation_id: confirmation.id },
      );
    }

    for (const item of loaded.items) {
      assertDishAllowed({
        dish: item.dish,
        restaurant: loaded.restaurant,
        user: freshUser,
      });
    }

    // High-value check MUST NOT burn confirmation_id (transaction rolls back).
    if (requiresHighValueConfirmation(totalPrice) && input.high_value_confirmed !== true) {
      throw new AppError(
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        `Orders above ₹${HIGH_VALUE_THRESHOLD_INR} require explicit confirmation (high_value_confirmed: true).`,
        {
          total_price: totalPrice,
          threshold: HIGH_VALUE_THRESHOLD_INR,
        },
      );
    }

    // Step 6: Atomic commit — insert order + items, mark confirmation used, delete cart.
    const orderId = randomUUID();
    const orderInsertResult = await client.query<OrderRow>(
      `INSERT INTO orders (
         id,
         user_id,
         restaurant_id,
         confirmation_id,
         status,
         total_price,
         eta_minutes,
         placed_at,
         updated_at
       )
       VALUES ($1, $2, $3, $4, 'PLACED', $5, $6, now(), now())
       RETURNING *`,
      [orderId, user.id, loaded.restaurant.id, confirmation.id, totalPrice, etaMinutes],
    );

    const createdOrder = orderInsertResult.rows[0]!;

    for (const item of items) {
      await client.query(
        `INSERT INTO order_items (order_id, dish_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4)`,
        [orderId, item.dish_id, item.quantity, item.unit_price],
      );
    }

    await client.query(
      `UPDATE order_confirmations
       SET used_at = now(), order_id = $1
       WHERE id = $2`,
      [orderId, confirmation.id],
    );

    await client.query(`DELETE FROM carts WHERE id = $1`, [loaded.cart_id]);

    await client.query('COMMIT');

    return {
      order_id: createdOrder.id,
      status: createdOrder.status,
      restaurant_id: createdOrder.restaurant_id,
      items,
      total_price: Number(createdOrder.total_price),
      eta_minutes: Number(createdOrder.eta_minutes),
      placed_at:
        createdOrder.placed_at instanceof Date
          ? createdOrder.placed_at.toISOString()
          : new Date(createdOrder.placed_at).toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function fetchOrderItemsMap(
  db: Pool | PoolClient,
  orderIds: string[],
): Promise<Map<string, OrderItemView[]>> {
  const map = new Map<string, OrderItemView[]>();
  if (orderIds.length === 0) {
    return map;
  }

  const result = await db.query<JoinedOrderItemRow>(
    `SELECT
       oi.order_id,
       oi.dish_id,
       d.name,
       oi.quantity,
       oi.unit_price
     FROM order_items oi
     JOIN dishes d ON d.id = oi.dish_id
     WHERE oi.order_id = ANY($1::uuid[])
     ORDER BY oi.dish_id ASC`,
    [orderIds],
  );

  for (const row of result.rows) {
    const qty = Number(row.quantity);
    const unitPrice = Number(row.unit_price);
    const view: OrderItemView = {
      dish_id: row.dish_id,
      name: row.name,
      quantity: qty,
      unit_price: unitPrice,
      line_total: qty * unitPrice,
    };
    const existing = map.get(row.order_id);
    if (existing !== undefined) {
      existing.push(view);
    } else {
      map.set(row.order_id, [view]);
    }
  }

  return map;
}

export async function listOrders(user: UserRow): Promise<ListOrdersData> {
  const pool = getPool();
  const offsets = getEnv().orderStageOffsetsSeconds;

  // Bulk guarded status advance (monotonic, terminal statuses untouched).
  await pool.query(
    `UPDATE orders o
     SET status = d.derived_status, updated_at = now()
     FROM (
       SELECT id,
              CASE
                WHEN EXTRACT(EPOCH FROM (now() - placed_at)) >= $5::double precision THEN 'DELIVERED'
                WHEN EXTRACT(EPOCH FROM (now() - placed_at)) >= $4::double precision THEN 'OUT_FOR_DELIVERY'
                WHEN EXTRACT(EPOCH FROM (now() - placed_at)) >= $3::double precision THEN 'PREPARING'
                WHEN EXTRACT(EPOCH FROM (now() - placed_at)) >= $2::double precision THEN 'ACCEPTED'
                ELSE 'PLACED'
              END AS derived_status
       FROM orders
       WHERE user_id = $1 AND status NOT IN ('CANCELLED', 'DELIVERED')
     ) d
     WHERE o.id = d.id
       AND CASE o.status
             WHEN 'PLACED' THEN 0
             WHEN 'ACCEPTED' THEN 1
             WHEN 'PREPARING' THEN 2
             WHEN 'OUT_FOR_DELIVERY' THEN 3
             ELSE 4
           END
         < CASE d.derived_status
             WHEN 'PLACED' THEN 0
             WHEN 'ACCEPTED' THEN 1
             WHEN 'PREPARING' THEN 2
             WHEN 'OUT_FOR_DELIVERY' THEN 3
             WHEN 'DELIVERED' THEN 4
             ELSE 5
           END`,
    [user.id, offsets[0], offsets[1], offsets[2], offsets[3]],
  );

  const ordersResult = await pool.query<OrderWithRestaurantRow>(
    `SELECT o.*, r.name AS restaurant_name
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1
     ORDER BY o.placed_at DESC`,
    [user.id],
  );

  if (ordersResult.rows.length === 0) {
    return { orders: [] };
  }

  const itemsMap = await fetchOrderItemsMap(
    pool,
    ordersResult.rows.map((order) => order.id),
  );

  const orders: OrderSummary[] = ordersResult.rows.map((order) => ({
    order_id: order.id,
    status: order.status,
    restaurant_id: order.restaurant_id,
    restaurant_name: order.restaurant_name,
    items: itemsMap.get(order.id) ?? [],
    total_price: Number(order.total_price),
    eta_minutes: Number(order.eta_minutes),
    placed_at:
      order.placed_at instanceof Date
        ? order.placed_at.toISOString()
        : new Date(order.placed_at).toISOString(),
    cancelled_at:
      order.cancelled_at !== null
        ? order.cancelled_at instanceof Date
          ? order.cancelled_at.toISOString()
          : new Date(order.cancelled_at).toISOString()
        : null,
  }));

  return { orders };
}

export async function trackOrder(
  user: UserRow,
  rawInput: unknown,
): Promise<TrackOrderData> {
  const input = parseOrThrow(trackOrderInputSchema, rawInput);
  const pool = getPool();

  const orderResult = await pool.query<OrderWithRestaurantRow>(
    `SELECT o.*, r.name AS restaurant_name
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1 AND o.user_id = $2`,
    [input.order_id, user.id],
  );

  const row = orderResult.rows[0];
  if (row === undefined) {
    throw new AppError('NOT_FOUND', `Order ${input.order_id} was not found.`, {
      order_id: input.order_id,
    });
  }

  const updated = await deriveAndPersistOrderStatus(row, pool);
  const itemsMap = await fetchOrderItemsMap(pool, [updated.id]);
  const timeline = buildOrderTimeline(
    updated.placed_at,
    updated.status,
    updated.cancelled_at,
    getEnv().orderStageOffsetsSeconds,
  );

  return {
    order_id: updated.id,
    status: updated.status,
    restaurant_id: updated.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: itemsMap.get(updated.id) ?? [],
    total_price: Number(updated.total_price),
    eta_minutes: Number(updated.eta_minutes),
    timeline,
  };
}

export async function cancelOrder(
  user: UserRow,
  rawInput: unknown,
): Promise<CancelOrderData> {
  const input = parseOrThrow(cancelOrderInputSchema, rawInput);
  const client = await getPool().connect();
  let cancelled: { id: string; status: 'CANCELLED'; cancelled_at: Date } | undefined;
  let blockedStatus: OrderStatus | undefined;

  try {
    await client.query('BEGIN');

    const orderResult = await client.query<OrderRow>(
      `SELECT *
       FROM orders
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.order_id, user.id],
    );

    const row = orderResult.rows[0];
    if (row === undefined) {
      throw new AppError('NOT_FOUND', `Order ${input.order_id} was not found.`, {
        order_id: input.order_id,
      });
    }

    const current = await deriveAndPersistOrderStatus(row, client);
    if (current.status !== 'PLACED' && current.status !== 'ACCEPTED') {
      // Persist the derived lifecycle status before refusing cancellation.
      await client.query('COMMIT');
      blockedStatus = current.status;
    } else {
      const updateResult = await client.query<{
        id: string;
        status: 'CANCELLED';
        cancelled_at: Date;
      }>(
        `UPDATE orders
         SET status = 'CANCELLED', cancelled_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status IN ('PLACED', 'ACCEPTED')
         RETURNING id, status, cancelled_at`,
        [current.id, user.id],
      );

      const cancelledRow = updateResult.rows[0];
      if (cancelledRow === undefined) {
        throw new AppError(
          'ORDER_NOT_CANCELLABLE',
          `Order ${current.id} cannot be cancelled.`,
          { order_id: current.id },
        );
      }

      await client.query('COMMIT');
      cancelled = cancelledRow;
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  if (blockedStatus !== undefined) {
    throw new AppError(
      'ORDER_NOT_CANCELLABLE',
      `Order ${input.order_id} cannot be cancelled in status ${blockedStatus}.`,
      {
        order_id: input.order_id,
        status: blockedStatus,
      },
    );
  }

  if (cancelled === undefined) {
    throw new AppError('ORDER_NOT_CANCELLABLE', `Order ${input.order_id} cannot be cancelled.`, {
      order_id: input.order_id,
    });
  }

  return {
    order_id: cancelled.id,
    status: 'CANCELLED',
    cancelled_at:
      cancelled.cancelled_at instanceof Date
        ? cancelled.cancelled_at.toISOString()
        : new Date(cancelled.cancelled_at).toISOString(),
  };
}
