import { testPlan } from './test-billing-fixtures.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseConfig } from '../backend/dist/config.js';
import { createDatabase } from '../backend/dist/database/index.js';
import { createRedis } from '../backend/dist/redis.js';
import { createLogger } from '../backend/dist/logging.js';
import { AuthService } from '../backend/dist/modules/auth/index.js';
import { UsersService } from '../backend/dist/modules/users/index.js';
import { createOrganizationRuntime } from '../backend/dist/organization-runtime.js';
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'), 'Only a dedicated *_test database');
assert.ok(['localhost', '127.0.0.1'].includes(process.env.MYSQL_HOST));
assert.equal(process.env.COMPOSE_SMTP_HOST || 'mailpit', 'mailpit');
const base = process.env.AUTH_PRODUCTION_APP_URL;
assert.equal(new URL(base).hostname, 'localhost');
const config = parseConfig(process.env),
  db = createDatabase(config),
  redis = createRedis(config, createLogger({ ...config, LOG_LEVEL: 'silent' })),
  auth = new AuthService(config, db, redis, new UsersService(db));
const PASSWORD = 'Cedar!marble7-orbit-Passphrase',
  receipts = new Map(),
  runtime = createOrganizationRuntime(db, auth, {
    verify: async (ref) => {
      assert.ok(receipts.has(ref));
      return receipts.get(ref);
    },
  });
const secrets = [PASSWORD];
class Browser {
  jar = {};
  async request(method, path, body, attempt = 0) {
    const r = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        Origin: base,
        Cookie: Object.entries(this.jar)
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 429 && attempt < 2) {
      const seconds = Math.min(60, Math.max(1, Number(r.headers.get('retry-after')) || 1));
      await r.arrayBuffer();
      console.log('Observed HTTP rate limit; respecting Retry-After');
      await delay(seconds * 1000 + 100);
      return this.request(method, path, body, attempt + 1);
    }
    await delay(160);
    for (const c of r.headers.getSetCookie()) {
      const pair = c.split(';')[0],
        at = pair.indexOf('=');
      if (pair.slice(at + 1)) this.jar[pair.slice(0, at)] = pair.slice(at + 1);
      else delete this.jar[pair.slice(0, at)];
    }
    return r;
  }
  async mutate(method, path, body, attempt = 0) {
    const c = await this.request('GET', '/auth/csrf');
    assert.equal(c.status, 200);
    const csrf = (await c.json()).csrfToken;
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        Origin: base,
        Cookie: Object.entries(this.jar)
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        'X-CSRF-Token': csrf,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 429 && attempt < 2) {
      const seconds = Math.min(60, Math.max(1, Number(response.headers.get('retry-after')) || 1));
      await response.arrayBuffer();
      console.log('Observed HTTP rate limit; respecting Retry-After');
      await delay(seconds * 1000 + 100);
      return this.mutate(method, path, body, attempt + 1);
    }
    await delay(160);
    for (const c of response.headers.getSetCookie()) {
      const pair = c.split(';')[0],
        at = pair.indexOf('=');
      if (pair.slice(at + 1)) this.jar[pair.slice(0, at)] = pair.slice(at + 1);
      else delete this.jar[pair.slice(0, at)];
    }
    return response;
  }
  async login(email) {
    const r = await this.mutate('POST', '/auth/login', { email, password: PASSWORD });
    assert.equal(r.status, 200, await r.text());
  }
}
async function token(email, page) {
  for (let i = 0; i < 200; i++) {
    const inbox = await fetch(
      `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/messages`,
    ).then((r) => r.json());
    for (const m of inbox.messages || [])
      if (m.To?.some((to) => to.Address === email)) {
        const mail = await fetch(
          `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/message/${m.ID}`,
        ).then((r) => r.json());
        const value = new RegExp(`/${page}#token=([A-Za-z0-9_-]{43})`).exec(mail.Text)?.[1];
        if (value) {
          secrets.push(value);
          return value;
        }
      }
    await delay(200);
  }
  throw new Error('SMTP activation timed out');
}
async function activate(browser, email) {
  const r = await browser.mutate('POST', '/auth/activation', {
    legalAcceptance: {
      version: '1.0',
      personalDataConsent: true,
      termsAccepted: true,
      privacyAcknowledged: true,
    },
    token: await token(email, 'activate'),
    firstName: 'E2E User',
    password: PASSWORD,
  });
  assert.equal(r.status, 204, await r.text());
  await browser.login(email);
}
async function organization(label, count) {
  const reference = randomUUID(),
    email = `ticket-dir-${randomUUID()}@identity.test`;
  receipts.set(reference, {
    confirmationId: reference,
    directorEmail: email,
    organizationName: `Ticket E2E ${label}`,
    employeeLimit: count,
    tariffVersionId: (await testPlan(db, count)).versionId,
  });
  const { id } = await runtime.organizations.createAfterPayment(reference),
    director = new Browser();
  await activate(director, email);
  assert.equal(
    (
      await director.mutate('PUT', `/organizations/${id}/settings`, {
        clientConnectionMode: 'AUTO',
        clientRegistrationEnabled: true,
        timezone: 'UTC',
        acceptsCommonTickets: true,
      })
    ).status,
    204,
  );
  const code = (await (await director.mutate('POST', `/organizations/${id}/code`)).json()).code;
  secrets.push(code);
  const seats = (await (await director.request('GET', `/employees/${id}`)).json()).employees;
  const employees = [];
  for (const seat of seats) {
    const invitation = (
        await (await director.mutate('POST', `/employees/${id}/${seat.id}/invitation`)).json()
      ).url,
      link = new URLSearchParams(new URL(invitation).hash.slice(1)).get('token');
    secrets.push(link);
    const email = `ticket-employee-${randomUUID()}@identity.test`,
      browser = new Browser();
    assert.equal(
      (
        await browser.mutate('POST', '/employees/claim', {
          legalAcceptance: {
            version: '1.0',
            personalDataConsent: true,
            termsAccepted: true,
            privacyAcknowledged: true,
          },
          token: link,
          email,
        })
      ).status,
      202,
    );
    await activate(browser, email);
    employees.push({ email, browser, seatId: seat.id });
  }
  return { id, email, director, code, employees };
}
async function ticket(browser, body) {
  const r = await browser.mutate('POST', '/tickets/', body);
  if (r.status !== 201) throw new Error(`Create failed ${r.status}: ${await r.text()}`);
  return (await r.json()).ticket;
}

async function act(browser, t, name, org, extra = {}) {
  const r = await browser.mutate(
    'POST',
    `/tickets/${t.id}/actions/${name}${org ? `?organizationId=${org.id}` : ''}`,
    { version: t.version, ...extra },
  );
  if (r.status !== 200) throw new Error(`Action failed ${r.status}: ${await r.text()}`);
  return (await r.json()).ticket;
}
try {
  await redis.connect();
  await auth.initialize();
  const a = await organization('A', 2),
    b = await organization('B', 1),
    client = new Browser(),
    clientEmail = `ticket-client-${randomUUID()}@identity.test`;
  assert.equal(
    (
      await client.mutate('POST', '/clients/register', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        code: a.code,
        email: clientEmail,
        password: PASSWORD,
        firstName: 'E2E',
        lastName: 'Client',
        companyName: 'Private E2E company',
        phone: '+70000000123',
      })
    ).status,
    202,
  );
  assert.equal(
    (
      await client.mutate('POST', '/auth/email/verify', {
        token: await token(clientEmail, 'verify-email'),
      })
    ).status,
    204,
  );
  await client.login(clientEmail);
  assert.equal((await client.mutate('POST', '/clients/connections', { code: b.code })).status, 200);
  let common = await ticket(client, {
    title: 'Common ticket E2E',
    description: 'Indefinite waiting and atomic acceptance',
    ticketType: 'COMMON',
    priority: 'HIGH',
    desiredDeadline: null,
  });
  for (const [org, e] of [
    [a, a.employees[0]],
    [b, b.employees[0]],
  ]) {
    const r = await e.browser.request('GET', `/tickets/${common.id}?organizationId=${org.id}`);
    assert.equal(r.status, 200);
    const dto = (await r.json()).ticket;
    assert.deepEqual(Object.keys(dto.client), ['name']);
    assert.ok(!JSON.stringify(dto).includes(clientEmail));
  }
  const replies = await Promise.all(
    [
      [a, a.employees[0]],
      [b, b.employees[0]],
    ].map(async ([org, e]) => ({
      org,
      e,
      response: await e.browser.mutate(
        'POST',
        `/tickets/${common.id}/actions/accept?organizationId=${org.id}`,
        { version: common.version },
      ),
    })),
  );
  assert.equal(replies.filter((r) => r.response.status === 200).length, 1);
  const winner = replies.find((r) => r.response.status === 200),
    loser = replies.find((r) => r !== winner);
  assert.ok([404, 409].includes(loser.response.status));
  common = (await winner.response.json()).ticket;
  assert.equal(
    (await loser.e.browser.request('GET', `/tickets/${common.id}?organizationId=${loser.org.id}`))
      .status,
    404,
  );
  assert.equal(common.client.email, clientEmail);
  common = await act(winner.e.browser, common, 'complete', winner.org);
  assert.equal(common.status, 'AWAITING_CONFIRMATION');
  common = await act(client, common, 'reject', undefined, { reason: 'Still unresolved' });
  assert.equal(common.status, 'IN_PROGRESS');
  common = await act(winner.e.browser, common, 'complete', winner.org);
  common = await act(client, common, 'confirm');
  assert.equal(common.status, 'CLOSED');
  common = await act(client, common, 'reopen');
  assert.equal(common.organizationId, winner.org.id);
  assert.equal(common.assignee, null);
  let normal = await ticket(client, {
    title: 'Organization ticket E2E',
    description: 'Assignment, transfer, deadlines and history',
    ticketType: 'ORGANIZATION',
    organizationId: a.id,
    priority: 'NORMAL',
    desiredDeadline: '2020-01-01T00:00:00Z',
  });
  assert.equal(normal.overdue, true);
  const accepted = await Promise.all(
    a.employees.map(async (e) => ({
      e,
      response: await e.browser.mutate(
        'POST',
        `/tickets/${normal.id}/actions/accept?organizationId=${a.id}`,
        { version: normal.version },
      ),
    })),
  );
  assert.equal(accepted.filter((r) => r.response.status === 200).length, 1);
  normal = (await accepted.find((r) => r.response.status === 200).response.json()).ticket;
  normal = await act(a.director, normal, 'assign', a, { employeeId: a.employees[1].seatId });
  normal = await act(a.employees[1].browser, normal, 'transfer', a, {
    employeeId: a.employees[0].seatId,
  });
  normal = await act(a.employees[0].browser, normal, 'complete', a);
  normal = await act(a.director, normal, 'close', a, {
    reason: 'Client silence; director confirmed resolution manually',
  });
  assert.equal(normal.closedReason, 'DIRECTOR_CLOSED');
  normal = await act(client, normal, 'reopen');
  const before = normal;
  normal = await act(client, normal, 'move', undefined, { targetOrganizationId: b.id });
  assert.notEqual(normal.id, before.id);
  assert.equal(normal.title, before.title);
  assert.equal(
    (await b.employees[0].browser.request('GET', `/tickets/${before.id}?organizationId=${b.id}`))
      .status,
    404,
  );
  const history = await client.request('GET', `/tickets/${normal.id}/history`);
  assert.equal((await history.json()).history.length, 1);
  let cancelled = await ticket(client, {
    title: 'Cancelled common E2E',
    description: 'Cancellation is explicit',
    ticketType: 'COMMON',
    priority: 'LOW',
  });
  cancelled = await act(client, cancelled, 'close', undefined, {
    reason: 'Cancel pending request',
  });
  assert.equal(
    (await a.employees[0].browser.request('GET', `/tickets/${cancelled.id}?organizationId=${a.id}`))
      .status,
    404,
  );
  const uiTicket = await ticket(client, {
    title: 'InSource — браузерная проверка тикетов',
    description: 'Реальная тестовая заявка для проверки интерфейса клиента и сотрудника.',
    ticketType: 'ORGANIZATION',
    organizationId: a.id,
    priority: 'NORMAL',
    desiredDeadline: null,
  });
  const list = await client.request('GET', '/tickets/?pageSize=2&sort=deadline&direction=asc');
  assert.equal(list.status, 200);
  assert.equal((await list.json()).tickets.length, 2);
  for (const path of [
    '/tickets',
    '/tickets/new',
    `/tickets/${uiTicket.id}`,
    `/organizations/${a.id}/tickets`,
  ]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes('id="root"'));
  }
  await writeFile(
    '.test-runtime/stage4-browser-fixture.json',
    JSON.stringify(
      {
        base,
        organizationId: a.id,
        directorEmail: a.email,
        clientEmail,
        employeeEmail: a.employees[0].email,
        secondEmployeeEmail: a.employees[1].email,
        ticketId: uiTicket.id,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  for (const browser of [
    client,
    a.director,
    b.director,
    ...a.employees.map((e) => e.browser),
    ...b.employees.map((e) => e.browser),
  ])
    assert.equal((await browser.mutate('POST', '/auth/logout')).status, 204);
  const logs = execFileSync(
    'docker',
    [
      'compose',
      '-p',
      process.env.IDENTITY_TEST_PROJECT || 'insource-auth-test',
      '-f',
      'docker-compose.yml',
      '-f',
      'docker-compose.production.yml',
      'logs',
      '--since',
      '10m',
      'backend',
      'worker',
      'frontend',
    ],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  for (const secret of secrets)
    assert.ok(!logs.includes(secret), 'Sensitive value found in container logs');
  console.log(
    'PASS real Nginx tickets: SMTP fixture activation, creation, indefinite common waiting, hidden contacts, concurrent single winner, lifecycle/rejection/confirmation/reopening, director assignment/closure, employee transfer, move/history, deadline, pagination, cancellation, SPA and logout',
  );
} finally {
  redis.disconnect();
  await db.close();
}
