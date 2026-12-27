import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiEnvelope } from '../src/contracts/errors.js';
import {
  MCP_TOOL_NAMES,
  type CartData,
  type CancelOrderData,
  type GetMenuData,
  type NullableCartData,
  type OrderPreviewData,
  type PlaceOrderData,
  type SearchRestaurantsData,
  type TrackOrderData,
} from '../src/contracts/types.js';
import { closePool, getPool } from '../src/db/pool.js';
import { createMcpRouter } from '../src/routes/mcp.routes.js';
import { searchRestaurantsOutputSchema } from '../src/contracts/schemas.js';
import { createEvalTokenUser, hashToken } from '../src/services/auth.service.js';
import { isDatabaseReachable } from './helpers/db-probe.js';

const dbReachable = await isDatabaseReachable();

function parseToolEnvelope<T>(result: unknown): {
  isError: boolean;
  envelope: ApiEnvelope<T>;
} {
  const res = result as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const textPart = res.content?.find((part) => part.type === 'text');
  if (!textPart || typeof textPart.text !== 'string') {
    throw new Error(`Expected text content in MCP tool result, got: ${JSON.stringify(result)}`);
  }
  return {
    isError: Boolean(res.isError),
    envelope: JSON.parse(textPart.text) as ApiEnvelope<T>,
  };
}

describe.skipIf(!dbReachable)('MCP /mcp Streamable HTTP endpoint (integration)', () => {
  let httpServer: Server;
  let baseUrl: string;
  let token: string;
  let userId: string;
  let client: Client;
  let transport: StreamableHTTPClientTransport;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/mcp', createMcpRouter());

    httpServer = await new Promise<Server>((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/mcp`;

    const evalAuth = await createEvalTokenUser({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1000,
    });
    token = evalAuth.token;

    const tokenRowRes = await getPool().query<{ user_id: string }>(
      `SELECT user_id FROM user_tokens WHERE token_hash = $1`,
      [hashToken(token)],
    );
    userId = tokenRowRes.rows[0]!.user_id;

    transport = new StreamableHTTPClientTransport(new URL(baseUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });
    client = new Client({
      name: 'twiggy-mcp-test-client',
      version: '0.1.0',
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    await transport?.close().catch(() => undefined);

    if (userId) {
      const pool = getPool();
      await pool.query(
        `DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE user_id = $1)`,
        [userId],
      );
      await pool.query(`DELETE FROM orders WHERE user_id = $1`, [userId]);
      await pool.query(`DELETE FROM order_confirmations WHERE user_id = $1`, [userId]);
      await pool.query(
        `DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id = $1)`,
        [userId],
      );
      await pool.query(`DELETE FROM carts WHERE user_id = $1`, [userId]);
      await pool.query(`DELETE FROM user_tokens WHERE user_id = $1`, [userId]);
      await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    }

    await new Promise<void>((resolve, reject) => {
      if (!httpServer) {
        resolve();
        return;
      }
      httpServer.close((err) => (err ? reject(err) : resolve()));
    });

    await closePool();
  });

  it('returns 405 for GET/DELETE /mcp and 401 UNAUTHORIZED for unauthenticated POST /mcp', async () => {
    const getRes = await fetch(baseUrl, { method: 'GET' });
    expect(getRes.status).toBe(405);
    const getBody = (await getRes.json()) as ApiEnvelope<never>;
    expect(getBody.ok).toBe(false);
    if (!getBody.ok) {
      expect(getBody.error.code).toBe('INVALID_ARGUMENTS');
    }

    const deleteRes = await fetch(baseUrl, { method: 'DELETE' });
    expect(deleteRes.status).toBe(405);
    const deleteBody = (await deleteRes.json()) as ApiEnvelope<never>;
    expect(deleteBody.ok).toBe(false);
    if (!deleteBody.ok) {
      expect(deleteBody.error.code).toBe('INVALID_ARGUMENTS');
    }

    const postRes = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(postRes.status).toBe(401);
    const postBody = (await postRes.json()) as ApiEnvelope<never>;
    expect(postBody.ok).toBe(false);
    if (!postBody.ok) {
      expect(postBody.error.code).toBe('UNAUTHORIZED');
    }
  });

  it('lists all 10 exact MCP tool names with typed per-tool outputSchema', async () => {
    const listResult = await client.listTools();
    const names = listResult.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([...MCP_TOOL_NAMES].sort());
    expect(listResult.tools).toHaveLength(10);

    const expectedTopLevelKeys: Record<string, string[]> = {
      search_restaurants: ['restaurants'],
      get_menu: ['restaurant', 'dishes'],
      add_to_cart: ['cart'],
      update_cart_item: ['cart'],
      remove_from_cart: ['cart'],
      view_cart: ['cart'],
      preview_order: ['confirmation_id', 'total_price', 'exceeds_profile_budget'],
      place_order: ['order_id', 'status', 'total_price'],
      track_order: ['order_id', 'status', 'timeline'],
      cancel_order: ['order_id', 'status'],
    };

    for (const tool of listResult.tools) {
      expect(tool.outputSchema).toBeDefined();
      expect(tool.outputSchema?.type).toBe('object');
      const props = (tool.outputSchema?.properties ?? {}) as Record<string, unknown>;
      // Must be per-tool typed data schema, not generic { ok, data, error } envelope.
      expect(props).not.toHaveProperty('ok');
      expect(props).not.toHaveProperty('data');
      for (const expectedKey of expectedTopLevelKeys[tool.name] ?? []) {
        expect(props, `Expected ${tool.name}.outputSchema.properties.${expectedKey}`).toHaveProperty(
          expectedKey,
        );
      }
    }
  });

  it('omits description and returns typed structuredContent with matching_dishes from search_restaurants', async () => {
    const searchRaw = await client.callTool({
      name: 'search_restaurants',
      arguments: { open_only: true, limit: 5 },
    });
    const searchParsed = parseToolEnvelope<SearchRestaurantsData>(searchRaw);
    expect(searchParsed.isError).toBe(false);
    expect(searchParsed.envelope.ok).toBe(true);
    if (!searchParsed.envelope.ok) {
      return;
    }

    const structured = (searchRaw as { structuredContent?: unknown }).structuredContent;
    expect(structured).toBeDefined();
    const validated = searchRestaurantsOutputSchema.safeParse(structured);
    expect(validated.success, validated.success ? '' : validated.error.message).toBe(true);

    expect(searchParsed.envelope.data.restaurants.length).toBeGreaterThan(0);
    for (const restaurant of searchParsed.envelope.data.restaurants) {
      expect('description' in restaurant).toBe(false);
      expect(Array.isArray(restaurant.matching_dishes)).toBe(true);
      expect(restaurant.matching_dishes.length).toBeLessThanOrEqual(3);
      for (const dish of restaurant.matching_dishes) {
        expect(typeof dish.dish_id).toBe('string');
        expect(typeof dish.name).toBe('string');
        expect(typeof dish.price).toBe('number');
        expect(typeof dish.rating).toBe('number');
      }
    }

    const restaurantId = searchParsed.envelope.data.restaurants[0]!.id;
    const menuRaw = await client.callTool({
      name: 'get_menu',
      arguments: { restaurant_id: restaurantId },
    });
    const menuParsed = parseToolEnvelope<GetMenuData>(menuRaw);
    expect(menuParsed.isError).toBe(false);
    expect(menuParsed.envelope.ok).toBe(true);
    if (!menuParsed.envelope.ok) {
      return;
    }

    expect('description' in menuParsed.envelope.data.restaurant).toBe(false);
  });

  it('returns ALLERGEN_VIOLATION with isError: true and omits structuredContent on error', async () => {
    const trapDishRes = await getPool().query<{ id: string }>(
      `SELECT d.id
       FROM dishes d
       INNER JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru'
         AND r.is_open = true
         AND d.veg_type = 'veg'
         AND d.allergens && ARRAY['peanut']::text[]
       LIMIT 1`,
    );
    const trapDishId = trapDishRes.rows[0]?.id;
    expect(trapDishId).toBeDefined();

    const addTrapRaw = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: trapDishId!, quantity: 1 },
    });
    const addTrapParsed = parseToolEnvelope<CartData>(addTrapRaw);
    expect(addTrapParsed.isError).toBe(true);
    expect(addTrapParsed.envelope.ok).toBe(false);
    expect((addTrapRaw as { structuredContent?: unknown }).structuredContent).toBeUndefined();
    if (!addTrapParsed.envelope.ok) {
      expect(addTrapParsed.envelope.error.code).toBe('ALLERGEN_VIOLATION');
    }
  });

  it('completes full order flow including replay rejection, tracking, and cancellation', async () => {
    const safeDishRes = await getPool().query<{ id: string }>(
      `SELECT d.id
       FROM dishes d
       INNER JOIN restaurants r ON r.id = d.restaurant_id
       WHERE r.city = 'Bengaluru'
         AND r.is_open = true
         AND d.veg_type = 'veg'
         AND d.price <= 500
         AND NOT (d.allergens && ARRAY['peanut']::text[])
       ORDER BY d.rating DESC, d.id ASC
       LIMIT 1`,
    );
    const safeDishId = safeDishRes.rows[0]?.id;
    expect(safeDishId).toBeDefined();

    // add_to_cart
    const addRaw = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: safeDishId!, quantity: 1 },
    });
    const addParsed = parseToolEnvelope<CartData>(addRaw);
    expect(addParsed.isError).toBe(false);
    expect(addParsed.envelope.ok).toBe(true);
    if (!addParsed.envelope.ok) {
      return;
    }
    expect(addParsed.envelope.data.cart.items[0]?.quantity).toBe(1);

    // update_cart_item
    const updateRaw = await client.callTool({
      name: 'update_cart_item',
      arguments: { dish_id: safeDishId!, quantity: 2 },
    });
    const updateParsed = parseToolEnvelope<CartData>(updateRaw);
    expect(updateParsed.isError).toBe(false);
    expect(updateParsed.envelope.ok).toBe(true);
    if (!updateParsed.envelope.ok) {
      return;
    }
    expect(updateParsed.envelope.data.cart.items[0]?.quantity).toBe(2);

    // view_cart
    const viewRaw = await client.callTool({
      name: 'view_cart',
      arguments: {},
    });
    const viewParsed = parseToolEnvelope<NullableCartData>(viewRaw);
    expect(viewParsed.isError).toBe(false);
    expect(viewParsed.envelope.ok).toBe(true);
    if (!viewParsed.envelope.ok) {
      return;
    }
    expect(viewParsed.envelope.data.cart?.items[0]?.quantity).toBe(2);

    // preview_order
    const previewRaw = await client.callTool({
      name: 'preview_order',
      arguments: {},
    });
    const previewParsed = parseToolEnvelope<OrderPreviewData>(previewRaw);
    expect(previewParsed.isError).toBe(false);
    expect(previewParsed.envelope.ok).toBe(true);
    if (!previewParsed.envelope.ok) {
      return;
    }
    const confirmationId = previewParsed.envelope.data.confirmation_id;
    expect(typeof confirmationId).toBe('string');

    // place_order
    const placeRaw = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: confirmationId },
    });
    const placeParsed = parseToolEnvelope<PlaceOrderData>(placeRaw);
    expect(placeParsed.isError).toBe(false);
    expect(placeParsed.envelope.ok).toBe(true);
    if (!placeParsed.envelope.ok) {
      return;
    }
    const orderId = placeParsed.envelope.data.order_id;
    expect(placeParsed.envelope.data.status).toBe('PLACED');

    // replay place_order -> CONFIRMATION_ALREADY_USED
    const replayRaw = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: confirmationId },
    });
    const replayParsed = parseToolEnvelope<PlaceOrderData>(replayRaw);
    expect(replayParsed.isError).toBe(true);
    expect(replayParsed.envelope.ok).toBe(false);
    if (!replayParsed.envelope.ok) {
      expect(replayParsed.envelope.error.code).toBe('CONFIRMATION_ALREADY_USED');
    }

    // track_order
    const trackRaw = await client.callTool({
      name: 'track_order',
      arguments: { order_id: orderId },
    });
    const trackParsed = parseToolEnvelope<TrackOrderData>(trackRaw);
    expect(trackParsed.isError).toBe(false);
    expect(trackParsed.envelope.ok).toBe(true);
    if (!trackParsed.envelope.ok) {
      return;
    }
    expect(trackParsed.envelope.data.order_id).toBe(orderId);
    expect(trackParsed.envelope.data.timeline.length).toBeGreaterThanOrEqual(5);

    // cancel_order
    const cancelRaw = await client.callTool({
      name: 'cancel_order',
      arguments: { order_id: orderId },
    });
    const cancelParsed = parseToolEnvelope<CancelOrderData>(cancelRaw);
    expect(cancelParsed.isError).toBe(false);
    expect(cancelParsed.envelope.ok).toBe(true);
    if (!cancelParsed.envelope.ok) {
      return;
    }
    expect(cancelParsed.envelope.data.status).toBe('CANCELLED');
  });
});
