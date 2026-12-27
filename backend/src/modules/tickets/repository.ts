import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
export interface TicketRow extends RowDataPacket {
  version: number;
  chat_access_epoch: number;
  id: string;
  public_id: string;
  organization_id: string | null;
  client_user_id: string;
  category_id: string | null;
  title: string;
  description: string;
  ticket_type: 'ORGANIZATION' | 'COMMON';
  status: string;
  priority: 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';
  desired_deadline: Date | null;
  current_assignee_user_id: string | null;
  parent_ticket_id: string | null;
  common_wait_until: Date | null;
  accepted_at: Date | null;
  completed_at: Date | null;
  closed_at: Date | null;
  closed_reason: string | null;
  created_at: Date;
  updated_at: Date;
}
export interface TicketListFilter {
  page: number;
  pageSize: number;
  ownerOrganizationId?: string;
  organizationId?: string;
  clientId?: string;
  assigneeId?: string;
  createdFrom?: string;
  createdTo?: string;
  ticketType?: string;
  status?: string;
  priority?: string;
  categoryId?: string;
  pool?: boolean;
  assignedUserId?: string;
  overdue?: boolean;
  search?: string;
  sort: 'created' | 'deadline' | 'priority';
  direction: 'asc' | 'desc';
}
export type TicketListScope =
  | { clientId: string; archivedOrganizationIds?: string[] }
  | { organizationId: string; eligibleCommonIds: string[] }
  | { platform: true };
export class TicketRepository {
  async statistics(organizationId: string, since: Date, now: Date, tx: PoolConnection) {
    const [closed] = await tx.execute<RowDataPacket[]>(
      `SELECT current_assignee_user_id userId,closed_at at FROM tickets
       WHERE organization_id=? AND status='CLOSED' AND completed_at IS NOT NULL
       AND closed_reason IN ('CLIENT_CONFIRMED','DIRECTOR_CLOSED')
       AND current_assignee_user_id IS NOT NULL AND closed_at>=? AND closed_at<=?`,
      [organizationId, since, now],
    );
    const [progress] = await tx.execute<RowDataPacket[]>(
      `SELECT current_assignee_user_id userId,COUNT(*) count FROM tickets
       WHERE organization_id=? AND status='IN_PROGRESS' GROUP BY current_assignee_user_id`,
      [organizationId],
    );
    return {
      closed: closed.map((row) => ({ userId: String(row.userId), at: row.at as Date })),
      progress,
    };
  }
  async lock(publicId: string, tx: PoolConnection) {
    const [r] = await tx.execute<TicketRow[]>(
      'SELECT * FROM tickets WHERE public_id=? FOR UPDATE',
      [publicId],
    );
    return r[0];
  }
  async visibility(ticket: string, organization: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT visibility_status FROM ticket_organization_visibility WHERE ticket_id=? AND organization_id=? FOR UPDATE',
      [ticket, organization],
    );
    return r[0]?.visibility_status as string | undefined;
  }
  async commonCandidates(organization: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT t.id,t.client_user_id FROM tickets t JOIN ticket_organization_visibility v ON v.ticket_id=t.id WHERE v.organization_id=? AND v.visibility_status='ELIGIBLE' AND t.organization_id IS NULL AND t.ticket_type='COMMON' AND t.status='NEW'",
      [organization],
    );
    return r;
  }
  async clientOrganizationIds(client: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT DISTINCT organization_id FROM tickets WHERE client_user_id=? AND organization_id IS NOT NULL',
      [client],
    );
    return r.map((row) => String(row.organization_id));
  }
  async waitingForClient(client: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT id FROM tickets WHERE client_user_id=? AND organization_id IS NULL AND ticket_type='COMMON' AND status='NEW' ORDER BY id FOR UPDATE",
      [client],
    );
    return r.map((row) => String(row.id));
  }
  async grantVisibility(ticket: string, org: string, tx: PoolConnection) {
    await tx.execute(
      "INSERT INTO ticket_organization_visibility(ticket_id,organization_id,visibility_status) VALUES (?,?,'ELIGIBLE') ON DUPLICATE KEY UPDATE visibility_status='ELIGIBLE',accepted_at=NULL",
      [ticket, org],
    );
  }
  async resetVisibility(ticket: string, organizations: string[], tx: PoolConnection) {
    await tx.execute(
      "UPDATE ticket_organization_visibility SET visibility_status='WITHDRAWN' WHERE ticket_id=?",
      [ticket],
    );
    for (const org of organizations) await this.grantVisibility(ticket, org, tx);
  }
  async cancelVisibility(ticket: string, tx: PoolConnection) {
    await tx.execute(
      "UPDATE ticket_organization_visibility SET visibility_status='WITHDRAWN' WHERE ticket_id=? AND visibility_status='ELIGIBLE'",
      [ticket],
    );
  }
  async update(
    row: TicketRow,
    patch: Partial<
      Pick<
        TicketRow,
        | 'title'
        | 'description'
        | 'category_id'
        | 'priority'
        | 'desired_deadline'
        | 'organization_id'
        | 'current_assignee_user_id'
        | 'status'
        | 'accepted_at'
        | 'completed_at'
        | 'closed_at'
        | 'closed_reason'
        | 'ticket_type'
      >
    >,
    tx: PoolConnection,
  ) {
    const allowed = [
      'title',
      'description',
      'category_id',
      'priority',
      'desired_deadline',
      'organization_id',
      'current_assignee_user_id',
      'status',
      'accepted_at',
      'completed_at',
      'closed_at',
      'closed_reason',
      'ticket_type',
    ];
    const entries = Object.entries(patch);
    if (!entries.length || entries.some(([key]) => !allowed.includes(key)))
      throw new Error('Invalid ticket update');
    const [r] = await tx.execute<ResultSetHeader>(
      `UPDATE tickets SET ${entries.map(([key]) => `${key}=?`).join(',')},version=version+1,chat_access_epoch=chat_access_epoch+? WHERE id=? AND version=?`,
      [
        ...entries.map(([, value]) => value),
        patch.status === 'CLOSED' && row.status !== 'CLOSED' ? 1 : 0,
        row.id,
        row.version,
      ],
    );
    if (r.affectedRows !== 1) throw new Error('Ticket write conflict');
  }
  async supportQueueTickets(ids: string[], tx: PoolConnection) {
    const [rows] = await tx.execute<TicketRow[]>(
      `SELECT id,public_id,title,organization_id,chat_access_epoch FROM tickets
       WHERE id IN (${ids.map(() => '?').join(',')}) AND status<>'CLOSED' AND organization_id IS NOT NULL`,
      ids,
    );
    return rows;
  }
  async openForOrganization(organizationId: string, tx: PoolConnection) {
    const [rows] = await tx.execute<TicketRow[]>(
      "SELECT * FROM tickets WHERE organization_id=? AND status<>'CLOSED' ORDER BY id FOR UPDATE",
      [organizationId],
    );
    return rows;
  }
  async list(scope: TicketListScope, filter: TicketListFilter, tx: PoolConnection) {
    const where: string[] = [],
      values: (string | number)[] = [];
    if ('clientId' in scope) {
      where.push('t.client_user_id=?');
      values.push(scope.clientId);
      if (scope.archivedOrganizationIds?.length) {
        where.push(
          `(t.organization_id IS NULL OR t.organization_id NOT IN (${scope.archivedOrganizationIds.map(() => '?').join(',')}))`,
        );
        values.push(...scope.archivedOrganizationIds);
      }
    } else if ('organizationId' in scope) {
      where.push(
        "(t.organization_id=? OR (t.organization_id IS NULL AND t.ticket_type='COMMON' AND t.id IN (SELECT allowed.id FROM JSON_TABLE(?, '$[*]' COLUMNS (id BIGINT UNSIGNED PATH '$')) allowed)))",
      );
      values.push(scope.organizationId, JSON.stringify(scope.eligibleCommonIds));
    } else {
      const platformFilters = [
        [
          filter.organizationId,
          't.organization_id=(SELECT o.id FROM organizations o WHERE o.public_id=?)',
        ],
        [filter.clientId, 't.client_user_id=(SELECT u.id FROM users u WHERE u.public_id=?)'],
        [
          filter.assigneeId,
          't.current_assignee_user_id=(SELECT u.id FROM users u WHERE u.public_id=?)',
        ],
        [filter.createdFrom, 't.created_at>=?'],
        [filter.createdTo, 't.created_at<DATE_ADD(?,INTERVAL 1 DAY)'],
      ] as const;
      for (const [value, predicate] of platformFilters) {
        if (value) {
          where.push(predicate);
          values.push(value);
        }
      }
      where.push('1=1');
    }
    for (const [key, column] of [
      ['ownerOrganizationId', 'organization_id'],
      ['ticketType', 'ticket_type'],
      ['status', 'status'],
      ['priority', 'priority'],
      ['categoryId', 'category_id'],
      ['assignedUserId', 'current_assignee_user_id'],
    ] as const)
      if (filter[key]) {
        where.push(`t.${column}=?`);
        values.push(filter[key]!);
      }
    if (filter.pool) where.push('t.current_assignee_user_id IS NULL AND t.closed_at IS NULL');
    if (filter.overdue) where.push('t.desired_deadline<UTC_TIMESTAMP(3) AND t.closed_at IS NULL');
    if (filter.search) {
      where.push("(t.title LIKE ? ESCAPE '=' OR t.description LIKE ? ESCAPE '=')");
      const search = `%${filter.search.replace(/[=%_]/g, '=$&')}%`;
      values.push(search, search);
    }
    const clause = where.join(' AND ');
    const [total] = await tx.execute<RowDataPacket[]>(
      `SELECT COUNT(*) n FROM tickets t WHERE ${clause}`,
      values,
    );
    const sort = {
      created: 't.created_at',
      deadline: 't.desired_deadline',
      priority: "FIELD(t.priority,'LOW','NORMAL','HIGH','CRITICAL')",
    }[filter.sort];
    const direction = filter.direction === 'asc' ? 'ASC' : 'DESC';
    const [rows] = await tx.execute<TicketRow[]>(
      `SELECT t.* FROM tickets t WHERE ${clause} ORDER BY ${filter.sort === 'deadline' ? 't.desired_deadline IS NULL, ' : ''}${sort} ${direction},t.id ${direction} LIMIT ${filter.pageSize} OFFSET ${(filter.page - 1) * filter.pageSize}`,
      values,
    );
    return { rows, total: Number(total[0]!.n) };
  }
  async create(
    input: {
      publicId: string;
      organizationId: string | null;
      clientId: string;
      categoryId: string | null;
      title: string;
      description: string;
      priority: string;
      desiredDeadline: Date | null;
      parentId?: string;
      commonWaitUntil: Date | null;
    },
    tx: PoolConnection,
  ) {
    const [r] = await tx.execute<ResultSetHeader>(
      'INSERT INTO tickets(public_id,organization_id,client_user_id,category_id,title,description,ticket_type,priority,desired_deadline,parent_ticket_id,common_wait_until) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [
        input.publicId,
        input.organizationId,
        input.clientId,
        input.categoryId,
        input.title,
        input.description,
        input.organizationId ? 'ORGANIZATION' : 'COMMON',
        input.priority,
        input.desiredDeadline,
        input.parentId || null,
        input.commonWaitUntil,
      ],
    );
    return String(r.insertId);
  }
  async addVisibility(ticket: string, organizations: string[], tx: PoolConnection) {
    for (const id of organizations)
      await tx.execute(
        "INSERT INTO ticket_organization_visibility(ticket_id,organization_id,visibility_status) VALUES (?,?,'ELIGIBLE')",
        [ticket, id],
      );
  }
  async acceptVisibility(ticket: string, organization: string, tx: PoolConnection) {
    await tx.execute(
      "UPDATE ticket_organization_visibility SET visibility_status=CASE WHEN organization_id=? THEN 'ACCEPTED' ELSE 'LOST' END,accepted_at=CASE WHEN organization_id=? THEN UTC_TIMESTAMP(3) ELSE NULL END WHERE ticket_id=?",
      [organization, organization, ticket],
    );
  }
  async history(ticket: string, tx: PoolConnection, page = 1, pageSize = 50) {
    const [r] = await tx.execute<RowDataPacket[]>(
      `SELECT id,old_status,new_status,changed_by,reason,metadata,created_at FROM ticket_status_history WHERE ticket_id=? ORDER BY id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      [ticket],
    );
    return r;
  }
  async record(
    ticket: string,
    oldStatus: string | null,
    newStatus: string,
    actor: string,
    reason: string | null,
    metadata: Record<string, unknown>,
    tx: PoolConnection,
  ) {
    await tx.execute(
      'INSERT INTO ticket_status_history(ticket_id,old_status,new_status,changed_by,reason,metadata) VALUES (?,?,?,?,?,?)',
      [ticket, oldStatus, newStatus, actor, reason, JSON.stringify(metadata)],
    );
  }
}
