import { NextFunction, Request, Response } from 'express';
import { CoordinationBackend } from '@djs/shared';

/**
 * Per-tenant and per-API-key sliding-window rate limiter backed by Redis
 * (or InMemoryBackend in standalone/test mode).
 */
export function createRateLimiter(backend: CoordinationBackend) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.auth) {
      next();
      return;
    }

    const limit = Math.max(10, req.auth.rateLimitPerMin);
    const windowMs = 60_000;
    const scopeKey = req.auth.apiKeyId
      ? `djs:ratelimit:apikey:${req.auth.apiKeyId}`
      : `djs:ratelimit:tenant:${req.auth.tenantId}`;

    const result = await backend.slidingWindowIncrement(scopeKey, windowMs, limit);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - result.count)));

    if (!result.allowed) {
      res.status(429).json({
        error: 'Rate limit exceeded for tenant or API key',
        limitPerMinute: limit,
      });
      return;
    }

    next();
  };
}
