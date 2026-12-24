import {
  HIGH_VALUE_THRESHOLD_INR,
  type Diet,
  type DishBlockedReason,
  type VegType,
} from '../contracts/types.js';
import { AppError } from '../contracts/errors.js';
import { normalizeAllergens } from './normalize.js';

export interface GuardrailDish {
  id: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
}

export interface GuardrailRestaurant {
  id: string;
  is_open: boolean;
  open_hours: string;
}

export interface GuardrailUser {
  diet: Diet;
  allergens: string[];
}

export interface DishEligibilityResult {
  eligible: boolean;
  blocked_reasons: DishBlockedReason[];
}

export function isDietCompatible(diet: Diet, vegType: VegType, jainFriendly: boolean): boolean {
  switch (diet) {
    case 'jain':
      return vegType === 'veg' && jainFriendly === true;
    case 'veg':
      return vegType === 'veg';
    case 'eggetarian':
      return vegType === 'veg' || vegType === 'egg';
    case 'nonveg':
      return true;
  }
}

export function findMatchedAllergens(dishAllergens: string[], userAllergens: string[]): string[] {
  const normalizedUser = new Set(normalizeAllergens(userAllergens));
  if (normalizedUser.size === 0) {
    return [];
  }
  const normalizedDish = normalizeAllergens(dishAllergens);
  return normalizedDish.filter((a) => normalizedUser.has(a));
}

export function evaluateDishEligibility(params: {
  dish: GuardrailDish;
  restaurant: GuardrailRestaurant;
  user: GuardrailUser;
}): DishEligibilityResult {
  const { dish, restaurant, user } = params;
  const blocked_reasons: DishBlockedReason[] = [];

  if (!restaurant.is_open) {
    blocked_reasons.push({
      code: 'RESTAURANT_CLOSED',
      message: `Restaurant ${restaurant.id} is currently closed (open hours: ${restaurant.open_hours}).`,
      details: {
        restaurant_id: restaurant.id,
        open_hours: restaurant.open_hours,
      },
    });
  }

  if (!isDietCompatible(user.diet, dish.veg_type, dish.jain_friendly)) {
    blocked_reasons.push({
      code: 'DIET_VIOLATION',
      message: `Dish ${dish.id} violates your ${user.diet} diet preference.`,
      details: {
        dish_id: dish.id,
        user_diet: user.diet,
        dish_veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
      },
    });
  }

  const matchedAllergens = findMatchedAllergens(dish.allergens, user.allergens);
  if (matchedAllergens.length > 0) {
    blocked_reasons.push({
      code: 'ALLERGEN_VIOLATION',
      message: `Dish ${dish.id} contains excluded allergen(s): ${matchedAllergens.join(', ')}.`,
      details: {
        dish_id: dish.id,
        matched_allergens: matchedAllergens,
      },
    });
  }

  return {
    eligible: blocked_reasons.length === 0,
    blocked_reasons,
  };
}

export function assertDishAllowed(params: {
  dish: GuardrailDish;
  restaurant: GuardrailRestaurant;
  user: GuardrailUser;
}): void {
  const { eligible, blocked_reasons } = evaluateDishEligibility(params);
  if (!eligible) {
    const primary = blocked_reasons[0]!;
    throw new AppError(primary.code, primary.message, primary.details);
  }
}

export function requiresHighValueConfirmation(totalPrice: number): boolean {
  return totalPrice > HIGH_VALUE_THRESHOLD_INR;
}
