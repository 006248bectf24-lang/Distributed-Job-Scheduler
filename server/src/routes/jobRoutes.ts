import { Router } from 'express';
import { FairQueueService, JobStatus } from '@djs/shared';
import { authenticate } from '../middleware/auth.js';
import {
  createJob,
  deleteJob,
  formatExecutionLogsAsCsv,
  getExecutionById,
  getJobById,
  listJobExecutions,
  listJobs,
  triggerManualRun,
  updateJobStatus,
} from '../services/jobService.js';

export function createJobRouter(fairQueue: FairQueueService): Router {
  const router = Router();

  router.use(authenticate);

  router.get('/', async (req, res) => {
    try {
      const result = await listJobs(req.auth!.tenantId, req.auth!.role, {
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        type: typeof req.query.type === 'string' ? req.query.type : undefined,
        tenantFilter: typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list jobs' });
    }
  });

  router.post('/', async (req, res) => {
    try {
      const { name, type, schedule, timezone, payload, timeoutMs, maxRetries, concurrencyLimit } =
        req.body ?? {};
      if (!name || !type || !schedule) {
        res.status(400).json({ error: 'name, type, and schedule are required' });
        return;
      }
      const job = await createJob(req.auth!.tenantId, req.auth!.userId, {
        name,
        type,
        schedule,
        timezone,
        payload,
        timeoutMs: timeoutMs ? Number(timeoutMs) : undefined,
        maxRetries: maxRetries !== undefined ? Number(maxRetries) : undefined,
        concurrencyLimit: concurrencyLimit ? Number(concurrencyLimit) : undefined,
      });
      res.status(201).json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create job' });
    }
  });

  router.get('/:id', async (req, res) => {
    try {
      const job = await getJobById(req.auth!.tenantId, req.auth!.role, String(req.params.id));
      res.json({ job });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job not found' });
    }
  });

  router.patch('/:id/status', async (req, res) => {
    try {
      const { status } = req.body ?? {};
      const allowed: JobStatus[] = ['active', 'paused', 'disabled'];
      if (!allowed.includes(status)) {
        res.status(400).json({ error: 'status must be active, paused, or disabled' });
        return;
      }
      const job = await updateJobStatus(
        req.auth!.tenantId,
        req.auth!.role,
        req.auth!.userId,
        String(req.params.id),
        status,
      );
      res.json({ job });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job not found' });
    }
  });

  router.post('/:id/trigger', async (req, res) => {
    try {
      const execution = await triggerManualRun(
        req.auth!.tenantId,
        req.auth!.role,
        req.auth!.userId,
        String(req.params.id),
        fairQueue,
      );
      res.status(202).json({ execution });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job not found' });
    }
  });

  router.delete('/:id', async (req, res) => {
    try {
      await deleteJob(
        req.auth!.tenantId,
        req.auth!.role,
        req.auth!.userId,
        String(req.params.id),
      );
      res.json({ deleted: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job not found' });
    }
  });

  router.get('/:id/executions', async (req, res) => {
    try {
      const executions = await listJobExecutions(
        req.auth!.tenantId,
        req.auth!.role,
        String(req.params.id),
        req.query.limit ? Number(req.query.limit) : 50,
      );
      res.json({ executions });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load executions' });
    }
  });

  router.post('/executions/:executionId/cancel', async (req, res) => {
    try {
      // Enforce tenant ownership before cancelling
      await getExecutionById(
        req.auth!.tenantId,
        req.auth!.role,
        String(req.params.executionId),
      );
      await fairQueue.requestCancellation(String(req.params.executionId));
      res.json({ cancelled: true });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Execution not found' });
    }
  });

  router.get('/executions/:executionId/export', async (req, res) => {
    try {
      const exec = await getExecutionById(
        req.auth!.tenantId,
        req.auth!.role,
        String(req.params.executionId),
      );
      const format = String(req.query.format ?? 'json').toLowerCase();
      if (format === 'csv') {
        const csv = formatExecutionLogsAsCsv(exec);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${exec.executionId}-logs.csv"`,
        );
        res.send(csv);
        return;
      }

      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${exec.executionId}-logs.json"`,
      );
      res.json({
        executionId: exec.executionId,
        jobName: exec.jobName,
        status: exec.status,
        traceId: exec.traceId,
        logs: exec.logs,
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Execution not found' });
    }
  });

  return router;
}
