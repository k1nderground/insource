import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ticketActionNames,
  ticketActionSchema,
  ticketCreateSchema,
  ticketPatchSchema,
  ticketQuerySchema,
} from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import type { TicketsService } from './service.js';
const idParams = z.object({ id: z.uuid() });
const scopeSchema = z
  .object({
    organizationId: z.uuid().optional(),
    platformReason: z.string().trim().min(10).max(1000).optional(),
  })
  .strict();
const historyQuery = scopeSchema.extend({
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export async function registerTicketRoutes(app: FastifyInstance, service: TicketsService) {
  const http = identityHttp(service.runtime.organizations.auth);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/', async (req) =>
    service.list(await http.authenticated(req), parse(ticketQuerySchema, req.query)),
  );
  app.post('/', async (req, reply) => {
    http.csrf(req);
    const ticket = await service.create(
      await http.authenticated(req),
      parse(ticketCreateSchema, req.body),
    );
    return reply.code(201).send({ ticket });
  });
  app.get('/:id', async (req) => ({
    ticket: await service.get(
      await http.authenticated(req),
      parse(idParams, req.params).id,
      parse(scopeSchema, req.query),
    ),
  }));
  app.patch('/:id', async (req) => {
    http.csrf(req);
    return {
      ticket: await service.patch(
        await http.authenticated(req),
        parse(idParams, req.params).id,
        parse(scopeSchema, req.query),
        parse(ticketPatchSchema, req.body),
      ),
    };
  });
  app.get('/:id/history', async (req) => {
    const query = parse(historyQuery, req.query);
    return service.history(
      await http.authenticated(req),
      parse(idParams, req.params).id,
      query,
      query.page,
      query.pageSize,
    );
  });
  app.get('/:id/employees', async (req) =>
    service.choices(
      await http.authenticated(req),
      parse(idParams, req.params).id,
      parse(scopeSchema, req.query),
    ),
  );
  app.post('/:id/actions/:action', async (req) => {
    http.csrf(req);
    const params = parse(idParams.extend({ action: z.enum(ticketActionNames) }), req.params);
    return {
      ticket: await service.action(
        await http.authenticated(req),
        params.id,
        parse(scopeSchema, req.query),
        params.action,
        parse(ticketActionSchema, req.body),
      ),
    };
  });
}
