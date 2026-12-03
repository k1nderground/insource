import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { ExportsService } from './modules/exports/index.js';
import type { RowDataPacket } from 'mysql2/promise';
import type { Logger } from 'pino';
export function createExportWorker(service: ExportsService, redis: Redis, logger: Logger) {
  const name = 'insource-exports-' + service.config.MYSQL_DATABASE;
  const queue = new Queue(name, { connection: redis });
  const worker = new Worker(name, async (job) => service.process(job.data.id), {
    connection: redis,
    concurrency: 1,
  });
  worker.on('error', () => logger.error('Export worker error'));
  queue.on('error', () => logger.warn('Export dispatcher unavailable'));
  let running: Promise<void> | undefined;
  async function poll() {
    await service.cleanup();
    const [jobs] = await service.db.pool.query<RowDataPacket[]>(
      "SELECT public_id FROM export_jobs WHERE status IN ('QUEUED','RUNNING') ORDER BY id LIMIT 1",
    );
    if (jobs[0])
      await queue.add(
        'export',
        { id: jobs[0].public_id },
        {
          jobId: jobs[0].public_id,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
  }
  const timer = setInterval(() => {
    if (!running)
      running = poll()
        .catch(() => logger.warn('Export maintenance failed'))
        .finally(() => {
          running = undefined;
        });
  }, 3000);
  return {
    async close() {
      clearInterval(timer);
      await running;
      await worker.close();
      await queue.close();
    },
  };
}
