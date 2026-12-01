import type { FastifyInstance } from 'fastify';
import { categorySchema } from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import { orgParams, itemParams } from '../../organization-http.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
export async function registerCategoryRoutes(app: FastifyInstance, r: OrganizationRuntime) {
  const http = identityHttp(r.organizations.auth);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/:org', async (req) => ({
    categories: await r.categories.list(
      await http.authenticated(req),
      parse(orgParams, req.params).org,
    ),
  }));
  app.post('/:org', async (req, reply) => {
    http.csrf(req);
    await r.categories.create(
      await http.authenticated(req),
      parse(orgParams, req.params).org,
      parse(categorySchema, req.body).name,
    );
    return reply.code(201).send({ message: 'Category created' });
  });
  app.patch('/:org/:id', async (req, reply) => {
    http.csrf(req);
    const p = parse(itemParams, req.params);
    await r.categories.update(
      await http.authenticated(req),
      p.org,
      p.id,
      parse(categorySchema, req.body).name,
    );
    return reply.code(204).send();
  });
  app.delete('/:org/:id', async (req, reply) => {
    http.csrf(req);
    const p = parse(itemParams, req.params);
    await r.categories.update(await http.authenticated(req), p.org, p.id);
    return reply.code(204).send();
  });
}
