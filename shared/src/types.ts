export type UserRole = 'user' | 'admin';
export type TenantStatus = 'active' | 'suspended';

export type JobType = 'cron' | 'interval' | 'one-off';
export type JobStatus = 'active' | 'paused' | 'disabled' | 'completed';

export type ExecutionStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'retrying'
  | 'cancelled'
  | 'dead_letter'
  | 'timed_out';

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  attempt: number;
}

export interface LiveLogEvent extends LogEntry {
  executionId: string;
  jobId: string;
  tenantId: string;
  traceId?: string;
}

export interface JobPayload {
  action?: string;
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  simulateDurationMs?: number;
  simulateFailure?: boolean;
  failUntilAttempt?: number;
  [key: string]: unknown;
}

export interface QueuedJobMessage {
  executionId: string;
  jobId: string;
  tenantId: string;
  name: string;
  type: JobType;
  payload: JobPayload;
  timeoutMs: number;
  maxRetries: number;
  concurrencyLimit: number;
  attempt: number;
  scheduledFor: string;
  enqueuedAt: string;
  traceparent: string;
  traceId: string;
  manualTrigger?: boolean;
}

export interface TenantFairnessStats {
  tenantId: string;
  tenantName?: string;
  queuedCount: number;
  activeWorkers: number;
  concurrencyCap: number;
  utilizationRatio: number;
}

export interface WorkerHeartbeat {
  workerId: string;
  activeJobs: number;
  concurrency: number;
  processedTotal: number;
  failedTotal: number;
  lastSeenAt: string;
}
