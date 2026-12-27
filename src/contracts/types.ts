export const CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;
export type City = (typeof CITIES)[number];

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_LIFECYCLE_SEQUENCE = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;
export type OrderLifecycleStage = (typeof ORDER_LIFECYCLE_SEQUENCE)[number];

export const CANCELLABLE_ORDER_STATUSES = ['PLACED', 'ACCEPTED'] as const;
export type CancellableOrderStatus = (typeof CANCELLABLE_ORDER_STATUSES)[number];

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const LONG_ETA_THRESHOLD_MINUTES = 45;

export const MCP_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'update_cart_item',
  'remove_from_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

// ---------------------------------------------------------------------------
// Database row entities (matching PRD §3)
// ---------------------------------------------------------------------------

export interface UserRow {
  id: string;
  email: string | null;
  password_hash: string | null;
  address: string | null;
  city: City;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  default_budget: number | null;
  created_at: Date;
}

export interface RestaurantRow {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string; // Stored raw; NEVER exposed in REST/MCP outputs (D6, D19)
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface UserTokenRow {
  id: string;
  user_id: string;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

export interface OrderConfirmationRow {
  id: string;
  user_id: string;
  cart_snapshot_hash: string;
  total_price: number;
  expires_at: Date;
  used_at: Date | null;
  order_id: string | null;
  created_at: Date;
}

export interface CartRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  updated_at: Date;
}

export interface CartItemRow {
  cart_id: string;
  dish_id: string;
  quantity: number;
  unit_price: number;
}

export interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  confirmation_id: string;
  status: OrderStatus;
  total_price: number;
  eta_minutes: number;
  placed_at: Date;
  cancelled_at: Date | null;
  updated_at: Date;
}

export interface OrderItemRow {
  order_id: string;
  dish_id: string;
  quantity: number;
  unit_price: number;
}

export interface GenieToolTraceEntry {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  error_code?: string;
  result_summary?: string;
  duration_ms?: number;
}

export interface GenieConversationRow {
  id: string;
  user_id: string;
  turn_count: number;
  pending_confirmation_id: string | null;
  pending_preview_turn: number | null;
  pending_high_value: boolean;
  updated_at: Date;
}

export interface GenieMessageRow {
  id: string;
  conversation_id: string;
  turn_index: number;
  role: 'user' | 'assistant';
  content: string;
  tool_trace_json: GenieToolTraceEntry[];
  created_at: Date;
}

// ---------------------------------------------------------------------------
// Public Auth & Profile DTOs
// ---------------------------------------------------------------------------

export interface PublicUser {
  id: string;
  email: string | null;
  address: string | null;
  city: City;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  default_budget: number | null;
  created_at: string;
}

export interface AuthResponse {
  user: PublicUser;
  token: string;
}

export interface EvalTokenResponse {
  token: string;
}

// ---------------------------------------------------------------------------
// Shared REST & MCP output DTOs (restaurants.description is ALWAYS omitted)
// ---------------------------------------------------------------------------

export interface RestaurantInfo {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  rating: number;
  open_hours: string;
  is_open: boolean;
  eta_minutes: number;
  long_eta_flag: boolean;
}

export interface MatchingDishSummary {
  dish_id: string;
  name: string;
  price: number;
  rating: number;
}

export interface RestaurantSummary extends RestaurantInfo {
  price_band: number;
  matching_dish_count: number;
  matching_dishes: MatchingDishSummary[];
}

export interface DishBlockedReason {
  code: 'ALLERGEN_VIOLATION' | 'DIET_VIOLATION' | 'RESTAURANT_CLOSED';
  message: string;
  details?: Record<string, unknown>;
}

export interface DishSummary {
  id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
  eligible: boolean;
  blocked_reasons: DishBlockedReason[];
}

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface CartView {
  restaurant_id: string;
  restaurant_name: string;
  items: CartItemView[];
  total_price: number;
  eta_minutes: number;
}

export interface OrderItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export interface OrderTimelineEntry {
  status: OrderStatus;
  at: string;
  completed: boolean;
}

// ---------------------------------------------------------------------------
// MCP tool output `data` shapes (PRD §4)
// ---------------------------------------------------------------------------

export interface SearchRestaurantsData {
  restaurants: RestaurantSummary[];
}

export interface GetMenuData {
  restaurant: RestaurantInfo;
  dishes: DishSummary[];
}

export interface CartData {
  cart: CartView;
}

export interface NullableCartData {
  cart: CartView | null;
}

export interface OrderPreviewData {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItemView[];
  total_price: number;
  eta_minutes: number;
  exceeds_profile_budget: boolean;
  profile_budget: number | null;
  requires_high_value_confirmation: boolean;
}

export interface PlaceOrderData {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  items: OrderItemView[];
  total_price: number;
  eta_minutes: number;
  placed_at: string;
}

export interface TrackOrderData {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItemView[];
  total_price: number;
  eta_minutes: number;
  timeline: OrderTimelineEntry[];
}

export interface CancelOrderData {
  order_id: string;
  status: 'CANCELLED';
  cancelled_at: string;
}

export interface OrderSummary {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItemView[];
  total_price: number;
  eta_minutes: number;
  placed_at: string;
  cancelled_at: string | null;
}

export interface ListOrdersData {
  orders: OrderSummary[];
}

// ---------------------------------------------------------------------------
// Genie SSE stream event types (POST /api/genie/chat)
// ---------------------------------------------------------------------------

export type GenieSseEvent =
  | { event: 'conversation'; data: { conversation_id: string; turn_index: number } }
  | { event: 'tool_call'; data: { call_id: string; name: string; args: Record<string, unknown> } }
  | {
      event: 'tool_result';
      data: {
        call_id: string;
        name: string;
        ok: boolean;
        data?: unknown;
        error?: { code: string; message: string; details?: Record<string, unknown> };
      };
    }
  | { event: 'token'; data: { text: string } }
  | { event: 'cart_update'; data: { cart: CartView | null } }
  | {
      event: 'done';
      data: {
        conversation_id: string;
        turn_index: number;
        reply: string;
        tool_calls: number;
        usage?: {
          prompt_tokens: number;
          candidates_tokens: number;
          total_tokens: number;
        };
      };
    }
  | {
      event: 'error';
      data: {
        code: string;
        message: string;
        details?: Record<string, unknown>;
      };
    };
