import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { getEnv } from '../config/env.js';
import { AppError, fail, ok } from '../contracts/errors.js';
import { genieChatBodySchema } from '../contracts/schemas.js';
import {
  getConversationWithMessages,
  runGenieTurn,
  type GenieAgentSseEvent,
  type GenieModelRunner,
} from '../genie/agent.js';
import { authMiddleware } from '../middleware/auth.js';
import { zodErrorToAppError } from '../services/auth.service.js';

export interface CreateGenieRouterOptions {
  mcpBaseUrl?: string;
  modelRunner?: GenieModelRunner;
  turnDeadlineMs?: number;
}

const conversationIdParamSchema = z.object({
  id: z.string().uuid(),
});

function writeSseEvent(res: Response, event: GenieAgentSseEvent): void {
  res.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`);
}

export function createGenieRouter(options?: CreateGenieRouterOptions): Router {
  const router = Router();

  router.post('/chat', authMiddleware, async (req, res) => {
    const user = req.user;
    const authToken = req.authToken;
    if (!user || !authToken) {
      res.status(401).json(fail('UNAUTHORIZED', 'Missing or invalid Authorization header.'));
      return;
    }

    const parsed = genieChatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      const appError = zodErrorToAppError(parsed.error);
      res.status(appError.status).json(appError.toEnvelope());
      return;
    }

    const requestId = crypto.randomUUID();
    const mcpBaseUrl = options?.mcpBaseUrl ?? getEnv().appBaseUrl;

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Request-Id', requestId);
    res.flushHeaders();

    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    try {
      await runGenieTurn({
        user,
        authToken,
        message: parsed.data.message,
        conversationId: parsed.data.conversation_id,
        mcpBaseUrl,
        modelRunner: options?.modelRunner,
        turnDeadlineMs: options?.turnDeadlineMs,
        requestId,
        abortSignal: controller.signal,
        onEvent: (event) => {
          if (!res.writableEnded && !controller.signal.aborted) {
            writeSseEvent(res, event);
          }
        },
      });
    } catch (error) {
      if (controller.signal.aborted || res.writableEnded) {
        return;
      }
      if (error instanceof AppError) {
        writeSseEvent(res, {
          event: 'error',
          data: {
            code: error.code,
            message: error.message,
            request_id: requestId,
            ...(error.details !== undefined ? { details: error.details } : {}),
          },
        });
      } else {
        console.error(
          JSON.stringify({
            event: 'genie_sse_error',
            request_id: requestId,
            conversation_id: parsed.data.conversation_id ?? null,
            user_id: user.id,
            error_name: error instanceof Error ? error.name : typeof error,
            error_message: error instanceof Error ? error.message : String(error),
            ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
          }),
        );
        writeSseEvent(res, {
          event: 'error',
          data: {
            code: 'INTERNAL_ERROR',
            message:
              'Genie encountered a temporary error while processing your request. Please try again.',
            request_id: requestId,
          },
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  router.get('/conversations/:id', authMiddleware, async (req, res, next) => {
    const user = req.user;
    if (!user) {
      res.status(401).json(fail('UNAUTHORIZED', 'Missing or invalid Authorization header.'));
      return;
    }

    const parsedParams = conversationIdParamSchema.safeParse(req.params);
    if (!parsedParams.success) {
      const appError = zodErrorToAppError(parsedParams.error);
      res.status(appError.status).json(appError.toEnvelope());
      return;
    }

    try {
      const data = await getConversationWithMessages(user.id, parsedParams.data.id);
      res.status(200).json(ok(data));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
