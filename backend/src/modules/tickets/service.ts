import { appendNotificationEvent } from '../notifications/index.js';
import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { hasPermission } from '@insource/shared';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { EventEmitter } from 'node:events';
import type { Logger } from 'pino';
import type {
  TicketAction,
  TicketActionInput,
  TicketCapabilities,
  TicketChangedEvent,
  TicketCreate,
  TicketHistoryItem,
  TicketPage,
  TicketPatch,
  TicketQuery,
  TicketView,
} from '@insource/shared';
import type { AuthContext } from '../auth/index.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
import { AssignmentsService } from '../assignments/index.js';
import { appendTicketAudit } from '../audit/index.js';
import type { TenantContext } from '../../tenancy/context.js';
import { AppError } from '../../errors.js';
import { TicketRepository, type TicketRow, type TicketListScope } from './repository.js';
import { publishTicketEvent } from './events.js';
import { aggregateStatistics, statisticsCalendar } from './statistics.js';
interface TicketAccess {
  row: TicketRow;
  tenant?: TenantContext;
  organization?: {
    id: string;
    public_id: string;
    name: string;
    status: string;
    accepts_common_tickets: number;
  };
  subscriptionActive?: boolean;
  owner: boolean;
  platform: boolean;
}
type Publish = TicketChangedEvent[];
export interface TicketScope {
  organizationId?: string;
  platformReason?: string;
}
const denied = () => new AppError(404, 'TICKET_NOT_FOUND', 'Ticket not found');
const conflict = (message = 'Ticket changed; refresh and retry') =>
  new AppError(409, 'TICKET_CONFLICT', message);
export class TicketsService {
  private readonly repo = new TicketRepository();
  private readonly assignments = new AssignmentsService();
  constructor(
    readonly runtime: OrganizationRuntime,
    private readonly events: EventEmitter,
    private readonly logger?: Logger,
    private readonly copyClientAttachments?: (
      source: string,
      target: string,
      actor: AuthContext,
      tx: PoolConnection,
    ) => Promise<void>,
  ) {}
  async supportQueueTickets(actor: AuthContext, ids: string[], tx: PoolConnection) {
    this.auth.authorize(actor, 'platform.read');
    if (!ids.length) return new Map<string, TicketRow>();
    const tickets = await this.repo.supportQueueTickets(ids, tx);
    const organizations = await this.runtime.organizations.connectionSummaries(
      [
        ...new Set(
          tickets.flatMap((ticket) => (ticket.organization_id ? [ticket.organization_id] : [])),
        ),
      ],
      tx,
    );
    const active = new Set(
      organizations.filter((org) => org.status === 'ACTIVE').map((org) => String(org.id)),
    );
    return new Map(
      tickets
        .filter((ticket) => active.has(ticket.organization_id!))
        .map((ticket) => [ticket.id, ticket]),
    );
  }
  /** Public policy boundary for chat/files; callers must use this inside their transaction. */
  async communicationAccess(
    actor: AuthContext,
    id: string,
    scope: TicketScope,
    tx: PoolConnection,
  ) {
    const access = await this.access(actor, id, scope, tx);
    const { row, organization } = access;
    let writableMembership = !access.platform;
    if (access.owner && organization)
      try {
        await this.runtime.organizations.workAccess(actor, organization.public_id, tx);
      } catch (error) {
        if (error instanceof AppError && [403, 404].includes(error.status))
          writableMembership = false;
        else throw error;
      }
    const billing = row.organization_id
      ? await this.runtime.subscriptions.access(String(row.organization_id), tx)
      : null;
    const existing = !!row.accepted_at && row.status !== 'CLOSED';
    return {
      subscriptionChatAllowed: !billing || (billing.active ? billing.features.chat : existing),
      subscriptionAttachmentsAllowed:
        !billing || (billing.active ? billing.features.attachments : existing),
      clientId: row.client_user_id,
      id: row.id,
      publicId: row.public_id,
      organizationId: row.organization_id,
      writableMembership:
        writableMembership &&
        (!row.organization_id ||
          (await this.runtime.subscriptions.access(String(row.organization_id), tx)).active ||
          !!row.accepted_at),
      epoch: row.chat_access_epoch,
      status: row.status,
      assigneeId: row.current_assignee_user_id,
      owner: access.owner,
      platform: access.platform,
      organizationStatus:
        organization?.status ||
        (row.organization_id
          ? (await this.runtime.organizations.ticketSettings(row.organization_id, tx))?.status
          : undefined),
      accepted: row.organization_id !== null,
    };
  }
  private get auth() {
    return this.runtime.organizations.auth;
  }
  private get db() {
    return this.runtime.organizations.db;
  }
  private async transaction<T>(
    actor: AuthContext,
    write: boolean,
    run: (actor: AuthContext, tx: PoolConnection, events: Publish) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++)
      try {
        const pending: Publish = [];
        const result = await this.db.transaction(async (tx) => {
          const current = write ? { ...actor, user: await this.auth.writable(actor, tx) } : actor;
          return run(current, tx, pending);
        });
        for (const event of pending) publishTicketEvent(this.events, event, this.logger);
        return result;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (['ER_LOCK_DEADLOCK', 'TICKET_SNAPSHOT_CHANGED'].includes(code || '') && attempt < 2)
          continue;
        if (code === 'TICKET_SNAPSHOT_CHANGED') throw conflict();
        throw error;
      }
  }
  private async access(
    actor: AuthContext,
    id: string,
    scope: TicketScope,
    tx: PoolConnection,
    write = false,
  ): Promise<TicketAccess> {
    if (scope.platformReason) this.auth.authorize(actor, 'platform.read');
    else
      this.auth.authorize(
        actor,
        actor.user.role === 'CLIENT' ? 'tickets.read.own' : 'tickets.read.organization',
      );
    const row = await this.repo.lock(id, tx);
    if (!row) throw denied();
    if (scope.platformReason) {
      this.auth.authorize(actor, 'platform.read');
      if (write) throw new AppError(403, 'FORBIDDEN', 'System read only');
      await appendTicketAudit(
        tx,
        'ticket.platform.read',
        actor.user,
        row.id,
        row.organization_id,
        scope.platformReason,
      );
      return { row, owner: false, platform: true };
    }
    if (actor.user.role === 'CLIENT') {
      this.auth.authorize(actor, 'tickets.read.own');
      if (row.client_user_id !== actor.user.id) throw denied();
      const org = row.organization_id
        ? await this.runtime.organizations.ticketSettings(row.organization_id, tx)
        : undefined;
      if (org?.status === 'ARCHIVED') throw denied();
      let tenant: TenantContext | undefined;
      if (write && org) {
        const grant = await this.runtime.organizations.workAccess(actor, org.public_id, tx, true);
        tenant = grant.context;
      }
      return {
        row,
        subscriptionActive: org
          ? (await this.runtime.subscriptions.access(String(org.id), tx)).active
          : true,
        owner: true,
        platform: false,
        ...(org ? { organization: org } : {}),
        ...(tenant ? { tenant } : {}),
      };
    }
    this.auth.authorize(actor, 'tickets.read.organization');
    if (!scope.organizationId)
      throw new AppError(400, 'ORGANIZATION_REQUIRED', 'Organization context required');
    const grant = await this.runtime.organizations.workAccess(
      actor,
      scope.organizationId,
      tx,
      write,
    );
    if (row.organization_id !== grant.row.id) {
      if (
        row.organization_id ||
        row.ticket_type !== 'COMMON' ||
        row.status !== 'NEW' ||
        grant.row.status !== 'ACTIVE' ||
        !grant.row.accepts_common_tickets ||
        (await this.repo.visibility(row.id, grant.row.id, tx)) !== 'ELIGIBLE' ||
        !(await this.runtime.clients.member(row.client_user_id, grant.row.id, tx))
      )
        throw denied();
    }
    return {
      row,
      tenant: grant.context,
      organization: grant.row,
      subscriptionActive: (await this.runtime.subscriptions.access(String(grant.row.id), tx))
        .active,
      owner: false,
      platform: false,
    };
  }
  private caps(actor: AuthContext, g: TicketAccess): TicketCapabilities {
    const { row } = g,
      open = row.status !== 'CLOSED',
      write =
        actor.user.status === 'ACTIVE' &&
        !actor.user.must_reset_password &&
        !g.platform &&
        (!g.organization || g.organization.status === 'ACTIVE') &&
        (g.subscriptionActive !== false || (!!row.accepted_at && open));
    const client = write && g.owner && hasPermission(actor.user.role, 'tickets.manage.own'),
      director =
        write &&
        hasPermission(actor.user.role, 'tickets.assign') &&
        actor.user.role === 'ORG_DIRECTOR' &&
        row.organization_id === g.organization?.id;
    const member =
        write &&
        actor.user.role === 'ORG_EMPLOYEE' &&
        hasPermission(actor.user.role, 'tickets.work'),
      assigned =
        member && row.current_assignee_user_id === actor.user.id && row.status === 'IN_PROGRESS';
    return {
      edit: client && row.status === 'NEW',
      deadline: client && open,
      priority: director && open,
      category: director && open && g.subscriptionActive !== false,
      accept:
        member &&
        g.subscriptionActive !== false &&
        row.status === 'NEW' &&
        !row.current_assignee_user_id,
      assign:
        write &&
        actor.user.role === 'ORG_DIRECTOR' &&
        hasPermission(actor.user.role, 'tickets.assign') &&
        (g.subscriptionActive !== false || !!row.accepted_at) &&
        open,
      transfer: assigned,
      decline: assigned,
      complete: assigned,
      confirm: client && row.status === 'AWAITING_CONFIRMATION',
      reject: client && row.status === 'AWAITING_CONFIRMATION',
      close: (client && open) || (director && row.status === 'AWAITING_CONFIRMATION'),
      reopen:
        actor.user.status === 'ACTIVE' &&
        g.owner &&
        g.subscriptionActive !== false &&
        !open &&
        row.closed_reason !== 'CLIENT_MOVED',
      history: g.owner || g.platform || row.organization_id === g.organization?.id,
      crossOrganizationTransfer: client && open && !!row.organization_id,
    };
  }
  private async view(actor: AuthContext, g: TicketAccess, tx: PoolConnection): Promise<TicketView> {
    const { row } = g;
    const identities = await this.auth.users.ticketIdentities(
      [row.client_user_id, ...(row.current_assignee_user_id ? [row.current_assignee_user_id] : [])],
      tx,
    );
    const client = identities.get(row.client_user_id),
      assignee = row.current_assignee_user_id
        ? identities.get(row.current_assignee_user_id)
        : undefined;
    const org = row.organization_id
      ? await this.runtime.organizations.ticketSettings(row.organization_id, tx)
      : undefined;
    const contacts = g.owner || g.platform || !!row.organization_id;
    const name = (u: typeof client) =>
      [u?.firstName, u?.lastName].filter(Boolean).join(' ') || 'Пользователь';
    return {
      id: row.public_id,
      organizationId: org?.public_id || null,
      organizationName: org?.name || null,
      ticketType: row.ticket_type,
      title: row.title,
      description: row.description,
      status: row.status,
      priority: row.priority,
      category:
        row.category_id && row.organization_id
          ? await this.runtime.categories.ticketCategory(row.organization_id, row.category_id, tx)
          : null,
      desiredDeadline: row.desired_deadline?.toISOString() || null,
      overdue:
        !!row.desired_deadline &&
        row.desired_deadline.getTime() < Date.now() &&
        row.status !== 'CLOSED',
      assignee: assignee ? { id: assignee.publicId, name: name(assignee) } : null,
      client: {
        name: name(client),
        ...(contacts && client
          ? { email: client.email, phone: client.phone, companyName: client.companyName }
          : {}),
      },
      completedAt: row.completed_at?.toISOString() || null,
      closedAt: row.closed_at?.toISOString() || null,
      closedReason: row.closed_reason,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      version: row.version,
      capabilities: this.caps(actor, g),
    };
  }
  private async record(
    actor: AuthContext,
    row: TicketRow,
    old: string | null,
    event: string,
    changes: Record<string, unknown>,
    tx: PoolConnection,
    pending: Publish,
    reason: string | null = null,
    previousAssigneeId: string | null = row.current_assignee_user_id,
  ) {
    await this.repo.record(
      row.id,
      old,
      row.status,
      actor.user.id,
      reason,
      {
        event,
        changes,
        actor: {
          name:
            [actor.user.first_name, actor.user.last_name].filter(Boolean).join(' ') ||
            'Пользователь',
          role: actor.user.role,
        },
      },
      tx,
    );
    await appendTicketAudit(
      tx,
      `ticket.${event.toLowerCase()}`,
      actor.user,
      row.id,
      row.organization_id,
    );
    if (
      [
        'ACCEPT',
        'ASSIGN',
        'TRANSFER',
        'DECLINE',
        'COMPLETE',
        'REJECT',
        'CONFIRM',
        'CLOSE',
        'UPDATED',
      ].includes(event) &&
      (event !== 'UPDATED' || 'desiredDeadline' in changes || 'categoryId' in changes)
    ) {
      await appendNotificationEvent(tx, `ticket:${row.public_id}:${row.version}:${event}`, {
        kind: 'ticket',
        action: event as 'ACCEPT',
        actorId: actor.user.id,
        organizationId: row.organization_id,
        ticketId: row.public_id,
        ticketInternalId: row.id,
        clientId: row.client_user_id,
        assigneeId: row.current_assignee_user_id,
        previousAssigneeId,
        directorAction: actor.user.role === 'ORG_DIRECTOR',
        deadlineChanged: 'desiredDeadline' in changes,
        categoryChanged: 'categoryId' in changes,
      });
    }
    pending.push({
      ticketId: row.public_id,
      organizationId: row.organization_id,
      actorId: actor.user.public_id,
      event,
      occurredAt: new Date().toISOString(),
    });
  }
  private async eligible(actor: AuthContext, tx: PoolConnection) {
    const ids = (await this.runtime.clients.ids(actor.user.id, tx)).sort(
      (a, b) => Number(a) - Number(b),
    );
    const result: string[] = [];
    for (const id of ids) {
      const org = await this.runtime.organizations.ticketSettings(id, tx);
      if (
        org?.status === 'ACTIVE' &&
        (await this.runtime.subscriptions.access(id, tx)).active &&
        (await this.runtime.subscriptions.access(id, tx)).features.tickets
      )
        result.push(id);
    }
    return result;
  }
  async create(actor: AuthContext, input: TicketCreate, image?: Buffer): Promise<TicketView> {
    this.auth.authorize(actor, 'tickets.create', true);
    let mime: string | undefined;
    if (image) {
      if (!image.length || image.length > 5 * 1024 * 1024)
        throw new AppError(413, 'FILE_SIZE', 'Invalid image size');
      mime = (await fileTypeFromBuffer(image).catch(() => undefined))?.mime;
      if (!mime || !['image/png', 'image/jpeg', 'image/webp'].includes(mime))
        throw new AppError(415, 'FILE_TYPE', 'Unsupported image type');
    }
    return this.transaction(actor, true, async (current, tx, pending) => {
      this.auth.authorize(current, 'tickets.create', true);
      let orgId: string | null = null,
        eligible: string[] = [];
      if (input.ticketType === 'ORGANIZATION') {
        const grant = await this.runtime.organizations.workAccess(
          current,
          input.organizationId!,
          tx,
          true,
        );
        await this.runtime.subscriptions.require(String(grant.row.id), 'new', tx);
        orgId = grant.row.id;
        if (
          input.categoryId &&
          !(await this.runtime.categories.ticketCategory(orgId, input.categoryId, tx, true))
        )
          throw new AppError(400, 'INVALID_CATEGORY', 'Category not available');
      } else {
        eligible = await this.eligible(current, tx);
        if (!eligible.length)
          throw new AppError(
            403,
            'NO_CONNECTED_ORGANIZATIONS',
            'An active connected organization is required',
          );
      }
      const publicId = randomUUID();
      const id = await this.repo.create(
        {
          publicId,
          organizationId: orgId,
          clientId: current.user.id,
          categoryId: input.categoryId || null,
          title: input.title,
          description: input.description,
          priority: input.priority,
          desiredDeadline: input.desiredDeadline ? new Date(input.desiredDeadline) : null,
          commonWaitUntil: null,
        },
        tx,
      );
      if (image && mime)
        await tx.execute(
          'INSERT INTO ticket_description_attachments(ticket_id,mime_type,image_bytes) VALUES(?,?,?)',
          [id, mime, image],
        );
      if (eligible.length) await this.repo.addVisibility(id, eligible, tx);
      const row = (await this.repo.lock(publicId, tx))!;
      await this.record(
        current,
        row,
        null,
        'CREATED',
        { ticketType: input.ticketType },
        tx,
        pending,
      );
      return this.view(current, await this.access(current, publicId, {}, tx), tx);
    });
  }
  async closeForArchive(actor: AuthContext, tenant: TenantContext, tx: PoolConnection) {
    const rows = await this.repo.openForOrganization(tenant.organizationId, tx);
    const events: Publish = [];
    for (const row of rows) {
      await this.assignments.end(row.id, tenant, 'RELEASED', tx, 'Организация архивирована');
      await this.repo.update(
        row,
        { status: 'CLOSED', closed_at: new Date(), closed_reason: 'ORGANIZATION_ARCHIVED' },
        tx,
      );
      await this.record(
        actor,
        { ...row, status: 'CLOSED' },
        row.status,
        'ORGANIZATION_ARCHIVED',
        {},
        tx,
        events,
        'Организация архивирована',
      );
    }
    return () => {
      for (const event of events) publishTicketEvent(this.events, event, this.logger);
    };
  }
  async ratingAccess(
    actor: AuthContext,
    id: string,
    scope: TicketScope,
    tx: PoolConnection,
    write = false,
  ) {
    const access = await this.access(actor, id, scope, tx, write);
    const history = access.tenant
      ? await this.assignments.history(access.row.id, access.tenant, tx)
      : [];
    const participated = history.some((row) => row.assigned_user_id === actor.user.id);
    const transferred = history.some(
      (row) => row.assigned_user_id === actor.user.id && row.status === 'SUPERSEDED',
    );
    return {
      ticketId: access.row.id,
      clientId: access.row.client_user_id,
      organizationId: access.row.organization_id,
      canRate:
        !access.platform &&
        !access.owner &&
        ['ORG_EMPLOYEE', 'ORG_DIRECTOR'].includes(actor.user.role) &&
        participated &&
        (access.row.status === 'CLOSED' || transferred) &&
        access.organization?.status === 'ACTIVE' &&
        actor.user.status === 'ACTIVE',
    };
  }
  async ratedClosedTickets(clientId: string, tx: PoolConnection) {
    const [rows] = await tx.execute<import('mysql2/promise').RowDataPacket[]>(
      "SELECT id FROM tickets WHERE client_user_id=? AND status='CLOSED'",
      [clientId],
    );
    return rows.map((row) => String(row.id));
  }
  async descriptionImage(actor: AuthContext, id: string, scope: TicketScope) {
    return this.transaction(actor, false, async (current, tx) => {
      const grant = await this.access(current, id, scope, tx);
      // An unaccepted common ticket must not expose screenshots to prospective organizations.
      if (!grant.row.organization_id && !grant.owner) return undefined;
      const [rows] = await tx.execute<
        (RowDataPacket & { mime_type: string; image_bytes: Buffer })[]
      >('SELECT mime_type,image_bytes FROM ticket_description_attachments WHERE ticket_id=?', [
        grant.row.id,
      ]);
      return rows[0];
    });
  }
  async get(actor: AuthContext, id: string, scope: TicketScope) {
    return this.transaction(actor, false, async (current, tx) =>
      this.view(current, await this.access(current, id, scope, tx), tx),
    );
  }
  async statistics(actor: AuthContext, organizationId: string, employeeId?: string) {
    return this.transaction(actor, false, async (current, tx) => {
      if (!['ORG_DIRECTOR', 'ORG_EMPLOYEE'].includes(current.user.role))
        throw new AppError(403, 'FORBIDDEN', 'Organization staff required');
      const access = await this.runtime.organizations.workAccess(current, organizationId, tx);
      const director = current.user.role === 'ORG_DIRECTOR';
      if (!director && employeeId)
        throw new AppError(403, 'FORBIDDEN', 'Only own statistics allowed');
      const employees = await this.runtime.employees.statisticsAudience(access.context, tx);
      const selected = employeeId ? employees.find((e) => e.id === employeeId) : undefined;
      if (employeeId && !selected)
        throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'Employee not found');
      const selectedUserId = director ? selected?.userId : current.user.id;
      const timezone = access.row.timezone;
      const now = new Date();
      const rows = await this.repo.statistics(
        String(access.row.id),
        statisticsCalendar(now, timezone).since,
        now,
        tx,
      );
      return aggregateStatistics({
        now,
        timezone,
        employees,
        closed: rows.closed,
        director,
        selectedUserId,
        inProgress: rows.progress
          .filter((r) => !selectedUserId || String(r.userId) === selectedUserId)
          .reduce((sum, r) => sum + Number(r.count), 0),
      });
    });
  }
  async list(actor: AuthContext, query: TicketQuery): Promise<TicketPage> {
    return this.transaction(actor, false, async (current, tx) => {
      if (
        !query.platformReason &&
        (query.clientId || query.assigneeId || query.createdFrom || query.createdTo)
      )
        throw new AppError(400, 'INVALID_INPUT', 'System filters require a platform reason');
      let scope: TicketListScope;
      if (query.platformReason) {
        this.auth.authorize(current, 'platform.read');
        scope = { platform: true };
        await appendTicketAudit(
          tx,
          'ticket.platform.list',
          current.user,
          '0',
          null,
          query.platformReason,
        );
      } else if (current.user.role === 'CLIENT') {
        this.auth.authorize(current, 'tickets.read.own');
        const orgs = await this.runtime.organizations.connectionSummaries(
          await this.repo.clientOrganizationIds(current.user.id, tx),
          tx,
        );
        scope = {
          clientId: current.user.id,
          archivedOrganizationIds: orgs
            .filter((o) => o.status === 'ARCHIVED')
            .map((o) => String(o.id)),
        };
      } else {
        this.auth.authorize(current, 'tickets.read.organization');
        if (!query.organizationId)
          throw new AppError(400, 'ORGANIZATION_REQUIRED', 'Organization context required');
        const grant = await this.runtime.organizations.workAccess(
          current,
          query.organizationId,
          tx,
        );
        let eligible: string[] = [];
        if (grant.row.status === 'ACTIVE' && grant.row.accepts_common_tickets) {
          const candidates = await this.repo.commonCandidates(grant.row.id, tx);
          const connected = await this.runtime.clients.connectedUsers(
            grant.row.id,
            [...new Set(candidates.map((c) => String(c.client_user_id)))],
            tx,
          );
          eligible = candidates
            .filter((c) => connected.has(String(c.client_user_id)))
            .map((c) => String(c.id));
        }
        scope = { organizationId: grant.row.id, eligibleCommonIds: eligible };
      }
      const ownerOrganizationId =
        current.user.role === 'CLIENT' && query.organizationId
          ? (await this.runtime.organizations.workAccess(current, query.organizationId, tx)).row.id
          : undefined;
      const filter = {
        ...(ownerOrganizationId ? { ownerOrganizationId } : {}),
        ...query,
        ...(query.mine ? { assignedUserId: current.user.id } : {}),
      };
      const result = await this.repo.list(scope, filter, tx);
      const tickets: TicketView[] = [];
      for (const row of result.rows) {
        try {
          const g = await this.access(current, row.public_id, query, tx);
          tickets.push(await this.view(current, g, tx));
        } catch (error) {
          if (error instanceof AppError && error.status === 404)
            throw new AppError(409, 'TICKET_SNAPSHOT_CHANGED', 'Ticket list changed');
          throw error;
        }
      }
      return { tickets, total: result.total, page: query.page, pageSize: query.pageSize };
    });
  }
  async history(
    actor: AuthContext,
    id: string,
    scope: TicketScope,
    page: number,
    pageSize: number,
  ): Promise<{ history: TicketHistoryItem[]; page: number; pageSize: number }> {
    return this.transaction(actor, false, async (current, tx) => {
      const grant = await this.access(current, id, scope, tx);
      if (!this.caps(current, grant).history)
        throw new AppError(403, 'FORBIDDEN', 'History is not available before acceptance');
      const rows = await this.repo.history(grant.row.id, tx, page, pageSize);
      return {
        history: rows.map((r) => ({
          id: String(r.id),
          oldStatus: r.old_status,
          newStatus: r.new_status,
          actor: r.metadata?.actor || null,
          reason: r.reason,
          event: r.metadata?.event || 'STATUS_CHANGED',
          changes: r.metadata?.changes || {},
          createdAt: r.created_at.toISOString(),
        })),
        page,
        pageSize,
      };
    });
  }
  async choices(actor: AuthContext, id: string, scope: TicketScope) {
    return this.transaction(actor, false, async (current, tx) => {
      const grant = await this.access(current, id, scope, tx);
      const caps = this.caps(current, grant);
      if (!grant.tenant || (!caps.assign && !caps.transfer))
        throw new AppError(403, 'FORBIDDEN', 'Assignment not permitted');
      const rows = await this.runtime.employees.listWithin(grant.tenant, tx);
      return {
        employees: rows
          .filter((r) => r.status === 'ACTIVE' && r.user?.status === 'ACTIVE')
          .map((r) => ({
            id: r.id,
            name: [r.user!.firstName, r.user!.lastName].filter(Boolean).join(' ') || 'Сотрудник',
          })),
      };
    });
  }
  async patch(actor: AuthContext, id: string, scope: TicketScope, input: TicketPatch) {
    return this.transaction(actor, true, async (current, tx, pending) => {
      const g = await this.access(current, id, scope, tx, true),
        caps = this.caps(current, g),
        row = g.row;
      if (input.version !== row.version) throw conflict();
      const patch: Partial<TicketRow> = {},
        changes: Record<string, unknown> = {};
      const fields = {
        title: ['edit', 'title'],
        description: ['edit', 'description'],
        desiredDeadline: ['deadline', 'desired_deadline'],
        priority: ['priority', 'priority'],
        categoryId: ['category', 'category_id'],
      } as const;
      for (const [key, [cap, column]] of Object.entries(fields) as [
        keyof typeof fields,
        (typeof fields)[keyof typeof fields],
      ][]) {
        if (!(key in input)) continue;
        if (!caps[cap]) throw new AppError(403, 'FORBIDDEN', 'Field update not permitted');
        const value = input[key];
        if (
          key === 'categoryId' &&
          value &&
          value !== row.category_id &&
          (!row.organization_id ||
            !(await this.runtime.categories.ticketCategory(
              row.organization_id,
              String(value),
              tx,
              true,
            )))
        )
          throw new AppError(400, 'INVALID_CATEGORY', 'Category not available');
        const next = key === 'desiredDeadline' && value ? new Date(String(value)) : (value ?? null);
        const previous = row[column];
        if (
          previous instanceof Date && next instanceof Date
            ? previous.getTime() === next.getTime()
            : previous === next
        )
          continue;
        Object.assign(patch, { [column]: next });
        if (key === 'categoryId' && row.organization_id) {
          const previousCategory = row.category_id
            ? await this.runtime.categories.ticketCategory(row.organization_id, row.category_id, tx)
            : null;
          const nextCategory = next
            ? await this.runtime.categories.ticketCategory(row.organization_id, String(next), tx)
            : null;
          changes[key] = { from: previousCategory?.name || null, to: nextCategory?.name || null };
        } else changes[key] = { from: row[column], to: next };
      }
      if (!Object.keys(patch).length) return this.view(current, g, tx);
      await this.repo.update(row, patch, tx);
      const updated = (await this.repo.lock(id, tx))!;
      await this.record(current, updated, row.status, 'UPDATED', changes, tx, pending);
      return this.view(current, { ...g, row: updated }, tx);
    });
  }
  async action(
    actor: AuthContext,
    id: string,
    scope: TicketScope,
    action: TicketAction,
    input: TicketActionInput,
  ) {
    return this.transaction(actor, true, async (current, tx, pending) => {
      const g = await this.access(current, id, scope, tx, true),
        row = g.row,
        caps = this.caps(current, g);
      // An exact repeated acceptance/assignment does not create a second active/history row.
      if (
        action === 'accept' &&
        current.user.role === 'ORG_EMPLOYEE' &&
        row.status === 'IN_PROGRESS' &&
        row.current_assignee_user_id === current.user.id &&
        row.organization_id === g.organization?.id
      )
        return this.view(current, g, tx);
      if (input.version !== row.version) throw conflict();
      if (
        g.organization &&
        (['accept', 'reopen'].includes(action) || (action === 'assign' && !row.accepted_at))
      )
        await this.runtime.subscriptions.require(
          String(g.organization.id),
          action === 'reopen' ? 'reopen' : 'new',
          tx,
        );
      if (action === 'move') return this.move(current, g, input, tx, pending);
      const cap = action === 'assign' ? 'assign' : action;
      if (!caps[cap]) throw new AppError(403, 'FORBIDDEN', 'Ticket action not permitted');
      const patch: Partial<TicketRow> = {},
        changes: Record<string, unknown> = {};
      const reason = input.reason || null;
      if (['decline', 'reject', 'close'].includes(action) && !reason)
        throw new AppError(400, 'REASON_REQUIRED', 'Reason required');
      if (action === 'accept' || action === 'assign' || action === 'transfer') {
        if (!g.tenant || !g.organization) throw denied();
        let target = current.user.id;
        if (action !== 'accept') {
          if (!input.employeeId) throw new AppError(400, 'ASSIGNEE_REQUIRED', 'Employee required');
          target = await this.runtime.employees.assignee(g.tenant, input.employeeId, tx);
        }
        if (row.current_assignee_user_id === target && row.status === 'IN_PROGRESS')
          return this.view(current, g, tx);
        if (action === 'accept' && (row.status !== 'NEW' || row.current_assignee_user_id))
          throw conflict('Ticket already assigned');
        if (!row.organization_id) {
          if (!g.organization.accepts_common_tickets) throw denied();
          await this.repo.acceptVisibility(row.id, g.organization.id, tx);
          patch.organization_id = g.organization.id;
          patch.accepted_at = new Date();
        }
        await this.assignments.assign(
          row.id,
          g.tenant,
          target,
          current.user.id,
          action === 'accept'
            ? 'SELF_ACCEPTED'
            : row.current_assignee_user_id
              ? 'REASSIGNED'
              : 'DIRECTOR_ASSIGNED',
          tx,
        );
        patch.current_assignee_user_id = target;
        patch.status = 'IN_PROGRESS';
        patch.completed_at = null;
        patch.accepted_at = row.accepted_at || new Date();
        const identities = await this.auth.users.ticketIdentities(
          [target, ...(row.current_assignee_user_id ? [row.current_assignee_user_id] : [])],
          tx,
        );
        const label = (id: string | null) =>
          id
            ? [identities.get(id)?.firstName, identities.get(id)?.lastName]
                .filter(Boolean)
                .join(' ') || 'Сотрудник'
            : null;
        changes.assignee = { from: label(row.current_assignee_user_id), to: label(target) };
      } else if (action === 'decline') {
        await this.assignments.returned(row.id, g.tenant!, current.user.id, reason!, tx);
        patch.current_assignee_user_id = null;
        patch.status = 'NEW';
        patch.completed_at = null;
      } else if (action === 'complete') {
        patch.status = 'AWAITING_CONFIRMATION';
        patch.completed_at = new Date();
      } else if (action === 'reject') {
        patch.status = 'IN_PROGRESS';
        patch.completed_at = null;
      } else if (action === 'confirm' || action === 'close') {
        patch.status = 'CLOSED';
        patch.closed_at = new Date();
        patch.closed_reason =
          action === 'confirm'
            ? 'CLIENT_CONFIRMED'
            : g.owner
              ? row.organization_id
                ? 'CLIENT_CLOSED'
                : 'CLIENT_CANCELLED_COMMON'
              : 'DIRECTOR_CLOSED';
        if (row.organization_id) {
          let tenant = g.tenant;
          if (!tenant) {
            const org = await this.runtime.organizations.ticketSettings(row.organization_id, tx);
            tenant = (
              await this.runtime.organizations.workAccess(current, org!.public_id, tx, true)
            ).context;
          }
          await this.assignments.end(
            row.id,
            tenant,
            action === 'confirm' || !g.owner ? 'COMPLETED' : 'RELEASED',
            tx,
          );
        } else await this.repo.cancelVisibility(row.id, tx);
      } else if (action === 'reopen') {
        patch.status = 'NEW';
        patch.closed_at = null;
        patch.closed_reason = null;
        patch.completed_at = null;
        patch.current_assignee_user_id = null;
        if (!row.organization_id) {
          const eligible = await this.eligible(current, tx);
          if (!eligible.length)
            throw new AppError(
              403,
              'NO_CONNECTED_ORGANIZATIONS',
              'An active connected organization is required',
            );
          await this.repo.resetVisibility(row.id, eligible, tx);
        }
      }
      await this.repo.update(row, patch, tx);
      const updated = (await this.repo.lock(id, tx))!;
      await this.record(
        current,
        updated,
        row.status,
        action.toUpperCase(),
        changes,
        tx,
        pending,
        reason,
        row.current_assignee_user_id,
      );
      return this.view(current, { ...g, row: updated }, tx);
    });
  }
  private async move(
    actor: AuthContext,
    g: TicketAccess,
    input: TicketActionInput,
    tx: PoolConnection,
    pending: Publish,
  ): Promise<TicketView> {
    if (!this.caps(actor, g).crossOrganizationTransfer || !input.targetOrganizationId)
      throw new AppError(403, 'FORBIDDEN', 'Organization transfer not permitted');
    const target = await this.runtime.organizations.workAccess(
      actor,
      input.targetOrganizationId,
      tx,
      true,
    );
    await this.runtime.subscriptions.require(String(target.row.id), 'new', tx);
    if (target.row.id === g.row.organization_id)
      throw new AppError(400, 'SAME_ORGANIZATION', 'Choose another organization');
    if (
      input.categoryId &&
      !(await this.runtime.categories.ticketCategory(target.row.id, input.categoryId, tx, true))
    )
      throw new AppError(400, 'INVALID_CATEGORY', 'Category not available');
    let categoryId = input.categoryId;
    if (categoryId === undefined && g.row.category_id && g.row.organization_id) {
      const original = await this.runtime.categories.ticketCategory(
        g.row.organization_id,
        g.row.category_id,
        tx,
      );
      const available = await this.runtime.categories.rows(target.context, tx);
      categoryId = available.find((c) => c.name === original?.name)?.id || null;
    }
    const old = g.row,
      publicId = randomUUID();
    await this.repo.create(
      {
        publicId,
        organizationId: target.row.id,
        clientId: actor.user.id,
        categoryId: categoryId || null,
        title: old.title,
        description: old.description,
        priority: old.priority,
        desiredDeadline: old.desired_deadline,
        parentId: old.id,
        commonWaitUntil: null,
      },
      tx,
    );
    await this.assignments.end(old.id, g.tenant!, 'RELEASED', tx);
    await this.repo.update(
      old,
      { status: 'CLOSED', closed_at: new Date(), closed_reason: 'CLIENT_MOVED' },
      tx,
    );
    const closed = (await this.repo.lock(old.public_id, tx))!,
      created = (await this.repo.lock(publicId, tx))!;
    await this.copyClientAttachments?.(old.id, created.id, actor, tx);
    await tx.execute(
      'INSERT INTO ticket_description_attachments(ticket_id,mime_type,image_bytes) SELECT ?,mime_type,image_bytes FROM ticket_description_attachments WHERE ticket_id=?',
      [created.id, old.id],
    );
    await this.record(
      actor,
      closed,
      old.status,
      'MOVED',
      { destinationTicketId: publicId },
      tx,
      pending,
      'Клиент перешёл в другую организацию',
    );
    await this.record(
      actor,
      created,
      null,
      'CREATED_FROM_TRANSFER',
      { sourceTicketId: old.public_id },
      tx,
      pending,
    );
    return this.view(
      actor,
      {
        row: created,
        subscriptionActive: (await this.runtime.subscriptions.access(String(target.row.id), tx))
          .active,
        owner: true,
        platform: false,
        organization: target.row,
        tenant: target.context,
      },
      tx,
    );
  }
}
