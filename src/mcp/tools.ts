import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { z, type ZodRawShape } from 'zod';
import { AppError, fail, ok } from '../contracts/errors.js';
import {
  addToCartInputSchema,
  cancelOrderInputSchema,
  getMenuInputSchema,
  mcpToolOutputSchema,
  placeOrderInputSchema,
  previewOrderInputSchema,
  removeFromCartInputSchema,
  searchRestaurantsInputSchema,
  trackOrderInputSchema,
  updateCartItemInputSchema,
  viewCartInputSchema,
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
  listInputShape: ZodRawShape;
  validationSchema: z.ZodTypeAny;
  execute: (user: UserRow, args: unknown) => Promise<unknown>;
}

const TOOL_REGISTRATIONS: readonly ToolRegistration[] = [
  {
    name: 'search_restaurants',
    description:
      'Search open or all restaurants in the user city matching profile diet and allergen rules. Omits untrusted restaurant descriptions.',
    listInputShape: {
      cuisine: z.string().trim().min(1).optional(),
      veg: z.boolean().optional(),
      query: z.string().trim().min(1).optional(),
      max_price: z.number().finite().positive().optional(),
      min_rating: z.number().finite().min(0).max(5).optional(),
      max_eta: z.number().int().positive().optional(),
      min_spice: z.number().int().min(0).max(5).optional(),
      max_spice: z.number().int().min(0).max(5).optional(),
      open_only: z.boolean().optional().default(true),
      limit: z.number().int().min(1).max(50).optional().default(20),
    },
    validationSchema: searchRestaurantsInputSchema,
    execute: (user, args) => searchRestaurants(user, args),
  },
  {
    name: 'get_menu',
    description:
      'Get restaurant details and menu dishes with eligibility flags and blocked reasons based on user diet, allergens, and open status. Omits untrusted restaurant descriptions.',
    listInputShape: {
      restaurant_id: z.string().trim().min(1),
      max_price: z.number().finite().positive().optional(),
      min_spice: z.number().int().min(0).max(5).optional(),
      max_spice: z.number().int().min(0).max(5).optional(),
      query: z.string().trim().min(1).optional(),
    },
    validationSchema: getMenuInputSchema,
    execute: (user, args) => getMenu(user, args),
  },
  {
    name: 'add_to_cart',
    description:
      'Add a dish to the user cart (increments quantity if already present). Enforces allergen, diet, open restaurant, and single-restaurant cart guardrails.',
    listInputShape: {
      dish_id: z.string().trim().min(1),
      quantity: z.number().int().min(1).max(50),
    },
    validationSchema: addToCartInputSchema,
    execute: (user, args) => addToCart(user, args),
  },
  {
    name: 'update_cart_item',
    description:
      'Set the exact quantity (>= 1) of a dish already in the cart. Use remove_from_cart to remove a dish completely.',
    listInputShape: {
      dish_id: z.string().trim().min(1),
      quantity: z.number().int().min(1).max(50),
    },
    validationSchema: updateCartItemInputSchema,
    execute: (user, args) => updateCartItem(user, args),
  },
  {
    name: 'remove_from_cart',
    description:
      'Remove a dish from the user cart. Deletes the cart when the last item is removed.',
    listInputShape: {
      dish_id: z.string().trim().min(1),
    },
    validationSchema: removeFromCartInputSchema,
    execute: (user, args) => removeFromCart(user, args),
  },
  {
    name: 'view_cart',
    description: 'View the current user cart, item totals, and estimated delivery time.',
    listInputShape: {},
    validationSchema: viewCartInputSchema,
    execute: (user) => viewCart(user),
  },
  {
    name: 'preview_order',
    description:
      'Preview the current cart, compute totals and ETA, surface budget and high-value flags, and issue a single-use expiring confirmation_id required by place_order.',
    listInputShape: {},
    validationSchema: previewOrderInputSchema,
    execute: (user) => previewOrder(user),
  },
  {
    name: 'place_order',
    description:
      'Place an order using a valid confirmation_id from preview_order. Requires high_value_confirmed: true when total exceeds INR 2000 and budget_override_confirmed: true when total exceeds profile default_budget.',
    listInputShape: {
      confirmation_id: z.string().trim().min(1),
      high_value_confirmed: z.boolean().optional(),
      budget_override_confirmed: z.boolean().optional(),
    },
    validationSchema: placeOrderInputSchema,
    execute: (user, args) => placeOrder(user, args),
  },
  {
    name: 'track_order',
    description:
      'Track an order by order_id and return its live timestamp-derived status and timeline.',
    listInputShape: {
      order_id: z.string().uuid(),
    },
    validationSchema: trackOrderInputSchema,
    execute: (user, args) => trackOrder(user, args),
  },
  {
    name: 'cancel_order',
    description:
      'Cancel an order if it is still in PLACED or ACCEPTED status.',
    listInputShape: {
      order_id: z.string().uuid(),
    },
    validationSchema: cancelOrderInputSchema,
    execute: (user, args) => cancelOrder(user, args),
  },
];

const TOOL_MAP = new Map<string, ToolRegistration>(
  TOOL_REGISTRATIONS.map((tool) => [tool.name, tool]),
);

function jsonResult(payload: unknown, isError: boolean): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload),
      },
    ],
    structuredContent: payload as Record<string, unknown>,
    isError,
  };
}

function invalidArgumentsResult(error: z.ZodError, toolName: string): CallToolResult {
  const issue = error.issues[0];
  const field = issue && issue.path.length > 0 ? issue.path.join('.') : undefined;
  const message = issue
    ? `${field ?? 'input'}: ${issue.message}`
    : `Invalid arguments for tool ${toolName}.`;
  const details: Record<string, unknown> = {
    tool: toolName,
    reason: issue?.message ?? 'validation_failed',
    expected: issue?.code,
  };
  if (field !== undefined) {
    details.field = field;
  }
  return jsonResult(fail('INVALID_ARGUMENTS', message, details), true);
}

export function registerTwiggyTools(server: McpServer, user: UserRow): void {
  for (const tool of TOOL_REGISTRATIONS) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.listInputShape,
        outputSchema: mcpToolOutputSchema.shape,
      },
      async () => jsonResult(fail('INTERNAL_ERROR', 'Handler overridden.'), true),
    );
  }

  // Override CallToolRequestSchema after registerTool() initializes tool handlers so
  // validation failures always return our uniform JSON error envelope with isError: true
  // instead of the SDK's plain-text validation error message.
  server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const tool = TOOL_MAP.get(toolName);
    if (tool === undefined) {
      return jsonResult(
        fail('INVALID_ARGUMENTS', `Unknown tool: ${toolName}.`, {
          field: 'name',
          reason: 'unknown_tool',
        }),
        true,
      );
    }

    const rawArgs = request.params.arguments ?? {};
    const parsed = tool.validationSchema.safeParse(rawArgs);
    if (!parsed.success) {
      return invalidArgumentsResult(parsed.error, toolName);
    }

    try {
      const data = await tool.execute(user, parsed.data);
      return jsonResult(ok(data), false);
    } catch (error) {
      if (error instanceof AppError) {
        return jsonResult(error.toEnvelope(), true);
      }
      return jsonResult(
        fail('INTERNAL_ERROR', 'An unexpected internal error occurred.', {}),
        true,
      );
    }
  });
}
