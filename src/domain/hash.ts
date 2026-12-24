import { createHash } from 'node:crypto';

export interface CartHashItem {
  dish_id: string;
  quantity: number;
  unit_price: number;
}

export function computeCartSnapshotHash(restaurantId: string, items: CartHashItem[]): string {
  const sortedTuples: Array<[string, number, number]> = items
    .map((item): [string, number, number] => [item.dish_id, item.quantity, item.unit_price])
    .sort((a, b) => {
      if (a[0] !== b[0]) {
        return a[0] < b[0] ? -1 : 1;
      }
      if (a[1] !== b[1]) {
        return a[1] - b[1];
      }
      return a[2] - b[2];
    });

  const totalPrice = sortedTuples.reduce((sum, [, qty, price]) => sum + qty * price, 0);
  const canonicalPayload = JSON.stringify({
    restaurant_id: restaurantId,
    items: sortedTuples,
    total_price: totalPrice,
  });

  return createHash('sha256').update(canonicalPayload).digest('hex');
}
