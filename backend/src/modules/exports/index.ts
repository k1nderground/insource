import { z } from 'zod';
import type { BackendModule } from '../contracts.js';
import { identityHttp, parse } from '../auth/index.js';
import { ExportsService } from './service.js';
export { ExportsService } from './service.js';
export const exportsModule: BackendModule = {
  name: 'exports',
  async register(app, context) {
    if (!context.identity || !context.organizations) return;
    const auth = context.identity;
    const service = new ExportsService(context.organizations.organizations.db, auth, auth.config);
    const http = identityHttp(auth);
    app.addHook('onSend', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
    });
    app.get('/', async (req) => {
      const { page } = parse(
        z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).strict(),
        req.query,
      );
      return service.list(await http.authenticated(req), page);
    });
    app.post('/', async (req, reply) => {
      http.csrf(req);
      const input = parse(
        z
          .object({
            organizationId: z.uuid(),
            formats: z
              .array(z.enum(['CSV', 'XLSX']))
              .min(1)
              .max(2),
            reason: z.string().trim().min(10).max(1000),
          })
          .strict(),
        req.body,
      );
      return reply
        .code(201)
        .send(
          await service.create(
            await http.authenticated(req),
            input.organizationId,
            input.formats,
            input.reason,
          ),
        );
    });
    app.post('/:id/cancel', async (req, reply) => {
      http.csrf(req);
      await service.cancel(
        await http.authenticated(req),
        parse(z.object({ id: z.uuid() }), req.params).id,
      );
      return reply.code(204).send();
    });
    app.get('/:id/files/:file', async (req, reply) => {
      const p = parse(
        z.object({ id: z.uuid(), file: z.string().regex(/^[1-9]\d{0,19}$/) }),
        req.params,
      );
      const result = await service.download(await http.authenticated(req), p.id, p.file);
      return reply
        .header(
          'Content-Disposition',
          "attachment; filename*=UTF-8''" + encodeURIComponent(result.name),
        )
        .type(
          result.name.endsWith('.xlsx')
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : 'application/zip',
        )
        .send(result.data);
    });
  },
};
