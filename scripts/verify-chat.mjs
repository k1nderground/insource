import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { parseConfig } from '../backend/dist/config.js';
import { createDatabase } from '../backend/dist/database/index.js';
import { AuthService } from '../backend/dist/modules/auth/index.js';
import { UsersService } from '../backend/dist/modules/users/index.js';
import { createRedis } from '../backend/dist/redis.js';
import { createLogger } from '../backend/dist/logging.js';
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'));
assert.ok(['localhost', '127.0.0.1'].includes(process.env.MYSQL_HOST));
const fixture = JSON.parse(await readFile('.test-runtime/stage4-browser-fixture.json', 'utf8')),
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
  support = new Browser(),
  sockets = [];
let db, redis;
async function socketFor(browser) {
  const { ticket } = await browser.json('POST', '/auth/realtime-ticket', {});
  const socket = io(base, {
    transports: ['websocket'],
    path: process.env.WS_PATH || '/socket.io',
    auth: { token: ticket },
    extraHeaders: { Origin: base },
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
async function subscribe(socket, id, organizationId) {
  const ack = await socket
    .timeout(7000)
    .emitWithAck('chat:subscribe', { ticketId: id, ...(organizationId ? { organizationId } : {}) });
  assert.equal(ack.ok, true);
}
function event(socket, name) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(name + ' timeout')), 7000);
    socket.once(name, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}
try {
  await client.login(fixture.clientEmail);
  if (process.argv.includes('--restored')) {
    const saved = JSON.parse(await readFile('.test-runtime/stage5-browser-fixture.json', 'utf8'));
    assert.equal(saved.base, base);
    assert.equal(saved.clientEmail, fixture.clientEmail);
    const root = `/chat/${saved.ticketId}`;
    const history = await client.json('GET', root + '/messages');
    assert.ok(history.messages.some((m) => m.attachments.some((a) => a.id === saved.attachmentId)));
    const file = await client.request('GET', root + `/attachments/${saved.attachmentId}/download`);
    assert.equal(file.status, 200);
    assert.equal(await file.text(), 'stage5-private-bytes');
    const socket = await socketFor(client);
    await subscribe(socket, saved.ticketId);
    const pong = event(socket, 'system:pong');
    socket.emit('system:ping', { message: 'stage5-restored' });
    assert.deepEqual(await pong, { message: 'stage5-restored' });
    await client.json('POST', '/auth/logout', {}, 204);
    console.log(
      'PASS restored stack: original chat/attachment readable after full recreation; authenticated WebSocket ping/pong through Nginx',
    );
  } else {
    await employee.login(fixture.employeeEmail);
    await director.login(fixture.directorEmail);
    let { ticket } = await client.json(
      'POST',
      '/tickets/',
      {
        title: 'Stage 5 ' + randomUUID(),
        description: 'Real Nginx chat and private files verification',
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
    const root = `/chat/${ticket.id}`,
      org = `?organizationId=${fixture.organizationId}`,
      socket = await socketFor(client);
    await subscribe(socket, ticket.id);
    let delivered = event(socket, 'chat:changed');
    const first = await employee.json(
      'POST',
      root + '/messages' + org,
      { clientMessageId: randomUUID(), body: 'Realtime through Nginx' },
      201,
    );
    assert.deepEqual(await delivered, { ticketId: ticket.id });
    const key = randomUUID(),
      form = () => {
        const f = new FormData();
        f.set('clientMessageId', key);
        f.set('body', 'Private attachment <img src=x onerror=alert(1)>');
        f.append(
          'files',
          new Blob(['stage5-private-bytes'], { type: 'text/plain' }),
          'private.txt',
        );
        return f;
      };
    const sent = await client.json('POST', root + '/messages', form(), 201),
      again = await client.json('POST', root + '/messages', form());
    assert.equal(again.message.id, sent.message.id);
    const file = sent.message.attachments[0],
      download = await employee.request('GET', root + `/attachments/${file.id}/download` + org);
    assert.equal(download.status, 200);
    assert.equal(await download.text(), 'stage5-private-bytes');
    assert.match(download.headers.get('content-disposition'), /^attachment;/);
    const denied = await new Browser().request('GET', root + `/attachments/${file.id}/download`);
    assert.equal(denied.status, 401);
    socket.disconnect();
    await director.json(
      'POST',
      root + '/messages' + org,
      { clientMessageId: randomUUID(), body: 'Saved while client offline' },
      201,
    );
    const recovered = await client.json('GET', root + '/messages?after=' + sent.message.cursor);
    assert.equal(recovered.messages[0].body, 'Saved while client offline');
    const replacement = await socketFor(client);
    await subscribe(replacement, ticket.id);
    const config = parseConfig(process.env);
    db = createDatabase(config);
    redis = createRedis(config, createLogger({ ...config, LOG_LEVEL: 'silent' }));
    const auth = new AuthService(config, db, redis, new UsersService(db));
    const email = `chat-support-${randomUUID()}@identity.test`,
      hash = await auth.passwords.hash(PASSWORD);
    await db.pool.execute(
      "INSERT INTO users(public_id,role,email,email_normalized,password_hash,first_name,status,email_verified_at) VALUES (?,'PLATFORM_SUPPORT',?,?,?,'Test support','ACTIVE',UTC_TIMESTAMP(3))",
      [randomUUID(), email, email, hash],
    );
    await support.login(email);
    const platform = '?platformReason=Stage%205%20Nginx%20verification';
    assert.equal(
      (
        await support.request('POST', root + '/messages' + platform, {
          clientMessageId: randomUUID(),
          body: 'Not allowed before request',
        })
      ).status,
      403,
    );
    await client.json('POST', root + '/support/request', {});
    await support.json('POST', root + '/support/join' + platform, {});
    const reply = await support.json(
      'POST',
      root + '/messages' + platform,
      { clientMessageId: randomUUID(), body: 'Support joined by party request' },
      201,
    );
    assert.equal(reply.message.type, 'SUPPORT');
    if (process.argv.includes('--persistence')) {
      replacement.disconnect();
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
          'up',
          '-d',
          '--force-recreate',
          '--no-deps',
          '--wait',
          '--wait-timeout',
          '150',
          'backend',
          'worker',
        ],
        { stdio: 'inherit', timeout: 180000 },
      );
      const kept = await client.request('GET', root + `/attachments/${file.id}/download`);
      assert.equal(kept.status, 200);
      assert.equal(await kept.text(), 'stage5-private-bytes');
      const history = await client.json('GET', root + '/messages');
      assert.ok(history.messages.some((m) => m.id === sent.message.id));
      const restarted = await socketFor(client);
      await subscribe(restarted, ticket.id);
      delivered = event(restarted, 'chat:changed');
      await employee.json(
        'POST',
        root + '/messages' + org,
        { clientMessageId: randomUUID(), body: 'After backend restart' },
        201,
      );
      assert.equal((await delivered).ticketId, ticket.id);
      console.log(
        'PASS persisted message/file and authenticated realtime after backend/Worker recreation',
      );
    }
    ({ ticket } = await client.json('POST', `/tickets/${ticket.id}/actions/close`, {
      version: ticket.version,
      reason: 'Verification finished',
    }));
    assert.equal(
      (
        await support.request('POST', root + '/messages' + platform, {
          clientMessageId: randomUUID(),
          body: 'Forbidden after closure',
        })
      ).status,
      403,
    );
    ({ ticket } = await client.json('POST', `/tickets/${ticket.id}/actions/reopen`, {
      version: ticket.version,
    }));
    assert.equal(
      (
        await support.request('POST', root + '/messages' + platform, {
          clientMessageId: randomUUID(),
          body: 'Old grant cannot return',
        })
      ).status,
      403,
    );
    assert.ok(
      (await client.json('GET', root + '/messages')).messages.some(
        (m) => m.id === first.message.id,
      ),
    );
    await writeFile(
      '.test-runtime/stage5-browser-fixture.json',
      JSON.stringify(
        { ...fixture, supportEmail: email, ticketId: ticket.id, attachmentId: file.id },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    for (const browser of [client, employee, director, support])
      await browser.json('POST', '/auth/logout', {}, 204);
    console.log(
      'PASS real Nginx chat: cookie/CSRF, authenticated WebSocket, committed realtime, offline catch-up, idempotent multipart, private download, support request/join/closure, immutable history, logout',
    );
  }
} finally {
  sockets.forEach((s) => s.disconnect());
  if (db) await db.close();
  redis?.disconnect();
}
