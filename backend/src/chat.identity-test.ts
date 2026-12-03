import { testSubscription } from '../../scripts/test-billing-fixtures.mjs';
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
import type { Role, ChatMessage, TicketView } from '@insource/shared';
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
const source = parseConfig(process.env);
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
async function page(who: User, t: TicketView, org?: Org, platform = false) {
  return who.browser.request('GET', path(t, org, platform));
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
  );
  chat = app.getDecorator<ChatService>('chatService');
  ws = initializeWebSocket(app.server, config, logger, {
    authenticate: async (token) => {
      const context = await auth.consumeRealtimeTicket(token);
      return { userId: context.user.public_id, context };
    },
    authorizeRoom: async () => false,
  });
  stopRealtime = registerChatRealtime(ws.io, chat, auth, events);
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
  stopRealtime?.();
  await ws?.close();
  await app?.close();
  redis.disconnect();
  await db.close();
  if (root) await rm(root, { recursive: true, force: true });
});
it('persists text, chronological history and author snapshot', async () => {
  const t = await accepted(),
    r = await send(client, t);
  expect(r.statusCode, r.body).toBe(201);
  await db.pool.execute("UPDATE users SET first_name='Renamed' WHERE id=?", [client.id]);
  const history = await page(employee, t, a);
  expect(history.json().messages[0]).toMatchObject({
    body: 'Hello',
    author: { id: client.publicId, name: 'Original author', role: 'CLIENT' },
  });
  await db.pool.execute("UPDATE users SET first_name='Original author' WHERE id=?", [client.id]);
});
it('distinguishes read and write permissions, director and assignee participate', async () => {
  const t = await accepted();
  expect((await page(second, t, a)).statusCode).toBe(200);
  expect((await send(second, t, a)).statusCode).toBe(403);
  expect((await send(employee, t, a)).statusCode).toBe(201);
  expect((await send(a.director, t, a)).statusCode).toBe(201);
  expect((await send(admin, t, undefined, 'no', randomUUID(), true)).statusCode).toBe(403);
});
it('rejects unauthenticated, foreign and mass-assignment requests', async () => {
  const t = await accepted();
  expect((await new Browser().request('GET', path(t))).statusCode).toBe(401);
  expect((await page(stranger, t)).statusCode).toBe(404);
  expect((await page(foreign, t, b)).statusCode).toBe(404);
  expect(
    (
      await client.browser.request('POST', path(t), {
        clientMessageId: randomUUID(),
        body: 'x',
        senderId: employee.id,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await client.browser.request(
        'POST',
        path(t),
        { clientMessageId: randomUUID(), body: 'x' },
        false,
      )
    ).statusCode,
  ).toBe(403);
});
it('idempotent retries and concurrent same-key submissions preserve exactly one message', async () => {
  const t = await accepted(),
    key = randomUUID();
  const results = await Promise.all([
    send(client, t, undefined, 'same', key),
    send(client, t, undefined, 'same', key),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
  expect((await page(client, t)).json().messages).toHaveLength(1);
  expect((await send(client, t, undefined, 'changed', key)).statusCode).toBe(409);
});
it('concurrent distinct messages have stable cursor ordering and pagination', async () => {
  const t = await accepted();
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => send(client, t, undefined, 'message ' + i)),
  );
  const first = await client.browser.request('GET', path(t) + '?limit=3');
  expect(first.json().messages).toHaveLength(3);
  expect(first.json().hasMore).toBe(true);
  const cursor = first.json().messages[0].cursor;
  const older = await client.browser.request('GET', path(t) + '?limit=3&before=' + cursor);
  expect(older.json().messages).toHaveLength(3);
  expect(BigInt(older.json().messages.at(-1).cursor) < BigInt(cursor)).toBe(true);
});
it('supports catch-up after a disconnected client misses saved messages', async () => {
  const t = await accepted();
  const first = await send(client, t);
  const cursor = first.json().message.cursor;
  await send(employee, t, a, 'Missed update');
  const r = await client.browser.request('GET', path(t) + '?after=' + cursor);
  expect(r.json().messages.map((m: ChatMessage) => m.body)).toEqual(['Missed update']);
});
it('closed tickets are read-only and reopening preserves the same chat', async () => {
  let t = await accepted();
  await send(client, t);
  t = await action(client, t, 'close', undefined, { reason: 'Done' });
  expect((await send(client, t)).statusCode).toBe(403);
  t = await action(client, t, 'reopen');
  expect((await page(client, t)).json().messages).toHaveLength(1);
  expect((await send(client, t)).statusCode).toBe(201);
});
it('transfer preserves author history and revokes the former assignee write rights', async () => {
  let t = await accepted();
  await send(employee, t, a, 'Original executor');
  const [seats] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM organization_employees WHERE user_id=? AND organization_id=?',
    [second.id, a.id],
  );
  t = await action(employee, t, 'transfer', a, { employeeId: String(seats[0]!.id) });
  expect((await send(employee, t, a)).statusCode).toBe(403);
  expect((await send(second, t, a)).statusCode).toBe(201);
  expect((await page(second, t, a)).json().messages[0].author.id).toBe(employee.publicId);
});
it('BLOCKED users retain reads and lose sending and support requests', async () => {
  const t = await accepted();
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE id=?", [client.id]);
  try {
    expect((await page(client, t)).statusCode).toBe(200);
    expect((await send(client, t)).statusCode).toBe(403);
    expect(
      (await client.browser.request('POST', path(t, undefined, false, '/support/request'), {}))
        .statusCode,
    ).toBe(403);
  } finally {
    await db.pool.execute("UPDATE users SET status='ACTIVE' WHERE id=?", [client.id]);
  }
});
it('deactivation removes employee access without deleting old messages', async () => {
  const t = await accepted();
  await send(employee, t, a);
  await db.pool.execute(
    "UPDATE organization_employees SET employee_status='DEACTIVATED' WHERE id=?",
    [seatId],
  );
  try {
    expect((await page(employee, t, a)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await page(client, t)).json().messages[0].author.id).toBe(employee.publicId);
  } finally {
    await db.pool.execute("UPDATE organization_employees SET employee_status='ACTIVE' WHERE id=?", [
      seatId,
    ]);
  }
});
it('unaccepted common tickets never expose chat to candidate organizations or allow posting', async () => {
  const t = await create(true);
  expect((await page(client, t)).statusCode).toBe(200);
  expect((await send(client, t)).statusCode).toBe(403);
  expect((await page(employee, t, a)).statusCode).toBe(404);
  expect((await page(foreign, t, b)).statusCode).toBe(404);
  const claimed = await action(employee, t, 'accept', a);
  expect((await send(employee, claimed, a)).statusCode).toBe(201);
  expect((await page(foreign, claimed, b)).statusCode).toBe(404);
});
it('uploads, checks metadata and downloads private bytes with safe headers', async () => {
  const t = await accepted(),
    r = await client.browser.request('POST', path(t), upload());
  expect(r.statusCode, r.body).toBe(201);
  const file = r.json().message.attachments[0];
  expect(file).toMatchObject({ filename: 'note.txt', mime: 'text/plain', size: 4 });
  expect(JSON.stringify(file)).not.toContain('storage');
  const metadata = await client.browser.request(
    'GET',
    path(t, undefined, false, `/attachments/${file.id}`),
  );
  expect(metadata.json().metadata.id).toBe(file.id);
  const download = await employee.browser.request(
    'GET',
    path(t, a, false, `/attachments/${file.id}/download`),
  );
  expect(download.body).toBe('file');
  expect(download.headers['content-disposition']).toContain('attachment;');
  expect(download.headers['x-content-type-options']).toBe('nosniff');
});
it('attachment id alone never grants access, even under another own ticket', async () => {
  const t = await accepted(),
    other = await accepted(),
    r = await client.browser.request('POST', path(t), upload()),
    file = r.json().message.attachments[0];
  expect(
    (
      await stranger.browser.request(
        'GET',
        path(t, undefined, false, `/attachments/${file.id}/download`),
      )
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await client.browser.request(
        'GET',
        path(other, undefined, false, `/attachments/${file.id}/download`),
      )
    ).statusCode,
  ).toBe(404);
});
it('rejects spoofed MIME, archives, executable data, traversal filenames and empty content', async () => {
  const t = await accepted();
  for (const form of [
    upload('not png', 'image.png', 'image/png'),
    upload('archive', 'a.zip', 'application/zip'),
    upload('MZ\0\0', 'x.exe', 'application/octet-stream'),
    upload('file', '../secret.txt'),
    upload('', 'empty.txt'),
  ]) {
    const r = await client.browser.request('POST', path(t), form);
    expect([400, 413, 415]).toContain(r.statusCode);
  }
  expect((await page(client, t)).json().messages).toHaveLength(0);
});
it('rejects oversized files and more than five attachments', async () => {
  const t = await accepted();
  const tooLarge = new FormData();
  tooLarge.set('clientMessageId', randomUUID());
  tooLarge.set('body', 'size');
  tooLarge.append(
    'files',
    new Blob([Buffer.alloc(10 * 1024 * 1024 + 1, 65)], { type: 'text/plain' }),
    'large.txt',
  );
  expect((await client.browser.request('POST', path(t), tooLarge)).statusCode).toBe(413);
  const many = upload();
  for (let i = 0; i < 5; i++)
    many.append('files', new Blob(['a'], { type: 'text/plain' }), `f${i}.txt`);
  expect((await client.browser.request('POST', path(t), many)).statusCode).toBe(413);
});
it('file errors rollback messages and delete files already written in that attempt', async () => {
  const t = await accepted(),
    original = chat.attachments.storage.upload.bind(chat.attachments.storage);
  let count = 0;
  const spy = vi
    .spyOn(chat.attachments.storage, 'upload')
    .mockImplementation(async (data, mime) => {
      if (++count === 2) throw new Error('Injected storage failure');
      return original(data, mime);
    });
  const form = upload();
  form.append('files', new Blob(['second'], { type: 'text/plain' }), 'second.txt');
  const before = await chat.attachments.storage.keys!();
  try {
    expect((await client.browser.request('POST', path(t), form)).statusCode).toBe(500);
  } finally {
    spy.mockRestore();
  }
  expect((await page(client, t)).json().messages).toHaveLength(0);
  expect(await chat.attachments.storage.keys!()).toEqual(before);
});
it('reconciliation removes orphan files but keeps committed attachments', async () => {
  const t = await accepted(),
    r = await client.browser.request('POST', path(t), upload()),
    file = r.json().message.attachments[0];
  const key = await chat.attachments.storage.upload(Buffer.from('orphan'), 'text/plain');
  expect(await chat.attachments.cleanup()).toBeGreaterThanOrEqual(1);
  expect(await chat.attachments.storage.exists(key)).toBe(false);
  expect(
    (
      await client.browser.request(
        'GET',
        path(t, undefined, false, `/attachments/${file.id}/download`),
      )
    ).body,
  ).toBe('file');
});
it('attachment retry does not duplicate files or metadata', async () => {
  const t = await accepted(),
    key = randomUUID();
  const a = await client.browser.request(
    'POST',
    path(t),
    upload('file', 'note.txt', 'text/plain', key),
  );
  const b = await client.browser.request(
    'POST',
    path(t),
    upload('file', 'note.txt', 'text/plain', key),
  );
  expect([a.statusCode, b.statusCode]).toEqual([201, 200]);
  expect(a.json().message.id).toBe(b.json().message.id);
  expect((await page(client, t)).json().messages).toHaveLength(1);
});
it('support requires a party request and retains participation until closure, not page departure', async () => {
  let t = await accepted();
  const queuePath = '/chat/support/requests';
  const queue = async () => {
    const response = await support.browser.request('GET', queuePath);
    expect(response.statusCode).toBe(200);
    return response.json().items;
  };
  expect((await client.browser.request('GET', queuePath)).statusCode).toBe(403);
  expect(await queue()).not.toContainEqual(expect.objectContaining({ ticketId: t.id }));
  expect((await page(support, t, undefined, true)).statusCode).toBe(200);
  expect((await send(support, t, undefined, 'no', randomUUID(), true)).statusCode).toBe(403);
  expect(
    (await support.browser.request('POST', path(t, undefined, true, '/support/join'), {}))
      .statusCode,
  ).toBe(403);
  expect(
    (await client.browser.request('POST', path(t, undefined, false, '/support/request'), {}))
      .statusCode,
  ).toBe(200);
  expect(await queue()).toContainEqual(
    expect.objectContaining({ ticketId: t.id, state: 'REQUESTED' }),
  );
  expect(
    (await support.browser.request('POST', path(t, undefined, true, '/support/join'), {}))
      .statusCode,
  ).toBe(200);
  expect(await queue()).toContainEqual(
    expect.objectContaining({ ticketId: t.id, state: 'ACTIVE' }),
  );
  expect(
    (await send(support, t, undefined, 'Support reply', randomUUID(), true)).json().message,
  ).toMatchObject({ type: 'SUPPORT', author: { role: 'PLATFORM_SUPPORT' } });
  expect((await send(support, t, undefined, 'Later return', randomUUID(), true)).statusCode).toBe(
    201,
  );
  t = await action(client, t, 'close', undefined, { reason: 'Resolved' });
  expect((await send(support, t, undefined, 'closed', randomUUID(), true)).statusCode).toBe(403);
  t = await action(client, t, 'reopen');
  expect((await send(support, t, undefined, 'expired grant', randomUUID(), true)).statusCode).toBe(
    403,
  );
  expect(await queue()).not.toContainEqual(expect.objectContaining({ ticketId: t.id }));
  const history = await page(support, t, undefined, true);
  expect(history.statusCode).toBe(200);
  expect(history.json().messages).toContainEqual(
    expect.objectContaining({
      body: 'Support reply',
      type: 'SUPPORT',
      author: expect.objectContaining({ role: 'PLATFORM_SUPPORT' }),
    }),
  );
});
it('preserves literal XSS text and filenames as inert data, never HTML markup rendering', async () => {
  const t = await accepted(),
    text = '<img src=x onerror=alert(1)> javascript:alert(1)';
  const r = await send(client, t, undefined, text);
  expect(r.json().message.body).toBe(text);
  expect((await page(client, t)).json().messages[0].body).toBe(text);
});
it('rejects WebSocket connections without a one-time authenticated ticket', async () => {
  const socket = io(url, {
    transports: ['websocket'],
    extraHeaders: { Origin: config.CORS_ORIGINS[0]! },
    reconnection: false,
    autoConnect: false,
  });
  sockets.push(socket);
  const failed = new Promise((resolve) => socket.once('connect_error', resolve));
  socket.connect();
  expect(await failed).toBeTruthy();
});
it('enforces authenticated WebSocket subscription and delivers committed updates', async () => {
  const t = await accepted(),
    socket = await connect(client);
  expect(await subscribe(socket, t)).toEqual({ ok: true });
  const update = next(socket, 'chat:changed');
  expect((await send(employee, t, a, 'Realtime')).statusCode).toBe(201);
  expect(await update).toEqual({ ticketId: t.id });
  expect(await subscribe(socket, await create(), b)).toEqual({ ok: true });
  socket.disconnect();
});
it('rejects foreign subscriptions and restores missed messages after reconnect', async () => {
  const t = await accepted(),
    bad = await connect(stranger);
  expect(await subscribe(bad, t)).toEqual({ ok: false });
  bad.disconnect();
  const socket = await connect(client);
  expect((await subscribe(socket, t)).ok).toBe(true);
  socket.disconnect();
  await send(employee, t, a, 'While disconnected');
  const replacement = await connect(client);
  expect((await subscribe(replacement, t)).ok).toBe(true);
  expect((await page(client, t)).json().messages[0].body).toBe('While disconnected');
  replacement.disconnect();
});
it('revokes an active employee subscription on deactivation', async () => {
  const t = await accepted(),
    socket = await connect(employee);
  expect((await subscribe(socket, t, a)).ok).toBe(true);
  const revoked = next(socket, 'chat:revoked');
  await db.pool.execute(
    "UPDATE organization_employees SET employee_status='DEACTIVATED' WHERE id=?",
    [seatId],
  );
  try {
    expect(await revoked).toEqual({ ticketId: t.id });
  } finally {
    await db.pool.execute("UPDATE organization_employees SET employee_status='ACTIVE' WHERE id=?", [
      seatId,
    ]);
    socket.disconnect();
  }
});
it('single-use realtime tickets cannot reconnect or outlive a revoked session', async () => {
  const raw = await client.browser.request('POST', '/auth/realtime-ticket', {});
  const token = raw.json().ticket;
  await auth.consumeRealtimeTicket(token);
  await expect(auth.consumeRealtimeTicket(token)).rejects.toMatchObject({ status: 401 });
  const temp = await user('CLIENT'),
    r = await temp.browser.request('POST', '/auth/realtime-ticket', {});
  await temp.browser.request('POST', '/auth/logout', {});
  await expect(auth.consumeRealtimeTicket(r.json().ticket)).rejects.toMatchObject({ status: 401 });
});
it('rolls back DB metadata failure after bytes have been stored', async () => {
  const t = await accepted(),
    add = chat.attachments.add.bind(chat.attachments),
    keys = await chat.attachments.storage.keys!();
  const spy = vi.spyOn(chat.attachments, 'add').mockImplementation(async (...args) => {
    await add(...args);
    throw new Error('Injected metadata failure');
  });
  try {
    expect((await client.browser.request('POST', path(t), upload())).statusCode).toBe(500);
  } finally {
    spy.mockRestore();
  }
  expect((await page(client, t)).json().messages).toHaveLength(0);
  expect(await chat.attachments.storage.keys!()).toEqual(keys);
});
it('enforces the aggregate 25 MiB message limit', async () => {
  const t = await accepted(),
    form = new FormData();
  form.set('clientMessageId', randomUUID());
  form.set('body', 'aggregate');
  for (let i = 0; i < 3; i++)
    form.append(
      'files',
      new Blob([Buffer.alloc(9 * 1024 * 1024, 65)], { type: 'text/plain' }),
      `${i}.txt`,
    );
  expect((await client.browser.request('POST', path(t), form)).statusCode).toBe(413);
  expect((await page(client, t)).json().messages).toHaveLength(0);
});
it('requires active client membership for sending, but preserves owned history', async () => {
  const t = await accepted();
  await send(client, t);
  await db.pool.execute(
    "UPDATE organization_clients SET connection_status='DISCONNECTED' WHERE organization_id=? AND client_user_id=?",
    [a.id, client.id],
  );
  try {
    const read = await page(client, t);
    expect(read.statusCode).toBe(200);
    expect(read.json().canWrite).toBe(false);
    expect((await send(client, t)).statusCode).toBe(403);
  } finally {
    await db.pool.execute(
      "UPDATE organization_clients SET connection_status='CONNECTED' WHERE organization_id=? AND client_user_id=?",
      [a.id, client.id],
    );
  }
});
it('disconnects a WebSocket whose server session was revoked', async () => {
  const temp = await user('CLIENT'),
    socket = await connect(temp),
    closed = next(socket, 'disconnect');
  await temp.browser.request('POST', '/auth/logout', {});
  expect(await closed).toBeTruthy();
});
it('only one support staff can claim a request and unauthorized staff cannot request on a party behalf', async () => {
  const t = await accepted(),
    other = await user('PLATFORM_SUPPORT');
  expect(
    (await second.browser.request('POST', path(t, a, false, '/support/request'), {})).statusCode,
  ).toBe(403);
  await a.director.browser.request('POST', path(t, a, false, '/support/request'), {});
  const results = await Promise.all([
    support.browser.request('POST', path(t, undefined, true, '/support/join'), {}),
    other.browser.request('POST', path(t, undefined, true, '/support/join'), {}),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
});
it('ticket move copies only client files with no prior conversation or employee attachments', async () => {
  let t = await accepted();
  const original = await client.browser.request(
    'POST',
    path(t),
    upload('client-file', 'client.txt'),
  );
  await employee.browser.request('POST', path(t, a), upload('employee-secret', 'employee.txt'));
  t = await action(client, t, 'move', undefined, { targetOrganizationId: b.publicId });
  const history = await page(client, t);
  expect(history.json().messages).toHaveLength(1);
  expect(history.json().messages[0].body).not.toContain('With file');
  expect(
    history.json().messages[0].attachments.map((f: { filename: string }) => f.filename),
  ).toEqual(['client.txt']);
  const file = history.json().messages[0].attachments[0];
  expect(file.id).not.toBe(original.json().message.attachments[0].id);
  const downloaded = await foreign.browser.request(
    'GET',
    path(t, b, false, `/attachments/${file.id}/download`),
  );
  expect(downloaded.body).toBe('client-file');
  expect((await page(employee, t, a)).statusCode).toBe(404);
});
it('aborted multipart never creates a message or persistent temporary file', async () => {
  const { request } = await import('node:http'),
    t = await accepted(),
    csrf = await client.browser.request('GET', '/auth/csrf'),
    boundary = 'stage5-' + randomUUID(),
    before = await chat.attachments.storage.keys!();
  const prefix = `--${boundary}\r\nContent-Disposition: form-data; name="clientMessageId"\r\n\r\n${randomUUID()}\r\n--${boundary}\r\nContent-Disposition: form-data; name="body"\r\n\r\nInterrupted upload\r\n--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="aborted.txt"\r\nContent-Type: text/plain\r\n\r\n`;
  await new Promise<void>((resolve) => {
    const req = request(url + '/api/v1' + path(t), {
      method: 'POST',
      headers: {
        Origin: config.CORS_ORIGINS[0]!,
        'X-CSRF-Token': csrf.json().csrfToken,
        Cookie: Object.entries(client.browser.cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
        'Content-Length': 1000000,
      },
    });
    req.on('error', () => {});
    req.write(prefix + 'partial bytes');
    setTimeout(() => {
      req.destroy();
      resolve();
    }, 200);
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect((await page(client, t)).json().messages).toHaveLength(0);
  expect(await chat.attachments.storage.keys!()).toEqual(before);
});
it('realtime ticket endpoint requires session/CSRF, rejects forged attributes and expires tickets', async () => {
  expect((await new Browser().request('POST', '/auth/realtime-ticket', {})).statusCode).toBe(401);
  expect(
    (await client.browser.request('POST', '/auth/realtime-ticket', {}, false)).statusCode,
  ).toBe(403);
  expect(
    (await client.browser.request('POST', '/auth/realtime-ticket', { role: 'PLATFORM_ADMIN' }))
      .statusCode,
  ).toBe(400);
  const r = await client.browser.request('POST', '/auth/realtime-ticket', {}),
    raw = r.json().ticket;
  const { tokenHash } = await import('./security/tokens.js'),
    key = 'identity:ws:' + tokenHash(raw);
  expect(await redis.ttl(key)).toBeGreaterThan(0);
  expect(await redis.ttl(key)).toBeLessThanOrEqual(30);
  await redis.pexpire(key, 1);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await expect(auth.consumeRealtimeTicket(raw)).rejects.toMatchObject({ status: 401 });
});
