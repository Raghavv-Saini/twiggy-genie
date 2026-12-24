import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Router } from 'express';
import { fail } from '../contracts/errors.js';
import { createUserMcpServer } from '../mcp/server.js';
import { authMiddleware } from '../middleware/auth.js';

export function createMcpRouter(): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res
      .status(405)
      .json(fail('INVALID_ARGUMENTS', 'Method not allowed on stateless /mcp endpoint'));
  });

  router.delete('/', (_req, res) => {
    res
      .status(405)
      .json(fail('INVALID_ARGUMENTS', 'Method not allowed on stateless /mcp endpoint'));
  });

  router.post('/', authMiddleware, async (req, res) => {
    const user = req.user;
    if (user === undefined) {
      res.status(401).json(fail('UNAUTHORIZED', 'Missing or invalid Authorization header.'));
      return;
    }

    const server = createUserMcpServer(user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    let closed = false;
    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    };

    res.on('close', cleanup);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      cleanup();
      if (!res.headersSent) {
        res.status(500).json(
          fail('INVALID_ARGUMENTS', 'An unexpected internal error occurred.', {}),
        );
      }
    }
  });

  return router;
}
