import cors from 'cors';
import express, { RequestHandler } from 'express';
import helmet from 'helmet';
import { createServer } from 'node:http';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { env } from './config/env.js';
import { createRateLimiter } from './middleware/rateLimiter.js';
import { authenticate } from './middleware/auth.js';
import { metricsRegistry } from './observability/metrics.js';
import { createQueueBackend, createFairQueue } from './queues/queueFactory.js';
import { DistributedScheduler } from './scheduler/leaderScheduler.js';
import { createAdminRouter } from './routes/adminRoutes.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createJobRouter } from './routes/jobRoutes.js';
import { createMetricsRouter } from './routes/metricsRoutes.js';
import { createStreamRouter } from './routes/streamRoutes.js';
import { JobWorker } from './services/workerService.js';
import { CoordinationBackend } from '@djs/shared';

const app = express();
const server = createServer(app);

app.disable('x-powered-by');
app.use(helmet());
app.use(
  cors({
    origin:
      env.corsOrigin === '*'
        ? '*'
        : env.corsOrigin.split(',').map((origin) => origin.trim()).filter(Boolean),
  }),
);
app.use(express.json({ limit: '1mb' }));

function createApiGuard(backend: CoordinationBackend): RequestHandler {
  const rateLimit = createRateLimiter(backend);
  return (req, res, next) => {
    if (req.path === '/auth/login' || req.path === '/auth/register') {
      next();
      return;
    }
    authenticate(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      void rateLimit(req, res, next).catch(next);
    });
  };
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
app.get('/metrics', async (_req, res, next) => {
  try {
    res.setHeader('Content-Type', metricsRegistry.contentType);
    res.send(await metricsRegistry.metrics());
  } catch (error) {
    next(error);
  }
});

async function start(): Promise<void> {
  await connectDatabase(env.mongodbUri);
  const backend = createQueueBackend();
  try {
    await backend.serverTimeMs();
  } catch (error) {
    await backend.close();
    throw new Error(`Queue backend connection failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const fairQueue = createFairQueue(backend);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });
  app.use('/api', createApiGuard(backend));
  app.use('/api/auth', createAuthRouter());
  app.use('/api/jobs', createJobRouter(fairQueue));
  app.use('/api/metrics', createMetricsRouter(fairQueue));
  app.use('/api/stream', createStreamRouter(fairQueue));
  app.use('/api/admin', createAdminRouter(fairQueue));

  app.use((req, res) => {
    res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
  });
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Server] Request error:', error);
    res.status(500).json({ error: 'Internal server error' });
  });

  const scheduler = env.runEmbeddedScheduler
    ? new DistributedScheduler({
        nodeId: env.nodeId,
        fairQueue,
        leaderTtlMs: env.leaderTtlMs,
        pollIntervalMs: env.schedulerPollIntervalMs,
        clockDriftToleranceMs: env.clockDriftToleranceMs,
      })
    : null;
  const worker = env.runEmbeddedWorker
    ? new JobWorker(fairQueue, {
        workerId: `${env.nodeId}-worker`,
        concurrency: env.workerConcurrency,
        pollIntervalMs: env.workerPollIntervalMs,
      })
    : null;

  scheduler?.start();
  worker?.start();
  server.listen(env.port, () => {
    console.info(`[Server] Listening on port ${env.port}`);
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.info(`[Server] ${signal} received; shutting down`);
    scheduler && (await scheduler.stop());
    worker && (await worker.stop());
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await Promise.all([backend.close(), disconnectDatabase()]);
  };
  process.once('SIGINT', () => void shutdown('SIGINT').catch((error) => console.error(error)));
  process.once('SIGTERM', () => void shutdown('SIGTERM').catch((error) => console.error(error)));
}

void start().catch((error: unknown) => {
  console.error('[Server] Startup failed:', error);
  process.exitCode = 1;
});
