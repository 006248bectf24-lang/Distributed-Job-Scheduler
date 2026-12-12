import crypto from 'node:crypto';
import { createTraceCarrier, FairQueueService, QueuedJobMessage } from '@djs/shared';
import {
  DeadLetterJobModel,
  ExecutionModel,
  JobModel,
  TenantModel,
} from '../data/models.js';
import { recordAuditLog } from './auditService.js';

export async function listAllTenantsWithUsage(fairQueue: FairQueueService) {
  const [tenants, jobCounts, execCounts, queueInfo] = await Promise.all([
    TenantModel.find().sort({ createdAt: -1 }).lean(),
    JobModel.aggregate([{ $group: { _id: '$tenantId', totalJobs: { $sum: 1 } } }]),
    ExecutionModel.aggregate([
      {
        $group: {
          _id: '$tenantId',
          totalExecutions: { $sum: 1 },
          failedExecutions: {
            $sum: { $cond: [{ $in: ['$status', ['failed', 'dead_letter', 'timed_out']] }, 1, 0] },
          },
        },
      },
    ]),
    fairQueue.getQueueDepth(),
  ]);

  const jobMap = new Map(jobCounts.map((j) => [j._id.toString(), j.totalJobs]));
  const execMap = new Map(
    execCounts.map((e) => [
      e._id.toString(),
      { totalExecutions: e.totalExecutions, failedExecutions: e.failedExecutions },
    ]),
  );

  return Promise.all(
    tenants.map(async (t) => {
      const id = t._id.toString();
      const activeSlots = Number(
        (await fairQueue.getBackend().get(`djs:concurrency:tenant:${id}`)) ?? '0',
      );
      const execStat = execMap.get(id) ?? { totalExecutions: 0, failedExecutions: 0 };
      return {
        id,
        name: t.name,
        slug: t.slug,
        status: t.status,
        concurrencyCap: t.concurrencyCap,
        rateLimitPerMin: t.rateLimitPerMin,
        totalJobs: jobMap.get(id) ?? 0,
        queuedCount: queueInfo.perTenant[id] ?? 0,
        activeWorkerSlots: activeSlots,
        totalExecutions: execStat.totalExecutions,
        failedExecutions: execStat.failedExecutions,
        createdAt: t.createdAt,
      };
    }),
  );
}

export async function updateTenantState(
  adminUserId: string,
  tenantId: string,
  updates: { status?: 'active' | 'suspended'; concurrencyCap?: number; rateLimitPerMin?: number },
  fairQueue: FairQueueService,
) {
  const tenant = await TenantModel.findByIdAndUpdate(tenantId, { $set: updates }, { new: true });
  if (!tenant) throw new Error('Tenant not found');

  if (typeof updates.concurrencyCap === 'number') {
    await fairQueue.setTenantConcurrencyCap(tenantId, updates.concurrencyCap);
  }

  await recordAuditLog({
    tenantId,
    actorId: adminUserId,
    actorType: 'user',
    action: 'admin.tenant.updated',
    resourceType: 'tenant',
    resourceId: tenantId,
    metadata: updates,
  });

  return tenant;
}

export async function listDeadLetterJobs(limit = 100) {
  return DeadLetterJobModel.find({ requeuedAt: null }).sort({ createdAt: -1 }).limit(limit).lean();
}

export async function requeueDeadLetterJob(
  adminUserId: string,
  dlqId: string,
  fairQueue: FairQueueService,
) {
  const dlq = await DeadLetterJobModel.findById(dlqId);
  if (!dlq) throw new Error('Dead-letter job not found');
  if (dlq.requeuedAt) throw new Error('Dead-letter job was already requeued');

  const job = await JobModel.findById(dlq.jobId);
  if (!job) throw new Error('Underlying job definition no longer exists');

  const now = new Date();
  const newExecutionId = `requeue-${job._id.toString()}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const trace = createTraceCarrier();

  await ExecutionModel.create({
    executionId: newExecutionId,
    jobId: job._id,
    tenantId: job.tenantId,
    jobName: job.name,
    attempt: 1,
    status: 'queued',
    scheduledFor: now,
    traceId: trace.traceId,
    logs: [
      {
        timestamp: now.toISOString(),
        level: 'info',
        message: `Re-queued from DLQ (${dlq.executionId}) by admin ${adminUserId}`,
        attempt: 1,
      },
    ],
  });

  const msg: QueuedJobMessage = {
    executionId: newExecutionId,
    jobId: job._id.toString(),
    tenantId: job.tenantId.toString(),
    name: job.name,
    type: job.type,
    payload: job.payload,
    timeoutMs: job.timeoutMs,
    maxRetries: job.maxRetries,
    concurrencyLimit: job.concurrencyLimit,
    attempt: 1,
    scheduledFor: now.toISOString(),
    enqueuedAt: now.toISOString(),
    traceparent: trace.traceparent,
    traceId: trace.traceId,
  };

  await fairQueue.enqueue(msg);
  dlq.requeuedAt = now;
  dlq.requeuedBy = job.createdBy;
  await dlq.save();

  await recordAuditLog({
    tenantId: job.tenantId.toString(),
    actorId: adminUserId,
    actorType: 'user',
    action: 'admin.dlq.requeued',
    resourceType: 'dead_letter_job',
    resourceId: dlq._id.toString(),
    metadata: { originalExecutionId: dlq.executionId, newExecutionId },
  });

  return { newExecutionId, dlqId: dlq._id.toString() };
}

export async function getSystemHealth(fairQueue: FairQueueService) {
  const [leaderNode, queueDepth, workers, recentExecutions] = await Promise.all([
    fairQueue.getCurrentLeader(),
    fairQueue.getQueueDepth(),
    fairQueue.listWorkerHeartbeats(),
    ExecutionModel.find().sort({ createdAt: -1 }).limit(25).lean(),
  ]);

  return {
    leaderNode,
    queueDepth,
    workers,
    recentExecutions,
    timestamp: new Date().toISOString(),
  };
}
