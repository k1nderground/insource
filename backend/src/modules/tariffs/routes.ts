import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  billingPageSchema,
  billingReason,
  tariffCreateSchema,
  tariffRevisionSchema,
  tariffScheduleSchema,
  tariffStateSchema,
  tariffTermsSchema,
} from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import type { TariffsService } from './service.js';
export async function registerTariffRoutes(app: FastifyInstance, s: TariffsService) {
  await app.register(
    async (a) => {
      a.addHook('onSend', async (_r, reply) => {
        reply.header('Cache-Control', 'no-store');
      });
      const http = identityHttp(s.auth),
        id = (p: unknown) => parse(z.object({ id: z.uuid() }), p).id;
      a.get('/', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return { tariffs: await s.list(undefined, p.page, p.pageSize) };
      });
      a.get('/admin', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return { tariffs: await s.list(await http.authenticated(req), p.page, p.pageSize) };
      });
      a.get('/scheduled', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return { changes: await s.schedules(await http.authenticated(req), p.page, p.pageSize) };
      });
      a.post('/scheduled/:id/cancel', async (req, reply) => {
        http.csrf(req);
        await s.cancelSchedule(
          await http.authenticated(req),
          parse(z.object({ id: z.string().regex(/^[1-9][0-9]*$/) }), req.params).id,
          parse(z.object({ reason: billingReason }).strict(), req.body).reason,
        );
        return reply.code(204).send();
      });
      a.patch('/scheduled/:id', async (req, reply) => {
        http.csrf(req);
        await s.editSchedule(
          await http.authenticated(req),
          parse(z.object({ id: z.string().regex(/^[1-9][0-9]*$/) }), req.params).id,
          parse(
            z
              .object({
                revision: z.number().int().positive(),
                at: z.iso.datetime(),
                terms: tariffTermsSchema.optional(),
                reason: billingReason,
              })
              .strict(),
            req.body,
          ),
        );
        return reply.code(204).send();
      });
      a.get('/:id', async (req) => ({ tariff: await s.detail(id(req.params)) }));
      a.get('/:id/versions', async (req) => {
        const p = parse(billingPageSchema, req.query);
        return s.versions(await http.authenticated(req), id(req.params), p.page, p.pageSize);
      });
      a.post('/', async (req, reply) => {
        http.csrf(req);
        return reply.code(201).send({
          tariff: await s.create(
            await http.authenticated(req),
            parse(tariffCreateSchema, req.body),
          ),
        });
      });
      a.post('/:id/versions', async (req) => {
        http.csrf(req);
        return {
          tariff: await s.revise(
            await http.authenticated(req),
            id(req.params),
            parse(tariffRevisionSchema, req.body),
          ),
        };
      });
      a.put('/:id/state', async (req) => {
        http.csrf(req);
        return {
          tariff: await s.state(
            await http.authenticated(req),
            id(req.params),
            parse(tariffStateSchema, req.body),
          ),
        };
      });
      a.post('/:id/scheduled', async (req) => {
        http.csrf(req);
        return s.schedule(
          await http.authenticated(req),
          id(req.params),
          parse(tariffScheduleSchema, req.body),
        );
      });
    },
    { prefix: '' },
  );
}
