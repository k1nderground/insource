import type { Redis } from 'ioredis';

export const workerHeartbeatKey = (database: string) => 'insource:worker:ready:' + database;

export function startWorkerHeartbeat(redis: Redis, database: string) {
  const pulse = () => {
    if (redis.status === 'ready')
      void redis.set(workerHeartbeatKey(database), '1', 'EX', 30).catch(() => {});
  };
  pulse();
  const interval = setInterval(pulse, 10000);
  interval.unref();
  return () => clearInterval(interval);
}
