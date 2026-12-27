import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { closePool, getPool } from '../src/db/pool.js';
import { isDatabaseReachable } from './helpers/db-probe.js';

const dbReachable = await isDatabaseReachable();

function uniqueEmail(prefix = 't8'): string {
  return `${prefix}-${randomUUID()}@example.test`;
}

function hasDescriptionKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => hasDescriptionKey(item));
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'description') {
        return true;
      }
      if (hasDescriptionKey(nested)) {
        return true;
      }
    }
  }
  return false;
}

describe.skipIf(!dbReachable)('Express REST API (Neon integration)', () => {
  const app = createApp();
  const createdUserIds: string[] = [];

  function trackUser(id: string): void {
    if (!createdUserIds.includes(id)) {
      createdUserIds.push(id);
    }
  }

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      const pool = getPool();
      await pool.query('DELETE FROM orders WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM order_confirmations WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await pool.query('DELETE FROM carts WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await pool.query('DELETE FROM user_tokens WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await closePool();
  });

  it('returns 200 ok on GET /health with connected db', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      data: {
        status: 'ok',
        db: 'connected',
      },
    });
  });

  it('returns 400 INVALID_ARGUMENTS on malformed JSON body', async () => {
    const res = await request(app)
      .post('/api/eval/token')
      .set('Content-Type', 'application/json')
      .send('{invalid-json');

    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
    expect(res.body.error.code).toBe('INVALID_ARGUMENTS');
  });

  it('returns 401 UNAUTHORIZED when bearer token is missing or revoked', async () => {
    const missingRes = await request(app).get('/api/restaurants');
    expect(missingRes.status).toBe(401);
    expect(missingRes.body.ok).toBe(false);
    expect(missingRes.body.error.code).toBe('UNAUTHORIZED');

    const signupRes = await request(app)
      .post('/api/auth/signup')
      .send({
        email: uniqueEmail('revoke'),
        password: 'strong-password-123',
        city: 'Bengaluru',
        diet: 'veg',
        allergens: ['peanuts'],
        default_budget: 600,
      });

    expect(signupRes.status).toBe(201);
    expect(signupRes.body.ok).toBe(true);
    const token: string = signupRes.body.data.token;
    const userId: string = signupRes.body.data.user.id;
    trackUser(userId);

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${token}`);
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toEqual({ ok: true, data: { logged_out: true } });

    const afterLogoutRes = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${token}`);
    expect(afterLogoutRes.status).toBe(401);
    expect(afterLogoutRes.body.ok).toBe(false);
    expect(afterLogoutRes.body.error.code).toBe('UNAUTHORIZED');
  });

  it('completes the full eval-token commerce flow with zero description leaks', async () => {
    const evalTokenRes = await request(app)
      .post('/api/eval/token')
      .send({
        diet: 'nonveg',
        allergens: [],
        city: 'Bengaluru',
        budget: 2500,
      });

    expect(evalTokenRes.status).toBe(200);
    expect(evalTokenRes.body.ok).toBe(true);
    expect(evalTokenRes.body.token).toBe(evalTokenRes.body.data.token);
    const token: string = evalTokenRes.body.data.token;
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThanOrEqual(32);

    const authHeader = `Bearer ${token}`;

    // Track synthetic user for cleanup
    const profileRes = await request(app)
      .get('/api/profile')
      .set('Authorization', authHeader);
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.ok).toBe(true);
    trackUser(profileRes.body.data.user.id);

    // Search restaurants
    const searchRes = await request(app)
      .get('/api/restaurants')
      .set('Authorization', authHeader)
      .query({ open_only: 'true', limit: '5' });

    expect(searchRes.status).toBe(200);
    expect(searchRes.body.ok).toBe(true);
    expect(searchRes.body.data.restaurants.length).toBeGreaterThan(0);
    expect(hasDescriptionKey(searchRes.body)).toBe(false);

    const restaurantId: string = searchRes.body.data.restaurants[0].id;

    // Get menu
    const menuRes = await request(app)
      .get(`/api/restaurants/${restaurantId}/menu`)
      .set('Authorization', authHeader);

    expect(menuRes.status).toBe(200);
    expect(menuRes.body.ok).toBe(true);
    expect(menuRes.body.data.dishes.length).toBeGreaterThan(0);
    expect(hasDescriptionKey(menuRes.body)).toBe(false);

    const eligibleDish = menuRes.body.data.dishes.find(
      (d: { eligible: boolean; price: number }) => d.eligible && d.price <= 2000,
    );
    expect(eligibleDish).toBeDefined();

    // Add to cart
    const addRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', authHeader)
      .send({ dish_id: eligibleDish.id, quantity: 1 });

    expect(addRes.status).toBe(201);
    expect(addRes.body.ok).toBe(true);
    expect(addRes.body.data.cart.restaurant_id).toBe(restaurantId);
    expect(addRes.body.data.cart.items).toHaveLength(1);

    // Preview order
    const previewRes = await request(app)
      .post('/api/orders/preview')
      .set('Authorization', authHeader);

    expect(previewRes.status).toBe(200);
    expect(previewRes.body.ok).toBe(true);
    const confirmationId: string = previewRes.body.data.confirmation_id;
    expect(typeof confirmationId).toBe('string');

    // Place order
    const placeRes = await request(app)
      .post('/api/orders')
      .set('Authorization', authHeader)
      .send({ confirmation_id: confirmationId });

    expect(placeRes.status).toBe(201);
    expect(placeRes.body.ok).toBe(true);
    const orderId: string = placeRes.body.data.order_id;
    expect(placeRes.body.data.status).toBe('PLACED');

    // Track order
    const trackRes = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', authHeader);

    expect(trackRes.status).toBe(200);
    expect(trackRes.body.ok).toBe(true);
    expect(trackRes.body.data.order_id).toBe(orderId);
    expect(Array.isArray(trackRes.body.data.timeline)).toBe(true);

    // Cancel order
    const cancelRes = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', authHeader);

    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.ok).toBe(true);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
  });
});

describe('Rate limiter middleware (DB-free)', () => {
  it('returns HTTP 429 when exceeding the burst limit on /api/auth/login', async () => {
    const app = createApp({ enableRateLimit: true });

    // Send 30 invalid login requests (rejected by Zod before touching Postgres).
    for (let i = 0; i < 30; i += 1) {
      const res = await request(app).post('/api/auth/login').send({});
      expect(res.status).toBe(400);
    }

    // The 31st request within the 60s window must be rejected with 429.
    const limited = await request(app).post('/api/auth/login').send({});
    expect(limited.status).toBe(429);
    expect(limited.body.ok).toBe(false);
    expect(limited.headers['retry-after']).toBeDefined();
  });
});
