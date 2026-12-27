import { expect, test } from '@playwright/test';

const origin = 'http://127.0.0.1:5188';
const id = '98be6090-1f30-4b54-beaa-8d763ed02b42';

test('category assignment moves staff out of the uncategorized group', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const user = {
    id: '1',
    firstName: 'Руководитель',
    email: 'director@example.test',
    role: 'ORG_DIRECTOR',
    status: 'ACTIVE',
    emailVerified: true,
  };
  const organization = {
    id,
    name: 'Организация',
    access: 'DIRECTOR',
    status: 'ACTIVE',
    readOnly: false,
    settings: { timezone: 'UTC', clientConnectionMode: 'AUTO', clientRegistrationEnabled: true },
  };
  const employee = {
    id: '21',
    status: 'ACTIVE',
    user: { firstName: 'Елена', lastName: 'Волкова', email: 'employee@example.test' },
    categoryIds: [],
    recommendedIds: [],
  };
  const assignments = [];
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname.replace(/\/$/, '');
    if (path === '/api/v1/employees/' + id + '/21/categories' && req.method() === 'PUT') {
      const body = req.postDataJSON();
      assignments.push(body);
      employee.categoryIds = body.categoryIds;
      return route.fulfill({ status: 204 });
    }
    const responses = {
      '/api/v1/auth/session': { user },
      '/api/v1/auth/csrf': { csrfToken: 'fixture-token' },
      '/api/v1/organizations': { organizations: [organization] },
      ['/api/v1/organizations/' + id]: { organization },
      ['/api/v1/categories/' + id]: { categories: [{ id: '9', name: 'Development' }] },
      ['/api/v1/employees/' + id]: { employees: [employee] },
      ['/api/v1/clients/' + id]: { clients: [] },
      '/api/v1/notifications/count': { unreadCount: 0 },
    };
    return route.fulfill(responses[path] ? { json: responses[path] } : { status: 404, json: {} });
  });
  await page.goto(origin + '/organizations/' + id);
  const employees = page.getByRole('region', { name: 'Сотрудники', exact: true });
  const filter = employees.getByLabel('Категория сотрудников');
  await filter.selectOption('uncategorized');
  await expect(employees.getByRole('heading', { name: 'Елена Волкова' })).toBeVisible();
  await employees.getByRole('button', { name: 'Действия с сотрудником Елена' }).click();
  await page.getByRole('menuitem', { name: 'Категории сотрудника', exact: true }).click();
  await page.getByLabel('Development', { exact: true }).check();
  await page.getByRole('button', { name: 'Сохранить категории сотрудника' }).click();
  await expect(employees.getByText('В этой категории пока нет сотрудников.')).toBeVisible();
  expect(assignments).toEqual([{ categoryIds: ['9'], recommendedIds: [] }]);

  await filter.selectOption('9');
  await expect(
    employees
      .getByRole('region', { name: 'Development' })
      .getByRole('heading', { name: 'Елена Волкова' }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Подключения клиентов' })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Разделы организации' });
  await expect(nav).toHaveCSS('justify-content', 'center');
  await nav.getByRole('link', { name: 'Клиенты', exact: true }).click();
  await expect(page).toHaveURL(/#clients$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
