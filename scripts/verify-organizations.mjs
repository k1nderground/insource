import { testPlan } from './test-billing-fixtures.mjs';
import assert from 'node:assert/strict';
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
assert.ok(process.env.MYSQL_DATABASE?.endsWith('_test'), 'Only *_test database');
assert.ok(['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST), 'Only local test database');
assert.equal(process.env.COMPOSE_SMTP_HOST || 'mailpit', 'mailpit', 'Only local SMTP sink');
const base = process.env.AUTH_PRODUCTION_APP_URL;
assert.equal(new URL(base).hostname, 'localhost');
const config = parseConfig(process.env),
  db = createDatabase(config),
  redis = createRedis(config, createLogger({ ...config, LOG_LEVEL: 'silent' }));
const auth = new AuthService(config, db, redis, new UsersService(db));
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
const email = `e2e-director-${randomUUID()}@identity.test`;
const reference = randomUUID();
// Isolated in-process provider fixture; no HTTP endpoint or production simulation.
let fixturePlan;
const runtime = createOrganizationRuntime(db, auth, {
  verify: async (value) => {
    assert.equal(value, reference);
    return {
      confirmationId: reference,
      directorEmail: email,
      organizationName: 'E2E InSource Organization',
      employeeLimit: 2,
      tariffVersionId: (fixturePlan ??= await testPlan(db, 2)).versionId,
    };
  },
});
class Browser {
  jar = {};
  async request(method, path, body, extra = {}) {
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        Origin: base,
        Cookie: Object.entries(this.jar)
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...extra,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    await delay(150); // Respect the unchanged Nginx 10 requests/second policy.
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';')[0],
        at = pair.indexOf('=');
      if (pair.slice(at + 1)) this.jar[pair.slice(0, at)] = pair.slice(at + 1);
      else delete this.jar[pair.slice(0, at)];
    }
    return response;
  }
  async mutate(method, path, body) {
    const c = await this.request('GET', '/auth/csrf');
    assert.equal(c.status, 200);
    return this.request(method, path, body, { 'X-CSRF-Token': (await c.json()).csrfToken });
  }
  async login(address) {
    const r = await this.mutate('POST', '/auth/login', { email: address, password: PASSWORD });
    assert.equal(r.status, 200, await r.text());
  }
}
async function mailToken(address, page) {
  for (let i = 0; i < 150; i++) {
    const inbox = await fetch(
      `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/messages`,
    ).then((r) => r.json());
    for (const m of inbox.messages || [])
      if (m.To?.some((t) => t.Address === address)) {
        const full = await fetch(
          `http://127.0.0.1:${process.env.MAILPIT_PUBLISHED_PORT}/api/v1/message/${m.ID}`,
        ).then((r) => r.json());
        const token = new RegExp(`/${page}#token=([A-Za-z0-9_-]{43})`).exec(full.Text)?.[1];
        if (token) return token;
      }
    await delay(200);
  }
  throw new Error('SMTP delivery timeout');
}
try {
  await redis.connect();
  await auth.initialize();
  const organization = await runtime.organizations.createAfterPayment(reference);
  const director = new Browser();
  assert.equal(
    (
      await director.mutate('POST', '/auth/activation', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        token: await mailToken(email, 'activate'),
        password: PASSWORD,
        firstName: 'E2E Director',
      })
    ).status,
    204,
  );
  await director.login(email);
  const detail = await director.request('GET', `/organizations/${organization.id}`);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).organization.employeeLimit, 2);
  assert.equal(
    (
      await director.mutate('PATCH', `/organizations/${organization.id}`, {
        name: 'E2E Verified Organization',
      })
    ).status,
    204,
  );
  assert.equal(
    (
      await director.mutate('PUT', `/organizations/${organization.id}/settings`, {
        clientConnectionMode: 'AUTO',
        clientRegistrationEnabled: true,
        timezone: 'UTC',
      })
    ).status,
    204,
  );
  const code = (
    await (await director.mutate('POST', `/organizations/${organization.id}/code`)).json()
  ).code;
  const seats = (await (await director.request('GET', `/employees/${organization.id}`)).json())
    .employees;
  assert.equal(seats.length, 2);
  const invitation = (
    await (
      await director.mutate('POST', `/employees/${organization.id}/${seats[0].id}/invitation`)
    ).json()
  ).url;
  const token = new URLSearchParams(new URL(invitation).hash.slice(1)).get('token');
  const staffEmail = `e2e-staff-${randomUUID()}@identity.test`,
    staff = new Browser();
  assert.equal(
    (
      await staff.mutate('POST', '/employees/claim', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        token,
        email: staffEmail,
      })
    ).status,
    202,
  );
  assert.equal(
    (
      await staff.mutate('POST', '/auth/activation', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        token: await mailToken(staffEmail, 'activate'),
        password: PASSWORD,
        firstName: 'E2E Employee',
      })
    ).status,
    204,
  );
  await staff.login(staffEmail);
  assert.equal((await staff.request('GET', `/organizations/${organization.id}`)).status, 200);
  assert.equal(
    (await staff.mutate('PATCH', `/organizations/${organization.id}`, { name: 'forbidden' }))
      .status,
    403,
  );
  assert.equal(
    (await director.mutate('POST', `/categories/${organization.id}`, { name: 'Technical support' }))
      .status,
    201,
  );
  const cats = (await (await director.request('GET', `/categories/${organization.id}`)).json())
    .categories;
  assert.equal(
    (
      await director.mutate('PUT', `/employees/${organization.id}/${seats[0].id}/categories`, {
        categoryIds: [cats[0].id],
        recommendedIds: [cats[0].id],
      })
    ).status,
    204,
  );
  assert.equal(
    (
      await director.mutate('PATCH', `/employees/${organization.id}/${seats[0].id}`, {
        active: false,
      })
    ).status,
    204,
  );
  assert.equal((await staff.request('GET', `/organizations/${organization.id}`)).status, 404);
  assert.equal(
    (
      await director.mutate('PATCH', `/employees/${organization.id}/${seats[0].id}`, {
        active: true,
      })
    ).status,
    204,
  );
  const clientEmail = `e2e-client-${randomUUID()}@identity.test`,
    client = new Browser();
  assert.equal(
    (
      await client.mutate('POST', '/clients/register', {
        legalAcceptance: {
          version: '1.0',
          personalDataConsent: true,
          termsAccepted: true,
          privacyAcknowledged: true,
        },
        code,
        email: clientEmail,
        password: PASSWORD,
        firstName: 'E2E',
        lastName: 'Client',
        companyName: 'Client Company',
      })
    ).status,
    202,
  );
  assert.equal(
    (
      await client.mutate('POST', '/auth/email/verify', {
        token: await mailToken(clientEmail, 'verify-email'),
      })
    ).status,
    204,
  );
  await client.login(clientEmail);
  assert.equal((await client.request('GET', `/organizations/${organization.id}`)).status, 200);
  assert.equal((await client.request('GET', `/employees/${organization.id}`)).status, 403);
  assert.equal((await client.request('GET', `/organizations/${randomUUID()}`)).status, 404);
  for (const path of [
    '/register-client',
    '/join-employee',
    '/organizations',
    `/organizations/${organization.id}`,
  ]) {
    const r = await fetch(`${base}${path}`);
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes('<div id="root">'));
  }
  await writeFile(
    '.test-runtime/stage3-browser-fixture.json',
    JSON.stringify(
      { base, organizationId: organization.id, directorEmail: email, staffEmail, clientEmail },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  for (const browser of [director, staff, client])
    assert.equal((await browser.mutate('POST', '/auth/logout')).status, 204);
  console.log(
    'PASS real Nginx organization flow: trusted internal provisioning, SMTP activation, profile/settings/code, employee claim/activation/deactivation, categories, verified client registration, tenant isolation, SPA and logout',
  );
} finally {
  redis.disconnect();
  await db.close();
}
