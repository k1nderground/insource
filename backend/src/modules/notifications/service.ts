import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { NotificationPage, NotificationView, NotificationType } from '@insource/shared';
import { notificationLabels } from '@insource/shared';
import type { AuthService, AuthContext } from '../auth/index.js';
import type { Database } from '../../database/index.js';
import type { TicketsService } from '../tickets/index.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
import { AppError } from '../../errors.js';
export class NotificationsService {
  constructor(
    readonly db: Database,
    readonly auth: AuthService,
    readonly tickets: TicketsService,
    readonly runtime: OrganizationRuntime,
    private readonly hint?: (userPublicId: string) => void,
  ) {}
  async transaction<T>(run: (tx: PoolConnection) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++)
      try {
        return await this.db.transaction(run);
      } catch (error) {
        if ((error as { code?: string }).code !== 'ER_LOCK_DEADLOCK' || attempt >= 2) throw error;
      }
  }
  async count(actor: AuthContext) {
    const current = await this.auth.revalidate(actor);
    this.auth.authorize(current, 'notifications.read.own');
    const [r] = await this.db.pool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) n FROM notifications WHERE user_id=? AND is_deleted=0 AND is_read=0',
      [current.user.id],
    );
    return { unreadCount: Number(r[0]!.n) };
  }
  async list(
    actor: AuthContext,
    query: {
      page: number;
      pageSize: number;
      state: 'all' | 'read' | 'unread';
      direction: 'asc' | 'desc';
    },
  ): Promise<NotificationPage> {
    const current = await this.auth.revalidate(actor);
    this.auth.authorize(current, 'notifications.read.own');
    return this.transaction(async (tx) => {
      const condition =
          'user_id=? AND is_deleted=0' +
          (query.state === 'all'
            ? ''
            : query.state === 'read'
              ? ' AND is_read=1'
              : ' AND is_read=0'),
        direction = query.direction === 'asc' ? 'ASC' : 'DESC';
      const [rows] = await tx.execute<RowDataPacket[]>(
        `SELECT * FROM notifications WHERE ${condition} ORDER BY created_at ${direction},id ${direction} LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
        [current.user.id],
      );
      const [total] = await tx.execute<RowDataPacket[]>(
        `SELECT COUNT(*) n FROM notifications WHERE ${condition}`,
        [current.user.id],
      );
      const [count] = await tx.execute<RowDataPacket[]>(
        'SELECT COUNT(*) n FROM notifications WHERE user_id=? AND is_deleted=0 AND is_read=0',
        [current.user.id],
      );
      const notifications: NotificationView[] = [];
      for (const row of rows) {
        let target: string | null = null;
        let allowed = false;
        let details: string | undefined;
        try {
          const p = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
          if (p?.role === current.user.role) {
            if (p.target === 'EXPORT' && current.user.role === 'PLATFORM_ADMIN') {
              target = '/admin/exports';
              allowed = true;
              if (typeof p.details === 'string') details = p.details.slice(0, 1000);
            } else if (p.target === 'TICKET') {
              await this.tickets.communicationAccess(
                current,
                p.resource,
                current.user.role === 'CLIENT' ? {} : { organizationId: p.organization },
                tx,
              );
              target =
                `/tickets/${p.resource}` +
                (current.user.role === 'CLIENT' ? '' : `?organizationId=${p.organization}`);
              allowed = true;
            } else if (p.target === 'CLIENT_CONNECTIONS' && current.user.role === 'CLIENT') {
              target = '/organizations';
              allowed = true;
            } else if (p.target === 'ORGANIZATION_ARCHIVE' && p.role === current.user.role) {
              allowed = true;
              if (typeof p.details === 'string') details = p.details.slice(0, 4000);
            } else if (p.target === 'SUBSCRIPTION' && current.user.role === 'ORG_DIRECTOR') {
              await this.runtime.organizations.managedAccess(current, p.resource, tx);
              target = '/organizations/' + p.resource + '/subscription';
              allowed = true;
              if (typeof p.details === 'string') details = p.details.slice(0, 4000);
            } else if (p.target === 'ORGANIZATION' && current.user.role === 'ORG_DIRECTOR') {
              await this.runtime.organizations.managedAccess(current, p.resource, tx);
              target = '/organizations/' + p.resource;
              allowed = true;
            }
          }
        } catch (error) {
          if (!(error instanceof AppError && [400, 403, 404].includes(error.status))) throw error;
        }
        const type = row.event_type as NotificationType;
        notifications.push({
          id: row.public_id,
          type: allowed && Object.hasOwn(notificationLabels, type) ? type : 'UNAVAILABLE',
          title:
            allowed && Object.hasOwn(notificationLabels, type)
              ? notificationLabels[type]
              : 'Объект больше недоступен',
          createdAt: row.created_at.toISOString(),
          readAt: row.read_at?.toISOString() || null,
          isRead: !!row.is_read,
          target,
          ...(allowed && details ? { details } : {}),
        });
      }
      return {
        notifications,
        page: query.page,
        pageSize: query.pageSize,
        total: Number(total[0]!.n),
        unreadCount: Number(count[0]!.n),
        readOnly: current.user.status === 'BLOCKED',
      };
    });
  }
  async mutate(actor: AuthContext, action: 'read' | 'hide' | 'read-all', id?: string) {
    await this.transaction(async (tx) => {
      const current = { ...actor, user: await this.auth.writable(actor, tx) };
      this.auth.authorize(current, 'notifications.manage.own', true);
      if (action === 'read-all') {
        await tx.execute(
          'UPDATE notifications SET is_read=1,read_at=COALESCE(read_at,UTC_TIMESTAMP(3)) WHERE user_id=? AND is_deleted=0 AND is_read=0',
          [current.user.id],
        );
        return;
      }
      if (!id) throw new AppError(400, 'INVALID_INPUT', 'Notification identifier required');
      const [r] = await tx.execute<RowDataPacket[]>(
        'SELECT id FROM notifications WHERE public_id=? AND user_id=? FOR UPDATE',
        [id, current.user.id],
      );
      if (!r.length) throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found');
      await tx.execute(
        action === 'read'
          ? 'UPDATE notifications SET is_read=1,read_at=COALESCE(read_at,UTC_TIMESTAMP(3)) WHERE id=? AND user_id=? AND is_deleted=0'
          : 'UPDATE notifications SET is_deleted=1,deleted_at=COALESCE(deleted_at,UTC_TIMESTAMP(3)) WHERE id=? AND user_id=?',
        [r[0]!.id, current.user.id],
      );
    });
    this.hint?.(actor.user.public_id);
  }
}
