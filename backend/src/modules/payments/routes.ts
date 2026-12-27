import { LocalSimulationProvider } from './simulation.js';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  billingReason,
  emailSchema,
  organizationInnSchema,
  registrationAcceptanceSchema,
} from '@insource/shared';
import type { Config } from '../../config.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
import { AppError } from '../../errors.js';
import { MailService } from '../../mail/service.js';
import { identityHttp, parse } from '../auth/index.js';
import { checkoutQuote } from './runtime.js';
import type { PaymentsService } from './service.js';

const ttl = () => new Date(Date.now() + 7 * 86400000);
const proof = z.object({ id: z.uuid(), token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

export async function registerPaymentRoutes(
  app: FastifyInstance,
  config: Config,
  r: OrganizationRuntime,
  payments: PaymentsService,
) {
  await app.register(
    async (a) => {
      const { db, auth } = r.organizations;
      const http = identityHttp(auth);
      const mail = new MailService(config);
      a.get('/availability', async () => ({
        mode: payments.provider.code === 'local-simulation' ? 'simulation' : 'demo',
      }));
      const simulation =
        payments.provider instanceof LocalSimulationProvider ? payments.provider : undefined;
      if (simulation) {
        const input = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
          id = z.object({ id: z.uuid() });
        a.post('/simulation/:id/preview', async (req) =>
          simulation.preview(parse(id, req.params).id, parse(input, req.body).token),
        );
        a.post('/simulation/:id/pay', async (req) => {
          const origin = req.headers.origin;
          if (
            typeof origin !== 'string' ||
            ![simulation.url.origin, new URL(config.AUTH_APP_URL).origin].includes(origin) ||
            req.headers['sec-fetch-site'] === 'cross-site'
          )
            throw new AppError(403, 'FORBIDDEN', 'Invalid simulation origin');
          const order = await simulation.confirm(
            parse(id, req.params).id,
            parse(input, req.body).token,
          );
          try {
            await payments.reconcile(order);
          } catch {
            req.log.warn(
              { component: 'payment-simulation' },
              'Payment application deferred to reconciliation',
            );
          }
          return { status: 'SUCCEEDED', simulated: true };
        });
      }
      a.addHook('onSend', async (_req, reply) => {
        reply.header('Cache-Control', 'no-store');
      });
      a.post(
        '/provision',
        { config: { rateLimit: { max: 5, timeWindow: '5 minutes' } } },
        async (req, reply) => {
          http.csrf(req);
          const input = parse(
            z
              .object({
                operationId: z.uuid(),
                tariffId: z.uuid(),
                email: emailSchema,
                name: z.string().trim().min(1).max(190),
                inn: organizationInnSchema,
                legalAcceptance: registrationAcceptanceSchema,
                phone: z
                  .string()
                  .trim()
                  .regex(/^\+?[\d\s().-]{5,32}$/)
                  .optional(),
                seats: z.number().int().min(0).max(10000),
              })
              .strict(),
            req.body,
          );
          await db.transaction(async (tx) => {
            await r.tariffs.applyDue(tx, new Date());
            const tariff = await r.tariffs.current(input.tariffId, tx);
            if (tariff.status !== 'PUBLISHED')
              throw new AppError(404, 'TARIFF_NOT_FOUND', 'Tariff not found');
            if (await auth.users.byEmail(input.email, tx)) return;
            const terms = checkoutQuote(r.tariffs, tariff, input.seats);
            const order = await payments.createOrder(
              tx,
              {
                purpose: 'PROVISION',
                email: input.email,
                name: input.name,
                inn: input.inn,
                legalVersion: input.legalAcceptance.version,
                phone: input.phone ?? null,
              },
              input.operationId,
              input,
              terms,
              ttl(),
            );
            const token = randomBytes(32).toString('base64url');
            if (await payments.issueEmailToken(tx, order.id, token))
              await mail.enqueueCheckout(tx, input.email, order.id, token);
          });
          return reply.code(204).send();
        },
      );
      a.post(
        '/provision/resend',
        {
          config: { rateLimit: { max: 5, timeWindow: '5 minutes' } },
        },
        async (req, reply) => {
          http.csrf(req);
          const { email } = parse(z.object({ email: emailSchema }).strict(), req.body);
          await db.transaction(async (tx) => {
            const token = randomBytes(32).toString('base64url');
            const order = await payments.rotateEmailToken(tx, email, token);
            if (order) await mail.enqueueCheckout(tx, email, order, token);
          });
          return reply.code(204).send();
        },
      );
      a.post('/guest/status', async (req) => {
        const input = parse(proof, req.body);
        return payments.guest(input.id, input.token);
      });
      a.post('/guest/start', async (req) => {
        http.csrf(req);
        const input = parse(proof, req.body);
        await payments.guest(input.id, input.token, true);
        return payments.start(input.id);
      });
      a.post('/organizations/:org/orders', async (req) => {
        http.csrf(req);
        const actor = await http.authenticated(req);
        const { org } = parse(z.object({ org: z.uuid() }), req.params);
        const input = parse(
          z.object({ purpose: z.enum(['RENEWAL', 'CHANGE']), operationId: z.uuid() }).strict(),
          req.body,
        );
        const quote = await db.transaction(async (tx) => {
          const result = await r.subscriptions.checkoutTerms(actor, org, input.purpose, tx);
          const order = await payments.createOrder(
            tx,
            {
              purpose: input.purpose,
              organizationId: String(result.org.id),
              userId: result.user.id,
              changeReference: result.changeReference,
            },
            input.operationId,
            { ...input, org },
            checkoutQuote(r.tariffs, result.version),
            ttl(),
          );
          return { order, organization: String(result.org.id) };
        });
        return payments.directorOrder(quote.order.id, quote.organization);
      });
      a.post('/organizations/:org/orders/:id/start', async (req) => {
        http.csrf(req);
        const actor = await http.authenticated(req);
        const { org, id } = parse(z.object({ org: z.uuid(), id: z.uuid() }), req.params);
        const internal = await db.transaction(async (tx) => {
          const user = await auth.writable(actor, tx);
          const record = await r.organizations.billingTarget(org, tx);
          if (
            user.role !== 'ORG_DIRECTOR' ||
            user.id !== String(record.director_user_id) ||
            record.status !== 'ACTIVE'
          )
            throw new AppError(404, 'ORDER_NOT_FOUND', 'Payment order not found');
          return String(record.id);
        });
        await payments.directorOrder(id, internal);
        return payments.start(id);
      });
      a.get('/organizations/:org/history', async (req) => {
        const actor = await http.authenticated(req);
        const { org } = parse(z.object({ org: z.uuid() }), req.params);
        const { page } = parse(
          z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).strict(),
          req.query,
        );
        const id = await db.transaction(async (tx) => {
          const target = await r.organizations.billingTarget(org, tx);
          if (
            actor.user.role !== 'ORG_DIRECTOR' ||
            actor.user.id !== String(target.director_user_id)
          )
            throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
          return String(target.id);
        });
        return payments.history(id, (page - 1) * 20);
      });
      a.post('/admin/:id/refunds', async (req, reply) => {
        http.csrf(req);
        const actor = await http.authenticated(req);
        const { id } = parse(z.object({ id: z.uuid() }), req.params);
        const input = parse(
          z.object({ operationId: z.uuid(), reason: billingReason }).strict(),
          req.body,
        );
        const command = await db.transaction(async (tx) => {
          const current = await r.tariffs.admin(actor, tx, true);
          const command = await payments.refund(
            tx,
            id,
            current.user.id,
            input.operationId,
            input.reason,
          );
          if (command)
            await payments.refundAudit(tx, id, current.user, input.reason, input.operationId);
          return command;
        });
        if (command) await payments.sendRefund(command);
        else await payments.refreshRefund(input.operationId);
        return reply.code(204).send();
      });
      a.post('/admin/:id/retry', async (req, reply) => {
        http.csrf(req);
        const actor = await http.authenticated(req);
        const { id } = parse(z.object({ id: z.uuid() }), req.params);
        const { reason } = parse(z.object({ reason: billingReason }).strict(), req.body);
        await db.transaction(async (tx) => {
          const current = await r.tariffs.admin(actor, tx, true);
          await payments.requestReplay(tx, id, current.user, reason);
        });
        return reply.code(204).send();
      });
      if (!simulation)
        a.post('/webhook/tbank', { bodyLimit: 8192 }, async (req, reply) => {
          await payments.receiveWebhook(req.body);
          return reply.type('text/plain').send('OK');
        });
    },
    { prefix: '/api/v1/payments' },
  );
}
