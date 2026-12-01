import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { parseConfig } from '../backend/dist/config.js';
import { createDatabase } from '../backend/dist/database/index.js';
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'));
assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST));
const fixture = JSON.parse(await readFile('.test-runtime/stage5-browser-fixture.json', 'utf8')),
  base = process.env.AUTH_PRODUCTION_APP_URL;
assert.equal(fixture.base, base);
assert.equal(new URL(base).hostname, 'localhost');
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
class Browser {
  jar = {};
  async request(method, path, body, attempt = 0) {
    const headers = {
      Origin: base,
      Cookie: Object.entries(this.jar)
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
    };
    if (method !== 'GET') {
      const c = await this.request('GET', '/auth/csrf');
      assert.equal(c.status, 200);
      headers['X-CSRF-Token'] = (await c.json()).csrfToken;
    }
    headers.Cookie = Object.entries(this.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + '/api/v1' + path, {
      method,
      headers,
      ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60000),
    });
    for (const c of r.headers.getSetCookie()) {
      const pair = c.split(';')[0],
        at = pair.indexOf('=');
      if (pair.slice(at + 1)) this.jar[pair.slice(0, at)] = pair.slice(at + 1);
      else delete this.jar[pair.slice(0, at)];
    }
    if (r.status === 429 && attempt < 3) {
      const seconds = Math.min(60, Math.max(1, Number(r.headers.get('retry-after')) || 1));
      await r.arrayBuffer();
      console.log('Rate limit observed; waiting Retry-After');
      await delay(seconds * 1000 + 100);
      return this.request(method, path, body, attempt + 1);
    }
    await delay(160);
    return r;
  }
  async json(method, path, body, expected = 200) {
    const r = await this.request(method, path, body);
    assert.equal(r.status, expected, `${method} ${path}`);
    return r.status === 204 ? undefined : r.json();
  }
  async login(email) {
    await this.json('POST', '/auth/login', { email, password: PASSWORD });
  }
}

const client = new Browser(),
  employee = new Browser(),
  director = new Browser(),
  sockets = [];
const db = createDatabase(parseConfig(process.env));
const compose = (args) =>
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
      '-f',
      'infrastructure/docker/compose.identity-test.yml',
      ...args,
    ],
    { stdio: 'inherit', timeout: 180000 },
  );
let stopped = false;
async function notices(browser) {
  return browser.json('GET', '/notifications/?pageSize=100');
}
async function find(browser, type, ticketId) {
  for (let i = 0; i < 30; i++) {
    const page = await notices(browser),
      notice = page.notifications.find((n) => n.type === type && n.target?.includes(ticketId));
    if (notice) return notice;
    await delay(300);
  }
  throw new Error('Notification not delivered: ' + type);
}
async function connect(browser) {
  const { ticket } = await browser.json('POST', '/auth/realtime-ticket', {}),
    socket = io(base, {
      path: process.env.WS_PATH || '/socket.io',
      transports: ['websocket'],
      extraHeaders: { Origin: base },
      auth: { token: ticket },
      reconnection: false,
      autoConnect: false,
    });
  sockets.push(socket);
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });
  return socket;
}
function next(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(event + ' timeout')), 8000);
    socket.once(event, () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
try {
  await client.login(fixture.clientEmail);
  if (process.argv.includes('--restored')) {
    const saved = JSON.parse(
      await readFile('.test-runtime/stage6-notifications-fixture.json', 'utf8'),
    );
    assert.equal(saved.base, base);
    const page = await notices(client);
    assert.ok(page.notifications.some((n) => n.id === saved.notificationId));
    assert.equal((await client.json('GET', '/notifications/count')).unreadCount, page.unreadCount);
    await client.json('POST', '/auth/logout', {}, 204);
    console.log('PASS original notification preserved after full container recreation');
  } else {
    await employee.login(fixture.employeeEmail);
    await director.login(fixture.directorEmail);
    const initial = (await notices(client)).unreadCount;
    compose(
      process.argv.includes('--crash')
        ? ['kill', '--signal', 'SIGKILL', 'worker']
        : ['stop', '--timeout', '20', 'worker'],
    );
    stopped = true;
    let { ticket } = await client.json(
      'POST',
      '/tickets/',
      {
        title: 'Notification flow ' + randomUUID(),
        description: 'Real durable event delivery',
        ticketType: 'ORGANIZATION',
        organizationId: fixture.organizationId,
        priority: 'NORMAL',
      },
      201,
    );
    ({ ticket } = await employee.json(
      'POST',
      `/tickets/${ticket.id}/actions/accept?organizationId=${fixture.organizationId}`,
      { version: ticket.version },
    ));
    assert.equal((await notices(client)).unreadCount, initial);
    const [pending] = await db.pool.execute(
      "SELECT public_id,status FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.ticketId'))=?",
      [ticket.id],
    );
    assert.ok(pending.some((row) => row.status === 'PENDING'));
    compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'worker']);
    stopped = false;
    const accepted = await find(client, 'TICKET_ACCEPTED', ticket.id);
    console.log(
      'PASS business event persisted while Worker stopped; restart materialized its notification',
    );
    const socket = await connect(client),
      directorSocket = await connect(director);
    let directorHint = false;
    directorSocket.on('notifications:changed', () => {
      directorHint = true;
    });
    const hint = next(socket, 'notifications:changed');
    await employee.json(
      'POST',
      `/chat/${ticket.id}/messages?organizationId=${fixture.organizationId}`,
      {
        clientMessageId: randomUUID(),
        body: 'Notification test message <img src=x onerror=alert(1)>',
      },
      201,
    );
    await hint;
    const chat = await find(client, 'CHAT_MESSAGE', ticket.id);
    assert.equal(directorHint, false);
    assert.ok(!chat.title.includes('<img'));
    assert.equal(
      (await employee.request('POST', `/notifications/${chat.id}/read`, {})).status,
      404,
    );
    const before = (await notices(client)).unreadCount;
    await client.json('POST', `/notifications/${accepted.id}/read`, {}, 204);
    await client.json('POST', `/notifications/${accepted.id}/read`, {}, 204);
    assert.equal((await notices(client)).unreadCount, before - 1);
    await client.json('POST', `/notifications/${accepted.id}/hide`, {}, 204);
    assert.ok(!(await notices(client)).notifications.some((n) => n.id === accepted.id));
    ({ ticket } = await employee.json(
      'POST',
      `/tickets/${ticket.id}/actions/complete?organizationId=${fixture.organizationId}`,
      { version: ticket.version },
    ));
    ({ ticket } = await client.json('POST', `/tickets/${ticket.id}/actions/reject`, {
      version: ticket.version,
      reason: 'Synthetic rejection for notification verification',
    }));
    await find(director, 'CLIENT_REJECTED', ticket.id);
    await find(employee, 'CLIENT_REJECTED', ticket.id);
    for (let i = 0; i < 30; i++) {
      const [rows] = await db.pool.execute(
        "SELECT id FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.ticketId'))=? AND status<>'DELIVERED'",
        [ticket.id],
      );
      if (!rows.length) break;
      await delay(300);
      if (i === 29) throw new Error('Pending events remain');
    }
    await writeFile(
      '.test-runtime/stage6-notifications-fixture.json',
      JSON.stringify({ ...fixture, ticketId: ticket.id, notificationId: chat.id }, null, 2),
      { mode: 0o600 },
    );
    for (const browser of [client, employee, director])
      await browser.json('POST', '/auth/logout', {}, 204);
    console.log(
      'PASS real Nginx notifications: durable Worker recovery, private authorized realtime, role matrix, read/hide/idempotence, client rejection, safe content and logout',
    );
  }
} finally {
  sockets.forEach((s) => s.disconnect());
  if (stopped) compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'worker']);
  await db.close();
}
