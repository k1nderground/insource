import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'));
assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST));
const db = process.env.NOTIFICATION_TEST_DATABASE || 'insource_notifications_test',
  user = process.env.MYSQL_USER;
assert.match(db, /^[a-zA-Z0-9_]{1,64}$/);
assert.ok(db.endsWith('notifications_test'));
assert.match(user || '', /^[a-zA-Z0-9_]+$/);
execFileSync(
  'docker',
  [
    'compose',
    '-p',
    'insource-auth-test',
    '--env-file',
    '.test-runtime/stage2.env',
    '-f',
    'docker-compose.yml',
    '-f',
    'docker-compose.production.yml',
    'exec',
    '-T',
    'mysql',
    'sh',
    '-c',
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot',
  ],
  {
    input: `CREATE DATABASE IF NOT EXISTS \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci; GRANT ALL PRIVILEGES ON \`${db}\`.* TO '${user}'@'%';`,
    stdio: ['pipe', 'inherit', 'inherit'],
  },
);
console.log('Dedicated notification test database is ready; existing databases/data unchanged');
