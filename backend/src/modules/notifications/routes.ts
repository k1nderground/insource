import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { notificationQuerySchema } from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import type { NotificationsService } from './service.js';
export async function registerNotificationRoutes(
  app: FastifyInstance,
  service: NotificationsService,
) {
  const http = identityHttp(service.auth);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/', async (req) =>
    service.list(await http.authenticated(req), parse(notificationQuerySchema, req.query)),
  );
  app.get('/count', async (req) => {
    parse(z.object({}).strict(), req.query);
    return service.count(await http.authenticated(req));
  });
  app.post('/read-all', async (req, reply) => {
    http.csrf(req);
    parse(z.object({}).strict(), req.body ?? {});
    parse(z.object({}).strict(), req.query);
    await service.mutate(await http.authenticated(req), 'read-all');
    return reply.code(204).send();
  });
  for (const action of ['read', 'hide'] as const)
    app.post(`/:id/${action}`, async (req, reply) => {
      http.csrf(req);
      parse(z.object({}).strict(), req.body ?? {});
      parse(z.object({}).strict(), req.query);
      await service.mutate(
        await http.authenticated(req),
        action,
        parse(z.object({ id: z.uuid() }), req.params).id,
      );
      return reply.code(204).send();
    });
}
