import { connectDatabase, disconnectDatabase } from './config/database.js';
import { env } from './config/env.js';
import { createQueueBackend, createFairQueue } from './queues/queueFactory.js';
import { JobWorker } from './services/workerService.js';

export async function runWorkerProcess(): Promise<void> {
  await connectDatabase(env.mongodbUri);
  const backend = createQueueBackend();
  try {
    await backend.serverTimeMs();
  } catch (error) {
    await backend.close();
    await disconnectDatabase();
    throw new Error(`Queue backend connection failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const worker = new JobWorker(createFairQueue(backend), {
    workerId: `${env.nodeId}-worker-${process.pid}`,
    concurrency: env.workerConcurrency,
    pollIntervalMs: env.workerPollIntervalMs,
  });
  worker.start();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.info(`[Worker] ${signal} received; shutting down`);
    await worker.stop();
    await Promise.all([backend.close(), disconnectDatabase()]);
  };
  process.once('SIGINT', () => void shutdown('SIGINT').catch((error) => console.error(error)));
  process.once('SIGTERM', () => void shutdown('SIGTERM').catch((error) => console.error(error)));
}
