import { appendNotificationEvent } from '../notifications/index.js';
import type { ResultSetHeader } from 'mysql2/promise';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { tenantId, type TenantContext } from '../../tenancy/context.js';
export class ClientRepository {
  async ids(user: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT organization_id FROM organization_clients WHERE client_user_id=? AND connection_status='CONNECTED'",
      [user],
    );
    return r.map((row) => String(row.organization_id));
  }
  async connectedUsers(organizationId: string, userIds: string[], tx: PoolConnection) {
    if (!userIds.length) return new Set<string>();
    const result = new Set<string>();
    for (let start = 0; start < userIds.length; start += 500) {
      const batch = userIds.slice(start, start + 500);
      const [rows] = await tx.execute<RowDataPacket[]>(
        `SELECT client_user_id FROM organization_clients WHERE organization_id=? AND connection_status='CONNECTED' AND client_user_id IN (${batch.map(() => '?').join(',')})`,
        [organizationId, ...batch],
      );
      for (const row of rows) result.add(String(row.client_user_id));
    }
    return result;
  }
  async member(user: string, org: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT id FROM organization_clients WHERE organization_id=? AND client_user_id=? AND connection_status='CONNECTED'",
      [org, user],
    );
    return r.length === 1;
  }
  async connect(context: TenantContext, user: string, approval: boolean, tx: PoolConnection) {
    const org = tenantId(context);
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT * FROM organization_clients WHERE organization_id=? AND client_user_id=? FOR UPDATE',
      [org, user],
    );
    const old = r[0];
    if (old && ['CONNECTED', 'PENDING'].includes(old.connection_status))
      return old.connection_status as string;
    const status = approval ? 'PENDING' : 'CONNECTED';
    if (old)
      await tx.execute(
        "UPDATE organization_clients SET connection_status=?,connection_method='ORG_CODE',connected_at=?,disconnected_at=NULL,disconnected_by=NULL WHERE organization_id=? AND client_user_id=?",
        [status, approval ? null : new Date(), org, user],
      );
    else
      await tx.execute(
        "INSERT INTO organization_clients(organization_id,client_user_id,connection_status,connection_method,connected_at) VALUES (?,?,?,'ORG_CODE',?)",
        [org, user, status, approval ? null : new Date()],
      );
    await this.history(org, user, status, tx);
    return status;
  }
  async history(
    org: string,
    user: string,
    status: string,
    tx: PoolConnection,
    actor = user,
    reviewed = false,
  ) {
    const [result] = await tx.execute<ResultSetHeader>(
      'INSERT INTO organization_client_events(organization_id,client_user_id,status) VALUES (?,?,?)',
      [org, user, status],
    );
    await appendNotificationEvent(tx, `connection:${result.insertId}`, {
      kind: 'connection',
      organizationId: org,
      clientId: user,
      actorId: actor,
      status: status as 'PENDING' | 'CONNECTED' | 'REJECTED',
      reviewed,
    });
  }
  async list(context: TenantContext, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT id,client_user_id,connection_status FROM organization_clients WHERE organization_id=? ORDER BY id',
      [tenantId(context)],
    );
    return r;
  }
  async pending(
    context: TenantContext,
    id: string,
    approve: boolean,
    tx: PoolConnection,
    actor?: string,
  ) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT * FROM organization_clients WHERE organization_id=? AND id=? AND connection_status='PENDING' FOR UPDATE",
      [tenantId(context), id],
    );
    if (!r[0]) return false;
    await tx.execute(
      'UPDATE organization_clients SET connection_status=?,connected_at=? WHERE organization_id=? AND id=?',
      [approve ? 'CONNECTED' : 'REJECTED', approve ? new Date() : null, tenantId(context), id],
    );
    await this.history(
      tenantId(context),
      String(r[0].client_user_id),
      approve ? 'CONNECTED' : 'REJECTED',
      tx,
      actor,
      true,
    );
    return String(r[0].client_user_id);
  }
  async own(user: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT organization_id,connection_status FROM organization_clients WHERE client_user_id=? ORDER BY id',
      [user],
    );
    return r;
  }
}
