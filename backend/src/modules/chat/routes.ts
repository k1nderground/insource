import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { chatQuerySchema, CHAT_LIMITS } from '@insource/shared';
import { identityHttp, parse } from '../auth/index.js';
import type { UploadFile } from '../attachments/index.js';
import type { ChatService } from './service.js';
import { AppError } from '../../errors.js';
const params = z.object({ id: z.uuid() });
const scope = z
  .object({
    organizationId: z.uuid().optional(),
    platformReason: z.string().trim().min(10).max(1000).optional(),
  })
  .strict();
export async function registerChatRoutes(app: FastifyInstance, service: ChatService) {
  const http = identityHttp(service.auth);
  await app.register(multipart, {
    preservePath: true,
    limits: {
      fileSize: CHAT_LIMITS.fileBytes,
      files: CHAT_LIMITS.files,
      fields: 2,
      fieldSize: 65536,
      parts: 7,
      headerPairs: 50,
    },
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/:id/messages', async (req) => {
    const query = parse(chatQuerySchema, req.query);
    return service.read(await http.authenticated(req), parse(params, req.params).id, query, query);
  });
  const active = new Map<string, number>();
  app.post('/:id/messages', async (req, reply) => {
    http.csrf(req);
    const actor = await http.authenticated(req),
      id = parse(params, req.params).id,
      context = parse(scope, req.query);
    // Authorize before buffering; send rechecks under transaction locks afterwards.
    const rights = await service.read(actor, id, context, { limit: 1 });
    if (!rights.canWrite) throw new AppError(403, 'CHAT_READ_ONLY', 'Chat is read only');
    const buffering = req.isMultipart();
    if (
      buffering &&
      ((active.get(actor.user.id) || 0) >= 2 ||
        [...active.values()].reduce((a, b) => a + b, 0) >= 8)
    )
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Upload concurrency exceeded');
    if (buffering) active.set(actor.user.id, (active.get(actor.user.id) || 0) + 1);
    try {
      const files: UploadFile[] = [];
      let body: unknown = req.body,
        total = 0;
      if (req.isMultipart()) {
        const fields: Record<string, string> = {};
        for await (const part of req.parts()) {
          if (part.type === 'file') {
            if (part.fieldname !== 'files')
              throw new AppError(400, 'INVALID_INPUT', 'Invalid file field');
            const chunks: Buffer[] = [];
            for await (const chunk of part.file) {
              total += chunk.length;
              if (total > CHAT_LIMITS.messageBytes)
                throw new AppError(413, 'FILE_SIZE', 'Attachment limits exceeded');
              chunks.push(chunk);
            }
            if (part.file.truncated)
              throw new AppError(413, 'FILE_SIZE', 'Attachment limits exceeded');
            files.push({
              filename: part.filename,
              mime: part.mimetype,
              data: Buffer.concat(chunks),
            });
          } else {
            if (
              !['body', 'clientMessageId'].includes(part.fieldname) ||
              part.fieldname in fields ||
              part.valueTruncated
            )
              throw new AppError(400, 'INVALID_INPUT', 'Invalid fields');
            fields[part.fieldname] = String(part.value);
          }
        }
        body = fields;
      }
      const result = await service.send(actor, id, context, body, files);
      return reply.code(result.replayed ? 200 : 201).send(result);
    } finally {
      if (buffering) {
        const count = (active.get(actor.user.id) || 1) - 1;
        if (count) active.set(actor.user.id, count);
        else active.delete(actor.user.id);
      }
    }
  });
  app.get('/support/requests', async (req) => {
    const { before } = parse(
      z
        .object({
          before: z
            .string()
            .regex(/^[1-9]\d{0,19}$/)
            .refine((value) => value.length < 20 || value <= '18446744073709551615')
            .optional(),
        })
        .strict(),
      req.query,
    );
    return service.supportQueue(await http.authenticated(req), before);
  });
  for (const action of ['request', 'join'] as const)
    app.post(`/:id/support/${action}`, async (req) => {
      http.csrf(req);
      parse(z.object({}).strict(), req.body || {});
      await service.support(
        await http.authenticated(req),
        parse(params, req.params).id,
        parse(scope, req.query),
        action === 'join',
      );
      return { ok: true };
    });
  app.get('/:id/attachments/:attachmentId', async (req) => {
    const p = parse(params.extend({ attachmentId: z.uuid() }), req.params);
    return service.attachment(
      await http.authenticated(req),
      p.id,
      parse(scope, req.query),
      p.attachmentId,
    );
  });
  app.get('/:id/attachments/:attachmentId/download', async (req, reply) => {
    const p = parse(params.extend({ attachmentId: z.uuid() }), req.params),
      result = await service.attachment(
        await http.authenticated(req),
        p.id,
        parse(scope, req.query),
        p.attachmentId,
        true,
      );
    reply.header('Content-Type', 'application/octet-stream');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Security-Policy', "sandbox; default-src 'none'");
    reply.header(
      'Content-Disposition',
      `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(result.metadata.filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
    );
    return reply.send(Buffer.from(result.data!));
  });
}
