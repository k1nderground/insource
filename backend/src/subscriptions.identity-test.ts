import { QueueEvents } from 'bullmq';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Role, TariffView } from '@insource/shared';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createLogger } from './logging.js';
import { createRedis } from './redis.js';
import { AuthService } from './modules/auth/index.js';
import type { AuthContext } from './modules/auth/index.js';
import { UsersService } from './modules/users/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { NotificationDelivery } from './modules/notifications/index.js';
import { createSubscriptionWorker } from './subscription-worker.js';
import { createMailWorker } from './mail/service.js';
import { buildApp } from './app.js';
if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
if (!process.env.MYSQL_DATABASE?.endsWith('_test')) throw new Error('Only *_test');
const config = parseConfig({
  ...process.env,
  MYSQL_DATABASE: process.env.SUBSCRIPTION_TEST_DATABASE || 'insource_subscriptions_test',
});
if (!config.MYSQL_DATABASE.endsWith('subscriptions_test'))
  throw new Error('Dedicated subscription test database required');
if (!['localhost', '127.0.0.1'].includes(config.MYSQL_HOST))
  throw new Error('Local test database required');
const logger = createLogger({ ...config, LOG_LEVEL: 'silent' }),
  db = createDatabase(config),
  redis = createRedis(config, logger),
  auth = new AuthService(config, db, redis, new UsersService(db)),
  runtime = createOrganizationRuntime(db, auth),
  s = runtime.subscriptions,
  tariffs = runtime.tariffs,
  admin = runtime.billingAdmin;
const PASSWORD = 'Cedar!marble7-orbit-Passphrase',
  reason = 'Isolated stage 7 verification';
let hash: string,
  administrator: AuthContext,
  support: AuthContext,
  monthly: TariffView,
  yearly: TariffView,
  trial: TariffView,
  ip = 1,
  app: Awaited<ReturnType<typeof buildApp>>;
async function user(role: Role) {
  const email = 'billing-' + randomUUID() + '@identity.test';
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO users(public_id,role,email,email_normalized,password_hash,first_name,status,email_verified_at) VALUES(?,?,?,?,?,'Billing test','ACTIVE',UTC_TIMESTAMP(3))",
    [randomUUID(), role, email, email, hash],
  );
  const login = await auth.login(email, PASSWORD, `127.8.0.${ip++}`, 'Stage7 isolated');
  return {
    context: await auth.authenticate(login.raw),
    raw: login.raw,
    email,
    id: String(r.insertId),
  };
}
async function plan(period: 'MONTH' | 'YEAR' | 'TRIAL' = 'MONTH', limit = 2) {
  const t = await tariffs.create(administrator, {
    reason,
    terms: {
      name: 'Synthetic ' + period + ' ' + randomUUID(),
      description: 'Test database only',
      billingPeriod: period,
      price: period === 'TRIAL' ? '0.00' : '123.45',
      currency: 'RUB',
      employeeLimit: limit,
      features: { tickets: true, chat: true, attachments: true },
      supportLevel:
        period === 'TRIAL' ? 'TRIAL' : period === 'YEAR' ? 'PRIORITY' : 'BUSINESS_HOURS',
    },
  });
  return tariffs.state(administrator, t.id, { revision: t.revision, status: 'PUBLISHED', reason });
}
async function org(activate = true, tariff = monthly) {
  const director = await user('ORG_DIRECTOR'),
    publicId = randomUUID();
  const [r] = await db.pool.execute<ResultSetHeader>(
    "INSERT INTO organizations(public_id,name,director_user_id,status) VALUES(?,'Isolated subscription test',?,'ACTIVE')",
    [publicId, director.id],
  );
  const id = String(r.insertId);
  await db.pool.execute('INSERT INTO organization_settings(organization_id) VALUES(?)', [id]);
  if (activate) await confirm(publicId, tariff);
  return { id, publicId, director };
}
async function confirm(organizationId: string, t: TariffView, key = randomUUID()) {
  return s.confirm(key, {
    verify: async () => ({ confirmationId: key, organizationId, tariffVersionId: t.versionId }),
  });
}
async function rows(orgId: string) {
  return db.transaction((tx) => s.rows(orgId, tx));
}
async function policy(orgId: string) {
  return db.transaction((tx) => s.access(orgId, tx));
}
async function expire(orgId: string) {
  await db.pool.execute(
    'UPDATE subscriptions SET starts_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 2 MONTH),ends_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE organization_id=? AND is_current=1',
    [orgId],
  );
}
async function notices(orgId: string, type: string) {
  const [r] = await db.pool.execute<RowDataPacket[]>(
    "SELECT * FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.organizationId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.notice'))=?",
    [orgId, type],
  );
  return r;
}
async function request(
  raw: string | undefined,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  body?: unknown,
  csrf = true,
) {
  const cookies: Record<string, string> = {};
  if (raw) cookies[config.AUTH_COOKIE_NAME] = raw;
  const headers: Record<string, string> = { origin: config.CORS_ORIGINS[0]! };
  if (method !== 'GET' && csrf) {
    const c = await app.inject({
      url: '/api/v1/auth/csrf',
      cookies,
      remoteAddress: `127.9.0.${ip++}`,
    });
    for (const cookie of c.cookies) cookies[cookie.name] = cookie.value;
    headers['x-csrf-token'] = c.json().csrfToken;
  }
  return app.inject({
    method,
    url: '/api/v1' + path,
    cookies,
    headers,
    remoteAddress: `127.9.0.${ip++}`,
    ...(body === undefined ? {} : { payload: body as object }),
  });
}
beforeAll(async () => {
  await redis.connect();
  await migrate(db);
  await auth.initialize();
  hash = await auth.passwords.hash(PASSWORD);
  administrator = (await user('PLATFORM_ADMIN')).context;
  support = (await user('PLATFORM_SUPPORT')).context;
  for (const p of await admin.pauses(administrator, 1, 100))
    if (p.status === 'ACTIVE') await admin.resume(administrator, p.id, reason);
  monthly = await plan();
  yearly = await plan('YEAR');
  trial = await plan('TRIAL', 1);
  app = await buildApp(
    config,
    logger,
    { mysql: () => db.ping(), redis: () => redis.ping() },
    auth,
    runtime,
  );
  await app.ready();
});
afterAll(async () => {
  if (app) await app.close();
  redis.disconnect();
  await db.close();
});
it('catalog includes published tariffs and hides drafts', async () => {
  const draft = await tariffs.create(administrator, {
    terms: monthly.terms,
    reason,
  });
  const catalog = await tariffs.list(undefined, 1, 10000);
  expect(catalog.some((t) => t.id === monthly.id)).toBe(true);
  expect(catalog.some((t) => t.id === draft.id)).toBe(false);
});
it('automatically generates tariff codes and exposes them only to administrator', async () => {
  const a = await tariffs.create(administrator, { terms: monthly.terms, reason });
  const b = await tariffs.create(administrator, { terms: monthly.terms, reason });
  expect(a.code).toMatch(/^tariff-[a-f0-9-]{36}$/);
  expect(b.code).not.toBe(a.code);
  const published = await tariffs.state(administrator, a.id, {
    revision: a.revision,
    status: 'PUBLISHED',
    reason,
  });
  expect(await tariffs.detail(a.id)).not.toHaveProperty('code');
  expect((await tariffs.list()).find((t) => t.id === a.id)).not.toHaveProperty('code');
  expect((await tariffs.list(support)).find((t) => t.id === a.id)).not.toHaveProperty('code');
  expect((await tariffs.list(administrator)).find((t) => t.id === a.id)?.code).toBe(a.code);
  const versions = await tariffs.versions(support, a.id, 1, 20);
  expect(versions.versions[0]).not.toHaveProperty('code');
  const revised = await tariffs.revise(administrator, a.id, {
    revision: published.revision,
    terms: monthly.terms,
    reason,
  });
  expect((await tariffs.list(administrator)).find((t) => t.id === revised.id)?.code).toBe(a.code);
});
it('only administrator creates tariff conditions', async () => {
  await expect(tariffs.create(support, { terms: monthly.terms, reason })).rejects.toMatchObject({
    status: 403,
  });
});
it('new revision never rewrites a purchased version', async () => {
  const t = await plan(),
    o = await org(true, t);
  const revised = await tariffs.revise(administrator, t.id, {
    revision: t.revision,
    terms: { ...t.terms, price: '456.78', employeeLimit: 8 },
    reason,
  });
  const d = await s.dashboard(o.director.context, o.publicId);
  expect(d.current!.tariff.terms.price).toBe('123.45');
  expect(d.current!.tariff.versionId).toBe(t.versionId);
  expect(revised.version).toBe(2);
});
it('optimistic concurrency rejects a stale tariff revision', async () => {
  const t = await plan();
  await tariffs.revise(administrator, t.id, { revision: t.revision, terms: t.terms, reason });
  await expect(
    tariffs.state(administrator, t.id, { revision: t.revision, status: 'DELETED', reason }),
  ).rejects.toMatchObject({ code: 'BILLING_CONFLICT' });
});
it('deleted tariff remains renewable on grandfathered conditions', async () => {
  const t = await plan(),
    o = await org(true, t);
  await tariffs.state(administrator, t.id, { revision: t.revision, status: 'DELETED', reason });
  await confirm(o.publicId, t);
  expect((await rows(o.id)).length).toBe(2);
  expect((await tariffs.list(undefined, 1, 10000)).some((v) => v.id === t.id)).toBe(false);
});
it('another organization cannot connect a deleted tariff', async () => {
  const t = await plan(),
    o = await org(false);
  await tariffs.state(administrator, t.id, { revision: t.revision, status: 'DELETED', reason });
  await expect(confirm(o.publicId, t)).rejects.toMatchObject({ code: 'TARIFF_UNAVAILABLE' });
});
it('restoring a deleted tariff permits new connections', async () => {
  const t = await plan();
  const gone = await tariffs.state(administrator, t.id, {
    revision: t.revision,
    status: 'DELETED',
    reason,
  });
  const restored = await tariffs.state(administrator, t.id, {
    revision: gone.revision,
    status: 'PUBLISHED',
    reason,
  });
  const o = await org(false);
  await confirm(o.publicId, restored);
  expect((await policy(o.id)).active).toBe(true);
});
it('trusted activation is idempotent', async () => {
  const o = await org(false),
    key = randomUUID();
  const results = await Promise.all([
    confirm(o.publicId, monthly, key),
    confirm(o.publicId, monthly, key),
  ]);
  expect(results[0]).toEqual(results[1]);
  expect(await rows(o.id)).toHaveLength(1);
});
it('changed confirmation payload is rejected', async () => {
  const o = await org(false),
    key = randomUUID();
  await confirm(o.publicId, monthly, key);
  await expect(confirm(o.publicId, yearly, key)).rejects.toMatchObject({
    code: 'CONFIRMATION_CONFLICT',
  });
});
it('concurrent renewals preserve both purchased periods', async () => {
  const o = await org();
  await Promise.all([confirm(o.publicId, monthly), confirm(o.publicId, monthly)]);
  const r = await rows(o.id);
  expect(r).toHaveLength(3);
  expect(r[1]!.starts_at.getTime()).toBe(r[0]!.ends_at.getTime());
  expect(r[2]!.starts_at.getTime()).toBe(r[1]!.ends_at.getTime());
  expect(r.filter((x) => x.is_current)).toHaveLength(1);
});
it('early renewal uses the latest conditions only in the future period', async () => {
  const t = await plan(),
    o = await org(true, t),
    next = await tariffs.revise(administrator, t.id, {
      revision: t.revision,
      terms: { ...t.terms, employeeLimit: 6 },
      reason,
    });
  await confirm(o.publicId, next);
  const d = await s.dashboard(o.director.context, o.publicId);
  expect(d.current!.tariff.versionId).toBe(t.versionId);
  expect(d.periods.find((p) => p.waiting)!.tariff.versionId).toBe(next.versionId);
});
it('expiry preserves rows, denies new operations and allows existing workflow', async () => {
  const o = await org();
  await expire(o.id);
  await admin.sweep();
  expect((await policy(o.id)).active).toBe(false);
  await expect(db.transaction((tx) => s.require(o.id, 'new', tx))).rejects.toMatchObject({
    code: 'SUBSCRIPTION_REQUIRED',
  });
  await expect(db.transaction((tx) => s.require(o.id, 'existing', tx))).resolves.toBeDefined();
  expect(await rows(o.id)).toHaveLength(1);
  expect((await rows(o.id))[0]!.status).toBe('EXPIRED');
});
it('missing subscription never silently grants access', async () => {
  const o = await org(false);
  expect((await policy(o.id)).active).toBe(false);
  await expect(
    runtime.organizations.update(o.director.context, o.publicId, 'Unauthorized free edit'),
  ).rejects.toMatchObject({ code: 'SUBSCRIPTION_REQUIRED' });
});
it('requesting a paid change does not switch current conditions', async () => {
  const o = await org();
  await s.schedule(o.director.context, o.publicId, yearly.versionId);
  const d = await s.dashboard(o.director.context, o.publicId);
  expect(d.current!.tariff.id).toBe(monthly.id);
  expect(d.change!.status).toBe('REQUESTED');
});
it('unfunded change does not activate after expiry', async () => {
  const o = await org();
  await s.schedule(o.director.context, o.publicId, yearly.versionId);
  await expire(o.id);
  await admin.sweep();
  const d = await s.dashboard(o.director.context, o.publicId);
  expect(d.active).toBe(false);
  expect(d.change!.status).toBe('REQUESTED');
  expect(d.current!.tariff.id).toBe(monthly.id);
});
it('funded change waits until the current end and is then applied atomically', async () => {
  const o = await org();
  await s.schedule(o.director.context, o.publicId, yearly.versionId);
  await confirm(o.publicId, yearly);
  expect((await s.dashboard(o.director.context, o.publicId)).current!.tariff.id).toBe(monthly.id);
  const periods = await rows(o.id),
    boundary = periods[1]!.starts_at;
  await db.transaction(async (tx) => {
    await tariffs.lock(tx);
    await s.settle(o.id, tx, new Date(boundary.getTime() + 1));
  });
  const r = await rows(o.id);
  expect(r.find((x) => x.is_current)!.tariff_id).toBe(
    (await db.transaction((tx) => tariffs.version(yearly.versionId, tx))).tariff_id,
  );
  expect((await s.dashboard(o.director.context, o.publicId)).change).toBeNull();
});
it('cannot return to deleted tariff after switching away', async () => {
  const t = await plan(),
    o = await org(true, t);
  await tariffs.state(administrator, t.id, { revision: t.revision, status: 'DELETED', reason });
  await s.schedule(o.director.context, o.publicId, yearly.versionId);
  await confirm(o.publicId, yearly);
  const next = (await rows(o.id))[1]!;
  await db.transaction((tx) => s.settle(o.id, tx, new Date(next.starts_at.getTime() + 1)));
  await expect(confirm(o.publicId, t)).rejects.toMatchObject({ code: 'TARIFF_UNAVAILABLE' });
});
it('unpaid request cancellation is idempotent', async () => {
  const o = await org();
  await s.schedule(o.director.context, o.publicId, yearly.versionId);
  await s.cancelChange(o.director.context, o.publicId);
  await s.cancelChange(o.director.context, o.publicId);
  expect((await s.dashboard(o.director.context, o.publicId)).change).toBeNull();
});
it('trial is a calendar month and cannot be granted twice', async () => {
  const o = await org(false);
  await s.grantTrial(o.publicId, trial.versionId, randomUUID());
  expect((await rows(o.id))[0]!.status).toBe('TRIAL');
  await expire(o.id);
  await admin.sweep();
  await expect(s.grantTrial(o.publicId, trial.versionId, randomUUID())).rejects.toMatchObject({
    code: 'TRIAL_UNAVAILABLE',
  });
});
it('a paid period starts after the remaining trial', async () => {
  const o = await org(false);
  await s.grantTrial(o.publicId, trial.versionId, randomUUID());
  await s.schedule(o.director.context, o.publicId, monthly.versionId);
  await confirm(o.publicId, monthly);
  const r = await rows(o.id);
  expect(r[1]!.starts_at.getTime()).toBe(r[0]!.ends_at.getTime());
  expect(r[0]!.trial_granted).toBe(1);
});
it('trial starts only after real email activation via Mailpit', async () => {
  const key = randomUUID(),
    email = 'trial-' + key + '@identity.test',
    mail = createMailWorker(db, config, logger);
  try {
    const created = await runtime.organizations.createForTrial(key, {
      verify: async () => ({
        confirmationId: key,
        directorEmail: email,
        employeeLimit: trial.terms.employeeLimit,
        organizationName: 'Verified trial test',
        tariffVersionId: trial.versionId,
      }),
    });
    const target = await db.transaction((tx) =>
      runtime.organizations.billingTarget(created.id!, tx),
    );
    expect(await rows(String(target.id))).toHaveLength(0);
    let token: string | undefined;
    // Cover the existing MailService's 30-second retry after a transient SMTP failure.
    const deadline = Date.now() + 55000;
    while (Date.now() < deadline && !token) {
      const inbox = await fetch(
        `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/messages`,
      ).then((r) => r.json());
      for (const m of inbox.messages || [])
        if (m.To?.some((to: { Address: string }) => to.Address === email)) {
          const message = await fetch(
            `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/message/${m.ID}`,
          ).then((r) => r.json());
          token = /#token=([A-Za-z0-9_-]{43})/.exec(message.Text)?.[1];
        }
      if (!token) await new Promise((r) => setTimeout(r, 200));
    }
    expect(token).toBeDefined();
    await auth.consumeVerification(token!, { firstName: 'Trial director', password: PASSWORD });
    expect((await rows(String(target.id)))[0]!.status).toBe('TRIAL');
  } finally {
    await mail.close();
  }
}, 75000);
it('global pause is persisted and repeated start/resume never doubles time', async () => {
  const o = await org(),
    original = (await rows(o.id))[0]!.ends_at;
  const p = await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason });
  expect(
    await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason }),
  ).toEqual(p);
  expect((await policy(o.id)).paused).toBe(true);
  expect((await policy(o.id)).employeeLimit).toBeNull();
  await new Promise((r) => setTimeout(r, 30));
  await admin.resume(administrator, p.id, reason);
  const end = (await rows(o.id))[0]!.ends_at;
  expect(end.getTime()).toBeGreaterThanOrEqual(original.getTime());
  await admin.resume(administrator, p.id, reason);
  expect((await rows(o.id))[0]!.ends_at.getTime()).toBe(end.getTime());
});
it('subscriptions expired before a pause remain restricted', async () => {
  const o = await org();
  await expire(o.id);
  await admin.sweep();
  const p = await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason });
  try {
    expect((await policy(o.id)).paused).toBe(false);
    expect((await policy(o.id)).active).toBe(false);
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
});
it('trial clock continues through a global pause', async () => {
  const o = await org(false);
  await s.grantTrial(o.publicId, trial.versionId, randomUUID());
  const p = await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason });
  try {
    expect((await policy(o.id)).paused).toBe(false);
    expect((await rows(o.id))[0]!.status).toBe('TRIAL');
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
});
it('renewal during a pause keeps future purchased time until resume', async () => {
  const o = await org(),
    p = await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason });
  try {
    await confirm(o.publicId, monthly);
    expect((await rows(o.id))[0]!.status).toBe('PAUSED');
    expect((await rows(o.id))[1]!.starts_at.getTime()).toBe(
      (await rows(o.id))[0]!.ends_at.getTime(),
    );
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
  const r = await rows(o.id);
  expect(r[1]!.starts_at.getTime()).toBe(r[0]!.ends_at.getTime());
});
it('new paid activation during a global pause is included', async () => {
  const p = await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason });
  try {
    const o = await org();
    expect((await policy(o.id)).paused).toBe(true);
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
});
it('selected pause affects only chosen organizations and cannot overlap global', async () => {
  const a = await org(),
    b = await org(),
    p = await admin.pause(administrator, {
      scope: 'SELECTED_ORGANIZATIONS',
      organizationIds: [a.publicId],
      reason,
    });
  try {
    expect((await policy(a.id)).paused).toBe(true);
    expect((await policy(b.id)).paused).toBe(false);
    await expect(
      admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason }),
    ).rejects.toMatchObject({ code: 'PAUSE_OVERLAP' });
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
});
it('concurrent pause and renewal serialize without losing either operation', async () => {
  const o = await org();
  const [p] = await Promise.all([
    admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason }),
    confirm(o.publicId, monthly),
  ]);
  try {
    expect(await rows(o.id)).toHaveLength(2);
    expect((await policy(o.id)).paused).toBe(true);
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
});
it('a new runtime reconstructs pause state without process memory', async () => {
  const o = await org(),
    p = await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason });
  try {
    const fresh = createOrganizationRuntime(db, auth);
    expect((await db.transaction((tx) => fresh.subscriptions.access(o.id, tx))).paused).toBe(true);
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
});
it('administrative extension is idempotent and audited', async () => {
  const o = await org(),
    operationId = randomUUID(),
    end = (await rows(o.id))[0]!.ends_at;
  await admin.adjust(administrator, o.publicId, { operationId, days: 3, reason });
  await admin.adjust(administrator, o.publicId, { operationId, days: 3, reason });
  expect((await rows(o.id))[0]!.ends_at.getTime() - end.getTime()).toBe(3 * 86400000);
  const [h] = await db.pool.execute<RowDataPacket[]>(
    "SELECT * FROM subscription_history WHERE organization_id=? AND event_type='EXTENDED'",
    [o.id],
  );
  expect(h).toHaveLength(1);
  expect(h[0]!.reason).toBe(reason);
});
it('temporary access grants new operations without claiming payment', async () => {
  const o = await org(false);
  await admin.capability(administrator, o.publicId, {
    key: 'access',
    value: true,
    startsAt: new Date(Date.now() - 1000).toISOString(),
    endsAt: new Date(Date.now() + 60000).toISOString(),
    reason,
  });
  expect((await policy(o.id)).active).toBe(true);
  expect(await rows(o.id)).toHaveLength(0);
});
it('overlapping employee grants use maximum rather than summation', async () => {
  const o = await org();
  for (const value of [4, 6])
    await admin.capability(administrator, o.publicId, {
      key: 'employeeLimit',
      value,
      startsAt: new Date(Date.now() - 1000).toISOString(),
      endsAt: new Date(Date.now() + 60000).toISOString(),
      reason,
    });
  expect((await policy(o.id)).employeeLimit).toBe(6);
});
it('expired temporary capabilities stop granting access without a timely worker', async () => {
  const o = await org(false);
  await admin.capability(administrator, o.publicId, {
    key: 'access',
    value: true,
    startsAt: new Date(Date.now() - 2000).toISOString(),
    endsAt: new Date(Date.now() - 1000).toISOString(),
    reason,
  });
  expect((await policy(o.id)).active).toBe(false);
  await admin.sweep();
  expect((await db.transaction((tx) => s.capabilities(o.id, tx)))[0]!.status).toBe('EXPIRED');
});
it('capability revocation and repeated end corrections retain history', async () => {
  const o = await org(),
    c = await admin.capability(administrator, o.publicId, {
      key: 'employeeLimit',
      value: 8,
      startsAt: new Date(Date.now() - 1000).toISOString(),
      endsAt: new Date(Date.now() + 60000).toISOString(),
      reason,
    });
  await admin.updateCapability(administrator, o.publicId, c.id, {
    revision: 1,
    endsAt: new Date(Date.now() + 120000).toISOString(),
    reason,
  });
  await admin.updateCapability(administrator, o.publicId, c.id, {
    revision: 2,
    revoke: true,
    reason,
  });
  expect((await policy(o.id)).employeeLimit).toBe(2);
  expect((await db.transaction((tx) => s.capabilities(o.id, tx)))[0]!.revision).toBe(3);
});
it('expiry warnings and expiry notification are durable and deduplicated', async () => {
  const o = await org();
  await db.pool.execute(
    'UPDATE subscriptions SET ends_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 12 HOUR) WHERE organization_id=?',
    [o.id],
  );
  await admin.sweep();
  await admin.sweep();
  expect(await notices(o.id, 'EXPIRING_7')).toHaveLength(1);
  expect(await notices(o.id, 'EXPIRING_1')).toHaveLength(1);
  await expire(o.id);
  await admin.sweep();
  await admin.sweep();
  expect(await notices(o.id, 'EXPIRED')).toHaveLength(1);
});
it('notification materialization goes only to the organization director', async () => {
  const o = await org();
  await expire(o.id);
  await admin.sweep();
  const events = await notices(o.id, 'EXPIRED'),
    delivery = new NotificationDelivery(db, runtime.organizations, auth.users);
  await delivery.process(events[0]!.public_id);
  await delivery.process(events[0]!.public_id);
  const [n] = await db.pool.execute<RowDataPacket[]>(
    'SELECT user_id FROM notifications WHERE source_event_id=?',
    [events[0]!.public_id],
  );
  expect(n).toHaveLength(1);
  expect(String(n[0]!.user_id)).toBe(o.director.id);
});
it('scheduled tariff revisions activate only at their configured time', async () => {
  const t = await plan(),
    at = new Date(Date.now() + 3600000);
  await tariffs.schedule(administrator, t.id, {
    revision: t.revision,
    at: at.toISOString(),
    change: 'UPDATE',
    terms: { ...t.terms, price: '345.67' },
    reason,
  });
  expect((await tariffs.detail(t.id)).terms.price).toBe('123.45');
  await db.transaction((tx) => tariffs.applyDue(tx, new Date(at.getTime() + 1)));
  expect((await tariffs.detail(t.id)).terms.price).toBe('345.67');
});
it('scheduled deletion can be cancelled with a separate notification', async () => {
  const t = await plan(),
    o = await org(true, t),
    change = await tariffs.schedule(administrator, t.id, {
      revision: t.revision,
      at: new Date(Date.now() + 3600000).toISOString(),
      change: 'DELETE',
      reason,
    });
  await tariffs.cancelSchedule(administrator, change.id, reason);
  expect(await notices(o.id, 'TARIFF_DELETE_SCHEDULED')).toHaveLength(1);
  expect(await notices(o.id, 'TARIFF_DELETE_CANCELLED')).toHaveLength(1);
});
it('support may view billing but cannot mutate conditions or pauses', async () => {
  const o = await org();
  await expect(s.dashboard(support, o.publicId, true)).resolves.toBeDefined();
  await expect(
    admin.pause(support, { scope: 'GLOBAL', organizationIds: [], reason }),
  ).rejects.toMatchObject({ status: 403 });
});
it('directors cannot access another organization subscription', async () => {
  const a = await org(),
    b = await org();
  await expect(s.dashboard(a.director.context, b.publicId)).rejects.toMatchObject({ status: 404 });
  await expect(s.schedule(a.director.context, b.publicId, yearly.versionId)).rejects.toMatchObject({
    status: 404,
  });
});
it('BLOCKED directors retain reading and cannot request changes', async () => {
  const o = await org();
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE id=?", [o.director.id]);
  const actor = await auth.authenticate(o.director.raw);
  await expect(s.dashboard(actor, o.publicId)).resolves.toBeDefined();
  await expect(s.schedule(actor, o.publicId, yearly.versionId)).rejects.toMatchObject({
    code: 'ACCOUNT_READ_ONLY',
  });
});
it('HTTP catalogue validates queries and has no public payment simulation', async () => {
  expect((await request(undefined, 'GET', '/tariffs/')).statusCode).toBe(200);
  expect((await request(undefined, 'GET', '/tariffs/?pageSize=101')).statusCode).toBe(400);
  expect((await request(undefined, 'POST', '/subscriptions/confirm', {})).statusCode).toBe(404);
});
it('HTTP requires authentication and enforces CSRF', async () => {
  const o = await org();
  expect(
    (await request(undefined, 'GET', `/subscriptions/organizations/${o.publicId}`)).statusCode,
  ).toBe(401);
  expect(
    (
      await request(
        o.director.raw,
        'POST',
        `/subscriptions/organizations/${o.publicId}/change`,
        { versionId: yearly.versionId },
        false,
      )
    ).statusCode,
  ).toBe(403);
});
it('HTTP protected fields and unknown administrative input are rejected', async () => {
  const u = await user('PLATFORM_ADMIN');
  const r = await request(u.raw, 'POST', '/tariffs/', {
    code: 'badplan',
    terms: monthly.terms,
    reason,
    role: 'PLATFORM_ADMIN',
  });
  expect(r.statusCode).toBe(400);
});
it('provisioning rollback never leaves an organization or subscription operation', async () => {
  const key = randomUUID();
  const provider = {
    verify: async () => ({
      confirmationId: key,
      organizationName: 'Rollback billing test',
      directorEmail: 'rollback-' + key + '@identity.test',
      employeeLimit: 999,
      tariffVersionId: monthly.versionId,
    }),
  };
  await expect(
    createOrganizationRuntime(db, auth, provider).organizations.createAfterPayment(key),
  ).rejects.toMatchObject({ code: 'ENTITLEMENT_CONFLICT' });
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT confirmation_id FROM organization_provisioning WHERE confirmation_id=?',
    [key],
  );
  expect(r).toHaveLength(0);
});
it('real BullMQ reconciliation resumes after worker recreation', async () => {
  const o = await org();
  await expire(o.id);
  const connection = createRedis(config, logger, true);
  let worker = createSubscriptionWorker(admin, connection, config, logger);
  try {
    await worker.worker.waitUntilReady();
    await worker.queue.add('billing.reconcile', {}, { jobId: 'restart-' + randomUUID() });
    for (let i = 0; i < 40 && (await rows(o.id))[0]!.status !== 'EXPIRED'; i++)
      await new Promise((r) => setTimeout(r, 100));
    expect((await rows(o.id))[0]!.status).toBe('EXPIRED');
    await worker.close();
    await expire(o.id);
    await db.pool.execute("UPDATE subscriptions SET status='ACTIVE' WHERE organization_id=?", [
      o.id,
    ]);
    worker = createSubscriptionWorker(admin, connection, config, logger);
    await worker.worker.waitUntilReady();
    await worker.queue.add('billing.reconcile', {}, { jobId: 'restart-' + randomUUID() });
    for (let i = 0; i < 40 && (await rows(o.id))[0]!.status !== 'EXPIRED'; i++)
      await new Promise((r) => setTimeout(r, 100));
    expect((await rows(o.id))[0]!.status).toBe('EXPIRED');
  } finally {
    await worker.close();
    connection.disconnect();
  }
});
it('employee creation and concurrent activation enforce the last place atomically', async () => {
  const single = await plan('MONTH', 1),
    o = await org(true, single),
    a = await user('ORG_EMPLOYEE'),
    b = await user('ORG_EMPLOYEE');
  const seats = [];
  for (const u of [a, b]) {
    const [r] = await db.pool.execute<ResultSetHeader>(
      "INSERT INTO organization_employees(organization_id,user_id,employee_status) VALUES(?,?,'DEACTIVATED')",
      [o.id, u.id],
    );
    seats.push(String(r.insertId));
  }
  const outcomes = await Promise.allSettled(
    seats.map((id) => runtime.employees.state(o.director.context, o.publicId, id, true)),
  );
  expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(outcomes.filter((r) => r.status === 'rejected')).toHaveLength(1);
  expect((await db.transaction((tx) => runtime.organizations.employeeUsage(o.id, tx))).active).toBe(
    1,
  );
});
it('director is outside the employee limit and free places cannot bypass creation limits', async () => {
  const single = await plan('MONTH', 1),
    o = await org(true, single);
  expect((await db.transaction((tx) => runtime.organizations.employeeUsage(o.id, tx))).active).toBe(
    0,
  );
  await runtime.employees.create(o.director.context, o.publicId);
  await expect(runtime.employees.create(o.director.context, o.publicId)).rejects.toMatchObject({
    code: 'EMPLOYEE_LIMIT',
  });
});
it('temporary limit expiry preserves excess active accounts and denies new places', async () => {
  const o = await org(),
    u = await user('ORG_EMPLOYEE');
  const cap = await admin.capability(administrator, o.publicId, {
    key: 'employeeLimit',
    value: 4,
    startsAt: new Date(Date.now() - 1000).toISOString(),
    endsAt: new Date(Date.now() + 60000).toISOString(),
    reason,
  });
  for (let i = 0; i < 3; i++)
    await db.pool.execute(
      "INSERT INTO organization_employees(organization_id,user_id,employee_status) VALUES(?,?,'ACTIVE')",
      [o.id, i === 0 ? u.id : null],
    );
  await admin.updateCapability(administrator, o.publicId, cap.id, {
    revision: 1,
    revoke: true,
    reason,
  });
  expect((await db.transaction((tx) => runtime.organizations.employeeUsage(o.id, tx))).active).toBe(
    3,
  );
  await expect(runtime.employees.create(o.director.context, o.publicId)).rejects.toMatchObject({
    code: 'EMPLOYEE_LIMIT',
  });
});
it('scheduled revision sends the agreed seven-day notification once', async () => {
  const t = await plan(),
    o = await org(true, t);
  await tariffs.schedule(administrator, t.id, {
    revision: t.revision,
    at: new Date(Date.now() + 6 * 86400000).toISOString(),
    change: 'UPDATE',
    terms: { ...t.terms, employeeLimit: 5 },
    reason,
  });
  await admin.sweep();
  await admin.sweep();
  const n = await notices(o.id, 'TARIFF_CHANGE_7');
  expect(n).toHaveLength(1);
  expect(n[0]!.payload.details).toContain('employeeLimit');
});
it('restoring ahead of scheduled deletion cancels it and notifies the director', async () => {
  const t = await plan(),
    o = await org(true, t);
  await tariffs.schedule(administrator, t.id, {
    revision: t.revision,
    at: new Date(Date.now() + 3600000).toISOString(),
    change: 'DELETE',
    reason,
  });
  const current = await db.transaction((tx) => tariffs.current(t.id, tx));
  await tariffs.state(administrator, t.id, {
    revision: Number(current.revision),
    status: 'PUBLISHED',
    reason,
  });
  expect(await notices(o.id, 'TARIFF_DELETE_CANCELLED')).toHaveLength(1);
  const [changes] = await db.pool.execute<RowDataPacket[]>(
    'SELECT status FROM scheduled_tariff_changes WHERE tariff_id=?',
    [current.tariff_id],
  );
  expect(changes[0]!.status).toBe('CANCELLED');
});
it('temporary grants create activation, one-day, and expiry facts without duplicate delivery', async () => {
  const o = await org(),
    now = Date.now();
  const c = await admin.capability(administrator, o.publicId, {
    key: 'employeeLimit',
    value: 4,
    startsAt: new Date(now - 1000).toISOString(),
    endsAt: new Date(now + 3600000).toISOString(),
    reason,
  });
  await admin.sweep();
  await admin.sweep();
  expect(await notices(o.id, 'CAPABILITY_GRANTED')).toHaveLength(1);
  expect(await notices(o.id, 'CAPABILITY_EXPIRING')).toHaveLength(1);
  await admin.sweep(new Date(now + 3600001));
  expect(await notices(o.id, 'CAPABILITY_EXPIRED')).toHaveLength(1);
  expect(
    (await db.transaction((tx) => s.capabilities(o.id, tx))).find((r) => r.public_id === c.id)!
      .status,
  ).toBe('EXPIRED');
});
it('expired capabilities cannot be extended in place', async () => {
  const o = await org(),
    c = await admin.capability(administrator, o.publicId, {
      key: 'access',
      value: true,
      startsAt: new Date(Date.now() - 2000).toISOString(),
      endsAt: new Date(Date.now() - 1000).toISOString(),
      reason,
    });
  await expect(
    admin.updateCapability(administrator, o.publicId, c.id, {
      revision: 1,
      endsAt: new Date(Date.now() + 60000).toISOString(),
      reason,
    }),
  ).rejects.toMatchObject({ code: 'CAPABILITY_EXPIRED' });
});
it('failed event append rolls back the administrative grant', async () => {
  const o = await org();
  await expect(
    db.transaction(async (tx) => {
      await tx.execute(
        'INSERT INTO temporary_capabilities(public_id,organization_id,capability_key,capability_value,reason,starts_at,ends_at,granted_by) VALUES(?,?,?,JSON_OBJECT(),?,UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY),?)',
        [randomUUID(), o.id, 'access', reason, administrator.user.id],
      );
      throw new Error('Synthetic outbox failure');
    }),
  ).rejects.toThrow('Synthetic outbox failure');
  expect(await db.transaction((tx) => s.capabilities(o.id, tx))).toHaveLength(0);
});
it('already accepted ticket keeps chat and completion after expiry; new tickets and reopening remain forbidden', async () => {
  const o = await org(),
    client = await user('CLIENT'),
    employee = await user('ORG_EMPLOYEE');
  await db.pool.execute(
    "INSERT INTO organization_employees(organization_id,user_id,employee_status) VALUES(?,?,'ACTIVE')",
    [o.id, employee.id],
  );
  await db.pool.execute(
    "INSERT INTO organization_clients(organization_id,client_user_id,connection_status,connection_method,connected_at) VALUES(?,?,'CONNECTED','ORG_CODE',UTC_TIMESTAMP(3))",
    [o.id, client.id],
  );
  const created = await request(client.raw, 'POST', '/tickets/', {
    title: 'Existing accepted work',
    description: 'Subscription expiry integration',
    ticketType: 'ORGANIZATION',
    organizationId: o.publicId,
    priority: 'NORMAL',
  });
  expect(created.statusCode, created.body).toBe(201);
  let t = created.json().ticket;
  let r = await request(
    employee.raw,
    'POST',
    `/tickets/${t.id}/actions/accept?organizationId=${o.publicId}`,
    { version: t.version },
  );
  expect(r.statusCode, r.body).toBe(200);
  t = r.json().ticket;
  await expire(o.id);
  await admin.sweep();
  const message = await request(client.raw, 'POST', `/chat/${t.id}/messages`, {
    clientMessageId: randomUUID(),
    body: 'Continue already accepted work',
  });
  expect(message.statusCode, message.body).toBe(201);
  expect(
    (
      await request(client.raw, 'POST', '/tickets/', {
        title: 'Denied new work',
        description: 'No active subscription',
        ticketType: 'ORGANIZATION',
        organizationId: o.publicId,
        priority: 'NORMAL',
      })
    ).statusCode,
  ).toBe(403);
  r = await request(
    employee.raw,
    'POST',
    `/tickets/${t.id}/actions/complete?organizationId=${o.publicId}`,
    { version: t.version },
  );
  expect(r.statusCode, r.body).toBe(200);
  t = r.json().ticket;
  r = await request(client.raw, 'POST', `/tickets/${t.id}/actions/reject`, {
    version: t.version,
    reason,
  });
  expect(r.statusCode, r.body).toBe(200);
  t = r.json().ticket;
  r = await request(
    employee.raw,
    'POST',
    `/tickets/${t.id}/actions/complete?organizationId=${o.publicId}`,
    { version: t.version },
  );
  expect(r.statusCode, r.body).toBe(200);
  t = r.json().ticket;
  r = await request(client.raw, 'POST', `/tickets/${t.id}/actions/confirm`, { version: t.version });
  expect(r.statusCode, r.body).toBe(200);
  t = r.json().ticket;
  expect(
    (await request(client.raw, 'POST', `/tickets/${t.id}/actions/reopen`, { version: t.version }))
      .statusCode,
  ).toBe(403);
});
it('editing a future tariff schedule preserves its previous version and optimistic concurrency', async () => {
  const t = await plan(),
    change = await tariffs.schedule(administrator, t.id, {
      revision: t.revision,
      at: new Date(Date.now() + 86400000).toISOString(),
      change: 'UPDATE',
      terms: { ...t.terms, price: '200.00' },
      reason,
    });
  const current = await db.transaction((tx) => tariffs.current(t.id, tx));
  await tariffs.editSchedule(administrator, change.id, {
    revision: Number(current.revision),
    at: new Date(Date.now() + 2 * 86400000).toISOString(),
    reason,
  });
  await expect(
    tariffs.editSchedule(administrator, change.id, {
      revision: Number(current.revision),
      at: new Date(Date.now() + 3 * 86400000).toISOString(),
      reason,
    }),
  ).rejects.toMatchObject({ code: 'BILLING_CONFLICT' });
  const versions = await tariffs.versions(administrator, t.id, 1, 20);
  expect(versions.versions.length).toBe(3);
  expect((await tariffs.detail(t.id)).terms.price).toBe('123.45');
});
it('executing tariff deletion cancels even already-due later changes', async () => {
  const t = await plan(),
    a = new Date(Date.now() + 3600000);
  await tariffs.schedule(administrator, t.id, {
    revision: t.revision,
    at: a.toISOString(),
    change: 'DELETE',
    reason,
  });
  const current = await db.transaction((tx) => tariffs.current(t.id, tx));
  await tariffs.schedule(administrator, t.id, {
    revision: Number(current.revision),
    at: new Date(a.getTime() + 1000).toISOString(),
    change: 'UPDATE',
    terms: { ...t.terms, price: '999.00' },
    reason,
  });
  await db.transaction((tx) => tariffs.applyDue(tx, new Date(a.getTime() + 2000)));
  const final = await db.transaction((tx) => tariffs.current(t.id, tx));
  expect(final.status).toBe('DELETED');
  const [changes] = await db.pool.execute<RowDataPacket[]>(
    'SELECT status FROM scheduled_tariff_changes WHERE tariff_id=? ORDER BY scheduled_at',
    [final.tariff_id],
  );
  expect(changes.map((c) => c.status)).toEqual(['EXECUTED', 'CANCELLED']);
});
it('atomic multi-organization grants retain separate history and roll back on an unknown organization', async () => {
  const a = await org(),
    b = await org(),
    input = {
      key: 'employeeLimit',
      value: 6,
      startsAt: new Date(Date.now() - 1000).toISOString(),
      endsAt: new Date(Date.now() + 60000).toISOString(),
      reason,
    };
  await admin.grantBatch(administrator, [a.publicId, b.publicId], input);
  expect((await policy(a.id)).employeeLimit).toBe(6);
  expect((await policy(b.id)).employeeLimit).toBe(6);
  const c = await org();
  await expect(
    admin.grantBatch(administrator, [c.publicId, randomUUID()], input),
  ).rejects.toMatchObject({ code: 'ORGANIZATION_NOT_FOUND' });
  expect(await db.transaction((tx) => s.capabilities(c.id, tx))).toHaveLength(0);
});
it('paused future periods expose coherent projected dates and resume without overlap', async () => {
  const o = await org();
  await confirm(o.publicId, monthly);
  const p = await admin.pause(administrator, { scope: 'GLOBAL', organizationIds: [], reason });
  try {
    const d = await s.dashboard(o.director.context, o.publicId);
    expect(
      Math.abs(
        new Date(d.periods[1]!.effectiveStartsAt).getTime() -
          new Date(d.current!.effectiveEndsAt).getTime(),
      ),
    ).toBeLessThan(100);
  } finally {
    await admin.resume(administrator, p.id, reason);
  }
  const r = await rows(o.id);
  expect(r[1]!.starts_at.getTime()).toBe(r[0]!.ends_at.getTime());
});
it('an expired trial never becomes a paid renewal through its free version', async () => {
  const o = await org(false);
  await s.grantTrial(o.publicId, trial.versionId, randomUUID());
  await expect(confirm(o.publicId, trial)).rejects.toMatchObject({ code: 'TRIAL_NOT_RENEWABLE' });
});
it('inactive employees do not consume the active limit', async () => {
  const o = await org(),
    u = await user('ORG_EMPLOYEE');
  await db.pool.execute(
    "INSERT INTO organization_employees(organization_id,user_id,employee_status) VALUES(?,?,'DEACTIVATED')",
    [o.id, u.id],
  );
  expect((await s.dashboard(o.director.context, o.publicId)).usedSeats).toBe(0);
});
it('tariff change starts after every already purchased period', async () => {
  const o = await org();
  await confirm(o.publicId, monthly);
  await confirm(o.publicId, monthly);
  await s.schedule(o.director.context, o.publicId, yearly.versionId);
  await confirm(o.publicId, yearly);
  const r = await rows(o.id);
  expect(r).toHaveLength(4);
  expect(r[3]!.starts_at.getTime()).toBe(r[2]!.ends_at.getTime());
  expect(r.slice(0, 3).every((row) => String(row.tariff_id) === String(r[0]!.tariff_id))).toBe(
    true,
  );
});
it('BullMQ retries a failed reconciliation and materializes the retained SQL state', async () => {
  const o = await org();
  await expire(o.id);
  const original = admin.sweep.bind(admin),
    spy = vi
      .spyOn(admin, 'sweep')
      .mockRejectedValueOnce(new Error('Synthetic worker failure'))
      .mockImplementation(original);
  const queueConfig = { ...config, MYSQL_DATABASE: config.MYSQL_DATABASE + '_' + randomUUID() };
  const connection = createRedis(config, logger, true),
    eventConnection = createRedis(config, logger, true),
    worker = createSubscriptionWorker(admin, connection, queueConfig, logger),
    events = new QueueEvents('insource-subscriptions-' + queueConfig.MYSQL_DATABASE, {
      connection: eventConnection,
    });
  try {
    await worker.worker.waitUntilReady();
    await events.waitUntilReady();
    const job = await worker.queue.add('billing.reconcile', {}, { jobId: 'retry-' + randomUUID() });
    await job.waitUntilFinished(events, 15000);
    expect((await worker.queue.getJob(job.id!))!.attemptsMade).toBe(2);
    expect((await rows(o.id))[0]!.status).toBe('EXPIRED');
    await job.remove();
  } finally {
    spy.mockRestore();
    await events.close();
    await worker.close();
    eventConnection.disconnect();
    connection.disconnect();
  }
});
it('blocked organization retains billing reading but cannot schedule or cancel a change', async () => {
  const o = await org();
  await db.pool.execute("UPDATE organizations SET status='BLOCKED' WHERE id=?", [o.id]);
  const d = await s.dashboard(o.director.context, o.publicId);
  expect(d.readOnly).toBe(true);
  await expect(s.schedule(o.director.context, o.publicId, yearly.versionId)).rejects.toMatchObject({
    code: 'ORGANIZATION_READ_ONLY',
  });
  await expect(s.cancelChange(o.director.context, o.publicId)).rejects.toMatchObject({
    code: 'ORGANIZATION_READ_ONLY',
  });
});
it('reconciliation skips unchanged historical organizations instead of scanning them under one lock', async () => {
  const o = await org();
  await admin.sweep();
  await expire(o.id);
  const spy = vi.spyOn(s, 'settle');
  try {
    await admin.sweep();
    expect(spy.mock.calls.length).toBeLessThanOrEqual(100);
    expect(spy.mock.calls.some((c) => c[0] === o.id)).toBe(true);
    expect((await rows(o.id))[0]!.status).toBe('EXPIRED');
  } finally {
    spy.mockRestore();
  }
});
it('administrator may add more than ten years without an arbitrary business ceiling', async () => {
  const o = await org(),
    before = (await rows(o.id))[0]!.ends_at;
  await admin.adjust(administrator, o.publicId, { operationId: randomUUID(), days: 10000, reason });
  expect((await rows(o.id))[0]!.ends_at.getTime() - before.getTime()).toBe(10000 * 86400000);
});
it('temporary access for an organization without a tariff consistently restores ticket and chat functions without fabricating payment', async () => {
  const o = await org(false);
  await admin.capability(administrator, o.publicId, {
    key: 'access',
    value: true,
    startsAt: new Date(Date.now() - 1000).toISOString(),
    endsAt: new Date(Date.now() + 60000).toISOString(),
    reason,
  });
  const a = await db.transaction((tx) => s.require(o.id, 'new', tx));
  expect(a.features).toEqual({ tickets: true, chat: true, attachments: true });
  expect(await rows(o.id)).toHaveLength(0);
});
it('disabled tariff is hidden from newcomers but existing subscribers renew on its current version', async () => {
  const t = await plan(),
    o = await org(true, t),
    revised = await tariffs.revise(administrator, t.id, {
      revision: t.revision,
      terms: { ...t.terms, price: '456.78' },
      reason,
    }),
    disabled = await tariffs.state(administrator, t.id, {
      revision: revised.revision,
      status: 'DISABLED',
      reason,
    });
  const d = await s.dashboard(o.director.context, o.publicId);
  expect(d.current!.tariff.terms.price).toBe('123.45');
  expect(d.renewal!.versionId).toBe(disabled.versionId);
  expect(d.renewal!.terms.price).toBe('456.78');
  await confirm(o.publicId, disabled);
  expect(await rows(o.id)).toHaveLength(2);
});
it('disabled tariff rejects new subscribers and stale renewal conditions', async () => {
  const t = await plan(),
    old = await org(true, t),
    fresh = await org(false),
    next = await tariffs.revise(administrator, t.id, {
      revision: t.revision,
      terms: { ...t.terms, price: '456.78' },
      reason,
    }),
    disabled = await tariffs.state(administrator, t.id, {
      revision: next.revision,
      status: 'DISABLED',
      reason,
    });
  await expect(confirm(fresh.publicId, disabled)).rejects.toMatchObject({
    code: 'TARIFF_UNAVAILABLE',
  });
  await expect(confirm(old.publicId, t)).rejects.toMatchObject({ code: 'TARIFF_UNAVAILABLE' });
});
it('renewal conditions follow a paid revision of an initially trial tariff without offering another free trial', async () => {
  const t = await plan('TRIAL'),
    o = await org(false);
  await s.grantTrial(o.publicId, t.versionId, randomUUID());
  const paid = await tariffs.revise(administrator, t.id, {
    revision: t.revision,
    terms: { ...t.terms, billingPeriod: 'MONTH', price: '123.45', supportLevel: 'BUSINESS_HOURS' },
    reason,
  });
  expect((await s.dashboard(o.director.context, o.publicId)).renewal!.versionId).toBe(
    paid.versionId,
  );
  await confirm(o.publicId, paid);
  const free = await tariffs.revise(administrator, t.id, {
    revision: paid.revision,
    terms: { ...paid.terms, billingPeriod: 'TRIAL', price: '0.00' },
    reason,
  });
  expect((await s.dashboard(o.director.context, o.publicId)).renewal).toBeNull();
  await expect(confirm(o.publicId, free)).rejects.toMatchObject({ code: 'TRIAL_NOT_RENEWABLE' });
});
it('administrative edits cannot overwrite an overdue scheduled revision while the worker was unavailable', async () => {
  const t = await plan(),
    change = await tariffs.schedule(administrator, t.id, {
      revision: t.revision,
      at: new Date(Date.now() + 3600000).toISOString(),
      change: 'UPDATE',
      terms: { ...t.terms, price: '321.00' },
      reason,
    });
  const before = await db.transaction((tx) => tariffs.current(t.id, tx));
  await db.pool.execute(
    'UPDATE scheduled_tariff_changes SET scheduled_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=?',
    [change.id],
  );
  await expect(
    tariffs.revise(administrator, t.id, {
      revision: Number(before.revision),
      terms: { ...t.terms, price: '999.00' },
      reason,
    }),
  ).rejects.toMatchObject({ code: 'BILLING_CONFLICT' });
  expect((await tariffs.detail(t.id)).terms.price).toBe('321.00');
});
it('platform billing reads complete with a one-connection pool instead of borrowing a nested connection', async () => {
  const limitedConfig = { ...config, MYSQL_POOL_SIZE: 1 },
    limited = createDatabase(limitedConfig),
    identity = new AuthService(limitedConfig, limited, redis, new UsersService(limited)),
    billing = createOrganizationRuntime(limited, identity);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      billing.tariffs.list(administrator, 1, 5),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Nested pool acquisition stalled billing read')),
          3000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    await limited.close();
  }
});
