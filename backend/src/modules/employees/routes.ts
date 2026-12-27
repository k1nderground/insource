import type { FastifyInstance } from 'fastify';
import {
  employeeClaimSchema,
  employeeStateSchema,
  categoryAssignmentSchema,
} from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import { orgParams, itemParams } from '../../organization-http.js';
import { AppError } from '../../errors.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
export async function registerEmployeeRoutes(app: FastifyInstance, r: OrganizationRuntime) {
  const http = identityHttp(r.organizations.auth);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.post('/claim', async (req, reply) => {
    http.csrf(req);
    if (!(await r.organizations.auth.rate(`employee-claim:${req.ip}`, 10, 300)))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Try later');
    const input = parse(employeeClaimSchema, req.body);
    try {
      await r.employees.claim(input.token, input.email, input.legalAcceptance.version);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    }
    return reply.code(202).send({ message: 'If eligible, activation instructions will be sent' });
  });
  app.get('/:org', async (req) => ({
    employees: await r.categories.employeesList(
      await http.authenticated(req),
      parse(orgParams, req.params).org,
    ),
  }));
  app.post('/:org', async (req, reply) => {
    http.csrf(req);
    await r.employees.create(await http.authenticated(req), parse(orgParams, req.params).org);
    return reply.code(201).send({ message: 'Seat created' });
  });
  app.post('/:org/:id/invitation', async (req) => {
    http.csrf(req);
    const p = parse(itemParams, req.params);
    return r.employees.invite(await http.authenticated(req), p.org, p.id);
  });
  app.patch('/:org/:id', async (req, reply) => {
    http.csrf(req);
    const p = parse(itemParams, req.params);
    await r.employees.state(
      await http.authenticated(req),
      p.org,
      p.id,
      parse(employeeStateSchema, req.body).active,
    );
    return reply.code(204).send();
  });
  app.put('/:org/:id/categories', async (req, reply) => {
    http.csrf(req);
    const p = parse(itemParams, req.params),
      b = parse(categoryAssignmentSchema, req.body);
    await r.categories.assign(
      await http.authenticated(req),
      p.org,
      p.id,
      b.categoryIds,
      b.recommendedIds,
    );
    return reply.code(204).send();
  });
}
