import { z } from 'zod';
import { chatQuerySchema, chatSendSchema } from '@insource/shared';
import type { BackendModule } from '../contracts.js';
import { identityHttp, parse } from '../auth/index.js';
import { SupportService } from './service.js';
export { SupportService } from './service.js';
export const supportModule: BackendModule = {
  name: 'support',
  async register(app, context) {
    if (!context.identity || !context.organizations) return;
    const service = new SupportService(context.organizations.organizations.db, context.identity),
      http = identityHttp(context.identity);
    app.addHook('onSend', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
    });
    app.get('/me', async (req) => service.own(await http.authenticated(req)));
    app.post('/me', async (req) => {
      http.csrf(req);
      return service.own(await http.authenticated(req), true);
    });
    app.get('/', async (req) =>
      service.list(
        await http.authenticated(req),
        parse(
          z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).strict(),
          req.query,
        ).page,
      ),
    );
    app.get('/:id/messages', async (req) =>
      service.read(
        await http.authenticated(req),
        parse(z.object({ id: z.uuid() }), req.params).id,
        parse(chatQuerySchema, req.query),
      ),
    );
    app.post('/:id/messages', async (req) => {
      http.csrf(req);
      return service.send(
        await http.authenticated(req),
        parse(z.object({ id: z.uuid() }), req.params).id,
        parse(
          z.object({ platformReason: z.string().trim().min(10).max(1000).optional() }).strict(),
          req.query,
        ),
        parse(chatSendSchema, req.body),
      );
    });
  },
};
