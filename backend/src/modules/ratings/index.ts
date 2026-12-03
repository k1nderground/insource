import { z } from 'zod';
import { ratingInputSchema } from '@insource/shared';
import type { BackendModule } from '../contracts.js';
import { identityHttp, parse } from '../auth/index.js';
import { RatingsService } from './service.js';
export { RatingsService } from './service.js';
export const ratingsModule: BackendModule = {
  name: 'ratings',
  async register(app, context) {
    if (!context.identity || !context.organizations || !context.tickets) return;
    const service = new RatingsService(
      context.organizations.organizations.db,
      context.identity,
      context.tickets,
    );
    const http = identityHttp(context.identity);
    const scope = z
      .object({
        organizationId: z.uuid().optional(),
        platformReason: z.string().trim().min(10).max(1000).optional(),
      })
      .strict();
    app.addHook('onSend', async (_req, reply) => {
      reply.header('Cache-Control', 'no-store');
    });
    app.get('/me', async (req) => service.mine(await http.authenticated(req)));
    app.get('/tickets/:id', async (req) =>
      service.ticket(
        await http.authenticated(req),
        parse(z.object({ id: z.uuid() }), req.params).id,
        parse(scope, req.query),
      ),
    );
    app.put('/tickets/:id', async (req, reply) => {
      http.csrf(req);
      const { score } = parse(ratingInputSchema, req.body);
      await service.rate(
        await http.authenticated(req),
        parse(z.object({ id: z.uuid() }), req.params).id,
        parse(scope, req.query),
        score,
      );
      return reply.code(204).send();
    });
  },
};

export async function exportOrganizationRatings(
  tx: import('mysql2/promise').PoolConnection,
  org: string,
) {
  const [ratings] = await tx.execute<import('mysql2/promise').RowDataPacket[]>(
    'SELECT id,ticket_id,rated_client_user_id,rater_user_id,score,created_at,updated_at FROM ticket_ratings WHERE organization_id=?',
    [org],
  );
  const [history] = await tx.execute<import('mysql2/promise').RowDataPacket[]>(
    'SELECT h.id,h.rating_id,h.changed_by,h.old_score,h.new_score,h.changed_at FROM ticket_rating_history h JOIN ticket_ratings r ON r.id=h.rating_id WHERE r.organization_id=?',
    [org],
  );
  return { ratings, history };
}
