import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerTicketRoutes } from './routes.js';
import type { TicketsService } from './service.js';

const origin = 'http://localhost:8080';
const config = {
  AUTH_APP_URL: origin,
  AUTH_COOKIE_NAME: 'test',
  CORS_ORIGINS: [origin],
  APP_SECRET: 'test-only-secret',
};
const actor = { user: { id: '1' } };
const create = vi.fn(async () => ({ id: 'created' }));
const authorize = vi.fn();
const attachments = vi.fn();
let app: ReturnType<typeof Fastify> | undefined;
afterEach(async () => {
  await app?.close();
  vi.clearAllMocks();
});
async function setup() {
  const instance = Fastify();
  app = instance;
  await instance.register(cookie);
  await instance.get('/csrf', async (req, reply) => {
    const { identityHttp } = await import('../auth/index.js');
    const auth = { config } as Parameters<typeof identityHttp>[0];
    return identityHttp(auth).challenge(req, reply);
  });
  await instance.register(async (scope) => {
    await registerTicketRoutes(scope, {
      runtime: { organizations: { auth: { config, authorize, authenticate: async () => actor } } },
      create,
      descriptionImage: attachments,
    } as unknown as TicketsService);
  });
  const challenge = await instance.inject({ url: '/csrf' });
  return {
    instance,
    headers: {
      origin,
      'x-csrf-token': challenge.json().csrfToken,
      cookie: challenge.cookies.map((x) => x.name + '=' + x.value).join('; '),
    },
  };
}
describe('ticket description image routes', () => {
  it('passes the limited multipart payload to ticket creation under CSRF and role checks', async () => {
    const { instance, headers } = await setup();
    const ticket = {
      title: 'Image fixture',
      description: 'Image fixture description',
      ticketType: 'COMMON',
      priority: 'NORMAL',
    };
    const boundary = 'fixtureboundary';
    const payload = `--${boundary}\r\nContent-Disposition: form-data; name="ticket"\r\n\r\n${JSON.stringify(ticket)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="fixture.png"\r\nContent-Type: image/png\r\n\r\nfixture-image\r\n--${boundary}--\r\n`;
    const r = await instance.inject({
      method: 'POST',
      url: '/',
      headers: { ...headers, 'content-type': 'multipart/form-data; boundary=' + boundary },
      payload,
    });
    expect(r.statusCode, r.body).toBe(201);
    expect(authorize).toHaveBeenCalledWith(actor, 'tickets.create', true);
    expect(create).toHaveBeenCalledWith(
      actor,
      expect.objectContaining(ticket),
      Buffer.from('fixture-image'),
    );
  });
  it('serves image bytes through the current actor and organization scope only', async () => {
    const { instance } = await setup();
    const id = '4c4a8656-38ce-4f90-bd66-2e21869a7f11',
      organizationId = '28834518-cf3e-4ab8-9d95-8e21c3881b09';
    attachments.mockResolvedValueOnce({
      mime_type: 'image/png',
      image_bytes: Buffer.from('image'),
    });
    const r = await instance.inject({
      url: `/${id}/description-image?organizationId=${organizationId}`,
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(attachments).toHaveBeenCalledWith(actor, id, { organizationId });
    const missing = await instance.inject({ url: `/${id}/description-image` });
    expect(missing.statusCode).toBe(204);
  });
});
