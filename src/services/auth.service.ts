import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import type { ZodError } from 'zod';
import { getEnv } from '../config/env.js';
import { AppError } from '../contracts/errors.js';
import {
  evalTokenSchema,
  loginSchema,
  signupSchema,
} from '../contracts/schemas.js';
import type {
  AuthResponse,
  EvalTokenResponse,
  PublicUser,
  UserRow,
} from '../contracts/types.js';
import { getPool } from '../db/pool.js';
import { normalizeAllergens, normalizeCity } from '../domain/normalize.js';

const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEYLEN = 64;
const TOKEN_BYTES = 32;
// Constant dummy hash used to keep login response timing uniform when email is not found.
const DUMMY_PASSWORD_HASH = `${'0'.repeat(SCRYPT_SALT_BYTES * 2)}:${'0'.repeat(SCRYPT_KEYLEN * 2)}`;

const USER_SELECT_COLUMNS =
  'id, email, address, city, lat, lng, diet, allergens, default_budget, created_at';
const LOGIN_USER_SELECT_COLUMNS = `${USER_SELECT_COLUMNS}, password_hash`;

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keylen, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

export function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function generateOpaqueToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN);
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string | null,
): Promise<boolean> {
  if (!storedHash) {
    return false;
  }

  const separatorIndex = storedHash.indexOf(':');
  if (separatorIndex <= 0 || separatorIndex === storedHash.length - 1) {
    return false;
  }

  const saltHex = storedHash.slice(0, separatorIndex);
  const keyHex = storedHash.slice(separatorIndex + 1);
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(keyHex)) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expectedKey = Buffer.from(keyHex, 'hex');
  if (salt.length === 0 || expectedKey.length === 0) {
    return false;
  }

  const derivedKey = await scryptAsync(password, salt, expectedKey.length);
  if (derivedKey.length !== expectedKey.length) {
    return false;
  }

  return timingSafeEqual(derivedKey, expectedKey);
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    address: row.address,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: row.allergens,
    default_budget: row.default_budget,
    created_at:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export function zodErrorToAppError(error: ZodError): AppError {
  const issue = error.issues[0];
  const field = issue && issue.path.length > 0 ? issue.path.join('.') : undefined;
  const message = issue?.message ?? 'Invalid arguments.';
  const details: Record<string, unknown> = {
    reason: issue?.code ?? 'invalid_type',
  };
  if (field !== undefined) {
    details.field = field;
  }
  return new AppError('INVALID_ARGUMENTS', message, details);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

export async function signup(input: unknown): Promise<AuthResponse> {
  const parsedResult = signupSchema.safeParse(input);
  if (!parsedResult.success) {
    throw zodErrorToAppError(parsedResult.error);
  }
  const parsed = parsedResult.data;

  const email = parsed.email.toLowerCase();
  const city = normalizeCity(parsed.city);
  const allergens = normalizeAllergens(parsed.allergens);
  const passwordHash = await hashPassword(parsed.password);
  const userId = randomUUID();
  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  const tokenId = randomUUID();
  const tokenTtlDays = getEnv().tokenTtlDays;

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userResult = await client.query<UserRow>(
      `INSERT INTO users (id, email, password_hash, address, city, lat, lng, diet, allergens, default_budget)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${USER_SELECT_COLUMNS}`,
      [
        userId,
        email,
        passwordHash,
        parsed.address ?? null,
        city,
        parsed.lat ?? null,
        parsed.lng ?? null,
        parsed.diet,
        allergens,
        parsed.default_budget ?? null,
      ],
    );

    const userRow = userResult.rows[0];
    if (!userRow) {
      throw new Error('Failed to insert user row.');
    }

    await client.query(
      `INSERT INTO user_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + ($4::integer * interval '1 day'))`,
      [tokenId, userId, tokenHash, tokenTtlDays],
    );

    await client.query('COMMIT');

    return {
      user: toPublicUser(userRow),
      token: rawToken,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (isUniqueViolation(error)) {
      throw new AppError('EMAIL_TAKEN', 'An account with this email already exists.', {
        field: 'email',
      });
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function login(input: unknown): Promise<AuthResponse> {
  const parsedResult = loginSchema.safeParse(input);
  if (!parsedResult.success) {
    throw zodErrorToAppError(parsedResult.error);
  }
  const parsed = parsedResult.data;

  const email = parsed.email.toLowerCase();
  const pool = getPool();

  const userResult = await pool.query<UserRow>(
    `SELECT ${LOGIN_USER_SELECT_COLUMNS}
     FROM users
     WHERE email = $1`,
    [email],
  );

  const userRow = userResult.rows[0];
  if (!userRow) {
    await verifyPassword(parsed.password, DUMMY_PASSWORD_HASH);
    throw new AppError('UNAUTHORIZED', 'Invalid email or password.');
  }
  if (!(await verifyPassword(parsed.password, userRow.password_hash))) {
    throw new AppError('UNAUTHORIZED', 'Invalid email or password.');
  }

  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  const tokenId = randomUUID();
  const tokenTtlDays = getEnv().tokenTtlDays;

  await pool.query(
    `INSERT INTO user_tokens (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + ($4::integer * interval '1 day'))`,
    [tokenId, userRow.id, tokenHash, tokenTtlDays],
  );

  return {
    user: toPublicUser(userRow),
    token: rawToken,
  };
}

export async function logout(rawToken: string): Promise<void> {
  if (!rawToken || rawToken.trim().length === 0) {
    return;
  }
  const tokenHash = hashToken(rawToken);
  const pool = getPool();
  await pool.query(
    `UPDATE user_tokens
     SET revoked_at = now()
     WHERE token_hash = $1 AND revoked_at IS NULL`,
    [tokenHash],
  );
}

export async function createEvalTokenUser(input: unknown): Promise<EvalTokenResponse> {
  const parsedResult = evalTokenSchema.safeParse(input);
  if (!parsedResult.success) {
    throw zodErrorToAppError(parsedResult.error);
  }
  const parsed = parsedResult.data;

  const city = normalizeCity(parsed.city);
  const allergens = normalizeAllergens(parsed.allergens);
  const userId = randomUUID();
  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  const tokenId = randomUUID();
  const evalTokenTtlHours = getEnv().evalTokenTtlHours;

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO users (id, email, password_hash, address, city, lat, lng, diet, allergens, default_budget)
       VALUES ($1, NULL, NULL, NULL, $2, NULL, NULL, $3, $4, $5)`,
      [userId, city, parsed.diet, allergens, parsed.budget ?? null],
    );

    await client.query(
      `INSERT INTO user_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + ($4::integer * interval '1 hour'))`,
      [tokenId, userId, tokenHash, evalTokenTtlHours],
    );

    await client.query('COMMIT');

    return { token: rawToken };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function authenticateBearerToken(rawToken: string): Promise<UserRow> {
  if (!rawToken || rawToken.trim().length === 0) {
    throw new AppError('UNAUTHORIZED', 'Missing or invalid bearer token.');
  }

  const tokenHash = hashToken(rawToken);
  const pool = getPool();
  const result = await pool.query<UserRow>(
    `SELECT u.id, u.email, NULL::text AS password_hash, u.address, u.city, u.lat, u.lng,
            u.diet, u.allergens, u.default_budget, u.created_at
     FROM user_tokens t
     INNER JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1
       AND t.revoked_at IS NULL
       AND t.expires_at > now()`,
    [tokenHash],
  );

  const userRow = result.rows[0];
  if (!userRow) {
    throw new AppError('UNAUTHORIZED', 'Invalid, expired, or revoked bearer token.');
  }

  return userRow;
}
