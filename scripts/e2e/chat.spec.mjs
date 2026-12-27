import { waitForApplication, signIn } from './helpers.mjs';
import { submitChat, submitMutation } from './helpers.mjs';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
loadEnvFile('.test-runtime/stage2.env');
if (!process.env.MYSQL_DATABASE?.endsWith('_test')) throw new Error('Dedicated *_test required');
const fixture = JSON.parse(await readFile('.test-runtime/stage5-browser-fixture.json', 'utf8'));
if (
  fixture.base !== process.env.AUTH_PRODUCTION_APP_URL ||
  new URL(fixture.base).hostname !== 'localhost'
)
  throw new Error('Only matching isolated localhost test stand');
const PASSWORD = 'Cedar!marble7-orbit-Passphrase';
test.beforeAll(() => waitForApplication(fixture.base));
const login = (page, email) => signIn(page, fixture.base, email, PASSWORD);
test('real browser: ticket chat, safe text, uploads, realtime, offline recovery and mobile layout', async ({
  browser,
}) => {
  test.setTimeout(180000);
  const client = await browser.newContext({ viewport: { width: 1280, height: 1000 } }),
    staff = await browser.newContext({ viewport: { width: 1280, height: 1000 } }),
    page = await client.newPage(),
    employee = await staff.newPage();
  let received = false;
  for (const tab of [page, employee])
    tab.on('pageerror', (error) => console.error('Browser runtime error:', error.message));
  page.on('websocket', (socket) =>
    socket.on('framereceived', (frame) => {
      if (String(frame.payload).includes('chat:changed')) received = true;
    }),
  );
  try {
    // Loopback is a secure context; simulate the missing randomUUID of ordinary LAN HTTP.
    await client.addInitScript(() =>
      Object.defineProperty(crypto, 'randomUUID', { value: undefined }),
    );
    await login(page, fixture.clientEmail);
    await page.goto(fixture.base + '/tickets/new');
    await page.getByLabel('Название', { exact: true }).fill('Проверка переписки в браузере');
    await page
      .getByLabel('Описание', { exact: true })
      .fill('Тестовые данные: сообщения, вложения и восстановление связи.');
    await page
      .getByRole('combobox', { name: 'Организация', exact: true })
      .selectOption(fixture.organizationId);
    await page.getByLabel('Изображение к описанию', { exact: true }).setInputFiles({
      name: 'ticket-description.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRuoAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await page.getByRole('button', { name: 'Создать тикет', exact: true }).click();
    await expect(page).toHaveURL(/\/tickets\/[0-9a-f-]+$/);
    await expect(page.getByRole('img', { name: 'Изображение к описанию тикета' })).toBeVisible();
    const ticketUrl = page.url();
    const chat = page.getByRole('region', { name: 'Переписка тикета' });
    await expect(chat.getByRole('textbox', { name: 'Сообщение', exact: true })).toBeVisible();
    const xss = '<img src=x onerror="window.__chatXss=1"> javascript:alert(1)';
    await chat.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(xss);
    await chat.getByLabel('Вложения', { exact: true }).setInputFiles({
      name: 'browser-private.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('browser attachment bytes'),
    });
    await chat.getByRole('button', { name: /^Убрать / }).click();
    await expect(chat.getByRole('button', { name: /^Убрать / })).toHaveCount(0);
    await expect(chat.getByLabel('Вложения', { exact: true })).toHaveValue('');
    await chat.getByLabel('Вложения', { exact: true }).setInputFiles({
      name: 'browser-private.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('browser attachment bytes'),
    });
    await expect(chat.getByRole('button', { name: /^Убрать / })).toBeVisible();
    await submitChat(page, chat, xss);
    expect(await page.evaluate(() => window.__chatXss)).toBeUndefined();
    await expect(chat.locator('img')).toHaveCount(0);
    const downloadEvent = page.waitForEvent('download');
    await chat.getByRole('button', { name: /Скачать browser-private.txt/ }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe('browser-private.txt');
    await login(employee, fixture.employeeEmail);
    await employee.goto(ticketUrl + '?organizationId=' + fixture.organizationId);
    await submitMutation(
      employee,
      employee.getByRole('button', { name: 'Принять в работу', exact: true }),
      (url) => url.includes('/actions/accept?'),
    );
    const staffChat = employee.getByRole('region', { name: 'Переписка тикета' });
    await expect(staffChat.getByRole('textbox', { name: 'Сообщение', exact: true })).toBeVisible();
    await expect(chat.locator('.chat-connection')).toHaveCount(0);
    received = false;
    await staffChat
      .getByRole('textbox', { name: 'Сообщение', exact: true })
      .fill('Ответ исполнителя без перезагрузки');
    await submitChat(employee, staffChat, 'Ответ исполнителя без перезагрузки', true);
    await expect(
      chat.getByText('Ответ исполнителя без перезагрузки', { exact: true }),
    ).toBeVisible();
    await expect.poll(() => received).toBe(true);
    await client.setOffline(true);
    await staffChat
      .getByRole('textbox', { name: 'Сообщение', exact: true })
      .fill('Сохранено, пока клиент был вне сети');
    await submitChat(employee, staffChat, 'Сохранено, пока клиент был вне сети');
    await client.setOffline(false);
    await expect(
      chat.getByText('Сохранено, пока клиент был вне сети', { exact: true }),
    ).toBeVisible({ timeout: 65000 });
    await chat.screenshot({ path: '.test-runtime/stage5-chat-panel.png' });
    await page.screenshot({ path: '.test-runtime/stage5-chat-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 375, height: 900 });
    await expect(chat.getByRole('textbox', { name: 'Сообщение', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
    await page.screenshot({ path: '.test-runtime/stage5-chat-mobile.png', fullPage: true });
    await page.reload();
    await expect(
      page.getByRole('region', { name: 'Переписка тикета' }).getByText(xss, { exact: true }),
    ).toBeVisible();
  } catch (error) {
    console.error(
      'Staff view on failure:',
      await employee
        .locator('body')
        .innerText()
        .catch(() => ''),
    );
    await employee.screenshot({ path: '.test-runtime/stage5-browser-failure.png' }).catch(() => {});
    throw error;
  } finally {
    await client.setOffline(false);
    await client.close();
    await staff.close();
  }
});
