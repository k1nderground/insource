import { z } from 'zod';
import {
  CHAT_LIMITS,
  LOGIN_FAILURE_LIMIT,
  PASSWORD_MIN_LENGTH,
  emailSchema,
  roles,
} from '@insource/shared';
import type { RowDataPacket } from 'mysql2/promise';
import type { BackendModule } from '../contracts.js';
import { identityHttp, parse, type AuthContext } from '../auth/index.js';
import { appendAdminAudit } from '../audit/index.js';
import { AppError } from '../../errors.js';
import { AdminReadModel, directories } from './read-model.js';
import { AdminSettings } from './settings.js';

const reason = z.string().trim().min(10).max(1000);
const dates = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }).strict();
const range = (q: { from?: string; to?: string }) => !q.from || !q.to || q.from <= q.to;
const list = dates
  .extend({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(25),
    search: z.string().trim().max(120).optional(),
    sort: z.enum(['newest', 'oldest', 'name']).default('newest'),
    status: z.string().trim().max(40).optional(),
    role: z.enum(roles).optional(),
    actor: z.uuid().optional(),
    organizationId: z.uuid().optional(),
    action: z.string().trim().max(120).optional(),
    entity: z.string().trim().max(80).optional(),
  })
  .refine(range);
const uuid = z.object({ id: z.uuid() });
const template = z
  .object({ name: z.string().trim().min(1).max(120), active: z.boolean(), reason })
  .strict();
const missing = () => new AppError(404, 'NOT_FOUND', 'Record not found');
const dateOnly = (d: Date) => d.toISOString().slice(0, 10);

export const administrationModule: BackendModule = {
  name: 'admin',
  async register(app, context) {
    const { identity: auth, organizations: runtime } = context;
    if (!auth || !runtime) return;
    const db = runtime.organizations.db,
      read = new AdminReadModel(db),
      settings = new AdminSettings(db, auth);
    const http = identityHttp(auth);
    const requireFinance = (actor: AuthContext) => {
      if (actor.user.role !== 'PLATFORM_ADMIN')
        throw new AppError(403, 'FORBIDDEN', 'Finance requires a platform administrator');
    };
    app.addHook('onSend', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
    });
    app.get('/branding', async () => ({ name: (await settings.branding()).name }));
    await app.register(async (secured) => {
      const actors = new WeakMap<object, AuthContext>();
      secured.addHook('preHandler', async (req) => {
        const actor = await http.authenticated(req);
        if (actor.user.must_reset_password)
          throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change password first');
        auth.authorize(actor, 'platform.read');
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
          http.csrf(req);
          auth.authorize(actor, 'platform.write', true);
        }
        actors.set(req, actor);
      });
      const actor = (req: object) => actors.get(req)!;
      secured.get('/dashboard', async (req) => {
        const q = parse(dates.refine(range), req.query);
        const now = new Date(),
          past = new Date(now.getTime() - 29 * 86400000);
        const from = q.from ?? dateOnly(past),
          to = q.to ?? dateOnly(now);
        if (from > to) throw new AppError(400, 'INVALID_INPUT', 'Invalid date interval');
        return read.dashboard(from, to, actor(req).user.role === 'PLATFORM_ADMIN');
      });
      for (const directory of Object.keys(directories) as (keyof typeof directories)[]) {
        secured.get('/' + directory, async (req) => {
          if (directory === 'finance') requireFinance(actor(req));
          return read.list(
            directory,
            parse(list, req.query),
            actor(req).user.role === 'PLATFORM_ADMIN',
          );
        });
      }
      const details = {
        organizations: {
          table: 'organizations',
          key: 'public_id',
          entity: 'ORGANIZATION',
          get: (id: string) => read.organizationDetail(id),
        },
        users: {
          table: 'users',
          key: 'public_id',
          entity: 'USER',
          get: (id: string) => read.userDetail(id),
        },
        finance: {
          table: 'payments',
          key: 'order_id',
          entity: 'PAYMENT',
          get: (id: string) => read.financeDetail(id),
        },
      } as const;
      for (const kind of Object.keys(details) as (keyof typeof details)[]) {
        secured.get('/' + kind + '/:id', async (req) => {
          const principal = actor(req);
          if (kind === 'finance') requireFinance(principal);
          const { id } = parse(uuid, req.params);
          const { platformReason } = parse(
            z.object({ platformReason: reason }).strict(),
            req.query,
          );
          const detail = details[kind];
          await db.transaction(async (tx) => {
            const [[row]] = await tx.execute<RowDataPacket[]>(
              `SELECT id FROM ${detail.table} WHERE ${detail.key}=?`,
              [id],
            );
            if (!row && kind !== 'finance') throw missing();
            await appendAdminAudit(
              tx,
              'admin.' + kind + '.viewed',
              principal.user,
              { type: detail.entity, id: row?.id ?? null },
              platformReason,
            );
          });
          const record = await detail.get(id);
          if (!record) throw missing();
          return record;
        });
      }
      secured.get('/audit/:id', async (req) => {
        const { id } = parse(z.object({ id: z.string().regex(/^[1-9]\d{0,19}$/) }), req.params);
        const [[row]] = await db.pool.execute<RowDataPacket[]>(
          `SELECT a.id,a.action_key action,a.entity_type entity,a.result status,a.created_at createdAt,
           a.reason,a.actor_role_snapshot role,u.public_id actorId,u.first_name actorName,a.old_values,a.new_values
           FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.id=?`,
          [id],
        );
        if (!row) throw missing();
        if (
          ['PAYMENT', 'REFUND'].includes(row.entity) ||
          String(row.action).startsWith('admin.finance.')
        )
          requireFinance(actor(req));
        const projection = (value: unknown) => {
          const data: unknown = typeof value === 'string' ? JSON.parse(value) : value;
          if (!data || typeof data !== 'object') return null;
          const safe = Object.fromEntries(
            Object.entries(data).filter(
              ([key, item]) =>
                [
                  'status',
                  'active',
                  'name',
                  'endsAt',
                  'startsAt',
                  'remainingSeconds',
                  'operationId',
                ].includes(key) && ['string', 'number', 'boolean'].includes(typeof item),
            ),
          );
          return Object.keys(safe).length ? JSON.stringify(safe) : null;
        };
        const { old_values, new_values, ...summary } = row;
        return { ...summary, before: projection(old_values), after: projection(new_values) };
      });
      secured.post('/support', async (req, reply) => {
        const input = parse(z.object({ email: emailSchema, reason }).strict(), req.body);
        return reply
          .code(201)
          .send(await auth.createSupportAccount(actor(req), input.email, input.reason));
      });
      secured.post('/users/:id/actions', async (req, reply) => {
        const { id } = parse(uuid, req.params);
        const input = parse(
          z
            .object({
              operation: z.enum([
                'BLOCK',
                'UNBLOCK',
                'DELETE',
                'REVOKE_SESSIONS',
                'RESET_PASSWORD',
              ]),
              reason,
            })
            .strict(),
          req.body,
        );
        await auth.administerAccount(actor(req), id, input.operation, input.reason, req.ip);
        return reply.code(204).send();
      });
      secured.post('/organizations/:id/actions', async (req, reply) => {
        const { id } = parse(uuid, req.params);
        const input = parse(
          z.discriminatedUnion('operation', [
            z
              .object({
                operation: z.literal('RENAME'),
                reason,
                name: z.string().trim().min(1).max(190),
              })
              .strict(),
            z
              .object({ operation: z.enum(['BLOCK', 'UNBLOCK', 'ARCHIVE', 'RESTORE']), reason })
              .strict(),
          ]),
          req.body,
        );
        if (input.operation === 'ARCHIVE' || input.operation === 'RESTORE') {
          if (!context.tickets)
            throw new AppError(503, 'TICKETS_UNAVAILABLE', 'Tickets unavailable');
          await runtime.organizations.archive(
            actor(req),
            id,
            input.operation,
            input.reason,
            runtime.billingAdmin,
            context.tickets,
            async (tenant, tx) => {
              const [employees, clients] = await Promise.all([
                runtime.employees.archiveAudience(tenant, tx),
                runtime.clients.archiveAudience(tenant, tx),
              ]);
              return [
                ...employees.map((id) => ({ id, role: 'ORG_EMPLOYEE' as const })),
                ...clients.map((id) => ({ id, role: 'CLIENT' as const })),
              ];
            },
          );
          return reply.code(204).send();
        }
        await runtime.organizations.administer(
          actor(req),
          id,
          input.operation,
          input.reason,
          'name' in input ? input.name : undefined,
        );
        return reply.code(204).send();
      });
      secured.get('/settings', async () => ({
        branding: await settings.branding(),
        sessionLifetime: null,
        minimumPasswordLength: PASSWORD_MIN_LENGTH,
        loginFailureLimit: LOGIN_FAILURE_LIMIT,
        systemEmail: auth.config.SMTP_FROM,
        fileSize: Math.min(CHAT_LIMITS.fileBytes, auth.config.STORAGE_MAX_BYTES),
        formats: CHAT_LIMITS.mime.filter((mime) => auth.config.STORAGE_ALLOWED_MIME.includes(mime)),
        messageBytes: CHAT_LIMITS.messageBytes,
        filesPerMessage: CHAT_LIMITS.files,
        attachmentQuota: null,
      }));
      secured.patch('/settings/platform-name', async (req, reply) => {
        const input = parse(
          z
            .object({
              name: z.string().trim().min(1).max(100),
              revision: z.number().int().positive(),
              reason,
            })
            .strict(),
          req.body,
        );
        await settings.rename(actor(req), input.name, input.revision, input.reason);
        return reply.code(204).send();
      });
      secured.get('/category-templates', async () => ({ items: await settings.templates() }));
      secured.post('/category-templates', async (req, reply) => {
        await settings.template(actor(req), parse(template, req.body));
        return reply.code(204).send();
      });
      secured.patch('/category-templates/:id', async (req, reply) => {
        const { id } = parse(uuid, req.params);
        await settings.template(actor(req), {
          ...parse(template.extend({ revision: z.number().int().positive() }), req.body),
          id,
        });
        return reply.code(204).send();
      });
      secured.get('/diagnostics', async (req) => {
        const admin = actor(req).user.role === 'PLATFORM_ADMIN';
        const health = context.health;
        const [mysql, redis] = await Promise.allSettled([
          health?.mysql() ?? Promise.reject(),
          health?.redis() ?? Promise.reject(),
        ]);
        const details = mysql.status === 'fulfilled' ? await read.diagnostics() : null;
        const [worker, storage, queue] = await Promise.all([
          health?.worker?.().catch(() => undefined),
          health?.storage?.().catch(() => undefined),
          health?.queue?.().catch(() => undefined),
        ]);
        return {
          backend: 'up',
          mysql: mysql.status === 'fulfilled' ? 'up' : 'unavailable',
          redis: redis.status === 'fulfilled' ? 'up' : 'unavailable',
          worker: worker ? 'up' : 'unknown',
          storage: storage ? 'up' : 'unknown',
          queue: queue && Object.entries(queue).map(([status, count]) => ({ status, count })),
          mail: details?.mail,
          notifications: details?.notifications,
          ...(admin ? { payments: details?.payments, livePaymentsEnabled: false } : {}),
        };
      });
    });
  },
};
