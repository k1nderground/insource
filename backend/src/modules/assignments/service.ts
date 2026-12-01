import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { tenantId, type TenantContext } from '../../tenancy/context.js';
/** Caller must lock its ticket and verify its organization before passing this tenant capability. */
export class AssignmentsService {
  async end(
    ticket: string,
    context: TenantContext,
    status: 'DECLINED' | 'RELEASED' | 'COMPLETED' | 'SUPERSEDED',
    tx: PoolConnection,
    reason: string | null = null,
  ) {
    await tx.execute(
      "UPDATE ticket_assignments SET status=?,ended_at=UTC_TIMESTAMP(3),decline_reason=? WHERE ticket_id=? AND organization_id=? AND status='ACTIVE'",
      [status, reason, ticket, tenantId(context)],
    );
  }
  async assign(
    ticket: string,
    context: TenantContext,
    user: string,
    actor: string,
    type: 'SELF_ACCEPTED' | 'DIRECTOR_ASSIGNED' | 'REASSIGNED',
    tx: PoolConnection,
  ) {
    await this.end(ticket, context, 'SUPERSEDED', tx);
    await tx.execute(
      "INSERT INTO ticket_assignments(ticket_id,organization_id,assigned_user_id,assigned_by,assignment_type,status) VALUES (?,?,?,?,?,'ACTIVE')",
      [ticket, tenantId(context), user, actor, type],
    );
  }
  async returned(
    ticket: string,
    context: TenantContext,
    actor: string,
    reason: string,
    tx: PoolConnection,
  ) {
    await this.end(ticket, context, 'DECLINED', tx, reason);
    await tx.execute(
      "INSERT INTO ticket_assignments(ticket_id,organization_id,assigned_by,assignment_type,status,decline_reason,ended_at) VALUES (?,?,?,'RETURNED_TO_POOL','RELEASED',?,UTC_TIMESTAMP(3))",
      [ticket, tenantId(context), actor, reason],
    );
  }
  async history(ticket: string, context: TenantContext, tx: PoolConnection) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT id,assigned_user_id,assigned_by,assignment_type,status,decline_reason,assigned_at,ended_at FROM ticket_assignments WHERE ticket_id=? AND organization_id=? ORDER BY id',
      [ticket, tenantId(context)],
    );
    return rows;
  }
}
