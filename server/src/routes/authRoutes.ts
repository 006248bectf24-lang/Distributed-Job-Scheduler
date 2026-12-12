import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  createApiKey,
  listApiKeys,
  loginUser,
  registerUser,
  revokeApiKey,
} from '../services/authService.js';

export function createAuthRouter(): Router {
  const router = Router();

  router.post('/register', async (req, res) => {
    try {
      const { email, password, name, tenantName } = req.body ?? {};
      if (!email || !password || !name) {
        res.status(400).json({ error: 'email, password, and name are required' });
        return;
      }
      if (String(password).length < 6) {
        res.status(400).json({ error: 'password must be at least 6 characters' });
        return;
      }
      const result = await registerUser({ email, password, name, tenantName });
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed' });
    }
  });

  router.post('/login', async (req, res) => {
    try {
      const { email, password } = req.body ?? {};
      if (!email || !password) {
        res.status(400).json({ error: 'email and password are required' });
        return;
      }
      const result = await loginUser({ email, password });
      res.json(result);
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Login failed' });
    }
  });

  router.get('/me', authenticate, async (req, res) => {
    res.json({ auth: req.auth });
  });

  router.get('/api-keys', authenticate, async (req, res) => {
    const keys = await listApiKeys(req.auth!.tenantId);
    res.json({ keys });
  });

  router.post('/api-keys', authenticate, async (req, res) => {
    try {
      const { name, rateLimitPerMin } = req.body ?? {};
      if (!name) {
        res.status(400).json({ error: 'API key name is required' });
        return;
      }
      const key = await createApiKey({
        name,
        tenantId: req.auth!.tenantId,
        userId: req.auth!.userId,
        rateLimitPerMin: rateLimitPerMin ? Number(rateLimitPerMin) : undefined,
      });
      res.status(201).json(key);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create API key' });
    }
  });

  router.delete('/api-keys/:id', authenticate, async (req, res) => {
    try {
      await revokeApiKey(req.auth!.tenantId, req.auth!.userId, String(req.params.id));
      res.json({ revoked: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'API key not found' });
    }
  });

  return router;
}
