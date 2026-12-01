import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { notificationEventSchema } from '@insource/shared';
import type { NotificationEvent } from '@insource/shared';
/** Must receive the producer's existing transaction. No network delivery in a business commit. */
export async function appendNotificationEvent(
  tx: PoolConnection,
  key: string,
  event: NotificationEvent,
) {
  const payload = notificationEventSchema.parse(event);
  await tx.execute(
    'INSERT INTO notification_outbox(public_id,event_key,payload) VALUES (?,?,?) ON DUPLICATE KEY UPDATE event_key=event_key',
    [randomUUID(), key, JSON.stringify(payload)],
  );
}
