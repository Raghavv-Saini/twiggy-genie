import { Router } from 'express';
import { fail, ok } from '../contracts/errors.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  createEvalTokenUser,
  login,
  logout,
  signup,
} from '../services/auth.service.js';
import { getProfile, updateProfile } from '../services/profile.service.js';

export function createAuthRouter(): Router {
  const router = Router();

  router.post('/api/auth/signup', async (req, res) => {
    const result = await signup(req.body);
    res.status(201).json(ok(result));
  });

  router.post('/api/auth/login', async (req, res) => {
    const result = await login(req.body);
    res.status(200).json(ok(result));
  });

  router.post('/api/auth/logout', authMiddleware, async (req, res) => {
    const token = req.authToken;
    if (!token) {
      res.status(401).json(fail('UNAUTHORIZED', 'Missing bearer token.'));
      return;
    }
    await logout(token);
    res.status(200).json(ok({ logged_out: true }));
  });

  router.get('/api/profile', authMiddleware, async (req, res) => {
    const user = req.user;
    if (!user) {
      res.status(401).json(fail('UNAUTHORIZED', 'Authentication required.'));
      return;
    }
    const profile = await getProfile(user.id);
    res.status(200).json(ok({ user: profile }));
  });

  router.patch('/api/profile', authMiddleware, async (req, res) => {
    const user = req.user;
    if (!user) {
      res.status(401).json(fail('UNAUTHORIZED', 'Authentication required.'));
      return;
    }
    const profile = await updateProfile(user.id, req.body);
    res.status(200).json(ok({ user: profile }));
  });

  router.post('/api/eval/token', async (req, res) => {
    const result = await createEvalTokenUser(req.body);
    res.status(200).json({ token: result.token, ok: true, data: result });
  });

  return router;
}
