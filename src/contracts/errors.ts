export const ERROR_CODES = [
  'INVALID_ARGUMENTS',
  'UNAUTHORIZED',
  'EMAIL_TAKEN',
  'NOT_FOUND',
  'ALLERGEN_VIOLATION',
  'DIET_VIOLATION',
  'RESTAURANT_CLOSED',
  'CART_EMPTY',
  'CART_RESTAURANT_CONFLICT',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_ALREADY_USED',
  'CART_CHANGED',
  'BUDGET_EXCEEDED',
  'HIGH_VALUE_CONFIRMATION_REQUIRED',
  'ORDER_NOT_CANCELLABLE',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  INVALID_ARGUMENTS: 400,
  UNAUTHORIZED: 401,
  EMAIL_TAKEN: 409,
  NOT_FOUND: 404,
  ALLERGEN_VIOLATION: 422,
  DIET_VIOLATION: 422,
  RESTAURANT_CLOSED: 409,
  CART_EMPTY: 409,
  CART_RESTAURANT_CONFLICT: 409,
  CONFIRMATION_INVALID: 400,
  CONFIRMATION_EXPIRED: 409,
  CONFIRMATION_ALREADY_USED: 409,
  CART_CHANGED: 409,
  BUDGET_EXCEEDED: 409,
  HIGH_VALUE_CONFIRMATION_REQUIRED: 409,
  ORDER_NOT_CANCELLABLE: 409,
  INTERNAL_ERROR: 500,
};

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiErrorPayload {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export interface ApiFailure {
  ok: false;
  error: ApiErrorPayload;
}

export type ApiEnvelope<T> = ApiSuccess<T> | ApiFailure;

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>,
    statusOverride?: number,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = statusOverride ?? ERROR_HTTP_STATUS[code];
    this.details = details;
  }

  public toEnvelope(): ApiFailure {
    return fail(this.code, this.message, this.details);
  }
}

export function ok<T>(data: T): ApiSuccess<T> {
  return { ok: true, data };
}

export function fail(
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): ApiFailure {
  return {
    ok: false,
    error: details !== undefined ? { code, message, details } : { code, message },
  };
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function toErrorResponse(error: unknown): { status: number; body: ApiFailure } {
  if (error instanceof AppError) {
    return {
      status: error.status,
      body: error.toEnvelope(),
    };
  }
  return {
    status: 500,
    body: {
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred.',
        details: {},
      },
    },
  };
}
