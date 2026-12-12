import { Types } from 'mongoose';
import { AuditLogModel } from '../data/models.js';

export async function recordAuditLog(params: {
  tenantId: string;
  actorId?: string | null;
  actorType: 'user' | 'api_key' | 'system';
  action: string;
  resourceType: string;
  resourceId: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await AuditLogModel.create({
    tenantId: new Types.ObjectId(params.tenantId),
    actorId: params.actorId ? new Types.ObjectId(params.actorId) : null,
    actorType: params.actorType,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    metadata: params.metadata ?? {},
  });
}
