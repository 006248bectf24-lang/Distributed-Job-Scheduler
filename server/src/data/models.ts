import mongoose, { Document, Schema, Types } from 'mongoose';
import {
  ExecutionStatus,
  JobPayload,
  JobStatus,
  JobType,
  LogEntry,
  TenantStatus,
  UserRole,
} from '@djs/shared';

// ---------------------------------------------------------------------------
// Tenant (Workspace)
// ---------------------------------------------------------------------------
export interface ITenant extends Document {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  status: TenantStatus;
  concurrencyCap: number;
  rateLimitPerMin: number;
  createdAt: Date;
  updatedAt: Date;
}

const TenantSchema = new Schema<ITenant>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    status: { type: String, enum: ['active', 'suspended'], default: 'active', index: true },
    concurrencyCap: { type: Number, default: 5, min: 1, max: 500 },
    rateLimitPerMin: { type: Number, default: 120, min: 10, max: 10_000 },
  },
  { timestamps: true },
);

export const TenantModel = mongoose.model<ITenant>('Tenant', TenantSchema);

// ---------------------------------------------------------------------------
// User
// ---------------------------------------------------------------------------
export interface IUser extends Document {
  _id: Types.ObjectId;
  email: string;
  name: string;
  passwordHash: string;
  role: UserRole;
  tenantId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  },
  { timestamps: true },
);

export const UserModel = mongoose.model<IUser>('User', UserSchema);

// ---------------------------------------------------------------------------
// API Key (SHA-256 hashed before storing; raw key shown once at creation)
// ---------------------------------------------------------------------------
export interface IApiKey extends Document {
  _id: Types.ObjectId;
  name: string;
  prefix: string;
  keyHash: string;
  tenantId: Types.ObjectId;
  userId: Types.ObjectId;
  rateLimitPerMin: number;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

const ApiKeySchema = new Schema<IApiKey>(
  {
    name: { type: String, required: true, trim: true },
    prefix: { type: String, required: true },
    keyHash: { type: String, required: true, unique: true, index: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    rateLimitPerMin: { type: Number, default: 120, min: 10, max: 10_000 },
    revokedAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const ApiKeyModel = mongoose.model<IApiKey>('ApiKey', ApiKeySchema);

// ---------------------------------------------------------------------------
// Job Definition
// ---------------------------------------------------------------------------
export interface IJob extends Document {
  _id: Types.ObjectId;
  name: string;
  type: JobType;
  schedule: string;
  timezone: string;
  payload: JobPayload;
  timeoutMs: number;
  maxRetries: number;
  concurrencyLimit: number;
  tenantId: Types.ObjectId;
  createdBy: Types.ObjectId;
  status: JobStatus;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  lockedBy: string | null;
  lockedUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const JobSchema = new Schema<IJob>(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ['cron', 'interval', 'one-off'], required: true },
    schedule: { type: String, required: true, trim: true },
    timezone: { type: String, default: 'UTC' },
    payload: { type: Schema.Types.Mixed, default: {} },
    timeoutMs: { type: Number, default: 30_000, min: 500, max: 3_600_000 },
    maxRetries: { type: Number, default: 3, min: 0, max: 10 },
    concurrencyLimit: { type: Number, default: 2, min: 1, max: 100 },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    status: {
      type: String,
      enum: ['active', 'paused', 'disabled', 'completed'],
      default: 'active',
    },
    nextRunAt: { type: Date, default: null },
    lastRunAt: { type: Date, default: null },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
  },
  { timestamps: true },
);

// High-volume scheduler polling & tenant filtering indexes
JobSchema.index({ status: 1, nextRunAt: 1 });
JobSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
JobSchema.index({ tenantId: 1, type: 1 });

export const JobModel = mongoose.model<IJob>('Job', JobSchema);

// ---------------------------------------------------------------------------
// Execution History & Logs (Idempotent via unique executionId)
// ---------------------------------------------------------------------------
export interface IExecution extends Document {
  _id: Types.ObjectId;
  executionId: string;
  jobId: Types.ObjectId;
  tenantId: Types.ObjectId;
  jobName: string;
  attempt: number;
  status: ExecutionStatus;
  scheduledFor: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  durationMs: number | null;
  workerId: string | null;
  traceId: string;
  result: unknown;
  error: string | null;
  logs: LogEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const LogEntrySchema = new Schema<LogEntry>(
  {
    timestamp: { type: String, required: true },
    level: { type: String, enum: ['info', 'warn', 'error', 'debug'], required: true },
    message: { type: String, required: true },
    attempt: { type: Number, required: true },
  },
  { _id: false },
);

const ExecutionSchema = new Schema<IExecution>(
  {
    executionId: { type: String, required: true, unique: true },
    jobId: { type: Schema.Types.ObjectId, ref: 'Job', required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    jobName: { type: String, required: true },
    attempt: { type: Number, default: 1 },
    status: {
      type: String,
      enum: [
        'queued',
        'running',
        'completed',
        'failed',
        'retrying',
        'cancelled',
        'dead_letter',
        'timed_out',
      ],
      default: 'queued',
    },
    scheduledFor: { type: Date, required: true },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    workerId: { type: String, default: null },
    traceId: { type: String, required: true },
    result: { type: Schema.Types.Mixed, default: null },
    error: { type: String, default: null },
    logs: { type: [LogEntrySchema], default: [] },
  },
  { timestamps: true },
);

ExecutionSchema.index({ tenantId: 1, createdAt: -1 });
ExecutionSchema.index({ jobId: 1, createdAt: -1 });
ExecutionSchema.index({ status: 1, createdAt: -1 });

export const ExecutionModel = mongoose.model<IExecution>('Execution', ExecutionSchema);

// ---------------------------------------------------------------------------
// Dead-Letter Queue Record
// ---------------------------------------------------------------------------
export interface IDeadLetterJob extends Document {
  _id: Types.ObjectId;
  executionId: string;
  jobId: Types.ObjectId;
  tenantId: Types.ObjectId;
  jobName: string;
  payload: JobPayload;
  attempts: number;
  lastError: string;
  requeuedAt: Date | null;
  requeuedBy: Types.ObjectId | null;
  createdAt: Date;
}

const DeadLetterJobSchema = new Schema<IDeadLetterJob>(
  {
    executionId: { type: String, required: true, unique: true },
    jobId: { type: Schema.Types.ObjectId, ref: 'Job', required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    jobName: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    attempts: { type: Number, required: true },
    lastError: { type: String, required: true },
    requeuedAt: { type: Date, default: null },
    requeuedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

DeadLetterJobSchema.index({ tenantId: 1, createdAt: -1 });

export const DeadLetterJobModel = mongoose.model<IDeadLetterJob>(
  'DeadLetterJob',
  DeadLetterJobSchema,
);

// ---------------------------------------------------------------------------
// Audit Trail
// ---------------------------------------------------------------------------
export interface IAuditLog extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  actorId: Types.ObjectId | null;
  actorType: 'user' | 'api_key' | 'system';
  action: string;
  resourceType: string;
  resourceId: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    actorId: { type: Schema.Types.ObjectId, default: null },
    actorType: { type: String, enum: ['user', 'api_key', 'system'], required: true },
    action: { type: String, required: true },
    resourceType: { type: String, required: true },
    resourceId: { type: String, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

AuditLogSchema.index({ tenantId: 1, createdAt: -1 });

export const AuditLogModel = mongoose.model<IAuditLog>('AuditLog', AuditLogSchema);
