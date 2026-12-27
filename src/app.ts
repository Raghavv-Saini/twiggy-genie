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
  enableRateLimit?: boolean;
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

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function createSlidingWindowRateLimiter(
  maxRequests: number,
  windowMs: number,
  forceEnable = false,
) {
  const hits = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!forceEnable && process.env.NODE_ENV === 'test') {
      next();
      return;
    }

    const ip = req.ip ?? req.socket?.remoteAddress ?? '';
    if (!forceEnable && LOOPBACK_IPS.has(ip)) {
      next();
      return;
    }

    const now = Date.now();
    const cutoff = now - windowMs;
    const key = ip || 'unknown';
    const existing = hits.get(key);
    const recent = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (recent.length >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((recent[0]! + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json(
        fail('INVALID_ARGUMENTS', 'Too many requests. Please try again later.', {
          reason: 'rate_limited',
          retry_after_seconds: retryAfterSeconds,
        }),
      );
      hits.set(key, recent);
      return;
    }

    recent.push(now);
    hits.set(key, recent);

    if (hits.size > 5000) {
      for (const [entryKey, timestamps] of hits) {
        const kept = timestamps.filter((ts) => ts > cutoff);
        if (kept.length === 0) {
          hits.delete(entryKey);
        } else {
          hits.set(entryKey, kept);
        }
      }
    }

    next();
  };
}

export function createApp(options?: CreateAppOptions): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'",
    );
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const windowMs = 60_000;
  const forceRateLimit = options?.enableRateLimit === true;
  app.use('/api/eval/token', createSlidingWindowRateLimiter(60, windowMs, forceRateLimit));
  app.use('/api/auth/login', createSlidingWindowRateLimiter(30, windowMs, forceRateLimit));
  app.use('/api/auth/signup', createSlidingWindowRateLimiter(30, windowMs, forceRateLimit));
  app.use('/api/genie/chat', createSlidingWindowRateLimiter(30, windowMs, forceRateLimit));

  app.get('/health', async (_req, res) => {
    try {
      await getPool().query('SELECT 1');
      res.status(200).json(ok({ status: 'ok', db: 'connected' }));
    } catch {
      res.status(503).json(
        fail('INTERNAL_ERROR', 'Database health check failed.', { db: 'disconnected' }),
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
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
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

    console.error(
      JSON.stringify({
        event: 'http_internal_error',
        method: req.method,
        path: req.path,
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    res.status(500).json(fail('INTERNAL_ERROR', 'An unexpected internal error occurred.'));
  });

  return app;
}
