import { Types } from 'mongoose';
import { FairQueueService } from '@djs/shared';
import { DeadLetterJobModel, ExecutionModel, JobModel, TenantModel } from '../data/models.js';
import { env } from '../config/env.js';

export async function getDashboardMetrics(
  tenantId: string,
  role: string,
  fairQueue: FairQueueService,
  scopeAll = false,
) {
  const matchTenant =
    role === 'admin' && scopeAll ? {} : { tenantId: new Types.ObjectId(tenantId) };

  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1_000);

  const [
    totalJobs,
    activeJobs,
    pausedJobs,
    executionsAgg,
    recentSeries,
    dlqCount,
    queueInfo,
  ] = await Promise.all([
    JobModel.countDocuments(matchTenant),
    JobModel.countDocuments({ ...matchTenant, status: 'active' }),
    JobModel.countDocuments({ ...matchTenant, status: 'paused' }),
    ExecutionModel.aggregate([
      { $match: { ...matchTenant, createdAt: { $gte: since24h } } },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          avgDurationMs: { $avg: '$durationMs' },
        },
      },
    ]),
    ExecutionModel.aggregate([
      { $match: { ...matchTenant, createdAt: { $gte: since24h } } },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d %H:00', date: '$createdAt' },
          },
          completed: {
            $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] },
          },
          failed: {
            $sum: {
              $cond: [{ $in: ['$status', ['failed', 'timed_out', 'dead_letter']] }, 1, 0],
            },
          },
          avgDurationMs: { $avg: '$durationMs' },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    DeadLetterJobModel.countDocuments({ ...matchTenant, requeuedAt: null }),
    fairQueue.getQueueDepth(),
  ]);

  let completedCount = 0;
  let failedCount = 0;
  let runningCount = 0;
  let durationSum = 0;
  let durationSamples = 0;

  for (const row of executionsAgg) {
    if (row._id === 'completed') {
      completedCount += row.count;
    } else if (['failed', 'timed_out', 'dead_letter'].includes(row._id)) {
      failedCount += row.count;
    } else if (['running', 'queued', 'retrying'].includes(row._id)) {
      runningCount += row.count;
    }
    if (typeof row.avgDurationMs === 'number') {
      durationSum += row.avgDurationMs * row.count;
      durationSamples += row.count;
    }
  }

  const finishedTotal = completedCount + failedCount;
  const successRate = finishedTotal > 0 ? Number((completedCount / finishedTotal).toFixed(4)) : 1;
  const failureRate = finishedTotal > 0 ? Number((failedCount / finishedTotal).toFixed(4)) : 0;
  const avgDurationMs = durationSamples > 0 ? Math.round(durationSum / durationSamples) : 0;

  const alerts: Array<{ severity: 'warning' | 'critical'; message: string; value: number; threshold: number }> = [];
  if (finishedTotal >= 3 && failureRate >= env.alertFailureRateThreshold) {
    alerts.push({
      severity: failureRate >= 0.5 ? 'critical' : 'warning',
      message: `Failure rate (${(failureRate * 100).toFixed(1)}%) exceeded threshold (${(env.alertFailureRateThreshold * 100).toFixed(0)}%) in the last 24h`,
      value: failureRate,
      threshold: env.alertFailureRateThreshold,
    });
  }

  return {
    summary: {
      totalJobs,
      activeJobs,
      pausedJobs,
      completedCount,
      failedCount,
      runningCount,
      successRate,
      failureRate,
      avgDurationMs,
      dlqCount,
      queueDepth:
        role === 'admin' && scopeAll
          ? queueInfo.totalQueued
          : (queueInfo.perTenant[tenantId] ?? 0),
      delayedRetries: queueInfo.delayedCount,
    },
    series: recentSeries.map((pt) => ({
      bucket: pt._id,
      completed: pt.completed,
      failed: pt.failed,
      avgDurationMs: Math.round(pt.avgDurationMs ?? 0),
      successRate:
        pt.completed + pt.failed > 0
          ? Number(((pt.completed / (pt.completed + pt.failed)) * 100).toFixed(1))
          : 100,
    })),
    alerts,
  };
}

export async function getTenantUsageReport(tenantId: string, fairQueue: FairQueueService) {
  const [tenant, totalJobs, activeJobs, recentExecutions, queueInfo] = await Promise.all([
    TenantModel.findById(tenantId).lean(),
    JobModel.countDocuments({ tenantId: new Types.ObjectId(tenantId) }),
    JobModel.countDocuments({ tenantId: new Types.ObjectId(tenantId), status: 'active' }),
    ExecutionModel.aggregate([
      { $match: { tenantId: new Types.ObjectId(tenantId) } },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          totalDurationMs: { $sum: { $ifNull: ['$durationMs', 0] } },
        },
      },
    ]),
    fairQueue.getQueueDepth(),
  ]);

  const activeConcurrencyRaw = await fairQueue
    .getBackend()
    .get(`djs:concurrency:tenant:${tenantId}`);

  return {
    tenant: tenant
      ? {
          id: tenant._id.toString(),
          name: tenant.name,
          status: tenant.status,
          concurrencyCap: tenant.concurrencyCap,
          rateLimitPerMin: tenant.rateLimitPerMin,
        }
      : null,
    usage: {
      totalJobs,
      activeJobs,
      queuedJobs: queueInfo.perTenant[tenantId] ?? 0,
      activeWorkerSlots: Number(activeConcurrencyRaw ?? '0'),
      executionsByStatus: recentExecutions,
    },
  };
}
