export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'user' | 'admin';
  tenantId: string;
  tenantName: string;
}

export interface Job {
  _id: string;
  name: string;
  type: 'cron' | 'interval' | 'one-off';
  schedule: string;
  timezone: string;
  status: 'active' | 'paused' | 'disabled' | 'completed';
  nextRunAt: string | null;
  lastRunAt: string | null;
  timeoutMs: number;
  maxRetries: number;
  concurrencyLimit: number;
  payload: Record<string, unknown>;
}

export interface Execution {
  _id: string;
  executionId: string;
  jobId: string;
  jobName: string;
  status: string;
  attempt: number;
  scheduledFor: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  traceId: string;
  logs: Array<{ timestamp: string; level: string; message: string; attempt: number }>;
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  rateLimitPerMin: number;
  revokedAt: string | null;
  createdAt: string;
}

export interface Metrics {
  summary: {
    totalJobs: number;
    activeJobs: number;
    pausedJobs: number;
    completedCount: number;
    failedCount: number;
    runningCount: number;
    successRate: number;
    failureRate: number;
    avgDurationMs: number;
    dlqCount: number;
    queueDepth: number;
    delayedRetries: number;
  };
  series: Array<{
    bucket: string;
    completed: number;
    failed: number;
    avgDurationMs: number;
    successRate: number;
  }>;
  alerts: Array<{ severity: string; message: string }>;
}

const apiBase = (
  import.meta.env.VITE_API_URL ?? (import.meta.env.PROD ? '' : 'http://localhost:4000')
).replace(/\/+$/, '');

export async function request<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(`${apiBase}${path}`, { ...init, headers });
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message =
      typeof data === 'object' && data !== null && 'error' in data
        ? String(data.error)
        : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return data as T;
}

export function apiUrl(path: string): string {
  return `${apiBase}${path}`;
}

export function asJson(body: unknown): string {
  return JSON.stringify(body);
}
