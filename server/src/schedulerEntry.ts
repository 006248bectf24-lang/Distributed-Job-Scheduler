import { connectDatabase, disconnectDatabase } from './config/database.js';
import { env } from './config/env.js';
import { createQueueBackend, createFairQueue } from './queues/queueFactory.js';
import { DistributedScheduler } from './scheduler/leaderScheduler.js';

async function startScheduler(): Promise<void> {
  await connectDatabase(env.mongodbUri);
  const backend = createQueueBackend();
  try {
    await backend.serverTimeMs();
  } catch (error) {
    await backend.close();
    await disconnectDatabase();
    throw new Error(`Queue backend connection failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const scheduler = new DistributedScheduler({
    nodeId: env.nodeId,
    fairQueue: createFairQueue(backend),
    leaderTtlMs: env.leaderTtlMs,
    pollIntervalMs: env.schedulerPollIntervalMs,
    clockDriftToleranceMs: env.clockDriftToleranceMs,
  });
  scheduler.start();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.info(`[Scheduler] ${signal} received; shutting down`);
    await scheduler.stop();
    await Promise.all([backend.close(), disconnectDatabase()]);
  };
  process.once('SIGINT', () => void shutdown('SIGINT').catch((error) => console.error(error)));
  process.once('SIGTERM', () => void shutdown('SIGTERM').catch((error) => console.error(error)));
}

void startScheduler().catch((error: unknown) => {
  console.error('[Scheduler] Startup failed:', error);
  process.exitCode = 1;
});
