import { expect, test } from '@playwright/test';

const base = 'http://127.0.0.1:5188';

test('checkout renders a bank QR only after an explicit verified-email action', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const quote = {
    id: '2deafd87-7df9-46d9-a9af-85496ed43a11',
    amount: '123.45',
    currency: 'RUB',
    status: null,
    applicationStatus: null,
  };
  let starts = 0;
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/payments/availability')) return route.fulfill({ json: { mode: 'demo' } });
    if (path.endsWith('/auth/csrf')) return route.fulfill({ json: { csrfToken: 'fixture' } });
    if (path.endsWith('/payments/guest/status')) return route.fulfill({ json: quote });
    if (path.endsWith('/payments/guest/start')) {
      starts += 1;
      expect(route.request().postDataJSON().id).toBe(quote.id);
      return route.fulfill({
        json:
          starts === 1
            ? { ...quote, status: 'PENDING', qr: 'https://qr.nspk.ru/synthetic' }
            : { ...quote, status: 'SUCCEEDED', applicationStatus: 'APPLIED', qr: null },
      });
    }
    return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } });
  });
  await page.goto(`${base}/checkout#order=${quote.id}&token=synthetic-test-token`);
  await expect(page.getByText('К оплате 123.45 RUB')).toBeVisible();
  await expect(page).toHaveURL(base + '/checkout');
  expect(starts).toBe(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  await page.getByRole('button', { name: 'Подтвердить email и получить QR' }).click();
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Открыть оплату через СБП' })).toHaveAttribute(
    'href',
    'https://qr.nspk.ru/synthetic',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '.test-runtime/stage8-checkout-mobile.png' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('canvas')).toBeVisible();
  await page.screenshot({ path: '.test-runtime/stage8-checkout-desktop.png' });
  await page.getByRole('button', { name: 'Обновить статус' }).click();
  await expect(page.getByText('Оплата подтверждена, подписка оформлена.')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
  expect(failures).toEqual([]);
});
