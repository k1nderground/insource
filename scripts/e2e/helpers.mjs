import { expect } from '@playwright/test';

/** Observe the requested mutation; a background socket-ticket CSRF response is not its result. */
async function committedMutation(page, control, matches, trigger, alert, statuses) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let actual, csrfFailure;
    const response = (r) => {
      if (r.request().method() !== 'GET' && matches(r.url())) actual = r;
      if (r.url().endsWith('/auth/csrf') && !r.ok()) csrfFailure = r;
    };
    page.on('response', response);
    try {
      await trigger();
      await expect
        .poll(
          async () => {
            if (actual) return true;
            // A CSRF failure belongs to this action only if its error is shown and it stopped being busy.
            return (
              !!csrfFailure &&
              (await control.isEnabled().catch(() => false)) &&
              (await alert.isVisible().catch(() => false))
            );
          },
          { timeout: 65000, intervals: [100, 250, 500] },
        )
        .toBe(true);
      const result = actual || csrfFailure;
      if (result.status() === 429 && attempt < 2) continue; // Existing API client observes Retry-After.
      expect(statuses).toContain(result.status());
      return;
    } finally {
      page.off('response', response);
    }
  }
  throw new Error('Mutation did not commit');
}
export async function submitMutation(page, control, matches, status = 200) {
  await committedMutation(
    page,
    control,
    matches,
    () => control.click(),
    page.getByRole('alert').first(),
    [status],
  );
}
/** Assert a saved bubble, never the textarea's current text. */
export async function submitChat(page, chat, text, enter = false) {
  const control = chat.getByRole('button', { name: 'Отправить', exact: true });
  await committedMutation(
    page,
    control,
    (url) => /\/api\/v1\/chat\/[^/]+\/messages/.test(url),
    () =>
      enter
        ? chat.getByRole('textbox', { name: 'Сообщение', exact: true }).press('Enter')
        : control.click(),
    chat.getByRole('alert').first(),
    [200, 201],
  );
  await expect(chat.locator('.chat-message').getByText(text, { exact: true })).toBeVisible();
}

/** Wait for real reverse-proxy readiness after a deliberate test-container restart. */
export async function waitForApplication(base) {
  const url = new URL(base);
  if (url.hostname !== 'localhost' || url.port !== '8082')
    throw new Error('Dedicated localhost test stand required');
  const deadline = Date.now() + 75000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(new URL('/api/v1/health/ready', url), {
        signal: AbortSignal.timeout(2000),
      });
      const max = Number(r.headers.get('x-ratelimit-limit'));
      const remaining = Number(r.headers.get('x-ratelimit-remaining'));
      if (r.status === 429 || (max > 0 && remaining < max * 0.75)) {
        const wait = Number(r.headers.get('retry-after') || r.headers.get('x-ratelimit-reset'));
        await new Promise((resolve) =>
          setTimeout(resolve, (wait > 0 ? Math.min(wait, 60) : 5) * 1000 + 300),
        );
        continue;
      }
      const body = await r.json();
      if (
        r.status === 200 &&
        body.status === 'ok' &&
        body.dependencies.mysql &&
        body.dependencies.redis
      )
        return;
    } catch {
      /* Startup and bounded Nginx upstream convergence. */
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('Test stand did not become ready through Nginx');
}

/** Sign in through the UI and respect real throttling when suites share the test proxy. */
export async function signIn(
  page,
  base,
  email,
  password,
  entry = '/login',
  destination = /\/profile$/,
) {
  await page.goto(base + entry);
  await page.getByLabel('Электронная почта', { exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  const consent = page.getByRole('checkbox', { name: /Я согласен с политикой конфиденциальности/ });
  if (await consent.count()) await consent.check();
  const control = page.getByRole('button', { name: 'Войти', exact: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) =>
          (response.url().endsWith('/auth/login') && response.request().method() === 'POST') ||
          (response.url().endsWith('/auth/csrf') && !response.ok()),
      ),
      control.click(),
    ]);
    if (response.status() === 429 && attempt === 0) {
      const seconds = Number(response.headers()['retry-after']);
      await new Promise((resolve) =>
        setTimeout(resolve, (seconds > 0 ? Math.min(seconds, 60) : 60) * 1000 + 300),
      );
      continue;
    }
    expect(response.status(), 'Sign-in response status').toBe(200);
    await expect(page).toHaveURL(destination);
    return;
  }
}
