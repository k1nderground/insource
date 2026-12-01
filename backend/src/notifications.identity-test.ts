import { testSubscription } from '../../scripts/test-billing-fixtures.mjs';
import {
  NotificationDelivery,
  NotificationsService,
  appendNotificationEvent,
} from './modules/notifications/index.js';
import { createNotificationRealtime, notificationHint } from './notification-realtime.js';
import { createNotificationWorker } from './notification-worker.js';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { FastifyInstance } from 'fastify';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type { Role, TicketView } from '@insource/shared';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createRedis } from './redis.js';
import { createLogger } from './logging.js';
import { UsersService } from './modules/users/index.js';
import { AuthService } from './modules/auth/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { buildApp } from './app.js';
import type { ChatService } from './modules/chat/index.js';
import { initializeWebSocket } from './websocket.js';
import { registerChatRealtime } from './chat-realtime.js';
if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated environment required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
if (!process.env.MYSQL_DATABASE?.endsWith('_test'))
  throw new Error('Dedicated base test environment required');
const source = parseConfig({
  ...process.env,
  MYSQL_DATABASE: process.env.NOTIFICATION_TEST_DATABASE || 'insource_notifications_test',
});
if (!source.MYSQL_DATABASE.endsWith('notifications_test'))
  throw new Error('Dedicated notification test database required');
if (
  !source.MYSQL_DATABASE.endsWith('_test') ||
  !['127.0.0.1', 'localhost'].includes(source.MYSQL_HOST)
)
  throw new Error('Isolated local *_test only');
const config = { ...source, HTTP_RATE_LIMIT: 10000 },
  db = createDatabase(config),
  logger = createLogger({ ...config, LOG_LEVEL: 'silent' }),
  redis = createRedis(config, logger),
  auth = new AuthService(config, db, redis, new UsersService(db)),
  runtime = createOrganizationRuntime(db, auth),
  events = new EventEmitter();
let app: FastifyInstance,
  ws: ReturnType<typeof initializeWebSocket>,
  notificationRealtime: ReturnType<typeof createNotificationRealtime>,
  notifications: NotificationsService,
  stopRealtime: () => void,
  chat: ChatService,
  hash = '',
  root = '',
  url = '',
  ip = 1;
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
class Browser {
  cookies: Record<string, string> = {};
  address = `127.6.0.${ip++}`;
  async request(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, csrf = true) {
    const headers: Record<string, string> = { origin: config.CORS_ORIGINS[0]! };
    if (method !== 'GET' && csrf) {
      const r = await this.request('GET', '/auth/csrf');
      headers['x-csrf-token'] = r.json().csrfToken;
    }
    let payload: object | Buffer | undefined = body as object | undefined;
    if (body instanceof FormData) {
      const response = new Response(body);
      headers['content-type'] = response.headers.get('content-type')!;
      payload = Buffer.from(await response.arrayBuffer());
    }
    const r = await app.inject({
      method,
      url: '/api/v1' + path,
      cookies: this.cookies,
      headers,
      remoteAddress: this.address,
      ...(payload === undefined ? {} : { payload }),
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
  browser: Browser;
  email: string;
}
interface Org {
  id: string;
  publicId: string;
  director: User;
}
let a: Org,
  b: Org,
  employee: User,
  second: User,
  foreign: User,
  client: User,
  stranger: User,
  support: User,
  admin: User,
  seatId: string;
async function user(role: Role) {
  const email = `chat-${randomUUID()}@identity.test`,
    publicId = randomUUID();
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO users(public_id,role,email,email_normalized,password_hash,first_name,status,email_verified_at) VALUES (?,?,?,?,?,'Original author','ACTIVE',UTC_TIMESTAMP(3))",
    [publicId, role, email, email, hash],
  );
  const browser = new Browser();
  expect(
    (await browser.request('POST', '/auth/login', { email, password: PASSWORD })).statusCode,
  ).toBe(200);
  return { id: String(r.insertId), publicId, email, browser };
}
async function organization() {
  const director = await user('ORG_DIRECTOR'),
    publicId = randomUUID();
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO organizations(public_id,name,director_user_id,status) VALUES (?,'Chat test organization',?,'ACTIVE')",
    [publicId, director.id],
  );
  await db.pool.execute(
    'INSERT INTO organization_settings(organization_id,accepts_common_tickets) VALUES (?,1)',
    [String(r.insertId)],
  );
  await testSubscription(db, String(r.insertId));
  return { id: String(r.insertId), publicId, director };
}
async function seat(org: Org, u: User) {
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO organization_employees(organization_id,user_id,employee_status,activated_at) VALUES (?,?,'ACTIVE',UTC_TIMESTAMP(3))",
    [org.id, u.id],
  );
  return String(r.insertId);
}
async function create(common = false) {
  const r = await client.browser.request('POST', '/tickets/', {
    title: 'Chat test ' + randomUUID(),
    description: 'Fixture',
    ticketType: common ? 'COMMON' : 'ORGANIZATION',
    ...(common ? {} : { organizationId: a.publicId }),
    priority: 'NORMAL',
  });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().ticket as TicketView;
}
function scope(org?: Org, platform = false) {
  return platform
    ? '?platformReason=Chat%20verification%20support%20access'
    : org
      ? '?organizationId=' + org.publicId
      : '';
}
function path(t: TicketView, org?: Org, platform = false, tail = '/messages') {
  return '/chat/' + t.id + tail + scope(org, platform);
}
async function send(
  who: User,
  t: TicketView,
  org?: Org,
  body = 'Hello',
  key = randomUUID(),
  platform = false,
) {
  return who.browser.request('POST', path(t, org, platform), { clientMessageId: key, body });
}
async function accepted() {
  const t = await create(),
    r = await employee.browser.request('POST', `/tickets/${t.id}/actions/accept${scope(a)}`, {
      version: t.version,
    });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().ticket as TicketView;
}
async function action(
  who: User,
  t: TicketView,
  name: string,
  org?: Org,
  extra: Record<string, unknown> = {},
) {
  const r = await who.browser.request('POST', `/tickets/${t.id}/actions/${name}${scope(org)}`, {
    version: t.version,
    ...extra,
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json().ticket as TicketView;
}
function upload(
  text = 'file',
  filename = 'note.txt',
  mime = 'text/plain',
  key = randomUUID(),
  body = 'With file',
) {
  const form = new FormData();
  form.set('clientMessageId', key);
  form.set('body', body);
  form.append('files', new Blob([text], { type: mime }), filename);
  return form;
}
const sockets: Socket[] = [];
async function connect(who: User) {
  const r = await who.browser.request('POST', '/auth/realtime-ticket', {});
  expect(r.statusCode).toBe(200);
  const socket = io(url, {
    path: config.WS_PATH,
    transports: ['websocket'],
    extraHeaders: { Origin: config.CORS_ORIGINS[0]! },
    auth: { token: r.json().ticket },
    reconnection: false,
    autoConnect: false,
  });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });
  return socket;
}
async function subscribe(socket: Socket, t: TicketView, org?: Org) {
  return new Promise<{ ok: boolean }>((resolve) =>
    socket.emit(
      'chat:subscribe',
      { ticketId: t.id, ...(org ? { organizationId: org.publicId } : {}) },
      resolve,
    ),
  );
}
function next(socket: Socket, event: string) {
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Realtime timeout ' + event)), 6000);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'insource-chat-'));
  config.STORAGE_ROOT = root;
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
    notificationHint(redis, logger, config.MYSQL_DATABASE),
  );
  chat = app.getDecorator<ChatService>('chatService');
  notifications = app.getDecorator<NotificationsService>('notificationsService');
  ws = initializeWebSocket(app.server, config, logger, {
    authenticate: async (token) => {
      const context = await auth.consumeRealtimeTicket(token);
      return { userId: context.user.public_id, context };
    },
    authorizeRoom: async () => false,
  });
  stopRealtime = registerChatRealtime(ws.io, chat, auth, events);
  notificationRealtime = createNotificationRealtime(ws.io, auth, redis, logger);
  await notificationRealtime.start();
  url = await app.listen({ port: 0, host: '127.0.0.1' });
  a = await organization();
  b = await organization();
  employee = await user('ORG_EMPLOYEE');
  second = await user('ORG_EMPLOYEE');
  foreign = await user('ORG_EMPLOYEE');
  seatId = await seat(a, employee);
  await seat(a, second);
  await seat(b, foreign);
  client = await user('CLIENT');
  stranger = await user('CLIENT');
  support = await user('PLATFORM_SUPPORT');
  admin = await user('PLATFORM_ADMIN');
  for (const org of [a, b])
    await db.pool.execute(
      "INSERT INTO organization_clients(organization_id,client_user_id,connection_status,connection_method,connected_at) VALUES (?,?,'CONNECTED','ORG_CODE',UTC_TIMESTAMP(3))",
      [org.id, client.id],
    );
});
afterAll(async () => {
  sockets.forEach((s) => s.disconnect());
  await notificationRealtime?.close();
  stopRealtime?.();
  await ws?.close();
  await app?.close();
  redis.disconnect();
  await db.close();
  if (root) await rm(root, { recursive: true, force: true });
});

const delivery = new NotificationDelivery(db, runtime.organizations, auth.users);
async function drain(ticket: TicketView) {
  const [r] = await db.pool.execute<RowDataPacket[]>(
    "SELECT public_id FROM notification_outbox WHERE status='PENDING' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.ticketId'))=? ORDER BY id",
    [ticket.id],
  );
  for (const row of r) await delivery.process(row.public_id);
}
async function list(who: User, query = '') {
  const r = await who.browser.request('GET', '/notifications/' + query);
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
}
async function eventRow(ticket: TicketView) {
  const [r] = await db.pool.execute<RowDataPacket[]>(
    "SELECT * FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.ticketId'))=? ORDER BY id DESC LIMIT 1",
    [ticket.id],
  );
  return r[0]!;
}
async function ready(id: string) {
  await db.pool.execute(
    'UPDATE notification_outbox SET available_at=UTC_TIMESTAMP(3) WHERE public_id=?',
    [id],
  );
}
it('creates only a client notification for employee self-acceptance, stored in MySQL', async () => {
  const t = await accepted();
  await drain(t);
  const mine = await list(client);
  expect(
    mine.notifications.some(
      (n: { type: string; target: string }) =>
        n.type === 'TICKET_ACCEPTED' && n.target.includes(t.id),
    ),
  ).toBe(true);
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT user_id,event_type FROM notifications WHERE source_event_id=?',
    [(await eventRow(t)).public_id],
  );
  expect(r).toHaveLength(1);
  expect(String(r[0]!.user_id)).toBe(client.id);
});
it('new free tickets and priority/title/description changes create no notifications', async () => {
  let t = await create();
  expect(await eventRow(t)).toBeUndefined();
  let r = await client.browser.request('PATCH', `/tickets/${t.id}`, {
    version: t.version,
    title: 'Updated text',
  });
  expect(r.statusCode).toBe(200);
  t = r.json().ticket;
  r = await a.director.browser.request('PATCH', `/tickets/${t.id}${scope(a)}`, {
    version: t.version,
    priority: 'HIGH',
  });
  expect(r.statusCode).toBe(200);
  expect(await eventRow(t)).toBeUndefined();
});
it('director assignment notifies the assignee and client but not the director', async () => {
  const t = await action(a.director, await create(), 'assign', a, { employeeId: seatId });
  await drain(t);
  const row = await eventRow(t),
    [r] = await db.pool.execute<RowDataPacket[]>(
      'SELECT user_id,event_type FROM notifications WHERE source_event_id=?',
      [row.public_id],
    );
  expect(r.map((x) => x.event_type).sort()).toEqual(['EMPLOYEE_ASSIGNED', 'TICKET_ACCEPTED']);
  expect(r.some((x) => String(x.user_id) === a.director.id)).toBe(false);
});
it('director reassign notifies client, former and new assignees, without duplicates on replay', async () => {
  let t = await accepted();
  const [seats] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM organization_employees WHERE user_id=? AND organization_id=?',
    [second.id, a.id],
  );
  t = await action(a.director, t, 'assign', a, { employeeId: String(seats[0]!.id) });
  await drain(t);
  const row = await eventRow(t);
  await delivery.process(row.public_id);
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT event_type FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r.map((x) => x.event_type).sort()).toEqual([
    'ASSIGNEE_CHANGED',
    'EMPLOYEE_ASSIGNED',
    'EMPLOYEE_TRANSFERRED',
  ]);
});
it('client rejection notifies director and assigned employee', async () => {
  let t = await action(employee, await accepted(), 'complete', a);
  t = await action(client, t, 'reject', undefined, { reason: 'Still unresolved' });
  await drain(t);
  const row = await eventRow(t),
    [r] = await db.pool.execute<RowDataPacket[]>(
      'SELECT user_id,event_type FROM notifications WHERE source_event_id=?',
      [row.public_id],
    );
  expect(r.map((x) => String(x.user_id)).sort()).toEqual([employee.id, a.director.id].sort());
  expect(r.every((x) => x.event_type === 'CLIENT_REJECTED')).toBe(true);
});
it('completion, confirmation and director closure follow the explicit role matrix', async () => {
  let t = await action(employee, await accepted(), 'complete', a);
  await drain(t);
  expect((await eventRow(t)).status).toBe('DELIVERED');
  t = await action(client, t, 'confirm');
  await drain(t);
  let row = await eventRow(t),
    [r] = await db.pool.execute<RowDataPacket[]>(
      'SELECT event_type FROM notifications WHERE source_event_id=?',
      [row.public_id],
    );
  expect(r.map((x) => x.event_type)).toEqual(['CLIENT_CONFIRMED']);
  t = await action(employee, await accepted(), 'complete', a);
  t = await action(a.director, t, 'close', a, { reason: 'Reviewed and resolved' });
  await drain(t);
  row = await eventRow(t);
  [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT event_type FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r.map((x) => x.event_type).sort()).toEqual(['DIRECTOR_CLOSED', 'TICKET_CLOSED']);
});
it('chat messages notify the other party only, with no director message notification', async () => {
  const t = await accepted();
  await send(client, t, undefined, '<img src=x onerror=alert(1)>');
  await drain(t);
  let row = await eventRow(t),
    [r] = await db.pool.execute<RowDataPacket[]>(
      'SELECT user_id,title FROM notifications WHERE source_event_id=?',
      [row.public_id],
    );
  expect(r.map((x) => String(x.user_id))).toEqual([employee.id]);
  expect(r[0]!.title).not.toContain('<img');
  await send(employee, t, a, 'Reply');
  await drain(t);
  row = await eventRow(t);
  [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT user_id FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r.map((x) => String(x.user_id))).toEqual([client.id]);
});
it('file messages use the same notification flow and do not expose filenames', async () => {
  const t = await accepted(),
    r = await client.browser.request('POST', path(t), upload('private', 'private-secret.txt'));
  expect(r.statusCode).toBe(201);
  await drain(t);
  const row = await eventRow(t),
    [stored] = await db.pool.execute<RowDataPacket[]>(
      'SELECT payload,title,body FROM notifications WHERE source_event_id=?',
      [row.public_id],
    );
  expect(JSON.stringify(stored)).not.toContain('private-secret');
});
it('support join notifies both parties and request itself creates no notification', async () => {
  const t = await accepted();
  await drain(t);
  await client.browser.request('POST', path(t, undefined, false, '/support/request'), {});
  const before = await eventRow(t);
  await support.browser.request('POST', path(t, undefined, true, '/support/join'), {});
  await drain(t);
  const row = await eventRow(t);
  expect(row.public_id).not.toBe(before.public_id);
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT user_id,event_type FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r.map((x) => String(x.user_id)).sort()).toEqual([client.id, employee.id].sort());
  expect(r.every((x) => x.event_type === 'SUPPORT_JOINED')).toBe(true);
});
it('personal list/count supports read/unread filters and safe repeated read/hide', async () => {
  const t = await accepted();
  await drain(t);
  const all = await list(client),
    notice = all.notifications.find((n: { target: string | null }) => n.target?.includes(t.id)),
    before = all.unreadCount;
  expect(notice).toBeTruthy();
  for (let i = 0; i < 2; i++)
    expect(
      (await client.browser.request('POST', `/notifications/${notice.id}/read`, {})).statusCode,
    ).toBe(204);
  expect((await list(client)).unreadCount).toBe(before - 1);
  for (let i = 0; i < 2; i++)
    expect(
      (await client.browser.request('POST', `/notifications/${notice.id}/hide`, {})).statusCode,
    ).toBe(204);
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT is_deleted,is_read,read_at,deleted_at FROM notifications WHERE public_id=?',
    [notice.id],
  );
  expect(r[0]).toMatchObject({ is_deleted: 1, is_read: 1 });
  expect(r[0]!.read_at).toBeInstanceOf(Date);
  expect(r[0]!.deleted_at).toBeInstanceOf(Date);
  expect((await list(client)).notifications.some((n: { id: string }) => n.id === notice.id)).toBe(
    false,
  );
});
it('mark-all is owner scoped and excludes hidden rows', async () => {
  const t = await accepted();
  await drain(t);
  const before = await list(client);
  expect(before.unreadCount).toBeGreaterThan(0);
  expect((await client.browser.request('POST', '/notifications/read-all', {})).statusCode).toBe(
    204,
  );
  expect((await client.browser.request('GET', '/notifications/count')).json().unreadCount).toBe(0);
  expect((await list(client, '?state=unread')).notifications).toHaveLength(0);
  expect((await list(client, '?state=read')).notifications.length).toBeGreaterThan(0);
});
it('pagination and sort are bounded and reject arbitrary recipient identifiers', async () => {
  const t = await accepted();
  await drain(t);
  let r = await client.browser.request('GET', '/notifications/?pageSize=2&direction=asc');
  expect(r.statusCode).toBe(200);
  expect(r.json().notifications).toHaveLength(2);
  r = await client.browser.request('GET', '/notifications/?pageSize=2&page=2&direction=asc');
  expect(r.statusCode).toBe(200);
  expect(r.json().notifications).toHaveLength(2);
  for (const query of [
    '?userId=' + employee.publicId,
    '?pageSize=101',
    '?direction=DROP',
    '?state=bad',
  ])
    expect((await client.browser.request('GET', '/notifications/' + query)).statusCode).toBe(400);
});
it('UUID substitution cannot read or modify another user notifications for any platform role', async () => {
  const t = await accepted();
  await drain(t);
  const own = (await list(client)).notifications.find((n: { target: string | null }) =>
    n.target?.includes(t.id),
  );
  for (const who of [employee, a.director, stranger, support, admin]) {
    expect((await list(who)).notifications.some((n: { id: string }) => n.id === own.id)).toBe(
      false,
    );
    for (const action of ['read', 'hide'])
      expect(
        (await who.browser.request('POST', `/notifications/${own.id}/${action}`, {})).statusCode,
      ).toBe(404);
  }
  expect((await new Browser().request('GET', '/notifications/')).statusCode).toBe(401);
});
it('BLOCKED reads but cannot mark/hide, and deactivated accounts lose API access', async () => {
  const t = await accepted();
  await drain(t);
  const notice = (await list(client)).notifications[0];
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE id=?", [client.id]);
  try {
    expect((await list(client)).readOnly).toBe(true);
    for (const path of [`${notice.id}/read`, `${notice.id}/hide`, 'read-all'])
      expect((await client.browser.request('POST', '/notifications/' + path, {})).statusCode).toBe(
        403,
      );
  } finally {
    await db.pool.execute("UPDATE users SET status='ACTIVE' WHERE id=?", [client.id]);
  }
  const temp = await user('CLIENT');
  await db.pool.execute("UPDATE users SET status='DELETED' WHERE id=?", [temp.id]);
  expect((await temp.browser.request('GET', '/notifications/')).statusCode).toBe(401);
});
it('lost ticket access redacts title/type/link while preserving the personal record', async () => {
  const t = await action(a.director, await create(), 'assign', a, { employeeId: seatId });
  await drain(t);
  const record = (await list(employee)).notifications.find((n: { target: string | null }) =>
    n.target?.includes(t.id),
  );
  await db.pool.execute(
    "UPDATE organization_employees SET employee_status='DEACTIVATED' WHERE id=?",
    [seatId],
  );
  try {
    const hidden = (await list(employee)).notifications.find(
      (n: { id: string }) => n.id === record.id,
    );
    expect(hidden).toMatchObject({
      type: 'UNAVAILABLE',
      title: 'Объект больше недоступен',
      target: null,
    });
  } finally {
    await db.pool.execute("UPDATE organization_employees SET employee_status='ACTIVE' WHERE id=?", [
      seatId,
    ]);
  }
});
it('common waiting produces no candidate notifications; only the winner client event is materialized', async () => {
  let t = await create(true);
  expect(await eventRow(t)).toBeUndefined();
  const otherBefore = (await list(foreign)).total;
  t = await action(employee, t, 'accept', a);
  await drain(t);
  expect((await list(foreign)).total).toBe(otherBefore);
  expect(
    (await list(client)).notifications.some((n: { target: string | null }) =>
      n.target?.includes(t.id),
    ),
  ).toBe(true);
});
it('a failed business outbox insert rolls back assignment and history too', async () => {
  const t = await create(),
    original = db.transaction.bind(db);
  const spy = vi.spyOn(db, 'transaction').mockImplementation((run) =>
    original(async (conn) =>
      run(
        new Proxy(conn, {
          get(target, key) {
            if (key === 'execute')
              return async (sql: string, ...args: unknown[]) => {
                if (sql.startsWith('INSERT INTO notification_outbox'))
                  throw new Error('Injected outbox insert failure');
                return Reflect.apply(target.execute, target, [sql, ...args]);
              };
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      ),
    ),
  );
  try {
    const r = await employee.browser.request('POST', `/tickets/${t.id}/actions/accept${scope(a)}`, {
      version: t.version,
    });
    expect(r.statusCode).toBe(500);
  } finally {
    spy.mockRestore();
  }
  expect((await client.browser.request('GET', `/tickets/${t.id}`)).json().ticket.status).toBe(
    'NEW',
  );
  expect(await eventRow(t)).toBeUndefined();
});
it('failure after notification inserts rolls them back and records bounded retry metadata', async () => {
  const t = await accepted(),
    row = await eventRow(t),
    original = delivery.insert.bind(delivery),
    spy = vi.spyOn(delivery, 'insert').mockImplementationOnce(async (...args) => {
      await original(...args);
      throw new Error('Injected after insert');
    });
  try {
    await expect(delivery.process(row.public_id)).rejects.toThrow();
  } finally {
    spy.mockRestore();
  }
  let [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r).toHaveLength(0);
  const [state] = await db.pool.execute<RowDataPacket[]>(
    'SELECT status,attempts,last_error_code FROM notification_outbox WHERE public_id=?',
    [row.public_id],
  );
  expect(state[0]).toMatchObject({
    status: 'PENDING',
    attempts: 1,
    last_error_code: 'PROCESSING_FAILED',
  });
  await ready(row.public_id);
  await delivery.process(row.public_id);
  [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r).toHaveLength(1);
});
it('concurrent processing and replay never duplicates notifications', async () => {
  const t = await accepted(),
    row = await eventRow(t);
  await Promise.all([delivery.process(row.public_id), delivery.process(row.public_id)]);
  await delivery.process(row.public_id);
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r).toHaveLength(1);
});
it('poison events reach DEAD after five attempts; replay is explicit and audited', async () => {
  const key = randomUUID();
  await db.pool.execute(
    'INSERT INTO notification_outbox(public_id,event_key,payload) VALUES (?,?,?)',
    [key, 'poison:' + key, JSON.stringify({ kind: 'unknown', secret: 'must-not-be-logged' })],
  );
  for (let i = 0; i < 5; i++) {
    await ready(key);
    await expect(delivery.process(key)).rejects.toThrow();
  }
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT status,attempts,last_error_code FROM notification_outbox WHERE public_id=?',
    [key],
  );
  expect(r[0]).toMatchObject({ status: 'DEAD', attempts: 5, last_error_code: 'INVALID_EVENT' });
  expect(await delivery.process(key)).toEqual([]);
  await expect(delivery.retry(key, 'short')).rejects.toThrow();
  await delivery.retry(key, 'Operator inspected synthetic poison event');
  const [audit] = await db.pool.execute<RowDataPacket[]>(
    "SELECT id FROM audit_logs WHERE action_key='notification.outbox.retry' AND entity_id=(SELECT id FROM notification_outbox WHERE public_id=?)",
    [key],
  );
  expect(audit).toHaveLength(1);
  await db.pool.execute("UPDATE notification_outbox SET status='DEAD' WHERE public_id=?", [key]);
});
it('committed notifications survive a missing realtime publish and are recoverable from API', async () => {
  const t = await accepted(),
    row = await eventRow(t);
  await delivery.process(row.public_id);
  const r = await list(client);
  expect(r.notifications.some((n: { target: string | null }) => n.target?.includes(t.id))).toBe(
    true,
  );
});
it('private realtime reaches only the recipient and does not require a ticket subscription', async () => {
  const t = await accepted(),
    mine = await connect(client),
    other = await connect(stranger);
  let foreignHint = false;
  other.on('notifications:changed', () => {
    foreignHint = true;
  });
  const hint = next(mine, 'notifications:changed');
  const ids = await delivery.process((await eventRow(t)).public_id);
  for (const userId of ids) notificationHint(redis, logger, config.MYSQL_DATABASE)(userId);
  await hint;
  await new Promise((r) => setTimeout(r, 100));
  expect(foreignHint).toBe(false);
  expect((await list(client)).unreadCount).toBeGreaterThan(0);
  mine.disconnect();
  other.disconnect();
});
it('socket reconnect restores the unread count and logout revokes the connection', async () => {
  const t = await accepted(),
    socket = await connect(client);
  socket.disconnect();
  await drain(t);
  const replacement = await connect(client);
  expect((await subscribe(replacement, t)).ok).toBe(true);
  expect(
    (await list(client)).notifications.some((n: { target: string | null }) =>
      n.target?.includes(t.id),
    ),
  ).toBe(true);
  replacement.disconnect();
  const temp = await user('CLIENT'),
    revoked = await connect(temp),
    disconnected = next(revoked, 'disconnect');
  await temp.browser.request('POST', '/auth/logout', {});
  await disconnected;
});
it('BullMQ consumes durable pending events after worker start and restart', async () => {
  const t = await accepted(),
    r = await eventRow(t);
  expect(r.status).toBe('PENDING');
  let connection = createRedis(config, logger, true),
    worker = createNotificationWorker(delivery, connection, config, logger);
  await worker.worker.waitUntilReady();
  await worker.dispatch();
  await vi.waitFor(async () => expect((await eventRow(t)).status).toBe('DELIVERED'), {
    timeout: 8000,
  });
  await worker.close();
  connection.disconnect();
  const secondTicket = await accepted();
  expect((await eventRow(secondTicket)).status).toBe('PENDING');
  connection = createRedis(config, logger, true);
  worker = createNotificationWorker(delivery, connection, config, logger);
  try {
    await worker.worker.waitUntilReady();
    await vi.waitFor(async () => expect((await eventRow(secondTicket)).status).toBe('DELIVERED'), {
      timeout: 8000,
    });
  } finally {
    await worker.close();
    connection.disconnect();
  }
});
it('new client connection/request/approval/rejection use real module transactions without duplicate repeats', async () => {
  for (const mode of ['AUTO', 'APPROVAL'] as const) {
    const org = await organization();
    await db.pool.execute(
      'UPDATE organization_settings SET client_connection_mode=? WHERE organization_id=?',
      [mode, org.id],
    );
    const code = (
      await org.director.browser.request('POST', `/organizations/${org.publicId}/code`, {})
    ).json().code;
    for (const approved of mode === 'AUTO' ? [true] : [true, false]) {
      const customer = await user('CLIENT');
      expect(
        (await customer.browser.request('POST', '/clients/connections', { code })).statusCode,
      ).toBe(200);
      let [events] = await db.pool.execute<RowDataPacket[]>(
        "SELECT public_id FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.organizationId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.clientId'))=? ORDER BY id",
        [org.id, customer.id],
      );
      for (const e of events) await delivery.process(e.public_id);
      expect(
        (await list(org.director)).notifications.some(
          (n: { type: string }) =>
            n.type === (mode === 'AUTO' ? 'CLIENT_CONNECTED' : 'CLIENT_REQUESTED'),
        ),
      ).toBe(true);
      const count = events.length;
      await customer.browser.request('POST', '/clients/connections', { code });
      [events] = await db.pool.execute<RowDataPacket[]>(
        "SELECT public_id FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.organizationId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.clientId'))=?",
        [org.id, customer.id],
      );
      expect(events).toHaveLength(count);
      if (mode === 'APPROVAL') {
        const [connections] = await db.pool.execute<RowDataPacket[]>(
          'SELECT id FROM organization_clients WHERE organization_id=? AND client_user_id=?',
          [org.id, customer.id],
        );
        expect(
          (
            await org.director.browser.request(
              'PATCH',
              `/clients/${org.publicId}/${connections[0]!.id}`,
              { approved },
            )
          ).statusCode,
        ).toBe(204);
        [events] = await db.pool.execute<RowDataPacket[]>(
          "SELECT public_id FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.organizationId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.clientId'))=?",
          [org.id, customer.id],
        );
        for (const e of events) await delivery.process(e.public_id);
        expect(
          (await list(customer)).notifications.some(
            (n: { type: string; target: string }) =>
              n.type === (approved ? 'CONNECTION_APPROVED' : 'CONNECTION_REJECTED') &&
              n.target === '/organizations',
          ),
        ).toBe(true);
      }
    }
  }
});
it('deadline and category changes notify only the assignee; priority remains silent', async () => {
  let t = await accepted();
  let r = await client.browser.request('PATCH', `/tickets/${t.id}`, {
    version: t.version,
    desiredDeadline: '2027-01-01T10:00:00Z',
  });
  expect(r.statusCode).toBe(200);
  t = r.json().ticket;
  await drain(t);
  let row = await eventRow(t),
    [stored] = await db.pool.execute<RowDataPacket[]>(
      'SELECT user_id,event_type FROM notifications WHERE source_event_id=?',
      [row.public_id],
    );
  expect(stored.map((x) => x.event_type)).toEqual(['DEADLINE_CHANGED']);
  expect(String(stored[0]!.user_id)).toBe(employee.id);
  const [category] = await db.pool.execute<ResultSetHeader>(
    'INSERT INTO ticket_categories(organization_id,name) VALUES (?,?)',
    [a.id, 'Notification category ' + randomUUID()],
  );
  r = await a.director.browser.request('PATCH', `/tickets/${t.id}${scope(a)}`, {
    version: t.version,
    categoryId: String(category.insertId),
  });
  expect(r.statusCode).toBe(200);
  t = r.json().ticket;
  await drain(t);
  row = await eventRow(t);
  [stored] = await db.pool.execute<RowDataPacket[]>(
    'SELECT event_type FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(stored.map((x) => x.event_type)).toEqual(['IMPORTANT_CHANGED']);
});
it('an event appended twice in the same business transaction remains a single outbox record', async () => {
  const t = await accepted(),
    row = await eventRow(t),
    payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
  await db.transaction(async (tx) => {
    await appendNotificationEvent(tx, row.event_key, payload);
    await appendNotificationEvent(tx, row.event_key, payload);
  });
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM notification_outbox WHERE event_key=?',
    [row.event_key],
  );
  expect(r).toHaveLength(1);
  expect(notifications.auth).toBe(chat.auth);
});
it('manual recovery also works after BullMQ retained failed jobs with the original job IDs', async () => {
  const t = await accepted(),
    row = await eventRow(t),
    connection = createRedis(config, logger, true),
    original = delivery.insert.bind(delivery),
    spy = vi.spyOn(delivery, 'insert').mockImplementation(async (tx, values) => {
      if (values[8] === row.public_id) throw new Error('Temporary dependency fault');
      return original(tx, values);
    }),
    worker = createNotificationWorker(delivery, connection, config, logger);
  try {
    await worker.worker.waitUntilReady();
    await vi.waitFor(
      async () => {
        await ready(row.public_id);
        const [r] = await db.pool.execute<RowDataPacket[]>(
          'SELECT status FROM notification_outbox WHERE public_id=?',
          [row.public_id],
        );
        expect(r[0]!.status).toBe('DEAD');
      },
      { timeout: 18000, interval: 300 },
    );
    spy.mockRestore();
    await delivery.retry(row.public_id, 'Operator resolved synthetic dependency fault');
    await worker.dispatch();
    await vi.waitFor(async () => expect((await eventRow(t)).status).toBe('DELIVERED'), {
      timeout: 8000,
    });
    const [r] = await db.pool.execute<RowDataPacket[]>(
      'SELECT id FROM notifications WHERE source_event_id=?',
      [row.public_id],
    );
    expect(r).toHaveLength(1);
  } finally {
    spy.mockRestore();
    await worker.close();
    connection.disconnect();
  }
});
it('CSRF/mass assignment are rejected and malicious stored text/links cannot bypass projection', async () => {
  const t = await accepted();
  await drain(t);
  const notice = (await list(client)).notifications.find((n: { target: string | null }) =>
    n.target?.includes(t.id),
  );
  expect(
    (await client.browser.request('POST', `/notifications/${notice.id}/read`, {}, false))
      .statusCode,
  ).toBe(403);
  expect(
    (
      await client.browser.request('POST', `/notifications/${notice.id}/read`, {
        userId: stranger.id,
      })
    ).statusCode,
  ).toBe(400);
  await db.pool.execute('UPDATE notifications SET title=?,body=?,payload=? WHERE public_id=?', [
    '<img src=x onerror=alert(1)>',
    '<script>secret</script>',
    JSON.stringify({
      role: 'CLIENT',
      target: 'TICKET',
      resource: 'javascript:alert(1)',
      organization: a.publicId,
    }),
    notice.id,
  ]);
  const response = await list(client),
    projected = response.notifications.find((n: { id: string }) => n.id === notice.id);
  expect(projected).toMatchObject({ type: 'UNAVAILABLE', target: null });
  expect(JSON.stringify(projected)).not.toContain('<script>');
  expect(JSON.stringify(projected)).not.toContain('javascript:');
});
it('reprocessing cannot resurrect a logically deleted or previously read notification', async () => {
  const t = await accepted();
  await drain(t);
  const row = await eventRow(t),
    notice = (await list(client)).notifications.find((n: { target: string | null }) =>
      n.target?.includes(t.id),
    );
  await client.browser.request('POST', `/notifications/${notice.id}/read`, {});
  await client.browser.request('POST', `/notifications/${notice.id}/hide`, {});
  await db.pool.execute(
    "UPDATE notification_outbox SET status='PENDING',available_at=UTC_TIMESTAMP(3) WHERE public_id=?",
    [row.public_id],
  );
  await delivery.process(row.public_id);
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT is_read,is_deleted FROM notifications WHERE source_event_id=?',
    [row.public_id],
  );
  expect(r).toHaveLength(1);
  expect(r[0]).toMatchObject({ is_read: 1, is_deleted: 1 });
});
it('waiting confirmation never generates a director timer, common expiry or subscription notices', async () => {
  const before = (await list(a.director)).total,
    t = await action(employee, await accepted(), 'complete', a);
  await db.pool.execute('UPDATE tickets SET completed_at=? WHERE public_id=?', [
    new Date('2020-01-01T00:00:00Z'),
    t.id,
  ]);
  await drain(t);
  expect((await list(a.director)).total).toBe(before);
  const [r] = await db.pool.query<RowDataPacket[]>(
    "SELECT id FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.kind'))='subscription'",
  );
  expect(r).toHaveLength(0);
});
it('materialization and a business user/org transaction cannot form a recipient lookup deadlock', async () => {
  const t = await accepted(),
    row = await eventRow(t),
    business = await db.connection(),
    original = delivery.insert.bind(delivery);
  let entered!: () => void;
  const inserting = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    spy = vi.spyOn(delivery, 'insert').mockImplementation(async (tx, values) => {
      entered();
      return original(tx, values);
    });
  let processing: Promise<string[]> | undefined;
  try {
    await business.beginTransaction();
    await business.execute('SELECT id FROM users WHERE id=? FOR UPDATE', [client.id]);
    processing = delivery.process(row.public_id);
    await inserting;
    await business.execute('SELECT id FROM organizations WHERE id=? FOR UPDATE', [a.id]);
    await business.commit();
    expect(await processing).toEqual([client.publicId]);
  } finally {
    await business.rollback();
    business.release();
    spy.mockRestore();
    await processing?.catch(() => {});
  }
});
