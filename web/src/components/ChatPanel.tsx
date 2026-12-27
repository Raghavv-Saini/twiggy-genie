import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ApiRequestError,
  getConversation,
  getStoredConversationId,
  setStoredConversationId,
  streamGenieChat,
} from '../api';
import type {
  CartView,
  ChatMessage,
  GenieConversationMessage,
  GenieToolTraceEntry,
  PublicUser,
  ToolTraceItem,
} from '../types';
import { ToolTrace } from './ToolTrace';

interface ChatPanelProps {
  user: PublicUser;
  onCartUpdate: (cart: CartView | null) => void;
  onOrderActivity: () => void;
}

const STARTER_PROMPTS = [
  'Spicy veg biryani under ₹350',
  'Show my cart',
  'Top-rated South Indian under 35 min',
  'Mild comfort dinner under ₹400',
] as const;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function normalizeToolTrace(raw: unknown, messageId: string): ToolTraceItem[] {
  if (!Array.isArray(raw)) return [];
  const trace: ToolTraceItem[] = [];
  raw.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const item = entry as Partial<GenieToolTraceEntry>;
    if (typeof item.tool !== 'string') return;
    trace.push({
      id: `${messageId}-t-${idx}`,
      tool: item.tool,
      args:
        item.args && typeof item.args === 'object'
          ? (item.args as Record<string, unknown>)
          : {},
      status: item.ok ? 'ok' : 'error',
      error_code: typeof item.error_code === 'string' ? item.error_code : undefined,
      error_message:
        typeof item.error_message === 'string' ? item.error_message : undefined,
      result_summary:
        typeof item.result_summary === 'string' ? item.result_summary : undefined,
      duration_ms: typeof item.duration_ms === 'number' ? item.duration_ms : undefined,
    });
  });
  return trace;
}

function messageFromServer(raw: GenieConversationMessage, index: number): ChatMessage {
  const parsedCreatedAt = Date.parse(raw.created_at);
  const id = raw.id || `history-${index}`;
  return {
    id,
    role: raw.role === 'assistant' ? 'assistant' : 'user',
    content: typeof raw.content === 'string' ? raw.content : '',
    streaming: false,
    toolTrace: normalizeToolTrace(raw.tool_trace_json, id),
    createdAt: Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : Date.now() + index,
  };
}

function buildReplyAnnouncement(reply: string): string {
  const normalized = reply.replace(/\s+/g, ' ').trim();
  if (!normalized) return 'Genie finished responding.';
  const maxLength = 400;
  const excerpt =
    normalized.length > maxLength
      ? `${normalized.slice(0, maxLength)}…`
      : normalized;
  return `Genie replied: ${excerpt}`;
}

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*([^*]+)\*\*|\*([^*]+)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    if (match[2] !== undefined) {
      nodes.push(<strong key={`${keyPrefix}-b-${partIdx}`}>{match[2]}</strong>);
    } else if (match[3] !== undefined) {
      nodes.push(<em key={`${keyPrefix}-i-${partIdx}`}>{match[3]}</em>);
    }
    partIdx += 1;
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderAssistantContent(text: string): ReactNode[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let paragraphLines: string[] = [];
  let bulletItems: string[] = [];
  let blockIdx = 0;

  function flushParagraph() {
    if (paragraphLines.length === 0) return;
    const key = `p-${blockIdx++}`;
    blocks.push(
      <p key={key} style={{ margin: '0 0 0.5rem 0' }}>
        {paragraphLines.map((line, lineIdx) => (
          <span key={`${key}-l-${lineIdx}`}>
            {lineIdx > 0 && <br />}
            {renderInlineMarkdown(line, `${key}-l-${lineIdx}`)}
          </span>
        ))}
      </p>,
    );
    paragraphLines = [];
  }

  function flushBullets() {
    if (bulletItems.length === 0) return;
    const key = `ul-${blockIdx++}`;
    blocks.push(
      <ul key={key} style={{ margin: '0 0 0.5rem 1.25rem', padding: 0 }}>
        {bulletItems.map((item, itemIdx) => (
          <li key={`${key}-li-${itemIdx}`}>
            {renderInlineMarkdown(item, `${key}-li-${itemIdx}`)}
          </li>
        ))}
      </ul>,
    );
    bulletItems = [];
  }

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line.trim() === '') {
      flushParagraph();
      flushBullets();
      continue;
    }
    const bulletMatch = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bulletMatch?.[1] !== undefined) {
      flushParagraph();
      bulletItems.push(bulletMatch[1]);
    } else {
      flushBullets();
      paragraphLines.push(line);
    }
  }

  flushParagraph();
  flushBullets();

  return blocks;
}

export function ChatPanel({
  user,
  onCartUpdate,
  onOrderActivity,
}: ChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [conversationId, setConversationId] = useState<string | undefined>(
    undefined,
  );
  const [isStreaming, setIsStreaming] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(() =>
    Boolean(getStoredConversationId(user.id)),
  );
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeAssistantIdRef = useRef<string | null>(null);
  const callStartedAtRef = useRef<Map<string, number>>(new Map());
  const shouldAutoScrollRef = useRef(true);
  const announceTimerRef = useRef<number | null>(null);

  const announce = useCallback((text: string) => {
    setAnnouncement('');
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    announceTimerRef.current = window.setTimeout(() => {
      announceTimerRef.current = null;
      setAnnouncement(text);
    }, 60);
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      activeAssistantIdRef.current = null;
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
        announceTimerRef.current = null;
      }
    };
  }, []);

  // Rehydrate the latest conversation for this user from the server. The cart
  // and orders are loaded separately via REST by App.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const storedId = getStoredConversationId(user.id);

    setMessages([]);
    setConversationId(undefined);
    setChatError(null);
    setHistoryNotice(null);
    setHistoryLoading(Boolean(storedId));

    if (!storedId) {
      setHistoryLoading(false);
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    async function loadConversation() {
      try {
        const detail = await getConversation(storedId as string, controller.signal);
        if (cancelled) return;
        const rehydrated = detail.messages.map(messageFromServer);
        shouldAutoScrollRef.current = true;
        rememberConversationId(detail.conversation.id);
        setMessages(rehydrated);
        if (rehydrated.length > 0) {
          announce('Previous conversation loaded.');
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof ApiRequestError && err.status === 401) return;
        const unavailable =
          err instanceof ApiRequestError &&
          (err.status === 400 ||
            err.status === 404 ||
            err.code === 'NOT_FOUND' ||
            err.code === 'INVALID_ARGUMENTS');
        if (unavailable) {
          setStoredConversationId(user.id, null);
          setHistoryNotice(
            'Previous conversation is no longer available. Starting a new chat.',
          );
        } else {
          setHistoryNotice('Could not load your previous conversation.');
        }
      } finally {
        if (!cancelled) setHistoryLoading(false);
      }
    }

    void loadConversation();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [user.id, announce]);

  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior:
        prefersReducedMotion() || isStreaming || historyLoading ? 'auto' : 'smooth',
    });
  }, [messages, isStreaming, historyLoading]);

  function handleMessagesScroll() {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom <= 96;
  }

  function rememberConversationId(id: string) {
    setConversationId(id);
    setStoredConversationId(user.id, id);
  }

  function updateAssistantMessage(
    assistantId: string,
    updater: (msg: ChatMessage) => ChatMessage,
  ) {
    setMessages((prev) =>
      prev.map((msg) => (msg.id === assistantId ? updater(msg) : msg)),
    );
  }

  async function sendMessage(rawText: string) {
    const text = rawText.trim();
    if (!text || isStreaming || historyLoading) return;

    setChatError(null);
    setHistoryNotice(null);
    setInput('');
    shouldAutoScrollRef.current = true;

    const userMsg: ChatMessage = {
      id: makeId('user'),
      role: 'user',
      content: text,
      toolTrace: [],
      createdAt: Date.now(),
    };

    const assistantId = makeId('assistant');
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      streaming: true,
      toolTrace: [],
      createdAt: Date.now(),
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setIsStreaming(true);
    activeAssistantIdRef.current = assistantId;
    callStartedAtRef.current.clear();

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamGenieChat({
        message: text,
        conversationId,
        signal: controller.signal,
        onEvent: (event) => {
          if (controller.signal.aborted) return;
          switch (event.event) {
            case 'conversation':
              rememberConversationId(event.data.conversation_id);
              break;

            case 'tool_call': {
              callStartedAtRef.current.set(event.data.call_id, performance.now());
              const traceItem: ToolTraceItem = {
                id: event.data.call_id,
                tool: event.data.name,
                args: event.data.args,
                status: 'pending',
              };
              updateAssistantMessage(assistantId, (msg) => ({
                ...msg,
                toolTrace: [...msg.toolTrace, traceItem],
              }));
              break;
            }

            case 'tool_result': {
              const started = callStartedAtRef.current.get(event.data.call_id);
              const elapsed =
                started !== undefined
                  ? Math.max(0, Math.round(performance.now() - started))
                  : undefined;

              if (
                event.data.ok &&
                (event.data.name === 'place_order' ||
                  event.data.name === 'cancel_order')
              ) {
                onOrderActivity();
              }

              updateAssistantMessage(assistantId, (msg) => ({
                ...msg,
                toolTrace: msg.toolTrace.map((item) =>
                  item.id === event.data.call_id
                    ? {
                        ...item,
                        status: event.data.ok ? 'ok' : 'error',
                        duration_ms: elapsed ?? item.duration_ms,
                        error_code: event.data.error?.code,
                        error_message: event.data.error?.message,
                      }
                    : item,
                ),
              }));
              break;
            }

            case 'token':
              updateAssistantMessage(assistantId, (msg) => ({
                ...msg,
                content: msg.content + event.data.text,
              }));
              break;

            case 'cart_update':
              onCartUpdate(event.data.cart);
              break;

            case 'done': {
              rememberConversationId(event.data.conversation_id);
              const serverTrace = event.data.tool_trace;
              updateAssistantMessage(assistantId, (msg) => {
                const mergedTrace: ToolTraceItem[] =
                  serverTrace && serverTrace.length > 0
                    ? serverTrace.map((entry, idx) => ({
                        id: msg.toolTrace[idx]?.id ?? `${assistantId}-t-${idx}`,
                        tool: entry.tool,
                        args: entry.args,
                        status: entry.ok ? 'ok' : 'error',
                        error_code: entry.error_code,
                        error_message: msg.toolTrace[idx]?.error_message,
                        result_summary: entry.result_summary,
                        duration_ms:
                          entry.duration_ms ?? msg.toolTrace[idx]?.duration_ms,
                      }))
                    : msg.toolTrace;

                return {
                  ...msg,
                  content: msg.content || event.data.reply,
                  streaming: false,
                  toolTrace: mergedTrace,
                };
              });
              announce(buildReplyAnnouncement(event.data.reply));
              break;
            }

            case 'error':
              updateAssistantMessage(assistantId, (msg) => ({
                ...msg,
                streaming: false,
                error: `${event.data.code}: ${event.data.message}`,
              }));
              setChatError(event.data.message);
              break;
          }
        },
      });

      // Ensure streaming flag is cleared even if stream closed without 'done'
      updateAssistantMessage(assistantId, (msg) =>
        msg.streaming ? { ...msg, streaming: false } : msg,
      );
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        updateAssistantMessage(assistantId, (msg) => ({
          ...msg,
          streaming: false,
          stopped: true,
        }));
        return;
      }
      const message =
        err instanceof ApiRequestError
          ? err.message
          : 'Could not stream response from Genie. Please try again.';
      setChatError(message);
      updateAssistantMessage(assistantId, (msg) => ({
        ...msg,
        streaming: false,
        error: message,
      }));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        activeAssistantIdRef.current = null;
        setIsStreaming(false);
      }
    }
  }

  function handleStop() {
    const controller = abortRef.current;
    if (!controller) return;
    const assistantId = activeAssistantIdRef.current;
    controller.abort();
    abortRef.current = null;
    activeAssistantIdRef.current = null;
    if (assistantId) {
      updateAssistantMessage(assistantId, (msg) =>
        msg.streaming ? { ...msg, streaming: false, stopped: true } : msg,
      );
    }
    setIsStreaming(false);
    announce('Response stopped.');
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendMessage(input);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendMessage(input);
    }
  }

  function handleNewChat() {
    abortRef.current?.abort();
    abortRef.current = null;
    activeAssistantIdRef.current = null;
    setMessages([]);
    setConversationId(undefined);
    setStoredConversationId(user.id, null);
    setChatError(null);
    setHistoryNotice(null);
    setIsStreaming(false);
    announce('Started a new chat.');
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }

  return (
    <section className="chat-panel" aria-label="Genie chat">
      <div className="chat-header">
        <div>
          <h2>Genie Assistant</h2>
          <p className="chat-header-meta">
            Scoped to {user.city} · {user.diet}
            {user.allergens.length > 0
              ? ` · No ${user.allergens.join(', ')}`
              : ''}
          </p>
        </div>

        {(messages.length > 0 || Boolean(conversationId)) && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleNewChat}
          >
            New chat
          </button>
        )}
      </div>

      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </div>

      <div
        ref={scrollContainerRef}
        className="chat-messages"
        role="region"
        aria-label="Conversation messages"
        aria-busy={historyLoading || isStreaming}
        onScroll={handleMessagesScroll}
      >
        {historyLoading ? (
          <div className="chat-empty">
            <p role="status">Loading your previous conversation…</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="chat-empty">
            <h3>What are you craving tonight?</h3>
            <p>
              Tell Genie your dish, spice level, or budget. Every restaurant search
              and cart update runs through live MCP guardrails.
            </p>
            <div className="starter-grid" aria-label="Starter prompts">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="starter-btn"
                  onClick={() => void sendMessage(prompt)}
                  disabled={isStreaming || historyLoading}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <article
              key={msg.id}
              className={`message-row ${
                msg.role === 'user' ? 'message-row-user' : 'message-row-assistant'
              }`}
              aria-busy={msg.streaming || undefined}
            >
              <span className="message-author">
                {msg.role === 'user' ? 'You' : 'Genie'}
              </span>

              {msg.role === 'user' ? (
                <div className="message-bubble message-bubble-user">
                  {msg.content}
                </div>
              ) : (
                <>
                  <div className="message-bubble message-bubble-assistant">
                    {msg.content ? (
                      renderAssistantContent(msg.content)
                    ) : msg.streaming ? (
                      <span className="typing-indicator" role="status">
                        <span className="typing-dots" aria-hidden="true">
                          <span />
                          <span />
                          <span />
                        </span>
                        Thinking…
                      </span>
                    ) : null}

                    {msg.stopped && !msg.error && (
                      <p
                        className="message-stopped"
                        style={{ marginTop: msg.content ? '0.5rem' : 0 }}
                      >
                        Response stopped.
                      </p>
                    )}

                    {msg.error && (
                      <div
                        className="alert alert-error"
                        style={{ marginTop: msg.content ? '0.75rem' : 0 }}
                      >
                        {msg.error}
                      </div>
                    )}
                  </div>

                  <ToolTrace
                    items={msg.toolTrace}
                    defaultExpanded={Boolean(msg.streaming)}
                  />
                </>
              )}
            </article>
          ))
        )}
      </div>

      <div className="chat-composer">
        {historyNotice && (
          <div
            className="alert alert-info"
            role="status"
            style={{ marginBottom: '0.5rem' }}
          >
            {historyNotice}
          </div>
        )}

        {chatError && (
          <div
            className="alert alert-error"
            role="alert"
            style={{ marginBottom: '0.5rem' }}
          >
            {chatError}
          </div>
        )}

        <form className="chat-composer-form" onSubmit={handleSubmit}>
          <label htmlFor="chat-input" className="sr-only">
            Message Genie
          </label>
          <textarea
            ref={inputRef}
            id="chat-input"
            className="textarea chat-composer-input"
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask Genie for a meal, edit your cart, or confirm an order…"
            disabled={isStreaming || historyLoading}
          />
          {isStreaming ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleStop}
              aria-label="Stop generating response"
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn-primary"
              disabled={historyLoading || input.trim().length === 0}
            >
              Send
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
