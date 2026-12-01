import { waitForApplication } from './helpers.mjs';
import { submitChat, submitMutation } from './helpers.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
loadEnvFile('.test-runtime/stage2.env');
if (!process.env.MYSQL_DATABASE?.endsWith('_test'))
  throw new Error('Dedicated test environment required');
const fixture = JSON.parse(
  await readFile('.test-runtime/stage6-notifications-fixture.json', 'utf8'),
);
if (
  fixture.base !== process.env.AUTH_PRODUCTION_APP_URL ||
  new URL(fixture.base).hostname !== 'localhost'
)
  throw new Error('Only isolated localhost stand');
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
test.beforeAll(() => waitForApplication(fixture.base));
async function login(page, email) {
  await page.goto(fixture.base + '/login');
  await page.getByRole('textbox', { name: 'Электронная почта', exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(/\/profile$/);
}
test('notification center: private realtime, unread counter, read/hide/all, safe links, offline recovery and mobile', async ({
  browser,
}) => {
  const client = await browser.newContext({ viewport: { width: 1280, height: 1000 } }),
    staff = await browser.newContext(),
    page = await client.newPage(),
    employee = await staff.newPage();
  let received = false;
  page.on('websocket', (socket) =>
    socket.on('framereceived', (frame) => {
      if (String(frame.payload).includes('notifications:changed')) received = true;
    }),
  );
  try {
    await login(page, fixture.clientEmail);
    await page.getByRole('link', { name: /^Уведомления,/ }).click();
    await expect(page.getByRole('heading', { name: 'Уведомления', exact: true })).toBeVisible();
    const badge = page.locator('.notification-count');
    await expect(badge).not.toHaveText('…');
    const before = Number(await badge.innerText());
    const known = new Set(
      await page
        .locator('article[data-notification-id]')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-notification-id'))),
    );
    await login(employee, fixture.employeeEmail);
    await employee.goto(
      `${fixture.base}/tickets/${fixture.ticketId}?organizationId=${fixture.organizationId}`,
    );
    const chat = employee.getByRole('region', { name: 'Переписка тикета' });
    const text =
      'Notification ' + randomUUID() + ' <img src=x onerror="window.__notificationXss=1">';
    await chat.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(text);
    received = false;
    await submitChat(employee, chat, text);
    await expect(badge).toHaveText(String(before + 1), { timeout: 15000 });
    await expect.poll(() => received).toBe(true);
    let id;
    await expect
      .poll(
        async () => {
          for (const row of await page.locator('article.notification-unread').all()) {
            const candidate = await row.getAttribute('data-notification-id');
            if (
              candidate &&
              !known.has(candidate) &&
              (await row
                .getByRole('link', { name: 'Открыть связанный объект', exact: true })
                .getAttribute('href')) ===
                '/tickets/' + fixture.ticketId &&
              (await row.innerText().then((text) => text.includes('Новое сообщение')))
            ) {
              id = candidate;
              return true;
            }
          }
          return false;
        },
        { timeout: 20000 },
      )
      .toBe(true);
    const own = () => page.locator(`[data-notification-id="${id}"]`);
    await expect(page.locator('img')).toHaveCount(0);
    expect(await page.evaluate(() => window.__notificationXss)).toBeUndefined();
    await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    const beforeRead = Number(await badge.innerText());
    await submitMutation(
      page,
      own().getByRole('button', { name: 'Прочитано', exact: true }),
      (url) => url.endsWith(`/notifications/${id}/read`),
      204,
    );
    await expect(badge).toHaveText(String(beforeRead - 1));
    await expect(own()).toHaveClass('notification-read');
    await own().getByRole('link', { name: 'Открыть связанный объект', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/tickets/' + fixture.ticketId + '$'));
    await page.getByRole('link', { name: /^Уведомления,/ }).click();
    await expect(own()).toBeVisible();
    await submitMutation(
      page,
      own().getByRole('button', { name: 'Удалить', exact: true }),
      (url) => url.endsWith(`/notifications/${id}/hide`),
      204,
    );
    await expect(own()).toHaveCount(0);
    await submitMutation(
      page,
      page.getByRole('button', { name: 'Отметить все прочитанными', exact: true }),
      (url) => url.endsWith('/notifications/read-all'),
      204,
    );
    await expect(badge).toHaveText('0');
    await client.setOffline(true);
    const offline = 'Saved while notifications offline ' + randomUUID();
    await chat.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(offline);
    await submitChat(employee, chat, offline);
    await client.setOffline(false);
    await expect(badge).toHaveText('1', { timeout: 20000 });
    await expect(page.locator('article.notification-unread').first()).toContainText(
      'Новое сообщение',
    );
    await page.screenshot({
      path: '.test-runtime/stage6-notifications-desktop.png',
      fullPage: true,
    });
    await page.setViewportSize({ width: 375, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    await page.screenshot({
      path: '.test-runtime/stage6-notifications-mobile.png',
      fullPage: true,
    });
  } catch (error) {
    await page.screenshot({ path: '.test-runtime/stage6-browser-failure.png' }).catch(() => {});
    throw error;
  } finally {
    await client.setOffline(false);
    for (const context of [client, staff]) {
      try {
        const c = await context.request.get(fixture.base + '/api/v1/auth/csrf'),
          { csrfToken } = await c.json();
        await context.request.post(fixture.base + '/api/v1/auth/logout', {
          headers: { Origin: fixture.base, 'X-CSRF-Token': csrfToken },
          data: {},
        });
      } catch {
        /* isolate test cleanup */
      }
      await context.close();
    }
  }
});
