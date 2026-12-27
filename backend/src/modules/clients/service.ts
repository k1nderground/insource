import type { TenantContext } from '../../tenancy/context.js';
import type { PoolConnection } from 'mysql2/promise';
import type { z } from 'zod';
import type { clientRegistrationSchema, ClientConnectionView } from '@insource/shared';
import type { OrganizationsService } from '../organizations/index.js';
import type { AuthContext } from '../auth/index.js';
import { AppError } from '../../errors.js';
import { appendOrganizationAudit } from '../audit/index.js';
import { ClientRepository } from './repository.js';
export class ClientsService {
  onConnected?: (client: string, org: string, tx: PoolConnection) => Promise<void>;
  private readonly repo = new ClientRepository();
  constructor(private readonly organizations: OrganizationsService) {}
  connectedUsers = this.repo.connectedUsers.bind(this.repo);
  member = this.repo.member.bind(this.repo);
  ids = this.repo.ids.bind(this.repo);
  private async transaction<T>(run: (tx: PoolConnection) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++)
      try {
        return await this.organizations.db.transaction(run);
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_LOCK_DEADLOCK' && attempt < 2) continue;
        throw error;
      }
  }
  async register(input: z.infer<typeof clientRegistrationSchema>) {
    // Validate code under the organization lock before creating any account.
    return this.transaction(async (tx) => {
      const { context, row } = await this.organizations.codeAccess(input.code, tx);
      await this.organizations.auth.provision(
        {
          flow: 'CLIENT_ORGANIZATION',
          email: input.email,
          firstName: input.firstName,
          lastName: input.lastName,
          companyName: input.companyName,
          ...(input.phone ? { phone: input.phone } : {}),
          organizationId: row.id,
          reference: 'organization-code',
        },
        input.password,
        tx,
        {
          authorize: async () => true,
          attach: async (user) => {
            await this.organizations.auth.recordRegistrationAcceptance(
              user,
              input.legalAcceptance.version,
              tx,
            );
            const state = await this.repo.connect(
              context,
              user,
              row.client_connection_mode === 'APPROVAL',
              tx,
            );
            if (state === 'CONNECTED') await this.onConnected?.(user, row.id, tx);
          },
        },
      );
    });
  }
  async connect(actor: AuthContext, code: string) {
    this.organizations.auth.authorize(actor, 'organizations.connect', true);
    return this.transaction(async (tx) => {
      const user = await this.organizations.auth.writable(actor, tx);
      if (user.role !== 'CLIENT') throw new AppError(403, 'FORBIDDEN', 'Client required');
      const { context, row } = await this.organizations.codeAccess(code, tx);
      const status = await this.repo.connect(
        context,
        user.id,
        row.client_connection_mode === 'APPROVAL',
        tx,
      );
      if (status === 'CONNECTED') await this.onConnected?.(user.id, row.id, tx);
      await appendOrganizationAudit(tx, 'organization.client.connected', user, context);
      return { status };
    });
  }
  async connections(actor: AuthContext) {
    this.organizations.auth.authorize(actor, 'organizations.connect');
    return this.transaction(async (tx) => {
      const rows = await this.repo.own(actor.user.id, tx);
      const organizations = await this.organizations.connectionSummaries(
        rows.map((r) => String(r.organization_id)),
        tx,
      );
      return rows.flatMap((r) => {
        const org = organizations.find((o) => String(o.id) === String(r.organization_id))!;
        return org.status === 'ARCHIVED'
          ? []
          : [
              {
                organization: { id: org.public_id, name: org.name, status: org.status },
                status: r.connection_status,
              },
            ];
      });
    });
  }
  async archiveAudience(context: TenantContext, tx: PoolConnection) {
    return (await this.repo.list(context, tx))
      .filter((row) => row.connection_status === 'CONNECTED')
      .map((row) => String(row.client_user_id));
  }
  async list(actor: AuthContext, org: string): Promise<ClientConnectionView[]> {
    return this.transaction(async (tx) => {
      const { context } = await this.organizations.managedAccess(actor, org, tx);
      const rows = await this.repo.list(context, tx);
      const summaries = await this.organizations.auth.users.summaries(
        rows.map((r) => String(r.client_user_id)),
        tx,
      );
      return rows.map((r) => ({
        id: String(r.id),
        status: r.connection_status,
        user: summaries.get(String(r.client_user_id))!,
      }));
    });
  }
  async approve(actor: AuthContext, org: string, id: string, approved: boolean) {
    return this.transaction(async (tx) => {
      const { context } = await this.organizations.access(actor, org, tx, true);
      const user = await this.repo.pending(context, id, approved, tx, actor.user.id);
      if (!user) throw new AppError(404, 'CONNECTION_NOT_FOUND', 'Pending connection not found');
      if (approved) await this.onConnected?.(user, context.organizationId, tx);
      await appendOrganizationAudit(tx, 'organization.client.reviewed', actor.user, context);
    });
  }
}
