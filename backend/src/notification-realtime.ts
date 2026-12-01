import { z } from 'zod';
import type { Redis } from 'ioredis';
import type { AuthService, AuthContext } from './modules/auth/index.js';
import type { initializeWebSocket } from './websocket.js';
import type { Logger } from 'pino';
import { notificationChannel } from './notification-worker.js';
export function notificationHint(redis: Redis, logger: Logger, database: string) {
  return (userId: string) => {
    void redis
      .publish(notificationChannel(database), JSON.stringify({ userId }))
      .catch(() => logger.warn({ component: 'notification-hint' }, 'Realtime hint unavailable'));
  };
}
export function createNotificationRealtime(
  io: ReturnType<typeof initializeWebSocket>['io'],
  auth: AuthService,
  redis: Redis,
  logger: Logger,
) {
  const subscriber = redis.duplicate({
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  subscriber.on('error', () =>
    logger.warn({ component: 'notification-subscriber' }, 'Notification subscription unavailable'),
  );
  subscriber.on('message', (_channel, raw) => {
    let userId: string;
    try {
      userId = z.object({ userId: z.uuid() }).strict().parse(JSON.parse(raw)).userId;
    } catch {
      return;
    }
    for (const socket of io.sockets.sockets.values()) {
      const principal = socket.data.principal as { context?: AuthContext } | undefined;
      if (principal?.context?.user.public_id !== userId) continue;
      void auth
        .revalidate(principal.context)
        .then((current) => {
          auth.authorize(current, 'notifications.read.own');
          principal.context = current;
          if (socket.connected) socket.emit('notifications:changed');
        })
        .catch(() => socket.disconnect(true));
    }
  });
  return {
    async start() {
      await subscriber.connect();
      await subscriber.subscribe(notificationChannel(auth.config.MYSQL_DATABASE));
    },
    async close() {
      subscriber.disconnect();
    },
  };
}
