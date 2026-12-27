import { z } from 'zod';
import {
  CITIES,
  DIETS,
  ORDER_STATUSES,
  VEG_TYPES,
  type McpToolName,
} from './types.js';

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

const nonEmptyString = z.string().trim().min(1);
const positiveInt = z.number().int().min(1);
const spiceBound = z.number().int().min(0).max(5);
const uuidString = z.string().uuid();

const queryBoolean = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((value) => value === true || value === 'true' || value === '1');

const queryNumber = z.coerce.number().finite();
const queryInt = z.coerce.number().int();

export const MAX_CART_ITEM_QUANTITY = 50;
export const MAX_ALLERGENS_PER_USER = 20;
export const MAX_ALLERGEN_LENGTH = 64;

const quantityInput = positiveInt.max(MAX_CART_ITEM_QUANTITY);
const allergenInput = z.string().trim().min(1).max(MAX_ALLERGEN_LENGTH);
const allergensInput = z.array(allergenInput).max(MAX_ALLERGENS_PER_USER);

function hasCompleteLatLngPair(data: {
  lat?: number | null;
  lng?: number | null;
}): boolean {
  const hasLat = data.lat !== undefined;
  const hasLng = data.lng !== undefined;
  if (hasLat !== hasLng) {
    return false;
  }
  if (!hasLat) {
    return true;
  }
  return (data.lat === null) === (data.lng === null);
}

const LAT_LNG_PAIR_MESSAGE = 'lat and lng must be provided together';

// ---------------------------------------------------------------------------
// Auth & Profile REST schemas (PRD §4)
// ---------------------------------------------------------------------------

export const signupSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(8).max(128),
    address: z.string().trim().min(1).max(300).optional(),
    city: nonEmptyString,
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    diet: z.enum(DIETS),
    allergens: allergensInput.default([]),
    default_budget: positiveInt.nullable().optional(),
  })
  .strict()
  .refine(hasCompleteLatLngPair, {
    message: LAT_LNG_PAIR_MESSAGE,
    path: ['lat'],
  });

export const loginSchema = z
  .object({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

export const updateProfileSchema = z
  .object({
    address: z.string().trim().min(1).max(300).nullable().optional(),
    city: nonEmptyString.optional(),
    lat: z.number().finite().min(-90).max(90).nullable().optional(),
    lng: z.number().finite().min(-180).max(180).nullable().optional(),
    diet: z.enum(DIETS).optional(),
    allergens: allergensInput.optional(),
    default_budget: positiveInt.nullable().optional(),
  })
  .strict()
  .refine(hasCompleteLatLngPair, {
    message: LAT_LNG_PAIR_MESSAGE,
    path: ['lat'],
  });

export const evalTokenSchema = z
  .object({
    diet: z.enum(DIETS),
    allergens: allergensInput.default([]),
    city: nonEmptyString,
    budget: z.number().int().positive().nullable().optional(),
  })
  .strip();

// ---------------------------------------------------------------------------
// REST query & body schemas (PRD §4)
// ---------------------------------------------------------------------------

export const restaurantSearchQuerySchema = z
  .object({
    cuisine: z.string().trim().min(1).optional(),
    veg: queryBoolean.optional(),
    query: z.string().trim().min(1).optional(),
    max_price: queryNumber.positive().optional(),
    min_rating: queryNumber.min(0).max(5).optional(),
    max_eta: queryInt.positive().optional(),
    min_spice: queryInt.min(0).max(5).optional(),
    max_spice: queryInt.min(0).max(5).optional(),
    open_only: queryBoolean.optional().default(true),
    limit: queryInt.min(1).max(50).optional().default(20),
  })
  .strict()
  .refine(
    (data) =>
      data.min_spice === undefined ||
      data.max_spice === undefined ||
      data.min_spice <= data.max_spice,
    { message: 'min_spice must be less than or equal to max_spice', path: ['min_spice'] },
  );

export const menuQuerySchema = z
  .object({
    max_price: queryNumber.positive().optional(),
    min_spice: queryInt.min(0).max(5).optional(),
    max_spice: queryInt.min(0).max(5).optional(),
    query: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.min_spice === undefined ||
      data.max_spice === undefined ||
      data.min_spice <= data.max_spice,
    { message: 'min_spice must be less than or equal to max_spice', path: ['min_spice'] },
  );

export const restaurantIdParamSchema = z
  .object({
    id: nonEmptyString,
  })
  .strict();

export const dishIdParamSchema = z
  .object({
    dishId: nonEmptyString,
  })
  .strict();

export const orderIdParamSchema = z
  .object({
    id: uuidString,
  })
  .strict();

export const addCartItemBodySchema = z
  .object({
    dish_id: nonEmptyString,
    quantity: quantityInput,
  })
  .strict();

export const updateCartItemBodySchema = z
  .object({
    quantity: quantityInput,
  })
  .strict();

export const placeOrderBodySchema = z
  .object({
    confirmation_id: nonEmptyString,
    high_value_confirmed: z.boolean().optional(),
  })
  .strict();

export const genieChatBodySchema = z
  .object({
    conversation_id: uuidString.optional(),
    message: z.string().trim().min(1).max(4000),
  })
  .strict();

// ---------------------------------------------------------------------------
// MCP tool input schemas (all 10 tools, PRD §4)
// ---------------------------------------------------------------------------

export const searchRestaurantsInputObjectSchema = z
  .object({
    cuisine: z.string().trim().min(1).optional(),
    veg: z.boolean().optional(),
    query: z.string().trim().min(1).optional(),
    max_price: z.number().finite().positive().optional(),
    min_rating: z.number().finite().min(0).max(5).optional(),
    max_eta: z.number().int().positive().optional(),
    min_spice: spiceBound.optional(),
    max_spice: spiceBound.optional(),
    open_only: z.boolean().optional().default(true),
    limit: z.number().int().min(1).max(50).optional().default(20),
  })
  .strict();

export const searchRestaurantsInputSchema = searchRestaurantsInputObjectSchema.refine(
  (data) =>
    data.min_spice === undefined ||
    data.max_spice === undefined ||
    data.min_spice <= data.max_spice,
  { message: 'min_spice must be less than or equal to max_spice', path: ['min_spice'] },
);

export const getMenuInputObjectSchema = z
  .object({
    restaurant_id: nonEmptyString,
    max_price: z.number().finite().positive().optional(),
    min_spice: spiceBound.optional(),
    max_spice: spiceBound.optional(),
    query: z.string().trim().min(1).optional(),
  })
  .strict();

export const getMenuInputSchema = getMenuInputObjectSchema.refine(
  (data) =>
    data.min_spice === undefined ||
    data.max_spice === undefined ||
    data.min_spice <= data.max_spice,
  { message: 'min_spice must be less than or equal to max_spice', path: ['min_spice'] },
);

export const addToCartInputSchema = z
  .object({
    dish_id: nonEmptyString,
    quantity: quantityInput,
  })
  .strict();

export const updateCartItemInputSchema = z
  .object({
    dish_id: nonEmptyString,
    quantity: quantityInput,
  })
  .strict();

export const removeFromCartInputSchema = z
  .object({
    dish_id: nonEmptyString,
  })
  .strict();

export const viewCartInputSchema = z.object({}).strict();

export const previewOrderInputSchema = z.object({}).strict();

export const placeOrderInputSchema = z
  .object({
    confirmation_id: nonEmptyString,
    high_value_confirmed: z.boolean().optional(),
  })
  .strict();

export const trackOrderInputSchema = z
  .object({
    order_id: uuidString,
  })
  .strict();

export const cancelOrderInputSchema = z
  .object({
    order_id: uuidString,
  })
  .strict();

export const MCP_TOOL_INPUT_SCHEMAS: Record<McpToolName, z.ZodTypeAny> = {
  search_restaurants: searchRestaurantsInputSchema,
  get_menu: getMenuInputSchema,
  add_to_cart: addToCartInputSchema,
  update_cart_item: updateCartItemInputSchema,
  remove_from_cart: removeFromCartInputSchema,
  view_cart: viewCartInputSchema,
  preview_order: previewOrderInputSchema,
  place_order: placeOrderInputSchema,
  track_order: trackOrderInputSchema,
  cancel_order: cancelOrderInputSchema,
};

export const MCP_TOOL_INPUT_SHAPES: Record<McpToolName, z.ZodRawShape> = {
  search_restaurants: searchRestaurantsInputObjectSchema.shape,
  get_menu: getMenuInputObjectSchema.shape,
  add_to_cart: addToCartInputSchema.shape,
  update_cart_item: updateCartItemInputSchema.shape,
  remove_from_cart: removeFromCartInputSchema.shape,
  view_cart: viewCartInputSchema.shape,
  preview_order: previewOrderInputSchema.shape,
  place_order: placeOrderInputSchema.shape,
  track_order: trackOrderInputSchema.shape,
  cancel_order: cancelOrderInputSchema.shape,
};

// ---------------------------------------------------------------------------
// MCP tool per-tool output schemas (matching exact `data` shapes in types.ts)
// ---------------------------------------------------------------------------

const restaurantInfoOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.enum(CITIES),
  cuisine: z.string(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  eta_minutes: z.number(),
  long_eta_flag: z.boolean(),
});

const matchingDishOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  price: z.number(),
  rating: z.number(),
});

const restaurantSummaryOutputSchema = restaurantInfoOutputSchema.extend({
  price_band: z.number(),
  matching_dish_count: z.number().int(),
  matching_dishes: z.array(matchingDishOutputSchema),
});

const dishBlockedReasonOutputSchema = z.object({
  code: z.enum(['ALLERGEN_VIOLATION', 'DIET_VIOLATION', 'RESTAURANT_CLOSED']),
  message: z.string(),
  details: z.record(z.unknown()).optional(),
});

const dishSummaryOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
  rating: z.number(),
  eligible: z.boolean(),
  blocked_reasons: z.array(dishBlockedReasonOutputSchema),
});

const lineItemOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  unit_price: z.number(),
  line_total: z.number(),
});

const cartViewOutputSchema = z.object({
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(lineItemOutputSchema),
  total_price: z.number(),
  eta_minutes: z.number(),
});

const orderTimelineEntryOutputSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  at: z.string(),
  completed: z.boolean(),
});

export const searchRestaurantsOutputSchema = z.object({
  restaurants: z.array(restaurantSummaryOutputSchema),
});

export const getMenuOutputSchema = z.object({
  restaurant: restaurantInfoOutputSchema,
  dishes: z.array(dishSummaryOutputSchema),
});

export const addToCartOutputSchema = z.object({
  cart: cartViewOutputSchema,
});

export const updateCartItemOutputSchema = z.object({
  cart: cartViewOutputSchema,
});

export const removeFromCartOutputSchema = z.object({
  cart: cartViewOutputSchema.nullable(),
});

export const viewCartOutputSchema = z.object({
  cart: cartViewOutputSchema.nullable(),
});

export const previewOrderOutputSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(lineItemOutputSchema),
  total_price: z.number(),
  eta_minutes: z.number(),
  exceeds_profile_budget: z.boolean(),
  profile_budget: z.number().nullable(),
  requires_high_value_confirmation: z.boolean(),
});

export const placeOrderOutputSchema = z.object({
  order_id: z.string(),
  status: z.enum(ORDER_STATUSES),
  restaurant_id: z.string(),
  items: z.array(lineItemOutputSchema),
  total_price: z.number(),
  eta_minutes: z.number(),
  placed_at: z.string(),
});

export const trackOrderOutputSchema = z.object({
  order_id: z.string(),
  status: z.enum(ORDER_STATUSES),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(lineItemOutputSchema),
  total_price: z.number(),
  eta_minutes: z.number(),
  timeline: z.array(orderTimelineEntryOutputSchema),
});

export const cancelOrderOutputSchema = z.object({
  order_id: z.string(),
  status: z.literal('CANCELLED'),
  cancelled_at: z.string(),
});

export const MCP_TOOL_OUTPUT_SCHEMAS: Record<McpToolName, z.AnyZodObject> = {
  search_restaurants: searchRestaurantsOutputSchema,
  get_menu: getMenuOutputSchema,
  add_to_cart: addToCartOutputSchema,
  update_cart_item: updateCartItemOutputSchema,
  remove_from_cart: removeFromCartOutputSchema,
  view_cart: viewCartOutputSchema,
  preview_order: previewOrderOutputSchema,
  place_order: placeOrderOutputSchema,
  track_order: trackOrderOutputSchema,
  cancel_order: cancelOrderOutputSchema,
};

export const mcpToolOutputSchema = z.object({
  ok: z.boolean(),
  data: z.any().optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      details: z.record(z.unknown()).optional(),
    })
    .optional(),
});

// ---------------------------------------------------------------------------
// Inferred input types
// ---------------------------------------------------------------------------

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type EvalTokenInput = z.infer<typeof evalTokenSchema>;
export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsInputSchema>;
export type GetMenuInput = z.infer<typeof getMenuInputSchema>;
export type AddToCartInput = z.infer<typeof addToCartInputSchema>;
export type UpdateCartItemInput = z.infer<typeof updateCartItemInputSchema>;
export type RemoveFromCartInput = z.infer<typeof removeFromCartInputSchema>;
export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;
export type TrackOrderInput = z.infer<typeof trackOrderInputSchema>;
export type CancelOrderInput = z.infer<typeof cancelOrderInputSchema>;
export type GenieChatInput = z.infer<typeof genieChatBodySchema>;
