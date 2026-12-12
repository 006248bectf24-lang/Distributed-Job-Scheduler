import { Router } from 'express';
import { FairQueueService } from '@djs/shared';
import { authenticate } from '../middleware/auth.js';
import { getDashboardMetrics, getTenantUsageReport } from '../services/metricsService.js';

export function createMetricsRouter(fairQueue: FairQueueService): Router {
  const router = Router();

  router.use(authenticate);

  router.get('/overview', async (req, res) => {
    try {
      const scopeAll = req.query.scope === 'all' && req.auth!.role === 'admin';
      const data = await getDashboardMetrics(
        req.auth!.tenantId,
        req.auth!.role,
        fairQueue,
        scopeAll,
      );
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load metrics' });
    }
  });

  router.get('/tenant-usage', async (req, res) => {
    try {
      const report = await getTenantUsageReport(req.auth!.tenantId, fairQueue);
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load usage report' });
    }
  });

  return router;
}
