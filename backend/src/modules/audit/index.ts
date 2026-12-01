import type { BackendModule } from '../contracts.js';
import type { PoolConnection } from 'mysql2/promise';
import { tenantId, type TenantContext } from '../../tenancy/context.js';
import type { Role } from '@insource/shared';
export async function appendIdentityAudit(
  tx: PoolConnection,
  action: string,
  actor?: { id: string; role: Role },
  targetId?: string,
) {
  if (!action.startsWith('identity.')) throw new Error('Invalid identity audit event');
  await tx.execute(
    'INSERT INTO audit_logs (actor_user_id, actor_role_snapshot, action_key, entity_type, entity_id) VALUES (?, ?, ?, ?, ?)',
    [actor?.id || null, actor?.role || null, action, 'USER', targetId || actor?.id || null],
  );
}
export const auditModule: BackendModule = { name: 'audit', async register() {} };

export async function appendOrganizationAudit(
  tx: PoolConnection,
  action: string,
  actor: { id: string; role: Role },
  context: TenantContext,
) {
  if (!action.startsWith('organization.')) throw new Error('Invalid organization audit');
  await tx.execute(
    'INSERT INTO audit_logs (organization_id,actor_user_id,actor_role_snapshot,action_key,entity_type,entity_id) VALUES (?,?,?,?,?,?)',
    [tenantId(context), actor.id, actor.role, action, 'ORGANIZATION', tenantId(context)],
  );
}

export async function appendTicketAudit(
  tx: PoolConnection,
  action: string,
  actor: { id: string; role: Role },
  ticketId: string,
  organizationId: string | null,
  reason: string | null = null,
) {
  if (!action.startsWith('ticket.')) throw new Error('Invalid ticket audit action');
  await tx.execute(
    'INSERT INTO audit_logs(actor_user_id,actor_role_snapshot,organization_id,action_key,entity_type,entity_id,reason) VALUES (?,?,?,?,?,?,?)',
    [actor.id, actor.role, organizationId, action, 'TICKET', ticketId, reason],
  );
}

export async function appendNotificationRecoveryAudit(
  tx: PoolConnection,
  eventId: string,
  reason: string,
  diagnostics: { attempts: number; lastErrorCode: string | null },
) {
  await tx.execute(
    "INSERT INTO audit_logs(action_key,entity_type,entity_id,reason,old_values,new_values) VALUES ('notification.outbox.retry','NOTIFICATION_EVENT',?,?,?,?)",
    [
      eventId,
      reason,
      JSON.stringify({ status: 'DEAD', ...diagnostics }),
      JSON.stringify({ status: 'PENDING', attempts: 0 }),
    ],
  );
}

/** Public billing audit contract; all administrative changes retain before/after/reason. */
export async function appendBillingAudit(
  tx: PoolConnection,
  action: string,
  actor: { id: string; role: Role } | null,
  entity: { type: string; id: string; organizationId?: string },
  reason: string,
  before: unknown,
  after: unknown,
) {
  if (!action.startsWith('billing.')) throw new Error('Invalid billing audit');
  await tx.execute(
    'INSERT INTO audit_logs(actor_user_id,actor_role_snapshot,organization_id,action_key,entity_type,entity_id,reason,old_values,new_values) VALUES(?,?,?,?,?,?,?,?,?)',
    [
      actor?.id || null,
      actor?.role || null,
      entity.organizationId || null,
      action,
      entity.type,
      entity.id,
      reason,
      JSON.stringify(before),
      JSON.stringify(after),
    ],
  );
}
export async function billingAuditHistory(
  tx: PoolConnection,
  entityType: string,
  entityId: string,
  page: number,
  pageSize: number,
) {
  const [rows] = await tx.query(
    'SELECT action_key,actor_user_id,created_at,reason,old_values,new_values FROM audit_logs WHERE entity_type=? AND entity_id=? AND action_key LIKE ? ORDER BY id DESC LIMIT ? OFFSET ?',
    [entityType, entityId, 'billing.%', pageSize, (page - 1) * pageSize],
  );
  return rows;
}

export async function appendAdminAudit(
  tx: PoolConnection,
  action: string,
  actor: { id: string | null; role: Role },
  entity: { type: string; id: string; organizationId?: string },
  reason: string,
  before: unknown = null,
  after: unknown = null,
) {
  if (!action.startsWith('admin.')) throw new Error('Invalid administrative audit');
  await tx.execute(
    'INSERT INTO audit_logs(actor_user_id,actor_role_snapshot,organization_id,action_key,entity_type,entity_id,reason,old_values,new_values) VALUES(?,?,?,?,?,?,?,?,?)',
    [
      actor.id,
      actor.role,
      entity.organizationId ?? null,
      action,
      entity.type,
      entity.id,
      reason,
      JSON.stringify(before),
      JSON.stringify(after),
    ],
  );
}
