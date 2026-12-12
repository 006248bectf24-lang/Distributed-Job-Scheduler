# Distributed Job Scheduler with Observability Dashboard

A full-stack, multi-tenant **Distributed Job Scheduling & Observability Platform** built with React, TypeScript, Node.js, and distributed workers for reliable background job orchestration, real-time log streaming, and Prometheus/Grafana monitoring.

**Live Demo:** [https://distributed-job-scheduler-git-main-azeesha-naveed.vercel.app/](https://distributed-job-scheduler-git-main-azeesha-naveed.vercel.app/)  
**Repository:** [https://github.com/006248bectf24-lang/Distributed-Job-Scheduler](https://github.com/006248bectf24-lang/Distributed-Job-Scheduler)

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

### 5. Monitoring Stack (Prometheus & Grafana)

- **Prometheus Metrics:** Exposes `jobs_scheduled_total`, `jobs_completed_total`, `jobs_failed_total`, `job_duration_seconds`, `queue_depth`, `delayed_queue_depth`, `dlq_size`, and `scheduler_is_leader` at `/metrics`.
- **Grafana Dashboard:** Pre-built dashboard (`monitoring/grafana-dashboard.json`) with leader status, job counters, queue depth, and execution rate panels.

## Project Structure

```text
Distributed Job Scheduler/
├── client/                  # React + Vite + TypeScript Observability Dashboard
├── server/                  # API Server, Auth, Scheduler & Prometheus Metrics
├── shared/                  # Shared Types & Utilities
├── worker/                  # Distributed Worker Nodes, Retries, Timeouts & DLQ
├── monitoring/
│   ├── prometheus.yml       # Prometheus scrape configuration
│   └── grafana-dashboard.json # Pre-built Grafana dashboard
├── docker-compose.yml       # Prometheus & Grafana Docker setup
├── .env.example
├── package.json
└── vercel.json
```

## API Overview

| Method  | Endpoint                   | Description                             | Auth             |
| :------ | :------------------------- | :-------------------------------------- | :--------------- |
| `POST`  | `/api/auth/register`       | Register a new user and workspace       | Public           |
| `POST`  | `/api/auth/login`          | Authenticate user and issue token       | Public           |
| `GET`   | `/api/jobs`                | List jobs with status/type filters      | Bearer / API Key |
| `POST`  | `/api/jobs`                | Create a Cron, Interval, or One-off job | Bearer / API Key |
| `PATCH` | `/api/jobs/:id`            | Enable, disable, pause, or update a job | Bearer / API Key |
| `POST`  | `/api/jobs/:id/run`        | Trigger a manual job run                | Bearer / API Key |
| `GET`   | `/api/executions`          | List job execution history              | Bearer / API Key |
| `GET`   | `/api/executions/:id/logs` | Stream live execution logs (SSE / WS)   | Bearer / API Key |
| `GET`   | `/api/dlq`                 | Inspect dead-letter queue jobs          | Admin            |
| `POST`  | `/api/dlq/:id/requeue`     | Re-queue a failed job from DLQ          | Admin            |
| `GET`   | `/metrics`                 | Expose Prometheus metrics               | Internal         |

## Getting Started

1. **Clone & install dependencies**
   ```bash
   git clone https://github.com/006248bectf24-lang/Distributed-Job-Scheduler.git
   cd Distributed-Job-Scheduler
   npm install
   ```
2. **Configure environment variables**
   Copy `.env.example` to `.env` and fill in your MongoDB, Redis, and JWT values.
3. **Run services locally**
   ```bash
   npm run dev:server
   npm run dev:worker
   npm run dev:client
   ```
4. **Run Prometheus & Grafana (Docker)**
   ```bash
   docker compose up -d
   ```
   - **Prometheus:** `http://localhost:9090`
   - **Grafana:** `http://localhost:3001` (login: `admin` / `admin`, import `monitoring/grafana-dashboard.json`)
