import { QueueEvents } from 'bullmq';
import { parseConfig } from '../config.js';
import { createLogger } from '../logging.js';
import { createRedis } from '../redis.js';
import { createQueue, QUEUE_NAME } from './index.js';
const config = parseConfig(process.env);
const logger = createLogger(config);
const redis = createRedis(config, logger);
const eventsRedis = createRedis(config, logger, true);
const queue = createQueue(redis);
const events = new QueueEvents(QUEUE_NAME, { connection: eventsRedis });
try {
  await events.waitUntilReady();
  const job = await queue.add('system.smoke', {
    message: 'Infrastructure check',
    failUntilAttempt: 1,
  });
  const result: unknown = await job.waitUntilFinished(events, 15000);
  logger.info({ result }, 'Smoke job succeeded');
} finally {
  await queue.close();
  await events.close();
  redis.disconnect();
  eventsRedis.disconnect();
}
