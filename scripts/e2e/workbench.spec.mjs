import { test, expect } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { signIn, submitChat, waitForApplication } from './helpers.mjs';
const f = JSON.parse(await readFile('.test-runtime/stage13.5-ui/fixture.json', 'utf8')),
  base = process.env.UI_BASE || f.base,
  password = 'Cedar!marble7-orbit-Passphrase',
  out = '.test-runtime/stage13.5-ui';
if (
  !['http://localhost:5188', 'http://localhost:8082'].includes(base) ||
  f.organizationId === undefined
)
  throw Error('Isolated UI fixture required');
const login = (page, email, entry = '/login', destination = /\/profile$/) =>
  signIn(page, base, email, password, entry, destination);
const capture = async (page, name) => {
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
};
async function fits(page, width) {
  await page.setViewportSize({ width, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}
test.beforeEach(async ({ page }) => {
  test.setTimeout(180000);
  await waitForApplication('http://localhost:8082');
  page.on('pageerror', (e) => {
    throw e;
  });
});
test('workspace navigation, profile view/edit and all responsive breakpoints', async ({ page }) => {
  await login(page, f.clientEmail);
  await expect(page.getByRole('heading', { name: 'Ваш профиль', exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Рейтинг клиента' }).getByRole('alert'),
  ).toHaveCount(0);
  await capture(page, 'profile-desktop');
  for (const width of [320, 390, 768, 1024, 1440]) await fits(page, width);
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, 'profile-mobile');
  await page.getByRole('button', { name: 'Открыть меню', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Меню InSource' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Меню InSource' })).not.toBeVisible();
  await page.getByRole('link', { name: 'Настройки профиля', exact: true }).click();
  await expect(page).toHaveURL(/\/profile\/edit$/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await capture(page, 'profile-edit');
  await page.getByRole('textbox', { name: 'Телефон', exact: true }).fill('+7 900 123-45-67');
  await page.getByRole('button', { name: 'Сохранить профиль', exact: true }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByText('+7 900 123-45-67', { exact: true })).toBeVisible();
});
test('director manages categories with menus and a dedicated editor', async ({ page }) => {
  const categoryName = 'Рабочие места ' + Date.now().toString().slice(-6),
    renamed = 'Оборудование ' + Date.now().toString().slice(-6);
  await login(page, f.directorEmail);
  await page.goto(base + '/organizations/' + f.organizationId);
  await page.getByRole('button', { name: 'Создать категорию', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Создать категорию', exact: true });
  await modal.getByLabel('Новая категория', { exact: true }).fill(categoryName);
  await modal.getByRole('button', { name: 'Добавить категорию', exact: true }).click();
  await expect(page.getByRole('heading', { name: categoryName, exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: 'Действия с категорией ' + categoryName, exact: true })
    .click();
  await page
    .getByRole('menu', { name: 'Действия с категорией ' + categoryName, exact: true })
    .getByRole('menuitem', { name: 'Изменить категорию', exact: true })
    .click();
  await expect(page).toHaveURL(/\/edit\/category-/);
  const response = await page.request.get(base + '/api/v1/categories/' + f.organizationId);
  const duplicate = (await response.json()).categories.find((c) => c.name !== categoryName);
  expect(duplicate).toBeTruthy();
  await page.getByLabel('Категория', { exact: true }).fill(duplicate.name);
  await page.getByRole('button', { name: 'Переименовать', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Категория', { exact: true }).fill(renamed);
  await page.getByRole('button', { name: 'Переименовать', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/organizations/' + f.organizationId + '$'));
  await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();
  await page
    .getByRole('button', { name: /Действия с сотрудником/ })
    .first()
    .click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
});
test('client creates a ticket and lists/detail remain compact on desktop and phone', async ({
  page,
}) => {
  await login(page, f.clientEmail);
  await page.goto(base + '/tickets/new');
  await page.getByLabel('Название', { exact: true }).fill('Настроить доступ к рабочей почте');
  await page
    .getByLabel('Описание', { exact: true })
    .fill(
      'На новом ноутбуке не открывается рабочая почта. Помогите проверить подключение и настроить приложение.',
    );
  await page
    .getByRole('combobox', { name: 'Организация', exact: true })
    .selectOption(f.organizationId);
  await page.getByRole('button', { name: 'Создать тикет', exact: true }).click();
  await expect(page).toHaveURL(/\/tickets\/[0-9a-f-]+$/);
  const ticketId = page.url().split('/').pop();
  await writeFile(out + '/ticket.json', JSON.stringify({ ticketId }));
  await capture(page, 'ticket-detail');
  await page.goto(base + '/tickets');
  await expect(
    page.getByRole('link', { name: 'Настроить доступ к рабочей почте', exact: true }),
  ).toBeVisible();
  await capture(page, 'tickets-desktop');
  await fits(page, 390);
  await capture(page, 'tickets-mobile');
  await fits(page, 320);
});
test('ticket messenger keeps realtime, paperclip upload and private downloads', async ({
  browser,
  page,
}) => {
  const { ticketId } = JSON.parse(await readFile(out + '/ticket.json', 'utf8'));
  const staff = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await login(page, f.clientEmail);
    await page.goto(base + '/tickets/' + ticketId);
    await login(staff, f.employeeEmail);
    await staff.goto(base + '/tickets/' + ticketId + '?organizationId=' + f.organizationId);
    await staff.getByRole('button', { name: 'Принять в работу', exact: true }).click();
    const their = staff.getByRole('region', { name: 'Переписка тикета' }),
      chat = page.getByRole('region', { name: 'Переписка тикета' });
    await expect(their.getByRole('textbox', { name: 'Сообщение', exact: true })).toBeVisible();
    const text = 'Здравствуйте! Почта перестала открываться после замены ноутбука.';
    await chat.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(text);
    const chooser = page.waitForEvent('filechooser');
    await chat.getByRole('button', { name: 'Прикрепить файлы', exact: true }).click();
    await (
      await chooser
    ).setFiles({
      name: 'Описание проблемы.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Почта не подключается. Код ошибки: 403.'),
    });
    await expect(chat.getByText(/Описание проблемы.txt/)).toBeVisible();
    await chat.screenshot({ path: out + '/chat-attachment.png' });
    await submitChat(page, chat, text);
    await expect(their.locator('.chat-message').getByText(text, { exact: true })).toBeVisible();
    const reply =
      'Здравствуйте, Анна! Проверю настройки. Подскажите, пожалуйста, какое приложение используете?';
    await their.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(reply);
    await submitChat(staff, their, reply);
    await expect(chat.locator('.chat-message').getByText(reply, { exact: true })).toBeVisible();
    await chat.screenshot({ path: out + '/chat-desktop.png' });
    await fits(page, 390);
    await chat.screenshot({ path: out + '/chat-mobile.png' });
    const downloaded = page.waitForEvent('download');
    await chat.getByRole('button', { name: 'Скачать Описание проблемы.txt', exact: true }).click();
    expect((await downloaded).suggestedFilename()).toBe('Описание проблемы.txt');
    await fits(page, 320);
  } finally {
    await staff.close();
  }
});
test('admin context menus request a reason before reading or mutating', async ({ page }) => {
  await login(page, f.adminEmail);
  await page.goto(
    base + '/admin/organizations?search=' + encodeURIComponent('Северная мастерская'),
  );
  await page.getByRole('button', { name: 'Действия с записью', exact: true }).first().click();
  await capture(page, 'admin-menu');
  const menu = page.getByRole('menu', { name: 'Действия с записью' });
  const box = await menu.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('End');
  await page.keyboard.press('Home');
  await menu.getByRole('menuitem', { name: 'Просмотреть', exact: true }).click();
  const reason = page.getByRole('dialog', { name: 'Основание просмотра', exact: true });
  await expect(reason).toBeVisible();
  await reason
    .getByLabel('Основание просмотра', { exact: true })
    .fill('Проверка организации перед демонстрацией проекта');
  await capture(page, 'admin-reason-dialog');
  await reason.getByRole('button', { name: 'Открыть карточку', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Действия с записью', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Действия с записью', exact: true }).click();
  const action = page.getByRole('dialog', { name: 'Действия с записью', exact: true });
  await action.getByRole('combobox', { name: 'Операция', exact: true }).selectOption('RENAME');
  await action
    .getByLabel('Новое название (для переименования)', { exact: true })
    .fill('Северная мастерская');
  await action
    .getByLabel('Основание', { exact: true })
    .fill('Подтверждение названия организации для демонстрации');
  await action.getByRole('button', { name: 'Подтвердить действие', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Изменить название?', exact: true });
  await confirmation.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(page.getByText('Действие выполнено', { exact: true })).toBeVisible();
  await fits(page, 390);
});
test('general support is separate, shared by staff and limited to the current user login', async ({
  browser,
  page,
}) => {
  const support = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await login(page, f.clientEmail);
    await page.getByRole('link', { name: 'Техническая поддержка', exact: true }).click();
    const start = page.getByRole('button', { name: 'Начать переписку', exact: true });
    await expect(
      start.or(
        page
          .getByRole('region', { name: 'Переписка с поддержкой' })
          .getByRole('textbox', { name: 'Сообщение', exact: true }),
      ),
    ).toBeVisible();
    if (await start.isVisible()) await start.click();
    const chat = page.getByRole('region', { name: 'Переписка с поддержкой' });
    await expect(chat.getByRole('textbox', { name: 'Сообщение', exact: true })).toBeVisible();
    const text = 'Здравствуйте! Как подключить вторую организацию?';
    await chat.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(text);
    await chat.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect(chat.locator('.chat-message').getByText(text, { exact: true })).toBeVisible();
    await login(support, f.supportEmail);
    await support.getByRole('link', { name: 'Техническая поддержка', exact: true }).click();
    const row = support.locator('.entity-row').filter({ hasText: 'Анна Соколова' });
    await row.getByRole('button', { name: 'Открыть переписку', exact: true }).click();
    const reason = support.getByRole('dialog', { name: 'Основание просмотра', exact: true });
    await reason
      .getByLabel('Основание', { exact: true })
      .fill('Консультация о подключении дополнительной организации');
    await reason.getByRole('button', { name: 'Открыть переписку', exact: true }).click();
    const staffChat = support.getByRole('region', { name: 'Переписка с поддержкой' });
    const reply =
      'Откройте раздел «Организации» и нажмите «Подключить организацию». Потребуется код от директора.';
    await staffChat.getByRole('textbox', { name: 'Сообщение', exact: true }).fill(reply);
    await staffChat.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect(chat.locator('.chat-message').getByText(reply, { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await chat.screenshot({ path: out + '/general-support.png' });
    await fits(page, 390);
    await page.goto(base + '/profile');
    await page.getByRole('button', { name: 'Выйти из аккаунта', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await login(page, f.clientEmail);
    await page.goto(base + '/support');
    await expect(
      page.getByRole('region', { name: 'Переписка с поддержкой' }).locator('.chat-message'),
    ).toHaveCount(0);
  } finally {
    await support.close();
  }
});
test('route coverage for public pages and all five roles', async ({ browser, page }) => {
  test.setTimeout(240000);
  const budget = async () => {
    const r = await fetch('http://localhost:8082/api/v1/health/ready');
    if (r.status === 429 || Number(r.headers.get('x-ratelimit-remaining')) < 20)
      await waitForApplication('http://localhost:8082');
  };
  // Exercise the real Router without discarding the session on every page.
  const open = async (tab, path) => {
    await budget();
    await tab.evaluate((path) => {
      history.pushState(
        { ...history.state, idx: (history.state?.idx || 0) + 1, key: crypto.randomUUID() },
        '',
        path,
      );
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    }, path);
    await expect(tab).toHaveURL(base + path);
    await expect(tab.locator('main.workspace-main h1')).toBeVisible();
    await expect(tab.locator('main.workspace-main h1')).not.toHaveText('Загрузка');
  };
  await page.goto(base + '/');
  for (const path of [
    '/',
    '/tariffs',
    '/checkout',
    '/login',
    '/forgot-password',
    '/resend-verification',
    '/reset-password',
    '/verify-email',
    '/activate',
    '/register-client',
    '/join-employee',
    '/unknown-route',
  ]) {
    await open(page, path);
    await expect(page.locator('main.workspace-main h1')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1280,
    );
  }
  console.log('Public route templates checked');
  for (const [email, paths] of [
    [
      f.directorEmail,
      [
        '/organizations',
        '/organizations/' + f.organizationId,
        '/organizations/' + f.organizationId + '/subscription',
      ],
    ],
    [f.employeeEmail, ['/tickets', '/organizations/' + f.organizationId + '/tickets']],
    [f.clientEmail, ['/profile', '/organizations', '/tickets', '/notifications']],
    [
      f.adminEmail,
      [
        '/admin',
        '/admin/users',
        '/admin/organizations',
        '/admin/finance',
        '/admin/archive',
        '/admin/exports',
        '/admin/category-templates',
        '/admin/settings',
        '/admin/diagnostics',
        '/billing/admin',
      ],
    ],
    [f.supportEmail, ['/admin', '/admin/support-requests', '/support']],
  ]) {
    const tab = await browser.newPage();
    try {
      await budget();
      await login(tab, email);
      for (const path of paths) {
        await open(tab, path);
        await expect(tab.locator('main.workspace-main h1')).not.toHaveText('Загрузка');
        await expect(tab.locator('main.workspace-main h1')).toBeVisible();
        await fits(tab, 390);
        if (email === f.clientEmail && path === '/tickets') await capture(tab, 'tickets-mobile');
        await fits(tab, 1440);
        if (email === f.clientEmail && path === '/tickets') await capture(tab, 'tickets-desktop');
      }
      console.log('Role route templates checked:', paths.length);
    } finally {
      await tab.close();
    }
  }
});
