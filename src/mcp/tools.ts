import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { AppError, fail, ok } from '../contracts/errors.js';
import {
  MCP_TOOL_INPUT_SHAPES,
  MCP_TOOL_OUTPUT_SCHEMAS,
} from '../contracts/schemas.js';
import type { McpToolName, UserRow } from '../contracts/types.js';
import {
  addToCart,
  removeFromCart,
  updateCartItem,
  viewCart,
} from '../services/cart.service.js';
import { getMenu, searchRestaurants } from '../services/catalogue.service.js';
import {
  cancelOrder,
  placeOrder,
  previewOrder,
  trackOrder,
} from '../services/order.service.js';

interface ToolRegistration {
  name: McpToolName;
  description: string;
  execute: (user: UserRow, args: unknown) => Promise<unknown>;
}

const TOOL_REGISTRATIONS: readonly ToolRegistration[] = [
  {
    name: 'search_restaurants',
    description:
      'Search open or all restaurants in the user city matching profile diet and allergen rules. Omits untrusted restaurant descriptions.',
    execute: (user, args) => searchRestaurants(user, args),
  },
  {
    name: 'get_menu',
    description:
      'Get restaurant details and menu dishes with eligibility flags and blocked reasons based on user diet, allergens, and open status. Omits untrusted restaurant descriptions.',
    execute: (user, args) => getMenu(user, args),
  },
  {
    name: 'add_to_cart',
    description:
      'Add a dish to the user cart (increments quantity if already present). Enforces allergen, diet, open restaurant, and single-restaurant cart guardrails.',
    execute: (user, args) => addToCart(user, args),
  },
  {
    name: 'update_cart_item',
    description:
      'Set the exact quantity (>= 1) of a dish already in the cart. Use remove_from_cart to remove a dish completely.',
    execute: (user, args) => updateCartItem(user, args),
  },
  {
    name: 'remove_from_cart',
    description:
      'Remove a dish from the user cart. Deletes the cart when the last item is removed.',
    execute: (user, args) => removeFromCart(user, args),
  },
  {
    name: 'view_cart',
    description: 'View the current user cart, item totals, and estimated delivery time.',
    execute: (user) => viewCart(user),
  },
  {
    name: 'preview_order',
    description:
      'Preview the current cart, compute totals and ETA, surface budget and high-value flags, and issue a single-use expiring confirmation_id required by place_order.',
    execute: (user) => previewOrder(user),
  },
  {
    name: 'place_order',
    description:
      'Place an order using a valid confirmation_id from preview_order. Requires high_value_confirmed: true when total exceeds INR 2000.',
    execute: (user, args) => placeOrder(user, args),
  },
  {
    name: 'track_order',
    description:
      'Track an order by order_id and return its live timestamp-derived status and timeline.',
    execute: (user, args) => trackOrder(user, args),
  },
  {
    name: 'cancel_order',
    description:
      'Cancel an order if it is still in PLACED or ACCEPTED status.',
    execute: (user, args) => cancelOrder(user, args),
  },
];

function successResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(ok(data)),
      },
    ],
    structuredContent: data as Record<string, unknown>,
    isError: false,
  };
}

function errorResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload),
      },
    ],
    isError: true,
  };
}

export function registerTwiggyTools(server: McpServer, user: UserRow): void {
  for (const tool of TOOL_REGISTRATIONS) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: MCP_TOOL_INPUT_SHAPES[tool.name],
        outputSchema: MCP_TOOL_OUTPUT_SCHEMAS[tool.name].shape,
      },
      async (args) => {
        try {
          const data = await tool.execute(user, args);
          return successResult(data);
        } catch (error) {
          if (error instanceof AppError) {
            return errorResult(error.toEnvelope());
          }
          console.error(
            JSON.stringify({
              event: 'mcp_tool_error',
              tool: tool.name,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
          return errorResult(
            fail('INTERNAL_ERROR', 'An unexpected internal error occurred.', {}),
          );
        }
      },
    );
  }
}
