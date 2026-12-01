import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { organizationPatchSchema, organizationSettingsSchema } from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
export const orgParams = z.object({ org: z.uuid() });
export const itemParams = orgParams.extend({ id: z.string().regex(/^[1-9][0-9]*$/) });
export async function registerOrganizationRoutes(
  app: FastifyInstance,
  runtime: OrganizationRuntime,
) {
  const service = runtime.organizations,
    http = identityHttp(service.auth);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/', async (req) => ({
    organizations: await service.list(await http.authenticated(req)),
  }));
  app.get('/platform/:org', async (req) => ({
    organization: await service.platformDetail(
      await http.authenticated(req),
      parse(orgParams, req.params).org,
      parse(z.object({ reason: z.string().trim().min(10).max(1000) }).strict(), req.query).reason,
    ),
  }));
  app.get('/:org', async (req) => ({
    organization: await service.detail(
      await http.authenticated(req),
      parse(orgParams, req.params).org,
    ),
  }));
  app.patch('/:org', async (req, reply) => {
    http.csrf(req);
    await service.update(
      await http.authenticated(req),
      parse(orgParams, req.params).org,
      parse(organizationPatchSchema, req.body).name,
    );
    return reply.code(204).send();
  });
  app.put('/:org/settings', async (req, reply) => {
    http.csrf(req);
    await service.settings(
      await http.authenticated(req),
      parse(orgParams, req.params).org,
      parse(organizationSettingsSchema, req.body),
    );
    return reply.code(204).send();
  });
  app.post('/:org/code', async (req) => {
    http.csrf(req);
    return service.rotateCode(await http.authenticated(req), parse(orgParams, req.params).org);
  });
  app.delete('/:org/code', async (req, reply) => {
    http.csrf(req);
    await service.revokeCode(await http.authenticated(req), parse(orgParams, req.params).org);
    return reply.code(204).send();
  });
}
