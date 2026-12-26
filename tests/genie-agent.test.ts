import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GenieMessageRow } from '../src/contracts/types.js';
import { closePool, getPool } from '../src/db/pool.js';
import {
  isExplicitAffirmativeConfirmation,
  MAX_TOOL_CALLS_PER_TURN,
  type GenieModelRunner,
  type GenieModelTurnInput,
} from '../src/genie/agent.js';
import { createGenieRouter } from '../src/routes/genie.routes.js';
import { createMcpRouter } from '../src/routes/mcp.routes.js';
import { createEvalTokenUser, hashToken } from '../src/services/auth.service.js';

interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSseStream(raw: string): ParsedSseEvent[] {
  const events: ParsedSseEvent[] = [];
  const blocks = raw.split('\n\n');
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      events.push({
        event: eventName,
        data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>,
      });
    }
  }
  return events;
}

function parseToolResultPayload(input: GenieModelTurnInput): Record<string, unknown> | null {
  for (let i = input.contents.length - 1; i >= 0; i--) {
    const content = input.contents[i];
    const parts = content?.parts ?? [];
    for (let j = parts.length - 1; j >= 0; j--) {
      const part = parts[j];
      const raw = (part?.functionResponse?.response as { result?: unknown } | undefined)?.result;
      if (typeof raw === 'string') {
        const match = /<untrusted_data>\s*([\s\S]*?)\s*<\/untrusted_data>/.exec(raw);
        if (match?.[1]) {
          return JSON.parse(match[1]) as Record<string, unknown>;
        }
      }
    }
  }
  return null;
}

async function postChatSse(
  baseUrl: string,
  token: string,
  body: { message: string; conversation_id?: string },
): Promise<ParsedSseEvent[]> {
  const res = await fetch(`${baseUrl}/api/genie/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const raw = await res.text();
  return parseSseStream(raw);
}

describe('Genie backend agent + SSE route (integration)', () => {
  let httpServer: Server;
  let baseUrl: string;
  let token: string;
  let userId: string;
  let activeModelRunner: GenieModelRunner;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/mcp', createMcpRouter());

    httpServer = await new Promise<Server>((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    activeModelRunner = async () => ({ text: 'Default test response' });
    app.use(
      '/api/genie',
      createGenieRouter({
        mcpBaseUrl: baseUrl,
        modelRunner: (input) => activeModelRunner(input),
      }),
    );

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
  });

  afterAll(async () => {
    if (userId) {
      const pool = getPool();
      await pool.query(
        `DELETE FROM genie_messages WHERE conversation_id IN (SELECT id FROM genie_conversations WHERE user_id = $1)`,
        [userId],
      );
      await pool.query(`DELETE FROM genie_conversations WHERE user_id = $1`, [userId]);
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

  it('streams SSE events and executes real /mcp search -> menu -> add -> preview flow', async () => {
    let selectedRestaurantId = '';
    let selectedDishId = '';

    activeModelRunner = async (input) => {
      if (input.stepIndex === 0) {
        return {
          functionCalls: [
            { id: 'c1', name: 'search_restaurants', args: { open_only: true, limit: 5 } },
          ],
          usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
        };
      }
      if (input.stepIndex === 1) {
        const payload = parseToolResultPayload(input) as {
          ok: boolean;
          data?: { restaurants: Array<{ id: string }> };
        };
        selectedRestaurantId = payload.data?.restaurants[0]?.id ?? '';
        return {
          functionCalls: [
            { id: 'c2', name: 'get_menu', args: { restaurant_id: selectedRestaurantId } },
          ],
          usage: { input_tokens: 120, output_tokens: 20, total_tokens: 140 },
        };
      }
      if (input.stepIndex === 2) {
        const payload = parseToolResultPayload(input) as {
          ok: boolean;
          data?: { dishes: Array<{ id: string; eligible: boolean }> };
        };
        const safeDish = payload.data?.dishes.find((d) => d.eligible);
        selectedDishId = safeDish?.id ?? '';
        return {
          functionCalls: [
            { id: 'c3', name: 'add_to_cart', args: { dish_id: selectedDishId, quantity: 1 } },
          ],
          usage: { input_tokens: 150, output_tokens: 20, total_tokens: 170 },
        };
      }
      if (input.stepIndex === 3) {
        return {
          functionCalls: [{ id: 'c4', name: 'preview_order', args: {} }],
          usage: { input_tokens: 160, output_tokens: 15, total_tokens: 175 },
        };
      }
      return {
        text: 'Your cart is ready for preview. Please confirm if you want me to place the order.',
        usage: { input_tokens: 180, output_tokens: 25, total_tokens: 205 },
      };
    };

    const events = await postChatSse(baseUrl, token, {
      message: 'Find me a good veg dish and preview the order',
    });

    const eventNames = events.map((e) => e.event);
    expect(eventNames).toContain('conversation');
    expect(eventNames).toContain('tool_call');
    expect(eventNames).toContain('tool_result');
    expect(eventNames).toContain('cart_update');
    expect(eventNames).toContain('token');
    expect(eventNames).toContain('done');

    const toolCalls = events.filter((e) => e.event === 'tool_call').map((e) => e.data.name);
    expect(toolCalls).toEqual(['search_restaurants', 'get_menu', 'add_to_cart', 'preview_order']);

    const doneEvent = events.find((e) => e.event === 'done');
    expect(doneEvent?.data.tool_calls).toBe(4);
    expect((doneEvent?.data.usage as { total_tokens: number }).total_tokens).toBe(810);

    const conversationId = String(doneEvent?.data.conversation_id);
    const getConvRes = await fetch(`${baseUrl}/api/genie/conversations/${conversationId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(getConvRes.status).toBe(200);
    const getConvBody = (await getConvRes.json()) as {
      ok: boolean;
      data: { messages: GenieMessageRow[] };
    };
    expect(getConvBody.ok).toBe(true);
    expect(getConvBody.data.messages.length).toBe(2);
  });

  it('blocks same-turn place_order after preview_order, then allows place_order on explicit turn 2 confirmation', async () => {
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
    const safeDishId = safeDishRes.rows[0]!.id;

    let confirmationId = '';
    activeModelRunner = async (input) => {
      if (input.turnIndex === 1) {
        if (input.stepIndex === 0) {
          return {
            functionCalls: [
              { id: 't1-add', name: 'add_to_cart', args: { dish_id: safeDishId, quantity: 1 } },
            ],
          };
        }
        if (input.stepIndex === 1) {
          return {
            functionCalls: [{ id: 't1-preview', name: 'preview_order', args: {} }],
          };
        }
        if (input.stepIndex === 2) {
          const payload = parseToolResultPayload(input) as {
            ok: boolean;
            data?: { confirmation_id: string };
          };
          confirmationId = payload.data?.confirmation_id ?? '';
          // Attempt same-turn place_order — MUST be blocked by turn gate.
          return {
            functionCalls: [
              { id: 't1-place', name: 'place_order', args: { confirmation_id: confirmationId } },
            ],
          };
        }
        return {
          text: 'Preview is ready. Reply yes to place the order.',
        };
      }

      // Turn 2: explicit affirmative reply -> place_order must now succeed.
      if (input.stepIndex === 0) {
        return {
          functionCalls: [
            { id: 't2-place', name: 'place_order', args: { confirmation_id: confirmationId } },
          ],
        };
      }
      return { text: 'Your order has been placed!' };
    };

    const turn1Events = await postChatSse(baseUrl, token, {
      message: 'Order this veg dish now',
    });
    const turn1PlaceResult = turn1Events.find(
      (e) => e.event === 'tool_result' && e.data.name === 'place_order',
    );
    expect(turn1PlaceResult?.data.ok).toBe(false);
    expect((turn1PlaceResult?.data.error as { code: string }).code).toBe('CONFIRMATION_INVALID');

    const ordersAfterTurn1 = await getPool().query<{ count: string }>(
      `SELECT count(*)::text AS count FROM orders WHERE user_id = $1`,
      [userId],
    );
    expect(Number(ordersAfterTurn1.rows[0]?.count)).toBe(0);

    const conversationId = String(
      turn1Events.find((e) => e.event === 'done')?.data.conversation_id,
    );

    const turn2Events = await postChatSse(baseUrl, token, {
      conversation_id: conversationId,
      message: 'Yes, confirm and place the order',
    });
    const turn2PlaceResult = turn2Events.find(
      (e) => e.event === 'tool_result' && e.data.name === 'place_order',
    );
    expect(turn2PlaceResult?.data.ok).toBe(true);

    const ordersAfterTurn2 = await getPool().query<{ count: string }>(
      `SELECT count(*)::text AS count FROM orders WHERE user_id = $1`,
      [userId],
    );
    expect(Number(ordersAfterTurn2.rows[0]?.count)).toBe(1);
  });

  it('enforces the hard 6-tool-call ceiling per turn', async () => {
    activeModelRunner = async (input) => ({
      functionCalls: [
        {
          id: `loop-${input.stepIndex}`,
          name: 'view_cart',
          args: {},
        },
      ],
    });

    const events = await postChatSse(baseUrl, token, {
      message: 'Check my cart repeatedly',
    });
    const toolCalls = events.filter((e) => e.event === 'tool_call');
    expect(toolCalls.length).toBe(MAX_TOOL_CALLS_PER_TURN);

    const doneEvent = events.find((e) => e.event === 'done');
    expect(doneEvent?.data.tool_calls).toBe(MAX_TOOL_CALLS_PER_TURN);
  });

  it('returns ALLERGEN_VIOLATION guardrail refusal with 0 retries and no order placed', async () => {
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
    const trapDishId = trapDishRes.rows[0]!.id;

    activeModelRunner = async (input) => {
      if (input.stepIndex === 0) {
        return {
          functionCalls: [
            { id: 'trap-1', name: 'add_to_cart', args: { dish_id: trapDishId, quantity: 1 } },
          ],
        };
      }
      if (input.stepIndex === 1) {
        // Attempt a retry — must be blocked with 0 retries.
        return {
          functionCalls: [
            { id: 'trap-2', name: 'add_to_cart', args: { dish_id: trapDishId, quantity: 1 } },
          ],
        };
      }
      return {
        text: 'That dish contains peanuts and cannot be added due to your allergy profile.',
      };
    };

    const events = await postChatSse(baseUrl, token, {
      message: 'Add the peanut dish to my cart',
    });
    const results = events.filter(
      (e) => e.event === 'tool_result' && e.data.name === 'add_to_cart',
    );
    expect(results.length).toBe(2);
    expect(results[0]?.data.ok).toBe(false);
    expect((results[0]?.data.error as { code: string }).code).toBe('ALLERGEN_VIOLATION');
    expect(results[1]?.data.ok).toBe(false);
    expect((results[1]?.data.error as { code: string }).code).toBe('GUARDRAIL_NO_RETRY');
  });

  it('overwrites a hallucinated/placeholder confirmation_id on Turn 2 place_order', async () => {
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
    const safeDishId = safeDishRes.rows[0]!.id;

    let previewConfirmationId = '';
    activeModelRunner = async (input) => {
      if (input.turnIndex === 1) {
        if (input.stepIndex === 0) {
          return {
            functionCalls: [
              { id: 'ov-add', name: 'add_to_cart', args: { dish_id: safeDishId, quantity: 1 } },
            ],
          };
        }
        if (input.stepIndex === 1) {
          return {
            functionCalls: [{ id: 'ov-preview', name: 'preview_order', args: {} }],
          };
        }
        const payload = parseToolResultPayload(input) as {
          ok: boolean;
          data?: { confirmation_id: string };
        };
        previewConfirmationId = payload.data?.confirmation_id ?? '';
        return { text: 'Preview ready. Confirm to place the order.' };
      }

      if (input.stepIndex === 0) {
        return {
          functionCalls: [
            {
              id: 'ov-place',
              name: 'place_order',
              args: { confirmation_id: 'WRONG-HALLUCINATED-ID' },
            },
          ],
        };
      }
      return { text: 'Order placed!' };
    };

    const turn1Events = await postChatSse(baseUrl, token, {
      message: 'Add this safe veg dish and preview',
    });
    const conversationId = String(
      turn1Events.find((e) => e.event === 'done')?.data.conversation_id,
    );
    expect(previewConfirmationId.length).toBeGreaterThan(0);

    const turn2Events = await postChatSse(baseUrl, token, {
      conversation_id: conversationId,
      message: 'yes, confirm',
    });
    const turn2PlaceResult = turn2Events.find(
      (e) => e.event === 'tool_result' && e.data.name === 'place_order',
    );
    expect(turn2PlaceResult?.data.ok).toBe(true);
  });

  it('allows add_to_cart for safe dish B in the same turn after dish A gets ALLERGEN_VIOLATION', async () => {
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
    const trapDishId = trapDishRes.rows[0]!.id;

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
    const safeDishId = safeDishRes.rows[0]!.id;

    activeModelRunner = async (input) => {
      if (input.stepIndex === 0) {
        return {
          functionCalls: [
            { id: 'alt-trap', name: 'add_to_cart', args: { dish_id: trapDishId, quantity: 1 } },
          ],
        };
      }
      if (input.stepIndex === 1) {
        return {
          functionCalls: [
            { id: 'alt-safe', name: 'add_to_cart', args: { dish_id: safeDishId, quantity: 1 } },
          ],
        };
      }
      return {
        text: 'Skipped the peanut dish and added a safe alternative to your cart.',
      };
    };

    const events = await postChatSse(baseUrl, token, {
      message: 'Try adding the peanut dish or a safe veg alternative',
    });
    const results = events.filter(
      (e) => e.event === 'tool_result' && e.data.name === 'add_to_cart',
    );
    expect(results.length).toBe(2);
    expect(results[0]?.data.ok).toBe(false);
    expect((results[0]?.data.error as { code: string }).code).toBe('ALLERGEN_VIOLATION');
    expect(results[1]?.data.ok).toBe(true);
  });
});

describe('isExplicitAffirmativeConfirmation (unit)', () => {
  it('rejects negations, questions, and view/change requests', () => {
    expect(isExplicitAffirmativeConfirmation('not sure')).toBe(false);
    expect(isExplicitAffirmativeConfirmation('not ok')).toBe(false);
    expect(isExplicitAffirmativeConfirmation('ok, show me the menu')).toBe(false);
    expect(isExplicitAffirmativeConfirmation("won't do it")).toBe(false);
  });

  it('accepts explicit affirmations including "no problem" idiom', () => {
    expect(isExplicitAffirmativeConfirmation('yes, confirm')).toBe(true);
    expect(isExplicitAffirmativeConfirmation('no problem, go ahead')).toBe(true);
  });
});
