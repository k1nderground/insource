import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
const source = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
const values = Object.fromEntries(
  source
    .split('\n')
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const at = line.indexOf('=');
      return [line.slice(0, at), line.slice(at + 1)];
    }),
);
Object.assign(values, {
  MYSQL_DATABASE: 'insource_identity_test',
  MYSQL_PORT: '3318',
  MYSQL_PUBLISHED_PORT: '3318',
  REDIS_PUBLISHED_PORT: '6391',
  BACKEND_PUBLISHED_PORT: '3012',
  FRONTEND_PUBLISHED_PORT: '5184',
  NGINX_PUBLISHED_PORT: '8082',
  MAILPIT_PUBLISHED_PORT: '8026',
  SMTP_PUBLISHED_PORT: '1126',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1126',
  COMPOSE_SMTP_HOST: 'mailpit',
  COMPOSE_SMTP_PORT: '1025',
  AUTH_APP_URL: 'http://localhost:8082',
  AUTH_PRODUCTION_APP_URL: 'http://localhost:8082',
  CORS_ORIGINS: 'http://localhost:8082,http://localhost:5184',
  DOCKER_SUBNET: '172.28.20.0/24',
  NGINX_PRIVATE_IP: '172.28.20.10',
  INSOURCE_ENV_FILE: '.test-runtime/stage2.env',
  AUTH_COOKIE_NAME: 'insource_identity_test',
  AUTH_ARGON_MEMORY: '19456',
});
for (const key of [
  'MYSQL_PASSWORD',
  'MYSQL_ROOT_PASSWORD',
  'REDIS_PASSWORD',
  'APP_SECRET',
  'AUTH_TOKEN_SECRET',
])
  values[key] = randomBytes(32).toString('hex');
values.REDIS_URL = `redis://:${values.REDIS_PASSWORD}@127.0.0.1:6391/0`;
await mkdir(new URL('../.test-runtime/', import.meta.url), { recursive: true });
await writeFile(
  new URL('../.test-runtime/stage2.env', import.meta.url),
  Object.entries(values)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n') + '\n',
  { flag: 'wx', mode: 0o600 },
);
console.log('Created private .test-runtime/stage2.env; existing files are never overwritten.');
