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

export const COMMON_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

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

export interface SignupPayload {
  email: string;
  password: string;
  address?: string;
  city: City;
  diet: Diet;
  allergens: string[];
  default_budget?: number | null;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface UpdateProfilePayload {
  address?: string | null;
  city?: City;
  diet?: Diet;
  allergens?: string[];
  default_budget?: number | null;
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

export interface CancelOrderData {
  order_id: string;
  status: 'CANCELLED';
  cancelled_at: string;
}

export interface ToolTraceItem {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  status: 'pending' | 'ok' | 'error';
  error_code?: string;
  error_message?: string;
  result_summary?: string;
  duration_ms?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  stopped?: boolean;
  error?: string;
  toolTrace: ToolTraceItem[];
  createdAt: number;
}

export interface GenieConversationMessage {
  id: string;
  conversation_id: string;
  turn_index: number;
  role: 'user' | 'assistant';
  content: string;
  tool_trace_json: GenieToolTraceEntry[];
  created_at: string;
}

export interface GenieConversationDetail {
  conversation: {
    id: string;
    turn_count: number;
    updated_at: string;
    pending_confirmation_id?: string | null;
    pending_preview_turn?: number | null;
    pending_high_value?: boolean;
  };
  messages: GenieConversationMessage[];
}

export interface GenieToolTraceEntry {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  error_code?: string;
  error_message?: string;
  result_summary?: string;
  duration_ms?: number;
}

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
        tool_trace?: GenieToolTraceEntry[];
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

export interface ApiErrorEnvelope {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
}
