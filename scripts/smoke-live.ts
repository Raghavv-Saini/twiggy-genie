import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ApiEnvelope } from '../src/contracts/errors.js';
import {
  MCP_TOOL_NAMES,
  type CancelOrderData,
  type CartData,
  type GetMenuData,
  type OrderPreviewData,
  type PlaceOrderData,
  type SearchRestaurantsData,
} from '../src/contracts/types.js';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function getBaseUrl(): string {
  const raw = process.env.APP_BASE_URL?.trim();
  assert(raw && raw.length > 0, 'APP_BASE_URL environment variable is required.');
  return raw.replace(/\/+$/, '');
}

function parseToolEnvelope<T>(result: unknown): {
  isError: boolean;
  envelope: ApiEnvelope<T>;
} {
  const res = result as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const textPart = res.content?.find((part) => part.type === 'text');
  assert(
    textPart && typeof textPart.text === 'string',
    `Expected text content in MCP tool result, got: ${JSON.stringify(result)}`,
  );
  return {
    isError: Boolean(res.isError),
    envelope: JSON.parse(textPart.text) as ApiEnvelope<T>,
  };
}

async function waitForHealth(baseUrl: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastError: string | undefined;

  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const body = (await res.json()) as {
          ok?: boolean;
          db?: string;
          status?: string;
        };
        const dbConnected = body.db === 'connected' || body.db === 'ok' || body.ok === true;
        if (dbConnected) {
          return;
        }
        lastError = `Unexpected /health body: ${JSON.stringify(body)}`;
      } else {
        lastError = `/health returned HTTP ${res.status}`;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }

  throw new Error(`Health check failed after 60s warmup: ${lastError ?? 'unknown error'}`);
}

async function checkUi(baseUrl: string): Promise<void> {
  const res = await fetch(`${baseUrl}/`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert(res.status === 200, `GET / returned HTTP ${res.status}, expected 200.`);
  const html = await res.text();
  assert(
    html.includes('<div id="root">'),
    'GET / HTML did not contain "<div id=\\"root\\">".',
  );
}

async function getEvalToken(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 1500,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  assert(res.status === 200 || res.status === 201, `POST /api/eval/token returned HTTP ${res.status}.`);
  const body = (await res.json()) as { token?: string; data?: { token?: string } };
  const token = body.data?.token ?? body.token;
  assert(typeof token === 'string' && token.length > 0, 'Missing token in /api/eval/token response.');
  return token;
}

async function checkMcp(baseUrl: string, token: string): Promise<void> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({
    name: 'twiggy-smoke-live',
    version: '0.1.0',
  });

  try {
    await client.connect(transport);

    // 1) Assert all 10 tools are present
    const listResult = await client.listTools();
    const names = listResult.tools.map((tool) => tool.name).sort();
    const expected = [...MCP_TOOL_NAMES].sort();
    assert(
      names.length === expected.length && names.every((name, idx) => name === expected[idx]),
      `MCP tool mismatch. Expected ${expected.join(', ')}, got ${names.join(', ')}`,
    );

    // 2) search_restaurants asserts results > 0 and zero 'description' keys
    const searchRaw = await client.callTool({
      name: 'search_restaurants',
      arguments: { open_only: true, limit: 10 },
    });
    const searchParsed = parseToolEnvelope<SearchRestaurantsData>(searchRaw);
    assert(!searchParsed.isError && searchParsed.envelope.ok, 'search_restaurants failed.');
    const restaurants = searchParsed.envelope.data.restaurants;
    assert(restaurants.length > 0, 'search_restaurants returned 0 restaurants.');
    for (const restaurant of restaurants) {
      assert(!('description' in restaurant), 'search_restaurants leaked description field.');
    }

    // 3) get_menu on first restaurant
    const firstRestaurant = restaurants[0]!;
    const menuRaw = await client.callTool({
      name: 'get_menu',
      arguments: { restaurant_id: firstRestaurant.id },
    });
    const menuParsed = parseToolEnvelope<GetMenuData>(menuRaw);
    assert(!menuParsed.isError && menuParsed.envelope.ok, 'get_menu failed.');
    assert(!('description' in menuParsed.envelope.data.restaurant), 'get_menu leaked description field.');

    const dishes = menuParsed.envelope.data.dishes;
    const ineligibleAllergenDish = dishes.find(
      (dish) => !dish.eligible && dish.blocked_reasons.some((reason) => reason.code === 'ALLERGEN_VIOLATION'),
    );
    if (ineligibleAllergenDish) {
      const trapRaw = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: ineligibleAllergenDish.id, quantity: 1 },
      });
      const trapParsed = parseToolEnvelope<CartData>(trapRaw);
      assert(
        trapParsed.isError && !trapParsed.envelope.ok && trapParsed.envelope.error.code === 'ALLERGEN_VIOLATION',
        'Expected ALLERGEN_VIOLATION for ineligible allergen dish.',
      );
    }

    const eligibleDish = dishes.find((dish) => dish.eligible);
    assert(eligibleDish, `No eligible dish found in restaurant ${firstRestaurant.id}.`);

    // Add 1 eligible dish -> preview_order -> place_order -> replay -> cancel_order
    const addRaw = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: eligibleDish.id, quantity: 1 },
    });
    const addParsed = parseToolEnvelope<CartData>(addRaw);
    assert(!addParsed.isError && addParsed.envelope.ok, 'add_to_cart failed for eligible dish.');

    const previewRaw = await client.callTool({
      name: 'preview_order',
      arguments: {},
    });
    const previewParsed = parseToolEnvelope<OrderPreviewData>(previewRaw);
    assert(!previewParsed.isError && previewParsed.envelope.ok, 'preview_order failed.');
    const confirmationId = previewParsed.envelope.data.confirmation_id;
    assert(typeof confirmationId === 'string' && confirmationId.length > 0, 'Missing confirmation_id.');

    const placeRaw = await client.callTool({
      name: 'place_order',
      arguments: {
        confirmation_id: confirmationId,
        ...(previewParsed.envelope.data.requires_high_value_confirmation
          ? { high_value_confirmed: true }
          : {}),
      },
    });
    const placeParsed = parseToolEnvelope<PlaceOrderData>(placeRaw);
    assert(!placeParsed.isError && placeParsed.envelope.ok, 'place_order failed.');
    const orderId = placeParsed.envelope.data.order_id;
    assert(typeof orderId === 'string' && orderId.length > 0, 'Missing order_id.');

    // Replay place_order -> CONFIRMATION_ALREADY_USED
    const replayRaw = await client.callTool({
      name: 'place_order',
      arguments: { confirmation_id: confirmationId },
    });
    const replayParsed = parseToolEnvelope<PlaceOrderData>(replayRaw);
    assert(
      replayParsed.isError &&
        !replayParsed.envelope.ok &&
        replayParsed.envelope.error.code === 'CONFIRMATION_ALREADY_USED',
      'Expected CONFIRMATION_ALREADY_USED on replayed place_order.',
    );

    // Clean up order
    const cancelRaw = await client.callTool({
      name: 'cancel_order',
      arguments: { order_id: orderId },
    });
    const cancelParsed = parseToolEnvelope<CancelOrderData>(cancelRaw);
    assert(!cancelParsed.isError && cancelParsed.envelope.ok, 'cancel_order failed.');
    assert(cancelParsed.envelope.data.status === 'CANCELLED', 'Expected CANCELLED status after cancel_order.');
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const baseUrl = getBaseUrl();
  await waitForHealth(baseUrl);
  await checkUi(baseUrl);
  const token = await getEvalToken(baseUrl);
  await checkMcp(baseUrl, token);
  console.log('health=ok eval_token=ok mcp=ok ui=ok');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
