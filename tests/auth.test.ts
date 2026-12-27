import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { AppError } from '../src/contracts/errors.js';
import { closePool, getPool } from '../src/db/pool.js';
import { authMiddleware } from '../src/middleware/auth.js';
import {
  authenticateBearerToken,
  createEvalTokenUser,
  hashToken,
  login,
  logout,
  signup,
} from '../src/services/auth.service.js';
import { getProfile, updateProfile } from '../src/services/profile.service.js';
import { isDatabaseReachable } from './helpers/db-probe.js';

const dbReachable = await isDatabaseReachable();

function uniqueEmail(prefix = 't5'): string {
  return `${prefix}-${randomUUID()}@example.test`;
}

function createMockResponse(): {
  res: Response;
  getStatus: () => number | undefined;
  getBody: () => unknown;
} {
  let statusCode: number | undefined;
  let body: unknown;

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

describe.skipIf(!dbReachable)('Auth, eval token, profile, and auth middleware (Neon integration)', () => {
  const createdUserIds: string[] = [];

  function trackUser(id: string): void {
    if (!createdUserIds.includes(id)) {
      createdUserIds.push(id);
    }
  }

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      const pool = getPool();
      await pool.query('DELETE FROM order_confirmations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await pool.query('DELETE FROM user_tokens WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await closePool();
  });

  it('signs up a user with normalized email, city, allergens, and hashed opaque token', async () => {
    const email = uniqueEmail('signup');
    const result = await signup({
      email: `  ${email.toUpperCase()}  `,
      password: 'strong-password-123',
      address: '12 MG Road',
      city: 'Bangalore',
      diet: 'jain',
      allergens: ['Peanuts', 'Tree Nuts', 'peanut'],
      default_budget: 600,
    });

    trackUser(result.user.id);

    expect(result.user.email).toBe(email);
    expect(result.user.city).toBe('Bengaluru');
    expect(result.user.diet).toBe('jain');
    expect(result.user.allergens).toEqual(['peanut', 'tree_nut']);
    expect(result.user.default_budget).toBe(600);
    expect('password_hash' in result.user).toBe(false);
    expect(result.token.length).toBeGreaterThanOrEqual(32);

    // Raw token must NOT be stored; SHA-256 hash must be stored in user_tokens
    const pool = getPool();
    const tokenRows = await pool.query<{ token_hash: string; revoked_at: Date | null }>(
      'SELECT token_hash, revoked_at FROM user_tokens WHERE user_id = $1',
      [result.user.id],
    );
    expect(tokenRows.rows).toHaveLength(1);
    expect(tokenRows.rows[0]?.token_hash).toBe(hashToken(result.token));
    expect(tokenRows.rows[0]?.token_hash).not.toBe(result.token);
    expect(tokenRows.rows[0]?.revoked_at).toBeNull();

    const authenticated = await authenticateBearerToken(result.token);
    expect(authenticated.id).toBe(result.user.id);
    expect(authenticated.email).toBe(email);
  });

  it('rejects signup with an unknown city as INVALID_ARGUMENTS', async () => {
    await expect(
      signup({
        email: uniqueEmail('bad-city'),
        password: 'strong-password-123',
        city: 'Atlantis',
        diet: 'veg',
        allergens: [],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENTS' });
  });

  it('rejects duplicate email signup (case-insensitive) with EMAIL_TAKEN', async () => {
    const email = uniqueEmail('dup');
    const first = await signup({
      email,
      password: 'strong-password-123',
      city: 'Mumbai',
      diet: 'veg',
      allergens: [],
    });
    trackUser(first.user.id);

    await expect(
      signup({
        email: email.toUpperCase(),
        password: 'another-password-123',
        city: 'Delhi',
        diet: 'nonveg',
        allergens: [],
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
  });

  it('logs in with valid credentials and rejects wrong password or unknown email', async () => {
    const email = uniqueEmail('login');
    const created = await signup({
      email,
      password: 'correct-horse-battery',
      city: 'Pune',
      diet: 'eggetarian',
      allergens: ['eggs'],
    });
    trackUser(created.user.id);

    const loggedIn = await login({
      email: email.toUpperCase(),
      password: 'correct-horse-battery',
    });
    expect(loggedIn.user.id).toBe(created.user.id);
    expect(loggedIn.token).not.toBe(created.token);

    const authenticated = await authenticateBearerToken(loggedIn.token);
    expect(authenticated.id).toBe(created.user.id);

    await expect(
      login({
        email,
        password: 'wrong-password',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    await expect(
      login({
        email: uniqueEmail('missing'),
        password: 'correct-horse-battery',
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('revokes bearer token on logout so subsequent authentication returns UNAUTHORIZED', async () => {
    const created = await signup({
      email: uniqueEmail('logout'),
      password: 'strong-password-123',
      city: 'Chennai',
      diet: 'veg',
      allergens: [],
    });
    trackUser(created.user.id);

    await logout(created.token);

    const pool = getPool();
    const row = await pool.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM user_tokens WHERE token_hash = $1',
      [hashToken(created.token)],
    );
    expect(row.rows[0]?.revoked_at).not.toBeNull();

    await expect(authenticateBearerToken(created.token)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('creates ephemeral eval token users and validates city and budget', async () => {
    const evalResult = await createEvalTokenUser({
      diet: 'veg',
      allergens: ['Peanuts'],
      city: 'bangalore',
      budget: 500,
    });

    const evalUser = await authenticateBearerToken(evalResult.token);
    trackUser(evalUser.id);

    expect(evalUser.email).toBeNull();
    expect(evalUser.password_hash).toBeNull();
    expect(evalUser.city).toBe('Bengaluru');
    expect(evalUser.allergens).toEqual(['peanut']);
    expect(evalUser.default_budget).toBe(500);

    // Omitted budget defaults to null
    const noBudget = await createEvalTokenUser({
      diet: 'nonveg',
      allergens: [],
      city: 'Hyderabad',
    });
    const noBudgetUser = await authenticateBearerToken(noBudget.token);
    trackUser(noBudgetUser.id);
    expect(noBudgetUser.default_budget).toBeNull();

    // Non-positive budget rejected
    await expect(
      createEvalTokenUser({
        diet: 'veg',
        allergens: [],
        city: 'Delhi',
        budget: 0,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENTS' });

    await expect(
      createEvalTokenUser({
        diet: 'veg',
        allergens: [],
        city: 'Delhi',
        budget: -100,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENTS' });

    // Unknown city rejected
    await expect(
      createEvalTokenUser({
        diet: 'veg',
        allergens: [],
        city: 'UnknownCity',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENTS' });
  });

  it('gets profile and returns NOT_FOUND for unknown user', async () => {
    const created = await signup({
      email: uniqueEmail('profile'),
      password: 'strong-password-123',
      city: 'Delhi',
      diet: 'veg',
      allergens: ['dairy'],
    });
    trackUser(created.user.id);

    const profile = await getProfile(created.user.id);
    expect(profile.id).toBe(created.user.id);
    expect(profile.city).toBe('Delhi');
    expect(profile.allergens).toEqual(['dairy']);

    await expect(getProfile(randomUUID())).rejects.toBeInstanceOf(AppError);
    await expect(getProfile(randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('expires active order confirmations when diet, allergens, or city changes, but not on address change', async () => {
    const created = await signup({
      email: uniqueEmail('confirm-expiry'),
      password: 'strong-password-123',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      address: 'Old Address',
    });
    trackUser(created.user.id);

    const pool = getPool();
    const insertConfirmation = async (): Promise<string> => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO order_confirmations (id, user_id, cart_snapshot_hash, total_price, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
        [id, created.user.id, 'abc123', 450],
      );
      return id;
    };

    const isActive = async (confirmationId: string): Promise<boolean> => {
      const res = await pool.query<{ active: boolean }>(
        'SELECT (expires_at > now()) AS active FROM order_confirmations WHERE id = $1',
        [confirmationId],
      );
      return res.rows[0]?.active === true;
    };

    // Changing address alone should NOT expire confirmation
    const cAddress = await insertConfirmation();
    await updateProfile(created.user.id, { address: 'New Address', default_budget: 900 });
    expect(await isActive(cAddress)).toBe(true);

    // Changing diet MUST expire confirmation
    await updateProfile(created.user.id, { diet: 'jain' });
    expect(await isActive(cAddress)).toBe(false);

    // Changing allergens MUST expire confirmation
    const cAllergen = await insertConfirmation();
    await updateProfile(created.user.id, { allergens: ['peanuts', 'dairy'] });
    expect(await isActive(cAllergen)).toBe(false);

    // Changing city MUST expire confirmation
    const cCity = await insertConfirmation();
    await updateProfile(created.user.id, { city: 'bombay' });
    expect(await isActive(cCity)).toBe(false);
  });

  it('authMiddleware returns 401 on missing/invalid/revoked tokens and attaches req.user on valid token', async () => {
    // Missing header
    const missingMock = createMockResponse();
    let nextCalled = false;
    await authMiddleware(
      { headers: {} } as Request,
      missingMock.res,
      (() => {
        nextCalled = true;
      }) as NextFunction,
    );
    expect(nextCalled).toBe(false);
    expect(missingMock.getStatus()).toBe(401);
    expect(missingMock.getBody()).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    });

    // Valid token
    const created = await signup({
      email: uniqueEmail('mw'),
      password: 'strong-password-123',
      city: 'Mumbai',
      diet: 'nonveg',
      allergens: [],
    });
    trackUser(created.user.id);

    const validReq = {
      headers: { authorization: `Bearer ${created.token}` },
    } as Request;
    const validMock = createMockResponse();
    nextCalled = false;
    await authMiddleware(
      validReq,
      validMock.res,
      (() => {
        nextCalled = true;
      }) as NextFunction,
    );
    expect(nextCalled).toBe(true);
    expect(validReq.user?.id).toBe(created.user.id);
    expect(validReq.authToken).toBe(created.token);

    // Revoked token
    await logout(created.token);
    const revokedMock = createMockResponse();
    nextCalled = false;
    await authMiddleware(
      { headers: { authorization: `Bearer ${created.token}` } } as Request,
      revokedMock.res,
      (() => {
        nextCalled = true;
      }) as NextFunction,
    );
    expect(nextCalled).toBe(false);
    expect(revokedMock.getStatus()).toBe(401);
    expect(revokedMock.getBody()).toMatchObject({
      ok: false,
      error: { code: 'UNAUTHORIZED' },
    });
  });
});
