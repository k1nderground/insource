import { stat } from 'node:fs/promises';
import { workerHeartbeatKey } from './worker-heartbeat.js';
import { createQueue } from './jobs/index.js';
import { notificationHint, createNotificationRealtime } from './notification-realtime.js';
import { EventEmitter } from 'node:events';
import { registerChatRealtime } from './chat-realtime.js';
import type { ChatService } from './modules/chat/index.js';
import { parseConfig } from './config.js';
import { createLogger } from './logging.js';
import { createDatabase } from './database/index.js';
import { createRedis } from './redis.js';
import { buildApp } from './app.js';
import { initializeWebSocket } from './websocket.js';
import { UsersService } from './modules/users/index.js';
import { AuthService } from './modules/auth/index.js';
import { installShutdown } from './lifecycle.js';
import { createOrganizationRuntime } from './organization-runtime.js';
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDatabase(config);
const redis = createRedis(config, logger);
const identity = new AuthService(config, db, redis, new UsersService(db));
await identity.initialize();
const events = new EventEmitter();
let systemQueue: ReturnType<typeof createQueue> | undefined;
const app = await buildApp(
  config,
  logger,
  {
    mysql: () => db.ping(),
    redis: () => redis.ping(),
    worker: () => redis.get(workerHeartbeatKey(config.MYSQL_DATABASE)).then(Boolean),
    storage: () => stat(config.STORAGE_ROOT).then((info) => info.isDirectory()),
    queue: () =>
      (systemQueue ??= createQueue(redis)).getJobCounts('waiting', 'active', 'delayed', 'failed'),
  },
  identity,
  createOrganizationRuntime(db, identity),
  events,
  notificationHint(redis, logger, config.MYSQL_DATABASE),
);
const ws = initializeWebSocket(app.server, config, logger, {
  authenticate: async (token) => {
    const context = await identity.consumeRealtimeTicket(token);
    return { userId: context.user.public_id, context };
  },
  authorizeRoom: async () => false,
});
const stopRealtime = registerChatRealtime(
  ws.io,
  app.getDecorator<ChatService>('chatService'),
  identity,
  events,
);
const notificationRealtime = createNotificationRealtime(ws.io, identity, redis, logger);
async function close() {
  await notificationRealtime.close();
  stopRealtime();
  await ws.close();
  await app.close();
  await systemQueue?.close();
  redis.disconnect();
  await db.close();
}
installShutdown(close, logger);
try {
  await Promise.all([db.ping(), redis.connect()]);
  await notificationRealtime.start();
  await app.listen({ host: config.HOST, port: config.PORT });
} catch {
  logger.error('Startup failed; check infrastructure and configuration');
  await close();
  process.exitCode = 1;
}
