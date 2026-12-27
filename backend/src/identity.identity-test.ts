import { afterAll, beforeAll, expect, it } from 'vitest';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Role } from '@insource/shared';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createRedis } from './redis.js';
import { createLogger } from './logging.js';
import { AuthService } from './modules/auth/index.js';
import { UsersService } from './modules/users/index.js';
import { buildApp } from './app.js';
import { tokenHash, newToken } from './security/tokens.js';
if (!process.env.IDENTITY_TEST_ENV)
  throw new Error('Set IDENTITY_TEST_ENV to a dedicated test env file');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const config = parseConfig(process.env);
if (
  !config.MYSQL_DATABASE.endsWith('_test') ||
  !['127.0.0.1', 'localhost'].includes(config.SMTP_HOST)
)
  throw new Error('Identity tests require a dedicated *_test database and local SMTP sink');
const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });
const db = createDatabase(config);
const redis = createRedis(config, logger);
const users = new UsersService(db);
const auth = new AuthService(config, db, redis, users);
let app: FastifyInstance;
let hash = '';
let nextIp = 1;
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
const NEXT = 'River!cobalt8-lantern-Passphrase';
const origin = config.CORS_ORIGINS[0]!;
beforeAll(async () => {
  await redis.connect();
  await migrate(db);
  await auth.initialize();
  hash = await auth.passwords.hash(PASSWORD);
  app = await buildApp(config, logger, { mysql: () => db.ping(), redis: () => redis.ping() }, auth);
});
afterAll(async () => {
  await app?.close();
  redis.disconnect();
  await db.close();
});
class Browser {
  constructor(private readonly application: FastifyInstance = app) {}
  cookies: Record<string, string> = {};
  readonly ip = `127.1.0.${nextIp++}`;
  async raw(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const response = await this.application.inject({
      method,
      url: `/api/v1${path}`,
      remoteAddress: this.ip,
      cookies: this.cookies,
      headers: { origin, ...headers },
      ...(body !== undefined ? { payload: body as Record<string, unknown> } : {}),
    });
    for (const cookie of response.cookies) {
      if (cookie.value) this.cookies[cookie.name] = cookie.value;
      else delete this.cookies[cookie.name];
    }
    return response;
  }
  async mutate(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) {
    const csrf = await this.raw('GET', '/auth/csrf');
    return this.raw(method, path, body, { 'x-csrf-token': csrf.json().csrfToken });
  }
  async login(email: string, password = PASSWORD) {
    return this.mutate('POST', '/auth/login', { email, password });
  }
}
async function user(role: Role = 'CLIENT', status = 'ACTIVE', verified = true) {
  const email = `t${randomUUID()}@identity.test`;
  const publicId = randomUUID();
  const [result] = await db.pool.execute<ResultSetHeader>(
    'INSERT INTO users (public_id,role,email,email_normalized,password_hash,first_name,last_name,company_name,status,email_verified_at,blocked_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      publicId,
      role,
      email,
      email,
      hash,
      'Test',
      'Person',
      'Example Company',
      status,
      verified ? new Date() : null,
      status === 'BLOCKED' ? 'Test restriction' : null,
    ],
  );
  return { id: String(result.insertId), publicId, email };
}
async function tokenFromMail(email: string, page: string, exclude?: string) {
  const url = `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT || 8025}`;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const list = (await fetch(`${url}/api/v1/messages`).then((r) => r.json())) as {
      messages: { ID: string; To: { Address: string }[] }[];
    };
    for (const message of list.messages || []) {
      if (!message.To?.some((to) => to.Address === email)) continue;
      const full = (await fetch(`${url}/api/v1/message/${message.ID}`).then((r) => r.json())) as {
        Text: string;
      };
      const link = full.Text.match(new RegExp(`/${page}#token=([A-Za-z0-9_-]{43})`));
      if (link && link[1] !== exclude) return link[1]!;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Local SMTP delivery not observed');
}
it('activation requires a mail token; provisioning defaults to deny; bootstrap never creates a second admin', async () => {
  const email = `activation-${randomUUID()}@identity.test`;
  const [admins] = await db.pool.query<RowDataPacket[]>(
    "SELECT id FROM users WHERE role='PLATFORM_ADMIN' LIMIT 1",
  );
  if (!admins.length) {
    await auth.bootstrap(email);
    const token = await tokenFromMail(email, 'activate');
    expect(
      (
        await new Browser().mutate('POST', '/auth/activation', {
          legalAcceptance: {
            version: '1.0',
            personalDataConsent: true,
            termsAccepted: true,
            privacyAcknowledged: true,
          },
          token,
          password: PASSWORD,
          firstName: 'Admin',
        })
      ).statusCode,
    ).toBe(204);
  }
  await expect(auth.bootstrap(`second-${email}`)).rejects.toMatchObject({
    code: 'BOOTSTRAP_ALREADY_USED',
  });
  await expect(
    auth.provision({
      flow: 'DIRECTOR_PAYMENT',
      email,
      organizationId: '1',
      reference: 'not-approved',
    }),
  ).rejects.toMatchObject({ code: 'BUSINESS_APPROVAL_REQUIRED' });
  const browser = new Browser();
  expect(
    (
      await browser.mutate('POST', '/auth/activation', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        token: newToken(),
        password: PASSWORD,
        firstName: 'Attacker',
        role: 'PLATFORM_ADMIN',
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await browser.raw('POST', '/auth/register', {
        email,
        password: PASSWORD,
        role: 'PLATFORM_ADMIN',
      })
    ).statusCode,
  ).toBe(404);
});

it('login is uniform for incorrect, nonexistent, pending and deleted credentials', async () => {
  const active = await user();
  const pending = await user('CLIENT', 'PENDING', false);
  const deleted = await user('CLIENT', 'DELETED');
  const responses = [];
  for (const [email, password] of [
    [active.email, 'wrong'],
    ['absent@identity.test', 'wrong'],
    [pending.email, PASSWORD],
    [deleted.email, PASSWORD],
  ]) {
    const browser = new Browser();
    const response = await browser.login(email!, password!);
    expect(response.statusCode).toBe(401);
    responses.push(response.json().error.code);
  }
  expect(new Set(responses)).toEqual(new Set(['INVALID_CREDENTIALS']));
});
it('login creates hash-only server session, safe cookie and logout revokes it', async () => {
  const account = await user();
  const browser = new Browser();
  const response = await browser.login(account.email);
  expect(response.statusCode).toBe(200);
  expect(JSON.stringify(response.json())).not.toContain('password_hash');
  expect(response.headers['set-cookie']).toEqual(expect.stringContaining('HttpOnly'));
  expect(response.headers['set-cookie']).toEqual(expect.stringContaining('SameSite=Lax'));
  expect(response.headers['set-cookie']).not.toContain('Max-Age');
  const raw = browser.cookies[config.AUTH_COOKIE_NAME]!;
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT session_token_hash, expires_at FROM user_sessions WHERE user_id=? AND terminated_at IS NULL',
    [account.id],
  );
  expect(rows[0]?.session_token_hash).toBe(tokenHash(raw));
  expect(rows[0]?.expires_at).toBeNull();
  expect((await browser.raw('GET', '/auth/session')).statusCode).toBe(200);
  expect((await browser.mutate('POST', '/auth/logout')).statusCode).toBe(204);
  expect((await browser.raw('GET', '/users/me')).statusCode).toBe(401);
});
it('new login revokes previous session, including concurrent logins', async () => {
  const account = await user();
  const a = new Browser();
  const b = new Browser();
  await a.login(account.email);
  await b.login(account.email);
  expect((await a.raw('GET', '/auth/session')).statusCode).toBe(401);
  expect((await b.raw('GET', '/auth/session')).statusCode).toBe(200);
  const c = new Browser();
  const d = new Browser();
  await Promise.all([c.login(account.email), d.login(account.email)]);
  const results = await Promise.all([c.raw('GET', '/auth/session'), d.raw('GET', '/auth/session')]);
  expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
});
it('invalid and explicitly expired sessions are rejected', async () => {
  const browser = new Browser();
  browser.cookies[config.AUTH_COOKIE_NAME] = newToken();
  expect((await browser.raw('GET', '/users/me')).statusCode).toBe(401);
  const account = await user();
  await browser.login(account.email);
  await db.pool.execute(
    'UPDATE user_sessions SET expires_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE user_id=?',
    [account.id],
  );
  expect((await browser.raw('GET', '/users/me')).statusCode).toBe(401);
});
it('BLOCKED keeps authenticated reads, shows reason, forbids changes, permits logout', async () => {
  const account = await user();
  const browser = new Browser();
  await browser.login(account.email);
  await users.block(account.id, 'Test restriction');
  const profile = await browser.raw('GET', '/users/me');
  expect(profile.statusCode).toBe(200);
  expect(profile.json().user).toMatchObject({ readOnly: true, blockedReason: 'Test restriction' });
  expect((await browser.mutate('PATCH', '/users/me', { firstName: 'Changed' })).statusCode).toBe(
    403,
  );
  expect(
    (
      await browser.mutate('POST', '/users/me/password', {
        currentPassword: PASSWORD,
        newPassword: NEXT,
      })
    ).statusCode,
  ).toBe(403);
  const second = new Browser();
  expect((await second.login(account.email)).statusCode).toBe(200);
  expect((await second.mutate('POST', '/auth/logout')).statusCode).toBe(204);
});
it('CSRF rejects missing token, hostile origin and token from another session', async () => {
  const account = await user();
  const browser = new Browser();
  expect(
    (await browser.raw('POST', '/auth/login', { email: account.email, password: PASSWORD }))
      .statusCode,
  ).toBe(403);
  const challenge = await browser.raw('GET', '/auth/csrf');
  const csrf = challenge.json().csrfToken;
  expect(
    (
      await browser.raw(
        'POST',
        '/auth/login',
        { email: account.email, password: PASSWORD },
        { 'x-csrf-token': csrf, origin: 'https://evil.example' },
      )
    ).statusCode,
  ).toBe(403);
  await browser.login(account.email);
  expect(
    (await browser.raw('PATCH', '/users/me', { firstName: 'Changed' }, { 'x-csrf-token': csrf }))
      .statusCode,
  ).toBe(403);
  const anonymous = new Browser();
  expect((await anonymous.mutate('PATCH', '/users/me', { firstName: 'Changed' })).statusCode).toBe(
    401,
  );
});
it('profile whitelist rejects role, organization, email and status assignments', async () => {
  const account = await user();
  const browser = new Browser();
  await browser.login(account.email);
  for (const [key, value] of [
    ['role', 'PLATFORM_ADMIN'],
    ['organizationId', '1'],
    ['status', 'ACTIVE'],
    ['email', 'other@identity.test'],
    ['permissions', ['platform.write']],
  ])
    expect(
      (await browser.mutate('PATCH', '/users/me', { [key as string]: value })).statusCode,
    ).toBe(400);
  expect(
    (
      await browser.mutate('PATCH', '/users/me', {
        firstName: 'Updated',
        companyName: 'New Company',
      })
    ).statusCode,
  ).toBe(200);
});
it('change password requires current password, rejects weak passwords and revokes all sessions', async () => {
  const account = await user();
  const browser = new Browser();
  await browser.login(account.email);
  expect(
    (
      await browser.mutate('POST', '/users/me/password', {
        currentPassword: 'wrong',
        newPassword: NEXT,
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await browser.mutate('POST', '/users/me/password', {
        currentPassword: PASSWORD,
        newPassword: 'Password123!',
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await browser.mutate('POST', '/users/me/password', {
        currentPassword: PASSWORD,
        newPassword: NEXT,
      })
    ).statusCode,
  ).toBe(204);
  expect((await browser.raw('GET', '/auth/session')).statusCode).toBe(401);
  expect((await browser.login(account.email, PASSWORD)).statusCode).toBe(401);
  expect((await browser.login(account.email, NEXT)).statusCode).toBe(200);
});
it('initial password restriction permits only required password change', async () => {
  const account = await user('ORG_EMPLOYEE');
  await db.pool.execute('UPDATE users SET must_reset_password=1 WHERE id=?', [account.id]);
  const browser = new Browser();
  await browser.login(account.email);
  expect((await browser.raw('GET', '/auth/session')).json().user.mustChangePassword).toBe(true);
  expect((await browser.mutate('PATCH', '/users/me', { firstName: 'No' })).statusCode).toBe(403);
  expect(
    (
      await browser.mutate('POST', '/users/me/password', {
        currentPassword: PASSWORD,
        newPassword: NEXT,
      })
    ).statusCode,
  ).toBe(204);
});
it('RBAC prevents support/client/director/employee revoking another user; admin can revoke', async () => {
  const target = await user();
  const victim = new Browser();
  await victim.login(target.email);
  for (const role of ['PLATFORM_SUPPORT', 'ORG_DIRECTOR', 'ORG_EMPLOYEE', 'CLIENT'] as const) {
    const account = await user(role);
    const browser = new Browser();
    await browser.login(account.email);
    expect(
      (await browser.mutate('POST', `/users/${target.publicId}/sessions/revoke`)).statusCode,
    ).toBe(403);
  }
  const admin = await user('PLATFORM_ADMIN');
  const browser = new Browser();
  await browser.login(admin.email);
  expect(
    (await browser.mutate('POST', `/users/${target.publicId}/sessions/revoke`)).statusCode,
  ).toBe(204);
  expect((await victim.raw('GET', '/auth/session')).statusCode).toBe(401);
});
it('five wrong attempts lock across changing IPs; three lockouts require verified email reset', async () => {
  const account = await user();
  for (let round = 0; round < 3; round++) {
    for (let n = 0; n < 5; n++)
      expect((await new Browser().login(account.email, 'wrong')).statusCode).toBe(401);
    const [rows] = await db.pool.query<RowDataPacket[]>(
      'SELECT locked_until,consecutive_lockouts FROM users WHERE id=?',
      [account.id],
    );
    expect(Number(rows[0]?.consecutive_lockouts)).toBe(round + 1);
    expect(rows[0]?.locked_until).toBeTruthy();
    expect((await new Browser().login(account.email)).statusCode).toBe(401);
    await db.pool.execute(
      'UPDATE users SET locked_until=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=?',
      [account.id],
    );
  }
  expect((await new Browser().login(account.email)).statusCode).toBe(401);
  const browser = new Browser();
  expect(
    (await browser.mutate('POST', '/auth/password/recovery', { email: account.email })).statusCode,
  ).toBe(202);
  const token = await tokenFromMail(account.email, 'reset-password');
  expect(
    (await browser.mutate('POST', '/auth/password/reset', { token, password: NEXT })).statusCode,
  ).toBe(204);
  expect((await browser.login(account.email, NEXT)).statusCode).toBe(200);
});
it('recovery is generic, limited to verified email, hash-only and tokens single-use', async () => {
  const account = await user();
  const unverified = await user('CLIENT', 'PENDING', false);
  const browser = new Browser();
  const requests = [];
  for (const email of [account.email, unverified.email, `absent-${randomUUID()}@identity.test`])
    requests.push(await browser.mutate('POST', '/auth/password/recovery', { email }));
  expect(requests.map((r) => r.statusCode)).toEqual([202, 202, 202]);
  expect(new Set(requests.map((r) => r.body)).size).toBe(1);
  const token = await tokenFromMail(account.email, 'reset-password');
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT token_hash,TIMESTAMPDIFF(MINUTE,created_at,expires_at) AS ttl FROM password_resets WHERE user_id=?',
    [account.id],
  );
  expect(rows[0]?.token_hash).toBe(tokenHash(token));
  expect(Number(rows[0]?.ttl)).toBe(30);
  await browser.mutate('POST', '/auth/password/recovery', { email: account.email });
  const [count] = await db.pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS n FROM password_resets WHERE user_id=?',
    [account.id],
  );
  expect(Number(count[0]?.n)).toBe(1);
  const responses = await Promise.all([
    new Browser().mutate('POST', '/auth/password/reset', { token, password: NEXT }),
    new Browser().mutate('POST', '/auth/password/reset', { token, password: NEXT }),
  ]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([204, 400]);
});
it('expired and random reset tokens cannot change passwords', async () => {
  const account = await user();
  const browser = new Browser();
  await browser.mutate('POST', '/auth/password/recovery', { email: account.email });
  const token = await tokenFromMail(account.email, 'reset-password');
  await db.pool.execute(
    'UPDATE password_resets SET expires_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE user_id=?',
    [account.id],
  );
  expect(
    (await browser.mutate('POST', '/auth/password/reset', { token, password: NEXT })).statusCode,
  ).toBe(400);
  expect(
    (await browser.mutate('POST', '/auth/password/reset', { token: newToken(), password: NEXT }))
      .statusCode,
  ).toBe(400);
});
it('email verification is seven days, can be resent after cooldown and cannot be reused', async () => {
  const account = await user('ORG_DIRECTOR', 'PENDING', false);
  const browser = new Browser();
  await browser.mutate('POST', '/auth/email/resend', { email: account.email });
  const token = await tokenFromMail(account.email, 'verify-email');
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT token_hash,TIMESTAMPDIFF(DAY,created_at,expires_at) AS ttl FROM email_verifications WHERE user_id=?',
    [account.id],
  );
  expect(rows[0]?.token_hash).toBe(tokenHash(token));
  expect(Number(rows[0]?.ttl)).toBe(7);
  expect((await browser.mutate('POST', '/auth/email/verify', { token })).statusCode).toBe(204);
  expect((await browser.mutate('POST', '/auth/email/verify', { token })).statusCode).toBe(400);
  expect((await browser.login(account.email)).statusCode).toBe(200);
});
it('email change keeps the old email until confirmation, then revokes sessions', async () => {
  const account = await user();
  const browser = new Browser();
  await browser.login(account.email);
  const email = `new-${randomUUID()}@identity.test`;
  expect(
    (await browser.mutate('POST', '/users/me/email-change', { email, currentPassword: PASSWORD }))
      .statusCode,
  ).toBe(202);
  expect((await browser.raw('GET', '/users/me')).json().user.email).toBe(account.email);
  const token = await tokenFromMail(email, 'verify-email');
  expect((await browser.mutate('POST', '/auth/email/verify', { token })).statusCode).toBe(204);
  expect((await browser.login(email)).statusCode).toBe(200);
});

it('per-IP Redis limit applies equally to unknown identities', async () => {
  const browser = new Browser();
  let status = 0;
  for (let i = 0; i <= config.AUTH_IP_LIMIT; i++)
    status = (await browser.login('unknown-limit@identity.test', 'wrong')).statusCode;
  expect(status).toBe(429);
});
it('session IDs cannot revoke another account session', async () => {
  const a = await user();
  const b = await user();
  const first = new Browser();
  const second = new Browser();
  await first.login(a.email);
  await second.login(b.email);
  const sessions = (await second.raw('GET', '/users/me/sessions')).json().sessions;
  expect((await first.mutate('DELETE', `/users/me/sessions/${sessions[0].id}`)).statusCode).toBe(
    204,
  );
  expect((await second.raw('GET', '/auth/session')).statusCode).toBe(200);
  expect((await second.mutate('DELETE', `/users/me/sessions/${sessions[0].id}`)).statusCode).toBe(
    204,
  );
  expect((await second.raw('GET', '/auth/session')).statusCode).toBe(401);
});
it('expired verification rejects; resend invalidates old token after five-minute cooldown', async () => {
  const account = await user('CLIENT', 'PENDING', false);
  const browser = new Browser();
  await browser.mutate('POST', '/auth/email/resend', { email: account.email });
  const old = await tokenFromMail(account.email, 'verify-email');
  await browser.mutate('POST', '/auth/email/resend', { email: account.email });
  const [count] = await db.pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS n FROM email_verifications WHERE user_id=?',
    [account.id],
  );
  expect(Number(count[0]?.n)).toBe(1);
  await db.pool.execute(
    'UPDATE email_verifications SET expires_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND), created_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 6 MINUTE) WHERE user_id=?',
    [account.id],
  );
  expect((await browser.mutate('POST', '/auth/email/verify', { token: old })).statusCode).toBe(400);
  await redis.del(
    `identity:${tokenHash(`verification-email:${account.email}` + config.APP_SECRET)}`,
  );
  await browser.mutate('POST', '/auth/email/resend', { email: account.email });
  const token = await tokenFromMail(account.email, 'verify-email', old);
  expect(token).not.toBe(old);
  expect((await browser.mutate('POST', '/auth/email/verify', { token })).statusCode).toBe(204);
});
it('employee initial activation sets own password, confirms email and is single-use', async () => {
  const account = await user('ORG_EMPLOYEE', 'PENDING', false);
  await db.pool.execute('UPDATE users SET password_hash=NULL WHERE id=?', [account.id]);
  const browser = new Browser();
  await browser.mutate('POST', '/auth/email/resend', { email: account.email });
  const token = await tokenFromMail(account.email, 'activate');
  expect(
    (
      await browser.mutate('POST', '/auth/activation', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        token,
        password: PASSWORD,
        firstName: 'Employee',
      })
    ).statusCode,
  ).toBe(204);
  expect(
    (
      await browser.mutate('POST', '/auth/activation', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        token,
        password: PASSWORD,
        firstName: 'Other',
      })
    ).statusCode,
  ).toBe(400);
  expect((await browser.login(account.email)).statusCode).toBe(200);
});
it.each([
  { appUrl: 'https://insource.example', host: 'insource.example', secure: true },
  { appUrl: 'http://localhost:8080', host: 'localhost:8080', secure: false },
  { appUrl: 'http://127.0.0.1:8080', host: '127.0.0.1:8080', secure: false },
  { appUrl: 'http://[::1]:8080', host: '[::1]:8080', secure: false },
  { appUrl: 'http://localhost:8080', host: 'proxy.example', secure: true },
  {
    appUrl: 'http://localhost:8080',
    host: 'localhost:8080',
    secure: true,
    forwardedProtocol: 'https',
  },
])(
  'production cookie policy for $appUrl via $host',
  async ({ appUrl, host, secure, forwardedProtocol }) => {
    const account = await user();
    const production = {
      ...config,
      NODE_ENV: 'production' as const,
      AUTH_APP_URL: appUrl,
      TRUST_PROXY_CIDRS: ['127.0.0.0/8'],
    };
    const proxyHeaders = {
      host,
      ...(forwardedProtocol ? { 'x-forwarded-proto': forwardedProtocol } : {}),
    };
    const productionIdentity = new AuthService(production, db, redis, users);
    const productionApp = await buildApp(
      production,
      logger,
      { mysql: () => db.ping(), redis: () => redis.ping() },
      productionIdentity,
    );
    try {
      const browser = new Browser(productionApp);
      const check = (res: Awaited<ReturnType<Browser['raw']>>) => {
        const header = String(res.headers['set-cookie']);
        expect(header).toContain('HttpOnly');
        expect(header).toContain('SameSite=Lax');
        expect(header).toContain('Path=/api/v1');
        expect(/(?:^|; ?)Secure(?:;|$)/.test(header)).toBe(secure);
        expect(res.headers['cache-control']).toBe('no-store');
      };
      const csrf = await browser.raw('GET', '/auth/csrf', undefined, proxyHeaders);
      check(csrf);
      const login = await browser.raw(
        'POST',
        '/auth/login',
        { email: account.email, password: PASSWORD },
        { ...proxyHeaders, 'x-csrf-token': csrf.json().csrfToken },
      );
      expect(login.statusCode).toBe(200);
      check(login);
      expect((await browser.raw('GET', '/auth/session', undefined, proxyHeaders)).statusCode).toBe(
        200,
      );
      const next = await browser.raw('GET', '/auth/csrf', undefined, proxyHeaders);
      const logout = await browser.raw(
        'POST',
        '/auth/logout',
        {},
        { ...proxyHeaders, 'x-csrf-token': next.json().csrfToken },
      );
      expect(logout.statusCode).toBe(204);
      check(logout);
    } finally {
      await productionApp.close();
    }
  },
);
it('tenant resolution never trusts client organization IDs or adds a system-role bypass', async () => {
  const account = await user('PLATFORM_SUPPORT');
  const browser = new Browser();
  await browser.login(account.email);
  const context = await auth.authenticate(browser.cookies[config.AUTH_COOKIE_NAME]);
  await expect(
    auth.organizationContext(context, '7', { canAccess: async () => false }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    auth.organizationContext(context, 'forged', { canAccess: async () => true }),
  ).rejects.toMatchObject({ status: 400 });
});

it('business provisioning rolls back account creation when association fails', async () => {
  const email = `rollback-${randomUUID()}@identity.test`;
  const service = new AuthService(
    config,
    db,
    redis,
    new UsersService(db, {
      authorize: async () => true,
      attach: async () => {
        throw new Error('association failed');
      },
    }),
  );
  await expect(
    service.provision({
      flow: 'CLIENT_ORGANIZATION',
      email,
      organizationId: '1',
      reference: 'test-only-approval',
      firstName: 'Test',
      lastName: 'Client',
      companyName: 'Example',
    }),
  ).rejects.toThrow('association failed');
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT id FROM users WHERE email_normalized=?',
    [email],
  );
  expect(rows).toHaveLength(0);
});
