import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { signIn, waitForApplication } from './helpers.mjs';
const fixture = JSON.parse(await readFile('.test-runtime/stage7-billing-fixture.json', 'utf8'));
if (fixture.base !== 'http://localhost:8082') throw new Error('Isolated test stand required');
test('administrator creates and downloads an organization export through Nginx', async ({
  page,
}) => {
  test.setTimeout(150000);
  await waitForApplication(fixture.base);
  await signIn(
    page,
    fixture.base,
    fixture.adminEmail,
    'Cedar!marble7-orbit-Passphrase',
    '/admin/exports',
    /\/admin\/exports$/,
  );
  await page.getByRole('button', { name: 'Создать экспорт', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Создать экспорт', exact: true });
  await form.getByLabel('Организация (UUID)').fill(fixture.organizationId);
  await form.getByLabel('Основание', { exact: true }).fill('Isolated browser export verification');
  await form.getByRole('button', { name: 'Создать экспорт', exact: true }).click();
  const download = page.getByRole('button', { name: 'Скачать Данные.xlsx' }).first();
  await expect(download).toBeVisible({ timeout: 65000 });
  const downloaded = page.waitForEvent('download');
  await download.click();
  expect((await downloaded).suggestedFilename()).toBe('Данные.xlsx');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
