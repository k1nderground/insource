import { appendNotificationRecoveryAudit } from '../audit/index.js';
import { randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { notificationEventSchema, notificationLabels } from '@insource/shared';
import type { NotificationEvent } from '@insource/shared';
import type { Database } from '../../database/index.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
import type { UsersService } from '../users/index.js';
import { notificationRecipients } from './policy.js';
export class NotificationDelivery {
  constructor(
    readonly db: Database,
    readonly organizations: OrganizationRuntime['organizations'],
    readonly users: UsersService,
  ) {}
  async insert(tx: PoolConnection, values: (string | number | null)[]) {
    await tx.execute(
      'INSERT INTO notifications(public_id,user_id,organization_id,event_type,title,entity_type,entity_id,payload,source_event_id) VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE source_event_id=source_event_id',
      values,
    );
  }
  async process(id: string) {
    try {
      return await this.db.transaction(async (tx) => {
        const [rows] = await tx.execute<RowDataPacket[]>(
          'SELECT * FROM notification_outbox WHERE public_id=? FOR UPDATE',
          [id],
        );
        const row = rows[0];
        if (!row || row.status !== 'PENDING' || row.available_at.getTime() > Date.now()) return [];
        const event = notificationEventSchema.parse(
          typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
        );
        const org = event.organizationId
          ? await this.organizations.notificationTarget(event.organizationId, tx)
          : undefined;
        const recipients = notificationRecipients(event, org ? String(org.director_user_id) : null),
          identities = await this.users.ticketIdentities(
            recipients.map((r) => r.userId),
            tx,
          ),
          changed: string[] = [];
        for (const recipient of recipients) {
          const user = identities.get(recipient.userId);
          if (!user) continue;
          const ticket = 'ticketId' in event;
          const role =
            event.kind === 'export.completed'
              ? 'PLATFORM_ADMIN'
              : event.kind === 'organization.archive'
                ? event.role
                : ticket
                  ? recipient.userId === event.clientId
                    ? 'CLIENT'
                    : recipient.userId === String(org?.director_user_id)
                      ? 'ORG_DIRECTOR'
                      : 'ORG_EMPLOYEE'
                  : (event.kind === 'connection' && recipient.userId === event.clientId) ||
                      event.kind === 'client.invited'
                    ? 'CLIENT'
                    : 'ORG_DIRECTOR';
          const target =
            event.kind === 'export.completed'
              ? 'EXPORT'
              : event.kind === 'organization.archive'
                ? 'ORGANIZATION_ARCHIVE'
                : ticket
                  ? 'TICKET'
                  : role === 'CLIENT'
                    ? 'CLIENT_CONNECTIONS'
                    : event.kind === 'billing' || event.kind === 'subscription'
                      ? 'SUBSCRIPTION'
                      : 'ORGANIZATION';
          await this.insert(tx, [
            randomUUID(),
            recipient.userId,
            event.organizationId,
            recipient.type,
            notificationLabels[recipient.type],
            target,
            ticket ? event.ticketInternalId : event.organizationId,
            JSON.stringify({
              role,
              details:
                event.kind === 'billing' ||
                event.kind === 'organization.archive' ||
                event.kind === 'export.completed'
                  ? event.details
                  : undefined,
              target,
              resource:
                event.kind === 'export.completed'
                  ? event.exportId
                  : ticket
                    ? event.ticketId
                    : org?.public_id || null,
              organization: org?.public_id || null,
            }),
            row.public_id,
          ]);
          changed.push(user.publicId);
        }
        await tx.execute(
          "UPDATE notification_outbox SET status='DELIVERED',delivered_at=UTC_TIMESTAMP(3),last_error_code=NULL WHERE id=?",
          [row.id],
        );
        return [...new Set(changed)];
      });
    } catch (error) {
      await this.db.transaction(async (tx) => {
        const [rows] = await tx.execute<RowDataPacket[]>(
          'SELECT status,attempts FROM notification_outbox WHERE public_id=? FOR UPDATE',
          [id],
        );
        const row = rows[0];
        if (!row || row.status !== 'PENDING') return;
        const attempts = Number(row.attempts) + 1,
          code = (error as { code?: string }).code;
        const safe =
          (error as { name?: string }).name === 'ZodError'
            ? 'INVALID_EVENT'
            : code && /^[A-Z0-9_]{1,64}$/.test(code)
              ? code
              : 'PROCESSING_FAILED';
        await tx.execute(
          'UPDATE notification_outbox SET attempts=?,status=?,available_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3)),last_error_code=? WHERE public_id=?',
          [
            attempts,
            attempts >= 5 ? 'DEAD' : 'PENDING',
            Math.min(60, 2 ** (attempts - 1)),
            safe,
            id,
          ],
        );
      });
      // The original SQL/validation error may contain payload data; only safe DB diagnostics are retained.
      // eslint-disable-next-line preserve-caught-error
      throw new Error('Notification processing failed; inspect outbox status');
    }
  }
  async pending() {
    const [rows] = await this.db.pool.query<RowDataPacket[]>(
      "SELECT public_id,attempts FROM notification_outbox WHERE status='PENDING' AND available_at<=UTC_TIMESTAMP(3) ORDER BY id LIMIT 50",
    );
    return rows.map((r) => ({ id: String(r.public_id), attempt: Number(r.attempts) }));
  }
  async retry(id: string, reason: string) {
    if (reason.trim().length < 10) throw new Error('A diagnostic reason is required');
    await this.db.transaction(async (tx) => {
      const [r] = await tx.execute<RowDataPacket[]>(
        "SELECT id,attempts,last_error_code FROM notification_outbox WHERE public_id=? AND status='DEAD' FOR UPDATE",
        [id],
      );
      if (!r[0]) throw new Error('Dead event not found');
      await tx.execute(
        "UPDATE notification_outbox SET status='PENDING',attempts=0,available_at=UTC_TIMESTAMP(3),last_error_code=NULL WHERE id=?",
        [r[0].id],
      );
      await appendNotificationRecoveryAudit(tx, String(r[0].id), reason, {
        attempts: Number(r[0].attempts),
        lastErrorCode: r[0].last_error_code,
      });
    });
  }
}
export type { NotificationEvent };
