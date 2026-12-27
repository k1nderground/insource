import type { TicketsService } from '../tickets/index.js';
import type { BillingAdministration } from '../subscriptions/index.js';
import { appendNotificationEvent } from '../notifications/index.js';
import type { SubscriptionsService } from '../subscriptions/index.js';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import {
  emailSchema,
  organizationInnSchema,
  type OrganizationDetail,
  type OrganizationSettings,
  type OrganizationView,
} from '@insource/shared';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Database } from '../../database/index.js';
import { AppError } from '../../errors.js';
import { newToken, tokenHash } from '../../security/tokens.js';
import { resolveTenant, type TenantContext } from '../../tenancy/context.js';
import type { AuthService, AuthContext } from '../auth/index.js';
import { appendAdminAudit, appendOrganizationAudit } from '../audit/index.js';
import { OrganizationRepository, type OrgRow } from './repository.js';
export interface VerifiedOrganizationPayment {
  confirmationId: string;
  organizationName: string;
  organizationInn?: string;
  directorEmail: string;
  employeeLimit: number;
  tariffVersionId?: string;
}
/** Only a future server-side provider adapter may issue this confirmation. No HTTP simulation. */
export interface PaymentConfirmationProvider {
  verify(reference: string): Promise<VerifiedOrganizationPayment>;
}
export interface OrganizationMembers {
  ids(userId: string, role: string, tx: PoolConnection): Promise<string[]>;
  employee(userId: string, organizationId: string, tx: PoolConnection): Promise<boolean>;
  client(userId: string, organizationId: string, tx: PoolConnection): Promise<boolean>;
  usage(
    organizationId: string,
    tx: PoolConnection,
  ): Promise<{ active: number; free: number; reserved: number }>;
  createSeats(organizationId: string, count: number, tx: PoolConnection): Promise<void>;
}
export interface OrganizationAccess {
  context: TenantContext;
  row: OrgRow;
}
export class OrganizationsService {
  billing?: SubscriptionsService;
  seedCategories?: (organizationId: string, tx: PoolConnection) => Promise<void>;
  private readonly repo = new OrganizationRepository();
  constructor(
    readonly db: Database,
    readonly auth: AuthService,
    private readonly members: OrganizationMembers,
    private readonly payments?: PaymentConfirmationProvider,
  ) {}
  async billingTarget(publicId: string, tx: PoolConnection) {
    const row = await this.repo.find(publicId, tx);
    if (!row) throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
    return row;
  }
  async requireVerifiedDirector(id: string, tx: PoolConnection) {
    const target = await this.repo.notificationTarget(id, tx);
    const user = target && (await this.auth.users.byId(target.director_user_id, tx));
    if (!user?.email_verified_at)
      throw new AppError(409, 'DIRECTOR_UNVERIFIED', 'Verified director required');
  }
  employeeUsage = (id: string, tx: PoolConnection) => this.members.usage(id, tx);
  async billingOrganizations(tx: PoolConnection, page: number, pageSize: number) {
    return this.repo.billingOrganizations(tx, page, pageSize);
  }
  notificationTarget = this.repo.notificationTarget.bind(this.repo);
  async ticketSettings(id: string, tx: PoolConnection) {
    const publicId = await this.repo.byInternal(id, tx);
    return publicId ? this.repo.find(publicId, tx) : undefined;
  }
  connectionSummaries = this.repo.connectionSummaries.bind(this.repo);
  directorOrganizationIds = this.repo.directorOrganizationIds.bind(this.repo);
  directorVerified = this.repo.directorVerified.bind(this.repo);
  private async relation(
    user: AuthContext['user'],
    row: OrgRow,
    tx: PoolConnection,
  ): Promise<OrganizationView['access'] | undefined> {
    if (user.role === 'ORG_DIRECTOR' && row.director_user_id === user.id) return 'DIRECTOR';
    if (user.role === 'ORG_EMPLOYEE' && (await this.members.employee(user.id, row.id, tx)))
      return 'EMPLOYEE';
    if (user.role === 'CLIENT' && (await this.members.client(user.id, row.id, tx))) return 'CLIENT';
  }
  private view(row: OrgRow, access: OrganizationView['access'], blocked = false): OrganizationView {
    return {
      id: row.public_id,
      name: row.name,
      status: row.status,
      access,
      readOnly: blocked || row.status !== 'ACTIVE' || row.billing_active === false,
    };
  }
  async access(
    actor: AuthContext,
    publicId: string,
    tx: PoolConnection,
    write = false,
  ): Promise<OrganizationAccess> {
    this.auth.authorize(actor, write ? 'organization.manage' : 'organization.read', write);
    const user = write ? await this.auth.writable(actor, tx) : actor.user;
    const row = await this.repo.find(publicId, tx);
    const relation = row && (await this.relation(user, row, tx));
    if (!row || !relation || row.status === 'ARCHIVED')
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
    if (write && (relation !== 'DIRECTOR' || row.status !== 'ACTIVE'))
      throw new AppError(403, 'ORGANIZATION_READ_ONLY', 'Organization is read-only');
    if (this.billing) {
      const policy = write
        ? await this.billing.require(String(row.id), 'settings', tx)
        : await this.billing.access(String(row.id), tx);
      row.employee_limit = policy.employeeLimit;
      row.billing_active = policy.active;
    }
    const context = await resolveTenant({ userId: user.id, level: 'organization' }, row.id, {
      canAccess: async () => true,
    });
    return { context, row };
  }
  /** Ticket workflows permit member writes without granting organization management. */
  async workAccess(
    actor: AuthContext,
    id: string,
    tx: PoolConnection,
    write = false,
  ): Promise<OrganizationAccess> {
    const user = write ? await this.auth.writable(actor, tx) : actor.user;
    const result = await this.access({ ...actor, user }, id, tx);
    if (write && result.row.status !== 'ACTIVE')
      throw new AppError(403, 'ORGANIZATION_READ_ONLY', 'Organization is read-only');
    return result;
  }
  async managedAccess(actor: AuthContext, id: string, tx: PoolConnection) {
    this.auth.authorize(actor, 'organization.manage');
    const access = await this.access(actor, id, tx);
    if (actor.user.role !== 'ORG_DIRECTOR' || access.row.director_user_id !== actor.user.id)
      throw new AppError(403, 'FORBIDDEN', 'Director required');
    return access;
  }
  async list(actor: AuthContext) {
    this.auth.authorize(actor, 'organization.read');
    return this.db.transaction(async (tx) => {
      const result: OrganizationView[] = [];
      for (const row of await this.repo.own(
        actor.user.id,
        actor.user.role,
        await this.members.ids(actor.user.id, actor.user.role, tx),
        tx,
      )) {
        const relation = await this.relation(actor.user, row, tx);
        if (this.billing)
          row.billing_active = (await this.billing.access(String(row.id), tx)).active;
        if (relation && row.status !== 'ARCHIVED')
          result.push(this.view(row, relation, actor.user.status === 'BLOCKED'));
      }
      return result;
    });
  }
  async detail(actor: AuthContext, id: string): Promise<OrganizationDetail> {
    return this.db.transaction(async (tx) => {
      const { row } = await this.access(actor, id, tx);
      const relation = (await this.relation(actor.user, row, tx))!;
      return {
        ...this.view(row, relation, actor.user.status === 'BLOCKED'),
        settings: {
          clientConnectionMode: row.client_connection_mode,
          clientRegistrationEnabled: !!row.client_registration_enabled,
          timezone: row.timezone,
          acceptsCommonTickets: !!row.accepts_common_tickets,
        },
        employeeLimit: Number(row.employee_limit || 0),
      };
    });
  }
  async update(actor: AuthContext, id: string, name: string) {
    return this.db.transaction(async (tx) => {
      const { context } = await this.access(actor, id, tx, true);
      await this.repo.name(context, name, tx);
      await appendOrganizationAudit(tx, 'organization.profile.updated', actor.user, context);
    });
  }
  async settings(actor: AuthContext, id: string, input: OrganizationSettings) {
    return this.db.transaction(async (tx) => {
      const { context } = await this.access(actor, id, tx, true);
      await this.repo.settings(context, input, tx);
      await appendOrganizationAudit(tx, 'organization.settings.updated', actor.user, context);
    });
  }
  async rotateCode(actor: AuthContext, id: string) {
    return this.db.transaction(async (tx) => {
      const { context } = await this.access(actor, id, tx, true);
      const code = newToken();
      await this.repo.code(context, tokenHash(code), actor.user.id, tx);
      await appendOrganizationAudit(tx, 'organization.code.rotated', actor.user, context);
      return { code };
    });
  }
  async revokeCode(actor: AuthContext, id: string) {
    return this.db.transaction(async (tx) => {
      const { context } = await this.access(actor, id, tx, true);
      await this.repo.revokeCode(context, tx);
      await appendOrganizationAudit(tx, 'organization.code.revoked', actor.user, context);
    });
  }
  /** Public-code flow obtains a tenant only after checking the code and organization settings. */
  async codeAccess(code: string, tx: PoolConnection): Promise<OrganizationAccess> {
    const hash = tokenHash(code);
    const publicId = await this.repo.codeOrganization(hash, tx);
    const row = publicId && (await this.repo.find(publicId, tx));
    if (!row || row.status !== 'ACTIVE' || !row.client_registration_enabled)
      throw new AppError(400, 'INVALID_ORGANIZATION_CODE', 'Code unavailable');
    const context = await resolveTenant({ userId: 'registration', level: 'organization' }, row.id, {
      canAccess: async () => true,
    });
    if (!(await this.repo.validCode(context, hash, tx)))
      throw new AppError(400, 'INVALID_ORGANIZATION_CODE', 'Code unavailable');
    return { context, row };
  }
  async archivedAccount(user: AuthContext['user'], tx: PoolConnection) {
    if (user.role !== 'ORG_DIRECTOR' && user.role !== 'ORG_EMPLOYEE') return false;
    const rows = await this.repo.own(
      user.id,
      user.role,
      await this.members.ids(user.id, user.role, tx),
      tx,
    );
    return rows.length > 0 && rows.every((row) => row.status === 'ARCHIVED');
  }
  async archive(
    actor: AuthContext,
    publicId: string,
    operation: 'ARCHIVE' | 'RESTORE',
    reason: string,
    billing: BillingAdministration,
    tickets: TicketsService,
    audience: (
      tenant: TenantContext,
      tx: PoolConnection,
    ) => Promise<{ id: string; role: 'ORG_EMPLOYEE' | 'CLIENT' }[]>,
  ) {
    const publish = await this.db.transaction(async (tx) => {
      const user = await this.auth.writable(actor, tx);
      this.auth.authorize({ ...actor, user }, 'platform.write', true);
      await billing.subscriptions.tariffs.lock(tx);
      const org = await this.billingTarget(publicId, tx);
      const id = String(org.id);
      if (operation === 'ARCHIVE' && org.status === 'ARCHIVED') return;
      if (operation === 'RESTORE' && org.status !== 'ARCHIVED') return;
      const tenant = await resolveTenant({ userId: user.id, level: 'platform-admin' }, id, {
        canAccess: async () => user.role === 'PLATFORM_ADMIN',
      });
      const now = new Date();
      let publish: (() => void) | undefined;
      let next = 'ARCHIVED';
      let remaining: number | null;
      let version: string | null;
      if (operation === 'ARCHIVE') {
        if (org.status === 'PENDING_CONFIRMATION')
          throw new AppError(409, 'ORGANIZATION_PENDING', 'Organization is awaiting activation');
        const period = await billing.freezeArchived(id, reason, user, tx, now);
        remaining = period?.remaining ?? null;
        version = period?.version ?? null;
        publish = await tickets.closeForArchive({ ...actor, user }, tenant, tx);
      } else {
        const [[previous]] = await tx.execute<RowDataPacket[]>(
          `SELECT h.subscription_remaining_seconds,h.tariff_version_id,s.snapshot_data
           FROM organization_archive_history h JOIN organization_archive_snapshots s ON s.archive_history_id=h.id
           WHERE h.organization_id=? AND h.action='ARCHIVED' ORDER BY h.id DESC LIMIT 1`,
          [id],
        );
        const snapshot =
          typeof previous?.snapshot_data === 'string'
            ? JSON.parse(previous.snapshot_data)
            : previous?.snapshot_data;
        if (!snapshot || !['ACTIVE', 'BLOCKED'].includes(snapshot.status))
          throw new AppError(409, 'ARCHIVE_SNAPSHOT_MISSING', 'Archive snapshot is unavailable');
        next = snapshot.status;
        remaining =
          previous!.subscription_remaining_seconds === null
            ? null
            : Number(previous!.subscription_remaining_seconds);
        version = previous!.tariff_version_id ?? null;
        await billing.resumeArchived(id, reason, user, tx, now);
      }
      await tx.execute('UPDATE organizations SET status=?,archived_at=? WHERE id=?', [
        next,
        operation === 'ARCHIVE' ? now : null,
        id,
      ]);
      const archived = operation === 'ARCHIVE';
      const [history] = await tx.execute<ResultSetHeader>(
        `INSERT INTO organization_archive_history(organization_id,action,reason,performed_by,performed_at,subscription_remaining_seconds,tariff_version_id)
         VALUES(?,?,?,?,?,?,?)`,
        [id, archived ? 'ARCHIVED' : 'RESTORED', reason, user.id, now, remaining, version],
      );
      if (archived)
        await tx.execute(
          'INSERT INTO organization_archive_snapshots(organization_id,archive_history_id,snapshot_data) VALUES(?,?,?)',
          [id, history.insertId, JSON.stringify({ status: org.status })],
        );
      await appendAdminAudit(
        tx,
        archived ? 'admin.organization.archived' : 'admin.organization.restored',
        user,
        { type: 'ORGANIZATION', id, organizationId: id },
        reason,
        { status: org.status },
        { status: next },
      );
      const notice = archived ? 'ORGANIZATION_ARCHIVED' : 'ORGANIZATION_RESTORED';
      const recipients = [
        { id: String(org.director_user_id), role: 'ORG_DIRECTOR' as const },
        ...(await audience(tenant, tx)),
      ];
      for (const recipient of recipients)
        await appendNotificationEvent(
          tx,
          'organization:archive:' + history.insertId + ':' + recipient.id,
          {
            kind: 'organization.archive',
            organizationId: id,
            actorId: user.id,
            recipientId: recipient.id,
            role: recipient.role,
            notice,
            details: org.name + ' · ' + now.toISOString() + ' · ' + reason,
          },
        );
      return publish;
    });
    publish?.();
  }
  async administer(
    actor: AuthContext,
    id: string,
    operation: 'BLOCK' | 'UNBLOCK' | 'RENAME',
    reason: string,
    name?: string,
  ) {
    return this.db.transaction(async (tx) => {
      const user = await this.auth.writable(actor, tx);
      this.auth.authorize({ ...actor, user }, 'platform.write', true);
      const row = await this.billingTarget(id, tx);
      if (row.status === 'ARCHIVED')
        throw new AppError(409, 'ORGANIZATION_ARCHIVED', 'Archived organization is read-only');
      const entity = { type: 'ORGANIZATION', id: String(row.id), organizationId: String(row.id) };
      if (operation === 'RENAME') {
        if (!name) throw new AppError(400, 'INVALID_INPUT', 'Name required');
        await tx.execute('UPDATE organizations SET name=? WHERE id=?', [name, row.id]);
        await appendAdminAudit(
          tx,
          'admin.organization.renamed',
          user,
          entity,
          reason,
          { name: row.name },
          { name },
        );
        return;
      }
      const state = operation === 'BLOCK' ? 'BLOCKED' : 'ACTIVE';
      if (row.status === state) return;
      if (row.status !== (operation === 'BLOCK' ? 'ACTIVE' : 'BLOCKED'))
        throw new AppError(
          409,
          'INVALID_ORGANIZATION_STATE',
          'Invalid organization state transition',
        );
      await tx.execute(
        'UPDATE organizations SET status=?,blocked_reason=?,blocked_by=?,blocked_at=IF(?,UTC_TIMESTAMP(3),NULL) WHERE id=?',
        [
          state,
          operation === 'BLOCK' ? reason : null,
          operation === 'BLOCK' ? user.id : null,
          operation === 'BLOCK',
          row.id,
        ],
      );
      await appendAdminAudit(
        tx,
        'admin.organization.' + operation.toLowerCase(),
        user,
        entity,
        reason,
        { status: row.status },
        { status: state },
      );
    });
  }

  async platformDetail(actor: AuthContext, id: string, reason: string) {
    this.auth.authorize(actor, 'platform.read');
    return this.db.transaction(async (tx) => {
      const row = await this.repo.find(id, tx);
      if (!row) throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
      await this.repo.platformReadAudit(row.id, actor.user, reason, tx);
      return {
        id: row.public_id,
        name: row.name,
        status: row.status,
        employeeLimit: Number(row.employee_limit || 0),
      };
    });
  }
  async internalAccess(id: string, tx: PoolConnection): Promise<OrganizationAccess> {
    const publicId = await this.repo.byInternal(id, tx);
    const row = publicId && (await this.repo.find(publicId, tx));
    if (!row || row.status !== 'ACTIVE')
      throw new AppError(400, 'INVALID_LINK', 'Organization unavailable');
    return {
      row,
      context: await resolveTenant({ userId: 'employee-activation', level: 'organization' }, id, {
        canAccess: async () => true,
      }),
    };
  }
  async createAfterPayment(reference: string) {
    return this.createConfirmed(reference, this.payments, false);
  }
  /** A persisted payment receipt locks the conditions already purchased. */
  async createFromPaidOrder(reference: string, provider: PaymentConfirmationProvider) {
    return this.createConfirmed(reference, provider, false, true);
  }
  /** Trusted pre-checkout trial entitlement; email activation starts the calendar month. */
  async createForTrial(reference: string, provider: PaymentConfirmationProvider) {
    return this.createConfirmed(reference, provider, true);
  }
  private async createConfirmed(
    reference: string,
    provider: PaymentConfirmationProvider | undefined,
    trial: boolean,
    paidOrder = false,
  ) {
    if (!provider)
      throw new AppError(
        403,
        'PAYMENT_CONFIRMATION_REQUIRED',
        'Trusted payment confirmation required',
      );
    const receipt = z
      .object({
        confirmationId: z.string().min(1).max(190),
        organizationName: z.string().trim().min(1).max(190),
        organizationInn: organizationInnSchema.optional(),
        directorEmail: emailSchema,
        employeeLimit: z.number().int().min(0).max(10000),
        tariffVersionId: z.uuid().optional(),
      })
      .strict()
      .parse(await provider.verify(reference));
    if (trial && !receipt.tariffVersionId)
      throw new AppError(400, 'TARIFF_REQUIRED', 'Trial version required');
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(trial ? { ...receipt, trial: true } : receipt))
      .digest('hex');
    return this.db.transaction(async (tx) => {
      await this.billing?.tariffs.lock(tx);
      const existing = await this.repo.receipt(
        receipt.confirmationId,
        fingerprint,
        receipt.employeeLimit,
        tx,
      );
      if (existing.payload_hash !== fingerprint)
        throw new AppError(409, 'CONFIRMATION_CONFLICT', 'Confirmation payload differs');
      if (existing.organization_id)
        return { id: await this.repo.byInternal(String(existing.organization_id), tx) };
      const publicId = randomUUID();
      await this.auth.provision(
        {
          flow: trial ? 'DIRECTOR_TRIAL' : 'DIRECTOR_PAYMENT',
          email: receipt.directorEmail,
          reference: receipt.confirmationId,
        },
        undefined,
        tx,
        {
          authorize: async (input) =>
            input.flow === (trial ? 'DIRECTOR_TRIAL' : 'DIRECTOR_PAYMENT') &&
            input.reference === receipt.confirmationId,
          attach: async (userId) => {
            const org = await this.repo.create(
              publicId,
              receipt.organizationName,
              userId,
              tx,
              receipt.organizationInn,
            );
            await this.repo.bindReceipt(receipt.confirmationId, org, tx);
            if (receipt.tariffVersionId)
              await (
                trial
                  ? this.billing?.prepareTrial.bind(this.billing)
                  : this.billing?.provisionPaid.bind(this.billing)
              )?.(
                org,
                receipt.tariffVersionId,
                receipt.confirmationId,
                receipt.employeeLimit,
                tx,
                paidOrder,
              );
            await this.members.createSeats(org, receipt.employeeLimit, tx);
            await this.seedCategories?.(org, tx);
            const context = await resolveTenant({ userId, level: 'organization' }, org, {
              canAccess: async () => true,
            });
            await appendOrganizationAudit(
              tx,
              'organization.created',
              { id: userId, role: 'ORG_DIRECTOR' },
              context,
            );
          },
        },
      );
      return { id: publicId };
    });
  }
}
