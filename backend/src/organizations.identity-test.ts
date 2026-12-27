import { testPlan } from '../../scripts/test-billing-fixtures.mjs';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { RowDataPacket } from 'mysql2/promise';
import type { Role } from '@insource/shared';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createRedis } from './redis.js';
import { createLogger } from './logging.js';
import { AuthService } from './modules/auth/index.js';
import { UsersService } from './modules/users/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { buildApp } from './app.js';
import { MailService } from './mail/service.js';
const legalAcceptance = {
  version: '1.0',
  personalDataConsent: true,
  termsAccepted: true,
  privacyAcknowledged: true,
};
if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const config = parseConfig(process.env);
if (
  !config.MYSQL_DATABASE.endsWith('_test') ||
  !['localhost', '127.0.0.1'].includes(config.MYSQL_HOST)
)
  throw new Error('Only isolated local test database');
const logger = createLogger({ ...config, LOG_LEVEL: 'silent' }),
  db = createDatabase(config),
  redis = createRedis(config, logger),
  users = new UsersService(db),
  auth = new AuthService(config, db, redis, users);
const receipts = new Map<
  string,
  {
    confirmationId: string;
    organizationName: string;
    directorEmail: string;
    employeeLimit: number;
    tariffVersionId?: string;
  }
>();
const runtime = createOrganizationRuntime(db, auth, {
  verify: async (reference) => {
    const receipt = receipts.get(reference);
    if (!receipt) throw new Error('Unverified payment');
    return receipt;
  },
});
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
let app: FastifyInstance,
  ip = 1;
async function link(email: string) {
  for (let attempt = 0; attempt < 75; attempt++) {
    const [rows] = await db.pool.execute<RowDataPacket[]>(
      'SELECT payload FROM email_outbox WHERE recipient_email=? ORDER BY id DESC LIMIT 1',
      [email],
    );
    if (rows[0]?.payload?.body) {
      const text = new MailService(config).decrypt(rows[0].payload).text;
      return /#token=([A-Za-z0-9_-]{43})/.exec(text)![1]!;
    }
    const inbox = await fetch(
      `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/messages`,
    ).then((r) => r.json());
    for (const msg of inbox.messages || [])
      if (msg.To?.some((to: { Address: string }) => to.Address === email)) {
        const full = await fetch(
          `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/message/${msg.ID}`,
        ).then((r) => r.json());
        return /#token=([A-Za-z0-9_-]{43})/.exec(full.Text)![1]!;
      }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Activation delivery unavailable');
}

class Browser {
  cookies: Record<string, string> = {};
  ip = `127.2.0.${ip++}`;
  async request(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    csrf = true,
  ) {
    let headers: Record<string, string> = { origin: config.CORS_ORIGINS[0]! };
    if (method !== 'GET' && csrf) {
      const challenge = await this.request('GET', '/auth/csrf');
      headers = { ...headers, 'x-csrf-token': challenge.json().csrfToken };
    }
    const response = await app.inject({
      method,
      url: `/api/v1${path}`,
      remoteAddress: this.ip,
      cookies: this.cookies,
      headers,
      ...(body === undefined ? {} : { payload: body as object }),
    });
    for (const c of response.cookies) {
      if (c.value) this.cookies[c.name] = c.value;
      else delete this.cookies[c.name];
    }
    return response;
  }
  async login(email: string) {
    const r = await this.request('POST', '/auth/login', { email, password: PASSWORD });
    expect(r.statusCode, r.body).toBe(200);
    return this;
  }
}
async function paid(limit = 2) {
  const reference = randomUUID(),
    email = `director-${randomUUID()}@identity.test`;
  receipts.set(reference, {
    confirmationId: reference,
    organizationName: `Organization ${reference}`,
    directorEmail: email,
    employeeLimit: limit,
    tariffVersionId: (await testPlan(db, limit)).versionId,
  });
  const { id } = await runtime.organizations.createAfterPayment(reference);
  await auth.consumeVerification(await link(email), { firstName: 'Director', password: PASSWORD });
  return { id, email, reference, browser: await new Browser().login(email) };
}
async function account(role: Role = 'CLIENT') {
  const email = `u-${randomUUID()}@identity.test`;
  await db.pool.execute(
    "INSERT INTO users(public_id,role,email,email_normalized,password_hash,status,email_verified_at,first_name,last_name,company_name) VALUES (?,?,?,?,?,'ACTIVE',UTC_TIMESTAMP(3),'Test','User','Company')",
    [randomUUID(), role, email, email, await auth.passwords.hash(PASSWORD)],
  );
  return { email, browser: await new Browser().login(email) };
}
async function seats(org: Awaited<ReturnType<typeof paid>>) {
  const r = await org.browser.request('GET', `/employees/${org.id}`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().employees as { id: string; status: string; categoryIds: string[] }[];
}
async function code(org: Awaited<ReturnType<typeof paid>>) {
  const r = await org.browser.request('POST', `/organizations/${org.id}/code`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json().code as string;
}
async function auto(org: Awaited<ReturnType<typeof paid>>) {
  expect(
    (
      await org.browser.request('PUT', `/organizations/${org.id}/settings`, {
        clientConnectionMode: 'AUTO',
        clientRegistrationEnabled: true,
        timezone: 'UTC',
      })
    ).statusCode,
  ).toBe(204);
}
let a: Awaited<ReturnType<typeof paid>>, b: Awaited<ReturnType<typeof paid>>;
beforeAll(async () => {
  await redis.connect();
  await migrate(db);
  await auth.initialize();
  app = await buildApp(
    config,
    logger,
    { mysql: () => db.ping(), redis: () => redis.ping() },
    auth,
    runtime,
  );
  a = await paid();
  b = await paid(1);
});
afterAll(async () => {
  await app?.close();
  redis.disconnect();
  await db.close();
});
it('creates director plus exactly limit empty seats, never fake users', async () => {
  const rows = await seats(a);
  expect(rows).toHaveLength(2);
  expect(rows.every((s) => s.status === 'PREACCOUNT')).toBe(true);
  expect(
    (await a.browser.request('GET', '/organizations/'))
      .json()
      .organizations.map((o: { id: string }) => o.id),
  ).toEqual([a.id]);
});
it('rejects production provisioning without a trusted provider and has no public payment bypass', async () => {
  await expect(
    createOrganizationRuntime(db, auth).organizations.createAfterPayment('fake'),
  ).rejects.toMatchObject({ code: 'PAYMENT_CONFIRMATION_REQUIRED' });
  expect((await new Browser().request('POST', '/organizations/', {})).statusCode).toBe(404);
  createOrganizationRuntime(db, auth, { verify: async (ref) => receipts.get(ref)! });
});
it('idempotent concurrent paid creation returns one organization', async () => {
  const ids = await Promise.all([
    runtime.organizations.createAfterPayment(a.reference),
    runtime.organizations.createAfterPayment(a.reference),
  ]);
  expect(ids).toEqual([{ id: a.id }, { id: a.id }]);
});
it('rejects a changed payload for an existing confirmation', async () => {
  const old = receipts.get(a.reference)!;
  receipts.set(a.reference, { ...old, employeeLimit: 3 });
  await expect(runtime.organizations.createAfterPayment(a.reference)).rejects.toMatchObject({
    code: 'CONFIRMATION_CONFLICT',
  });
  receipts.set(a.reference, old);
});
it('rolls back receipt, organization, seats and outbox if account creation fails', async () => {
  const reference = randomUUID();
  receipts.set(reference, {
    confirmationId: reference,
    organizationName: 'Rollback',
    directorEmail: a.email,
    employeeLimit: 3,
  });
  await expect(runtime.organizations.createAfterPayment(reference)).rejects.toBeDefined();
  const [r] = await db.pool.execute<RowDataPacket[]>(
    'SELECT * FROM organization_provisioning WHERE confirmation_id=?',
    [reference],
  );
  expect(r).toHaveLength(0);
});
it('denies cross-tenant organization reads and writes', async () => {
  expect((await a.browser.request('GET', `/organizations/${b.id}`)).statusCode).toBe(404);
  expect(
    (await a.browser.request('PATCH', `/organizations/${b.id}`, { name: 'stolen' })).statusCode,
  ).toBe(404);
});
it('whitelists organization fields and requires CSRF', async () => {
  expect(
    (
      await a.browser.request('PATCH', `/organizations/${a.id}`, {
        name: 'New',
        director_user_id: '1',
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (await a.browser.request('PATCH', `/organizations/${a.id}`, { name: 'New' }, false)).statusCode,
  ).toBe(403);
  expect(
    (await a.browser.request('PATCH', `/organizations/${a.id}`, { name: 'Renamed' })).statusCode,
  ).toBe(204);
});
it('enforces reserved seat limit under concurrent creation', async () => {
  const replies = await Promise.all([
    a.browser.request('POST', `/employees/${a.id}`),
    a.browser.request('POST', `/employees/${a.id}`),
  ]);
  expect(replies.map((r) => r.statusCode)).toEqual([409, 409]);
});
it('prevents employee IDOR and category IDOR', async () => {
  const seat = (await seats(b))[0]!;
  expect(
    (await a.browser.request('POST', `/employees/${a.id}/${seat.id}/invitation`)).statusCode,
  ).toBe(404);
  expect(
    (
      await a.browser.request('PUT', `/employees/${a.id}/${seat.id}/categories`, {
        categoryIds: [],
      })
    ).statusCode,
  ).toBe(404);
});
it('claims a seat once, sends activation and grants membership only after email confirmation', async () => {
  const seat = (await seats(a))[0]!;
  const invite = await a.browser.request('POST', `/employees/${a.id}/${seat.id}/invitation`);
  const token = new URL(invite.json().url).hash.slice(7),
    email = `employee-${randomUUID()}@identity.test`;
  expect(
    (await new Browser().request('POST', '/employees/claim', { token, email, legalAcceptance }))
      .statusCode,
  ).toBe(202);
  expect(
    (await new Browser().request('POST', '/employees/claim', { token, email, legalAcceptance }))
      .statusCode,
  ).toBe(400);
  expect(
    (await new Browser().request('POST', '/auth/login', { email, password: PASSWORD })).statusCode,
  ).toBe(401);
  await auth.consumeVerification(await link(email), { firstName: 'Employee', password: PASSWORD });
  const browser = await new Browser().login(email);
  expect((await browser.request('GET', `/organizations/${a.id}`)).statusCode).toBe(200);
  expect((await browser.request('GET', `/organizations/${b.id}`)).statusCode).toBe(404);
  expect(
    (await browser.request('POST', `/categories/${a.id}`, { name: 'denied' })).statusCode,
  ).toBe(403);
  expect(
    (await a.browser.request('PATCH', `/employees/${a.id}/${seat.id}`, { active: false }))
      .statusCode,
  ).toBe(204);
  expect((await browser.request('GET', `/organizations/${a.id}`)).statusCode).toBe(404);
  expect(
    (await a.browser.request('PATCH', `/employees/${a.id}/${seat.id}`, { active: true }))
      .statusCode,
  ).toBe(204);
});
it('link rotation invalidates earlier seat invitation', async () => {
  const seat = (await seats(a)).find((s) => s.status === 'PREACCOUNT')!;
  const first = await a.browser.request('POST', `/employees/${a.id}/${seat.id}/invitation`);
  await a.browser.request('POST', `/employees/${a.id}/${seat.id}/invitation`);
  expect(
    (
      await new Browser().request('POST', '/employees/claim', {
        legalAcceptance,
        token: new URL(first.json().url).hash.slice(7),
        email: `no-${randomUUID()}@identity.test`,
      })
    ).statusCode,
  ).toBe(400);
});
it('supports multiple categories, recommended employees, and virtual uncategorized list', async () => {
  await a.browser.request('POST', `/categories/${a.id}`, { name: 'Hardware' });
  await a.browser.request('POST', `/categories/${a.id}`, { name: 'Software' });
  await b.browser.request('POST', `/categories/${b.id}`, { name: 'Foreign' });
  const cats = (await a.browser.request('GET', `/categories/${a.id}`)).json().categories as {
    id: string;
  }[];
  const foreign = (await b.browser.request('GET', `/categories/${b.id}`)).json().categories[0].id;
  const seat = (await seats(a))[0]!;
  expect(
    (
      await a.browser.request('PUT', `/employees/${a.id}/${seat.id}/categories`, {
        categoryIds: [foreign],
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await a.browser.request('PUT', `/employees/${a.id}/${seat.id}/categories`, {
        categoryIds: cats.map((c) => c.id),
        recommendedIds: [cats[0]!.id],
      })
    ).statusCode,
  ).toBe(204);
  expect((await seats(a))[0]!.categoryIds).toHaveLength(2);
  await a.browser.request('DELETE', `/categories/${a.id}/${cats[0]!.id}`);
  await a.browser.request('DELETE', `/categories/${a.id}/${cats[1]!.id}`);
  expect((await seats(a))[0]!.categoryIds).toEqual([]);
});
it('requires valid code and prevents role injection during public registration', async () => {
  const input = {
    email: `client-${randomUUID()}@identity.test`,
    password: PASSWORD,
    firstName: 'New',
    lastName: 'Client',
    companyName: 'Company',
    code: 'x'.repeat(43),
    legalAcceptance,
  };
  expect((await new Browser().request('POST', '/clients/register', input)).statusCode).toBe(400);
  expect(
    (await new Browser().request('POST', '/clients/register', { ...input, role: 'PLATFORM_ADMIN' }))
      .statusCode,
  ).toBe(400);
});
it('registers a client with verification; approval is required before tenant access', async () => {
  const email = `client-${randomUUID()}@identity.test`,
    c = await code(a);
  expect(
    (
      await new Browser().request('POST', '/clients/register', {
        legalAcceptance,
        email,
        password: PASSWORD,
        firstName: 'New',
        lastName: 'Client',
        companyName: 'Company',
        code: c,
      })
    ).statusCode,
  ).toBe(202);
  const [[saved]] = await db.pool.execute<RowDataPacket[]>(
    'SELECT registration_legal_version, registration_legal_accepted_at FROM users WHERE email_normalized=?',
    [email],
  );
  expect(saved).toMatchObject({
    registration_legal_version: '1.0',
    registration_legal_accepted_at: expect.any(Date),
  });
  await auth.consumeVerification(await link(email));
  const browser = await new Browser().login(email);
  expect((await browser.request('GET', `/organizations/${a.id}`)).statusCode).toBe(404);
  const connection = (await a.browser.request('GET', `/clients/${a.id}`))
    .json()
    .clients.find((c: { user: { email: string } }) => c.user.email === email);
  expect(
    (await a.browser.request('PATCH', `/clients/${a.id}/${connection.id}`, { approved: true }))
      .statusCode,
  ).toBe(204);
  expect((await browser.request('GET', `/organizations/${a.id}`)).statusCode).toBe(200);
  expect((await browser.request('GET', `/employees/${a.id}`)).statusCode).toBe(403);
});
it('connects one client to multiple organizations and deduplicates concurrent requests', async () => {
  const { browser } = await account();
  await auto(a);
  await auto(b);
  const ca = await code(a),
    cb = await code(b);
  const replies = await Promise.all([
    browser.request('POST', '/clients/connections', { code: ca }),
    browser.request('POST', '/clients/connections', { code: ca }),
  ]);
  expect(replies.map((r) => r.statusCode)).toEqual([200, 200]);
  expect((await browser.request('POST', '/clients/connections', { code: cb })).statusCode).toBe(
    200,
  );
  expect((await browser.request('GET', '/organizations/')).json().organizations).toHaveLength(2);
  expect((await browser.request('GET', '/clients/connections')).json().connections).toHaveLength(2);
});
it('revokes old codes and can disable new client registrations', async () => {
  const old = await code(a);
  await code(a);
  const { browser } = await account();
  expect((await browser.request('POST', '/clients/connections', { code: old })).statusCode).toBe(
    400,
  );
  const fresh = await code(a);
  await a.browser.request('PUT', `/organizations/${a.id}/settings`, {
    clientConnectionMode: 'AUTO',
    clientRegistrationEnabled: false,
    timezone: 'UTC',
  });
  expect((await browser.request('POST', '/clients/connections', { code: fresh })).statusCode).toBe(
    400,
  );
  await auto(a);
});
it('does not turn platform roles into implicit tenant memberships', async () => {
  for (const role of ['PLATFORM_ADMIN', 'PLATFORM_SUPPORT'] as const) {
    const { browser } = await account(role);
    expect((await browser.request('GET', `/organizations/${a.id}`)).statusCode).toBe(403);
    expect(
      (await browser.request('PATCH', `/organizations/${a.id}`, { name: 'denied' })).statusCode,
    ).toBe(403);
  }
});
it('BLOCKED director retains reads but cannot mutate organization or employees', async () => {
  await db.pool.execute("UPDATE users SET status='BLOCKED' WHERE email_normalized=?", [a.email]);
  expect((await a.browser.request('GET', `/employees/${a.id}`)).statusCode).toBe(200);
  expect(
    (await a.browser.request('POST', `/categories/${a.id}`, { name: 'denied' })).statusCode,
  ).toBe(403);
  await db.pool.execute("UPDATE users SET status='ACTIVE' WHERE email_normalized=?", [a.email]);
});
it('concurrent claim creates exactly one account for the same seat', async () => {
  const org = await paid(1),
    seat = (await seats(org))[0]!,
    invite = await org.browser.request('POST', `/employees/${org.id}/${seat.id}/invitation`),
    token = new URL(invite.json().url).hash.slice(7);
  const results = await Promise.all([
    new Browser().request('POST', '/employees/claim', {
      legalAcceptance,
      token,
      email: `claim-${randomUUID()}@identity.test`,
    }),
    new Browser().request('POST', '/employees/claim', {
      legalAcceptance,
      token,
      email: `claim-${randomUUID()}@identity.test`,
    }),
  ]);
  expect(results.map((r) => r.statusCode).sort()).toEqual([202, 400]);
});
it('preserves deactivated history while a freed seat can be replaced', async () => {
  const org = await paid(1),
    seat = (await seats(org))[0]!;
  await org.browser.request('PATCH', `/employees/${org.id}/${seat.id}`, { active: false });
  expect((await org.browser.request('POST', `/employees/${org.id}`)).statusCode).toBe(201);
  expect(await seats(org)).toHaveLength(2);
});
it('platform support has an explicit audited read path but cannot mutate', async () => {
  const { browser } = await account('PLATFORM_SUPPORT');
  expect((await browser.request('GET', `/organizations/platform/${a.id}`)).statusCode).toBe(400);
  expect(
    (
      await browser.request(
        'GET',
        `/organizations/platform/${a.id}?reason=Support%20diagnostic%20request`,
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await browser.request('PATCH', `/organizations/${a.id}`, { name: 'forbidden' })).statusCode,
  ).toBe(403);
  const [audit] = await db.pool.execute<RowDataPacket[]>(
    "SELECT id FROM audit_logs WHERE action_key='organization.platform.read' AND reason='Support diagnostic request'",
  );
  expect(audit.length).toBeGreaterThan(0);
});
it('rejects an expired employee seat link without creating a user', async () => {
  const org = await paid(1),
    seat = (await seats(org))[0]!,
    invite = await org.browser.request('POST', `/employees/${org.id}/${seat.id}/invitation`),
    token = new URL(invite.json().url).hash.slice(7);
  await db.pool.execute(
    'UPDATE organization_employees SET invitation_expires_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=?',
    [seat.id],
  );
  expect(
    (
      await new Browser().request('POST', '/employees/claim', {
        legalAcceptance,
        token,
        email: `expired-${randomUUID()}@identity.test`,
      })
    ).statusCode,
  ).toBe(400);
});
it('permits reactivation while replacement is still a free place under stage 7 active-seat policy', async () => {
  const org = await paid(1),
    seat = (await seats(org))[0]!,
    invite = await org.browser.request('POST', `/employees/${org.id}/${seat.id}/invitation`),
    email = `capacity-${randomUUID()}@identity.test`;
  await new Browser().request('POST', '/employees/claim', {
    legalAcceptance,
    token: new URL(invite.json().url).hash.slice(7),
    email,
  });
  await auth.consumeVerification(await link(email), { firstName: 'Staff', password: PASSWORD });
  await org.browser.request('PATCH', `/employees/${org.id}/${seat.id}`, { active: false });
  await org.browser.request('POST', `/employees/${org.id}`);
  expect(
    (await org.browser.request('PATCH', `/employees/${org.id}/${seat.id}`, { active: true }))
      .statusCode,
  ).toBe(204);
});
it('does not duplicate an existing client account through public registration', async () => {
  await auto(a);
  const c = await code(a),
    { email } = await account();
  const [before] = await db.pool.execute<RowDataPacket[]>(
    'SELECT COUNT(*) n FROM users WHERE email_normalized=?',
    [email],
  );
  expect(
    (
      await new Browser().request('POST', '/clients/register', {
        legalAcceptance,
        email,
        password: PASSWORD,
        firstName: 'New',
        lastName: 'Name',
        companyName: 'Company',
        code: c,
      })
    ).statusCode,
  ).toBe(202);
  const [after] = await db.pool.execute<RowDataPacket[]>(
    'SELECT COUNT(*) n FROM users WHERE email_normalized=?',
    [email],
  );
  expect(after[0]!.n).toBe(before[0]!.n);
});
it('rolls back a new client and email when membership attachment fails', async () => {
  const email = `rollback-client-${randomUUID()}@identity.test`;
  await expect(
    db.transaction((tx) =>
      auth.provision(
        {
          flow: 'CLIENT_ORGANIZATION',
          email,
          firstName: 'New',
          lastName: 'Client',
          companyName: 'Company',
          organizationId: '1',
          reference: 'test-only',
        },
        PASSWORD,
        tx,
        {
          authorize: async () => true,
          attach: async () => {
            throw new Error('Injected attachment failure');
          },
        },
      ),
    ),
  ).rejects.toThrow('Injected attachment failure');
  const [users] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM users WHERE email_normalized=?',
    [email],
  );
  const [mail] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM email_outbox WHERE recipient_email=?',
    [email],
  );
  expect(users).toHaveLength(0);
  expect(mail).toHaveLength(0);
});
it('rejects invalid timezone and category recommendation outside the selected set', async () => {
  expect(
    (
      await a.browser.request('PUT', `/organizations/${a.id}/settings`, {
        clientConnectionMode: 'AUTO',
        clientRegistrationEnabled: true,
        timezone: 'Invalid/Zone',
      })
    ).statusCode,
  ).toBe(400);
  const seat = (await seats(a))[0]!;
  expect(
    (
      await a.browser.request('PUT', `/employees/${a.id}/${seat.id}/categories`, {
        categoryIds: [],
        recommendedIds: ['1'],
      })
    ).statusCode,
  ).toBe(400);
});
it('duplicate category names return a safe conflict instead of internal SQL errors', async () => {
  expect(
    (await a.browser.request('POST', `/categories/${a.id}`, { name: 'Unique category' }))
      .statusCode,
  ).toBe(201);
  const response = await a.browser.request('POST', `/categories/${a.id}`, {
    name: 'Unique category',
  });
  expect(response.statusCode).toBe(409);
  expect(response.json().error.code).toBe('CONFLICT');
  expect(response.body).not.toContain('INSERT');
});
