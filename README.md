# Distributed Job Scheduler with Observability Dashboard

A full-stack, multi-tenant **Distributed Job Scheduling & Observability Platform** built with React, TypeScript, Node.js, and distributed workers for reliable background job orchestration, real-time log streaming, and monitoring.

**Repository:** https://github.com/006248bectf24-lang/Distributed-Job-Scheduler

## Key Features

### 1. Distributed Scheduler & Leader Election

- **Leader Election & Distributed Locking:** Coordinates multiple scheduler nodes so only the elected leader dispatches due jobs, preventing duplicate execution.
- **Flexible Job Types:** Supports **Cron** (`0 2 * * *`), **Interval**, and **One-off** scheduled jobs with server-side validation and timezone handling.
- **Atomic Scheduling:** Tracks `next_run_at` with proper locking and clock-drift safety.

### 2. Fault-Tolerant Worker System

- **Retries with Backoff & Jitter:** Automatically retries failed jobs up to `max_retries`.
- **Timeouts & Cancellation:** Enforces per-job execution timeouts (`timeout_ms`) and supports cancellation.
- **Dead-Letter Queue (DLQ):** Moves permanently failed jobs to a Dead-Letter Queue for inspection and re-queueing.
- **Idempotency & Concurrency Limits:** Ensures idempotent runs using `execution_id` and enforces per-job and per-tenant concurrency limits.

### 3. Live Observability Dashboard

- **Real-Time Log Streaming:** Streams live worker execution logs to the dashboard via WebSockets / Server-Sent Events (SSE).
- **Metrics & Charts:** Visualizes job execution volume, success rate, average duration, and failure counts.
- **Alerts & Export:** Highlights failure-rate threshold alerts and supports log export.

### 4. Multi-Tenant Fairness & Security

- **Authentication & RBAC:** User and Admin roles with hashed passwords and API keys.
- **Tenant Isolation & Fair Queuing:** Server-side workspace isolation, rate limiting per tenant/API key, and fair scheduling.
- **Admin Panel:** Manage tenants, inspect system health, view quota usage, and re-queue DLQ jobs.

### 5. Metrics & Monitoring

- **Prometheus Metrics:** Exposes metrics (`jobs_scheduled`, `jobs_completed`, `jobs_failed`, `queue_depth`) from the server, scheduler, and workers for Prometheus & Grafana visualization.

## Project Structure

```text
Distributed Job Scheduler/
├── client/                  # React + Vite + TypeScript Observability Dashboard
│   ├── src/
│   │   ├── api.ts
│   │   ├── App.tsx
│   │   ├── main.tsx
│   │   ├── styles.css
│   │   └── vite-env.d.ts
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   └── vite.config.ts
├── server/                  # API Server, Auth, Scheduler & Metrics
│   ├── src/
│   ├── package.json
│   └── tsconfig.json
├── shared/                  # Shared Types & Utilities
├── worker/                  # Distributed Worker Nodes, Retries, Timeouts & DLQ
│   ├── src/
│   ├── package.json
│   └── tsconfig.json
├── .env.example
├── eslint.config.mjs
├── package.json
├── tsconfig.base.json
└── vercel.json
```
