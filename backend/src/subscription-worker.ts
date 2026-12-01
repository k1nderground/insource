import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import { createRedis } from './redis.js';
import type { BillingAdministration } from './modules/subscriptions/index.js';
/** Durable schedule marker in Redis; each execution reconciles MySQL facts, including missed times. */
export function createSubscriptionWorker(
  admin: BillingAdministration,
  connection: Redis,
  config: Config,
  logger: Logger,
) {
  const producer = createRedis(config, logger),
    name = 'insource-subscriptions-' + config.MYSQL_DATABASE;
  const queue = new Queue(name, {
    connection: producer,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 100 },
    },
  });
  const worker = new Worker(
    name,
    async (job) => {
      if (job.name !== 'billing.reconcile') throw new Error('Invalid billing task');
      await admin.sweep();
    },
    { connection, concurrency: 1 },
  );
  worker.on('error', () =>
    logger.warn({ component: 'subscription-worker' }, 'Subscription worker unavailable'),
  );
  worker.on('failed', (job) =>
    logger.warn({ jobId: job?.id }, 'Subscription reconciliation failed; bounded retry'),
  );
  queue.on('error', () =>
    logger.warn({ component: 'subscription-dispatch' }, 'Subscription scheduler unavailable'),
  );
  let running: Promise<void> | undefined,
    stopped = false;
  const dispatch = () => {
    if (!running && !stopped && producer.status === 'ready')
      running = (async () => {
        const jobId = 'billing-reconcile',
          old = await queue.getJob(jobId);
        if (old) {
          const state = await old.getState();
          if (!['failed', 'completed'].includes(state)) return;
          await old.remove();
        }
        await queue.add('billing.reconcile', {}, { jobId });
      })()
        .catch(() =>
          logger.warn({ component: 'subscription-dispatch' }, 'Reconciliation will be rescheduled'),
        )
        .finally(() => {
          running = undefined;
        });
  };
  const timer = setInterval(dispatch, 10000);
  timer.unref();
  dispatch();
  return {
    queue,
    worker,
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
