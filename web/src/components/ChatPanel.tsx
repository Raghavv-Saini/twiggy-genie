import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ApiRequestError, streamGenieChat } from '../api';
import type { CartView, ChatMessage, PublicUser, ToolTraceItem } from '../types';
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

  const endRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const callStartedAtRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, isStreaming]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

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
    if (!text || isStreaming) return;

    setChatError(null);
    setInput('');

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
    callStartedAtRef.current.clear();

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamGenieChat({
        message: text,
        conversationId,
        signal: controller.signal,
        onEvent: (event) => {
          switch (event.event) {
            case 'conversation':
              setConversationId(event.data.conversation_id);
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
              setConversationId(event.data.conversation_id);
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
      if (err instanceof DOMException && err.name === 'AbortError') {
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
      setIsStreaming(false);
      abortRef.current = null;
    }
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
    setMessages([]);
    setConversationId(undefined);
    setChatError(null);
    setIsStreaming(false);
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

        {messages.length > 0 && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleNewChat}
            disabled={isStreaming}
          >
            New chat
          </button>
        )}
      </div>

      <div
        className="chat-messages"
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-label="Conversation messages"
      >
        {messages.length === 0 ? (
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
                  disabled={isStreaming}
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

                    {msg.error && (
                      <div
                        className="alert alert-error"
                        role="alert"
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
        <div ref={endRef} />
      </div>

      <div className="chat-composer">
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
            id="chat-input"
            className="textarea chat-composer-input"
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask Genie for a meal, edit your cart, or confirm an order…"
            disabled={isStreaming}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={isStreaming || input.trim().length === 0}
          >
            {isStreaming ? 'Sending…' : 'Send'}
          </button>
        </form>
      </div>
    </section>
  );
}
