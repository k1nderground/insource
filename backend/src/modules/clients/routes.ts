import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { clientRegistrationSchema, organizationCodeSchema } from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import { orgParams, itemParams } from '../../organization-http.js';
import { AppError } from '../../errors.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
export async function registerClientRoutes(app: FastifyInstance, r: OrganizationRuntime) {
  const http = identityHttp(r.organizations.auth);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.post('/register', async (req, reply) => {
    http.csrf(req);
    if (!(await r.organizations.auth.rate(`client-register:${req.ip}`, 10, 300)))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Try later');
    try {
      await r.clients.register(parse(clientRegistrationSchema, req.body));
    } catch (error) {
      if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    }
    return reply.code(202).send({ message: 'If eligible, confirmation instructions will be sent' });
  });
  app.post('/connections', async (req) => {
    http.csrf(req);
    if (!(await r.organizations.auth.rate(`client-connect:${req.ip}`, 20, 300)))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Try later');
    return r.clients.connect(
      await http.authenticated(req),
      parse(organizationCodeSchema, req.body).code,
    );
  });
  app.get('/connections', async (req) => ({
    connections: await r.clients.connections(await http.authenticated(req)),
  }));
  app.get('/:org', async (req) => ({
    clients: await r.clients.list(await http.authenticated(req), parse(orgParams, req.params).org),
  }));
  app.patch('/:org/:id', async (req, reply) => {
    http.csrf(req);
    const p = parse(itemParams, req.params);
    await r.clients.approve(
      await http.authenticated(req),
      p.org,
      p.id,
      parse(z.object({ approved: z.boolean() }).strict(), req.body).approved,
    );
    return reply.code(204).send();
  });
}
