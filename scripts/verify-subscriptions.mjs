import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { parseConfig } from '../backend/dist/config.js';
import { createDatabase } from '../backend/dist/database/index.js';
import { createLogger } from '../backend/dist/logging.js';
import { createRedis } from '../backend/dist/redis.js';
import { AuthService } from '../backend/dist/modules/auth/index.js';
import { UsersService } from '../backend/dist/modules/users/index.js';
import { createOrganizationRuntime } from '../backend/dist/organization-runtime.js';
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'));
assert.ok(['localhost', '127.0.0.1'].includes(process.env.MYSQL_HOST));
const base = process.env.AUTH_PRODUCTION_APP_URL;
assert.equal(new URL(base).hostname, 'localhost');
assert.equal(new URL(base).port, '8082');
const config = parseConfig(process.env),
  db = createDatabase(config),
  logger = createLogger({ ...config, LOG_LEVEL: 'silent' }),
  redis = createRedis(config, logger),
  auth = new AuthService(config, db, redis, new UsersService(db));
const PASSWORD = 'Cedar!marble7-orbit-Passphrase',
  reason = 'Isolated stage 7 Nginx verification';
class Browser {
  jar = {};
  async request(method, path, body, attempt = 0) {
    const headers = { Origin: base };
    if (method !== 'GET') {
      const c = await this.request('GET', '/auth/csrf');
      assert.equal(c.status, 200);
      headers['X-CSRF-Token'] = (await c.json()).csrfToken;
    }
    headers.Cookie = Object.entries(this.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + '/api/v1' + path, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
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
      console.log('Rate limit observed; respecting Retry-After');
      await delay(seconds * 1000 + 100);
      return this.request(method, path, body, attempt + 1);
    }
    await delay(160);
    return r;
  }
  async json(method, path, body, status = 200) {
    const r = await this.request(method, path, body);
    assert.equal(r.status, status, method + ' ' + path);
    return status === 204 ? undefined : r.json();
  }
  async login(email) {
    await this.json('POST', '/auth/login', { email, password: PASSWORD });
  }
}
const administrator = new Browser(),
  director = new Browser();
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
      ...args,
    ],
    { stdio: 'inherit', timeout: 180000 },
  );
async function token(email) {
  for (let i = 0; i < 60; i++) {
    const inbox = await fetch(
      `http://localhost:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/messages`,
    ).then((r) => r.json());
    for (const m of inbox.messages || [])
      if (m.To?.some((t) => t.Address === email)) {
        const full = await fetch(
          `http://localhost:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/message/${m.ID}`,
        ).then((r) => r.json());
        return /#token=([A-Za-z0-9_-]{43})/.exec(full.Text)[1];
      }
    await delay(300);
  }
  throw new Error('Activation SMTP unavailable');
}
let socket,
  stopped = false,
  pauseToRecover;
try {
  if (process.argv.includes('--restored')) {
    const f = JSON.parse(await readFile('.test-runtime/stage7-billing-fixture.json', 'utf8'));
    assert.equal(f.base, base);
    await administrator.login(f.adminEmail);
    await director.login(f.directorEmail);
    const dashboard = await director.json(
      'GET',
      `/subscriptions/organizations/${f.organizationId}`,
    );
    assert.equal(dashboard.paused, true);
    assert.equal(dashboard.current.id, f.subscriptionId);
    assert.equal(dashboard.current.tariff.versionId, f.oldVersionId);
    assert.ok(dashboard.periods.some((p) => p.id === f.futureId));
    const notifications = await director.json('GET', '/notifications/?pageSize=100');
    assert.ok(notifications.notifications.some((n) => n.id === f.notificationId));
    await administrator.json(
      'POST',
      `/subscriptions/admin/pauses/${f.pauseId}/resume`,
      { reason },
      204,
    );
    const resumed = await director.json('GET', `/subscriptions/organizations/${f.organizationId}`);
    assert.equal(resumed.paused, false);
    const end = resumed.current.endsAt;
    await administrator.json(
      'POST',
      `/subscriptions/admin/pauses/${f.pauseId}/resume`,
      { reason },
      204,
    );
    assert.equal(
      (await director.json('GET', `/subscriptions/organizations/${f.organizationId}`)).current
        .endsAt,
      end,
    );
    console.log(
      'PASS original subscription versions, queued renewal, notification and persisted pause survived full recreation; resume is idempotent',
    );
  } else {
    await redis.connect();
    await auth.initialize();
    const adminEmail = 'billing-admin-' + randomUUID() + '@identity.test',
      adminPublicId = randomUUID(),
      hash = await auth.passwords.hash(PASSWORD);
    await db.pool.execute(
      "INSERT INTO users(public_id,role,email,email_normalized,password_hash,first_name,status,email_verified_at) VALUES(?,'PLATFORM_ADMIN',?,?,?,'Isolated billing admin','ACTIVE',UTC_TIMESTAMP(3))",
      [adminPublicId, adminEmail, adminEmail, hash],
    );
    await administrator.login(adminEmail);
    async function createPlan(period, limit) {
      let { tariff } = await administrator.json(
        'POST',
        '/tariffs/',
        {
          code: 'e2e-' + randomUUID(),
          reason,
          terms: {
            name: 'E2E ' + period + ' ' + randomUUID(),
            description: 'Synthetic isolated stand only',
            billingPeriod: period,
            price: period === 'YEAR' ? '1000.00' : '123.45',
            currency: 'RUB',
            employeeLimit: limit,
            features: { tickets: true, chat: true, attachments: true },
            supportLevel: period === 'YEAR' ? 'PRIORITY' : 'BUSINESS_HOURS',
          },
        },
        201,
      );
      ({ tariff } = await administrator.json('PUT', `/tariffs/${tariff.id}/state`, {
        revision: tariff.revision,
        status: 'PUBLISHED',
        reason,
      }));
      return tariff;
    }
    const month = await createPlan('MONTH', 2),
      year = await createPlan('YEAR', 4),
      confirmationId = randomUUID(),
      directorEmail = 'billing-director-' + randomUUID() + '@identity.test';
    const runtime = createOrganizationRuntime(db, auth, {
      verify: async () => ({
        confirmationId,
        organizationName: 'Stage 7 isolated organization',
        directorEmail,
        employeeLimit: 2,
        tariffVersionId: month.versionId,
      }),
    });
    const first = await runtime.organizations.createAfterPayment(confirmationId);
    assert.deepEqual(await runtime.organizations.createAfterPayment(confirmationId), first);
    await director.json(
      'POST',
      '/auth/activation',
      {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        token: await token(directorEmail),
        firstName: 'Billing director',
        password: PASSWORD,
      },
      204,
    );
    await director.login(directorEmail);
    const root = `/subscriptions/organizations/${first.id}`;
    let dashboard = await director.json('GET', root);
    assert.equal(dashboard.current.tariff.terms.price, '123.45');
    const { tariff: revised } = await administrator.json('POST', `/tariffs/${month.id}/versions`, {
      revision: month.revision,
      terms: { ...month.terms, price: '234.56' },
      reason,
    });
    assert.equal((await director.json('GET', root)).current.tariff.versionId, month.versionId);
    compose(['stop', '--timeout', '20', 'worker']);
    stopped = true;
    const organization = await db.transaction((tx) =>
      runtime.organizations.billingTarget(first.id, tx),
    );
    await db.pool.execute(
      'UPDATE subscriptions SET starts_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 2 MONTH),ends_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE organization_id=? AND is_current=1',
      [organization.id],
    );
    assert.equal((await director.json('GET', root)).active, false);
    assert.equal(
      (
        await director.request('PATCH', `/organizations/${first.id}`, {
          name: 'Denied without subscription',
        })
      ).status,
      403,
    );
    compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'worker']);
    stopped = false;
    let expiry;
    for (let i = 0; i < 80 && !expiry; i++) {
      expiry = (await director.json('GET', '/notifications/?pageSize=100')).notifications.find(
        (n) => n.type === 'SUBSCRIPTION_EXPIRED' && n.target?.includes(first.id),
      );
      if (!expiry) await delay(300);
    }
    assert.ok(expiry, 'Worker did not reconcile the expired subscription');
    const op = randomUUID();
    await administrator.json(
      'POST',
      `/subscriptions/admin/organizations/${first.id}/adjust`,
      { operationId: op, days: 3, reason },
      204,
    );
    const extended = (await director.json('GET', root)).current.endsAt;
    await administrator.json(
      'POST',
      `/subscriptions/admin/organizations/${first.id}/adjust`,
      { operationId: op, days: 3, reason },
      204,
    );
    assert.equal((await director.json('GET', root)).current.endsAt, extended);
    const paymentKey = randomUUID(),
      provider = {
        verify: async () => ({
          confirmationId: paymentKey,
          organizationId: first.id,
          tariffVersionId: revised.versionId,
        }),
      };
    const renewal = await runtime.subscriptions.confirm(paymentKey, provider);
    assert.deepEqual(await runtime.subscriptions.confirm(paymentKey, provider), renewal);
    const ticket = await director.json('POST', '/auth/realtime-ticket', {});
    socket = io(base, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: { Origin: base },
      auth: { token: ticket.ticket },
      reconnection: false,
      autoConnect: false,
    });
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
      socket.connect();
    });
    const hint = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Private billing hint timeout')), 20000);
      socket.once('notifications:changed', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    const pause = await administrator.json('POST', '/subscriptions/admin/pauses', {
      scope: 'GLOBAL',
      organizationIds: [],
      reason,
    });
    pauseToRecover = pause.id;
    await hint;
    dashboard = await director.json('GET', root);
    assert.equal(dashboard.paused, true);
    assert.equal(dashboard.employeeLimit, null);
    assert.ok(dashboard.periods.some((p) => p.id === renewal.id));
    await writeFile(
      '.test-runtime/stage7-billing-fixture.json',
      JSON.stringify(
        {
          base,
          adminEmail,
          directorEmail,
          organizationId: first.id,
          tariffId: month.id,
          oldVersionId: month.versionId,
          yearVersionId: year.versionId,
          subscriptionId: dashboard.current.id,
          futureId: renewal.id,
          notificationId: expiry.id,
          pauseId: pause.id,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    pauseToRecover = undefined;
    console.log(
      'PASS real Nginx: catalogue/admin versions, trusted idempotent provisioning and renewal, SMTP activation, expiry while Worker stopped, restart recovery, restrictions, admin extension, private realtime; pause retained for recreation test',
    );
  }
  for (const b of [administrator, director]) await b.json('POST', '/auth/logout', {}, 204);
} finally {
  socket?.disconnect();
  if (stopped) compose(['up', '-d', '--no-deps', '--wait', '--wait-timeout', '120', 'worker']);
  if (pauseToRecover)
    await administrator
      .json('POST', `/subscriptions/admin/pauses/${pauseToRecover}/resume`, { reason }, 204)
      .catch(() => {});
  redis.disconnect();
  await db.close();
}
