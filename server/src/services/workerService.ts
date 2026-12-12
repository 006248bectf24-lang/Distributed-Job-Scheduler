import os from 'node:os';
import {
  calculateBackoffDelayMs,
  FairQueueService,
  JobPayload,
  LiveLogEvent,
  LogEntry,
  PubSubSubscription,
  QueuedJobMessage,
  shouldSendToDlq,
} from '@djs/shared';
import {
  DeadLetterJobModel,
  ExecutionModel,
  TenantModel,
} from '../data/models.js';
import {
  jobDurationSeconds,
  jobsCompletedTotal,
  jobsFailedTotal,
} from '../observability/metrics.js';

export interface WorkerOptions {
  workerId?: string;
  concurrency?: number;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
}

export class JobWorker {
  private readonly workerId: string;
  private readonly concurrency: number;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly controllers = new Map<string, AbortController>();
  private readonly tasks = new Set<Promise<void>>();
  private pollTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private running = false;
  private polling = false;
  private processedTotal = 0;
  private failedTotal = 0;

  constructor(
    private readonly fairQueue: FairQueueService,
    options: WorkerOptions = {},
  ) {
    this.workerId = options.workerId ?? `${os.hostname()}-${process.pid}`;
    this.concurrency = Math.max(1, options.concurrency ?? 10);
    this.pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 250);
    this.heartbeatIntervalMs = Math.max(1_000, options.heartbeatIntervalMs ?? 5_000);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.writeHeartbeat();
    void this.poll();
    this.pollTimer = setInterval(() => void this.poll(), this.pollIntervalMs);
    this.heartbeatTimer = setInterval(
      () => void this.writeHeartbeat(),
      this.heartbeatIntervalMs,
    );
    console.info(`[Worker:${this.workerId}] Started with concurrency ${this.concurrency}`);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.pollTimer = null;
    this.heartbeatTimer = null;
    for (const controller of this.controllers.values()) controller.abort();
    await Promise.allSettled([...this.tasks]);
    console.info(`[Worker:${this.workerId}] Stopped`);
  }

  private async poll(): Promise<void> {
    if (!this.running || this.polling) return;
    this.polling = true;
    try {
      while (this.running && this.controllers.size < this.concurrency) {
        const item = await this.fairQueue.dequeueFair(async (tenantId) => {
          const tenant = await TenantModel.findById(tenantId).select('status concurrencyCap').lean();
          return tenant?.status === 'active' ? tenant.concurrencyCap : 0;
        });
        if (!item) break;

        const controller = new AbortController();
        this.controllers.set(item.message.executionId, controller);
        const task = this.process(item.message, controller.signal)
          .catch((error: unknown) => {
            console.error(
              `[Worker:${this.workerId}] Failed to process ${item.message.executionId}:`,
              error,
            );
          })
          .finally(async () => {
            this.controllers.delete(item.message.executionId);
            try {
              await this.fairQueue.releaseConcurrency(
                item.message.tenantId,
                item.message.jobId,
              );
            } catch (error) {
              console.error(
                `[Worker:${this.workerId}] Failed to release concurrency for ${item.message.executionId}:`,
                error,
              );
            }
            this.tasks.delete(task);
            void this.writeHeartbeat();
          });
        this.tasks.add(task);
      }
    } catch (error) {
      console.error(`[Worker:${this.workerId}] Queue polling failed:`, error);
    } finally {
      this.polling = false;
    }
  }

  private async process(message: QueuedJobMessage, signal: AbortSignal): Promise<void> {
    const execution = await ExecutionModel.findOneAndUpdate(
      {
        executionId: message.executionId,
        status: { $in: ['queued', 'retrying'] },
      },
      {
        $set: {
          status: 'running',
          attempt: message.attempt,
          startedAt: new Date(),
          finishedAt: null,
          workerId: this.workerId,
        },
      },
      { new: true },
    );
    if (!execution) return;

    await this.appendLog(message, 'info', `Execution started on worker ${this.workerId}`);

    const startedAt = Date.now();
    let timedOut = false;
    let cancelled = false;
    const controller = this.controllers.get(message.executionId);
    let cancellation: PubSubSubscription | null = null;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller?.abort();
    }, Math.max(1, message.timeoutMs));

    try {
      cancellation = await this.fairQueue.subscribeCancellation(message.executionId, () => {
        cancelled = true;
        controller?.abort();
      });
      if (await this.fairQueue.isCancelled(message.executionId)) {
        cancelled = true;
        controller?.abort();
      }
      if (signal.aborted) {
        cancelled = !timedOut;
        throw new Error(cancelled ? 'Execution cancelled' : 'Execution timed out');
      }

      const result = await executePayload(message.payload, message.attempt, signal);
      const finishedAt = new Date();
      const durationMs = Date.now() - startedAt;
      await ExecutionModel.updateOne(
        { executionId: message.executionId, status: 'running' },
        {
          $set: {
            status: 'completed',
            finishedAt,
            durationMs,
            result,
            error: null,
          },
        },
      );
      await this.appendLog(message, 'info', `Execution completed in ${durationMs}ms`);
      this.processedTotal++;
      jobsCompletedTotal.inc({ tenant_id: message.tenantId, type: message.type });
      jobDurationSeconds.observe(
        { tenant_id: message.tenantId, status: 'completed' },
        durationMs / 1_000,
      );
    } catch (reason) {
      const finishedAt = new Date();
      const durationMs = Date.now() - startedAt;
      const error = timedOut
        ? `Execution timed out after ${message.timeoutMs}ms`
        : reason instanceof Error
          ? reason.message
          : String(reason);

      if (cancelled && !timedOut) {
        await ExecutionModel.updateOne(
          { executionId: message.executionId, status: 'running' },
          {
            $set: {
              status: 'cancelled',
              finishedAt,
              durationMs,
              error: 'Execution cancelled',
            },
          },
        );
        await this.appendLog(message, 'warn', 'Execution cancelled by request');
        return;
      }

      if (shouldSendToDlq(message.attempt, message.maxRetries)) {
        await ExecutionModel.updateOne(
          { executionId: message.executionId, status: 'running' },
          {
            $set: {
              status: 'dead_letter',
              finishedAt,
              durationMs,
              error,
            },
          },
        );
        await DeadLetterJobModel.create({
          executionId: message.executionId,
          jobId: message.jobId,
          tenantId: message.tenantId,
          jobName: message.name,
          payload: message.payload,
          attempts: message.attempt,
          lastError: error,
        });
        await this.fairQueue.sendToDeadLetter(message, error);
        await this.appendLog(message, 'error', `Moved to dead-letter queue: ${error}`);
        this.failedTotal++;
        jobsFailedTotal.inc({ tenant_id: message.tenantId, type: message.type });
        jobDurationSeconds.observe(
          { tenant_id: message.tenantId, status: 'dead_letter' },
          durationMs / 1_000,
        );
      } else {
        const nextAttempt = message.attempt + 1;
        await ExecutionModel.updateOne(
          { executionId: message.executionId, status: 'running' },
          {
            $set: {
              status: 'retrying',
              attempt: nextAttempt,
              finishedAt,
              durationMs,
              error,
            },
          },
        );
        await this.appendLog(message, 'warn', `Attempt ${message.attempt} failed: ${error}; retry scheduled`);
        await this.fairQueue.scheduleRetry(
          { ...message, attempt: nextAttempt, enqueuedAt: new Date().toISOString() },
          Date.now() + calculateBackoffDelayMs(message.attempt),
        );
      }
    } finally {
      clearTimeout(timeout);
      if (cancellation) await cancellation.unsubscribe();
      await this.writeHeartbeat();
    }
  }

  private async appendLog(
    message: QueuedJobMessage,
    level: LogEntry['level'],
    text: string,
  ): Promise<void> {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message: text,
      attempt: message.attempt,
    };
    try {
      await ExecutionModel.updateOne(
        { executionId: message.executionId },
        { $push: { logs: entry } },
      );
    } catch (error) {
      console.error(`[Worker:${this.workerId}] Failed to persist log for ${message.executionId}:`, error);
    }
    const event: LiveLogEvent = {
      ...entry,
      executionId: message.executionId,
      jobId: message.jobId,
      tenantId: message.tenantId,
      traceId: message.traceId,
    };
    try {
      await this.fairQueue.publishLog(event);
    } catch (error) {
      console.error(`[Worker:${this.workerId}] Failed to publish log for ${message.executionId}:`, error);
    }
  }

  private async writeHeartbeat(): Promise<void> {
    try {
      await this.fairQueue.publishHeartbeat({
        workerId: this.workerId,
        activeJobs: this.controllers.size,
        concurrency: this.concurrency,
        processedTotal: this.processedTotal,
        failedTotal: this.failedTotal,
        lastSeenAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error(`[Worker:${this.workerId}] Failed to publish heartbeat:`, error);
    }
  }
}

async function executePayload(
  payload: JobPayload,
  attempt: number,
  signal: AbortSignal,
): Promise<unknown> {
  const action = typeof payload.action === 'string' ? payload.action : 'echo';
  const duration = typeof payload.simulateDurationMs === 'number'
    ? Math.max(0, Math.min(payload.simulateDurationMs, 3_600_000))
    : 0;

  if (duration > 0) await waitFor(duration, signal);
  if (signal.aborted) throw new Error('Execution cancelled');
  if (
    payload.simulateFailure === true ||
    (typeof payload.failUntilAttempt === 'number' && attempt <= payload.failUntilAttempt)
  ) {
    throw new Error(`Simulated failure on attempt ${attempt}`);
  }

  return { action, accepted: true, payload };
}

function waitFor(durationMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Execution cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, durationMs);
    const abort = () => {
      clearTimeout(timer);
      reject(new Error('Execution cancelled'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
