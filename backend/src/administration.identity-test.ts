import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { testSubscription } from '../../scripts/test-billing-fixtures.mjs';

import type { Role } from '@insource/shared';
import { buildApp } from './app.js';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createLogger } from './logging.js';
import { AuthService } from './modules/auth/index.js';
import { UsersService } from './modules/users/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { createRedis } from './redis.js';

if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const storage = mkdtempSync(join(tmpdir(), 'insource-admin-test-'));
const config = parseConfig({ ...process.env, STORAGE_ROOT: storage });
if (
  !config.MYSQL_DATABASE.endsWith('_test') ||
  ![config.MYSQL_HOST, config.SMTP_HOST, new URL(config.REDIS_URL).hostname].every(
    (host) => host === 'localhost' || host === '127.0.0.1',
  )
)
  throw new Error('Only local isolated services may be used');
const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });
const db = createDatabase(config);
const redis = createRedis(config, logger);
const auth = new AuthService(config, db, redis, new UsersService(db));
const password = randomUUID() + '!Secret1';
const reason = 'Isolated administrative verification';
let app: FastifyInstance;
let hash: string;
let nextIp = 1;

beforeAll(async () => {
  await redis.connect();
  await migrate(db);
  await auth.initialize();
  hash = await auth.passwords.hash(password);
  app = await buildApp(
    config,
    logger,
    { mysql: () => db.ping(), redis: () => redis.ping() },
    auth,
    createOrganizationRuntime(db, auth),
  );
});

afterAll(async () => {
  await app?.close();
  redis.disconnect();
  await db.close();
  await rm(storage, { recursive: true, force: true });
});

function browser() {
  const cookies: Record<string, string> = {};
  const remoteAddress = '127.4.0.' + nextIp++;
  async function send(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    path: string,
    payload?: object,
    token?: string,
  ) {
    const response = await app.inject({
      method,
      url: '/api/v1' + path,
      remoteAddress,
      cookies,
      payload,
      headers: { origin: config.CORS_ORIGINS[0], ...(token ? { 'x-csrf-token': token } : {}) },
    });
    for (const cookie of response.cookies) {
      if (cookie.value) cookies[cookie.name] = cookie.value;
      else delete cookies[cookie.name];
    }
    return response;
  }
  return {
    send,
    get: (path: string) => send('GET', path),
    async write(path: string, payload: object, method: 'POST' | 'PATCH' | 'PUT' = 'POST') {
      const csrf = await send('GET', '/auth/csrf');
      return send(method, path, payload, csrf.json().csrfToken);
    },
  };
}

async function principal(role: Role) {
  const id = randomUUID();
  const email = id + '@administration.test';
  await db.pool.execute(
    "INSERT INTO users(public_id,role,email,email_normalized,password_hash,status,email_verified_at) VALUES (?,?,?,?,?,'ACTIVE',UTC_TIMESTAMP(3))",
    [id, role, email, email, hash],
  );
  const session = browser();
  expect((await session.write('/auth/login', { email, password })).statusCode).toBe(200);
  return { id, email, ...session };
}

it('keeps global directories private and exposes finance only to administrators', async () => {
  const staff = await principal('PLATFORM_SUPPORT');
  const customer = await principal('CLIENT');
  const admin = await principal('PLATFORM_ADMIN');
  expect((await browser().get('/admin/dashboard')).statusCode).toBe(401);
  expect((await customer.get('/admin/dashboard')).statusCode).toBe(403);
  const dashboard = await staff.get('/admin/dashboard');
  expect(dashboard.statusCode).toBe(200);
  expect(dashboard.json()).not.toHaveProperty('financial');
  expect((await staff.get('/admin/finance')).statusCode).toBe(403);
  expect((await admin.get('/admin/finance?pageSize=1')).statusCode).toBe(200);
  expect((await admin.get('/admin/dashboard?from=2026-01-03&to=2026-01-02')).statusCode).toBe(400);
  const userSearch = await staff.get('/admin/users?search=' + encodeURIComponent(customer.email));
  expect(userSearch.json().items).toEqual([expect.objectContaining({ id: customer.id })]);
  expect(userSearch.body).not.toContain(hash);
});

it('applies CSRF, preserves administrators and revokes sessions on account block', async () => {
  const admin = await principal('PLATFORM_ADMIN');
  const staff = await principal('PLATFORM_SUPPORT');
  const target = await principal('CLIENT');
  const action = { operation: 'BLOCK', reason };
  const path = '/admin/users/' + target.id + '/actions';
  expect((await admin.send('POST', path, action)).statusCode).toBe(403);
  expect((await staff.write(path, action)).statusCode).toBe(403);
  expect((await admin.write('/admin/users/' + admin.id + '/actions', action)).statusCode).toBe(409);
  expect((await admin.write(path, action)).statusCode).toBe(204);
  expect((await target.get('/auth/session')).statusCode).toBe(401);
  expect(
    (await target.write('/auth/login', { email: target.email, password })).json().user.readOnly,
  ).toBe(true);
  expect((await admin.get('/admin/users/' + target.id)).statusCode).toBe(400);
  const detail = await admin.get(
    '/admin/users/' + target.id + '?platformReason=' + encodeURIComponent(reason),
  );
  expect(detail.statusCode).toBe(200);
  expect(detail.body).toContain('BLOCKED');
});

it('requires a current revision when modifying a category template', async () => {
  const admin = await principal('PLATFORM_ADMIN');
  const template = { name: 'Isolated ' + randomUUID(), active: false, reason };
  expect((await admin.write('/admin/category-templates', template)).statusCode).toBe(204);
  const directory = await admin.get('/admin/category-templates');
  const created = directory
    .json()
    .items.find((item: { name: string }) => item.name === template.name);
  const path = '/admin/category-templates/' + created.id;
  const update = { ...template, revision: created.revision };
  expect((await admin.write(path, update, 'PATCH')).statusCode).toBe(204);
  expect((await admin.write(path, update, 'PATCH')).statusCode).toBe(409);
});

it.runIf(!!process.env.ADMIN_BROWSER_URL)(
  'renders administration through Nginx on desktop and mobile with real sessions',
  async () => {
    const base = new URL(process.env.ADMIN_BROWSER_URL!);
    if (!['localhost', '127.0.0.1'].includes(base.hostname) || base.port !== '8082')
      throw new Error('Browser tests require the isolated Nginx test port');
    const admin = await principal('PLATFORM_ADMIN');
    const staff = await principal('PLATFORM_SUPPORT');
    const customer = await principal('CLIENT');
    const display = '<img src=x onerror=alert(1)>';
    await db.pool.execute('UPDATE users SET first_name=? WHERE public_id=?', [
      display,
      customer.id,
    ]);
    const { chromium, expect: browserExpect } = await import('@playwright/test');
    const { signIn } = await import('../../scripts/e2e/helpers.mjs');
    const chrome = await chromium.launch({ channel: 'chrome' });
    try {
      for (const [user, width] of [
        [admin, 1440],
        [staff, 390],
      ] as const) {
        const page = await chrome.newPage({ viewport: { width, height: 900 } });
        const errors: string[] = [];
        page.on('pageerror', (err) => errors.push(err.message));
        await signIn(page, base.origin, user.email, password, '/admin', /\/admin$/);
        const nav = page.getByRole('navigation', { name: 'Разделы административной панели' });
        await browserExpect(
          page.getByRole('heading', { name: 'Пользователи по ролям' }),
        ).toBeVisible();
        const capture = async (section: string) => {
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
          await page.screenshot({
            path: '.test-runtime/stage9-admin-' + section + '-' + width + '.png',
          });
        };
        await capture('overview');
        const finance = nav.getByRole('link', { name: 'Финансы', exact: true });
        if (width === 1440) {
          await finance.click();
          await browserExpect(
            page.getByText('Рабочая платёжная интеграция отключена.', { exact: false }),
          ).toBeVisible();
          await browserExpect(page.getByText('Загружаем список…')).toHaveCount(0);
          await browserExpect(page.getByRole('alert')).toHaveCount(0);
          await capture('finance');
          await nav.getByRole('link', { name: 'Пользователи', exact: true }).click();
          await page.getByRole('searchbox').fill(customer.email);
          await page.getByRole('button', { name: 'Применить фильтры' }).click();
          const account = page.getByRole('row').filter({ hasText: customer.email });
          await browserExpect(account.getByText(display, { exact: true })).toBeVisible();
          await browserExpect(account.locator('img')).toHaveCount(0);
          await account.getByRole('button', { name: 'Действия с записью', exact: true }).click();
          await page.getByRole('menuitem', { name: 'Просмотреть', exact: true }).click();
          await page.getByLabel('Основание просмотра').fill(reason);
          await page.getByRole('button', { name: 'Открыть карточку' }).click();
          await page.getByRole('button', { name: 'Действия с записью', exact: true }).click();
          await page.getByLabel('Операция').selectOption('BLOCK');
          await page.getByLabel('Основание', { exact: true }).fill(reason);
          await page.getByRole('button', { name: 'Подтвердить действие' }).click();
          await page
            .getByRole('dialog', { name: 'Заблокировать?', exact: true })
            .getByRole('button', { name: 'Подтвердить', exact: true })
            .click();
          await browserExpect(page.getByText('Действие выполнено')).toBeVisible();
          await nav.getByRole('link', { name: 'Журнал действий' }).click();
          await browserExpect(
            page.getByText('admin.user.block', { exact: true }).first(),
          ).toBeVisible();
        } else {
          await browserExpect(finance).toHaveCount(0);
          const denied = await page.request.get(new URL('/api/v1/admin/finance', base).href);
          expect(denied.status()).toBe(403);
        }
        await nav.getByRole('link', { name: 'Организации', exact: true }).click();
        await browserExpect(page.getByText('Загружаем список…')).toHaveCount(0);
        await browserExpect(page.getByRole('alert')).toHaveCount(0);
        await capture('organizations');
        await nav.getByRole('link', { name: 'Настройки', exact: true }).click();
        await browserExpect(
          page.getByRole('heading', { name: 'Безопасность', exact: true }),
        ).toBeVisible();
        if (width === 390)
          await browserExpect(page.getByRole('button', { name: 'Сохранить' })).toHaveCount(0);
        await capture('settings');
        expect(errors).toEqual([]);
        await page.close();
      }
    } finally {
      await chrome.close();
    }
  },
  150000,
);

it.each(['resume-pause-first', 'restore-first'])(
  'archives and restores an organization without counting intersecting freeze intervals twice (%s)',
  async (order) => {
    const admin = await principal('PLATFORM_ADMIN');
    const director = await principal('ORG_DIRECTOR');
    const client = await principal('CLIENT');
    const support = await principal('PLATFORM_SUPPORT');
    const org = randomUUID();
    const [organization] = await db.pool.execute<ResultSetHeader>(
      "INSERT INTO organizations(public_id,name,status,director_user_id) SELECT ?,?,'ACTIVE',id FROM users WHERE public_id=?",
      [org, 'Isolated organization ' + org, director.id],
    );
    const orgId = String(organization.insertId);
    await db.pool.execute('INSERT INTO organization_settings(organization_id) VALUES (?)', [orgId]);
    await db.pool.execute(
      "INSERT INTO organization_clients(organization_id,client_user_id,connection_status) SELECT ?,id,'CONNECTED' FROM users WHERE public_id=?",
      [orgId, client.id],
    );
    const ticket = randomUUID();
    await db.pool.execute(
      "INSERT INTO tickets(public_id,organization_id,client_user_id,title,description,ticket_type) SELECT ?,?,id,'Archive test','Test description','ORGANIZATION' FROM users WHERE public_id=?",
      [ticket, orgId, client.id],
    );
    await testSubscription(db, orgId, 3);
    const getPeriod = async () => {
      const [[row]] = await db.pool.execute<RowDataPacket[]>(
        'SELECT status,paused_at,ends_at,remaining_seconds FROM subscriptions WHERE organization_id=? AND is_current=1',
        [orgId],
      );
      return row!;
    };
    const original = await getPeriod();
    const actions = '/admin/organizations/' + org + '/actions';
    expect((await support.write(actions, { operation: 'ARCHIVE', reason })).statusCode).toBe(403);
    const pauseUrl = '/subscriptions/admin/pauses';
    const pause = await admin.write(pauseUrl, {
      scope: 'SELECTED_ORGANIZATIONS',
      organizationIds: [org],
      reason,
    });
    expect(pause.statusCode, pause.body).toBe(200);
    const resume = () => admin.write(pauseUrl + '/' + pause.json().id + '/resume', { reason });
    const archive = () => admin.write(actions, { operation: 'ARCHIVE', reason });
    const restore = () => admin.write(actions, { operation: 'RESTORE', reason });
    const archived = await archive();
    expect(archived.statusCode, archived.body).toBe(204);
    expect((await archive()).statusCode).toBe(204);
    const frozen = await getPeriod();
    expect(frozen.status).toBe('PAUSED');
    expect((await director.get('/auth/session')).json().user.readOnly).toBe(true);
    expect((await client.get('/tickets/' + ticket)).statusCode).toBe(404);
    const [[closed]] = await db.pool.execute<RowDataPacket[]>(
      'SELECT status,closed_reason FROM tickets WHERE public_id=?',
      [ticket],
    );
    expect(closed).toMatchObject({ status: 'CLOSED', closed_reason: 'ORGANIZATION_ARCHIVED' });
    if (order === 'resume-pause-first') {
      expect((await resume()).statusCode).toBe(204);
      expect((await getPeriod()).status).toBe('PAUSED');
      expect((await restore()).statusCode).toBe(204);
    } else {
      expect((await restore()).statusCode).toBe(204);
      expect((await getPeriod()).status).toBe('PAUSED');
      expect((await resume()).statusCode).toBe(204);
    }
    const restored = await getPeriod();
    expect(restored.status).toBe('ACTIVE');
    expect(restored.ends_at.getTime()).toBeGreaterThan(original.ends_at.getTime());
    expect(restored.remaining_seconds).toBeNull();
    expect((await director.get('/auth/session')).json().user.readOnly).toBe(false);
    expect((await client.get('/tickets/' + ticket)).json().ticket.status).toBe('CLOSED');
    const detail = await admin.get(
      '/admin/organizations/' + org + '?platformReason=' + encodeURIComponent(reason),
    );
    expect(detail.json().archive).toEqual([
      expect.objectContaining({ action: 'RESTORED' }),
      expect.objectContaining({ action: 'ARCHIVED' }),
    ]);
    const [notices] = await db.pool.execute<RowDataPacket[]>(
      "SELECT public_id FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.organizationId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.kind'))='organization.archive'",
      [orgId],
    );
    expect(notices).toHaveLength(4);
  },
);

it('applies audited platform policies at runtime and rejects relaxation, stale revisions and Support writes', async () => {
  const admin = await principal('PLATFORM_ADMIN');
  const staff = await principal('PLATFORM_SUPPORT');
  const target = await principal('CLIENT');
  const key = 'minimum_password_length';
  const base = '/admin/settings/policies/';
  const read = async () => (await admin.get('/admin/settings')).json().policies[key];
  const initial = await read();
  const update = (value: number, revision: number) => ({ value, revision, reason });
  expect((await staff.write(base + key, update(20, initial.revision), 'PATCH')).statusCode).toBe(
    403,
  );
  expect((await admin.write(base + 'unexpected', update(20, 1), 'PATCH')).statusCode).toBe(400);
  expect((await admin.write(base + key, update(9, initial.revision), 'PATCH')).statusCode).toBe(
    400,
  );
  const updated = await admin.write(base + key, update(64, initial.revision), 'PATCH');
  expect(updated.statusCode, updated.body).toBe(204);
  try {
    expect((await admin.write(base + key, update(42, initial.revision), 'PATCH')).statusCode).toBe(
      409,
    );
    const rejected = await target.write('/users/me/password', {
      currentPassword: password,
      newPassword: 'new isolated password',
    });
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(rejected.json().error.code).toBe('PASSWORD_POLICY');
    const audit = await admin.get('/admin/audit?action=admin.settings.minimum_password_length');
    const entry = await admin.get('/admin/audit/' + audit.json().items[0].id);
    expect(entry.json().after).toBe('64');
  } finally {
    const current = await read();
    expect(
      (await admin.write(base + key, update(initial.value, current.revision), 'PATCH')).statusCode,
    ).toBe(204);
  }
});

it('publishes the current validated logo and contact without permitting arbitrary SMTP senders', async () => {
  const admin = await principal('PLATFORM_ADMIN');
  const get = async () => (await admin.get('/admin/settings')).json();
  const previous = await get();
  const path = '/admin/settings/logo';
  const base64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2cAAAAASUVORK5CYII=';
  const mime = 'image/png';
  expect(
    (
      await admin.write(
        path,
        {
          image: { mime, base64: Buffer.from('fake image').toString('base64') },
          reason,
          revision: previous.logoRevision,
        },
        'PUT',
      )
    ).statusCode,
  ).toBe(415);
  expect(
    (
      await admin.write(
        '/admin/settings/general/system_email',
        {
          value: 'unverified-sender@example.test',
          reason,
          revision: previous.systemEmail.revision,
        },
        'PATCH',
      )
    ).statusCode,
  ).toBe(400);
  const contact = '/admin/settings/general/platform_contact_email';
  const contactEmail = randomUUID() + '@administration.test';
  const logo = await admin.write(
    path,
    { image: { mime, base64 }, reason, revision: previous.logoRevision },
    'PUT',
  );
  expect(logo.statusCode, logo.body).toBe(204);
  try {
    expect(
      (
        await admin.write(
          contact,
          { value: contactEmail, reason, revision: previous.contact.revision },
          'PATCH',
        )
      ).statusCode,
    ).toBe(204);
    const brand = (await browser().get('/admin/branding')).json();
    expect(brand).toMatchObject({
      contactEmail,
      logoUrl: expect.stringMatching(/^\/api\/v1\/admin\/branding\/logo/),
    });
    const asset = await browser().get(brand.logoUrl.replace('/api/v1', ''));
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toBe(mime);
    expect(asset.rawPayload.toString('base64')).toBe(base64);
    expect(brand).not.toHaveProperty('key');
  } finally {
    const current = await get();
    expect(
      (await admin.write(path, { image: null, reason, revision: current.logoRevision }, 'PUT'))
        .statusCode,
    ).toBe(204);
    expect(
      (
        await admin.write(
          contact,
          { value: previous.contact.value, reason, revision: current.contact.revision },
          'PATCH',
        )
      ).statusCode,
    ).toBe(204);
  }
  expect((await browser().get('/admin/branding/logo')).statusCode).toBe(404);
});
