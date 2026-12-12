import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry });

export const jobsScheduledTotal = new Counter({
  name: 'jobs_scheduled_total',
  help: 'Total number of job executions scheduled by the leader',
  labelNames: ['tenant_id', 'type'] as const,
  registers: [metricsRegistry],
});

export const jobsCompletedTotal = new Counter({
  name: 'jobs_completed_total',
  help: 'Total number of completed job executions',
  labelNames: ['tenant_id', 'type'] as const,
  registers: [metricsRegistry],
});

export const jobsFailedTotal = new Counter({
  name: 'jobs_failed_total',
  help: 'Total number of failed job executions',
  labelNames: ['tenant_id', 'type'] as const,
  registers: [metricsRegistry],
});

export const jobDurationSeconds = new Histogram({
  name: 'job_duration_seconds',
  help: 'Job execution duration in seconds',
  labelNames: ['tenant_id', 'status'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
  registers: [metricsRegistry],
});

export const queueDepthGauge = new Gauge({
  name: 'queue_depth',
  help: 'Current number of queued jobs awaiting worker pickup',
  registers: [metricsRegistry],
});

export const delayedQueueDepthGauge = new Gauge({
  name: 'delayed_queue_depth',
  help: 'Current number of retries scheduled in the delayed queue',
  registers: [metricsRegistry],
});

export const dlqSizeGauge = new Gauge({
  name: 'dlq_size',
  help: 'Current number of un-requeued dead-letter jobs',
  registers: [metricsRegistry],
});

export const schedulerIsLeaderGauge = new Gauge({
  name: 'scheduler_is_leader',
  help: '1 if this scheduler node holds the distributed leader lock, 0 otherwise',
  labelNames: ['node_id'] as const,
  registers: [metricsRegistry],
});
