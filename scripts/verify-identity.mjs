import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import mysql from 'mysql2/promise';
import argon2 from 'argon2';
// Only disposable local identity tests; this script must never seed a real deployment.
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'), 'A dedicated *_test database is required');
assert.ok(['localhost', '127.0.0.1'].includes(process.env.MYSQL_HOST));
assert.ok(
  !process.env.COMPOSE_SMTP_HOST || process.env.COMPOSE_SMTP_HOST === 'mailpit',
  'Tests require local Mailpit',
);
const project = process.env.IDENTITY_TEST_PROJECT || 'insource-auth-test';
const base = process.env.AUTH_PRODUCTION_APP_URL || 'http://localhost:8082';
assert.equal(new URL(base).hostname, 'localhost');
const mail = `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}`;
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
const NEXT = 'River!cobalt8-lantern-Passphrase';
const email = `browser-${randomUUID()}@identity.test`;
const nextEmail = `updated-${email}`;
const id = randomUUID();
const db = await mysql.createConnection({
  host: process.env.MYSQL_HOST,
  port: Number(process.env.MYSQL_PORT),
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE,
  timezone: 'Z',
});
const jar = {};
async function request(method, path, body, extra = {}) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      Origin: base,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(Object.keys(jar).length
        ? {
            Cookie: Object.entries(jar)
              .map(([key, value]) => `${key}=${value}`)
              .join('; '),
          }
        : {}),
      ...extra,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(';');
    const at = pair.indexOf('=');
    const key = pair.slice(0, at);
    const value = pair.slice(at + 1);
    if (value) jar[key] = value;
    else delete jar[key];
  }
  return response;
}
async function mutate(method, path, body, extra = {}) {
  const csrf = await request('GET', '/auth/csrf');
  assert.equal(csrf.status, 200);
  const token = (await csrf.json()).csrfToken;
  return request(method, path, body, { 'X-CSRF-Token': token, ...extra });
}
async function mailToken(address, page) {
  for (let attempt = 0; attempt < 75; attempt++) {
    const result = await fetch(`${mail}/api/v1/messages`).then((r) => r.json());
    for (const item of result.messages || [])
      if (item.To?.some((to) => to.Address === address)) {
        const message = await fetch(`${mail}/api/v1/message/${item.ID}`).then((r) => r.json());
        const token = message.Text.match(new RegExp(`/${page}#token=([A-Za-z0-9_-]{43})`));
        if (token) return token[1];
      }
    await delay(200);
  }
  throw new Error('Mailpit delivery timeout');
}
try {
  const hash = await argon2.hash(PASSWORD, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 3,
    parallelism: 1,
  });
  await db.execute(
    "INSERT INTO users (public_id,role,email,email_normalized,password_hash,first_name,last_name,company_name,status,email_verified_at) VALUES (?, 'CLIENT', ?, ?, ?, 'Browser', 'Fixture', 'Example Company', 'ACTIVE', UTC_TIMESTAMP(3))",
    [id, email, email, hash],
  );
  assert.equal((await request('GET', '/auth/session')).status, 401);
  assert.equal((await request('POST', '/auth/login', { email, password: PASSWORD })).status, 403);
  const login = await mutate(
    'POST',
    '/auth/login',
    { email, password: PASSWORD },
    { 'X-Forwarded-For': '203.0.113.55' },
  );
  assert.equal(login.status, 200);
  const attributes = (login.headers.get('set-cookie') || '').split('; ').slice(1);
  assert.ok(attributes.includes('HttpOnly'), 'Expected HttpOnly session cookie');
  assert.equal(attributes.includes('Secure'), new URL(base).protocol === 'https:');
  assert.ok(attributes.includes('SameSite=Lax'), 'Expected SameSite=Lax session cookie');
  assert.ok(
    !attributes.some((attribute) => attribute.startsWith('Max-Age=')),
    'Session lifetime changed',
  );
  const profile = await (await request('GET', '/users/me')).json();
  assert.equal(profile.user.role, 'CLIENT');
  assert.equal(profile.user.id, id);
  assert.ok(!JSON.stringify(profile).includes('password_hash'));
  assert.equal((await mutate('PATCH', '/users/me', { role: 'PLATFORM_ADMIN' })).status, 400);
  assert.equal((await mutate('PATCH', '/users/me', { firstName: 'Browser Updated' })).status, 200);
  const [attempts] = await db.execute(
    'SELECT INET6_NTOA(a.ip_address) AS ip FROM login_attempts a WHERE a.email_normalized=? AND a.was_successful=1 ORDER BY a.id DESC LIMIT 1',
    [email],
  );
  assert.ok(attempts[0]?.ip);
  assert.notEqual(attempts[0].ip, '203.0.113.55');
  assert.notEqual(attempts[0].ip, process.env.NGINX_PRIVATE_IP);
  assert.equal(
    (
      await mutate('POST', '/users/me/email-change', {
        email: nextEmail,
        currentPassword: PASSWORD,
      })
    ).status,
    202,
  );
  assert.equal((await (await request('GET', '/users/me')).json()).user.email, email);
  const confirmation = await mailToken(nextEmail, 'verify-email');
  assert.equal((await mutate('POST', '/auth/email/verify', { token: confirmation })).status, 204);
  assert.equal(
    (await mutate('POST', '/auth/login', { email: nextEmail, password: PASSWORD })).status,
    200,
  );
  assert.equal((await mutate('POST', '/auth/password/recovery', { email: nextEmail })).status, 202);
  const recovery = await mailToken(nextEmail, 'reset-password');
  const [tokens] = await db.execute(
    'SELECT r.token_hash FROM password_resets r JOIN users u ON r.user_id=u.id WHERE u.public_id=? ORDER BY r.id DESC LIMIT 1',
    [id],
  );
  assert.equal(tokens[0].token_hash, createHash('sha256').update(recovery).digest('hex'));
  assert.equal(
    (await mutate('POST', '/auth/password/reset', { token: recovery, password: NEXT })).status,
    204,
  );
  assert.equal((await request('GET', '/auth/session')).status, 401);
  assert.equal(
    (await mutate('POST', '/auth/password/reset', { token: recovery, password: NEXT })).status,
    400,
  );
  assert.equal(
    (await mutate('POST', '/auth/login', { email: nextEmail, password: PASSWORD })).status,
    401,
  );
  assert.equal(
    (await mutate('POST', '/auth/login', { email: nextEmail, password: NEXT })).status,
    200,
  );
  assert.equal(
    (await mutate('POST', '/users/me/password', { currentPassword: NEXT, newPassword: PASSWORD }))
      .status,
    204,
  );
  assert.equal(
    (await mutate('POST', '/auth/login', { email: nextEmail, password: PASSWORD })).status,
    200,
  );
  const session = await request('GET', '/auth/session');
  assert.equal(session.headers.get('cache-control'), 'no-store');
  assert.equal((await mutate('POST', '/auth/logout')).status, 204);
  assert.equal((await request('GET', '/auth/session')).status, 401);
  const probe = `sensitive-log-probe-${randomUUID()}`;
  await fetch(`${base}/api/v1/health/live?token=${probe}`);
  const log = execFileSync(
    'docker',
    [
      'compose',
      '-p',
      project,
      '--env-file',
      '.test-runtime/stage2.env',
      '-f',
      'docker-compose.yml',
      '-f',
      'docker-compose.production.yml',
      'logs',
      '--no-color',
      '--tail',
      '300',
      'frontend',
      'backend',
    ],
    { encoding: 'utf8' },
  );
  assert.ok(!log.includes(probe), 'Nginx/backend logs must omit query secrets');
  assert.ok(!log.includes(PASSWORD));
  assert.ok(!log.includes(recovery));
  await writeFile(
    '.test-runtime/identity-browser-fixture.json',
    JSON.stringify({ email: nextEmail, id, app: base }, null, 2),
    { mode: 0o600 },
  );
  console.log(
    'PASS real Nginx identity flow: CSRF, transport-aware session cookie, server sessions, profile whitelist, trusted IP, SMTP email change, password recovery/reuse, password change, logout and secret-free logs.',
  );
  console.log(
    'Browser-only test fixture saved privately; no real or privileged account was created.',
  );
} finally {
  await db.end();
}
