import { parseConfig } from '../config.js';
import { createLogger } from '../logging.js';
import { createDatabase } from './index.js';
import { migrate } from './migrate.js';
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDatabase(config);
try {
  await migrate(db);
  logger.info('Migrations applied');
} catch (err) {
  logger.error(
    {
      reason:
        err instanceof Error && !('sql' in err)
          ? err.message
          : 'Database migration failure; inspect schema and migration status',
    },
    'Migration failed',
  );
  process.exitCode = 1;
} finally {
  await db.close();
}
