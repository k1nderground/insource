import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { createRedis } from './redis.js';
import { createLogger } from './logging.js';
import { UsersService } from './modules/users/index.js';
import { AuthService } from './modules/auth/index.js';
import { emailSchema } from '@insource/shared';
import { createInterface } from 'node:readline/promises';
if (!process.stdin.isTTY) throw new Error('Bootstrap requires an interactive terminal');
const prompt = createInterface({ input: process.stdin, output: process.stdout });
try {
  const email = emailSchema.parse(
    await prompt.question('Email of the first platform administrator: '),
  );
  if (
    (await prompt.question(
      'Type CREATE FIRST ADMIN to create a pending administrator and send activation: ',
    )) !== 'CREATE FIRST ADMIN'
  )
    throw new Error('Bootstrap cancelled');
  const config = parseConfig(process.env);
  const db = createDatabase(config);
  const redis = createRedis(config, createLogger(config));
  try {
    const service = new AuthService(config, db, redis, new UsersService(db));
    await service.bootstrap(email);
    console.log(
      'Pending administrator created. Activate through the configured email service. No password was set.',
    );
  } finally {
    redis.disconnect();
    await db.close();
  }
} finally {
  prompt.close();
}
