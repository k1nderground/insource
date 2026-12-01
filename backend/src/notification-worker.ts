import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import { createRedis } from './redis.js';
import { NotificationDelivery } from './modules/notifications/index.js';
export const notificationChannel = (database: string) =>
  'insource:notifications:changed:' + database;
export function createNotificationWorker(
  delivery: NotificationDelivery,
  connection: Redis,
  config: Config,
  logger: Logger,
) {
  const producer = createRedis(config, logger),
    queue = new Queue('insource-notifications-' + config.MYSQL_DATABASE, {
      connection: producer,
      defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 1000 } },
    });
  const worker = new Worker(
    'insource-notifications-' + config.MYSQL_DATABASE,
    async (job) => {
      if (job.name !== 'notification.materialize' || typeof job.data?.id !== 'string')
        throw new Error('Invalid notification job');
      const recipients = await delivery.process(job.data.id);
      for (const userId of recipients)
        try {
          await producer.publish(
            notificationChannel(config.MYSQL_DATABASE),
            JSON.stringify({ userId }),
          );
        } catch {
          logger.warn(
            { component: 'notification-hint' },
            'Notification saved; realtime hint unavailable',
          );
        }
    },
    { connection, concurrency: 4 },
  );
  worker.on('error', () =>
    logger.warn({ component: 'notification-worker' }, 'Notification worker unavailable'),
  );
  worker.on('failed', (job) =>
    logger.warn({ jobId: job?.id }, 'Notification job failed; durable retry state retained'),
  );
  queue.on('error', () =>
    logger.warn({ component: 'notification-dispatch' }, 'Notification dispatch unavailable'),
  );
  let stopped = false,
    running: Promise<void> | undefined;
  async function dispatch() {
    if (stopped || producer.status !== 'ready') return;
    for (const row of await delivery.pending()) {
      const jobId = `notification-${row.id}-${row.attempt}`,
        old = await queue.getJob(jobId);
      if (old && ['failed', 'completed'].includes(await old.getState())) await old.remove();
      await queue.add('notification.materialize', { id: row.id }, { jobId });
    }
  }
  const poll = () => {
    if (!running)
      running = dispatch()
        .catch(() =>
          logger.warn({ component: 'notification-dispatch' }, 'Outbox polling will retry'),
        )
        .finally(() => {
          running = undefined;
        });
  };
  const timer = setInterval(poll, 2000);
  timer.unref();
  poll();
  return {
    queue,
    worker,
    dispatch,
    async close() {
      stopped = true;
      clearInterval(timer);
      await running;
      await worker.close();
      await queue.close();
      producer.disconnect();
    },
  };
}
