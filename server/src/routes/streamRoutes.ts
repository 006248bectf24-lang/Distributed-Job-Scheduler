import { Router } from 'express';
import { FairQueueService } from '@djs/shared';
import { authenticate } from '../middleware/auth.js';
import { getExecutionById } from '../services/jobService.js';

/**
 * Server-Sent Events (SSE) endpoint streaming live worker execution logs
 * directly from Redis Pub/Sub without polling MongoDB.
 */
export function createStreamRouter(fairQueue: FairQueueService): Router {
  const router = Router();

  router.get('/executions/:executionId/logs', authenticate, async (req, res) => {
    const executionId = String(req.params.executionId);

    try {
      const exec = await getExecutionById(
        req.auth!.tenantId,
        req.auth!.role,
        executionId,
      );

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();

      // Send historical logs first so client catches up seamlessly
      for (const entry of exec.logs) {
        res.write(`data: ${JSON.stringify({ ...entry, executionId, traceId: exec.traceId })}\n\n`);
      }

      const sub = await fairQueue.subscribeExecutionLogs(executionId, (event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      });

      const keepalive = setInterval(() => {
        res.write(': keepalive\n\n');
      }, 15_000);

      req.on('close', () => {
        clearInterval(keepalive);
        void sub.unsubscribe();
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Execution not found' });
    }
  });

  return router;
}
