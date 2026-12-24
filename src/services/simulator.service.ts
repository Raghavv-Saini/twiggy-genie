import type { Pool, PoolClient } from 'pg';
import { getEnv, type OrderStageOffsets } from '../config/env.js';
import { getPool } from '../db/pool.js';
import {
  ORDER_LIFECYCLE_SEQUENCE,
  type OrderRow,
  type OrderStatus,
  type OrderTimelineEntry,
} from '../contracts/types.js';

export const DEFAULT_ORDER_STAGE_OFFSETS: OrderStageOffsets = [15, 45, 90, 150];

/**
 * Pure timestamp-derived order status progression (cold-start safe).
 * Offsets correspond to [ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED] seconds after placed_at.
 * CANCELLED is terminal and never advances. DELIVERED stays DELIVERED.
 */
export function deriveOrderStatus(
  order: Pick<OrderRow, 'status' | 'placed_at'>,
  offsets: OrderStageOffsets = DEFAULT_ORDER_STAGE_OFFSETS,
  now: Date = new Date(),
): OrderStatus {
  if (order.status === 'CANCELLED') {
    return 'CANCELLED';
  }
  if (order.status === 'DELIVERED') {
    return 'DELIVERED';
  }

  const placedAtMs =
    order.placed_at instanceof Date
      ? order.placed_at.getTime()
      : new Date(order.placed_at).getTime();
  const elapsedSeconds = (now.getTime() - placedAtMs) / 1000;

  if (elapsedSeconds >= offsets[3]) {
    return 'DELIVERED';
  }
  if (elapsedSeconds >= offsets[2]) {
    return 'OUT_FOR_DELIVERY';
  }
  if (elapsedSeconds >= offsets[1]) {
    return 'PREPARING';
  }
  if (elapsedSeconds >= offsets[0]) {
    return 'ACCEPTED';
  }
  return 'PLACED';
}

/**
 * Build the order lifecycle timeline for track_order responses.
 */
export function buildOrderTimeline(
  placedAt: Date,
  currentStatus: OrderStatus,
  cancelledAt: Date | null,
  offsets: OrderStageOffsets = DEFAULT_ORDER_STAGE_OFFSETS,
): OrderTimelineEntry[] {
  const placedAtMs = placedAt instanceof Date ? placedAt.getTime() : new Date(placedAt).getTime();

  const stageTimestamps: readonly Date[] = [
    new Date(placedAtMs),
    new Date(placedAtMs + offsets[0] * 1000),
    new Date(placedAtMs + offsets[1] * 1000),
    new Date(placedAtMs + offsets[2] * 1000),
    new Date(placedAtMs + offsets[3] * 1000),
  ];

  if (currentStatus === 'CANCELLED') {
    const cancelledAtMs =
      cancelledAt !== null
        ? cancelledAt instanceof Date
          ? cancelledAt.getTime()
          : new Date(cancelledAt).getTime()
        : placedAtMs;

    const entries: OrderTimelineEntry[] = ORDER_LIFECYCLE_SEQUENCE.map((status, index) => {
      const stageTime = stageTimestamps[index]!;
      const completed = index === 0 || stageTime.getTime() <= cancelledAtMs;
      return {
        status,
        at: stageTime.toISOString(),
        completed,
      };
    });

    entries.push({
      status: 'CANCELLED',
      at: new Date(cancelledAtMs).toISOString(),
      completed: true,
    });

    return entries;
  }

  const currentIndex = ORDER_LIFECYCLE_SEQUENCE.indexOf(currentStatus);

  return ORDER_LIFECYCLE_SEQUENCE.map((status, index) => ({
    status,
    at: stageTimestamps[index]!.toISOString(),
    completed: index <= currentIndex,
  }));
}

/**
 * Derive current status from placed_at and persist if it has advanced.
 * Guarded against overwriting CANCELLED rows under concurrency.
 */
export async function deriveAndPersistOrderStatus(
  orderRow: OrderRow,
  clientOrPool: Pool | PoolClient = getPool(),
  now: Date = new Date(),
): Promise<OrderRow> {
  if (orderRow.status === 'CANCELLED') {
    return orderRow;
  }

  const offsets = getEnv().orderStageOffsetsSeconds;
  const derived = deriveOrderStatus(orderRow, offsets, now);

  if (derived === orderRow.status) {
    return orderRow;
  }

  const result = await clientOrPool.query<OrderRow>(
    `UPDATE orders
     SET status = $1, updated_at = now()
     WHERE id = $2 AND status <> 'CANCELLED'
     RETURNING *`,
    [derived, orderRow.id],
  );

  if (result.rows[0] !== undefined) {
    return result.rows[0];
  }

  const current = await clientOrPool.query<OrderRow>(
    `SELECT * FROM orders WHERE id = $1`,
    [orderRow.id],
  );
  return current.rows[0] ?? orderRow;
}
