import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { ClientRating, TicketRating } from '@insource/shared';
import type { AuthContext, AuthService } from '../auth/index.js';
import type { TicketsService } from '../tickets/index.js';
import type { Database } from '../../database/index.js';
import { AppError } from '../../errors.js';
import { appendTicketAudit } from '../audit/index.js';

export class RatingsService {
  constructor(
    readonly db: Database,
    readonly auth: AuthService,
    readonly tickets: TicketsService,
  ) {}
  async aggregate(client: string, tx: PoolConnection, own: boolean): Promise<ClientRating> {
    const closed = await this.tickets.ratedClosedTickets(client, tx);
    if (!closed.length)
      return own ? { average: null } : { average: null, count: 0, distribution: [] };
    const [[summary]] = await tx.execute<RowDataPacket[]>(
      `SELECT ROUND(AVG(ticket_score),2) average,COUNT(*) count,
       SUM(ROUND(ticket_score)=1) star1,SUM(ROUND(ticket_score)=2) star2,
       SUM(ROUND(ticket_score)=3) star3,SUM(ROUND(ticket_score)=4) star4,SUM(ROUND(ticket_score)=5) star5
       FROM (SELECT AVG(r.score) ticket_score FROM ticket_ratings r
       JOIN JSON_TABLE(?, '$[*]' COLUMNS(id BIGINT UNSIGNED PATH '$')) t ON t.id=r.ticket_id
       WHERE r.rated_client_user_id=? GROUP BY r.ticket_id) scores`,
      [JSON.stringify(closed), client],
    );
    const average = summary?.average == null ? null : Number(summary.average);
    if (own) return { average };
    return {
      average,
      count: Number(summary?.count || 0),
      distribution: [1, 2, 3, 4, 5].map((stars) => ({
        stars,
        count: Number(summary?.['star' + stars] || 0),
      })),
    };
  }

  async mine(actor: AuthContext) {
    const current = await this.auth.revalidate(actor);
    if (current.user.role !== 'CLIENT') throw new AppError(403, 'FORBIDDEN', 'Client required');
    return this.db.transaction((tx) => this.aggregate(current.user.id, tx, true));
  }
  async ticket(
    actor: AuthContext,
    id: string,
    scope: { organizationId?: string; platformReason?: string },
  ): Promise<TicketRating> {
    const current = await this.auth.revalidate(actor);
    if (current.user.role === 'CLIENT')
      throw new AppError(403, 'FORBIDDEN', 'Use your own aggregate rating');
    return this.db.transaction(async (tx) => {
      const access = await this.tickets.ratingAccess(current, id, scope, tx);
      const [[own]] = await tx.execute<RowDataPacket[]>(
        'SELECT score FROM ticket_ratings WHERE ticket_id=? AND rater_user_id=?',
        [access.ticketId, current.user.id],
      );
      return {
        rating: await this.aggregate(access.clientId, tx, false),
        ownScore: own?.score ?? null,
        canRate: access.canRate,
      };
    });
  }
  async rate(
    actor: AuthContext,
    id: string,
    scope: { organizationId?: string; platformReason?: string },
    score: number,
  ) {
    return this.db.transaction(async (tx) => {
      const user = await this.auth.writable(actor, tx);
      const access = await this.tickets.ratingAccess({ ...actor, user }, id, scope, tx, true);
      if (!access.canRate || !access.organizationId)
        throw new AppError(
          403,
          'RATING_FORBIDDEN',
          'Participation and eligible ticket state required',
        );
      const [[old]] = await tx.execute<RowDataPacket[]>(
        'SELECT id,score FROM ticket_ratings WHERE ticket_id=? AND rater_user_id=? FOR UPDATE',
        [access.ticketId, user.id],
      );
      if (old?.score === score) return;
      await tx.execute(
        'INSERT INTO ticket_ratings(ticket_id,rated_client_user_id,rater_user_id,organization_id,score) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE score=VALUES(score)',
        [access.ticketId, access.clientId, user.id, access.organizationId, score],
      );
      const [[rating]] = await tx.execute<RowDataPacket[]>(
        'SELECT id FROM ticket_ratings WHERE ticket_id=? AND rater_user_id=?',
        [access.ticketId, user.id],
      );
      await tx.execute(
        'INSERT INTO ticket_rating_history(rating_id,changed_by,old_score,new_score) VALUES(?,?,?,?)',
        [rating!.id, user.id, old?.score ?? null, score],
      );
      await appendTicketAudit(
        tx,
        'ticket.rating.saved',
        user,
        access.ticketId,
        access.organizationId,
      );
    });
  }
}
