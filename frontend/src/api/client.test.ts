import { afterEach, it, expect, vi } from 'vitest';
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});
it('GET observes Retry-After before retrying a rejected request', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('{"error":{"code":"REQUEST_ERROR"}}', {
        status: 429,
        headers: { 'Retry-After': '2' },
      }),
    )
    .mockResolvedValueOnce(new Response('{"messages":[]}', { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  const { api } = await import('./client');
  const result = api('/chat/test/messages');
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toEqual({ messages: [] });
  expect(fetch).toHaveBeenCalledTimes(2);
});
it('does not replay mutations automatically and preserves multipart without a forged content-type', async () => {
  vi.resetModules();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('{"csrfToken":"test-challenge"}', { status: 200 }))
    .mockResolvedValueOnce(
      new Response('{"error":{"code":"TOO_MANY_REQUESTS"}}', {
        status: 429,
        headers: { 'Retry-After': '1' },
      }),
    );
  vi.stubGlobal('fetch', fetch);
  const { api } = await import('./client');
  const body = new FormData();
  body.set('body', 'safe');
  await expect(api('/chat/test/messages', { method: 'POST', body })).rejects.toMatchObject({
    status: 429,
    code: 'TOO_MANY_REQUESTS',
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]![1].body).toBe(body);
  expect(fetch.mock.calls[1]![1].headers['Content-Type']).toBeUndefined();
});
