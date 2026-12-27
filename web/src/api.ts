import type {
  ApiErrorEnvelope,
  ApiSuccessEnvelope,
  AuthResponse,
  CancelOrderData,
  CartView,
  GenieConversationDetail,
  GenieSseEvent,
  LoginPayload,
  OrderSummary,
  PublicUser,
  SignupPayload,
  UpdateProfilePayload,
} from './types';

const TOKEN_STORAGE_KEY = 'twiggy_genie_token';
const CONVERSATION_STORAGE_PREFIX = 'twiggy_genie_conversation:';

let onUnauthorizedHandler: (() => void) | null = null;

export function setOnUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (e.g. private mode restrictions)
  }
}

export function getStoredConversationId(userId: string): string | null {
  try {
    return window.localStorage.getItem(`${CONVERSATION_STORAGE_PREFIX}${userId}`);
  } catch {
    return null;
  }
}

export function setStoredConversationId(
  userId: string,
  conversationId: string | null,
): void {
  try {
    const key = `${CONVERSATION_STORAGE_PREFIX}${userId}`;
    if (conversationId) {
      window.localStorage.setItem(key, conversationId);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors (e.g. private mode restrictions)
  }
}

export function getConversation(
  conversationId: string,
  signal?: AbortSignal,
): Promise<GenieConversationDetail> {
  return requestJson<GenieConversationDetail>(
    `/api/genie/conversations/${encodeURIComponent(conversationId)}`,
    { signal },
  );
}

export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = status;
  }
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  requireAuth = true,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (requireAuth) {
    const token = getStoredToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  if (response.status === 401 && requireAuth) {
    onUnauthorizedHandler?.();
  }

  let payload: ApiSuccessEnvelope<T> | ApiErrorEnvelope | null = null;
  try {
    payload = (await response.json()) as ApiSuccessEnvelope<T> | ApiErrorEnvelope;
  } catch {
    // Non-JSON response fallback
  }

  if (!response.ok || !payload || !payload.ok) {
    const errorCode =
      payload && !payload.ok ? payload.error.code : `HTTP_${response.status}`;
    const errorMessage =
      payload && !payload.ok
        ? payload.error.message
        : `Request failed with status ${response.status}.`;
    throw new ApiRequestError(errorCode, errorMessage, response.status);
  }

  return payload.data;
}

export function signup(payload: SignupPayload): Promise<AuthResponse> {
  return requestJson<AuthResponse>(
    '/api/auth/signup',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    false,
  );
}

export function login(payload: LoginPayload): Promise<AuthResponse> {
  return requestJson<AuthResponse>(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    false,
  );
}

export function logout(): Promise<{ logged_out: boolean }> {
  return requestJson<{ logged_out: boolean }>('/api/auth/logout', {
    method: 'POST',
  });
}

export function getProfile(): Promise<{ user: PublicUser }> {
  return requestJson<{ user: PublicUser }>('/api/profile');
}

export function updateProfile(
  payload: UpdateProfilePayload,
): Promise<{ user: PublicUser }> {
  return requestJson<{ user: PublicUser }>('/api/profile', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function getCart(): Promise<{ cart: CartView | null }> {
  return requestJson<{ cart: CartView | null }>('/api/cart');
}

export function updateCartItemQuantity(
  dishId: string,
  quantity: number,
): Promise<{ cart: CartView }> {
  return requestJson<{ cart: CartView }>(
    `/api/cart/items/${encodeURIComponent(dishId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    },
  );
}

export function removeCartItem(
  dishId: string,
): Promise<{ cart: CartView | null }> {
  return requestJson<{ cart: CartView | null }>(
    `/api/cart/items/${encodeURIComponent(dishId)}`,
    {
      method: 'DELETE',
    },
  );
}

export function getOrders(): Promise<{ orders: OrderSummary[] }> {
  return requestJson<{ orders: OrderSummary[] }>('/api/orders');
}

export function cancelOrder(orderId: string): Promise<CancelOrderData> {
  return requestJson<CancelOrderData>(
    `/api/orders/${encodeURIComponent(orderId)}/cancel`,
    {
      method: 'POST',
    },
  );
}

function parseSseBlock(block: string): GenieSseEvent | null {
  const lines = block.split('\n');
  let eventName = '';
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
  }

  if (!eventName || dataLines.length === 0) return null;

  try {
    const data = JSON.parse(dataLines.join('\n')) as unknown;
    return { event: eventName, data } as GenieSseEvent;
  } catch {
    return null;
  }
}

export async function streamGenieChat(params: {
  message: string;
  conversationId?: string;
  signal?: AbortSignal;
  onEvent: (event: GenieSseEvent) => void;
}): Promise<void> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const body: { message: string; conversation_id?: string } = {
    message: params.message,
  };
  if (params.conversationId) {
    body.conversation_id = params.conversationId;
  }

  const response = await fetch('/api/genie/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (response.status === 401) {
    onUnauthorizedHandler?.();
    throw new ApiRequestError('UNAUTHORIZED', 'Session expired. Please log in again.', 401);
  }

  if (!response.ok) {
    let message = `Chat request failed (${response.status}).`;
    let code = `HTTP_${response.status}`;
    try {
      const payload = (await response.json()) as ApiErrorEnvelope;
      if (payload && !payload.ok && payload.error) {
        code = payload.error.code;
        message = payload.error.message;
      }
    } catch {
      // Ignore parse error
    }
    throw new ApiRequestError(code, message, response.status);
  }

  if (!response.body) {
    throw new ApiRequestError('STREAM_ERROR', 'Response body stream is unavailable.', 500);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed = parseSseBlock(block);
        if (parsed) {
          params.onEvent(parsed);
        }
        boundary = buffer.indexOf('\n\n');
      }
    }

    buffer += decoder.decode().replace(/\r\n/g, '\n');
    const trailing = buffer.trim();
    if (trailing) {
      const parsed = parseSseBlock(trailing);
      if (parsed) {
        params.onEvent(parsed);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
