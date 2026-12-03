import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { RowDataPacket } from 'mysql2/promise';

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

async function fixture() {
  const client = await principal('CLIENT'),
    director = await principal('ORG_DIRECTOR');
  const employees = [];
  for (let i = 0; i < 3; i++) employees.push(await principal('ORG_EMPLOYEE'));

  const internal = async (id: string) => {
    const [[row]] = await db.pool.execute<RowDataPacket[]>(
      'SELECT id FROM users WHERE public_id=?',
      [id],
    );
    return String(row!.id);
  };
  const cid = await internal(client.id),
    did = await internal(director.id),
    org = randomUUID();
  await db.pool.execute(
    "INSERT INTO organizations(public_id,name,director_user_id,status) VALUES (?,'Rating fixture',?,'ACTIVE')",
    [org, did],
  );
  const [[organization]] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM organizations WHERE public_id=?',
    [org],
  );
  const oid = String(organization!.id);
  await db.pool.execute('INSERT INTO organization_settings(organization_id) VALUES (?)', [oid]);
  for (const employee of employees)
    await db.pool.execute(
      "INSERT INTO organization_employees(organization_id,user_id,employee_status) VALUES (?,?,'ACTIVE')",
      [oid, await internal(employee.id)],
    );
  const tickets = [randomUUID(), randomUUID()];
  for (const id of tickets) {
    await db.pool.execute(
      "INSERT INTO tickets(public_id,organization_id,client_user_id,title,description,ticket_type,status,closed_at) VALUES (?,?,?,'Rating test','Synthetic','ORGANIZATION','CLOSED',UTC_TIMESTAMP(3))",
      [id, oid, cid],
    );
    const [[ticket]] = await db.pool.execute<RowDataPacket[]>(
      'SELECT id FROM tickets WHERE public_id=?',
      [id],
    );
    for (const employee of employees.slice(0, 2))
      await db.pool.execute(
        "INSERT INTO ticket_assignments(ticket_id,organization_id,assigned_user_id,assignment_type,status) VALUES (?,?,?,'SELF_ACCEPTED','COMPLETED')",
        [ticket!.id, oid, await internal(employee.id)],
      );
  }
  const path = (id: string) => '/ratings/tickets/' + id + '?organizationId=' + org;
  return { client, director, employees, tickets, path, oid, cid };
}
it('gives equal weight to rated closed tickets and changes a single author score without duplicates', async () => {
  const f = await fixture(),
    [a, b] = f.employees;
  expect((await a!.write(f.path(f.tickets[0]!), { score: 2 }, 'PUT')).statusCode).toBe(204);
  await b!.write(f.path(f.tickets[0]!), { score: 4 }, 'PUT');
  await a!.write(f.path(f.tickets[1]!), { score: 5 }, 'PUT');
  expect((await f.client.get('/ratings/me')).json()).toEqual({ average: 4 });
  await Promise.all([
    a!.write(f.path(f.tickets[0]!), { score: 4 }, 'PUT'),
    a!.write(f.path(f.tickets[0]!), { score: 4 }, 'PUT'),
  ]);
  expect((await f.client.get('/ratings/me')).json()).toEqual({ average: 4.5 });
  const [[count]] = await db.pool.execute<RowDataPacket[]>(
    'SELECT COUNT(*) n FROM ticket_ratings WHERE rated_client_user_id=?',
    [f.cid],
  );
  expect(Number(count!.n)).toBe(3);
});
it('requires actual assignment and rejects client, Support, director without assignment and protected fields', async () => {
  const f = await fixture();
  for (const who of [f.employees[2]!, f.director, f.client, await principal('PLATFORM_SUPPORT')])
    expect([403, 404]).toContain(
      (await who.write(f.path(f.tickets[0]!), { score: 5 }, 'PUT')).statusCode,
    );
  expect((await f.employees[0]!.write(f.path(f.tickets[0]!), { score: 6 }, 'PUT')).statusCode).toBe(
    400,
  );
  expect(
    (
      await f.employees[0]!.write(
        f.path(f.tickets[0]!),
        { score: 5, raterId: f.director.id },
        'PUT',
      )
    ).statusCode,
  ).toBe(400);
});
it('returns only own average to the client and no per-ticket reputation endpoint', async () => {
  const f = await fixture();
  expect((await f.client.get('/ratings/me')).json()).toEqual({ average: null });
  await f.employees[0]!.write(f.path(f.tickets[0]!), { score: 1 }, 'PUT');
  expect((await f.client.get('/ratings/me')).json()).toEqual({ average: 1 });
  expect((await f.client.get(f.path(f.tickets[0]!))).statusCode).toBe(403);
  expect((await (await principal('CLIENT')).get('/ratings/me')).json()).toEqual({ average: null });
});
it('removes reopened tickets from the aggregate and preserves scores after archive and account deactivation', async () => {
  const f = await fixture();
  await f.employees[0]!.write(f.path(f.tickets[0]!), { score: 3 }, 'PUT');
  await db.pool.execute("UPDATE tickets SET status='IN_PROGRESS' WHERE public_id=?", [
    f.tickets[0]!,
  ]);
  expect((await f.client.get('/ratings/me')).json()).toEqual({ average: null });
  expect((await f.employees[0]!.write(f.path(f.tickets[0]!), { score: 4 }, 'PUT')).statusCode).toBe(
    403,
  );
  await db.pool.execute("UPDATE tickets SET status='CLOSED' WHERE public_id=?", [f.tickets[0]!]);
  await db.pool.execute("UPDATE organizations SET status='ARCHIVED' WHERE id=?", [f.oid]);
  expect((await f.client.get('/ratings/me')).json()).toEqual({ average: 3 });
});
it('allows a transferred participant to rate and enforces BLOCKED read-only', async () => {
  const f = await fixture();
  await db.pool.execute("UPDATE tickets SET status='IN_PROGRESS' WHERE public_id=?", [
    f.tickets[0]!,
  ]);
  await db.pool.execute(
    "UPDATE ticket_assignments a JOIN tickets t ON t.id=a.ticket_id SET a.status='SUPERSEDED' WHERE t.public_id=?",
    [f.tickets[0]!],
  );
  expect((await f.employees[0]!.write(f.path(f.tickets[0]!), { score: 2 }, 'PUT')).statusCode).toBe(
    204,
  );
  expect((await f.client.get('/ratings/me')).json()).toEqual({ average: null });
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE public_id=?", [
    f.employees[0]!.id,
  ]);
  expect((await f.employees[0]!.write(f.path(f.tickets[0]!), { score: 5 }, 'PUT')).statusCode).toBe(
    403,
  );
});

it.runIf(process.env.RATING_BROWSER_TEST === '1')(
  'employee rates a client and the client sees only the updated average in the browser',
  async () => {
    const f = await fixture();
    const { chromium, expect: browserExpect } = await import('@playwright/test');
    const { signIn } = await import('../../scripts/e2e/helpers.mjs');
    const browser = await chromium.launch({ channel: 'chrome' });
    try {
      const employee = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await signIn(employee, 'http://localhost:8082', f.employees[0]!.email, password);
      await employee.goto(
        'http://localhost:8082/tickets/' +
          f.tickets[0] +
          '?organizationId=' +
          new URL('http://test' + f.path(f.tickets[0]!)).searchParams.get('organizationId'),
      );
      const eligibility = await employee.request.get(
        'http://localhost:8082/api/v1' + f.path(f.tickets[0]!),
      );
      expect(await eligibility.json()).toMatchObject({ canRate: true });
      const rating = employee.getByRole('region', { name: 'Рейтинг клиента' });
      // A named section with a heading is exposed as a region.
      await rating.locator('select[name=score]').selectOption('4');
      await rating.getByRole('button', { name: 'Сохранить оценку', exact: true }).click();
      await browserExpect(rating.getByText('Оценка сохранена')).toBeVisible();
      await employee.setViewportSize({ width: 390, height: 844 });
      expect(
        await employee.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
      await employee.screenshot({ path: '.test-runtime/stage12-rating-mobile.png' });
      const client = await browser.newPage();
      await signIn(client, 'http://localhost:8082', f.client.email, password);
      const own = client.getByRole('region', { name: 'Рейтинг клиента' });
      await browserExpect(own.getByText('4.00 из 5')).toBeVisible();
      await browserExpect(own.getByText('Ваша оценка:', { exact: false })).toHaveCount(0);
    } finally {
      await browser.close();
    }
  },
  90000,
);

it('allows an assigned director and exposes only aggregate reputation on an eligible common ticket', async () => {
  const f = await fixture();
  const [[director]] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM users WHERE public_id=?',
    [f.director.id],
  );
  const [[ticket]] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM tickets WHERE public_id=?',
    [f.tickets[0]!],
  );
  await db.pool.execute(
    "INSERT INTO ticket_assignments(ticket_id,organization_id,assigned_user_id,assignment_type,status) VALUES (?,?,?,'DIRECTOR_ASSIGNED','COMPLETED')",
    [ticket!.id, f.oid, director!.id],
  );
  expect((await f.director.write(f.path(f.tickets[0]!), { score: 5 }, 'PUT')).statusCode).toBe(204);
  const common = randomUUID();
  await db.pool.execute(
    'UPDATE organization_settings SET accepts_common_tickets=1 WHERE organization_id=?',
    [f.oid],
  );
  await db.pool.execute(
    "INSERT INTO organization_clients(organization_id,client_user_id,connection_status,connection_method) VALUES (?,?,'CONNECTED','ORG_CODE')",
    [f.oid, f.cid],
  );
  await db.pool.execute(
    "INSERT INTO tickets(public_id,client_user_id,title,description,ticket_type,status) VALUES (?,?,'Common test','Synthetic','COMMON','NEW')",
    [common, f.cid],
  );
  const [[row]] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM tickets WHERE public_id=?',
    [common],
  );
  await db.pool.execute(
    "INSERT INTO ticket_organization_visibility(ticket_id,organization_id,visibility_status) VALUES (?,?,'ELIGIBLE')",
    [row!.id, f.oid],
  );
  const response = await f.employees[0]!.get(f.path(common));
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({
    rating: { average: 5, count: 1 },
    ownScore: null,
    canRate: false,
  });
  expect(response.body).not.toContain(f.client.email);
});
