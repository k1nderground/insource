import { expect, it } from 'vitest';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import { io as connect } from 'socket.io-client';
import { QueueEvents } from 'bullmq';
import type { RowDataPacket } from 'mysql2/promise';
import { parseConfig } from './config.js';
import { createLogger } from './logging.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createRedis } from './redis.js';
import { createQueue, createWorker, QUEUE_NAME } from './jobs/index.js';
import { buildApp } from './app.js';
import { initializeWebSocket } from './websocket.js';
loadEnvFile('.env');
const config = parseConfig(process.env);
const logger = createLogger(config);
it('MySQL connectivity, baseline repeat, UTC and transaction rollback', async () => {
  const db = createDatabase(config);
  try {
    await db.ping();
    await migrate(db);
    await migrate(db);
    const conn = await db.connection();
    try {
      const [rows] = await conn.query<RowDataPacket[]>('SELECT @@session.time_zone AS zone');
      expect(rows[0]?.zone).toBe('+00:00');
    } finally {
      conn.release();
    }
    const key = 'test-' + randomUUID();
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(
          'INSERT INTO platform_settings (setting_group, setting_key, setting_value) VALUES (?, ?, ?)',
          ['integration', key, '{}'],
        );
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    const [rows] = await db.pool.query<RowDataPacket[]>(
      'SELECT id FROM platform_settings WHERE setting_key = ?',
      [key],
    );
    expect(rows).toHaveLength(0);
  } finally {
    await db.close();
  }
});
it('Redis and BullMQ retry, completion, terminal failure and cleanup', async () => {
  const redis = createRedis(config, logger);
  const workerRedis = createRedis(config, logger, true);
  const eventRedis = createRedis(config, logger, true);
  const queue = createQueue(redis);
  const worker = createWorker(workerRedis, logger);
  const events = new QueueEvents(QUEUE_NAME, { connection: eventRedis });
  try {
    await queue.waitUntilReady();
    expect(await redis.ping()).toBe('PONG');
    await worker.waitUntilReady();
    await events.waitUntilReady();
    const job = await queue.add('system.smoke', { message: 'integration', failUntilAttempt: 1 });
    expect(await job.waitUntilFinished(events, 15000)).toEqual({ ok: true });
    const finished = await queue.getJob(job.id!);
    expect(finished?.attemptsMade).toBe(2);
    await finished?.remove();
    const bad = await queue.add('unsupported', {}, { attempts: 1 });
    await expect(bad.waitUntilFinished(events, 5000)).rejects.toThrow('Unknown job type');
    await bad.remove();
  } finally {
    await worker.close();
    await queue.close();
    await events.close();
    redis.disconnect();
    workerRedis.disconnect();
    eventRedis.disconnect();
  }
});
it('HTTP readiness and real WebSocket ping/pong, room access denied', async () => {
  const db = createDatabase(config);
  const redis = createRedis(config, logger);
  await redis.connect();
  const app = await buildApp(config, logger, { mysql: () => db.ping(), redis: () => redis.ping() });
  const ws = initializeWebSocket(app.server, config, logger);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  const socket = connect(`http://127.0.0.1:${address.port}`, {
    path: config.WS_PATH,
    transports: ['websocket'],
    extraHeaders: { Origin: config.CORS_ORIGINS[0]! },
    reconnection: false,
    autoConnect: false,
  });
  try {
    expect((await app.inject('/api/v1/health/ready')).statusCode).toBe(200);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
      socket.connect();
    });
    const pong = new Promise((resolve) => socket.once('system:pong', resolve));
    socket.emit('system:ping', { message: 'test' });
    expect(await pong).toEqual({ message: 'test' });
    await expect(ws.joinAuthorizedRoom(socket.id!, 'organization:1')).rejects.toThrow(
      'Room access denied',
    );
  } finally {
    socket.disconnect();
    await ws.close();
    await app.close();
    redis.disconnect();
    await db.close();
  }
});
