import dotenv from 'dotenv';
import path from 'node:path';

// Load root .env if present
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 4000),
  nodeId: process.env.NODE_ID ?? `scheduler-${Math.floor(Math.random() * 10_000)}`,
  runEmbeddedScheduler: process.env.RUN_EMBEDDED_SCHEDULER !== 'false',
  mongodbUri:
    process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/distributed_scheduler',
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  useMemoryQueue: process.env.USE_MEMORY_QUEUE === 'true',
  runEmbeddedWorker: process.env.RUN_EMBEDDED_WORKER === 'true' || process.env.USE_MEMORY_QUEUE === 'true',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-change-me-in-production-32chars',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  leaderTtlMs: Number(process.env.LEADER_TTL_MS ?? 10_000),
  schedulerPollIntervalMs: Number(process.env.SCHEDULER_POLL_INTERVAL_MS ?? 1_000),
  clockDriftToleranceMs: Number(process.env.CLOCK_DRIFT_TOLERANCE_MS ?? 500),
  defaultTenantConcurrencyCap: Number(process.env.DEFAULT_TENANT_CONCURRENCY_CAP ?? 5),
  defaultRateLimitPerMin: Number(process.env.DEFAULT_RATE_LIMIT_PER_MIN ?? 120),
  alertFailureRateThreshold: Number(process.env.ALERT_FAILURE_RATE_THRESHOLD ?? 0.25),
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 10),
  workerPollIntervalMs: Number(process.env.WORKER_POLL_INTERVAL_MS ?? 250),
};
