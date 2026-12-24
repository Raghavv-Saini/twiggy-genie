import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { UserRow } from '../contracts/types.js';
import { registerTwiggyTools } from './tools.js';

export function createUserMcpServer(user: UserRow): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '0.1.0',
  });

  registerTwiggyTools(server, user);
  return server;
}
