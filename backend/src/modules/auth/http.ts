import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  loginSchema,
  emailRequestSchema,
  tokenRequestSchema,
  resetSchema,
  activationSchema,
} from '@insource/shared';
import { AppError } from '../../errors.js';
import { newToken, csrfToken, equalSecret } from '../../security/tokens.js';
import type { AuthService } from './service.js';
export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new AppError(400, 'INVALID_INPUT', 'Invalid request fields');
  return result.data;
}
export function identityHttp(identity: AuthService) {
  const config = identity.config;
  const appUrl = new URL(config.AUTH_APP_URL);
  const loopbackHttp =
    appUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname);
  const options = (reply: FastifyReply) => ({
    httpOnly: true,
    // Safari can reject Secure cookies on plain HTTP, including localhost.
    // Only the configured loopback hostname may use the local HTTP exception.
    secure:
      reply.request.protocol === 'https' ||
      (config.NODE_ENV === 'production' &&
        !(
          loopbackHttp &&
          reply.request.protocol === 'http' &&
          reply.request.headers.host?.toLowerCase().replace(/:\d+$/, '') === appUrl.hostname
        )),
    sameSite: 'lax' as const,
    path: '/api/v1',
  });
  return {
    authenticated: (req: FastifyRequest) =>
      identity.authenticate(req.cookies[config.AUTH_COOKIE_NAME]),
    cookie(reply: FastifyReply, token: string) {
      reply.setCookie(config.AUTH_COOKIE_NAME, token, options(reply));
    },
    clear(reply: FastifyReply) {
      reply.clearCookie(config.AUTH_COOKIE_NAME, options(reply));
    },
    csrf(req: FastifyRequest) {
      const origin = req.headers.origin;
      const nonce = req.cookies[config.AUTH_COOKIE_NAME + '_csrf'];
      const header = req.headers['x-csrf-token'];
      if (
        typeof origin !== 'string' ||
        !config.CORS_ORIGINS.includes(origin) ||
        req.headers['sec-fetch-site'] === 'cross-site' ||
        !nonce ||
        !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
        typeof header !== 'string' ||
        !equalSecret(
          header,
          csrfToken(nonce, req.cookies[config.AUTH_COOKIE_NAME] || '', config.APP_SECRET),
        )
      )
        throw new AppError(403, 'CSRF_REJECTED', 'Request could not be verified');
    },
    challenge(req: FastifyRequest, reply: FastifyReply) {
      let nonce = req.cookies[config.AUTH_COOKIE_NAME + '_csrf'];
      if (!nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) {
        nonce = newToken();
        reply.setCookie(config.AUTH_COOKIE_NAME + '_csrf', nonce, options(reply));
      }
      return {
        csrfToken: csrfToken(nonce, req.cookies[config.AUTH_COOKIE_NAME] || '', config.APP_SECRET),
      };
    },
  };
}
export async function registerAuthRoutes(app: FastifyInstance, identity: AuthService) {
  const http = identityHttp(identity);
  const config = identity.config;
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/csrf', async (req, reply) => http.challenge(req, reply));
  app.post('/login', async (req, reply) => {
    http.csrf(req);
    const body = parse(loginSchema, req.body);
    const result = await identity.login(
      body.email,
      body.password,
      req.ip,
      req.headers['user-agent'] || '',
    );
    http.cookie(reply, result.raw);
    return { user: result.user };
  });
  app.get('/session', async (req) => {
    const context = await http.authenticated(req);
    return { user: await identity.profile(context), sessionId: context.sessionId };
  });
  app.post('/realtime-ticket', async (req) => {
    http.csrf(req);
    parse(z.object({}).strict(), req.body || {});
    return { ticket: await identity.issueRealtimeTicket(await http.authenticated(req)) };
  });
  app.post('/logout', async (req, reply) => {
    http.csrf(req);
    try {
      await identity.logout(await http.authenticated(req));
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 401) throw error;
    }
    http.clear(reply);
    return reply.code(204).send();
  });
  app.post('/password/recovery', async (req, reply) => {
    http.csrf(req);
    const body = parse(emailRequestSchema, req.body);
    await identity.requestRecovery(body.email, req.ip);
    return reply.code(202).send({ message: 'If eligible, an email will be sent' });
  });
  app.post('/password/reset', async (req, reply) => {
    http.csrf(req);
    if (!(await identity.rate(`token-ip:${req.ip}`, config.AUTH_TOKEN_IP_LIMIT, 60)))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Try again later');
    const body = parse(resetSchema, req.body);
    await identity.resetPassword(body.token, body.password);
    http.clear(reply);
    return reply.code(204).send();
  });
  app.post('/email/resend', async (req, reply) => {
    http.csrf(req);
    const body = parse(emailRequestSchema, req.body);
    await identity.requestVerification(body.email, req.ip);
    return reply.code(202).send({ message: 'If eligible, an email will be sent' });
  });
  app.post('/email/verify', async (req, reply) => {
    http.csrf(req);
    if (!(await identity.rate(`token-ip:${req.ip}`, config.AUTH_TOKEN_IP_LIMIT, 60)))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Try again later');
    const body = parse(tokenRequestSchema, req.body);
    await identity.consumeVerification(body.token);
    http.clear(reply);
    return reply.code(204).send();
  });
  app.post('/activation', async (req, reply) => {
    http.csrf(req);
    if (!(await identity.rate(`token-ip:${req.ip}`, config.AUTH_TOKEN_IP_LIMIT, 60)))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Try again later');
    const body = parse(activationSchema, req.body);
    await identity.consumeVerification(body.token, {
      password: body.password,
      firstName: body.firstName,
      legalVersion: body.legalAcceptance.version,
    });
    http.clear(reply);
    return reply.code(204).send();
  });
}
