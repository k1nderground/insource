import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { tenantId, type TenantContext } from '../../tenancy/context.js';
export interface SeatRow extends RowDataPacket {
  id: string;
  organization_id: string;
  user_id: string | null;
  employee_status: 'PREACCOUNT' | 'INVITED' | 'ACTIVE' | 'DEACTIVATED' | 'DELETED';
  invitation_expires_at: Date | null;
  invitation_hash: string | null;
}
export class EmployeeRepository {
  async usage(org: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT SUM(employee_status='ACTIVE') active,SUM(employee_status='PREACCOUNT') free,SUM(employee_status IN ('PREACCOUNT','INVITED','ACTIVE')) reserved FROM organization_employees WHERE organization_id=?",
      [org],
    );
    return {
      active: Number(r[0]!.active || 0),
      free: Number(r[0]!.free || 0),
      reserved: Number(r[0]!.reserved || 0),
    };
  }

  async createSeats(org: string, count: number, tx: PoolConnection) {
    for (let i = 0; i < count; i++)
      await tx.execute('INSERT INTO organization_employees(organization_id) VALUES (?)', [org]);
  }
  async list(context: TenantContext, tx: PoolConnection) {
    const [r] = await tx.execute<SeatRow[]>(
      'SELECT * FROM organization_employees WHERE organization_id=? ORDER BY id',
      [tenantId(context)],
    );
    return r;
  }
  async find(context: TenantContext, id: string, tx: PoolConnection) {
    const [r] = await tx.execute<SeatRow[]>(
      'SELECT * FROM organization_employees WHERE organization_id=? AND id=? FOR UPDATE',
      [tenantId(context), id],
    );
    return r[0];
  }
  async ids(user: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT organization_id FROM organization_employees WHERE user_id=? AND employee_status='ACTIVE'",
      [user],
    );
    return r.map((row) => String(row.organization_id));
  }
  async member(user: string, org: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT id FROM organization_employees WHERE organization_id=? AND user_id=? AND employee_status='ACTIVE'",
      [org, user],
    );
    return r.length === 1;
  }
  async reserved(context: TenantContext, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT COUNT(*) n FROM organization_employees WHERE organization_id=? AND employee_status IN ('PREACCOUNT','INVITED','ACTIVE')",
      [tenantId(context)],
    );
    return Number(r[0]!.n);
  }
  async invite(context: TenantContext, id: string, hash: string, tx: PoolConnection) {
    await tx.execute(
      'UPDATE organization_employees SET invitation_hash=?,invitation_expires_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 7 DAY) WHERE organization_id=? AND id=?',
      [hash, tenantId(context), id],
    );
  }
  async byToken(hash: string, tx: PoolConnection) {
    const [r] = await tx.execute<SeatRow[]>(
      'SELECT * FROM organization_employees WHERE invitation_hash=?',
      [hash],
    );
    return r[0];
  }
  async claim(context: TenantContext, id: string, user: string, email: string, tx: PoolConnection) {
    await tx.execute(
      "UPDATE organization_employees SET user_id=?,invited_email=?,employee_status='INVITED',invitation_hash=NULL,invitation_expires_at=NULL WHERE organization_id=? AND id=?",
      [user, email, tenantId(context), id],
    );
  }
  async state(context: TenantContext, id: string, active: boolean, tx: PoolConnection) {
    await tx.execute(
      'UPDATE organization_employees SET employee_status=?,deactivated_at=?,invitation_hash=NULL,invitation_expires_at=NULL WHERE organization_id=? AND id=?',
      [active ? 'ACTIVE' : 'DEACTIVATED', active ? null : new Date(), tenantId(context), id],
    );
  }
  async organizationForUser(user: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT organization_id FROM organization_employees WHERE user_id=?',
      [user],
    );
    return r[0] ? String(r[0].organization_id) : null;
  }
  async verify(user: string, tx: PoolConnection) {
    await tx.execute(
      "UPDATE organization_employees SET employee_status='ACTIVE',activated_at=COALESCE(activated_at,UTC_TIMESTAMP(3)) WHERE user_id=? AND employee_status='INVITED'",
      [user],
    );
  }
}
