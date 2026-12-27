import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { tenantId, type TenantContext } from '../../tenancy/context.js';
export interface OrgRow extends RowDataPacket {
  id: string;
  public_id: string;
  director_user_id: string;
  name: string;
  status: 'PENDING_CONFIRMATION' | 'ACTIVE' | 'BLOCKED' | 'ARCHIVED';
  employee_limit: number | null;
  client_connection_mode: 'AUTO' | 'APPROVAL';
  client_registration_enabled: number;
  timezone: string;
  accepts_common_tickets: number;
}
const projection =
  'o.*, p.employee_limit, s.client_connection_mode, s.client_registration_enabled, s.timezone, s.accepts_common_tickets';
const joins =
  'organizations o LEFT JOIN organization_provisioning p ON p.organization_id=o.id JOIN organization_settings s ON s.organization_id=o.id';
export class OrganizationRepository {
  async billingOrganizations(tx: PoolConnection, page: number, pageSize: number) {
    const [r] = await tx.query<RowDataPacket[]>(
      'SELECT public_id id,name,status FROM organizations ORDER BY id LIMIT ? OFFSET ?',
      [pageSize, (page - 1) * pageSize],
    );
    return r;
  }

  /** Non-locking facts for the durable notification consumer; never a tenant access grant. */
  async notificationTarget(id: string, tx: PoolConnection) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT id,public_id,director_user_id,status FROM organizations WHERE id=?',
      [id],
    );
    const row = rows[0];
    return row
      ? {
          id: String(row.id),
          public_id: String(row.public_id),
          director_user_id: String(row.director_user_id),
          status: String(row.status),
        }
      : undefined;
  }

  async platformReadAudit(
    org: string,
    actor: { id: string; role: string },
    reason: string,
    tx: PoolConnection,
  ) {
    await tx.execute(
      'INSERT INTO audit_logs(organization_id,actor_user_id,actor_role_snapshot,action_key,entity_type,entity_id,reason) VALUES (?,?,?,?,?,?,?)',
      [org, actor.id, actor.role, 'organization.platform.read', 'ORGANIZATION', org, reason],
    );
  }
  async find(publicId: string, tx: PoolConnection) {
    const [r] = await tx.execute<OrgRow[]>(
      `SELECT ${projection} FROM ${joins} WHERE o.public_id=? FOR UPDATE`,
      [publicId],
    );
    return r[0];
  }
  async connectionSummaries(ids: string[], tx: PoolConnection) {
    if (!ids.length) return [];
    const [rows] = await tx.execute<RowDataPacket[]>(
      `SELECT id,public_id,name,status FROM organizations WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids,
    );
    return rows;
  }
  async own(user: string, role: string, ids: string[], tx: PoolConnection) {
    if (role !== 'ORG_DIRECTOR' && !ids.length) return [];
    const [r] = await tx.execute<OrgRow[]>(
      `SELECT ${projection} FROM ${joins} WHERE ${role === 'ORG_DIRECTOR' ? 'o.director_user_id=?' : `o.id IN (${ids.map(() => '?').join(',')})`} ORDER BY o.id`,
      role === 'ORG_DIRECTOR' ? [user] : ids,
    );
    return r;
  }
  async directorOrganizationIds(user: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT id FROM organizations WHERE director_user_id=?',
      [user],
    );
    return r.map((r) => String(r.id));
  }
  async directorVerified(user: string, tx: PoolConnection) {
    await tx.execute(
      "UPDATE organizations SET status='ACTIVE' WHERE director_user_id=? AND status='PENDING_CONFIRMATION'",
      [user],
    );
  }

  async create(id: string, name: string, director: string, tx: PoolConnection, inn?: string) {
    const [r] = await tx.execute<ResultSetHeader>(
      "INSERT INTO organizations(public_id,name,director_user_id,inn,status) VALUES (?,?,?,?,'PENDING_CONFIRMATION')",
      [id, name, director, inn ?? null],
    );
    const org = String(r.insertId);
    await tx.execute('INSERT INTO organization_settings(organization_id) VALUES (?)', [org]);
    return org;
  }
  async name(context: TenantContext, name: string, tx: PoolConnection) {
    await tx.execute('UPDATE organizations SET name=? WHERE id=?', [name, tenantId(context)]);
  }
  async settings(
    context: TenantContext,
    input: {
      clientConnectionMode: string;
      clientRegistrationEnabled: boolean;
      timezone: string;
      acceptsCommonTickets?: boolean;
    },
    tx: PoolConnection,
  ) {
    await tx.execute(
      'UPDATE organization_settings SET client_connection_mode=?,client_registration_enabled=?,timezone=?,accepts_common_tickets=COALESCE(?,accepts_common_tickets) WHERE organization_id=?',
      [
        input.clientConnectionMode,
        input.clientRegistrationEnabled,
        input.timezone,
        input.acceptsCommonTickets ?? null,
        tenantId(context),
      ],
    );
  }
  async code(context: TenantContext, hash: string, actor: string, tx: PoolConnection) {
    const id = tenantId(context);
    await tx.execute(
      'UPDATE organization_codes SET is_active=0,revoked_at=UTC_TIMESTAMP(3) WHERE organization_id=? AND is_active=1',
      [id],
    );
    await tx.execute(
      'INSERT INTO organization_codes(organization_id,code_hash,created_by) VALUES (?,?,?)',
      [id, hash, actor],
    );
  }
  async revokeCode(context: TenantContext, tx: PoolConnection) {
    await tx.execute(
      'UPDATE organization_codes SET is_active=0,revoked_at=UTC_TIMESTAMP(3) WHERE organization_id=? AND is_active=1',
      [tenantId(context)],
    );
  }
  async codeOrganization(hash: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT o.public_id FROM organization_codes c JOIN organizations o ON o.id=c.organization_id WHERE c.code_hash=? AND c.is_active=1',
      [hash],
    );
    return r[0]?.public_id as string | undefined;
  }
  async validCode(context: TenantContext, hash: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT id FROM organization_codes WHERE organization_id=? AND code_hash=? AND is_active=1 FOR UPDATE',
      [tenantId(context), hash],
    );
    return r.length === 1;
  }
  async receipt(id: string, hash: string, limit: number, tx: PoolConnection) {
    await tx.execute(
      'INSERT INTO organization_provisioning(confirmation_id,payload_hash,employee_limit) VALUES (?,?,?) ON DUPLICATE KEY UPDATE confirmation_id=confirmation_id',
      [id, hash, limit],
    );
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT * FROM organization_provisioning WHERE confirmation_id=? FOR UPDATE',
      [id],
    );
    return r[0]!;
  }
  async bindReceipt(receipt: string, organization: string, tx: PoolConnection) {
    await tx.execute(
      'UPDATE organization_provisioning SET organization_id=? WHERE confirmation_id=?',
      [organization, receipt],
    );
  }
  async byInternal(id: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT public_id FROM organizations WHERE id=?',
      [id],
    );
    return r[0]?.public_id as string;
  }
}
