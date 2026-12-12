import { runWorkerProcess } from '@djs/server/worker';

void runWorkerProcess().catch((error: unknown) => {
  console.error('[Worker] Startup failed:', error);
  process.exitCode = 1;
});
