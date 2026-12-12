import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  computeNextRunAt,
  createTraceCarrier,
  FairQueueService,
  JobPayload,
  JobStatus,
  JobType,
  QueuedJobMessage,
  validateSchedule,
} from '@djs/shared';
import { ExecutionModel, JobModel } from '../data/models.js';
import { jobsScheduledTotal } from '../observability/metrics.js';
import { recordAuditLog } from './auditService.js';

export interface CreateJobInput {
  name: string;
  type: JobType;
  schedule: string;
  timezone?: string;
  payload?: JobPayload;
  timeoutMs?: number;
  maxRetries?: number;
  concurrencyLimit?: number;
}

export async function createJob(
  tenantId: string,
  userId: string,
  input: CreateJobInput,
) {
  const timezone = input.timezone || 'UTC';
  const validation = validateSchedule(input.type, input.schedule, timezone);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid job schedule');
  }

  const job = await JobModel.create({
    name: input.name.trim(),
    type: input.type,
    schedule: input.schedule.trim(),
    timezone,
    payload: input.payload ?? {},
    timeoutMs: input.timeoutMs ?? 30_000,
    maxRetries: input.maxRetries ?? 3,
    concurrencyLimit: input.concurrencyLimit ?? 2,
    tenantId: new Types.ObjectId(tenantId),
    createdBy: new Types.ObjectId(userId),
    status: 'active',
    nextRunAt: validation.nextRunAt ?? null,
  });

  await recordAuditLog({
    tenantId,
    actorId: userId,
    actorType: 'user',
    action: 'job.created',
    resourceType: 'job',
    resourceId: job._id.toString(),
    metadata: { name: job.name, type: job.type, schedule: job.schedule },
  });

  return job;
}

export async function listJobs(
  tenantId: string,
  role: string,
  filters: {
    status?: string;
    type?: string;
    tenantFilter?: string;
    from?: string;
    to?: string;
    search?: string;
    limit?: number;
    page?: number;
  },
) {
  const query: Record<string, unknown> = {};
  // Enforce server-side tenant isolation for non-admin users
  if (role === 'admin' && filters.tenantFilter) {
    query.tenantId = new Types.ObjectId(filters.tenantFilter);
  } else if (role !== 'admin' || !filters.tenantFilter) {
    if (role !== 'admin') {
      query.tenantId = new Types.ObjectId(tenantId);
    }
  }

  if (filters.status) query.status = filters.status;
  if (filters.type) query.type = filters.type;
  if (filters.search) {
    query.name = { $regex: filters.search, $options: 'i' };
  }
  if (filters.from || filters.to) {
    const createdAt: Record<string, Date> = {};
    if (filters.from) createdAt.$gte = new Date(filters.from);
    if (filters.to) createdAt.$lte = new Date(filters.to);
    query.createdAt = createdAt;
  }

  const limit = Math.min(100, Math.max(1, filters.limit ?? 50));
  const page = Math.max(1, filters.page ?? 1);
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    JobModel.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    JobModel.countDocuments(query),
  ]);

  return { items, total, page, limit };
}

export async function getJobById(tenantId: string, role: string, jobId: string) {
  const query: Record<string, unknown> = { _id: jobId };
  if (role !== 'admin') {
    query.tenantId = new Types.ObjectId(tenantId);
  }
  const job = await JobModel.findOne(query).lean();
  if (!job) throw new Error('Job not found');
  return job;
}

export async function updateJobStatus(
  tenantId: string,
  role: string,
  userId: string,
  jobId: string,
  status: JobStatus,
) {
  const query: Record<string, unknown> = { _id: jobId };
  if (role !== 'admin') {
    query.tenantId = new Types.ObjectId(tenantId);
  }

  const existing = await JobModel.findOne(query);
  if (!existing) throw new Error('Job not found');

  existing.status = status;
  if (status === 'active' && (!existing.nextRunAt || existing.nextRunAt < new Date())) {
    existing.nextRunAt = computeNextRunAt(existing.type, existing.schedule, existing.timezone);
  }
  await existing.save();

  await recordAuditLog({
    tenantId: existing.tenantId.toString(),
    actorId: userId,
    actorType: 'user',
    action: `job.status.${status}`,
    resourceType: 'job',
    resourceId: existing._id.toString(),
  });

  return existing;
}

export async function deleteJob(tenantId: string, role: string, userId: string, jobId: string) {
  const query: Record<string, unknown> = { _id: jobId };
  if (role !== 'admin') {
    query.tenantId = new Types.ObjectId(tenantId);
  }
  const deleted = await JobModel.findOneAndDelete(query);
  if (!deleted) throw new Error('Job not found');

  await recordAuditLog({
    tenantId: deleted.tenantId.toString(),
    actorId: userId,
    actorType: 'user',
    action: 'job.deleted',
    resourceType: 'job',
    resourceId: jobId,
  });
}

/**
 * Triggers an immediate manual run for debugging or ad-hoc execution.
 */
export async function triggerManualRun(
  tenantId: string,
  role: string,
  userId: string,
  jobId: string,
  fairQueue: FairQueueService,
) {
  const query: Record<string, unknown> = { _id: jobId };
  if (role !== 'admin') {
    query.tenantId = new Types.ObjectId(tenantId);
  }
  const job = await JobModel.findOne(query);
  if (!job) throw new Error('Job not found');

  const now = new Date();
  const executionId = `manual-${job._id.toString()}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const trace = createTraceCarrier();

  const execution = await ExecutionModel.create({
    executionId,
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
        message: `Manual run triggered by user ${userId}`,
        attempt: 1,
      },
    ],
  });

  const msg: QueuedJobMessage = {
    executionId,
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
    manualTrigger: true,
  };

  await fairQueue.enqueue(msg);
  jobsScheduledTotal.inc({ tenant_id: job.tenantId.toString(), type: job.type });

  await recordAuditLog({
    tenantId: job.tenantId.toString(),
    actorId: userId,
    actorType: 'user',
    action: 'job.manual_trigger',
    resourceType: 'job',
    resourceId: job._id.toString(),
    metadata: { executionId },
  });

  return execution;
}

export async function listJobExecutions(
  tenantId: string,
  role: string,
  jobId: string,
  limit = 50,
) {
  const query: Record<string, unknown> = { jobId: new Types.ObjectId(jobId) };
  if (role !== 'admin') {
    query.tenantId = new Types.ObjectId(tenantId);
  }
  return ExecutionModel.find(query).sort({ createdAt: -1 }).limit(limit).lean();
}

export async function getExecutionById(tenantId: string, role: string, executionId: string) {
  const query: Record<string, unknown> = { executionId };
  if (role !== 'admin') {
    query.tenantId = new Types.ObjectId(tenantId);
  }
  const exec = await ExecutionModel.findOne(query).lean();
  if (!exec) throw new Error('Execution not found');
  return exec;
}

export function formatExecutionLogsAsCsv(
  execution: { executionId: string; jobName: string; logs: Array<{ timestamp: string; level: string; attempt: number; message: string }> },
): string {
  const header = 'executionId,jobName,timestamp,level,attempt,message';
  const rows = execution.logs.map((l) => {
    const escaped = `"${String(l.message).replace(/"/g, '""')}"`;
    return `${execution.executionId},"${execution.jobName}",${l.timestamp},${l.level},${l.attempt},${escaped}`;
  });
  return [header, ...rows].join('\n');
}
