import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';

import type { Role } from '@insource/shared';
import { buildApp } from './app.js';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createLogger } from './logging.js';
import { AuthService } from './modules/auth/index.js';
import { UsersService } from './modules/users/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { createRedis } from './redis.js';

if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const storage = mkdtempSync(join(tmpdir(), 'insource-admin-test-'));
const config = parseConfig({ ...process.env, STORAGE_ROOT: storage });
if (
  !config.MYSQL_DATABASE.endsWith('_test') ||
  ![config.MYSQL_HOST, config.SMTP_HOST, new URL(config.REDIS_URL).hostname].every(
    (host) => host === 'localhost' || host === '127.0.0.1',
  )
)
  throw new Error('Only local isolated services may be used');
const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });
const db = createDatabase(config);
const redis = createRedis(config, logger);
const auth = new AuthService(config, db, redis, new UsersService(db));
const password = randomUUID() + '!Secret1';
let app: FastifyInstance;
let hash: string;
let nextIp = 1;

beforeAll(async () => {
  await redis.connect();
  await migrate(db);
  await auth.initialize();
  hash = await auth.passwords.hash(password);
  app = await buildApp(
    config,
    logger,
    { mysql: () => db.ping(), redis: () => redis.ping() },
    auth,
    createOrganizationRuntime(db, auth),
  );
});

afterAll(async () => {
  await app?.close();
  redis.disconnect();
  await db.close();
  await rm(storage, { recursive: true, force: true });
});

function browser() {
  const cookies: Record<string, string> = {};
  const remoteAddress = '127.4.0.' + nextIp++;
  async function send(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    path: string,
    payload?: object,
    token?: string,
  ) {
    const response = await app.inject({
      method,
      url: '/api/v1' + path,
      remoteAddress,
      cookies,
      payload,
      headers: { origin: config.CORS_ORIGINS[0], ...(token ? { 'x-csrf-token': token } : {}) },
    });
    for (const cookie of response.cookies) {
      if (cookie.value) cookies[cookie.name] = cookie.value;
      else delete cookies[cookie.name];
    }
    return response;
  }
  return {
    send,
    get: (path: string) => send('GET', path),
    async write(path: string, payload: object, method: 'POST' | 'PATCH' | 'PUT' = 'POST') {
      const csrf = await send('GET', '/auth/csrf');
      return send(method, path, payload, csrf.json().csrfToken);
    },
  };
}

async function principal(role: Role) {
  const id = randomUUID();
  const email = id + '@administration.test';
  await db.pool.execute(
    "INSERT INTO users(public_id,role,email,email_normalized,password_hash,status,email_verified_at) VALUES (?,?,?,?,?,'ACTIVE',UTC_TIMESTAMP(3))",
    [id, role, email, email, hash],
  );
  const session = browser();
  expect((await session.write('/auth/login', { email, password })).statusCode).toBe(200);
  return { id, email, ...session };
}

it('creates one conversation and one message for concurrent retries', async () => {
  const a = await principal('CLIENT'),
    csrf = (await a.get('/auth/csrf')).json().csrfToken;
  const created = await Promise.all([
    a.send('POST', '/support/me', {}, csrf),
    a.send('POST', '/support/me', {}, csrf),
  ]);
  const id = created[0]!.json().conversationId;
  expect(created.map((x) => x.json().conversationId)).toEqual([id, id]);
  const input = {
    clientMessageId: randomUUID(),
    body: 'Здравствуйте, помогите с настройкой профиля.',
  };
  const token = (await a.get('/auth/csrf')).json().csrfToken;
  const sent = await Promise.all([
    a.send('POST', '/support/' + id + '/messages', input, token),
    a.send('POST', '/support/' + id + '/messages', input, token),
  ]);
  expect(sent.map((x) => x.statusCode)).toEqual([200, 200]);
  expect(sent[0]!.json().message.id).toBe(sent[1]!.json().message.id);
  const history = (await a.get('/support/' + id + '/messages')).json();
  expect(history.messages).toHaveLength(1);
  expect(history.messages[0].author.id).toBe(a.id);
});
it('isolates login history while support retains history and any staff can reply', async () => {
  const a = await principal('CLIENT'),
    id = (await a.write('/support/me', {})).json().conversationId;
  await a.write('/support/' + id + '/messages', {
    clientMessageId: randomUUID(),
    body: 'Предыдущий вход',
  });
  const b = browser();
  expect((await b.write('/auth/login', { email: a.email, password })).statusCode).toBe(200);
  expect((await a.get('/support/' + id + '/messages')).statusCode).toBe(401);
  await b.write('/support/me', {});
  expect((await b.get('/support/' + id + '/messages')).json().messages).toEqual([]);
  const early = await principal('PLATFORM_SUPPORT');
  await early.write(
    '/support/' +
      id +
      '/messages?platformReason=' +
      encodeURIComponent('Ответ пользователю после нового входа'),
    { clientMessageId: randomUUID(), body: 'Ответ до открытия окна поддержки' },
  );
  expect((await b.get('/support/' + id + '/messages')).json().messages).toHaveLength(1);

  await b.write('/support/' + id + '/messages', {
    clientMessageId: randomUUID(),
    body: 'Новый вход',
  });
  for (let i = 0; i < 2; i++) {
    const staff = await principal('PLATFORM_SUPPORT');
    const path =
      '/support/' +
      id +
      '/messages?platformReason=' +
      encodeURIComponent('Консультация пользователя по работе платформы');
    expect(
      (await staff.write(path, { clientMessageId: randomUUID(), body: 'Ответ поддержки ' + i }))
        .statusCode,
    ).toBe(200);
    expect((await staff.get(path)).json().messages.length).toBeGreaterThanOrEqual(3);
  }
  const messages = (await b.get('/support/' + id + '/messages')).json().messages;
  expect(messages).toHaveLength(4);
  expect(messages.some((m: { body: string }) => m.body === 'Предыдущий вход')).toBe(false);
});
it('enforces IDOR, audited platform access, administrator read only and CSRF', async () => {
  const a = await principal('CLIENT'),
    other = await principal('CLIENT'),
    staff = await principal('PLATFORM_SUPPORT'),
    admin = await principal('PLATFORM_ADMIN');
  const id = (await a.write('/support/me', {})).json().conversationId,
    path = '/support/' + id + '/messages',
    payload = { clientMessageId: randomUUID(), body: 'Сообщение' };
  expect((await other.get(path)).statusCode).toBe(404);
  expect((await other.write(path, payload)).statusCode).toBe(404);
  expect((await other.get('/support/')).statusCode).toBe(403);
  expect((await staff.get(path)).statusCode).toBe(400);
  const scoped =
    path + '?platformReason=' + encodeURIComponent('Проверка обращения пользователя платформы');
  expect((await admin.get(scoped)).statusCode).toBe(200);
  expect((await admin.write(scoped, payload)).statusCode).toBe(403);
  expect((await a.send('POST', path, payload)).statusCode).toBe(403);
  expect((await a.write(path, { ...payload, body: '' })).statusCode).toBe(400);
});
it('preserves authorship and BLOCKED read-only without permitting old-session retry disclosure', async () => {
  const a = await principal('CLIENT'),
    id = (await a.write('/support/me', {})).json().conversationId,
    path = '/support/' + id + '/messages';
  const payload = { clientMessageId: randomUUID(), body: 'Сохранить историю' };
  await a.write(path, payload);
  const b = browser();
  await b.write('/auth/login', { email: a.email, password });
  await b.write('/support/me', {});
  expect((await b.write(path, payload)).statusCode).toBe(409);
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE public_id=?", [a.id]);
  expect((await b.get(path)).statusCode).toBe(200);
  expect((await b.write(path, { ...payload, clientMessageId: randomUUID() })).statusCode).toBe(403);
  const staff = await principal('PLATFORM_SUPPORT');
  const records = (
    await staff.get(
      path +
        '?platformReason=' +
        encodeURIComponent('Проверка сохранности истории после блокировки'),
    )
  ).json();
  expect(records.messages[0].body).toBe(payload.body);
  expect(records.messages[0].author.id).toBe(a.id);
});
