import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { smokeJobSchema } from '@insource/shared';
export const QUEUE_NAME = 'insource-system';
export function createQueue(connection: Redis) {
  return new Queue(QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 1000 },
    },
  });
}
export function createWorker(connection: Redis, logger: Logger) {
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      if (job.name !== 'system.smoke') throw new Error('Unknown job type');
      const data = smokeJobSchema.parse(job.data);
      if (job.attemptsMade < data.failUntilAttempt) throw new Error('Requested smoke retry');
      return { ok: true };
    },
    { connection, concurrency: 5 },
  );
  worker.on('completed', (job) =>
    logger.info({ jobId: job.id, jobName: job.name }, 'Job completed'),
  );
  worker.on('failed', (job) =>
    logger.warn({ jobId: job?.id, attempt: job?.attemptsMade }, 'Job failed'),
  );
  worker.on('error', () => logger.error({ component: 'worker' }, 'Worker error'));
  return worker;
}
