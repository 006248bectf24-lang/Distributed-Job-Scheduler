import crypto from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@djs/shared';
import { env } from '../config/env.js';
import { ApiKeyModel, TenantModel, UserModel } from '../data/models.js';

export interface AuthContext {
  userId: string;
  tenantId: string;
  role: UserRole;
  authType: 'jwt' | 'api_key';
  apiKeyId?: string;
  rateLimitPerMin: number;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

export function signJwtToken(payload: { userId: string; tenantId: string; role: UserRole }): string {
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

/**
 * Authenticates requests via either Bearer JWT or `x-api-key` header,
 * enforces active tenant checks, and attaches isolated `req.auth` context.
 */
export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const apiKeyHeader = req.header('x-api-key');
    const authHeader = req.header('authorization');
    // Support SSE EventSource token query param for browser live-log streaming
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;

    if (apiKeyHeader) {
      const keyHash = hashApiKey(apiKeyHeader.trim());
      const apiKey = await ApiKeyModel.findOne({ keyHash, revokedAt: null });
      if (!apiKey) {
        res.status(401).json({ error: 'Invalid or revoked API key' });
        return;
      }

      const [tenant, user] = await Promise.all([
        TenantModel.findById(apiKey.tenantId),
        UserModel.findById(apiKey.userId),
      ]);

      if (!tenant || tenant.status === 'suspended') {
        res.status(403).json({ error: 'Tenant workspace is suspended or missing' });
        return;
      }
      if (!user) {
        res.status(401).json({ error: 'API key owner no longer exists' });
        return;
      }

      await ApiKeyModel.updateOne({ _id: apiKey._id }, { $set: { lastUsedAt: new Date() } });

      req.auth = {
        userId: user._id.toString(),
        tenantId: tenant._id.toString(),
        role: user.role,
        authType: 'api_key',
        apiKeyId: apiKey._id.toString(),
        rateLimitPerMin: apiKey.rateLimitPerMin || tenant.rateLimitPerMin,
      };
      next();
      return;
    }

    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : queryToken?.trim();

    if (!token) {
      res.status(401).json({ error: 'Missing Bearer token or x-api-key' });
      return;
    }

    const decoded = jwt.verify(token, env.jwtSecret) as {
      userId: string;
      tenantId: string;
      role: UserRole;
    };

    const tenant = await TenantModel.findById(decoded.tenantId);
    if (!tenant || tenant.status === 'suspended') {
      res.status(403).json({ error: 'Tenant workspace is suspended or missing' });
      return;
    }

    req.auth = {
      userId: decoded.userId,
      tenantId: decoded.tenantId,
      role: decoded.role,
      authType: 'jwt',
      rateLimitPerMin: tenant.rateLimitPerMin,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication credentials' });
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth || req.auth.role !== 'admin') {
    res.status(403).json({ error: 'Admin privileges required' });
    return;
  }
  next();
}
