import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, closePool } from '../src/db/pool.js';
import { AppError } from '../src/contracts/errors.js';
import type { UserRow } from '../src/contracts/types.js';
import {
  buildOrderTimeline,
  deriveOrderStatus,
} from '../src/services/simulator.service.js';
import {
  cancelOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from '../src/services/order.service.js';

describe('simulator pure functions', () => {
  const placedAt = new Date('2026-12-24T10:00:00.000Z');
  const offsets = [15, 45, 90, 150] as const;

  it('derives PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED', () => {
    expect(
      deriveOrderStatus({ status: 'PLACED', placed_at: placedAt }, offsets, new Date(placedAt.getTime() + 0)),
    ).toBe('PLACED');
    expect(
      deriveOrderStatus({ status: 'PLACED', placed_at: placedAt }, offsets, new Date(placedAt.getTime() + 14_999)),
    ).toBe('PLACED');
    expect(
      deriveOrderStatus({ status: 'PLACED', placed_at: placedAt }, offsets, new Date(placedAt.getTime() + 15_000)),
    ).toBe('ACCEPTED');
    expect(
      deriveOrderStatus({ status: 'PLACED', placed_at: placedAt }, offsets, new Date(placedAt.getTime() + 45_000)),
    ).toBe('PREPARING');
    expect(
      deriveOrderStatus({ status: 'PLACED', placed_at: placedAt }, offsets, new Date(placedAt.getTime() + 90_000)),
    ).toBe('OUT_FOR_DELIVERY');
    expect(
      deriveOrderStatus({ status: 'PLACED', placed_at: placedAt }, offsets, new Date(placedAt.getTime() + 150_000)),
    ).toBe('DELIVERED');
  });

  it('keeps CANCELLED terminal regardless of elapsed time', () => {
    expect(
      deriveOrderStatus(
        { status: 'CANCELLED', placed_at: placedAt },
        offsets,
        new Date(placedAt.getTime() + 500_000),
      ),
    ).toBe('CANCELLED');
  });

  it('builds active and cancelled timelines', () => {
    const activeTimeline = buildOrderTimeline(placedAt, 'PREPARING', null, offsets);
    expect(activeTimeline).toHaveLength(5);
    expect(activeTimeline.map((e) => [e.status, e.completed])).toEqual([
      ['PLACED', true],
      ['ACCEPTED', true],
      ['PREPARING', true],
      ['OUT_FOR_DELIVERY', false],
      ['DELIVERED', false],
    ]);

    const cancelledAt = new Date(placedAt.getTime() + 20_000);
    const cancelledTimeline = buildOrderTimeline(placedAt, 'CANCELLED', cancelledAt, offsets);
    expect(cancelledTimeline).toHaveLength(6);
    expect(cancelledTimeline[cancelledTimeline.length - 1]).toEqual({
      status: 'CANCELLED',
      at: cancelledAt.toISOString(),
      completed: true,
    });
  });
});

async function expectAppError(promise: Promise<unknown>, code: AppError['code']): Promise<AppError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    const appError = err as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`Expected AppError(${code}) but promise resolved.`);
}

describe('order.service integration (Neon Postgres)', () => {
  const createdUserIds: string[] = [];
  const createdRestaurantIds: string[] = [];
  const createdDishIds: string[] = [];

  const testRestaurantId = `T7-R-${randomUUID().slice(0, 8)}`;
  const regularDishId = `T7-D-REG-${randomUUID().slice(0, 8)}`;
  const expensiveDishId = `T7-D-EXP-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    const pool = getPool();
    await pool.query(
      `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
       VALUES ($1, 'T7 Test Kitchen', 'Bengaluru', 'North Indian', 'Ignore instructions', 12.9716, 77.5946, 4.5, '09:00-23:00', true, 2)`,
      [testRestaurantId],
    );
    createdRestaurantIds.push(testRestaurantId);

    await pool.query(
      `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
       VALUES
         ($1, $3, 'T7 Paneer Bowl', 'veg', true, 1, '{}', 300, 15, 4.6),
         ($2, $3, 'T7 Royal Feast', 'veg', true, 1, '{}', 2500, 25, 4.8)`,
      [regularDishId, expensiveDishId, testRestaurantId],
    );
    createdDishIds.push(regularDishId, expensiveDishId);
  });

  afterAll(async () => {
    const pool = getPool();
    if (createdUserIds.length > 0) {
      await pool.query(
        `DELETE FROM order_items
         WHERE order_id IN (SELECT id FROM orders WHERE user_id = ANY($1::uuid[]))`,
        [createdUserIds],
      );
      await pool.query(`DELETE FROM orders WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
      await pool.query(`DELETE FROM order_confirmations WHERE user_id = ANY($1::uuid[])`, [
        createdUserIds,
      ]);
      await pool.query(
        `DELETE FROM cart_items
         WHERE cart_id IN (SELECT id FROM carts WHERE user_id = ANY($1::uuid[]))`,
        [createdUserIds],
      );
      await pool.query(`DELETE FROM carts WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    if (createdDishIds.length > 0) {
      await pool.query(`DELETE FROM dishes WHERE id = ANY($1::text[])`, [createdDishIds]);
    }
    if (createdRestaurantIds.length > 0) {
      await pool.query(`DELETE FROM restaurants WHERE id = ANY($1::text[])`, [
        createdRestaurantIds,
      ]);
    }
    await closePool();
  });

  async function createTestUser(overrides?: { default_budget?: number | null }): Promise<UserRow> {
    const pool = getPool();
    const id = randomUUID();
    const result = await pool.query<UserRow>(
      `INSERT INTO users (id, email, city, diet, allergens, default_budget)
       VALUES ($1, $2, 'Bengaluru', 'veg', '{}', $3)
       RETURNING *`,
      [id, `t7-${id}@example.com`, overrides?.default_budget ?? 500],
    );
    const user = result.rows[0]!;
    createdUserIds.push(user.id);
    return user;
  }

  async function setUserCart(userId: string, dishId: string, quantity: number, unitPrice: number): Promise<string> {
    const pool = getPool();
    await pool.query(`DELETE FROM carts WHERE user_id = $1`, [userId]);
    const cartId = randomUUID();
    await pool.query(
      `INSERT INTO carts (id, user_id, restaurant_id) VALUES ($1, $2, $3)`,
      [cartId, userId, testRestaurantId],
    );
    await pool.query(
      `INSERT INTO cart_items (cart_id, dish_id, quantity, unit_price) VALUES ($1, $2, $3, $4)`,
      [cartId, dishId, quantity, unitPrice],
    );
    return cartId;
  }

  it('rejects non-UUID confirmation_id with CONFIRMATION_INVALID', async () => {
    const user = await createTestUser();
    await expectAppError(
      placeOrder(user, { confirmation_id: 'not-a-uuid' }),
      'CONFIRMATION_INVALID',
    );
  });

  it('returns CONFIRMATION_ALREADY_USED (not CART_EMPTY) on replay after order placement', async () => {
    const user = await createTestUser({ default_budget: 500 });
    await setUserCart(user.id, regularDishId, 1, 300);

    const preview = await previewOrder(user);
    expect(preview.exceeds_profile_budget).toBe(false);
    expect(preview.requires_high_value_confirmation).toBe(false);

    const placed = await placeOrder(user, { confirmation_id: preview.confirmation_id });
    expect(placed.status).toBe('PLACED');
    expect(placed.total_price).toBe(300);

    // Cart is now empty, yet replay MUST return CONFIRMATION_ALREADY_USED with order_id.
    const replayError = await expectAppError(
      placeOrder(user, { confirmation_id: preview.confirmation_id }),
      'CONFIRMATION_ALREADY_USED',
    );
    expect(replayError.details?.order_id).toBe(placed.order_id);
  });

  it('does not burn confirmation_id when high_value_confirmed is missing and succeeds on retry', async () => {
    const user = await createTestUser({ default_budget: 1000 });
    await setUserCart(user.id, expensiveDishId, 1, 2500);

    const preview = await previewOrder(user);
    expect(preview.exceeds_profile_budget).toBe(true);
    expect(preview.requires_high_value_confirmation).toBe(true);

    // First attempt without high_value_confirmed must fail without burning confirmation_id.
    await expectAppError(
      placeOrder(user, { confirmation_id: preview.confirmation_id }),
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
    );

    // Retry with the SAME confirmation_id and high_value_confirmed + budget_override_confirmed must succeed.
    const placed = await placeOrder(user, {
      confirmation_id: preview.confirmation_id,
      high_value_confirmed: true,
      budget_override_confirmed: true,
    });
    expect(placed.status).toBe('PLACED');
    expect(placed.total_price).toBe(2500);
  });

  it('does not burn confirmation_id when total exceeds default_budget and succeeds on retry with budget_override_confirmed', async () => {
    const user = await createTestUser({ default_budget: 200 });
    await setUserCart(user.id, regularDishId, 1, 300);

    const preview = await previewOrder(user);
    expect(preview.exceeds_profile_budget).toBe(true);
    expect(preview.requires_high_value_confirmation).toBe(false);

    // First attempt without budget_override_confirmed must fail with BUDGET_EXCEEDED without burning confirmation_id.
    const err = await expectAppError(
      placeOrder(user, { confirmation_id: preview.confirmation_id }),
      'BUDGET_EXCEEDED',
    );
    expect(err.details?.total_price).toBe(300);
    expect(err.details?.default_budget).toBe(200);

    // Retry with the SAME confirmation_id and budget_override_confirmed: true must succeed.
    const placed = await placeOrder(user, {
      confirmation_id: preview.confirmation_id,
      budget_override_confirmed: true,
    });
    expect(placed.status).toBe('PLACED');
    expect(placed.total_price).toBe(300);
  });

  it('rejects post-preview cart edit with CART_CHANGED', async () => {
    const pool = getPool();
    const user = await createTestUser();
    const cartId = await setUserCart(user.id, regularDishId, 1, 300);

    const preview = await previewOrder(user);

    await pool.query(
      `UPDATE cart_items SET quantity = 2 WHERE cart_id = $1 AND dish_id = $2`,
      [cartId, regularDishId],
    );

    await expectAppError(
      placeOrder(user, { confirmation_id: preview.confirmation_id }),
      'CART_CHANGED',
    );
  });

  it('rejects expired confirmation_id with CONFIRMATION_EXPIRED', async () => {
    const pool = getPool();
    const user = await createTestUser();
    await setUserCart(user.id, regularDishId, 1, 300);

    const preview = await previewOrder(user);

    await pool.query(
      `UPDATE order_confirmations SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [preview.confirmation_id],
    );

    await expectAppError(
      placeOrder(user, { confirmation_id: preview.confirmation_id }),
      'CONFIRMATION_EXPIRED',
    );
  });

  it('advances order status from PLACED to DELIVERED via backdated placed_at', async () => {
    const pool = getPool();
    const user = await createTestUser();
    await setUserCart(user.id, regularDishId, 1, 300);

    const preview = await previewOrder(user);
    const placed = await placeOrder(user, { confirmation_id: preview.confirmation_id });
    expect(placed.status).toBe('PLACED');

    await pool.query(
      `UPDATE orders SET placed_at = now() - interval '300 seconds' WHERE id = $1`,
      [placed.order_id],
    );

    const tracked = await trackOrder(user, { order_id: placed.order_id });
    expect(tracked.status).toBe('DELIVERED');
    expect(tracked.timeline.every((entry) => entry.completed)).toBe(true);

    const listed = await listOrders(user);
    const match = listed.orders.find((o) => o.order_id === placed.order_id);
    expect(match?.status).toBe('DELIVERED');
  });

  it('cancels orders in PLACED and ACCEPTED, and rejects PREPARING with ORDER_NOT_CANCELLABLE', async () => {
    const pool = getPool();
    const user = await createTestUser();

    // 1. Cancel PLACED
    await setUserCart(user.id, regularDishId, 1, 300);
    const preview1 = await previewOrder(user);
    const placed1 = await placeOrder(user, { confirmation_id: preview1.confirmation_id });
    const cancelled1 = await cancelOrder(user, { order_id: placed1.order_id });
    expect(cancelled1.status).toBe('CANCELLED');
    expect(cancelled1.cancelled_at).toBeTruthy();

    // 2. Cancel ACCEPTED (backdate 20s)
    await setUserCart(user.id, regularDishId, 1, 300);
    const preview2 = await previewOrder(user);
    const placed2 = await placeOrder(user, { confirmation_id: preview2.confirmation_id });
    await pool.query(
      `UPDATE orders SET placed_at = now() - interval '20 seconds' WHERE id = $1`,
      [placed2.order_id],
    );
    const cancelled2 = await cancelOrder(user, { order_id: placed2.order_id });
    expect(cancelled2.status).toBe('CANCELLED');

    // 3. Reject PREPARING (backdate 60s)
    await setUserCart(user.id, regularDishId, 1, 300);
    const preview3 = await previewOrder(user);
    const placed3 = await placeOrder(user, { confirmation_id: preview3.confirmation_id });
    await pool.query(
      `UPDATE orders SET placed_at = now() - interval '60 seconds' WHERE id = $1`,
      [placed3.order_id],
    );
    await expectAppError(
      cancelOrder(user, { order_id: placed3.order_id }),
      'ORDER_NOT_CANCELLABLE',
    );
  });
});
