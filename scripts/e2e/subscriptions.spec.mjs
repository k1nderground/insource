import { waitForApplication, signIn } from './helpers.mjs';
import { submitMutation } from './helpers.mjs';
import { test, expect } from '@playwright/test';
import { loadEnvFile } from 'node:process';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
loadEnvFile('.test-runtime/stage2.env');
if (!process.env.MYSQL_DATABASE?.endsWith('_test')) throw new Error('Isolated test DB required');
const fixture = JSON.parse(await readFile('.test-runtime/stage7-billing-fixture.json', 'utf8'));
if (
  fixture.base !== process.env.AUTH_PRODUCTION_APP_URL ||
  new URL(fixture.base).hostname !== 'localhost'
)
  throw new Error('Only matching local test deployment');
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
test.beforeAll(() => waitForApplication(fixture.base));
const login = (page, email) => signIn(page, fixture.base, email, PASSWORD);
async function submit(page, button, path, status = 200) {
  return submitMutation(page, button, (url) => url.endsWith(path), status);
}
test('real browser: tariff publishing, immutable subscription conditions, director change request and responsive safe UI', async ({
  browser,
}) => {
  test.setTimeout(240000);
  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 1000 } }),
    directorContext = await browser.newContext({ viewport: { width: 1280, height: 1000 } }),
    catalogContext = await browser.newContext(),
    page = await adminContext.newPage(),
    director = await directorContext.newPage(),
    catalog = await catalogContext.newPage();
  const errors = [];
  let pauseId;
  async function requestWithRateLimit(request) {
    for (let attempt = 0; ; attempt++) {
      const response = await request();
      if (response.status() !== 429 || attempt >= 1) return response;
      const retryAfter = Number(response.headers()['retry-after']);
      await new Promise((resolve) =>
        setTimeout(resolve, (retryAfter > 0 ? Math.min(retryAfter, 60) : 60) * 1000 + 300),
      );
    }
  }
  async function billingAdmin(path, body) {
    return requestWithRateLimit(async () => {
      const csrf = await page.request.get(fixture.base + '/api/v1/auth/csrf');
      if (csrf.status() === 429) return csrf;
      expect(csrf.status()).toBe(200);
      return page.request.post(fixture.base + '/api/v1/subscriptions/admin/pauses' + path, {
        headers: { origin: fixture.base, 'x-csrf-token': (await csrf.json()).csrfToken },
        data: body,
      });
    });
  }
  for (const p of [page, director, catalog]) p.on('pageerror', (e) => errors.push(e.message));
  try {
    await login(page, fixture.adminEmail);
    await page.goto(fixture.base + '/billing/admin');
    await page.getByRole('link', { name: 'Создать тариф', exact: true }).click();
    const form = page.locator('.editor-screen form'),
      name = 'UI <img src=x onerror="window.__billingXss=1"> ' + randomUUID().slice(0, 8);
    await expect(form.locator('input[name=code]')).toHaveCount(0);
    await form.getByLabel('Название', { exact: true }).fill(name);
    await form.getByLabel('Стоимость RUB', { exact: true }).fill('55.55');
    await form.getByLabel('Лимит сотрудников', { exact: true }).fill('3');
    await form.getByLabel('Основание', { exact: true }).fill('Isolated browser tariff publication');
    await submit(
      page,
      form.getByRole('button', { name: 'Сохранить тариф', exact: true }),
      '/api/v1/tariffs/',
      201,
    );
    const card = page
      .locator('article')
      .filter({ has: page.getByRole('heading', { name, exact: true }) })
      .first();
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: /Действия с тарифом/ }).click();
    await page.getByRole('menuitem', { name: 'Состояние тарифа', exact: true }).click();
    const stateForm = page.getByRole('dialog', { name: 'Состояние тарифа', exact: true });
    await stateForm
      .getByRole('combobox', { name: 'Состояние', exact: true })
      .selectOption('PUBLISHED');
    await stateForm
      .getByLabel('Основание', { exact: true })
      .fill('Isolated browser catalogue publication');
    await submitMutation(
      page,
      stateForm.getByRole('button', { name: 'Применить состояние', exact: true }),
      (url) => url.endsWith('/state'),
    );
    await expect(card.getByText('Опубликован', { exact: true })).toBeVisible({ timeout: 65000 });
    await expect(card.locator('img')).toHaveCount(0);
    expect(await page.evaluate(() => window.__billingXss)).toBeUndefined();
    await catalog.goto(fixture.base + '/tariffs');
    await expect(catalog.getByRole('heading', { name, exact: true })).toBeVisible();
    await expect(
      catalog
        .locator('article')
        .filter({ has: catalog.getByRole('heading', { name, exact: true }) })
        .getByText(/55\.55 RUB/),
    ).toBeVisible();
    expect(await catalog.evaluate(() => window.__billingXss)).toBeUndefined();
    await login(director, fixture.directorEmail);
    await director.goto(
      fixture.base + '/organizations/' + fixture.organizationId + '/subscription',
    );
    await expect(
      director.getByRole('heading', { name: 'Подписка организации', exact: true }),
    ).toBeVisible();
    await expect(director.locator('article.billing-card').getByText(/123\.45 RUB/)).toBeVisible();
    const subscriptionUrl =
      fixture.base + '/organizations/' + fixture.organizationId + '/subscription';
    const current = await requestWithRateLimit(() =>
      director.request.get(
        fixture.base + '/api/v1/subscriptions/organizations/' + fixture.organizationId,
      ),
    );
    expect(current.status()).toBe(200);
    if (!(await current.json()).paused) {
      const created = await billingAdmin('', {
        scope: 'SELECTED_ORGANIZATIONS',
        organizationIds: [fixture.organizationId],
        reason: 'Isolated browser pause',
      });
      expect(created.status()).toBe(200);
      pauseId = (await created.json()).id;
      await director.goto(subscriptionUrl);
      await director.reload();
    }
    await expect(director.getByText(/отсчёт приостановлен/).first()).toBeVisible({
      timeout: 65000,
    });
    await director.getByRole('button', { name: 'Запросить смену тарифа', exact: true }).click();
    await director
      .getByRole('combobox', { name: 'Новый тариф', exact: true })
      .selectOption(fixture.yearVersionId);
    await submit(
      director,
      director.getByRole('button', { name: 'Запланировать смену', exact: true }),
      `/api/v1/subscriptions/organizations/${fixture.organizationId}/change`,
    );
    await expect(director.getByText(/ожидает подтверждения оплаты/)).toBeVisible();
    await expect(director.locator('article.billing-card').getByText(/123\.45 RUB/)).toBeVisible();
    await director.getByRole('button', { name: 'Запросить смену тарифа', exact: true }).click();
    await submit(
      director,
      director.getByRole('button', { name: 'Отменить запрос', exact: true }),
      `/api/v1/subscriptions/organizations/${fixture.organizationId}/change/cancel`,
      204,
    );
    await expect(
      director.getByRole('button', { name: 'Запланировать смену', exact: true }),
    ).toBeEnabled();
    await page.screenshot({
      path: '.test-runtime/stage7-billing-admin-desktop.png',
      fullPage: true,
    });
    await director.setViewportSize({ width: 375, height: 900 });
    expect(await director.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    await director.screenshot({
      path: '.test-runtime/stage7-billing-director-mobile.png',
      fullPage: true,
    });
    await director.goto(fixture.base + '/organizations/' + fixture.organizationId);
    await expect(
      director.getByText(
        'Директор в лимит сотрудников не входит. Актуальные ограничения и свободные места — в разделе «Тариф и подписка».',
        { exact: true },
      ),
    ).toBeVisible();
    await director.getByRole('link', { name: 'Тариф и подписка', exact: true }).click();
    await director.reload();
    await expect(director.locator('article.billing-card').getByText(/123\.45 RUB/)).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    if (pauseId) {
      const result = await billingAdmin('/' + pauseId + '/resume', {
        reason: 'Isolated browser cleanup',
      });
      expect(result.status()).toBe(204);
    }
    await adminContext.close();
    await directorContext.close();
    await catalogContext.close();
  }
});
