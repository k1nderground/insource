import { expect, test } from '@playwright/test';

const origin = 'http://127.0.0.1:5188';
const organization = {
  id: '98be6090-1f30-4b54-beaa-8d763ed02b42',
  name: 'Мастерская поддержки',
  access: 'CLIENT',
  status: 'ACTIVE',
  settings: { timezone: 'Asia/Krasnoyarsk' },
  readOnly: false,
};
const sample = {
  id: '38bb3a11-c8b3-4f16-855a-b64483b7e9ac',
  title: 'Проверить интеграцию почты',
  client: { name: 'Анна Орлова' },
  status: 'NEW',
  priority: 'NORMAL',
  organizationName: organization.name,
  assignee: null,
  category: { name: 'Интеграции' },
  desiredDeadline: '2026-12-03T08:00:00.000Z',
  overdue: false,
};

async function fixture(page, authenticated = true) {
  const calls = [];
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/\/$/, '');
    if (path === '/api/v1/tickets') {
      calls.push(url.searchParams);
      return route.fulfill({ json: { tickets: [sample], total: 1, page: 1, pageSize: 20 } });
    }
    const responses = {
      '/api/v1/auth/session': {
        user: authenticated
          ? {
              id: '1',
              firstName: 'Анна',
              lastName: 'Орлова',
              email: 'anna@example.test',
              emailVerified: true,
              companyName: 'Мастерская',
              role: 'CLIENT',
              readOnly: false,
            }
          : null,
      },
      '/api/v1/users/me/sessions': { sessions: [] },
      '/api/v1/organizations': { organizations: [organization] },
      '/api/v1/clients/connections': { connections: [] },
      '/api/v1/notifications/count': { unreadCount: 2 },
      '/api/v1/tariffs': { tariffs: [] },
      '/api/v1/health/ready': { status: 'ok', dependencies: { mysql: true, redis: true } },
    };
    return route.fulfill(responses[path] ? { json: responses[path] } : { status: 404, json: {} });
  });
  return calls;
}

test('desktop workspace connects ticket filters, organizations and profile', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await fixture(page);
  await page.goto(origin + '/tickets');
  const sidebar = page
    .getByRole('complementary')
    .getByRole('navigation', { name: 'Разделы InSource' });
  await expect(sidebar.getByRole('link', { name: 'Тикеты' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('table', { name: 'Список тикетов' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Исполнитель' })).toBeVisible();
  await page.getByRole('button', { name: 'Общие' }).click();
  await expect.poll(() => calls.at(-1)?.get('ticketType')).toBe('COMMON');
  await page.getByRole('searchbox', { name: 'Поиск' }).fill('почта');
  await page.getByRole('button', { name: 'Найти' }).click();
  await expect.poll(() => calls.at(-1)?.get('search')).toBe('почта');
  await expect(page.getByRole('button', { name: 'Общие' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByText('Фильтры', { exact: true }).click();
  await expect(page.getByLabel('Сортировка')).toBeVisible();
  await page.getByText('Фильтры', { exact: true }).click();
  await page.screenshot({ path: '.test-runtime/workspace-tickets-desktop.png' });

  await sidebar.getByRole('link', { name: 'Организации' }).click();
  await expect(page.getByRole('link', { name: organization.name })).toBeVisible();
  await page.getByRole('link', { name: 'Мой профиль', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Анна Орлова' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Имя', exact: true })).toBeHidden();
  await page.screenshot({ path: '.test-runtime/workspace-profile-desktop.png' });
  await page.getByText('Редактировать профиль', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Имя', exact: true })).toHaveValue('Анна');
});

test('phone drawer closes by Escape and navigation and ticket rows fit the screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto(origin + '/profile');
  await expect(page.getByRole('heading', { name: 'Анна Орлова' })).toBeVisible();
  await expect(page.getByRole('complementary')).toBeHidden();
  await page.screenshot({ path: '.test-runtime/workspace-profile-mobile.png' });

  const open = page.getByRole('button', { name: 'Открыть меню' });
  const drawer = page.getByRole('dialog', { name: 'Меню InSource' });
  await open.click();
  await expect(drawer).toBeVisible();
  await page.screenshot({ path: '.test-runtime/workspace-menu-mobile.png' });
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  await drawer.getByRole('link', { name: 'Тикеты' }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole('link', { name: sample.title })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('login retains its original layout while other public routes use the workspace', async ({
  page,
}) => {
  await fixture(page, false);
  await page.goto(origin + '/login');
  await expect(page.locator('main.identity')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Войти в InSource' })).toBeVisible();
  await expect(page.locator('.workspace')).toHaveCount(0);
  for (const [path, title] of [
    ['/', 'Главная'],
    ['/tariffs', 'Тарифы'],
    ['/checkout', 'Оплата подписки'],
    ['/forgot-password', 'Восстановление пароля'],
    ['/register-client', 'Регистрация клиента'],
    ['/unknown-route', 'Страница не найдена'],
  ]) {
    await page.goto(origin + path);
    await expect(
      page.locator('main.workspace-main').getByRole('heading', { name: title, level: 1 }),
    ).toBeVisible();
  }
});
