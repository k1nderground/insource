import { z } from 'zod';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { createLogger } from './logging.js';
import { createRedis } from './redis.js';
import { UsersService } from './modules/users/index.js';
import { AuthService } from './modules/auth/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { NotificationDelivery } from './modules/notifications/index.js';
const args = process.argv.slice(2),
  id = z.uuid().parse(args[args.indexOf('--id') + 1]),
  reason = z
    .string()
    .trim()
    .min(10)
    .max(1000)
    .parse(args[args.indexOf('--reason') + 1]);
if (!args.includes('--id') || !args.includes('--reason'))
  throw new Error('Use --id UUID --reason text');
const config = parseConfig(process.env),
  db = createDatabase(config),
  redis = createRedis(config, createLogger(config)),
  users = new UsersService(db),
  auth = new AuthService(config, db, redis, users);
try {
  await new NotificationDelivery(
    db,
    createOrganizationRuntime(db, auth).organizations,
    users,
  ).retry(id, reason);
  console.log('Dead event returned to the durable pending queue; audit recorded');
} finally {
  redis.disconnect();
  await db.close();
}
