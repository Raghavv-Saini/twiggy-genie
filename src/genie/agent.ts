import crypto from 'node:crypto';
import {
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type Part,
} from '@google/genai';
import { getEnv } from '../config/env.js';
import { AppError } from '../contracts/errors.js';
import type {
  CartView,
  GenieConversationRow,
  GenieMessageRow,
  GenieToolTraceEntry,
  OrderPreviewData,
  UserRow,
} from '../contracts/types.js';
import { getPool } from '../db/pool.js';
import { viewCart } from '../services/cart.service.js';
import { createGenieMcpClient, type McpToolDefinition } from './mcp-client.js';
import { buildSystemPrompt, wrapUntrustedToolResult } from './prompt.js';

export const DEFAULT_GEMINI_MODEL_ID = 'gemini-3.5-flash-lite';
export const MAX_TOOL_CALLS_PER_TURN = 6;
export const MAX_MODEL_STEPS_PER_TURN = 10;
export const MAX_GEMINI_429_RETRIES = 3;

const NON_RETRYABLE_GUARDRAIL_CODES = new Set<string>([
  'ALLERGEN_VIOLATION',
  'DIET_VIOLATION',
  'RESTAURANT_CLOSED',
  'ORDER_NOT_CANCELLABLE',
]);

const RETRYABLE_ONCE_CODES = new Set<string>([
  'INVALID_ARGUMENTS',
  'SERVER_ERROR',
  'TOOL_ERROR',
]);

const CART_MUTATING_TOOLS = new Set<string>([
  'add_to_cart',
  'update_cart_item',
  'remove_from_cart',
]);

const NO_PROBLEM_IDIOM_PATTERN = /\bno\s+(?:problem|worries)\b/gi;

const NEGATION_PATTERN =
  /(?:\b(?:not|never\s*mind|never|can't|cant|won't|wont|wouldn't|shouldn't|isn't|don't|dont|do not|no|nope|nah|cancel|stop|wait|hold|change|swap|remove|instead|different|actually|add|show|menu|search|what\s+else)\b|n't\b)/i;

const AFFIRMATIVE_PATTERN =
  /\b(yes|yeah|yep|yup|confirm|confirmed|go ahead|place (?:it|the order|my order|order)|proceed|looks good|approve|approved|do it|ok|okay|sure)\b/i;

export function isExplicitAffirmativeConfirmation(message: string): boolean {
  const trimmed = message.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.includes('?')) return false;
  const withoutIdioms = trimmed.replace(NO_PROBLEM_IDIOM_PATTERN, '');
  if (NEGATION_PATTERN.test(withoutIdioms)) return false;
  return AFFIRMATIVE_PATTERN.test(trimmed);
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalizeValue(record[key])]),
    );
  }
  return value;
}

function guardrailKeyForToolCall(toolName: string, args: Record<string, unknown>): string {
  return `${toolName}:${JSON.stringify(canonicalizeValue(args))}`;
}

export interface GenieUsageMetadata {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export interface GenieModelTurnInput {
  systemPrompt: string;
  contents: Content[];
  tools: FunctionDeclaration[];
  modelId: string;
  turnIndex: number;
  stepIndex: number;
}

export interface GenieModelTurnOutput {
  text?: string;
  functionCalls?: Array<{
    id?: string;
    name: string;
    args: Record<string, unknown>;
  }>;
  rawModelParts?: Part[];
  usage?: GenieUsageMetadata;
}

export type GenieModelRunner = (
  input: GenieModelTurnInput,
) => Promise<GenieModelTurnOutput>;

export type GenieAgentSseEvent =
  | { event: 'conversation'; data: { conversation_id: string; turn_index: number } }
  | { event: 'tool_call'; data: { call_id: string; name: string; args: Record<string, unknown> } }
  | {
      event: 'tool_result';
      data: {
        call_id: string;
        name: string;
        ok: boolean;
        data?: unknown;
        error?: { code: string; message: string; details?: Record<string, unknown> };
      };
    }
  | { event: 'token'; data: { text: string } }
  | { event: 'cart_update'; data: { cart: CartView | null } }
  | {
      event: 'done';
      data: {
        conversation_id: string;
        turn_index: number;
        reply: string;
        tool_calls: number;
        tool_trace: GenieToolTraceEntry[];
        usage: GenieUsageMetadata;
      };
    }
  | {
      event: 'error';
      data: {
        code: string;
        message: string;
        details?: Record<string, unknown>;
      };
    };

export interface RunGenieTurnParams {
  user: UserRow;
  authToken: string;
  message: string;
  conversationId?: string;
  mcpBaseUrl: string;
  modelRunner?: GenieModelRunner;
  abortSignal?: AbortSignal;
  onEvent: (event: GenieAgentSseEvent) => void;
}

export interface RunGenieTurnResult {
  conversation_id: string;
  turn_index: number;
  reply: string;
  tool_calls: number;
  tool_trace: GenieToolTraceEntry[];
  usage: GenieUsageMetadata;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientGeminiError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { status?: unknown; code?: unknown; message?: unknown };
  if (
    err.status === 429 ||
    err.code === 429 ||
    err.status === 503 ||
    err.code === 503 ||
    err.status === 500 ||
    err.code === 500 ||
    err.code === 'RESOURCE_EXHAUSTED' ||
    err.code === 'UNAVAILABLE'
  ) {
    return true;
  }
  if (typeof err.message === 'string') {
    return /\b(429|503|500)\b|resource[_\s]exhausted|rate[_\s]limit|unavailable|high demand/i.test(
      err.message,
    );
  }
  return false;
}

function parseRetryDelayMs(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const msg = (error as { message?: unknown }).message;
  if (typeof msg !== 'string') return null;
  const retryInMatch = msg.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  if (retryInMatch?.[1]) {
    return Math.min(65_000, Math.ceil(Number.parseFloat(retryInMatch[1]) * 1000) + 1000);
  }
  const retryDelayMatch = msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayMatch?.[1]) {
    return Math.min(65_000, Math.ceil(Number.parseFloat(retryDelayMatch[1]) * 1000) + 1000);
  }
  return null;
}

function createDefaultGeminiRunner(apiKey: string): GenieModelRunner {
  const ai = new GoogleGenAI({ apiKey });

  return async (input) => {
    let lastError: unknown;
    const maxRetries = Math.max(MAX_GEMINI_429_RETRIES, 4);
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: input.modelId,
          contents: input.contents,
          config: {
            systemInstruction: input.systemPrompt,
            tools: input.tools.length > 0 ? [{ functionDeclarations: input.tools }] : undefined,
          },
        });

        const candidate = response.candidates?.[0];
        const parts = candidate?.content?.parts ?? [];
        const textParts: string[] = [];
        const functionCalls: Array<{
          id?: string;
          name: string;
          args: Record<string, unknown>;
        }> = [];

        for (const part of parts) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            textParts.push(part.text);
          }
          if (part.functionCall && typeof part.functionCall.name === 'string') {
            functionCalls.push({
              ...(part.functionCall.id ? { id: part.functionCall.id } : {}),
              name: part.functionCall.name,
              args: (part.functionCall.args as Record<string, unknown> | undefined) ?? {},
            });
          }
        }

        const usageMeta = response.usageMetadata;
        const inputTokens = usageMeta?.promptTokenCount ?? 0;
        const thoughtsTokens =
          (usageMeta as { thoughtsTokenCount?: number } | undefined)?.thoughtsTokenCount ?? 0;
        const outputTokens = (usageMeta?.candidatesTokenCount ?? 0) + thoughtsTokens;
        const totalTokens = usageMeta?.totalTokenCount ?? inputTokens + outputTokens;

        return {
          ...(textParts.length > 0 ? { text: textParts.join('') } : {}),
          ...(functionCalls.length > 0 ? { functionCalls } : {}),
          ...(parts.length > 0 ? { rawModelParts: parts } : {}),
          usage: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            total_tokens: totalTokens,
          },
        };
      } catch (error) {
        lastError = error;
        if (isTransientGeminiError(error) && attempt < maxRetries) {
          const hintedMs = parseRetryDelayMs(error);
          const backoffMs = hintedMs ?? 2000 * 2 ** attempt;
          await sleep(backoffMs);
          continue;
        }
        throw error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Gemini request failed');
  };
}

function mcpToolsToFunctionDeclarations(tools: McpToolDefinition[]): FunctionDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    parametersJsonSchema: tool.inputSchema,
  }));
}

function summarizeResult(ok: boolean, data?: unknown, error?: { code: string; message: string }): string {
  if (!ok) {
    return error ? `${error.code}: ${error.message}` : 'error';
  }
  if (data === null || data === undefined) {
    return 'ok';
  }
  const json = JSON.stringify(data);
  return json.length > 160 ? `${json.slice(0, 157)}...` : json;
}

function extractCartViewFromToolResult(
  toolName: string,
  data: unknown,
): CartView | null | undefined {
  if (toolName === 'place_order') {
    return null;
  }
  if (toolName === 'preview_order' && data && typeof data === 'object') {
    const preview = data as Partial<OrderPreviewData>;
    if (
      typeof preview.restaurant_id === 'string' &&
      typeof preview.restaurant_name === 'string' &&
      Array.isArray(preview.items) &&
      typeof preview.total_price === 'number' &&
      typeof preview.eta_minutes === 'number'
    ) {
      return {
        restaurant_id: preview.restaurant_id,
        restaurant_name: preview.restaurant_name,
        items: preview.items,
        total_price: preview.total_price,
        eta_minutes: preview.eta_minutes,
      };
    }
    return undefined;
  }
  if (
    (CART_MUTATING_TOOLS.has(toolName) || toolName === 'view_cart') &&
    data &&
    typeof data === 'object' &&
    'cart' in data
  ) {
    const cart = (data as { cart: CartView | null }).cart;
    return cart ?? null;
  }
  return undefined;
}

async function getOrCreateConversation(
  userId: string,
  conversationId?: string,
): Promise<GenieConversationRow> {
  const pool = getPool();
  if (conversationId) {
    const res = await pool.query<GenieConversationRow>(
      `SELECT id, user_id, turn_count, pending_confirmation_id, pending_preview_turn, pending_high_value, updated_at
       FROM genie_conversations
       WHERE id = $1 AND user_id = $2`,
      [conversationId, userId],
    );
    const existing = res.rows[0];
    if (!existing) {
      throw new AppError('NOT_FOUND', `Conversation not found: ${conversationId}`);
    }
    return existing;
  }

  const newId = crypto.randomUUID();
  const inserted = await pool.query<GenieConversationRow>(
    `INSERT INTO genie_conversations (id, user_id, turn_count, pending_confirmation_id, pending_preview_turn, pending_high_value, updated_at)
     VALUES ($1, $2, 0, NULL, NULL, false, now())
     RETURNING id, user_id, turn_count, pending_confirmation_id, pending_preview_turn, pending_high_value, updated_at`,
    [newId, userId],
  );
  return inserted.rows[0]!;
}

async function loadConversationMessages(conversationId: string): Promise<GenieMessageRow[]> {
  const res = await getPool().query<GenieMessageRow>(
    `SELECT id, conversation_id, turn_index, role, content, tool_trace_json, created_at
     FROM genie_messages
     WHERE conversation_id = $1
     ORDER BY turn_index ASC, created_at ASC`,
    [conversationId],
  );
  return res.rows;
}

export async function getConversationWithMessages(
  userId: string,
  conversationId: string,
): Promise<{
  conversation: GenieConversationRow;
  messages: GenieMessageRow[];
}> {
  const pool = getPool();
  const convRes = await pool.query<GenieConversationRow>(
    `SELECT id, user_id, turn_count, pending_confirmation_id, pending_preview_turn, pending_high_value, updated_at
     FROM genie_conversations
     WHERE id = $1 AND user_id = $2`,
    [conversationId, userId],
  );
  const conversation = convRes.rows[0];
  if (!conversation) {
    throw new AppError('NOT_FOUND', `Conversation not found: ${conversationId}`);
  }
  const messages = await loadConversationMessages(conversationId);
  return { conversation, messages };
}

function buildInitialContents(history: GenieMessageRow[]): Content[] {
  return history.map((msg) => ({
    role: msg.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: msg.content }],
  }));
}

function emitChunkedTokens(text: string, onEvent: (event: GenieAgentSseEvent) => void): void {
  if (text.length === 0) return;
  const words = text.split(/(\s+)/);
  const chunkSize = 8;
  for (let i = 0; i < words.length; i += chunkSize) {
    const chunk = words.slice(i, i + chunkSize).join('');
    if (chunk.length > 0) {
      onEvent({ event: 'token', data: { text: chunk } });
    }
  }
}

export async function runGenieTurn(params: RunGenieTurnParams): Promise<RunGenieTurnResult> {
  const { user, authToken, message, conversationId, mcpBaseUrl, abortSignal, onEvent } = params;
  const env = getEnv();
  const modelId = env.geminiModelId ?? DEFAULT_GEMINI_MODEL_ID;
  const modelRunner =
    params.modelRunner ??
    createDefaultGeminiRunner(
      env.geminiApiKey ??
        (() => {
          throw new AppError(
            'INVALID_ARGUMENTS',
            'GEMINI_API_KEY is not configured on the server.',
          );
        })(),
    );

  const pool = getPool();
  const conversation = await getOrCreateConversation(user.id, conversationId);
  const priorMessages = await loadConversationMessages(conversation.id);

  // Increment turn_count atomically for this user message.
  const turnUpdate = await pool.query<{
    turn_count: number;
    pending_confirmation_id: string | null;
    pending_preview_turn: number | null;
    pending_high_value: boolean;
  }>(
    `UPDATE genie_conversations
     SET turn_count = turn_count + 1, updated_at = now()
     WHERE id = $1
     RETURNING turn_count, pending_confirmation_id, pending_preview_turn, pending_high_value`,
    [conversation.id],
  );
  const state = turnUpdate.rows[0]!;
  const currentTurn = state.turn_count;
  let pendingConfirmationId = state.pending_confirmation_id;
  let pendingPreviewTurn = state.pending_preview_turn;
  let pendingHighValue = state.pending_high_value;
  const hadPendingPreviewBeforeTurn =
    pendingConfirmationId !== null && pendingPreviewTurn !== null;
  let placedOrPreviewedThisTurn = false;

  // Persist user message immediately.
  await pool.query(
    `INSERT INTO genie_messages (id, conversation_id, turn_index, role, content, tool_trace_json)
     VALUES ($1, $2, $3, 'user', $4, '[]'::jsonb)`,
    [crypto.randomUUID(), conversation.id, currentTurn, message],
  );

  onEvent({
    event: 'conversation',
    data: { conversation_id: conversation.id, turn_index: currentTurn },
  });

  const mcpClient = createGenieMcpClient({ mcpBaseUrl, authToken });
  const toolTrace: GenieToolTraceEntry[] = [];
  const totalUsage: GenieUsageMetadata = {
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
  };
  let executedToolCalls = 0;
  let finalReply = '';
  let cappedByToolLimit = false;

  const guardrailBlockedTools = new Set<string>();
  const retryableAttemptsByTool = new Map<string, number>();

  let cartSummary: string | null = null;
  try {
    const cartRes = await viewCart(user);
    if (cartRes.cart) {
      const itemsText = cartRes.cart.items
        .map((item) => `${item.quantity}x ${item.name}`)
        .join(', ');
      cartSummary = `${cartRes.cart.restaurant_name} (${itemsText}), total INR ${cartRes.cart.total_price}`;
    }
  } catch {
    // Non-fatal: continue without live cart summary if lookup fails.
  }

  const systemPrompt = buildSystemPrompt(user, {
    confirmationId: pendingConfirmationId,
    previewTurn: pendingPreviewTurn,
    highValue: pendingHighValue,
    cartSummary,
  });
  const contents: Content[] = [
    ...buildInitialContents(priorMessages),
    { role: 'user', parts: [{ text: message }] },
  ];

  try {
    const mcpTools = await mcpClient.listTools();
    const functionDeclarations = mcpToolsToFunctionDeclarations(mcpTools);

    for (let stepIndex = 0; stepIndex < MAX_MODEL_STEPS_PER_TURN; stepIndex++) {
      if (abortSignal?.aborted) {
        return {
          conversation_id: conversation.id,
          turn_index: currentTurn,
          reply: finalReply,
          tool_calls: executedToolCalls,
          tool_trace: toolTrace,
          usage: totalUsage,
        };
      }

      const modelOutput = await modelRunner({
        systemPrompt,
        contents,
        tools: functionDeclarations,
        modelId,
        turnIndex: currentTurn,
        stepIndex,
      });

      if (modelOutput.usage) {
        totalUsage.input_tokens += modelOutput.usage.input_tokens;
        totalUsage.output_tokens += modelOutput.usage.output_tokens;
        totalUsage.total_tokens += modelOutput.usage.total_tokens;
      }

      const functionCalls = modelOutput.functionCalls ?? [];
      if (functionCalls.length === 0) {
        finalReply = (modelOutput.text ?? '').trim();
        break;
      }

      // Append model turn containing function calls to history, preserving raw parts (including thoughtSignature for Gemini 3.x).
      if (modelOutput.rawModelParts && modelOutput.rawModelParts.length > 0) {
        contents.push({ role: 'model', parts: modelOutput.rawModelParts });
      } else {
        const modelParts: Part[] = [];
        if (modelOutput.text && modelOutput.text.length > 0) {
          modelParts.push({ text: modelOutput.text });
        }
        for (const call of functionCalls) {
          modelParts.push({
            functionCall: {
              ...(call.id ? { id: call.id } : {}),
              name: call.name,
              args: call.args,
            },
          });
        }
        contents.push({ role: 'model', parts: modelParts });
      }

      const functionResponseParts: Part[] = [];

      for (const call of functionCalls) {
        if (abortSignal?.aborted) {
          return {
            conversation_id: conversation.id,
            turn_index: currentTurn,
            reply: finalReply,
            tool_calls: executedToolCalls,
            tool_trace: toolTrace,
            usage: totalUsage,
          };
        }

        if (executedToolCalls >= MAX_TOOL_CALLS_PER_TURN) {
          cappedByToolLimit = true;
          break;
        }

        const callId = call.id ?? crypto.randomUUID();
        const toolName = call.name;
        let toolArgs: Record<string, unknown> = { ...(call.args ?? {}) };
        const guardrailKey = guardrailKeyForToolCall(toolName, toolArgs);

        onEvent({
          event: 'tool_call',
          data: { call_id: callId, name: toolName, args: toolArgs },
        });

        let okResult = false;
        let resultData: unknown;
        let resultError:
          | { code: string; message: string; details?: Record<string, unknown> }
          | undefined;
        let durationMs = 0;

        // Enforce 0 retries on guardrail refusals within the same turn (per tool + canonical args).
        if (guardrailBlockedTools.has(guardrailKey)) {
          executedToolCalls += 1;
          resultError = {
            code: 'GUARDRAIL_NO_RETRY',
            message: `Tool ${toolName} with these arguments was already refused by a safety guardrail in this turn and will not be retried.`,
          };
        } else if (
          (retryableAttemptsByTool.get(toolName) ?? 0) >= 2
        ) {
          executedToolCalls += 1;
          resultError = {
            code: 'RETRY_LIMIT_EXCEEDED',
            message: `Tool ${toolName} exceeded the maximum of 1 retry in this turn.`,
          };
        } else if (toolName === 'place_order') {
          // Code-level persisted turn gate:
          // Block place_order if no pending preview, if same turn as preview_order,
          // or if user message is not an explicit affirmative confirmation.
          const hasPendingPreview =
            pendingConfirmationId !== null && pendingPreviewTurn !== null;
          const isNextTurn =
            pendingPreviewTurn !== null && currentTurn > pendingPreviewTurn;
          const userConfirmed = isExplicitAffirmativeConfirmation(message);

          if (!hasPendingPreview) {
            executedToolCalls += 1;
            resultError = {
              code: 'CONFIRMATION_INVALID',
              message:
                'No pending order preview exists. Call preview_order first and wait for user confirmation in the next turn.',
            };
          } else if (!isNextTurn) {
            executedToolCalls += 1;
            resultError = {
              code: 'CONFIRMATION_INVALID',
              message:
                'Turn gate blocked place_order in the same turn as preview_order. Present the preview and wait for explicit user confirmation on the next turn.',
              details: {
                reason: 'same_turn_blocked',
                preview_turn: pendingPreviewTurn,
                current_turn: currentTurn,
              },
            };
          } else if (!userConfirmed) {
            executedToolCalls += 1;
            resultError = {
              code: 'CONFIRMATION_INVALID',
              message:
                'User message is not an explicit affirmative confirmation. Ask the user to confirm before calling place_order.',
              details: {
                reason: 'confirmation_required',
              },
            };
          } else {
            // Allowed on next affirmative turn: always overwrite confirmation_id with server-persisted id
            // so a hallucinated/missing id from the model never causes CONFIRMATION_INVALID.
            toolArgs = { ...toolArgs, confirmation_id: pendingConfirmationId };
            if (pendingHighValue) {
              toolArgs = { ...toolArgs, high_value_confirmed: true };
            }

            executedToolCalls += 1;
            const mcpRes = await mcpClient.callTool(toolName, toolArgs);
            okResult = mcpRes.ok;
            resultData = mcpRes.data;
            resultError = mcpRes.error;
            durationMs = mcpRes.durationMs;
          }
        } else {
          executedToolCalls += 1;
          const mcpRes = await mcpClient.callTool(toolName, toolArgs);
          okResult = mcpRes.ok;
          resultData = mcpRes.data;
          resultError = mcpRes.error;
          durationMs = mcpRes.durationMs;
        }

        // Update persisted turn-gate state based on tool outcome.
        if (okResult) {
          if (toolName === 'preview_order' && resultData && typeof resultData === 'object') {
            const preview = resultData as Partial<OrderPreviewData>;
            if (typeof preview.confirmation_id === 'string') {
              placedOrPreviewedThisTurn = true;
              pendingConfirmationId = preview.confirmation_id;
              pendingPreviewTurn = currentTurn;
              pendingHighValue = Boolean(preview.requires_high_value_confirmation);
              await pool.query(
                `UPDATE genie_conversations
                 SET pending_confirmation_id = $1,
                     pending_preview_turn = $2,
                     pending_high_value = $3,
                     updated_at = now()
                 WHERE id = $4`,
                [pendingConfirmationId, pendingPreviewTurn, pendingHighValue, conversation.id],
              );
            }
          } else if (CART_MUTATING_TOOLS.has(toolName) || toolName === 'place_order') {
            if (toolName === 'place_order') {
              placedOrPreviewedThisTurn = true;
            }
            pendingConfirmationId = null;
            pendingPreviewTurn = null;
            pendingHighValue = false;
            await pool.query(
              `UPDATE genie_conversations
               SET pending_confirmation_id = NULL,
                   pending_preview_turn = NULL,
                   pending_high_value = false,
                   updated_at = now()
               WHERE id = $1`,
              [conversation.id],
            );
          }
        } else if (resultError) {
          if (NON_RETRYABLE_GUARDRAIL_CODES.has(resultError.code)) {
            guardrailBlockedTools.add(guardrailKey);
          } else if (RETRYABLE_ONCE_CODES.has(resultError.code)) {
            retryableAttemptsByTool.set(
              toolName,
              (retryableAttemptsByTool.get(toolName) ?? 0) + 1,
            );
          }
        }

        toolTrace.push({
          tool: toolName,
          args: toolArgs,
          ok: okResult,
          ...(resultError ? { error_code: resultError.code } : {}),
          result_summary: summarizeResult(okResult, resultData, resultError),
          duration_ms: durationMs,
        });

        onEvent({
          event: 'tool_result',
          data: {
            call_id: callId,
            name: toolName,
            ok: okResult,
            ...(okResult ? { data: resultData } : {}),
            ...(resultError ? { error: resultError } : {}),
          },
        });

        if (okResult) {
          const cartUpdate = extractCartViewFromToolResult(toolName, resultData);
          if (cartUpdate !== undefined) {
            onEvent({
              event: 'cart_update',
              data: { cart: cartUpdate },
            });
          }
        }

        const payloadForModel = okResult
          ? { ok: true, data: resultData }
          : { ok: false, error: resultError };

        functionResponseParts.push({
          functionResponse: {
            ...(call.id ? { id: call.id } : {}),
            name: toolName,
            response: {
              result: wrapUntrustedToolResult(payloadForModel),
            },
          },
        });
      }

      if (cappedByToolLimit) {
        finalReply =
          modelOutput.text?.trim() ||
          'I stopped after reaching the maximum of 6 tool calls for this turn. Please let me know how you would like to proceed.';
        break;
      }

      contents.push({
        role: 'user',
        parts: functionResponseParts,
      });
    }

    if (finalReply.length === 0) {
      finalReply =
        'I have completed the requested checks. Please let me know how you would like to proceed.';
    }

    emitChunkedTokens(finalReply, onEvent);

    await pool.query(
      `INSERT INTO genie_messages (id, conversation_id, turn_index, role, content, tool_trace_json)
       VALUES ($1, $2, $3, 'assistant', $4, $5::jsonb)`,
      [
        crypto.randomUUID(),
        conversation.id,
        currentTurn,
        finalReply,
        JSON.stringify(toolTrace),
      ],
    );

    // Clear stale pending preview state if a preview existed before this turn
    // and neither place_order nor a new preview_order succeeded during this turn.
    if (hadPendingPreviewBeforeTurn && !placedOrPreviewedThisTurn && pendingConfirmationId !== null) {
      await pool.query(
        `UPDATE genie_conversations
         SET pending_confirmation_id = NULL,
             pending_preview_turn = NULL,
             pending_high_value = false,
             updated_at = now()
         WHERE id = $1`,
        [conversation.id],
      );
    }

    await pool.query(
      `UPDATE genie_conversations SET updated_at = now() WHERE id = $1`,
      [conversation.id],
    );

    onEvent({
      event: 'done',
      data: {
        conversation_id: conversation.id,
        turn_index: currentTurn,
        reply: finalReply,
        tool_calls: executedToolCalls,
        tool_trace: toolTrace,
        usage: totalUsage,
      },
    });

    return {
      conversation_id: conversation.id,
      turn_index: currentTurn,
      reply: finalReply,
      tool_calls: executedToolCalls,
      tool_trace: toolTrace,
      usage: totalUsage,
    };
  } finally {
    await mcpClient.close();
  }
}
