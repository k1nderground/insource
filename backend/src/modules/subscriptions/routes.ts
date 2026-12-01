import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { billingPageSchema, billingReason, capabilitySchema } from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
export async function registerSubscriptionRoutes(app: FastifyInstance, r: OrganizationRuntime) {
  await app.register(
    async (a) => {
      const s = r.subscriptions,
        admin = r.billingAdmin,
        http = identityHttp(s.auth),
        params = z.object({ org: z.uuid() }),
        org = (v: unknown) => parse(params, v).org;
      a.addHook('onSend', async (_req, reply) => {
        reply.header('Cache-Control', 'no-store');
      });
      a.get('/organizations/:org', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return s.dashboard(
          await http.authenticated(req),
          org(req.params),
          false,
          p.page,
          p.pageSize,
        );
      });
      a.post('/organizations/:org/change', async (req) => {
        http.csrf(req);
        return s.schedule(
          await http.authenticated(req),
          org(req.params),
          parse(z.object({ versionId: z.uuid() }).strict(), req.body).versionId,
        );
      });
      a.post('/organizations/:org/change/cancel', async (req, reply) => {
        http.csrf(req);
        parse(z.object({}).strict(), req.body);
        await s.cancelChange(await http.authenticated(req), org(req.params));
        return reply.code(204).send();
      });
      a.get('/admin/organizations', async (req) => {
        const p = parse(billingPageSchema, req.query);
        const actor = await http.authenticated(req);
        return s.db.transaction(async (tx) => {
          await s.tariffs.admin(actor, tx);
          return {
            organizations: await s.organizations.billingOrganizations(tx, p.page, p.pageSize),
          };
        });
      });
      a.get('/admin/organizations/:org', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return s.dashboard(
          await http.authenticated(req),
          org(req.params),
          true,
          p.page,
          p.pageSize,
        );
      });
      a.post('/admin/organizations/:org/adjust', async (req, reply) => {
        http.csrf(req);
        const input = parse(
          z
            .object({
              operationId: z.uuid(),
              days: z.number().int().positive().optional(),
              endsAt: z.iso.datetime().optional(),
              reason: billingReason,
            })
            .strict()
            .refine((v) => !!v.days !== !!v.endsAt, 'Choose days or end'),
          req.body,
        );
        await admin.adjust(await http.authenticated(req), org(req.params), input);
        return reply.code(204).send();
      });
      a.get('/admin/pauses', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return { pauses: await admin.pauses(await http.authenticated(req), p.page, p.pageSize) };
      });
      a.post('/admin/pauses', async (req) => {
        http.csrf(req);
        const input = parse(
          z
            .object({
              scope: z.enum(['GLOBAL', 'SELECTED_ORGANIZATIONS']),
              organizationIds: z.array(z.uuid()).max(100).default([]),
              reason: billingReason,
            })
            .strict()
            .refine(
              (v) =>
                v.scope === 'GLOBAL'
                  ? v.organizationIds.length === 0
                  : v.organizationIds.length > 0,
              'Scope mismatch',
            ),
          req.body,
        );
        return admin.pause(await http.authenticated(req), input);
      });
      a.post('/admin/pauses/:id/resume', async (req, reply) => {
        http.csrf(req);
        await admin.resume(
          await http.authenticated(req),
          parse(z.object({ id: z.uuid() }), req.params).id,
          parse(z.object({ reason: billingReason }).strict(), req.body).reason,
        );
        return reply.code(204).send();
      });
      a.get('/admin/pauses/:id/history', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return {
          history: await admin.pauseHistory(
            await http.authenticated(req),
            parse(z.object({ id: z.uuid() }), req.params).id,
            p.page,
            p.pageSize,
          ),
        };
      });
      a.post('/admin/capabilities', async (req, reply) => {
        http.csrf(req);
        const input = parse(
          z
            .object({
              organizationIds: z
                .array(z.uuid())
                .min(1)
                .max(100)
                .refine((v) => new Set(v).size === v.length),
              capability: capabilitySchema,
            })
            .strict(),
          req.body,
        );
        return reply.code(201).send({
          grants: await admin.grantBatch(
            await http.authenticated(req),
            input.organizationIds,
            input.capability,
          ),
        });
      });
      a.post('/admin/organizations/:org/capabilities', async (req, reply) => {
        http.csrf(req);
        return reply
          .code(201)
          .send(
            await admin.capability(
              await http.authenticated(req),
              org(req.params),
              parse(capabilitySchema, req.body),
            ),
          );
      });
      a.patch('/admin/organizations/:org/capabilities/:id', async (req, reply) => {
        http.csrf(req);
        const p = parse(params.extend({ id: z.uuid() }), req.params);
        await admin.updateCapability(
          await http.authenticated(req),
          p.org,
          p.id,
          parse(
            z
              .object({
                revision: z.number().int().positive(),
                endsAt: z.iso.datetime().optional(),
                revoke: z.literal(true).optional(),
                reason: billingReason,
              })
              .strict()
              .refine((v) => !!v.endsAt !== !!v.revoke, 'Choose end or revocation'),
            req.body,
          ),
        );
        return reply.code(204).send();
      });
    },
    { prefix: '' },
  );
}
