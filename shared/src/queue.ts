import { CoordinationBackend, PubSubSubscription } from './redisAdapter.js';
import { LiveLogEvent, QueuedJobMessage, WorkerHeartbeat } from './types.js';

export const QUEUE_KEYS = {
  LEADER_LOCK: 'djs:scheduler:leader',
  TENANT_RING: 'djs:queue:tenants',
  TENANT_QUEUE: (tenantId: string) => `djs:queue:tenant:${tenantId}`,
  DELAYED_RETRIES: 'djs:queue:delayed',
  DEAD_LETTER: 'djs:queue:dlq',
  TENANT_CONCURRENCY: (tenantId: string) => `djs:concurrency:tenant:${tenantId}`,
  JOB_CONCURRENCY: (jobId: string) => `djs:concurrency:job:${jobId}`,
  TENANT_CAP_OVERRIDE: (tenantId: string) => `djs:cap:tenant:${tenantId}`,
  WORKER_HEARTBEAT: (workerId: string) => `djs:worker:hb:${workerId}`,
  EXECUTION_LOGS_CHANNEL: (executionId: string) => `djs:logs:exec:${executionId}`,
  TENANT_LOGS_CHANNEL: (tenantId: string) => `djs:logs:tenant:${tenantId}`,
  CANCEL_CHANNEL: (executionId: string) => `djs:cancel:${executionId}`,
};

/**
 * Multi-tenant Fair Queue & Distributed Coordination service.
 *
 * Uses per-tenant queues + a round-robin tenant cursor so a noisy neighbor
 * submitting thousands of jobs cannot starve smaller tenants' workloads.
 */
export class FairQueueService {
  private roundRobinCursor = 0;

  constructor(
    private readonly backend: CoordinationBackend,
    private readonly defaultTenantCap = 5,
  ) {}

  getBackend(): CoordinationBackend {
    return this.backend;
  }

  // --- Leader Election ---

  async acquireLeadership(nodeId: string, ttlMs: number): Promise<boolean> {
    return this.backend.setNxPx(QUEUE_KEYS.LEADER_LOCK, nodeId, ttlMs);
  }

  async renewLeadership(nodeId: string, ttlMs: number): Promise<boolean> {
    return this.backend.renewLock(QUEUE_KEYS.LEADER_LOCK, nodeId, ttlMs);
  }

  async releaseLeadership(nodeId: string): Promise<boolean> {
    return this.backend.releaseLock(QUEUE_KEYS.LEADER_LOCK, nodeId);
  }

  async getCurrentLeader(): Promise<string | null> {
    return this.backend.get(QUEUE_KEYS.LEADER_LOCK);
  }

  // --- Fair Enqueue / Dequeue ---

  async enqueue(message: QueuedJobMessage): Promise<void> {
    await this.backend.rpush(QUEUE_KEYS.TENANT_QUEUE(message.tenantId), JSON.stringify(message));
    await this.backend.sadd(QUEUE_KEYS.TENANT_RING, message.tenantId);
  }

  async scheduleRetry(message: QueuedJobMessage, runAtMs: number): Promise<void> {
    await this.backend.zadd(QUEUE_KEYS.DELAYED_RETRIES, runAtMs, JSON.stringify(message));
  }

  async promoteDueRetries(nowMs = Date.now()): Promise<number> {
    const due = await this.backend.zpopDue(QUEUE_KEYS.DELAYED_RETRIES, nowMs, 100);
    for (const raw of due) {
      const parsed = JSON.parse(raw) as QueuedJobMessage;
      await this.enqueue(parsed);
    }
    return due.length;
  }

  async sendToDeadLetter(message: QueuedJobMessage, reason: string): Promise<void> {
    await this.backend.rpush(
      QUEUE_KEYS.DEAD_LETTER,
      JSON.stringify({ ...message, deadLetterReason: reason, deadLetterAt: new Date().toISOString() }),
    );
  }

  /**
   * Dequeues one job using Fair Round-Robin across active tenants while
   * respecting per-tenant and per-job concurrency caps.
   *
   * If a tenant has reached its concurrency cap, the job is skipped (left at
   * the head of its tenant queue) and the next tenant in the ring is checked.
   */
  async dequeueFair(
    tenantCapLookup?: (tenantId: string) => Promise<number>,
  ): Promise<{ message: QueuedJobMessage; lockAcquired: boolean } | null> {
    const tenants = (await this.backend.smembers(QUEUE_KEYS.TENANT_RING)).sort();
    if (tenants.length === 0) return null;

    const total = tenants.length;
    for (let offset = 0; offset < total; offset++) {
      const idx = (this.roundRobinCursor + offset) % total;
      const tenantId = tenants[idx];
      const queueKey = QUEUE_KEYS.TENANT_QUEUE(tenantId);
      const len = await this.backend.llen(queueKey);

      if (len === 0) {
        await this.backend.srem(QUEUE_KEYS.TENANT_RING, tenantId);
        continue;
      }

      const raw = await this.backend.lpop(queueKey);
      if (!raw) continue;

      const msg = JSON.parse(raw) as QueuedJobMessage;
      const tenantCap = tenantCapLookup
        ? await tenantCapLookup(tenantId)
        : await this.getTenantConcurrencyCap(tenantId);

      // Enforce per-tenant concurrency limit atomically
      const tenantSlot = await this.backend.incrWithCap(
        QUEUE_KEYS.TENANT_CONCURRENCY(tenantId),
        tenantCap,
        msg.timeoutMs + 30_000,
      );

      if (!tenantSlot) {
        // Re-push to the tenant's own queue and advance round-robin so other tenants run fairly
        await this.backend.rpush(queueKey, raw);
        continue;
      }

      // Enforce per-job concurrency limit atomically
      const jobSlot = await this.backend.incrWithCap(
        QUEUE_KEYS.JOB_CONCURRENCY(msg.jobId),
        Math.max(1, msg.concurrencyLimit || 1),
        msg.timeoutMs + 30_000,
      );

      if (!jobSlot) {
        await this.backend.decrFloorZero(QUEUE_KEYS.TENANT_CONCURRENCY(tenantId));
        await this.backend.rpush(queueKey, raw);
        continue;
      }

      this.roundRobinCursor = (idx + 1) % total;
      const remaining = await this.backend.llen(queueKey);
      if (remaining === 0) {
        await this.backend.srem(QUEUE_KEYS.TENANT_RING, tenantId);
      }
      return { message: msg, lockAcquired: true };
    }

    return null;
  }

  async releaseConcurrency(tenantId: string, jobId: string): Promise<void> {
    await Promise.all([
      this.backend.decrFloorZero(QUEUE_KEYS.TENANT_CONCURRENCY(tenantId)),
      this.backend.decrFloorZero(QUEUE_KEYS.JOB_CONCURRENCY(jobId)),
    ]);
  }

  async setTenantConcurrencyCap(tenantId: string, cap: number): Promise<void> {
    await this.backend.set(QUEUE_KEYS.TENANT_CAP_OVERRIDE(tenantId), String(cap));
  }

  async getTenantConcurrencyCap(tenantId: string): Promise<number> {
    const val = await this.backend.get(QUEUE_KEYS.TENANT_CAP_OVERRIDE(tenantId));
    return val ? Math.max(1, Number(val)) : this.defaultTenantCap;
  }

  async getQueueDepth(): Promise<{ totalQueued: number; delayedCount: number; dlqCount: number; perTenant: Record<string, number> }> {
    const tenants = await this.backend.smembers(QUEUE_KEYS.TENANT_RING);
    const perTenant: Record<string, number> = {};
    let totalQueued = 0;

    for (const tenantId of tenants) {
      const len = await this.backend.llen(QUEUE_KEYS.TENANT_QUEUE(tenantId));
      perTenant[tenantId] = len;
      totalQueued += len;
    }

    const [delayedCount, dlqCount] = await Promise.all([
      this.backend.zcard(QUEUE_KEYS.DELAYED_RETRIES),
      this.backend.llen(QUEUE_KEYS.DEAD_LETTER),
    ]);

    return { totalQueued, delayedCount, dlqCount, perTenant };
  }

  // --- Live Logs & Cancellation Pub/Sub ---

  async publishLog(event: LiveLogEvent): Promise<void> {
    const serialized = JSON.stringify(event);
    await Promise.all([
      this.backend.publish(QUEUE_KEYS.EXECUTION_LOGS_CHANNEL(event.executionId), serialized),
      this.backend.publish(QUEUE_KEYS.TENANT_LOGS_CHANNEL(event.tenantId), serialized),
    ]);
  }

  async subscribeExecutionLogs(
    executionId: string,
    handler: (event: LiveLogEvent) => void,
  ): Promise<PubSubSubscription> {
    return this.backend.subscribe(QUEUE_KEYS.EXECUTION_LOGS_CHANNEL(executionId), (raw) => {
      handler(JSON.parse(raw) as LiveLogEvent);
    });
  }

  async requestCancellation(executionId: string): Promise<void> {
    await this.backend.set(`djs:cancelled:${executionId}`, '1', 300_000);
    await this.backend.publish(QUEUE_KEYS.CANCEL_CHANNEL(executionId), 'CANCEL');
  }

  async isCancelled(executionId: string): Promise<boolean> {
    return (await this.backend.get(`djs:cancelled:${executionId}`)) === '1';
  }

  async subscribeCancellation(executionId: string, handler: () => void): Promise<PubSubSubscription> {
    return this.backend.subscribe(QUEUE_KEYS.CANCEL_CHANNEL(executionId), handler);
  }

  // --- Worker Heartbeats ---

  async publishHeartbeat(hb: WorkerHeartbeat): Promise<void> {
    await this.backend.set(QUEUE_KEYS.WORKER_HEARTBEAT(hb.workerId), JSON.stringify(hb), 15_000);
  }

  async listWorkerHeartbeats(): Promise<WorkerHeartbeat[]> {
    const keys = await this.backend.keys('djs:worker:hb:*');
    const results: WorkerHeartbeat[] = [];
    for (const key of keys) {
      const raw = await this.backend.get(key);
      if (raw) {
        results.push(JSON.parse(raw) as WorkerHeartbeat);
      }
    }
    return results;
  }
}
