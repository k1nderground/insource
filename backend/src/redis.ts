import { Redis } from 'ioredis';
import type { Config } from './config.js';
import type { Logger } from 'pino';
export function createRedis(config: Config, logger: Logger, worker = false) {
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: worker ? null : 1,
    connectTimeout: 3000,
    lazyConnect: true,
    enableOfflineQueue: worker,
  });
  redis.on('error', () => logger.error({ component: 'redis' }, 'Redis connection error'));
  return redis;
}
