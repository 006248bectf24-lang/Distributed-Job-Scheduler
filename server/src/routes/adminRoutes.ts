import { Router } from 'express';
import { FairQueueService } from '@djs/shared';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import { AuditLogModel, ExecutionModel, JobModel } from '../data/models.js';
import {
  getSystemHealth,
  listAllTenantsWithUsage,
  listDeadLetterJobs,
  requeueDeadLetterJob,
  updateTenantState,
} from '../services/adminService.js';

export function createAdminRouter(fairQueue: FairQueueService): Router {
  const router = Router();

  router.use(authenticate, requireAdmin);

  router.get('/tenants', async (_req, res) => {
    const tenants = await listAllTenantsWithUsage(fairQueue);
    res.json({ tenants });
  });

  router.patch('/tenants/:id', async (req, res) => {
    try {
      const { status, concurrencyCap, rateLimitPerMin } = req.body ?? {};
      const tenant = await updateTenantState(
        req.auth!.userId,
        String(req.params.id),
        {
          ...(status ? { status } : {}),
          ...(concurrencyCap !== undefined ? { concurrencyCap: Number(concurrencyCap) } : {}),
          ...(rateLimitPerMin !== undefined ? { rateLimitPerMin: Number(rateLimitPerMin) } : {}),
        },
        fairQueue,
      );
      res.json({ tenant });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update tenant' });
    }
  });

  router.get('/dlq', async (_req, res) => {
    const items = await listDeadLetterJobs();
    res.json({ items });
  });

  router.post('/dlq/:id/requeue', async (req, res) => {
    try {
      const result = await requeueDeadLetterJob(
        req.auth!.userId,
        String(req.params.id),
        fairQueue,
      );
      res.status(202).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to requeue DLQ item' });
    }
  });

  router.get('/jobs', async (_req, res) => {
    const jobs = await JobModel.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json({ jobs });
  });

  router.get('/executions', async (_req, res) => {
    const executions = await ExecutionModel.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json({ executions });
  });

  router.get('/audit-logs', async (_req, res) => {
    const logs = await AuditLogModel.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json({ logs });
  });

  router.get('/health', async (_req, res) => {
    const health = await getSystemHealth(fairQueue);
    res.json(health);
  });

  return router;
}
