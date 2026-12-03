import type { RowDataPacket } from 'mysql2/promise';
import type { Database } from '../../database/index.js';

export const directories = {
  organizations: {
    from: 'organizations o JOIN users d ON d.id=o.director_user_id',
    fields: 'o.public_id id,o.name,o.status,d.email AS directorEmail,o.created_at AS createdAt',
    search: ['o.name', 'd.email'],
    id: 'o.id',
    status: 'o.status',
    date: 'o.created_at',
    name: 'o.name',
  },
  users: {
    from: 'users u',
    fields:
      'u.public_id id,u.first_name firstName,u.last_name lastName,u.email,u.role,u.status,u.email_verified_at emailVerifiedAt,u.created_at createdAt',
    search: ['u.email', 'u.first_name', 'u.last_name'],
    id: 'u.id',
    status: 'u.status',
    date: 'u.created_at',
    name: 'u.email',
  },
  finance: {
    from: 'payment_orders o LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN organizations org ON org.id=COALESCE(p.organization_id,o.organization_id) JOIN tariff_versions v ON v.id=o.tariff_version_id',
    fields:
      "o.id,COALESCE(org.name,o.organization_name) organization,org.public_id organizationId,o.purpose,o.amount,o.currency,o.created_at createdAt,v.name tariff,v.version_number version,COALESCE(p.status,'UNPAID') status,p.provider_code provider,p.application_status applicationStatus",
    search: ['o.id', 'org.name', 'o.organization_name'],
    id: 'o.id',
    status: "COALESCE(p.status,'UNPAID')",
    date: 'o.created_at',
    name: 'o.id',
  },
  audit: {
    from: 'audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id',
    fields:
      'a.id,a.actor_role_snapshot role,u.public_id actorId,u.first_name actorName,a.action_key action,a.entity_type entity,a.result status,a.created_at createdAt',
    search: ['a.action_key', 'a.entity_type'],
    id: 'a.id',
    status: 'a.result',
    date: 'a.created_at',
    name: 'a.action_key',
  },
  subscriptions: {
    from: 'subscriptions s JOIN organizations o ON o.id=s.organization_id JOIN tariff_versions v ON v.id=s.tariff_version_id',
    fields:
      's.public_id id,o.public_id organizationId,o.name organization,v.name tariff,v.version_number version,s.status,s.starts_at startsAt,s.ends_at endsAt,s.is_current isCurrent',
    search: ['o.name', 'v.name'],
    id: 's.id',
    status: 's.status',
    date: 's.starts_at',
    name: 'o.name',
  },
} as const;

export type Directory = keyof typeof directories;
export interface ListQuery {
  page: number;
  pageSize: number;
  sort: 'newest' | 'oldest' | 'name';
  search?: string;
  status?: string;
  role?: string;
  from?: string;
  to?: string;
  actor?: string;
  organizationId?: string;
  action?: string;
  entity?: string;
}

export class AdminReadModel {
  constructor(private readonly db: Database) {}
  private async query(sql: string, values: (string | number)[] = []) {
    const [rows] = await this.db.pool.execute<RowDataPacket[]>(sql, values);
    return rows;
  }

  async list(name: Directory, q: ListQuery, finance = false) {
    const d = directories[name];
    const clauses: string[] = [];
    const values: (string | number)[] = [];
    const add = (clause: string, value: string) => {
      clauses.push(clause);
      values.push(value);
    };
    if (name === 'audit' && !finance)
      clauses.push(
        "a.entity_type NOT IN ('PAYMENT','REFUND') AND a.action_key NOT LIKE 'admin.finance.%'",
      );
    if (q.search) {
      clauses.push('(' + d.search.map((column) => `LOCATE(?, ${column}) > 0`).join(' OR ') + ')');
      values.push(...d.search.map(() => q.search!));
    }
    if (q.status) add(`${d.status}=?`, q.status);
    if (name === 'users' && q.role) add('u.role=?', q.role);
    if (name === 'audit' && q.actor) add('u.public_id=?', q.actor);
    if (name === 'audit' && q.entity) add('a.entity_type=?', q.entity);
    if (name === 'audit' && q.action) add('a.action_key=?', q.action);
    if (name === 'finance' && q.organizationId) add('org.public_id=?', q.organizationId);
    if (name === 'subscriptions' && q.organizationId) add('o.public_id=?', q.organizationId);
    if (q.from) add(`${d.date}>=?`, q.from);
    if (q.to) add(`${d.date}<DATE_ADD(?,INTERVAL 1 DAY)`, q.to);
    const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
    const order =
      q.sort === 'name' ? `${d.name} ASC` : `${d.date} ${q.sort === 'oldest' ? 'ASC' : 'DESC'}`;
    const rows = await this.query(
      `SELECT ${d.fields} FROM ${d.from} ${where} ORDER BY ${order},${d.id} DESC LIMIT ? OFFSET ?`,
      [...values, q.pageSize + 1, (q.page - 1) * q.pageSize],
    );
    return { items: rows.slice(0, q.pageSize), page: q.page, hasNext: rows.length > q.pageSize };
  }

  async dashboard(from: string, to: string, finance: boolean) {
    const [organizations, users, tickets, subscriptions, changes, pauses, capabilities, financial] =
      await Promise.all([
        this.query(
          'SELECT status,COUNT(*) count,COUNT(CASE WHEN created_at >= ? AND created_at < DATE_ADD(?,INTERVAL 1 DAY) THEN 1 END) added FROM organizations GROUP BY status',
          [from, to],
        ),
        this.query(
          'SELECT role,status,COUNT(*) count,COUNT(CASE WHEN created_at >= ? AND created_at < DATE_ADD(?,INTERVAL 1 DAY) THEN 1 END) added FROM users GROUP BY role,status',
          [from, to],
        ),
        this.query(
          "SELECT status,COUNT(*) count,COUNT(CASE WHEN ticket_type='COMMON' AND status='NEW' AND organization_id IS NULL THEN 1 END) unassignedCommon,COUNT(CASE WHEN status<>'CLOSED' AND desired_deadline<UTC_TIMESTAMP(3) THEN 1 END) overdue FROM tickets GROUP BY status",
        ),
        this
          .query(`SELECT CASE WHEN s.status IN ('ACTIVE','TRIAL') AND s.ends_at<=UTC_TIMESTAMP(3) THEN 'EXPIRED' ELSE s.status END status,
          v.name tariff,COUNT(*) count,COUNT(CASE WHEN s.status IN ('ACTIVE','TRIAL') AND
          s.ends_at>UTC_TIMESTAMP(3) AND s.ends_at<=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 7 DAY) THEN 1 END) endingSoon
          FROM subscriptions s JOIN tariff_versions v ON v.id=s.tariff_version_id WHERE s.is_current=1 GROUP BY 1,2`),
        this.query(
          "SELECT status,COUNT(*) count FROM subscription_changes WHERE status IN ('REQUESTED','FUNDED') GROUP BY status",
        ),
        this.query(
          "SELECT pause_scope scope,COUNT(*) count FROM subscription_pauses WHERE status='ACTIVE' GROUP BY pause_scope",
        ),
        this.query(
          "SELECT COUNT(*) count FROM temporary_capabilities WHERE status='ACTIVE' AND starts_at<=UTC_TIMESTAMP(3) AND ends_at>UTC_TIMESTAMP(3)",
        ),
        finance ? this.financeTotals(from, to) : Promise.resolve(undefined),
      ]);
    return {
      organizations,
      users,
      tickets,
      subscriptions,
      changes,
      pauses,
      capabilities,
      financial,
      from,
      to,
    };
  }

  private async financeTotals(from: string, to: string) {
    const [payments, refunds, daily] = await Promise.all([
      this.query(
        `SELECT provider_code provider,currency,status,COUNT(*) count,
       CAST(SUM(CASE WHEN confirmed_at>=? AND confirmed_at<DATE_ADD(?,INTERVAL 1 DAY)
       AND status IN ('SUCCEEDED','REFUNDED','PARTIALLY_REFUNDED') THEN amount ELSE 0 END) AS CHAR) received
       FROM payments WHERE (created_at>=? AND created_at<DATE_ADD(?,INTERVAL 1 DAY))
       OR (confirmed_at>=? AND confirmed_at<DATE_ADD(?,INTERVAL 1 DAY))
       GROUP BY provider_code,currency,status`,
        [from, to, from, to, from, to],
      ),
      this.query(
        `SELECT p.provider_code provider,r.currency,r.status,COUNT(*) count,
       CAST(SUM(CASE WHEN r.status='SUCCEEDED' AND r.processed_at>=? AND r.processed_at<DATE_ADD(?,INTERVAL 1 DAY)
       THEN r.amount ELSE 0 END) AS CHAR) returned
       FROM refunds r JOIN payments p ON p.id=r.payment_id
       WHERE (r.created_at>=? AND r.created_at<DATE_ADD(?,INTERVAL 1 DAY))
       OR (r.processed_at>=? AND r.processed_at<DATE_ADD(?,INTERVAL 1 DAY))
       GROUP BY p.provider_code,r.currency,r.status`,
        [from, to, from, to, from, to],
      ),
      this.query(
        `SELECT DATE_FORMAT(confirmed_at,'%Y-%m-%d') day,provider_code provider,currency,
       CAST(SUM(amount) AS CHAR) received FROM payments
       WHERE confirmed_at>=? AND confirmed_at<DATE_ADD(?,INTERVAL 1 DAY)
       AND status IN ('SUCCEEDED','REFUNDED','PARTIALLY_REFUNDED') GROUP BY day,provider_code,currency
       ORDER BY day DESC LIMIT 100`,
        [from, to],
      ),
    ]);
    return { payments, refunds, daily, liveEnabled: false };
  }

  async financeDetail(id: string) {
    const d = directories.finance;
    const [order] = await this.query(
      `SELECT ${d.fields},p.provider_payment_id externalId,
      p.confirmed_at confirmedAt,p.next_check_at nextCheckAt,p.application_attempts attempts,
      s.public_id subscriptionId FROM ${d.from} LEFT JOIN subscriptions s ON s.id=p.subscription_id WHERE o.id=?`,
      [id],
    );
    if (!order) return undefined;
    const [events, refunds] = await Promise.all([
      this.query(
        'SELECT e.event_type status,e.created_at createdAt,e.processing_status processing FROM payments p JOIN payment_events e ON e.payment_id=p.id WHERE p.order_id=? ORDER BY e.id DESC LIMIT 50',
        [id],
      ),
      this.query(
        'SELECT r.operation_id id,r.amount,r.currency,r.status,r.reason,r.created_at createdAt,r.processed_at processedAt FROM payments p JOIN refunds r ON r.payment_id=p.id WHERE p.order_id=? ORDER BY r.id DESC LIMIT 50',
        [id],
      ),
    ]);
    return { order, events, refunds };
  }

  async userDetail(id: string, finance: boolean) {
    const d = directories.users;
    const [user] = await this.query(`SELECT ${d.fields} FROM ${d.from} WHERE u.public_id=?`, [id]);
    if (!user) return undefined;
    const [organizations, history] = await Promise.all([
      this.query(
        `SELECT o.public_id id,o.name,o.status FROM organizations o JOIN users u ON
       (u.id=o.director_user_id OR EXISTS (SELECT 1 FROM organization_employees e WHERE e.organization_id=o.id AND e.user_id=u.id)
       OR EXISTS (SELECT 1 FROM organization_clients c WHERE c.organization_id=o.id AND c.client_user_id=u.id))
       WHERE u.public_id=? ORDER BY o.id DESC LIMIT 50`,
        [id],
      ),
      this.query(
        `SELECT a.id,a.action_key action,a.result status,a.created_at createdAt FROM audit_logs a JOIN users u ON u.id=a.actor_user_id WHERE u.public_id=? ${finance ? '' : "AND a.entity_type NOT IN ('PAYMENT','REFUND') AND a.action_key NOT LIKE 'admin.finance.%'"} ORDER BY a.id DESC LIMIT 50`,
        [id],
      ),
    ]);
    return { user, organizations, history };
  }

  async organizationDetail(id: string) {
    const [[organization], employees, clients, archive, history] = await Promise.all([
      this.query(
        `SELECT o.public_id id,o.name,o.status,o.blocked_reason blockedReason,o.blocked_at blockedAt,o.archived_at archivedAt,
       d.public_id directorId,d.email directorEmail,s.ends_at endsAt,s.status subscriptionStatus,v.name tariff,v.employee_limit employeeLimit
       FROM organizations o JOIN users d ON d.id=o.director_user_id LEFT JOIN subscriptions s ON s.current_organization_id=o.id
       LEFT JOIN tariff_versions v ON v.id=s.tariff_version_id WHERE o.public_id=?`,
        [id],
      ),
      this.query(
        `SELECT u.public_id id,u.first_name firstName,u.last_name lastName,e.employee_status status FROM organizations o
       JOIN organization_employees e ON e.organization_id=o.id JOIN users u ON u.id=e.user_id WHERE o.public_id=? ORDER BY e.id DESC LIMIT 50`,
        [id],
      ),
      this.query(
        `SELECT u.public_id id,u.first_name firstName,u.last_name lastName,c.connection_status status FROM organizations o
       JOIN organization_clients c ON c.organization_id=o.id JOIN users u ON u.id=c.client_user_id WHERE o.public_id=? ORDER BY c.id DESC LIMIT 50`,
        [id],
      ),
      this.query(
        `SELECT h.action,h.reason,h.performed_at createdAt,h.subscription_remaining_seconds remainingSeconds,v.name tariff
         FROM organization_archive_history h JOIN organizations o ON o.id=h.organization_id
         LEFT JOIN tariff_versions v ON v.id=h.tariff_version_id
         WHERE o.public_id=? ORDER BY h.id DESC LIMIT 50`,
        [id],
      ),
      this.query(
        `SELECT a.id,a.action_key action,a.reason,a.result status,a.created_at createdAt
         FROM audit_logs a JOIN organizations o ON o.id=a.organization_id
         WHERE o.public_id=? AND a.entity_type NOT IN ('PAYMENT','REFUND') AND a.action_key NOT LIKE 'admin.finance.%'
         ORDER BY a.id DESC LIMIT 50`,
        [id],
      ),
    ]);
    return organization && { organization, employees, clients, archive, history };
  }

  async diagnostics() {
    const [mail, notifications, payments] = await Promise.all([
      this.query('SELECT status,COUNT(*) count FROM email_outbox GROUP BY status'),
      this.query('SELECT status,COUNT(*) count FROM notification_outbox GROUP BY status'),
      this.query(
        "SELECT application_status status,COUNT(*) count FROM payments WHERE status='SUCCEEDED' AND application_status<>'APPLIED' GROUP BY application_status",
      ),
    ]);
    return { mail, notifications, payments };
  }
}
