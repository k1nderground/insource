import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import { signIn, submitChat, submitMutation, waitForApplication } from './helpers.mjs';

loadEnvFile('.test-runtime/stage2.env');
const fixture = JSON.parse(await readFile('.test-runtime/stage5-browser-fixture.json', 'utf8'));
if (!process.env.MYSQL_DATABASE?.endsWith('_test') || fixture.base !== 'http://localhost:8082')
  throw new Error('Dedicated test stand required');

test('client requests support and Support Staff opens the ticket and replies through Nginx', async ({
  browser,
}) => {
  test.setTimeout(150000);
  await waitForApplication(fixture.base);
  const client = await browser.newPage();
  const staff = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const password = 'Cedar!marble7-orbit-Passphrase';
  try {
    await signIn(client, fixture.base, fixture.clientEmail, password);
    await client.goto(fixture.base + '/tickets/new');
    const title = 'Запрос поддержки ' + randomUUID().slice(0, 8);
    await client.getByLabel('Название', { exact: true }).fill(title);
    await client.getByLabel('Описание', { exact: true }).fill('Изолированная проверка поддержки.');
    await client
      .getByRole('combobox', { name: 'Организация', exact: true })
      .selectOption(fixture.organizationId);
    await client.getByRole('button', { name: 'Создать тикет', exact: true }).click();
    await expect(client).toHaveURL(/\/tickets\/[0-9a-f-]+$/);
    const clientChat = client.getByRole('region', { name: 'Переписка тикета' });
    await clientChat.getByRole('button', { name: 'Действия с перепиской', exact: true }).click();
    await submitMutation(
      client,
      client.getByRole('menuitem', { name: 'Пригласить техническую поддержку' }),
      (url) => url.includes('/support/request'),
    );
    await signIn(
      staff,
      fixture.base,
      fixture.supportEmail,
      password,
      '/admin/support-requests',
      /\/admin\/support-requests$/,
    );
    const request = staff.getByRole('row').filter({ hasText: title });
    await expect(request.getByText('Ожидает подключения')).toBeVisible();
    await staff.setViewportSize({ width: 390, height: 844 });
    expect(await staff.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await request.getByRole('link', { name: 'Открыть' }).click();
    const staffChat = staff.getByRole('region', { name: 'Переписка тикета' });
    await staffChat.getByRole('button', { name: 'Действия с перепиской', exact: true }).click();
    await submitMutation(
      staff,
      staff.getByRole('menuitem', { name: 'Присоединиться как поддержка' }),
      (url) => url.includes('/support/join'),
    );
    const reply = 'Ответ команды поддержки';
    await staffChat.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(reply);
    await submitChat(staff, staffChat, reply);
    await expect(
      clientChat
        .locator('.chat-message')
        .filter({ hasText: reply })
        .getByText('· Техническая поддержка'),
    ).toBeVisible();
  } finally {
    await client.close();
    await staff.close();
  }
});
