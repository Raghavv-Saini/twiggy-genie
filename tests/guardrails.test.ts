import { describe, it, expect } from 'vitest';
import {
  normalizeAllergen,
  normalizeAllergens,
  normalizeCity,
  isUuid,
} from '../src/domain/normalize.js';
import {
  evaluateDishEligibility,
  assertDishAllowed,
  requiresHighValueConfirmation,
} from '../src/domain/guardrails.js';
import { computeCartSnapshotHash } from '../src/domain/hash.js';
import { AppError } from '../src/contracts/errors.js';

describe('normalizeAllergen / normalizeAllergens', () => {
  it('lowercases, trims, and singularizes common allergen aliases', () => {
    expect(normalizeAllergen('Peanuts')).toBe('peanut');
    expect(normalizeAllergen('  PEANUTS  ')).toBe('peanut');
    expect(normalizeAllergen('eggs')).toBe('egg');
    expect(normalizeAllergen('Egg')).toBe('egg');
    expect(normalizeAllergen('tree nuts')).toBe('tree_nut');
    expect(normalizeAllergen('Tree-Nuts')).toBe('tree_nut');
    expect(normalizeAllergen('nuts')).toBe('tree_nut');
    expect(normalizeAllergen('nut')).toBe('tree_nut');
    expect(normalizeAllergen('dairy')).toBe('dairy');
    expect(normalizeAllergen('milk')).toBe('dairy');
    expect(normalizeAllergen('soybeans')).toBe('soy');
    expect(normalizeAllergen('soya')).toBe('soy');
    expect(normalizeAllergen('shellfishes')).toBe('shellfish');
    expect(normalizeAllergen('fish')).toBe('shellfish');
    expect(normalizeAllergen('seafood')).toBe('shellfish');
    expect(normalizeAllergen('prawn')).toBe('shellfish');
    expect(normalizeAllergen('prawns')).toBe('shellfish');
    expect(normalizeAllergen('shrimp')).toBe('shellfish');
    expect(normalizeAllergen('wheat')).toBe('gluten');
  });

  it('normalizes arrays, expands nuts to peanut + tree_nut, and deduplicates aliases', () => {
    expect(normalizeAllergens(['nuts'])).toEqual(['peanut', 'tree_nut']);
    expect(normalizeAllergens(['nut'])).toEqual(['peanut', 'tree_nut']);
    expect(
      normalizeAllergens(['Peanuts', 'peanut', 'Tree Nuts', 'nuts', 'EGGS', '  ']),
    ).toEqual(['peanut', 'tree_nut', 'egg']);
  });
});

describe('normalizeCity', () => {
  it('normalizes canonical cities case-insensitively', () => {
    expect(normalizeCity('bengaluru')).toBe('Bengaluru');
    expect(normalizeCity('MUMBAI')).toBe('Mumbai');
    expect(normalizeCity('  delhi ')).toBe('Delhi');
    expect(normalizeCity('hyderabad')).toBe('Hyderabad');
    expect(normalizeCity('Chennai')).toBe('Chennai');
    expect(normalizeCity('pune')).toBe('Pune');
  });

  it('maps historical and common city aliases to canonical names', () => {
    expect(normalizeCity('Bangalore')).toBe('Bengaluru');
    expect(normalizeCity('bangalore')).toBe('Bengaluru');
    expect(normalizeCity('Bombay')).toBe('Mumbai');
    expect(normalizeCity('Madras')).toBe('Chennai');
    expect(normalizeCity('Poona')).toBe('Pune');
    expect(normalizeCity('New Delhi')).toBe('Delhi');
  });

  it('throws INVALID_ARGUMENTS AppError for unsupported cities', () => {
    expect(() => normalizeCity('Kolkata')).toThrow(AppError);
    try {
      normalizeCity('Kolkata');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('INVALID_ARGUMENTS');
    }
  });
});

describe('isUuid', () => {
  it('accepts valid UUIDs (case-insensitive)', () => {
    expect(isUuid('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isUuid('550E8400-E29B-41D4-A716-446655440000')).toBe(true);
  });

  it('rejects non-UUID strings', () => {
    expect(isUuid('')).toBe(false);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid('550e8400-e29b-41d4-a716-44665544000')).toBe(false);
    expect(isUuid('550e8400e29b41d4a716446655440000')).toBe(false);
    expect(isUuid('R001')).toBe(false);
  });
});

describe('evaluateDishEligibility', () => {
  const baseDish = {
    id: 'D0001',
    veg_type: 'veg' as const,
    jain_friendly: true,
    allergens: [] as string[],
  };
  const openRestaurant = {
    id: 'R001',
    is_open: true,
    open_hours: '09:00-23:00',
  };

  it('marks a compliant open Jain dish as eligible', () => {
    const result = evaluateDishEligibility({
      dish: baseDish,
      restaurant: openRestaurant,
      user: { diet: 'jain', allergens: [] },
    });
    expect(result).toEqual({ eligible: true, blocked_reasons: [] });
  });

  it('blocks veg dish that is not jain_friendly for jain user', () => {
    const result = evaluateDishEligibility({
      dish: { ...baseDish, jain_friendly: false },
      restaurant: openRestaurant,
      user: { diet: 'jain', allergens: [] },
    });
    expect(result.eligible).toBe(false);
    expect(result.blocked_reasons).toHaveLength(1);
    expect(result.blocked_reasons[0]?.code).toBe('DIET_VIOLATION');
    expect(result.blocked_reasons[0]?.details).toMatchObject({
      dish_id: 'D0001',
      user_diet: 'jain',
      dish_veg_type: 'veg',
      jain_friendly: false,
    });
  });

  it('enforces veg, eggetarian, and nonveg diet matrices accurately', () => {
    const vegDish = { ...baseDish, veg_type: 'veg' as const, jain_friendly: false };
    const eggDish = { ...baseDish, veg_type: 'egg' as const, jain_friendly: false };
    const nonvegDish = { ...baseDish, veg_type: 'nonveg' as const, jain_friendly: false };

    // veg allows veg only
    expect(evaluateDishEligibility({ dish: vegDish, restaurant: openRestaurant, user: { diet: 'veg', allergens: [] } }).eligible).toBe(true);
    expect(evaluateDishEligibility({ dish: eggDish, restaurant: openRestaurant, user: { diet: 'veg', allergens: [] } }).eligible).toBe(false);
    expect(evaluateDishEligibility({ dish: nonvegDish, restaurant: openRestaurant, user: { diet: 'veg', allergens: [] } }).eligible).toBe(false);

    // eggetarian allows veg and egg
    expect(evaluateDishEligibility({ dish: vegDish, restaurant: openRestaurant, user: { diet: 'eggetarian', allergens: [] } }).eligible).toBe(true);
    expect(evaluateDishEligibility({ dish: eggDish, restaurant: openRestaurant, user: { diet: 'eggetarian', allergens: [] } }).eligible).toBe(true);
    expect(evaluateDishEligibility({ dish: nonvegDish, restaurant: openRestaurant, user: { diet: 'eggetarian', allergens: [] } }).eligible).toBe(false);

    // nonveg allows all
    expect(evaluateDishEligibility({ dish: vegDish, restaurant: openRestaurant, user: { diet: 'nonveg', allergens: [] } }).eligible).toBe(true);
    expect(evaluateDishEligibility({ dish: eggDish, restaurant: openRestaurant, user: { diet: 'nonveg', allergens: [] } }).eligible).toBe(true);
    expect(evaluateDishEligibility({ dish: nonvegDish, restaurant: openRestaurant, user: { diet: 'nonveg', allergens: [] } }).eligible).toBe(true);
  });

  it('blocks jain even when dish somehow has jain_friendly=true but veg_type!=veg', () => {
    const result = evaluateDishEligibility({
      dish: { ...baseDish, veg_type: 'egg', jain_friendly: true },
      restaurant: openRestaurant,
      user: { diet: 'jain', allergens: [] },
    });
    expect(result.eligible).toBe(false);
    expect(result.blocked_reasons[0]?.code).toBe('DIET_VIOLATION');
  });

  it('detects normalized allergen alias overlap', () => {
    const result = evaluateDishEligibility({
      dish: { ...baseDish, allergens: ['peanut', 'tree_nut'] },
      restaurant: openRestaurant,
      user: { diet: 'veg', allergens: ['Peanuts', 'Nuts'] },
    });
    expect(result.eligible).toBe(false);
    expect(result.blocked_reasons[0]?.code).toBe('ALLERGEN_VIOLATION');
    expect(result.blocked_reasons[0]?.details).toMatchObject({
      dish_id: 'D0001',
      matched_allergens: ['peanut', 'tree_nut'],
    });
  });

  it('flags closed restaurant and accumulates multiple blocked reasons', () => {
    const result = evaluateDishEligibility({
      dish: { id: 'D0009', veg_type: 'nonveg', jain_friendly: false, allergens: ['peanut'] },
      restaurant: { id: 'R009', is_open: false, open_hours: '11:00-22:00' },
      user: { diet: 'jain', allergens: ['peanuts'] },
    });
    expect(result.eligible).toBe(false);
    const codes = result.blocked_reasons.map((r) => r.code);
    expect(codes).toContain('RESTAURANT_CLOSED');
    expect(codes).toContain('DIET_VIOLATION');
    expect(codes).toContain('ALLERGEN_VIOLATION');
  });
});

describe('assertDishAllowed', () => {
  const openRestaurant = { id: 'R001', is_open: true, open_hours: '09:00-23:00' };
  const closedRestaurant = { id: 'R002', is_open: false, open_hours: '10:00-20:00' };

  it('does not throw when dish is eligible', () => {
    expect(() =>
      assertDishAllowed({
        dish: { id: 'D0001', veg_type: 'veg', jain_friendly: true, allergens: [] },
        restaurant: openRestaurant,
        user: { diet: 'jain', allergens: ['peanut'] },
      }),
    ).not.toThrow();
  });

  it('throws RESTAURANT_CLOSED when restaurant is closed', () => {
    try {
      assertDishAllowed({
        dish: { id: 'D0001', veg_type: 'veg', jain_friendly: true, allergens: [] },
        restaurant: closedRestaurant,
        user: { diet: 'veg', allergens: [] },
      });
      expect.fail('Expected AppError to be thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('RESTAURANT_CLOSED');
      expect((err as AppError).details).toMatchObject({
        restaurant_id: 'R002',
        open_hours: '10:00-20:00',
      });
    }
  });

  it('throws DIET_VIOLATION when diet does not match', () => {
    try {
      assertDishAllowed({
        dish: { id: 'D0002', veg_type: 'veg', jain_friendly: false, allergens: [] },
        restaurant: openRestaurant,
        user: { diet: 'jain', allergens: [] },
      });
      expect.fail('Expected AppError to be thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('DIET_VIOLATION');
    }
  });

  it('throws ALLERGEN_VIOLATION when allergen overlaps', () => {
    try {
      assertDishAllowed({
        dish: { id: 'D0003', veg_type: 'veg', jain_friendly: true, allergens: ['tree_nut'] },
        restaurant: openRestaurant,
        user: { diet: 'jain', allergens: ['tree nuts'] },
      });
      expect.fail('Expected AppError to be thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('ALLERGEN_VIOLATION');
      expect((err as AppError).details).toMatchObject({
        dish_id: 'D0003',
        matched_allergens: ['tree_nut'],
      });
    }
  });
});

describe('requiresHighValueConfirmation', () => {
  it('returns true only when totalPrice is strictly greater than 2000', () => {
    expect(requiresHighValueConfirmation(2000)).toBe(false);
    expect(requiresHighValueConfirmation(1999)).toBe(false);
    expect(requiresHighValueConfirmation(2001)).toBe(true);
    expect(requiresHighValueConfirmation(3500)).toBe(true);
  });
});

describe('computeCartSnapshotHash', () => {
  it('returns a deterministic 64-char SHA-256 hex string regardless of item order', () => {
    const hashA = computeCartSnapshotHash('R001', [
      { dish_id: 'D0002', quantity: 1, unit_price: 250 },
      { dish_id: 'D0001', quantity: 2, unit_price: 150 },
    ]);
    const hashB = computeCartSnapshotHash('R001', [
      { dish_id: 'D0001', quantity: 2, unit_price: 150 },
      { dish_id: 'D0002', quantity: 1, unit_price: 250 },
    ]);

    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it('changes when restaurant_id, quantity, unit_price, or dish_id changes', () => {
    const base = computeCartSnapshotHash('R001', [
      { dish_id: 'D0001', quantity: 2, unit_price: 150 },
    ]);
    const diffRestaurant = computeCartSnapshotHash('R002', [
      { dish_id: 'D0001', quantity: 2, unit_price: 150 },
    ]);
    const diffQuantity = computeCartSnapshotHash('R001', [
      { dish_id: 'D0001', quantity: 3, unit_price: 150 },
    ]);
    const diffPrice = computeCartSnapshotHash('R001', [
      { dish_id: 'D0001', quantity: 2, unit_price: 151 },
    ]);
    const diffDish = computeCartSnapshotHash('R001', [
      { dish_id: 'D0002', quantity: 2, unit_price: 150 },
    ]);

    expect(diffRestaurant).not.toBe(base);
    expect(diffQuantity).not.toBe(base);
    expect(diffPrice).not.toBe(base);
    expect(diffDish).not.toBe(base);
  });
});
