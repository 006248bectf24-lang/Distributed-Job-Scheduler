import {
  computeNextRunAt,
  createTraceCarrier,
  FairQueueService,
  QueuedJobMessage,
  withSpan,
} from '@djs/shared';
import { DeadLetterJobModel, ExecutionModel, JobModel, TenantModel } from '../data/models.js';
import {
  delayedQueueDepthGauge,
  dlqSizeGauge,
  jobsScheduledTotal,
  queueDepthGauge,
  schedulerIsLeaderGauge,
} from '../observability/metrics.js';

export interface SchedulerOptions {
  nodeId: string;
  fairQueue: FairQueueService;
  leaderTtlMs?: number;
  pollIntervalMs?: number;
  clockDriftToleranceMs?: number;
  batchSize?: number;
}

/**
 * Distributed Leader-Elected Scheduler.
 *
 * Multiple scheduler replicas can run concurrently; only the single node that
 * holds the Redis leader lease polls due jobs and enqueues executions.
 * Deterministic executionId keys + atomic MongoDB findOneAndUpdate locks prevent
 * duplicate scheduling across leader failovers.
 */
export class DistributedScheduler {
  private readonly nodeId: string;
  private readonly fairQueue: FairQueueService;
  private readonly leaderTtlMs: number;
  private readonly pollIntervalMs: number;
  private readonly clockDriftToleranceMs: number;
  private readonly batchSize: number;

  private isLeader = false;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(options: SchedulerOptions) {
    this.nodeId = options.nodeId;
    this.fairQueue = options.fairQueue;
    this.leaderTtlMs = options.leaderTtlMs ?? 10_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.clockDriftToleranceMs = options.clockDriftToleranceMs ?? 500;
    this.batchSize = options.batchSize ?? 100;
  }

  getIsLeader(): boolean {
    return this.isLeader;
  }

  getNodeId(): string {
    return this.nodeId;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.isLeader) {
      await this.fairQueue.releaseLeadership(this.nodeId);
      this.isLeader = false;
      schedulerIsLeaderGauge.set({ node_id: this.nodeId }, 0);
    }
  }

  /**
   * Executes one leader election + scheduling tick. Exported for deterministic
   * unit and integration testing.
   */
  async tick(): Promise<{ isLeader: boolean; scheduledCount: number; promotedRetries: number }> {
    try {
      if (!this.isLeader) {
        this.isLeader = await this.fairQueue.acquireLeadership(this.nodeId, this.leaderTtlMs);
      } else {
        const renewed = await this.fairQueue.renewLeadership(this.nodeId, this.leaderTtlMs);
        if (!renewed) {
          this.isLeader = false;
        }
      }

      schedulerIsLeaderGauge.set({ node_id: this.nodeId }, this.isLeader ? 1 : 0);
      if (!this.isLeader) {
        return { isLeader: false, scheduledCount: 0, promotedRetries: 0 };
      }

      // Synchronize time with Redis to mitigate host clock drift
      const localNowMs = Date.now();
      const redisNowMs = await this.fairQueue.getBackend().serverTimeMs();
      const authoritativeNowMs =
        Math.abs(redisNowMs - localNowMs) > this.clockDriftToleranceMs ? redisNowMs : localNowMs;
      const now = new Date(authoritativeNowMs);

      const promotedRetries = await this.fairQueue.promoteDueRetries(authoritativeNowMs);
      const scheduledCount = await this.pollAndEnqueueDueJobs(now);
      await this.refreshQueueGauges();

      return { isLeader: true, scheduledCount, promotedRetries };
    } catch (err) {
      console.error(`[Scheduler:${this.nodeId}] Tick error:`, err);
      return { isLeader: this.isLeader, scheduledCount: 0, promotedRetries: 0 };
    }
  }

  private async pollAndEnqueueDueJobs(now: Date): Promise<number> {
    let scheduledCount = 0;

    for (let i = 0; i < this.batchSize; i++) {
      const lockExpiry = new Date(now.getTime() + 15_000);
      const job = await JobModel.findOneAndUpdate(
        {
          status: 'active',
          nextRunAt: { $lte: now },
          $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }],
        },
        {
          $set: {
            lockedBy: this.nodeId,
            lockedUntil: lockExpiry,
          },
        },
        { sort: { nextRunAt: 1 }, new: true },
      );

      if (!job || !job.nextRunAt) {
        break;
      }

      const scheduledFor = job.nextRunAt;

      try {
        const tenant = await TenantModel.findById(job.tenantId).lean();
        if (!tenant || tenant.status === 'suspended') {
          // Defer suspended tenant jobs instead of running them
          await JobModel.updateOne(
            { _id: job._id },
            {
              $set: {
                lockedBy: null,
                lockedUntil: null,
                nextRunAt: new Date(now.getTime() + 60_000),
              },
            },
          );
          continue;
        }

        // Sync tenant concurrency cap in Redis for workers
        await this.fairQueue.setTenantConcurrencyCap(tenant._id.toString(), tenant.concurrencyCap);

        // Deterministic executionId guarantees exactly-once scheduling for each slot
        const executionId = `sched-${job._id.toString()}-${scheduledFor.getTime()}`;
        const trace = createTraceCarrier();

        await withSpan(
          'distributed-scheduler',
          'scheduler.enqueue_job',
          {
            'job.id': job._id.toString(),
            'tenant.id': job.tenantId.toString(),
            'execution.id': executionId,
            'trace.id': trace.traceId,
          },
          async () => {
            try {
              await ExecutionModel.create({
                executionId,
                jobId: job._id,
                tenantId: job.tenantId,
                jobName: job.name,
                attempt: 1,
                status: 'queued',
                scheduledFor,
                traceId: trace.traceId,
                logs: [
                  {
                    timestamp: now.toISOString(),
                    level: 'info',
                    message: `Scheduled by leader node ${this.nodeId} (traceId=${trace.traceId})`,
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
                scheduledFor: scheduledFor.toISOString(),
                enqueuedAt: new Date().toISOString(),
                traceparent: trace.traceparent,
                traceId: trace.traceId,
              };

              await this.fairQueue.enqueue(msg);
              jobsScheduledTotal.inc({ tenant_id: job.tenantId.toString(), type: job.type });
              scheduledCount++;
            } catch (err: unknown) {
              // Ignore duplicate key errors (code 11000) to guarantee exact-once scheduling
              const mongoErr = err as { code?: number };
              if (mongoErr?.code !== 11000) {
                throw err;
              }
            }
          },
        );

        const nextRunAt = computeNextRunAt(job.type, job.schedule, job.timezone, scheduledFor);
        await JobModel.updateOne(
          { _id: job._id },
          {
            $set: {
              lastRunAt: scheduledFor,
              nextRunAt,
              status: job.type === 'one-off' ? 'completed' : job.status,
              lockedBy: null,
              lockedUntil: null,
            },
          },
        );
      } catch (err) {
        // Release job lock on unexpected error so another attempt can recover
        await JobModel.updateOne(
          { _id: job._id },
          { $set: { lockedBy: null, lockedUntil: null } },
        );
        console.error(`[Scheduler:${this.nodeId}] Failed to schedule job ${job._id}:`, err);
      }
    }

    return scheduledCount;
  }

  private async refreshQueueGauges(): Promise<void> {
    const [depth, activeDlq] = await Promise.all([
      this.fairQueue.getQueueDepth(),
      DeadLetterJobModel.countDocuments({ requeuedAt: null }),
    ]);
    queueDepthGauge.set(depth.totalQueued);
    delayedQueueDepthGauge.set(depth.delayedCount);
    dlqSizeGauge.set(activeDlq);
  }
}
