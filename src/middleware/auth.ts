import type { NextFunction, Request, Response } from 'express';
import { AppError, fail } from '../contracts/errors.js';
import type { UserRow } from '../contracts/types.js';
import { authenticateBearerToken } from '../services/auth.service.js';

declare global {
  namespace Express {
    interface Request {
      user?: UserRow;
      authToken?: string;
    }
  }
}

const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = BEARER_HEADER_REGEX.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

export async function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    res.status(401).json(fail('UNAUTHORIZED', 'Missing or invalid Authorization header.'));
    return;
  }

  try {
    const user = await authenticateBearerToken(token);
    req.user = user;
    req.authToken = token;
    next();
  } catch (error) {
    if (error instanceof AppError && error.code === 'UNAUTHORIZED') {
      res.status(401).json(fail('UNAUTHORIZED', error.message));
      return;
    }
    next(error);
  }
}
