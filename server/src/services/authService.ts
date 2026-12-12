import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ApiKeyModel, TenantModel, UserModel } from '../data/models.js';
import { env } from '../config/env.js';
import { hashApiKey, signJwtToken } from '../middleware/auth.js';
import { recordAuditLog } from './auditService.js';

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'workspace'
  );
}

export async function registerUser(input: {
  email: string;
  password: string;
  name: string;
  tenantName?: string;
}) {
  const existing = await UserModel.findOne({ email: input.email.toLowerCase() });
  if (existing) {
    throw new Error('An account with this email already exists');
  }

  const baseName = input.tenantName?.trim() || `${input.name.trim()} Workspace`;
  let slug = slugify(baseName);
  const existingTenant = await TenantModel.findOne({ slug });
  if (existingTenant) {
    slug = `${slug}-${crypto.randomBytes(2).toString('hex')}`;
  }

  const tenant = await TenantModel.create({
    name: baseName,
    slug,
    status: 'active',
    concurrencyCap: env.defaultTenantConcurrencyCap,
    rateLimitPerMin: env.defaultRateLimitPerMin,
  });

  const passwordHash = await bcrypt.hash(input.password, 10);
  const user = await UserModel.create({
    email: input.email.toLowerCase(),
    name: input.name.trim(),
    passwordHash,
    role: 'user',
    tenantId: tenant._id,
  });

  await recordAuditLog({
    tenantId: tenant._id.toString(),
    actorId: user._id.toString(),
    actorType: 'user',
    action: 'user.registered',
    resourceType: 'user',
    resourceId: user._id.toString(),
    metadata: { email: user.email, role: user.role },
  });

  const token = signJwtToken({
    userId: user._id.toString(),
    tenantId: tenant._id.toString(),
    role: user.role,
  });

  return {
    token,
    user: {
      id: user._id.toString(),
      email: user.email,
      name: user.name,
      role: user.role,
      tenantId: tenant._id.toString(),
      tenantName: tenant.name,
    },
  };
}

export async function loginUser(input: { email: string; password: string }) {
  const user = await UserModel.findOne({ email: input.email.toLowerCase() });
  if (!user) {
    throw new Error('Invalid email or password');
  }

  const valid = await bcrypt.compare(input.password, user.passwordHash);
  if (!valid) {
    throw new Error('Invalid email or password');
  }

  const tenant = await TenantModel.findById(user.tenantId);
  if (!tenant || tenant.status === 'suspended') {
    throw new Error('Tenant workspace is suspended');
  }

  const token = signJwtToken({
    userId: user._id.toString(),
    tenantId: tenant._id.toString(),
    role: user.role,
  });

  return {
    token,
    user: {
      id: user._id.toString(),
      email: user.email,
      name: user.name,
      role: user.role,
      tenantId: tenant._id.toString(),
      tenantName: tenant.name,
    },
  };
}

export async function createApiKey(params: {
  name: string;
  tenantId: string;
  userId: string;
  rateLimitPerMin?: number;
}) {
  const rawKey = `djs_live_${crypto.randomBytes(24).toString('hex')}`;
  const prefix = rawKey.slice(0, 16);
  const keyHash = hashApiKey(rawKey);

  const apiKey = await ApiKeyModel.create({
    name: params.name.trim(),
    prefix,
    keyHash,
    tenantId: params.tenantId,
    userId: params.userId,
    rateLimitPerMin: params.rateLimitPerMin ?? env.defaultRateLimitPerMin,
  });

  await recordAuditLog({
    tenantId: params.tenantId,
    actorId: params.userId,
    actorType: 'user',
    action: 'api_key.created',
    resourceType: 'api_key',
    resourceId: apiKey._id.toString(),
    metadata: { name: apiKey.name, prefix },
  });

  return {
    id: apiKey._id.toString(),
    name: apiKey.name,
    prefix: apiKey.prefix,
    rateLimitPerMin: apiKey.rateLimitPerMin,
    rawKey, // Returned once upon creation
    createdAt: apiKey.createdAt,
  };
}

export async function listApiKeys(tenantId: string) {
  const keys = await ApiKeyModel.find({ tenantId }).sort({ createdAt: -1 }).lean();
  return keys.map((k) => ({
    id: k._id.toString(),
    name: k.name,
    prefix: k.prefix,
    rateLimitPerMin: k.rateLimitPerMin,
    revokedAt: k.revokedAt,
    lastUsedAt: k.lastUsedAt,
    createdAt: k.createdAt,
  }));
}

export async function revokeApiKey(tenantId: string, userId: string, keyId: string) {
  const updated = await ApiKeyModel.findOneAndUpdate(
    { _id: keyId, tenantId },
    { $set: { revokedAt: new Date() } },
    { new: true },
  );
  if (!updated) {
    throw new Error('API key not found');
  }
  await recordAuditLog({
    tenantId,
    actorId: userId,
    actorType: 'user',
    action: 'api_key.revoked',
    resourceType: 'api_key',
    resourceId: keyId,
  });
  return updated;
}
