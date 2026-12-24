import fs from 'node:fs';
import path from 'node:path';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from 'express';
import { ZodError } from 'zod';
import { AppError, fail, ok } from './contracts/errors.js';
import { getPool } from './db/pool.js';
import { zodErrorToAppError } from './services/auth.service.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createCommerceRouter } from './routes/commerce.routes.js';

export interface CreateAppOptions {
  mcpRouter?: Router;
  genieRouter?: Router;
}

function isMalformedJsonError(err: unknown): boolean {
  return (
    err instanceof SyntaxError &&
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: unknown }).status === 400 &&
    'body' in err
  );
}

function isReservedPath(pathname: string): boolean {
  return (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/mcp' ||
    pathname.startsWith('/mcp/') ||
    pathname === '/health' ||
    pathname.startsWith('/health/')
  );
}

export function createApp(options?: CreateAppOptions): Express {
  const app = express();

  app.use(express.json({ limit: '1mb' }));

  app.get('/health', async (_req, res) => {
    try {
      await getPool().query('SELECT 1');
      res.status(200).json(ok({ status: 'ok', db: 'connected' }));
    } catch {
      res.status(503).json(
        fail('INVALID_ARGUMENTS', 'Database health check failed.', { db: 'disconnected' }),
      );
    }
  });

  app.use(createAuthRouter());
  app.use(createCommerceRouter());

  if (options?.mcpRouter) {
    app.use('/mcp', options.mcpRouter);
  }

  if (options?.genieRouter) {
    app.use('/api/genie', options.genieRouter);
  }

  const webDistDir = path.resolve(process.cwd(), 'web', 'dist');
  const webIndexHtml = path.join(webDistDir, 'index.html');
  if (fs.existsSync(webIndexHtml)) {
    app.use(express.static(webDistDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || isReservedPath(req.path)) {
        next();
        return;
      }
      res.sendFile(webIndexHtml);
    });
  }

  // Global error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      return;
    }

    if (isMalformedJsonError(err)) {
      res
        .status(400)
        .json(fail('INVALID_ARGUMENTS', 'Malformed JSON request body.', { reason: 'invalid_json' }));
      return;
    }

    if (err instanceof AppError) {
      res.status(err.status).json(err.toEnvelope());
      return;
    }

    if (err instanceof ZodError) {
      const appError = zodErrorToAppError(err);
      res.status(appError.status).json(appError.toEnvelope());
      return;
    }

    res.status(500).json(fail('INVALID_ARGUMENTS', 'An unexpected internal error occurred.'));
  });

  return app;
}
