import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { apiUrl, asJson, ApiKey, AuthUser, Execution, Job, Metrics, request } from './api';

type View = 'overview' | 'jobs' | 'activity' | 'usage' | 'keys' | 'admin';
type Session = { token: string; user: AuthUser };

const navItems: Array<{ id: View; label: string; icon: string; admin?: boolean }> = [
  { id: 'overview', label: 'Overview', icon: '◫' },
  { id: 'jobs', label: 'Jobs', icon: '⌘' },
  { id: 'activity', label: 'Activity', icon: '◷' },
  { id: 'usage', label: 'Usage', icon: '▥' },
  { id: 'keys', label: 'API keys', icon: '⌘' },
  { id: 'admin', label: 'Admin', icon: '⚙', admin: true },
];

const blankMetrics: Metrics = {
  summary: {
    totalJobs: 0,
    activeJobs: 0,
    pausedJobs: 0,
    completedCount: 0,
    failedCount: 0,
    runningCount: 0,
    successRate: 1,
    failureRate: 0,
    avgDurationMs: 0,
    dlqCount: 0,
    queueDepth: 0,
    delayedRetries: 0,
  },
  series: [],
  alerts: [],
};

function readSession(): Session | null {
  try {
    const saved = sessionStorage.getItem('orbit-session');
    return saved ? (JSON.parse(saved) as Session) : null;
  } catch {
    sessionStorage.removeItem('orbit-session');
    return null;
  }
}

function App() {
  const [session, setSession] = useState<Session | null>(readSession);
  const [view, setView] = useState<View>('overview');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [metrics, setMetrics] = useState<Metrics>(blankMetrics);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [executions, setExecutions] = useState<Execution[]>([]);

  const token = session?.token;
  const refresh = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const [jobData, metricData] = await Promise.all([
        request<{ items: Job[] }>('/api/jobs?limit=100', token),
        request<Metrics>('/api/metrics/overview', token),
      ]);
      setJobs(jobData.items);
      setMetrics(metricData);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load dashboard data');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void refresh();
    if (!token) return;
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(timer);
  }, [refresh, token]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const currentJobs = useMemo(() => jobs.slice(0, 6), [jobs]);

  function signOut() {
    sessionStorage.removeItem('orbit-session');
    setSession(null);
    setJobs([]);
    setView('overview');
  }

  if (!session) {
    return (
      <AuthScreen
        onAuthenticated={(next) => {
          sessionStorage.setItem('orbit-session', JSON.stringify(next));
          setSession(next);
          setError('');
        }}
      />
    );
  }

  async function changeJobStatus(job: Job, status: Job['status']) {
    try {
      await request(`/api/jobs/${job._id}/status`, token, {
        method: 'PATCH',
        body: asJson({ status }),
      });
      setNotice(status === 'paused' ? 'Job paused' : 'Job resumed');
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to update job');
    }
  }

  async function triggerJob(job: Job) {
    try {
      const result = await request<{ execution: Execution }>(
        `/api/jobs/${job._id}/trigger`,
        token,
        {
          method: 'POST',
          body: asJson({}),
        },
      );
      setNotice(`Run queued · ${result.execution.executionId}`);
      setSelectedJob(job);
      setView('activity');
      await loadExecutions(job);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to run job');
    }
  }

  async function loadExecutions(job: Job) {
    setSelectedJob(job);
    setError('');
    try {
      const result = await request<{ executions: Execution[] }>(
        `/api/jobs/${job._id}/executions?limit=50`,
        token,
      );
      setExecutions(result.executions);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load executions');
    }
  }

  async function createJob(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(String(form.get('payload') || '{}')) as Record<string, unknown>;
    } catch {
      setError('Payload must be valid JSON');
      return;
    }
    try {
      await request('/api/jobs', token, {
        method: 'POST',
        body: asJson({
          name: form.get('name'),
          type: form.get('type'),
          schedule: form.get('schedule'),
          timezone: form.get('timezone'),
          payload,
          timeoutMs: Number(form.get('timeoutMs')),
          maxRetries: Number(form.get('maxRetries')),
          concurrencyLimit: Number(form.get('concurrencyLimit')),
        }),
      });
      setShowCreate(false);
      setNotice('Job created successfully');
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to create job');
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <span>D</span>
          </div>
          <div>
            <strong>Distributed Job Scheduler</strong>
            <small>JOB PLATFORM</small>
          </div>
        </div>
        <div className="workspace-switcher">
          <div className="workspace-avatar">
            {session.user.tenantName.slice(0, 1).toUpperCase()}
          </div>
          <div className="workspace-copy">
            <strong>{session.user.tenantName}</strong>
            <small>Workspace</small>
          </div>
          <span className="chevron">⌄</span>
        </div>
        <div className="nav-caption">WORKSPACE</div>
        <nav className="main-nav" aria-label="Main navigation">
          {navItems
            .filter((item) => !item.admin || session.user.role === 'admin')
            .map((item) => (
              <button
                className={`nav-item ${view === item.id ? 'selected' : ''}`}
                key={item.id}
                onClick={() => setView(item.id)}
              >
                <span className="nav-icon">{item.icon}</span>
                {item.label}
                {item.id === 'jobs' && <span className="nav-count">{jobs.length}</span>}
              </button>
            ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-status">
            <span className="status-dot" /> All systems operational
          </div>
          <div className="profile">
            <div className="profile-avatar">{session.user.name.slice(0, 1).toUpperCase()}</div>
            <div className="profile-info">
              <strong>{session.user.name}</strong>
              <small>{session.user.role}</small>
            </div>
            <button className="icon-button profile-menu" title="Sign out" onClick={signOut}>
              ↗
            </button>
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs">
            <span>Workspace</span>
            <b>/</b>
            <strong>{pageTitle(view)}</strong>
          </div>
          <div className="topbar-actions">
            <span className="live-indicator">
              <i /> Live updates
            </span>
            <button
              className="icon-button refresh-button"
              title="Refresh dashboard"
              onClick={() => void refresh()}
            >
              ↻
            </button>
            <button
              className="button button-primary button-small"
              onClick={() => setShowCreate(true)}
            >
              <span>＋</span> New job
            </button>
          </div>
        </header>

        <div className="content">
          {error && (
            <div className="notice notice-error">
              <span>!</span>
              {error}
              <button onClick={() => setError('')}>×</button>
            </div>
          )}
          {notice && (
            <div className="notice notice-success">
              <span>✓</span>
              {notice}
              <button onClick={() => setNotice('')}>×</button>
            </div>
          )}
          {view === 'overview' && (
            <Overview
              metrics={metrics}
              jobs={currentJobs}
              loading={loading}
              onViewJobs={() => setView('jobs')}
              onTrigger={triggerJob}
              onInspect={loadExecutions}
            />
          )}
          {view === 'jobs' && (
            <JobsPage
              jobs={jobs}
              loading={loading}
              onCreate={() => setShowCreate(true)}
              onTrigger={triggerJob}
              onInspect={loadExecutions}
              onChangeStatus={changeJobStatus}
            />
          )}
          {view === 'activity' && (
            <ActivityPage
              jobs={jobs}
              selectedJob={selectedJob}
              executions={executions}
              token={token}
              onSelectJob={loadExecutions}
            />
          )}
          {view === 'usage' && <UsagePage token={token} metrics={metrics} />}
          {view === 'keys' && <KeysPage token={token} />}
          {view === 'admin' && <AdminPage token={token} onNotice={setNotice} />}
        </div>
      </main>
      {showCreate && <CreateJobModal onClose={() => setShowCreate(false)} onSubmit={createJob} />}
    </div>
  );
}

function AuthScreen({ onAuthenticated }: { onAuthenticated: (session: Session) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const body: Record<string, string> = {
      email: String(form.get('email')),
      password: String(form.get('password')),
    };
    if (mode === 'register') {
      body.name = String(form.get('name'));
      body.tenantName = String(form.get('tenantName'));
    }
    try {
      const result = await request<Session>(`/api/auth/${mode}`, undefined, {
        method: 'POST',
        body: asJson(body),
      });
      onAuthenticated(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-backdrop">
        <div className="glow glow-one" />
        <div className="glow glow-two" />
      </div>
      <div className="auth-brand">
        <div className="brand-mark">
          <span>D</span>
        </div>
        <strong>Distributed Job Scheduler</strong>
      </div>
      <div className="auth-card">
        <div className="eyebrow">
          <span className="eyebrow-line" /> DISTRIBUTED JOB PLATFORM
        </div>
        <h1>{mode === 'login' ? 'Welcome back.' : 'Create your workspace.'}</h1>
        <p className="auth-subtitle">
          {mode === 'login'
            ? 'Sign in to monitor and orchestrate your jobs.'
            : 'Start scheduling jobs with real-time visibility.'}
        </p>
        <form className="auth-form" onSubmit={submit}>
          {mode === 'register' && (
            <>
              <label>
                Your name
                <input name="name" placeholder="Alex Morgan" autoComplete="name" required />
              </label>
              <label>
                Workspace name
                <input name="tenantName" placeholder="Acme Engineering" required />
              </label>
            </>
          )}
          <label>
            Work email
            <input
              type="email"
              name="email"
              placeholder="you@company.com"
              autoComplete="email"
              required
            />
          </label>
          <label>
            Password
            <input
              type="password"
              name="password"
              placeholder="At least 6 characters"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              minLength={6}
              required
            />
          </label>
          {error && <div className="inline-error">{error}</div>}
          <button className="button button-primary auth-submit" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            <span>→</span>
          </button>
        </form>
        <div className="auth-switch">
          {mode === 'login' ? 'New to Job Scheduler?' : 'Already have a workspace?'}
          <button
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setError('');
            }}
          >
            {mode === 'login' ? 'Create an account' : 'Sign in'}
          </button>
        </div>
      </div>
      <div className="auth-footer">
        <span>Built for reliable background work</span>
        <span>SECURE · MULTI-TENANT · OBSERVABLE</span>
      </div>
    </div>
  );
}

function Overview({
  metrics,
  jobs,
  loading,
  onViewJobs,
  onTrigger,
  onInspect,
}: {
  metrics: Metrics;
  jobs: Job[];
  loading: boolean;
  onViewJobs: () => void;
  onTrigger: (job: Job) => void;
  onInspect: (job: Job) => void;
}) {
  const s = metrics.summary;
  return (
    <>
      <div className="page-heading heading-row">
        <div>
          <div className="eyebrow">
            <span className="eyebrow-line" /> WORKSPACE OVERVIEW
          </div>
          <h1>Good work runs quietly.</h1>
          <p>Here’s what’s happening across your scheduled jobs.</p>
        </div>
        <span className="updated-label">
          <i /> Updated just now
        </span>
      </div>
      {metrics.alerts.map((alert, index) => (
        <div className={`alert-banner ${alert.severity}`} key={index}>
          <span className="alert-symbol">!</span>
          <div>
            <strong>Failure rate alert</strong>
            <p>{alert.message}</p>
          </div>
          <span className="alert-tag">{alert.severity}</span>
        </div>
      ))}
      <section className="metric-grid">
        <MetricCard
          label="Total jobs"
          value={s.totalJobs}
          detail={`${s.activeJobs} active`}
          icon="⌘"
          tone="blue"
        />
        <MetricCard
          label="Runs today"
          value={s.completedCount + s.failedCount + s.runningCount}
          detail={`${s.runningCount} running now`}
          icon="↗"
          tone="violet"
        />
        <MetricCard
          label="Success rate"
          value={`${(s.successRate * 100).toFixed(1)}%`}
          detail={`${s.failedCount} failed · 24h`}
          icon="✓"
          tone="green"
        />
        <MetricCard
          label="Avg. duration"
          value={formatDuration(s.avgDurationMs)}
          detail={`${s.queueDepth} waiting in queue`}
          icon="◷"
          tone="amber"
        />
      </section>
      <section className="overview-grid">
        <div className="panel chart-panel">
          <div className="panel-heading">
            <div>
              <h2>Execution activity</h2>
              <p>Completed and failed runs · last 24 hours</p>
            </div>
            <div className="chart-legend">
              <span>
                <i className="legend-complete" /> Completed
              </span>
              <span>
                <i className="legend-failed" /> Failed
              </span>
            </div>
          </div>
          <ActivityChart series={metrics.series} />
          <div className="chart-footer">
            <span>24 hours ago</span>
            <span>Now</span>
          </div>
        </div>
        <div className="panel health-panel">
          <div className="panel-heading">
            <div>
              <h2>Queue health</h2>
              <p>Current system status</p>
            </div>
            <span className="health-pill">
              <i /> Healthy
            </span>
          </div>
          <div className="health-list">
            <HealthRow label="Jobs in queue" value={s.queueDepth} />
            <HealthRow label="Active executions" value={s.runningCount} />
            <HealthRow label="Delayed retries" value={s.delayedRetries} />
            <HealthRow label="Dead-letter jobs" value={s.dlqCount} warn={s.dlqCount > 0} />
          </div>
          <div className="health-foot">
            <span className="pulse-dot" /> Scheduler heartbeat nominal
          </div>
        </div>
      </section>
      <section className="panel jobs-panel">
        <div className="panel-heading">
          <div>
            <h2>Scheduled jobs</h2>
            <p>Your most recently created jobs</p>
          </div>
          <button className="text-button" onClick={onViewJobs}>
            View all jobs <span>→</span>
          </button>
        </div>
        <JobTable jobs={jobs} loading={loading} onTrigger={onTrigger} onInspect={onInspect} />
      </section>
    </>
  );
}

function MetricCard({
  label,
  value,
  detail,
  icon,
  tone,
}: {
  label: string;
  value: string | number;
  detail: string;
  icon: string;
  tone: string;
}) {
  return (
    <div className="metric-card">
      <div className={`metric-icon ${tone}`}>{icon}</div>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
      <div className="metric-detail">{detail}</div>
      <div className={`metric-spark ${tone}`}>
        <span />
        <span />
        <span />
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}

function HealthRow({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="health-row">
      <span>{label}</span>
      <strong className={warn ? 'text-warning' : ''}>{value.toLocaleString()}</strong>
    </div>
  );
}

function ActivityChart({ series }: { series: Metrics['series'] }) {
  const points = series.slice(-12);
  if (!points.length)
    return (
      <div className="chart-empty">
        <span>⌁</span>
        <strong>No runs to chart yet</strong>
        <small>Activity will appear here as your jobs execute.</small>
      </div>
    );
  const max = Math.max(1, ...points.map((point) => point.completed + point.failed));
  return (
    <div className="bar-chart" aria-label="Job execution activity chart">
      {points.map((point) => (
        <div
          className="bar-slot"
          key={point.bucket}
          title={`${point.completed} completed, ${point.failed} failed`}
        >
          <div className="bars">
            <span
              className="bar-completed"
              style={{
                height: `${Math.max(point.completed ? 5 : 0, (point.completed / max) * 100)}%`,
              }}
            />
            <span
              className="bar-failed"
              style={{ height: `${Math.max(point.failed ? 5 : 0, (point.failed / max) * 100)}%` }}
            />
          </div>
          <small>
            {new Date(point.bucket.replace(' ', 'T') + ':00Z').toLocaleTimeString([], {
              hour: 'numeric',
            })}
          </small>
        </div>
      ))}
    </div>
  );
}

function JobsPage({
  jobs,
  loading,
  onCreate,
  onTrigger,
  onInspect,
  onChangeStatus,
}: {
  jobs: Job[];
  loading: boolean;
  onCreate: () => void;
  onTrigger: (job: Job) => void;
  onInspect: (job: Job) => void;
  onChangeStatus: (job: Job, status: Job['status']) => void;
}) {
  const [filter, setFilter] = useState('all');
  const filtered = jobs.filter((job) => filter === 'all' || job.status === filter);
  return (
    <>
      <div className="page-heading heading-row">
        <div>
          <div className="eyebrow">
            <span className="eyebrow-line" /> AUTOMATION
          </div>
          <h1>Jobs</h1>
          <p>Manage schedules, inspect runs, and keep everything on track.</p>
        </div>
        <button className="button button-primary" onClick={onCreate}>
          ＋ Create a job
        </button>
      </div>
      <div className="filter-bar">
        <div className="filter-tabs">
          {['all', 'active', 'paused', 'disabled'].map((state) => (
            <button
              key={state}
              className={filter === state ? 'filter-active' : ''}
              onClick={() => setFilter(state)}
            >
              {capitalize(state)}
              <span>
                {state === 'all' ? jobs.length : jobs.filter((job) => job.status === state).length}
              </span>
            </button>
          ))}
        </div>
        <div className="filter-search">
          ⌕ <span>{filtered.length} jobs</span>
        </div>
      </div>
      <div className="panel full-jobs-panel">
        <JobTable
          jobs={filtered}
          loading={loading}
          onTrigger={onTrigger}
          onInspect={onInspect}
          onChangeStatus={onChangeStatus}
        />
      </div>
    </>
  );
}

function JobTable({
  jobs,
  loading,
  onTrigger,
  onInspect,
  onChangeStatus,
}: {
  jobs: Job[];
  loading: boolean;
  onTrigger: (job: Job) => void;
  onInspect: (job: Job) => void;
  onChangeStatus?: (job: Job, status: Job['status']) => void;
}) {
  if (loading && !jobs.length) return <div className="table-state">Loading your jobs…</div>;
  if (!jobs.length)
    return (
      <div className="empty-state">
        <div className="empty-icon">⌘</div>
        <strong>No jobs yet</strong>
        <p>Create a scheduled job to see it show up here.</p>
      </div>
    );
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>JOB NAME</th>
            <th>SCHEDULE</th>
            <th>STATUS</th>
            <th>LAST RUN</th>
            <th>NEXT RUN</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job._id}>
              <td>
                <button className="job-name-button" onClick={() => onInspect(job)}>
                  <span className="job-type-icon">
                    {job.type === 'cron' ? '◷' : job.type === 'interval' ? '⟳' : '◉'}
                  </span>
                  <span>
                    <strong>{job.name}</strong>
                    <small>
                      {capitalize(job.type)} · {job.timezone || 'UTC'}
                    </small>
                  </span>
                </button>
              </td>
              <td>
                <code className="schedule-code">{job.schedule}</code>
              </td>
              <td>
                <StatusBadge status={job.status} />
              </td>
              <td className="muted-cell">{job.lastRunAt ? formatRelative(job.lastRunAt) : '—'}</td>
              <td className="muted-cell">{job.nextRunAt ? formatRelative(job.nextRunAt) : '—'}</td>
              <td>
                <div className="row-actions">
                  <button className="row-action" title="Run now" onClick={() => onTrigger(job)}>
                    ▶
                  </button>
                  {onChangeStatus && job.status !== 'completed' && (
                    <button
                      className="row-action"
                      title={job.status === 'active' ? 'Pause' : 'Resume'}
                      onClick={() =>
                        onChangeStatus(job, job.status === 'active' ? 'paused' : 'active')
                      }
                    >
                      {job.status === 'active' ? 'Ⅱ' : '▶'}
                    </button>
                  )}
                  <button
                    className="row-action"
                    title="View executions"
                    onClick={() => onInspect(job)}
                  >
                    ↗
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ActivityPage({
  jobs,
  selectedJob,
  executions,
  token,
  onSelectJob,
}: {
  jobs: Job[];
  selectedJob: Job | null;
  executions: Execution[];
  token?: string;
  onSelectJob: (job: Job) => void;
}) {
  const [activeExecution, setActiveExecution] = useState<Execution | null>(null);
  return (
    <>
      <div className="page-heading">
        <div className="eyebrow">
          <span className="eyebrow-line" /> RUN HISTORY
        </div>
        <h1>Activity</h1>
        <p>Inspect execution history and follow logs as they stream in.</p>
      </div>
      <div className="activity-layout">
        <div className="panel execution-panel">
          <div className="panel-heading">
            <div>
              <h2>{selectedJob ? selectedJob.name : 'Select a job'}</h2>
              <p>
                {selectedJob
                  ? `${executions.length} recent executions`
                  : 'Choose a job to view its execution history'}
              </p>
            </div>
            <select
              className="select-control"
              value={selectedJob?._id || ''}
              onChange={(event) => {
                const job = jobs.find((item) => item._id === event.target.value);
                if (job) onSelectJob(job);
              }}
            >
              <option value="">Select job</option>
              {jobs.map((job) => (
                <option value={job._id} key={job._id}>
                  {job.name}
                </option>
              ))}
            </select>
          </div>
          {!selectedJob ? (
            <div className="table-state">Select a job above to load its executions.</div>
          ) : executions.length === 0 ? (
            <div className="table-state">No executions recorded for this job yet.</div>
          ) : (
            <div className="execution-list">
              {executions.map((execution) => (
                <button
                  className={`execution-row ${activeExecution?.executionId === execution.executionId ? 'execution-selected' : ''}`}
                  key={execution.executionId}
                  onClick={() => setActiveExecution(execution)}
                >
                  <span className={`execution-status-dot ${execution.status}`} />
                  <span className="execution-main">
                    <strong>{execution.executionId}</strong>
                    <small>
                      {formatDate(execution.scheduledFor)} · attempt {execution.attempt}
                    </small>
                  </span>
                  <StatusBadge status={execution.status} />
                  <span className="execution-duration">
                    {formatDuration(execution.durationMs || 0)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="panel log-panel">
          <div className="panel-heading">
            <div>
              <h2>Execution logs</h2>
              <p>{activeExecution ? activeExecution.executionId : 'Select an execution'}</p>
            </div>
            {activeExecution && (
              <span className="streaming-label">
                <i /> STREAM
              </span>
            )}
          </div>
          {activeExecution ? (
            <ExecutionLogs execution={activeExecution} token={token} />
          ) : (
            <div className="log-empty">Logs will appear here when you select an execution.</div>
          )}
        </div>
      </div>
    </>
  );
}

function ExecutionLogs({ execution, token }: { execution: Execution; token?: string }) {
  const [logs, setLogs] = useState(execution.logs || []);
  const [streamError, setStreamError] = useState('');
  useEffect(() => {
    setLogs(execution.logs || []);
    setStreamError('');
    if (!token || !['queued', 'running', 'retrying'].includes(execution.status)) return;
    const source = new EventSource(
      `${apiUrl(`/api/stream/executions/${encodeURIComponent(execution.executionId)}/logs`)}?token=${encodeURIComponent(token)}`,
    );
    source.onmessage = (event) => {
      try {
        const log = JSON.parse(event.data) as (typeof logs)[number];
        setLogs((current) => [...current, log]);
      } catch {
        setStreamError('A live log event could not be read.');
      }
    };
    source.onerror = () => setStreamError('Live log connection interrupted.');
    return () => source.close();
  }, [execution, token]);
  return (
    <div className="terminal">
      <div className="terminal-top">
        <span>
          <i />
          <i />
          <i />
        </span>
        <small>worker output</small>
        <span className="terminal-trace">trace {execution.traceId.slice(0, 12)}</span>
      </div>
      <div className="terminal-content">
        {logs.map((log, index) => (
          <div className="log-line" key={`${log.timestamp}-${index}`}>
            <time>{new Date(log.timestamp).toLocaleTimeString()}</time>
            <span className={`log-level ${log.level}`}>{log.level.toUpperCase()}</span>
            <span>{log.message}</span>
          </div>
        ))}
        {execution.error && (
          <div className="log-line log-failure">
            <time>—</time>
            <span className="log-level error">ERROR</span>
            <span>{execution.error}</span>
          </div>
        )}
        {!logs.length && <div className="terminal-placeholder">Waiting for worker output…</div>}
        {streamError && <div className="stream-error">{streamError}</div>}
      </div>
    </div>
  );
}

function UsagePage({ token, metrics }: { token?: string; metrics: Metrics }) {
  const [usage, setUsage] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!token) return;
    request<Record<string, unknown>>('/api/metrics/tenant-usage', token)
      .then(setUsage)
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : 'Unable to load usage'),
      );
  }, [token]);
  const tenant = usage?.tenant as {
    concurrencyCap?: number;
    rateLimitPerMin?: number;
    status?: string;
  } | null;
  const active = metrics.summary.runningCount;
  const cap = tenant?.concurrencyCap || 0;
  return (
    <>
      <div className="page-heading">
        <div className="eyebrow">
          <span className="eyebrow-line" /> WORKSPACE INSIGHTS
        </div>
        <h1>Usage</h1>
        <p>Understand how your workspace is consuming scheduler capacity.</p>
      </div>
      {error && (
        <div className="notice notice-error">
          <span>!</span>
          {error}
        </div>
      )}
      <div className="usage-grid">
        <div className="panel usage-main">
          <div className="panel-heading">
            <div>
              <h2>Execution volume</h2>
              <p>Last 24 hours</p>
            </div>
            <span className="period-chip">24H</span>
          </div>
          <ActivityChart series={metrics.series} />
          <div className="usage-stat-row">
            <div>
              <small>COMPLETED</small>
              <strong>{metrics.summary.completedCount}</strong>
            </div>
            <div>
              <small>FAILED</small>
              <strong>{metrics.summary.failedCount}</strong>
            </div>
            <div>
              <small>SUCCESS RATE</small>
              <strong>{(metrics.summary.successRate * 100).toFixed(1)}%</strong>
            </div>
          </div>
        </div>
        <div className="panel quota-panel">
          <div className="panel-heading">
            <div>
              <h2>Workspace quota</h2>
              <p>Current resource limits</p>
            </div>
          </div>
          <div className="quota-label">
            <span>Concurrent workers</span>
            <strong>
              {active} <small>/ {cap || '—'}</small>
            </strong>
          </div>
          <div className="quota-track">
            <span style={{ width: `${cap ? Math.min(100, (active / cap) * 100) : 0}%` }} />
          </div>
          <div className="quota-label">
            <span>Queue depth</span>
            <strong>{metrics.summary.queueDepth}</strong>
          </div>
          <div className="quota-label">
            <span>Requests / min</span>
            <strong>{tenant?.rateLimitPerMin ?? '—'}</strong>
          </div>
          <div className="quota-label">
            <span>Workspace status</span>
            <StatusBadge status={tenant?.status || 'unknown'} />
          </div>
        </div>
      </div>
    </>
  );
}

function KeysPage({ token }: { token?: string }) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [newKey, setNewKey] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!token) return;
    try {
      const result = await request<{ keys: ApiKey[] }>('/api/auth/api-keys', token);
      setKeys(result.keys);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load API keys');
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);
  async function addKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await request<{ rawKey: string }>('/api/auth/api-keys', token, {
        method: 'POST',
        body: asJson({ name }),
      });
      setNewKey(result.rawKey);
      setName('');
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to create API key');
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    try {
      await request(`/api/auth/api-keys/${id}`, token, { method: 'DELETE' });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to revoke key');
    }
  }
  async function copyKey() {
    await navigator.clipboard.writeText(newKey);
  }
  return (
    <>
      <div className="page-heading">
        <div className="eyebrow">
          <span className="eyebrow-line" /> DEVELOPER SETTINGS
        </div>
        <h1>API keys</h1>
        <p>Use API keys to create and manage jobs programmatically.</p>
      </div>
      {error && (
        <div className="notice notice-error">
          <span>!</span>
          {error}
        </div>
      )}
      <div className="panel keys-panel">
        <div className="panel-heading">
          <div>
            <h2>Your keys</h2>
            <p>Keys are hashed at rest and shown once when created.</p>
          </div>
        </div>
        <form className="key-create-form" onSubmit={addKey}>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Key name, e.g. Production server"
            required
          />
          <button className="button button-primary" disabled={busy}>
            {busy ? 'Creating…' : '＋ Create key'}
          </button>
        </form>
        {newKey && (
          <div className="secret-key-box">
            <div>
              <strong>Copy your new API key</strong>
              <p>This key will not be shown again.</p>
              <code>{newKey}</code>
            </div>
            <button className="button button-secondary" onClick={() => void copyKey()}>
              Copy key
            </button>
            <button className="icon-button" onClick={() => setNewKey('')} aria-label="Dismiss">
              ×
            </button>
          </div>
        )}
        <div className="key-list">
          {keys.map((key) => (
            <div className="key-row" key={key.id}>
              <span className="key-icon">⌘</span>
              <div className="key-name">
                <strong>{key.name}</strong>
                <small>
                  Created {formatDate(key.createdAt)} · {key.rateLimitPerMin} requests/min
                </small>
              </div>
              <code>{key.prefix}••••••••</code>
              {key.revokedAt ? (
                <StatusBadge status="revoked" />
              ) : (
                <button className="text-button danger-text" onClick={() => void revoke(key.id)}>
                  Revoke
                </button>
              )}
            </div>
          ))}
          {!keys.length && <div className="table-state">No API keys yet.</div>}
        </div>
      </div>
    </>
  );
}

function AdminPage({ token, onNotice }: { token?: string; onNotice: (message: string) => void }) {
  const [tenants, setTenants] = useState<Array<Record<string, unknown>>>([]);
  const [dlq, setDlq] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [tenantData, dlqData] = await Promise.all([
        request<{ tenants: Array<Record<string, unknown>> }>('/api/admin/tenants', token),
        request<{ items: Array<Record<string, unknown>> }>('/api/admin/dlq', token),
      ]);
      setTenants(tenantData.tenants);
      setDlq(dlqData.items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load admin data');
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);
  async function requeue(id: string) {
    try {
      await request(`/api/admin/dlq/${id}/requeue`, token, { method: 'POST', body: asJson({}) });
      onNotice('Dead-letter job requeued');
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to requeue job');
    }
  }
  return (
    <>
      <div className="page-heading">
        <div className="eyebrow">
          <span className="eyebrow-line" /> SYSTEM CONTROL
        </div>
        <h1>Admin</h1>
        <p>Manage tenant health and recover failed executions.</p>
      </div>
      {error && (
        <div className="notice notice-error">
          <span>!</span>
          {error}
        </div>
      )}
      <div className="admin-grid">
        <div className="panel admin-panel">
          <div className="panel-heading">
            <div>
              <h2>Tenant workspaces</h2>
              <p>{tenants.length} workspaces</p>
            </div>
          </div>
          <div className="simple-list">
            {tenants.map((tenant, index) => (
              <div className="simple-row" key={String(tenant.id || index)}>
                <div className="workspace-avatar small">
                  {String(tenant.name || '?')
                    .slice(0, 1)
                    .toUpperCase()}
                </div>{' '}
                <div className="simple-main">
                  <strong>{String(tenant.name || 'Workspace')}</strong>
                  <small>
                    {String(tenant.totalJobs ?? 0)} jobs · {String(tenant.queuedCount ?? 0)} queued
                  </small>
                </div>
                <StatusBadge status={String(tenant.status || 'unknown')} />
              </div>
            ))}
            {!tenants.length && <div className="table-state">No tenant workspaces found.</div>}
          </div>
        </div>
        <div className="panel admin-panel">
          <div className="panel-heading">
            <div>
              <h2>Dead-letter queue</h2>
              <p>{dlq.length} items need attention</p>
            </div>
            <span className="period-chip danger-chip">{dlq.length} DLQ</span>
          </div>
          <div className="simple-list">
            {dlq.map((item, index) => (
              <div className="simple-row" key={String(item._id || index)}>
                <span className="dlq-icon">!</span>
                <div className="simple-main">
                  <strong>{String(item.jobName || 'Failed job')}</strong>
                  <small>
                    {String(item.attempts || 0)} attempts ·{' '}
                    {String(item.lastError || 'Unknown error')}
                  </small>
                </div>
                <button
                  className="button button-secondary button-small"
                  onClick={() => void requeue(String(item._id))}
                >
                  Requeue
                </button>
              </div>
            ))}
            {!dlq.length && <div className="table-state">All clear. No dead-letter jobs.</div>}
          </div>
        </div>
      </div>
    </>
  );
}

function CreateJobModal({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [type, setType] = useState<Job['type']>('cron');
  const scheduleHint =
    type === 'cron'
      ? 'e.g. 0 2 * * *'
      : type === 'interval'
        ? 'e.g. 5m, 30s, or milliseconds'
        : 'ISO date/time, e.g. 2026-12-13T09:00:00Z';
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-job-title"
      >
        <div className="modal-heading">
          <div>
            <div className="eyebrow">
              <span className="eyebrow-line" /> NEW AUTOMATION
            </div>
            <h2 id="create-job-title">Create a job</h2>
            <p>Define what runs and when.</p>
          </div>
          <button className="icon-button close-modal" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <form className="create-form" onSubmit={onSubmit}>
          <label>
            Job name
            <input name="name" placeholder="Daily data sync" required maxLength={100} />
          </label>
          <div className="form-two">
            <label>
              Schedule type
              <select
                name="type"
                value={type}
                onChange={(event) => setType(event.target.value as Job['type'])}
              >
                <option value="cron">Cron</option>
                <option value="interval">Interval</option>
                <option value="one-off">One-off</option>
              </select>
            </label>
            <label>
              Timezone
              <input name="timezone" defaultValue="UTC" required />
            </label>
          </div>
          <label>
            Schedule expression
            <input name="schedule" placeholder={scheduleHint} required />
            <small className="field-hint">{scheduleHint}</small>
          </label>
          <label>
            Payload{' '}
            <textarea
              name="payload"
              rows={4}
              defaultValue={'{\n  "action": "simulate"\n}'}
              spellCheck={false}
            />
            <small className="field-hint">
              JSON object passed to the worker. Use simulateDurationMs or simulateFailure for demo
              runs.
            </small>
          </label>
          <div className="form-three">
            <label>
              Timeout (ms)
              <input name="timeoutMs" type="number" defaultValue={30000} min={500} max={3600000} />
            </label>
            <label>
              Max retries
              <input name="maxRetries" type="number" defaultValue={3} min={0} max={10} />
            </label>
            <label>
              Concurrency
              <input name="concurrencyLimit" type="number" defaultValue={2} min={1} max={100} />
            </label>
          </div>
          <div className="modal-actions">
            <button type="button" className="button button-secondary" onClick={onClose}>
              Cancel
            </button>
            <button className="button button-primary">
              Create job <span>→</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase().replace(/_/g, '-');
  return (
    <span className={`status-badge status-${normalized}`}>
      <i />
      {capitalize(normalized.replace(/-/g, ' '))}
    </span>
  );
}

function pageTitle(view: View): string {
  return navItems.find((item) => item.id === view)?.label || 'Overview';
}

function capitalize(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

function formatDuration(ms: number): string {
  if (!ms) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function formatRelative(value: string): string {
  const date = new Date(value);
  const difference = date.getTime() - Date.now();
  const absolute = Math.abs(difference);
  if (absolute < 60_000) return difference < 0 ? 'just now' : 'in <1m';
  const minutes = Math.round(absolute / 60_000);
  if (minutes < 60) return difference < 0 ? `${minutes}m ago` : `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return difference < 0 ? `${hours}h ago` : `in ${hours}h`;
  return date.toLocaleDateString();
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default App;
