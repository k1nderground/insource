import { testSubscription } from '../../scripts/test-billing-fixtures.mjs';
import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Role, TicketView, TicketChangedEvent } from '@insource/shared';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createRedis } from './redis.js';
import { createLogger } from './logging.js';
import { UsersService } from './modules/users/index.js';
import { AuthService } from './modules/auth/index.js';
import { AssignmentsService } from './modules/assignments/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { TicketRepository } from './modules/tickets/repository.js';
import { buildApp } from './app.js';
if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const source = parseConfig(process.env);
if (
  !source.MYSQL_DATABASE.endsWith('_test') ||
  !['localhost', '127.0.0.1'].includes(source.MYSQL_HOST)
)
  throw new Error('Only an isolated local *_test database');
// Functional checks isolate business concurrency from separately tested rate limiting.
const config = { ...source, HTTP_RATE_LIMIT: 10000 },
  db = createDatabase(config),
  logger = createLogger({ ...config, LOG_LEVEL: 'silent' }),
  redis = createRedis(config, logger),
  auth = new AuthService(config, db, redis, new UsersService(db)),
  runtime = createOrganizationRuntime(db, auth),
  events = new EventEmitter();
const published: TicketChangedEvent[] = [];
events.on('tickets.changed.v1', (event) => published.push(event));
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
let app: FastifyInstance,
  hash = '',
  ip = 1;
class Browser {
  cookies: Record<string, string> = {};
  address = `127.5.0.${ip++}`;
  async request(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    csrf = true,
  ) {
    const headers: Record<string, string> = { origin: config.CORS_ORIGINS[0]! };
    if (method !== 'GET' && csrf) {
      const c = await this.request('GET', '/auth/csrf');
      headers['x-csrf-token'] = c.json().csrfToken;
    }
    const r = await app.inject({
      method,
      url: `/api/v1${path}`,
      remoteAddress: this.address,
      cookies: this.cookies,
      headers,
      ...(body === undefined ? {} : { payload: body as object }),
    });
    for (const c of r.cookies) {
      if (c.value) this.cookies[c.name] = c.value;
      else delete this.cookies[c.name];
    }
    return r;
  }
}
interface User {
  id: string;
  publicId: string;
  email: string;
  browser: Browser;
}
interface Org {
  id: string;
  publicId: string;
  director: User;
}
let a: Org,
  b: Org,
  c: Org,
  employee: User,
  second: User,
  other: User,
  foreign: User,
  client: User,
  stranger: User,
  support: User,
  admin: User;
let employeeSeat: string,
  secondSeat: string,
  foreignSeat: string,
  category: string,
  secondCategory: string,
  foreignCategory: string;
async function user(role: Role): Promise<User> {
  const email = `ticket-${randomUUID()}@identity.test`,
    publicId = randomUUID();
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO users(public_id,role,email,email_normalized,password_hash,first_name,last_name,company_name,phone,status,email_verified_at) VALUES (?,?,?,?,?,'Test','Person','Private Company','+70000000001','ACTIVE',UTC_TIMESTAMP(3))",
    [publicId, role, email, email, hash],
  );
  const browser = new Browser();
  const response = await browser.request('POST', '/auth/login', { email, password: PASSWORD });
  expect(response.statusCode, response.body).toBe(200);
  return { id: String(r.insertId), publicId, email, browser };
}
async function organization(): Promise<Org> {
  const director = await user('ORG_DIRECTOR'),
    publicId = randomUUID();
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO organizations(public_id,name,director_user_id,status) VALUES (?,'Ticket fixture organization',?,'ACTIVE')",
    [publicId, director.id],
  );
  const id = String(r.insertId);
  await db.pool.execute(
    'INSERT INTO organization_settings(organization_id,accepts_common_tickets) VALUES (?,1)',
    [id],
  );
  await testSubscription(db, id);
  return { id, publicId, director };
}
async function seat(org: Org, u: User) {
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO organization_employees(organization_id,user_id,employee_status,activated_at) VALUES (?,?,'ACTIVE',UTC_TIMESTAMP(3))",
    [org.id, u.id],
  );
  return String(r.insertId);
}
async function connect(org: Org, u: User) {
  await db.pool.execute(
    "INSERT INTO organization_clients(organization_id,client_user_id,connection_status,connection_method,connected_at) VALUES (?,?,'CONNECTED','ORG_CODE',UTC_TIMESTAMP(3))",
    [org.id, u.id],
  );
}
function path(t: TicketView, org?: Org, tail = '') {
  return `/tickets/${t.id}${tail}${org ? `?organizationId=${org.publicId}` : ''}`;
}
async function create(common = false, overrides: Record<string, unknown> = {}, who = client) {
  const r = await who.browser.request('POST', '/tickets/', {
    title: `Issue ${randomUUID()}`,
    description: 'A real infrastructure-backed ticket',
    ticketType: common ? 'COMMON' : 'ORGANIZATION',
    ...(common ? {} : { organizationId: a.publicId, categoryId: category }),
    priority: 'NORMAL',
    desiredDeadline: null,
    ...overrides,
  });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().ticket as TicketView;
}
async function action(
  who: User,
  t: TicketView,
  name: string,
  org?: Org,
  extra: Record<string, unknown> = {},
  status = 200,
) {
  const r = await who.browser.request('POST', path(t, org, `/actions/${name}`), {
    version: t.version,
    ...extra,
  });
  expect(r.statusCode, r.body).toBe(status);
  return r.json().ticket as TicketView;
}
async function read(who: User, t: TicketView, org?: Org) {
  const r = await who.browser.request('GET', path(t, org));
  expect(r.statusCode, r.body).toBe(200);
  return r.json().ticket as TicketView;
}
async function accepted() {
  return action(employee, await create(), 'accept', a);
}
async function completed() {
  return action(employee, await accepted(), 'complete', a);
}
beforeAll(async () => {
  await redis.connect();
  await migrate(db);
  await auth.initialize();
  hash = await auth.passwords.hash(PASSWORD);
  app = await buildApp(
    config,
    logger,
    { mysql: () => db.ping(), redis: () => redis.ping() },
    auth,
    runtime,
    events,
  );
  a = await organization();
  b = await organization();
  c = await organization();
  employee = await user('ORG_EMPLOYEE');
  second = await user('ORG_EMPLOYEE');
  other = await user('ORG_EMPLOYEE');
  foreign = await user('ORG_EMPLOYEE');
  employeeSeat = await seat(a, employee);
  secondSeat = await seat(a, second);
  await seat(b, other);
  foreignSeat = await seat(c, foreign);
  client = await user('CLIENT');
  stranger = await user('CLIENT');
  support = await user('PLATFORM_SUPPORT');
  admin = await user('PLATFORM_ADMIN');
  await connect(a, client);
  await connect(b, client);
  await connect(a, stranger);
  await connect(c, stranger);
  const [cat] = await db.pool.execute<ResultSetHeader>(
    'INSERT INTO ticket_categories(organization_id,name) VALUES (?,?)',
    [a.id, `Hardware ${randomUUID()}`],
  );
  category = String(cat.insertId);
  const [cat2] = await db.pool.execute<ResultSetHeader>(
    'INSERT INTO ticket_categories(organization_id,name) VALUES (?,?)',
    [a.id, `Software ${randomUUID()}`],
  );
  secondCategory = String(cat2.insertId);
  const [cat3] = await db.pool.execute<ResultSetHeader>(
    'INSERT INTO ticket_categories(organization_id,name) VALUES (?,?)',
    [c.id, `Foreign ${randomUUID()}`],
  );
  foreignCategory = String(cat3.insertId);
});
afterAll(async () => {
  await app?.close();
  redis.disconnect();
  await db.close();
});
it('creates an organization ticket and a visible immutable CREATED history snapshot', async () => {
  const t = await create();
  expect(t.status).toBe('NEW');
  expect(t.version).toBe(1);
  expect(t.category?.id).toBe(category);
  const h = await client.browser.request('GET', path(t, undefined, '/history'));
  expect(h.json().history[0]).toMatchObject({
    event: 'CREATED',
    newStatus: 'NEW',
    actor: { role: 'CLIENT' },
  });
  expect(published.some((e) => e.ticketId === t.id && e.event === 'CREATED')).toBe(true);
});
it('keeps uploaded description images private until acceptance and copies them on client transfer', async () => {
  const request = async (data: Buffer) => {
    const csrf = await client.browser.request('GET', '/auth/csrf');
    const boundary = 'fixture' + randomUUID();
    const ticket = {
      title: 'Image fixture',
      description: 'Screenshot for the subscriber',
      ticketType: 'COMMON',
      priority: 'NORMAL',
    };
    const prefix = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="ticket"\r\n\r\n${JSON.stringify(ticket)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="screen.png"\r\nContent-Type: image/png\r\n\r\n`,
    );
    return app.inject({
      method: 'POST',
      url: '/api/v1/tickets/',
      remoteAddress: client.browser.address,
      cookies: client.browser.cookies,
      headers: {
        origin: config.CORS_ORIGINS[0]!,
        'x-csrf-token': csrf.json().csrfToken,
        'content-type': 'multipart/form-data; boundary=' + boundary,
      },
      payload: Buffer.concat([prefix, data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    });
  };
  const invalid = await request(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
  expect(invalid.statusCode, invalid.body).toBe(415);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=',
    'base64',
  );
  const r = await request(png);
  expect(r.statusCode, r.body).toBe(201);
  const ticket = r.json().ticket as TicketView;
  const image = (who: User, target: TicketView, org?: Org) =>
    who.browser.request('GET', path(target, org, '/description-image'));
  expect((await image(client, ticket)).rawPayload).toEqual(png);
  expect((await image(employee, ticket, a)).statusCode).toBe(204);
  expect((await image(stranger, ticket)).statusCode).toBe(404);
  const owned = await action(employee, ticket, 'accept', a);
  expect((await image(employee, owned, a)).rawPayload).toEqual(png);
  const moved = await action(client, owned, 'move', undefined, {
    targetOrganizationId: b.publicId,
  });
  expect((await image(client, moved)).rawPayload).toEqual(png);
  expect((await image(employee, moved, a)).statusCode).toBe(404);
});

it('rejects invalid creation data, foreign categories and protected fields', async () => {
  for (const body of [
    { title: '' },
    { priority: 'URGENT' },
    { organization_id: c.id },
    { categoryId: foreignCategory },
    { desiredDeadline: 'not-a-date' },
  ]) {
    const r = await client.browser.request('POST', '/tickets/', {
      title: 'Valid',
      description: 'Valid',
      ticketType: 'ORGANIZATION',
      organizationId: a.publicId,
      priority: 'NORMAL',
      ...body,
    });
    expect(r.statusCode, r.body).toBe(400);
  }
});
it('denies unauthenticated creation and client ticket IDOR', async () => {
  const t = await create();
  expect((await new Browser().request('GET', '/tickets/')).statusCode).toBe(401);
  expect((await stranger.browser.request('GET', path(t))).statusCode).toBe(404);
  expect(
    (await stranger.browser.request('PATCH', path(t), { version: t.version, title: 'stolen' }))
      .statusCode,
  ).toBe(404);
});
it('requires a current approved client relationship with the selected organization', async () => {
  const r = await client.browser.request('POST', '/tickets/', {
    title: 'Valid',
    description: 'Valid',
    ticketType: 'ORGANIZATION',
    organizationId: c.publicId,
    priority: 'NORMAL',
  });
  expect(r.statusCode).toBe(404);
});
it('employee accepts a free ticket and exact replay creates no duplicate assignment', async () => {
  const t = await create(),
    first = await action(employee, t, 'accept', a),
    replay = await action(employee, t, 'accept', a);
  expect(first.status).toBe('IN_PROGRESS');
  expect(replay.version).toBe(first.version);
  const [rows] = await db.pool.execute<RowDataPacket[]>(
    'SELECT COUNT(*) n FROM ticket_assignments q JOIN tickets t ON t.id=q.ticket_id WHERE t.public_id=?',
    [t.id],
  );
  expect(Number(rows[0]!.n)).toBe(1);
});
it('two employees cannot accept the same free ticket concurrently', async () => {
  const t = await create();
  const r = await Promise.all([
    employee.browser.request('POST', path(t, a, '/actions/accept'), { version: t.version }),
    second.browser.request('POST', path(t, a, '/actions/accept'), { version: t.version }),
  ]);
  expect(r.map((v) => v.statusCode).sort()).toEqual([200, 409]);
});
it('director can assign and reassign only active employees of the same organization', async () => {
  const t = await create();
  await action(a.director, t, 'assign', a, { employeeId: foreignSeat }, 404);
  const assigned = await action(a.director, t, 'assign', a, { employeeId: employeeSeat });
  expect(assigned.assignee?.id).toBe(employee.publicId);
  const reassigned = await action(a.director, assigned, 'assign', a, { employeeId: secondSeat });
  expect(reassigned.assignee?.id).toBe(second.publicId);
  await action(employee, reassigned, 'complete', a, {}, 403);
});
it('current assignee transfers inside its own organization and old assignee loses mutation rights', async () => {
  const t = await accepted();
  const next = await action(employee, t, 'transfer', a, { employeeId: secondSeat });
  expect(next.assignee?.id).toBe(second.publicId);
  await action(employee, next, 'complete', a, {}, 403);
  expect((await action(second, next, 'complete', a)).status).toBe('AWAITING_CONFIRMATION');
});
it('employee decline requires a reason and returns the ticket to the organization pool', async () => {
  const t = await accepted();
  await action(employee, t, 'decline', a, {}, 400);
  const returned = await action(employee, t, 'decline', a, { reason: 'Not my area' });
  expect(returned.status).toBe('NEW');
  expect(returned.assignee).toBeNull();
  expect((await action(second, returned, 'accept', a)).assignee?.id).toBe(second.publicId);
});
it('completion waits indefinitely without an automatic close', async () => {
  const t = await completed();
  await db.pool.execute(
    'UPDATE tickets SET completed_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 365 DAY) WHERE public_id=?',
    [t.id],
  );
  expect((await read(client, t)).status).toBe('AWAITING_CONFIRMATION');
});
it('client rejects completion with a reason, employee resumes and client confirms closure', async () => {
  const t = await completed();
  await action(client, t, 'reject', undefined, {}, 400);
  const reopened = await action(client, t, 'reject', undefined, { reason: 'Still broken' });
  expect(reopened.status).toBe('IN_PROGRESS');
  const done = await action(employee, reopened, 'complete', a);
  const closed = await action(client, done, 'confirm');
  expect(closed.status).toBe('CLOSED');
  expect(closed.closedReason).toBe('CLIENT_CONFIRMED');
});
it('director may manually close awaiting confirmation only with a reason and no time gate', async () => {
  const t = await completed();
  await action(a.director, t, 'close', a, {}, 400);
  const closed = await action(a.director, t, 'close', a, {
    reason: 'Contacted client; issue resolved',
  });
  expect(closed.closedReason).toBe('DIRECTOR_CLOSED');
  await action(a.director, await accepted(), 'close', a, { reason: 'not waiting' }, 403);
});
it('client closes and reopens own ticket without assignee, preserving the accepted organization', async () => {
  const t = await accepted(),
    closed = await action(client, t, 'close', undefined, { reason: 'Pause work' }),
    opened = await action(client, closed, 'reopen');
  expect(opened.status).toBe('NEW');
  expect(opened.assignee).toBeNull();
  expect(opened.organizationId).toBe(a.publicId);
});
it('rejects unsupported transitions, raw status assignment and stale optimistic edits', async () => {
  const t = await create();
  await action(client, t, 'confirm', undefined, {}, 403);
  expect(
    (await client.browser.request('PATCH', path(t), { version: t.version, status: 'CLOSED' }))
      .statusCode,
  ).toBe(400);
  const updated = await client.browser.request('PATCH', path(t), {
    version: t.version,
    title: 'Updated title',
  });
  expect(updated.statusCode).toBe(200);
  expect(
    (await client.browser.request('PATCH', path(t), { version: t.version, title: 'Lost update' }))
      .statusCode,
  ).toBe(409);
});
it('client edits NEW text and informational deadline; director alone changes priority/category', async () => {
  const t = await create(),
    past = '2020-01-01T00:00:00.000Z';
  const r = await client.browser.request('PATCH', path(t), {
    version: t.version,
    desiredDeadline: past,
  });
  expect(r.statusCode).toBe(200);
  let current = r.json().ticket as TicketView;
  expect(current.overdue).toBe(true);
  expect(
    (
      await client.browser.request('PATCH', path(current), {
        version: current.version,
        priority: 'CRITICAL',
      })
    ).statusCode,
  ).toBe(403);
  const d = await a.director.browser.request('PATCH', path(current, a), {
    version: current.version,
    priority: 'CRITICAL',
    categoryId: secondCategory,
  });
  expect(d.statusCode, d.body).toBe(200);
  current = d.json().ticket;
  expect(current.category?.id).toBe(secondCategory);
  expect(current.priority).toBe('CRITICAL');
  current = await action(employee, current, 'accept', a);
  expect(
    (
      await client.browser.request('PATCH', path(current), {
        version: current.version,
        title: 'Too late',
      })
    ).statusCode,
  ).toBe(403);
});
it('pagination, search, filters and priority/deadline sorting apply within permitted scope', async () => {
  const unique = `filter-${randomUUID()}`;
  for (const [priority, deadline] of [
    ['LOW', '2035-01-01T00:00:00Z'],
    ['CRITICAL', '2030-01-01T00:00:00Z'],
    ['HIGH', '2033-01-01T00:00:00Z'],
  ])
    await create(false, { title: unique, priority, desiredDeadline: deadline });
  const r = await client.browser.request(
    'GET',
    `/tickets/?search=${unique}&pageSize=2&sort=priority&direction=desc`,
  );
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().total).toBe(3);
  expect(r.json().tickets.map((t: TicketView) => t.priority)).toEqual(['CRITICAL', 'HIGH']);
  const secondPage = await client.browser.request(
    'GET',
    `/tickets/?search=${unique}&pageSize=2&page=2&sort=deadline&direction=asc`,
  );
  expect(secondPage.json().tickets[0].priority).toBe('LOW');
  expect((await client.browser.request('GET', '/tickets/?pageSize=1000')).statusCode).toBe(400);
  expect(
    (await client.browser.request('GET', `/tickets/?search=${unique}&priority=LOW`)).json().total,
  ).toBe(1);
});
it('creates a common ticket without organization or timer, hiding contacts from eligible organizations', async () => {
  const t = await create(true);
  expect(t.organizationId).toBeNull();
  const visible = await read(employee, t, a);
  expect(visible.client).toEqual({ name: 'Test Person' });
  expect(JSON.stringify(visible)).not.toContain(client.email);
  expect(JSON.stringify(visible)).not.toContain('+70000000001');
  expect(JSON.stringify(visible)).not.toContain('Private Company');
  expect((await employee.browser.request('GET', path(t, a, '/history'))).statusCode).toBe(403);
  const [rows] = await db.pool.execute<RowDataPacket[]>(
    'SELECT common_wait_until FROM tickets WHERE public_id=?',
    [t.id],
  );
  expect(rows[0]!.common_wait_until).toBeNull();
});
it('an ancient common ticket remains available with no extension or expiration rule', async () => {
  const t = await create(true);
  await db.pool.execute(
    'UPDATE tickets SET created_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 10 YEAR),common_wait_until=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 YEAR) WHERE public_id=?',
    [t.id],
  );
  expect((await read(employee, t, a)).capabilities.accept).toBe(true);
  expect((await action(employee, t, 'accept', a)).status).toBe('IN_PROGRESS');
});
it('only one organization succeeds in concurrent common acceptance, and losers lose all access', async () => {
  const t = await create(true);
  const replies = await Promise.all([
    employee.browser.request('POST', path(t, a, '/actions/accept'), { version: t.version }),
    other.browser.request('POST', path(t, b, '/actions/accept'), { version: t.version }),
  ]);
  expect(replies.filter((r) => r.statusCode === 200)).toHaveLength(1);
  expect(replies.filter((r) => [404, 409].includes(r.statusCode))).toHaveLength(1);
  const winner = replies.find((r) => r.statusCode === 200)!.json().ticket as TicketView;
  const loser = winner.organizationId === a.publicId ? other : employee,
    loserOrg = winner.organizationId === a.publicId ? b : a;
  expect((await loser.browser.request('GET', path(winner, loserOrg))).statusCode).toBe(404);
  expect((await loser.browser.request('GET', path(winner, loserOrg, '/history'))).statusCode).toBe(
    404,
  );
  expect(winner.client.email).toBe(client.email);
});
it('common tickets are invisible to unrelated organizations even if they accept common work', async () => {
  const t = await create(true);
  expect((await foreign.browser.request('GET', path(t, c))).statusCode).toBe(404);
  const list = await foreign.browser.request('GET', `/tickets/?organizationId=${c.publicId}`);
  expect(list.json().tickets.some((r: TicketView) => r.id === t.id)).toBe(false);
});
it('turning common intake off hides waiting tickets and leaves accepted tickets accessible', async () => {
  const t = await create(true),
    active = await action(employee, await create(true), 'accept', a);
  await db.pool.execute(
    'UPDATE organization_settings SET accepts_common_tickets=0 WHERE organization_id=?',
    [a.id],
  );
  try {
    expect((await employee.browser.request('GET', path(t, a))).statusCode).toBe(404);
    expect((await read(employee, active, a)).id).toBe(active.id);
  } finally {
    await db.pool.execute(
      'UPDATE organization_settings SET accepts_common_tickets=1 WHERE organization_id=?',
      [a.id],
    );
  }
});
it('client cancellation removes a common ticket from all pools, and manual reopening restores eligible access', async () => {
  const t = await create(true),
    cancelled = await action(client, t, 'close', undefined, { reason: 'No longer needed' });
  expect(cancelled.closedReason).toBe('CLIENT_CANCELLED_COMMON');
  expect((await employee.browser.request('GET', path(t, a))).statusCode).toBe(404);
  const reopened = await action(client, cancelled, 'reopen');
  expect(reopened.status).toBe('NEW');
  expect((await read(employee, reopened, a)).id).toBe(t.id);
});
it('concurrent client cancellation and employee acceptance yields a single committed outcome', async () => {
  const t = await create(true);
  const r = await Promise.all([
    client.browser.request('POST', path(t, undefined, '/actions/close'), {
      version: t.version,
      reason: 'Cancel waiting',
    }),
    employee.browser.request('POST', path(t, a, '/actions/accept'), { version: t.version }),
  ]);
  expect(r.filter((v) => v.statusCode === 200)).toHaveLength(1);
  expect(r.filter((v) => [404, 409].includes(v.statusCode))).toHaveLength(1);
  const current = await read(client, t);
  expect(['CLOSED', 'IN_PROGRESS']).toContain(current.status);
});
it('director can accept a common ticket by assigning a local active employee atomically', async () => {
  const t = await create(true),
    assigned = await action(a.director, t, 'assign', a, { employeeId: employeeSeat });
  expect(assigned.organizationId).toBe(a.publicId);
  expect(assigned.assignee?.id).toBe(employee.publicId);
  expect((await other.browser.request('GET', path(t, b))).statusCode).toBe(404);
});
it('moving creates a new ticket with copied content, no copied history, and prevents reopening the source', async () => {
  const t = await accepted(),
    moved = await action(client, t, 'move', undefined, { targetOrganizationId: b.publicId });
  expect(moved.id).not.toBe(t.id);
  expect(moved.title).toBe(t.title);
  expect(moved.description).toBe(t.description);
  expect(moved.organizationId).toBe(b.publicId);
  expect(moved.status).toBe('NEW');
  const old = await read(client, t);
  expect(old.closedReason).toBe('CLIENT_MOVED');
  expect(old.capabilities.reopen).toBe(false);
  expect((await other.browser.request('GET', path(old, b))).statusCode).toBe(404);
  const history = await client.browser.request('GET', path(moved, undefined, '/history'));
  expect(history.json().history).toHaveLength(1);
});
it('blocked users retain reading but cannot change tickets or assignments', async () => {
  const t = await create();
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE id=?", [employee.id]);
  try {
    expect((await read(employee, t, a)).capabilities.accept).toBe(false);
    await action(employee, t, 'accept', a, {}, 403);
  } finally {
    await db.pool.execute("UPDATE users SET status='ACTIVE' WHERE id=?", [employee.id]);
  }
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE id=?", [client.id]);
  try {
    expect((await read(client, t)).capabilities.edit).toBe(false);
    expect(
      (await client.browser.request('PATCH', path(t), { version: t.version, title: 'blocked' }))
        .statusCode,
    ).toBe(403);
  } finally {
    await db.pool.execute("UPDATE users SET status='ACTIVE' WHERE id=?", [client.id]);
  }
});
it('organization block prevents mutations; archived ticket history is reserved for platform roles', async () => {
  const t = await create();
  await db.pool.execute("UPDATE organizations SET status='BLOCKED' WHERE id=?", [a.id]);
  try {
    expect((await read(employee, t, a)).capabilities.accept).toBe(false);
    await action(employee, t, 'accept', a, {}, 403);
  } finally {
    await db.pool.execute("UPDATE organizations SET status='ACTIVE' WHERE id=?", [a.id]);
  }
  await db.pool.execute("UPDATE organizations SET status='ARCHIVED' WHERE id=?", [a.id]);
  try {
    expect((await client.browser.request('GET', path(t))).statusCode).toBe(404);
    expect(
      (await client.browser.request('GET', '/tickets/'))
        .json()
        .tickets.some((r: TicketView) => r.id === t.id),
    ).toBe(false);
    expect((await a.director.browser.request('GET', path(t, a, '/history'))).statusCode).toBe(404);
    const history = await support.browser.request(
      'GET',
      path(t, undefined, '/history') + '?platformReason=Reviewing%20archived%20ticket%20history',
    );
    expect(history.statusCode, history.body).toBe(200);
  } finally {
    await db.pool.execute("UPDATE organizations SET status='ACTIVE' WHERE id=?", [a.id]);
  }
});
it('deactivation removes employee access while preserving assignment and ticket history', async () => {
  const t = await accepted();
  await db.pool.execute(
    "UPDATE organization_employees SET employee_status='DEACTIVATED' WHERE organization_id=? AND user_id=?",
    [a.id, employee.id],
  );
  try {
    expect((await employee.browser.request('GET', path(t, a))).statusCode).toBe(404);
    const history = await a.director.browser.request('GET', path(t, a, '/history'));
    expect(history.json().history.some((h: { event: string }) => h.event === 'ACCEPT')).toBe(true);
  } finally {
    await db.pool.execute(
      "UPDATE organization_employees SET employee_status='ACTIVE' WHERE organization_id=? AND user_id=?",
      [a.id, employee.id],
    );
  }
});
it('support and administrator have audited explicit system reads and no tenant mutations', async () => {
  const t = await create();
  for (const who of [support, admin]) {
    expect((await who.browser.request('GET', path(t))).statusCode).toBe(403);
    const r = await who.browser.request(
      'GET',
      `${path(t)}?platformReason=Investigating%20a%20support%20request`,
    );
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().ticket.capabilities.edit).toBe(false);
    await action(who, t, 'accept', a, {}, 403);
  }
  const list = await support.browser.request(
    'GET',
    '/tickets/?platformReason=Investigating%20a%20support%20request&pageSize=1',
  );
  expect(list.statusCode, list.body).toBe(200);
  const filters = new URLSearchParams({
    platformReason: 'Investigating a support request',
    organizationId: a.publicId,
    clientId: client.publicId,
    search: t.title,
  });
  const request = () => support.browser.request('GET', '/tickets/?' + filters.toString());
  expect((await request()).json().tickets).toEqual([expect.objectContaining({ id: t.id })]);
  filters.set('organizationId', b.publicId);
  expect((await request()).json().tickets).toEqual([]);
  filters.set('organizationId', a.publicId);
  filters.set('createdTo', '2000-01-01');
  expect((await request()).json().tickets).toEqual([]);
});
it('assignment failure rolls back status, history, active assignment and post-commit events', async () => {
  const t = await create(),
    before = published.filter((e) => e.ticketId === t.id).length,
    original = AssignmentsService.prototype.assign;
  const spy = vi
    .spyOn(AssignmentsService.prototype, 'assign')
    .mockImplementationOnce(async function (this: AssignmentsService, ...args) {
      await original.apply(this, args);
      throw new Error('Injected assignment failure');
    });
  try {
    const r = await employee.browser.request('POST', path(t, a, '/actions/accept'), {
      version: t.version,
    });
    expect(r.statusCode).toBe(500);
  } finally {
    spy.mockRestore();
  }
  const current = await read(client, t);
  expect(current.status).toBe('NEW');
  expect(current.version).toBe(t.version);
  const [rows] = await db.pool.execute<RowDataPacket[]>(
    'SELECT q.id FROM ticket_assignments q JOIN tickets t ON t.id=q.ticket_id WHERE t.public_id=?',
    [t.id],
  );
  expect(rows).toHaveLength(0);
  expect(published.filter((e) => e.ticketId === t.id)).toHaveLength(before);
});
it('CSRF and strict action fields reject state changes before execution', async () => {
  const t = await create();
  expect(
    (
      await employee.browser.request(
        'POST',
        path(t, a, '/actions/accept'),
        { version: t.version },
        false,
      )
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await employee.browser.request('POST', path(t, a, '/actions/accept'), {
        version: t.version,
        organization_id: c.id,
      })
    ).statusCode,
  ).toBe(400);
});
it('a newly connected organization becomes eligible for an already waiting common ticket', async () => {
  const org = await organization(),
    staff = await user('ORG_EMPLOYEE');
  await seat(org, staff);
  const t = await create(true);
  const code = await org.director.browser.request('POST', `/organizations/${org.publicId}/code`);
  await org.director.browser.request('PUT', `/organizations/${org.publicId}/settings`, {
    clientConnectionMode: 'AUTO',
    clientRegistrationEnabled: true,
    timezone: 'UTC',
    acceptsCommonTickets: true,
  });
  const connected = await client.browser.request('POST', '/clients/connections', {
    code: code.json().code,
  });
  expect(connected.statusCode, connected.body).toBe(200);
  expect((await read(staff, t, org)).id).toBe(t.id);
});
it('unconfirmed/disconnected client links cannot expose waiting common tickets', async () => {
  const t = await create(true);
  await db.pool.execute(
    "UPDATE organization_clients SET connection_status='DISCONNECTED' WHERE organization_id=? AND client_user_id=?",
    [a.id, client.id],
  );
  try {
    expect((await employee.browser.request('GET', path(t, a))).statusCode).toBe(404);
    const r = await employee.browser.request(
      'GET',
      `/tickets/?organizationId=${a.publicId}&search=${encodeURIComponent(t.title)}`,
    );
    expect(r.json().total).toBe(0);
  } finally {
    await db.pool.execute(
      "UPDATE organization_clients SET connection_status='CONNECTED' WHERE organization_id=? AND client_user_id=?",
      [a.id, client.id],
    );
  }
});
it('a common ticket waits even when all connected organizations have intake disabled', async () => {
  const connected = await db.pool.execute<RowDataPacket[]>(
    "SELECT organization_id FROM organization_clients WHERE client_user_id=? AND connection_status='CONNECTED'",
    [client.id],
  );
  const orgIds = connected[0].map((r) => String(r.organization_id));
  for (const id of orgIds)
    await db.pool.execute(
      'UPDATE organization_settings SET accepts_common_tickets=0 WHERE organization_id=?',
      [id],
    );
  try {
    const t = await create(true);
    expect(t.status).toBe('NEW');
    expect((await employee.browser.request('GET', path(t, a))).statusCode).toBe(404);
    await db.pool.execute(
      'UPDATE organization_settings SET accepts_common_tickets=1 WHERE organization_id=?',
      [a.id],
    );
    expect((await read(employee, t, a)).capabilities.accept).toBe(true);
  } finally {
    for (const id of orgIds)
      await db.pool.execute(
        'UPDATE organization_settings SET accepts_common_tickets=1 WHERE organization_id=?',
        [id],
      );
  }
});
it('director assigns a category after common acceptance; foreign categories stay forbidden', async () => {
  const t = await action(employee, await create(true), 'accept', a);
  const wrong = await a.director.browser.request('PATCH', path(t, a), {
    version: t.version,
    categoryId: foreignCategory,
  });
  expect(wrong.statusCode).toBe(400);
  const good = await a.director.browser.request('PATCH', path(t, a), {
    version: t.version,
    categoryId: category,
  });
  expect(good.statusCode, good.body).toBe(200);
  expect(good.json().ticket.category.id).toBe(category);
});
it('concurrent edits at the same version commit one complete change', async () => {
  const t = await create();
  const replies = await Promise.all(
    ['First', 'Second'].map((title) =>
      client.browser.request('PATCH', path(t), { version: t.version, title }),
    ),
  );
  expect(replies.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await read(client, t)).version).toBe(2);
});
it('history insert failure rolls back the already updated ticket and assignment', async () => {
  const t = await create(),
    original = TicketRepository.prototype.record,
    before = published.filter((e) => e.ticketId === t.id).length;
  const spy = vi.spyOn(TicketRepository.prototype, 'record').mockImplementationOnce(async function (
    this: TicketRepository,
    ...args
  ) {
    await original.apply(this, args);
    throw new Error('Injected history failure');
  });
  try {
    expect(
      (
        await employee.browser.request('POST', path(t, a, '/actions/accept'), {
          version: t.version,
        })
      ).statusCode,
    ).toBe(500);
  } finally {
    spy.mockRestore();
  }
  expect((await read(client, t)).status).toBe('NEW');
  const h = await client.browser.request('GET', path(t, undefined, '/history'));
  expect(h.json().history).toHaveLength(1);
  const [rows] = await db.pool.execute<RowDataPacket[]>(
    'SELECT q.id FROM ticket_assignments q JOIN tickets t ON t.id=q.ticket_id WHERE t.public_id=?',
    [t.id],
  );
  expect(rows).toHaveLength(0);
  expect(published.filter((e) => e.ticketId === t.id)).toHaveLength(before);
});
it('async domain observers see the committed version from another connection', async () => {
  let resolve!: (row: { version: number }) => void;
  const observed = new Promise<{ version: number }>((r) => {
    resolve = r;
  });
  const listener = async (event: TicketChangedEvent) => {
    if (event.event !== 'CREATED') return;
    const [rows] = await db.pool.execute<RowDataPacket[]>(
      'SELECT version FROM tickets WHERE public_id=?',
      [event.ticketId],
    );
    resolve({ version: rows[0]!.version });
  };
  events.once('tickets.changed.v1', listener);
  const t = await create();
  expect(await observed).toEqual({ version: t.version });
});
it('inactive employees cannot be selected for new assignments', async () => {
  const t = await create();
  await db.pool.execute(
    "UPDATE organization_employees SET employee_status='DEACTIVATED' WHERE id=?",
    [secondSeat],
  );
  try {
    await action(a.director, t, 'assign', a, { employeeId: secondSeat }, 409);
  } finally {
    await db.pool.execute("UPDATE organization_employees SET employee_status='ACTIVE' WHERE id=?", [
      secondSeat,
    ]);
  }
});
it('an inactive category retains historic display and does not block unrelated priority edits', async () => {
  const t = await create();
  await db.pool.execute('UPDATE ticket_categories SET is_active=0 WHERE id=?', [category]);
  try {
    const r = await a.director.browser.request('PATCH', path(t, a), {
      version: t.version,
      categoryId: category,
      priority: 'HIGH',
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().ticket.category.id).toBe(category);
  } finally {
    await db.pool.execute('UPDATE ticket_categories SET is_active=1 WHERE id=?', [category]);
  }
});
it('title and priority no-op saves do not manufacture new history or version changes', async () => {
  const t = await create();
  const r = await client.browser.request('PATCH', path(t), {
    version: t.version,
    title: t.title,
    desiredDeadline: null,
  });
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().ticket.version).toBe(t.version);
});
it('transferring copies only a matching active target category and keeps a parent link', async () => {
  const [rows] = await db.pool.execute<RowDataPacket[]>(
    'SELECT name FROM ticket_categories WHERE id=?',
    [category],
  );
  const [created] = await db.pool.execute<ResultSetHeader>(
    'INSERT INTO ticket_categories(organization_id,name) VALUES (?,?)',
    [b.id, rows[0]!.name],
  );
  const t = await create(),
    moved = await action(client, t, 'move', undefined, { targetOrganizationId: b.publicId });
  expect(moved.category?.id).toBe(String(created.insertId));
  const [link] = await db.pool.execute<RowDataPacket[]>(
    'SELECT p.public_id FROM tickets t JOIN tickets p ON p.id=t.parent_ticket_id WHERE t.public_id=?',
    [moved.id],
  );
  expect(link[0]!.public_id).toBe(t.id);
});
it('malicious filter values cannot become SQL identifiers or bypass tenant scope', async () => {
  expect(
    (await client.browser.request('GET', '/tickets/?sort=created%3BDROP%20TABLE%20tickets'))
      .statusCode,
  ).toBe(400);
  expect(
    (await client.browser.request('GET', `/tickets/?organizationId=${c.publicId}`)).statusCode,
  ).toBe(404);
  const unique = `literal-${randomUUID()}_%`;
  await create(false, { title: unique });
  const response = await client.browser.request(
    'GET',
    `/tickets/?search=${encodeURIComponent(unique)}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().total).toBe(1);
});
it('history pagination and actor snapshots survive profile changes', async () => {
  const t = await accepted();
  await db.pool.execute("UPDATE users SET first_name='Changed name' WHERE id=?", [employee.id]);
  try {
    const h = await a.director.browser.request('GET', `${path(t, a, '/history')}&pageSize=1`);
    expect(h.json().history).toHaveLength(1);
    expect(h.json().history[0].actor.name).toBe('Test Person');
  } finally {
    await db.pool.execute("UPDATE users SET first_name='Test' WHERE id=?", [employee.id]);
  }
});
it('a list racing with another organization accepting a common ticket never becomes a false ticket-not-found response', async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const t = await create(true);
    const [list, accepted] = await Promise.all([
      employee.browser.request(
        'GET',
        `/tickets/?organizationId=${a.publicId}&search=${encodeURIComponent(t.title)}`,
      ),
      other.browser.request('POST', path(t, b, '/actions/accept'), { version: t.version }),
    ]);
    expect([200, 409]).toContain(list.statusCode);
    expect(accepted.statusCode, accepted.body).toBe(200);
  }
});
it('assignment rechecks and locks the selected account role/status, not only its employee seat', async () => {
  const t = await create();
  await db.pool.execute("UPDATE users SET role='PLATFORM_SUPPORT' WHERE id=?", [second.id]);
  try {
    await action(a.director, t, 'assign', a, { employeeId: secondSeat }, 409);
  } finally {
    await db.pool.execute("UPDATE users SET role='ORG_EMPLOYEE' WHERE id=?", [second.id]);
  }
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE id=?", [second.id]);
  try {
    await action(a.director, t, 'assign', a, { employeeId: secondSeat }, 409);
  } finally {
    await db.pool.execute("UPDATE users SET status='ACTIVE' WHERE id=?", [second.id]);
  }
});
it('client connection synchronization also works in background composition without building an HTTP app', async () => {
  const waiting = await create(true),
    org = await organization(),
    staff = await user('ORG_EMPLOYEE');
  await seat(org, staff);
  await db.pool.execute(
    "UPDATE organization_settings SET client_connection_mode='AUTO' WHERE organization_id=?",
    [org.id],
  );
  const code = await org.director.browser.request('POST', `/organizations/${org.publicId}/code`);
  const background = createOrganizationRuntime(db, auth);
  const context = await auth.authenticate(client.browser.cookies[config.AUTH_COOKIE_NAME]);
  expect((await background.clients.connect(context, code.json().code)).status).toBe('CONNECTED');
  expect((await read(staff, waiting, org)).id).toBe(waiting.id);
});

describe('ticket statistics with a private fixture organization', () => {
  let statsOrg: Org;
  let statsEmployee: User, statsSecond: User, statsClient: User;
  let statsEmployeeSeat: string, statsSecondSeat: string;
  let statisticsClosed: TicketView;

  beforeEach(async () => {
    statsOrg = await organization();
    statsEmployee = await user('ORG_EMPLOYEE');
    statsSecond = await user('ORG_EMPLOYEE');
    statsClient = await user('CLIENT');
    statsEmployeeSeat = await seat(statsOrg, statsEmployee);
    statsSecondSeat = await seat(statsOrg, statsSecond);
    await connect(statsOrg, statsClient);
    async function confirm(worker: User) {
      const t = await create(
        false,
        { organizationId: statsOrg.publicId, categoryId: null },
        statsClient,
      );
      const accepted = await action(worker, t, 'accept', statsOrg);
      return action(statsClient, await action(worker, accepted, 'complete', statsOrg), 'confirm');
    }
    statisticsClosed = await confirm(statsEmployee);
    await confirm(statsEmployee);
    const previous = await confirm(statsSecond);
    const now = new Date();
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 10, 12));
    await db.pool.execute('UPDATE tickets SET closed_at=?,completed_at=? WHERE public_id=?', [
      date,
      date,
      previous.id,
    ]);
  });

  it('statistics calculates company and selected employee months only from confirmed work', async () => {
    const result = await statsOrg.director.browser.request(
      'GET',
      '/tickets/statistics?organizationId=' + statsOrg.publicId,
    );
    expect(result.statusCode).toBe(200);
    const data = result.json();
    expect(data.completed).toBe(2);
    expect(data.previousCompleted).toBe(1);
    expect(data.leaders).toEqual([
      { id: statsEmployeeSeat, name: expect.any(String), completed: 2 },
    ]);
    expect(data.laggards).toEqual([
      { id: statsSecondSeat, name: expect.any(String), completed: 0 },
    ]);
    const selected = await statsOrg.director.browser.request(
      'GET',
      '/tickets/statistics?organizationId=' + statsOrg.publicId + '&employeeId=' + statsSecondSeat,
    );
    expect(selected.json()).toMatchObject({ completed: 0, previousCompleted: 1 });
  });
  it('statistics enforces tenant and role boundaries and only returns own aggregates to employee', async () => {
    const path = '/tickets/statistics?organizationId=' + statsOrg.publicId;
    const own = await statsEmployee.browser.request('GET', path);
    expect(own.statusCode).toBe(200);
    expect(own.json()).toMatchObject({
      completed: 2,
      peersAverage: 0,
      employees: [],
      leaders: [],
      laggards: [],
    });
    expect((await statsSecond.browser.request('GET', path)).json().peersAverage).toBe(2);
    expect(
      (await statsEmployee.browser.request('GET', path + '&employeeId=' + statsSecondSeat))
        .statusCode,
    ).toBe(403);
    expect([403, 404]).toContain((await other.browser.request('GET', path)).statusCode);
    expect(
      (await statsOrg.director.browser.request('GET', path + '&employeeId=' + foreignSeat))
        .statusCode,
    ).toBe(404);
    for (const u of [statsClient, support, admin])
      expect((await u.browser.request('GET', path)).statusCode).toBe(403);
    await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE id=?", [statsEmployee.id]);
    try {
      expect((await statsEmployee.browser.request('GET', path)).statusCode).toBe(200);
    } finally {
      await db.pool.execute("UPDATE users SET status='ACTIVE' WHERE id=?", [statsEmployee.id]);
    }
  });
  it('statistics excludes reopened and archive-closed work and inactive peers', async () => {
    await action(statsClient, statisticsClosed, 'reopen');
    await db.pool.execute(
      "UPDATE tickets SET closed_reason='ORGANIZATION_ARCHIVED' WHERE organization_id=? AND status='CLOSED' AND closed_at>=DATE_FORMAT(UTC_TIMESTAMP(),'%Y-%m-01')",
      [statsOrg.id],
    );
    await db.pool.execute(
      "UPDATE organization_employees SET employee_status='DEACTIVATED' WHERE id=? AND organization_id=?",
      [statsSecondSeat, statsOrg.id],
    );
    const path = '/tickets/statistics?organizationId=' + statsOrg.publicId;
    const own = (await statsEmployee.browser.request('GET', path)).json();
    expect(own.completed).toBe(0);
    expect(own.peersAverage).toBeNull();
    const company = (await statsOrg.director.browser.request('GET', path)).json();
    expect(company.leaders).toEqual([]);
    expect(company.laggards).toEqual([]);
  });
});
