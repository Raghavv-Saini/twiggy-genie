import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true } as dotenv.DotenvConfigOptions);

export type OrderStageOffsets = readonly [number, number, number, number];

export interface AppEnv {
  databaseUrl: string;
  port: number;
  appBaseUrl: string;
  confirmationTtlSeconds: number;
  confirmationTtlMinutes: number;
  orderStageOffsetsSeconds: OrderStageOffsets;
  tokenTtlDays: number;
  evalTokenTtlHours: number;
  geminiApiKey?: string;
  geminiModelId?: string;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function parsePositiveInt(
  raw: string | undefined,
  defaultValue: number,
  name: string,
  max?: number,
): number {
  const cleaned = emptyToUndefined(raw);
  if (cleaned === undefined) return defaultValue;
  if (!/^\d+$/.test(cleaned)) {
    throw new Error(`Invalid ${name}: expected a positive integer`);
  }
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || (max !== undefined && parsed > max)) {
    throw new Error(
      `Invalid ${name}: expected an integer between 1 and ${max ?? 'MAX_SAFE_INTEGER'}`,
    );
  }
  return parsed;
}

export function parseOrderStageOffsets(raw: string | undefined): OrderStageOffsets {
  const cleaned = emptyToUndefined(raw) ?? '15,45,90,150';
  const parts = cleaned.split(',').map((part) => part.trim());
  if (parts.length !== 4) {
    throw new Error(
      'Invalid ORDER_STAGE_OFFSETS_SECONDS: expected exactly 4 comma-separated integers',
    );
  }

  const values: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      throw new Error(
        'Invalid ORDER_STAGE_OFFSETS_SECONDS: all offsets must be non-negative integers',
      );
    }
    const parsed = Number.parseInt(part, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(
        'Invalid ORDER_STAGE_OFFSETS_SECONDS: all offsets must be non-negative integers',
      );
    }
    values.push(parsed);
  }

  const [a, b, c, d] = values as [number, number, number, number];
  if (!(a < b && b < c && c < d)) {
    throw new Error(
      'Invalid ORDER_STAGE_OFFSETS_SECONDS: offsets must be strictly increasing',
    );
  }

  return [a, b, c, d];
}

const databaseUrlSchema = z
  .string()
  .min(1, 'DATABASE_URL is required')
  .refine(
    (value) => value.startsWith('postgres://') || value.startsWith('postgresql://'),
    'DATABASE_URL must start with postgres:// or postgresql://',
  );

const baseUrlSchema = z.string().url('APP_BASE_URL must be a valid URL');

export function parseEnv(raw: NodeJS.ProcessEnv): AppEnv {
  const rawDbUrl = emptyToUndefined(raw.DATABASE_URL);
  const dbResult = databaseUrlSchema.safeParse(rawDbUrl ?? '');
  if (!dbResult.success) {
    throw new Error(`Invalid DATABASE_URL: ${dbResult.error.issues[0]?.message ?? 'required'}`);
  }

  const port = parsePositiveInt(raw.PORT, 3000, 'PORT', 65535);

  const rawAppBaseUrl = emptyToUndefined(raw.APP_BASE_URL) ?? `http://localhost:${port}`;
  const baseUrlResult = baseUrlSchema.safeParse(rawAppBaseUrl);
  if (!baseUrlResult.success) {
    throw new Error(`Invalid APP_BASE_URL: ${baseUrlResult.error.issues[0]?.message ?? 'invalid'}`);
  }
  const appBaseUrl = baseUrlResult.data.replace(/\/+$/, '');

  // Support PRD §9 / .env.example CONFIRMATION_TTL_SECONDS (default 600) and CONFIRMATION_TTL_MINUTES (default 10).
  let confirmationTtlSeconds: number;
  if (emptyToUndefined(raw.CONFIRMATION_TTL_SECONDS) !== undefined) {
    confirmationTtlSeconds = parsePositiveInt(
      raw.CONFIRMATION_TTL_SECONDS,
      600,
      'CONFIRMATION_TTL_SECONDS',
    );
  } else if (emptyToUndefined(raw.CONFIRMATION_TTL_MINUTES) !== undefined) {
    const minutes = parsePositiveInt(
      raw.CONFIRMATION_TTL_MINUTES,
      10,
      'CONFIRMATION_TTL_MINUTES',
    );
    confirmationTtlSeconds = minutes * 60;
  } else {
    confirmationTtlSeconds = 600;
  }

  const orderStageOffsetsSeconds = parseOrderStageOffsets(raw.ORDER_STAGE_OFFSETS_SECONDS);

  // Support PRD §9 / .env.example TOKEN_TTL_DAYS (default 7) and AUTH_TOKEN_TTL_DAYS (default 7).
  const tokenTtlDays =
    emptyToUndefined(raw.TOKEN_TTL_DAYS) !== undefined
      ? parsePositiveInt(raw.TOKEN_TTL_DAYS, 7, 'TOKEN_TTL_DAYS')
      : parsePositiveInt(raw.AUTH_TOKEN_TTL_DAYS, 7, 'AUTH_TOKEN_TTL_DAYS');

  const evalTokenTtlHours = parsePositiveInt(
    raw.EVAL_TOKEN_TTL_HOURS,
    24,
    'EVAL_TOKEN_TTL_HOURS',
  );

  // Optional at startup until Wave 4 (Genie agent / evals).
  const geminiApiKey = emptyToUndefined(raw.GEMINI_API_KEY);
  const geminiModelId = emptyToUndefined(raw.GEMINI_MODEL_ID);

  return {
    databaseUrl: dbResult.data,
    port,
    appBaseUrl,
    confirmationTtlSeconds,
    confirmationTtlMinutes: confirmationTtlSeconds / 60,
    orderStageOffsetsSeconds,
    tokenTtlDays,
    evalTokenTtlHours,
    geminiApiKey,
    geminiModelId,
  };
}

let cachedEnv: AppEnv | null = null;

export function loadEnv(): AppEnv {
  cachedEnv = parseEnv(process.env);
  return cachedEnv;
}

export function getEnv(): AppEnv {
  if (cachedEnv === null) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}
