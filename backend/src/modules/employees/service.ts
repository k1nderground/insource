import type { PoolConnection } from 'mysql2/promise';
import type { EmployeeView } from '@insource/shared';
import type { OrganizationsService } from '../organizations/index.js';
import type { AuthContext } from '../auth/index.js';
import type { TenantContext } from '../../tenancy/context.js';
import { AppError } from '../../errors.js';
import { newToken, tokenHash } from '../../security/tokens.js';
import { appendOrganizationAudit } from '../audit/index.js';
import { EmployeeRepository } from './repository.js';
export class EmployeesService {
  private readonly repo = new EmployeeRepository();
  constructor(private readonly organizations: OrganizationsService) {}
  usage = this.repo.usage.bind(this.repo);
  createSeats = this.repo.createSeats.bind(this.repo);
  member = this.repo.member.bind(this.repo);
  ids = this.repo.ids.bind(this.repo);
  async require(context: TenantContext, id: string, tx: PoolConnection) {
    const seat = await this.repo.find(context, id, tx);
    if (!seat) throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'Employee not found');
    return seat;
  }
  async assignee(context: TenantContext, seatId: string, tx: PoolConnection) {
    const seat = await this.require(context, seatId, tx);
    if (!seat.user_id || seat.employee_status !== 'ACTIVE')
      throw new AppError(409, 'ASSIGNEE_UNAVAILABLE', 'Active employee required');
    const user = await this.organizations.auth.users.byId(seat.user_id, tx);
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      user.role !== 'ORG_EMPLOYEE' ||
      !user.email_verified_at
    )
      throw new AppError(409, 'ASSIGNEE_UNAVAILABLE', 'Active employee required');
    return seat.user_id;
  }
  async archiveAudience(context: TenantContext, tx: PoolConnection) {
    return (await this.repo.list(context, tx))
      .filter((row) => row.employee_status === 'ACTIVE' || row.employee_status === 'DEACTIVATED')
      .map((row) => String(row.user_id));
  }
  async listWithin(context: TenantContext, tx: PoolConnection): Promise<EmployeeView[]> {
    const rows = await this.repo.list(context, tx);
    const summaries = await this.organizations.auth.users.summaries(
      rows.flatMap((r) => (r.user_id ? [r.user_id] : [])),
      tx,
    );
    return rows.map((row) => ({
      id: String(row.id),
      status: row.employee_status,
      user: row.user_id ? summaries.get(row.user_id) || null : null,
      categoryIds: [],
      recommendedIds: [],
    }));
  }
  async statisticsAudience(context: TenantContext, tx: PoolConnection) {
    const rows = await this.repo.list(context, tx);
    const users = await this.organizations.auth.users.summaries(
      rows.flatMap((row) => (row.user_id ? [String(row.user_id)] : [])),
      tx,
    );
    return rows.flatMap((row) => {
      const user = row.user_id && users.get(String(row.user_id));
      return user
        ? [
            {
              id: String(row.id),
              userId: String(row.user_id),
              name: [user.firstName, user.lastName].filter(Boolean).join(' ') || 'Сотрудник',
              active: row.employee_status === 'ACTIVE' && user.status === 'ACTIVE',
            },
          ]
        : [];
    });
  }

  async create(actor: AuthContext, org: string) {
    return this.organizations.db.transaction(async (tx) => {
      const { context, row } = await this.organizations.access(actor, org, tx, true);
      if (
        (await this.repo.reserved(context, tx)) >=
        (row.employee_limit === null ? Number.MAX_SAFE_INTEGER : Number(row.employee_limit || 0))
      )
        throw new AppError(409, 'EMPLOYEE_LIMIT', 'Employee limit reached');
      await this.repo.createSeats(row.id, 1, tx);
      await appendOrganizationAudit(tx, 'organization.employee.seat.created', actor.user, context);
    });
  }
  async invite(actor: AuthContext, org: string, id: string) {
    return this.organizations.db.transaction(async (tx) => {
      const { context } = await this.organizations.access(actor, org, tx, true);
      const seat = await this.require(context, id, tx);
      if (seat.employee_status !== 'PREACCOUNT' || seat.user_id)
        throw new AppError(409, 'SEAT_UNAVAILABLE', 'Seat already claimed');
      const token = newToken();
      await this.repo.invite(context, id, tokenHash(token), tx);
      await appendOrganizationAudit(tx, 'organization.employee.link.created', actor.user, context);
      const url = new URL('/join-employee', this.organizations.auth.config.AUTH_APP_URL);
      url.hash = `token=${token}`;
      return { url: url.toString() };
    });
  }
  async state(actor: AuthContext, org: string, id: string, active: boolean) {
    return this.organizations.db.transaction(async (tx) => {
      const { context, row } = await this.organizations.access(actor, org, tx, true);
      const seat = await this.require(context, id, tx);
      if (seat.employee_status === 'DELETED')
        throw new AppError(409, 'SEAT_UNAVAILABLE', 'Employee was deleted');
      if (seat.employee_status === (active ? 'ACTIVE' : 'DEACTIVATED')) return;
      if (active) {
        if (!seat.user_id)
          throw new AppError(409, 'ACTIVATION_REQUIRED', 'Employee activation required');
        const user = await this.organizations.auth.users.byId(seat.user_id, tx);
        if (!user?.email_verified_at || !['ACTIVE', 'BLOCKED'].includes(user.status))
          throw new AppError(409, 'ACTIVATION_REQUIRED', 'Employee activation required');
        if (
          (await this.repo.usage(row.id, tx)).active >=
          (row.employee_limit === null ? Number.MAX_SAFE_INTEGER : Number(row.employee_limit || 0))
        )
          throw new AppError(409, 'EMPLOYEE_LIMIT', 'Employee limit reached');
      }
      await this.repo.state(context, id, active, tx);
      await appendOrganizationAudit(tx, 'organization.employee.state.updated', actor.user, context);
    });
  }
  async claim(token: string, email: string, legalVersion?: string) {
    return this.organizations.db.transaction(async (tx) => {
      const initial = await this.repo.byToken(tokenHash(token), tx);
      if (!initial) throw new AppError(400, 'INVALID_LINK', 'Link unavailable');
      // Org ownership and state are checked before claiming the row under lock.
      const { context } = await this.organizations.internalAccess(
        String(initial.organization_id),
        tx,
      );
      const seat = await this.require(context, String(initial.id), tx);
      if (
        seat.invitation_hash !== tokenHash(token) ||
        seat.employee_status !== 'PREACCOUNT' ||
        seat.user_id ||
        !seat.invitation_expires_at ||
        seat.invitation_expires_at.getTime() <= Date.now()
      )
        throw new AppError(400, 'INVALID_LINK', 'Link unavailable');

      if (this.organizations.billing) {
        const policy = await this.organizations.billing.require(
          String(initial.organization_id),
          'settings',
          tx,
        );
        const usage = await this.repo.usage(String(initial.organization_id), tx);
        if (policy.employeeLimit !== null && usage.active >= policy.employeeLimit)
          throw new AppError(409, 'EMPLOYEE_LIMIT', 'Employee limit reached');
      }
      await this.organizations.auth.provision(
        {
          flow: 'EMPLOYEE_ORGANIZATION',
          email,
          organizationId: String(initial.organization_id),
          reference: tokenHash(token),
        },
        undefined,
        tx,
        {
          authorize: async () => true,
          attach: async (user) => {
            if (legalVersion)
              await this.organizations.auth.recordRegistrationAcceptance(user, legalVersion, tx);
            return this.repo.claim(context, String(seat.id), user, email, tx);
          },
        },
      );
    });
  }
  async verified(user: string, tx: PoolConnection) {
    const org = await this.repo.organizationForUser(user, tx);
    if (org && this.organizations.billing) {
      await this.organizations.internalAccess(org, tx);
      const policy = await this.organizations.billing.require(org, 'settings', tx);
      if (
        policy.employeeLimit !== null &&
        (await this.repo.usage(org, tx)).active >= policy.employeeLimit
      )
        throw new AppError(409, 'EMPLOYEE_LIMIT', 'Employee limit reached');
    }
    await this.repo.verify(user, tx);
  }
}
