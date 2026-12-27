import multipart from '@fastify/multipart';
import { AppError } from '../../errors.js';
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
  await app.register(multipart, {
    limits: { fileSize: 5 * 1024 * 1024, fieldSize: 90000, files: 1, fields: 1, parts: 3 },
  });
  const imageUploads = new Set<string>();
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/', async (req) =>
    service.list(await http.authenticated(req), parse(ticketQuerySchema, req.query)),
  );
  app.get('/statistics', async (req) => {
    const q = parse(
      z
        .object({
          organizationId: z.uuid(),
          employeeId: z
            .string()
            .regex(/^[1-9][0-9]*$/)
            .optional(),
        })
        .strict(),
      req.query,
    );
    return service.statistics(await http.authenticated(req), q.organizationId, q.employeeId);
  });
  app.post('/', async (req, reply) => {
    http.csrf(req);
    const actor = await http.authenticated(req);
    if (!req.isMultipart())
      return reply
        .code(201)
        .send({ ticket: await service.create(actor, parse(ticketCreateSchema, req.body)) });
    service.runtime.organizations.auth.authorize(actor, 'tickets.create', true);
    if (imageUploads.has(actor.user.id) || imageUploads.size >= 8)
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Upload concurrency exceeded');
    imageUploads.add(actor.user.id);
    try {
      let body: unknown, image: Buffer | undefined;
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'image' || image)
            throw new AppError(400, 'INVALID_INPUT', 'Invalid image field');
          image = await part.toBuffer();
        } else {
          if (part.fieldname !== 'ticket' || body !== undefined || part.valueTruncated)
            throw new AppError(400, 'INVALID_INPUT', 'Invalid ticket field');
          try {
            body = JSON.parse(String(part.value));
          } catch {
            throw new AppError(400, 'INVALID_INPUT', 'Invalid ticket fields');
          }
        }
      }
      return reply
        .code(201)
        .send({ ticket: await service.create(actor, parse(ticketCreateSchema, body), image) });
    } finally {
      imageUploads.delete(actor.user.id);
    }
  });
  app.get('/:id/description-image', async (req, reply) => {
    const image = await service.descriptionImage(
      await http.authenticated(req),
      parse(idParams, req.params).id,
      parse(scopeSchema, req.query),
    );
    if (!image) return reply.code(204).send();
    return reply
      .type(image.mime_type)
      .header('X-Content-Type-Options', 'nosniff')
      .send(image.image_bytes);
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
