import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ApiEnvelope } from '../contracts/errors.js';

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  ok: boolean;
  data?: unknown;
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
  isError: boolean;
  rawText: string;
  durationMs: number;
}

export interface GenieMcpClientOptions {
  mcpBaseUrl: string;
  authToken: string;
}

function resolveMcpEndpointUrl(baseUrl: string): URL {
  const trimmed = baseUrl.replace(/\/+$/, '');
  const full = trimmed.endsWith('/mcp') ? trimmed : `${trimmed}/mcp`;
  return new URL(full);
}

export class GenieMcpClient {
  private readonly url: URL;
  private readonly authToken: string;
  private client: Client | null = null;
  private transport: StreamableHTTPClientTransport | null = null;

  constructor(options: GenieMcpClientOptions) {
    this.url = resolveMcpEndpointUrl(options.mcpBaseUrl);
    this.authToken = options.authToken;
  }

  private async ensureConnected(): Promise<Client> {
    if (this.client !== null) {
      return this.client;
    }

    const transport = new StreamableHTTPClientTransport(this.url, {
      requestInit: {
        headers: {
          Authorization: `Bearer ${this.authToken}`,
        },
      },
    });
    const client = new Client({
      name: 'twiggy-genie-agent',
      version: '0.1.0',
    });

    await client.connect(transport);
    this.transport = transport;
    this.client = client;
    return client;
  }

  public async listTools(): Promise<McpToolDefinition[]> {
    const client = await this.ensureConnected();
    const result = await client.listTools();
    return result.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as Record<string, unknown>,
    }));
  }

  public async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    const startedAt = Date.now();
    try {
      const client = await this.ensureConnected();
      const result = await client.callTool({
        name,
        arguments: args,
      });
      const durationMs = Date.now() - startedAt;

      const contentParts = Array.isArray(result.content) ? result.content : [];
      const textPart = contentParts.find(
        (part): part is { type: string; text: string } =>
          typeof part === 'object' &&
          part !== null &&
          (part as { type?: unknown }).type === 'text' &&
          typeof (part as { text?: unknown }).text === 'string',
      );
      const rawText = textPart?.text ?? JSON.stringify(result);
      const isError = Boolean(result.isError);

      try {
        const parsed = JSON.parse(rawText) as ApiEnvelope<unknown>;
        if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
          if (parsed.ok) {
            return {
              ok: true,
              data: parsed.data,
              isError: false,
              rawText,
              durationMs,
            };
          }
          return {
            ok: false,
            error: {
              code: parsed.error.code,
              message: parsed.error.message,
              ...(parsed.error.details !== undefined ? { details: parsed.error.details } : {}),
            },
            isError: true,
            rawText,
            durationMs,
          };
        }
      } catch {
        // Non-JSON response falls through below.
      }

      if (isError) {
        return {
          ok: false,
          error: {
            code: 'TOOL_ERROR',
            message: rawText,
          },
          isError: true,
          rawText,
          durationMs,
        };
      }

      return {
        ok: true,
        data: rawText,
        isError: false,
        rawText,
        durationMs,
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        error: {
          code: 'SERVER_ERROR',
          message,
        },
        isError: true,
        rawText: message,
        durationMs,
      };
    }
  }

  public async close(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = null;
    this.transport = null;

    await client?.close().catch(() => undefined);
    await transport?.close().catch(() => undefined);
  }
}

export function createGenieMcpClient(options: GenieMcpClientOptions): GenieMcpClient {
  return new GenieMcpClient(options);
}
