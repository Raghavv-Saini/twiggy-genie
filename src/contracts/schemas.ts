import { z } from 'zod';
import { DIETS, type McpToolName } from './types.js';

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
    allergens: z.array(z.string().trim().min(1)).default([]),
    default_budget: positiveInt.nullable().optional(),
  })
  .strict();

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
    allergens: z.array(z.string().trim().min(1)).optional(),
    default_budget: positiveInt.nullable().optional(),
  })
  .strict();

export const evalTokenSchema = z
  .object({
    diet: z.enum(DIETS),
    allergens: z.array(z.string().trim().min(1)).default([]),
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
    quantity: positiveInt.max(50),
  })
  .strict();

export const updateCartItemBodySchema = z
  .object({
    quantity: positiveInt.max(50),
  })
  .strict();

export const placeOrderBodySchema = z
  .object({
    confirmation_id: nonEmptyString,
    high_value_confirmed: z.boolean().optional(),
    budget_override_confirmed: z.boolean().optional(),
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

export const searchRestaurantsInputSchema = z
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
  .strict()
  .refine(
    (data) =>
      data.min_spice === undefined ||
      data.max_spice === undefined ||
      data.min_spice <= data.max_spice,
    { message: 'min_spice must be less than or equal to max_spice', path: ['min_spice'] },
  );

export const getMenuInputSchema = z
  .object({
    restaurant_id: nonEmptyString,
    max_price: z.number().finite().positive().optional(),
    min_spice: spiceBound.optional(),
    max_spice: spiceBound.optional(),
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

export const addToCartInputSchema = z
  .object({
    dish_id: nonEmptyString,
    quantity: positiveInt.max(50),
  })
  .strict();

export const updateCartItemInputSchema = z
  .object({
    dish_id: nonEmptyString,
    quantity: positiveInt.max(50),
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
    budget_override_confirmed: z.boolean().optional(),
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
