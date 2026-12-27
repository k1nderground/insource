import { avatarMaxBase64, validAvatar } from './avatar.js';
import { AppError } from '../../errors.js';
import type { FastifyInstance } from 'fastify';
import { profileUpdateSchema, changePasswordSchema, emailChangeSchema } from '@insource/shared';
import { z } from 'zod';
import { identityHttp, parse } from '../auth/index.js';
import type { AuthService } from '../auth/index.js';
export async function registerUserRoutes(app: FastifyInstance, identity: AuthService) {
  const http = identityHttp(identity);
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  app.get('/me', async (req) => ({ user: await identity.profile(await http.authenticated(req)) }));
  app.get('/me/avatar', async (req) => {
    const avatar = await identity.avatar(await http.authenticated(req));
    return { base64: avatar?.toString('base64') ?? null };
  });
  app.put('/me/avatar', { bodyLimit: avatarMaxBase64 + 64 }, async (req, reply) => {
    http.csrf(req);
    const actor = await http.authenticated(req);
    const { base64 } = parse(
      z.object({ base64: z.base64().max(avatarMaxBase64) }).strict(),
      req.body,
    );
    const jpeg = Buffer.from(base64, 'base64');
    if (!validAvatar(jpeg)) throw new AppError(400, 'INVALID_INPUT', 'Invalid avatar JPEG');
    await identity.setAvatar(actor, jpeg);
    return reply.code(204).send();
  });
  app.delete('/me/avatar', async (req, reply) => {
    http.csrf(req);
    await identity.setAvatar(await http.authenticated(req), null);
    return reply.code(204).send();
  });
  app.patch('/me', async (req) => {
    http.csrf(req);
    const body = parse(profileUpdateSchema, req.body);
    return { user: await identity.updateProfile(await http.authenticated(req), body) };
  });
  app.post('/me/password', async (req, reply) => {
    http.csrf(req);
    const body = parse(changePasswordSchema, req.body);
    await identity.changePassword(
      await http.authenticated(req),
      body.currentPassword,
      body.newPassword,
    );
    http.clear(reply);
    return reply.code(204).send();
  });
  app.post('/me/email-change', async (req, reply) => {
    http.csrf(req);
    const body = parse(emailChangeSchema, req.body);
    await identity.changeEmail(await http.authenticated(req), body.email, body.currentPassword);
    return reply.code(202).send({ message: 'Confirmation required at the new email' });
  });
  app.get('/me/sessions', async (req) => ({
    sessions: await identity.sessions(await http.authenticated(req)),
  }));
  app.delete('/me/sessions/:id', async (req, reply) => {
    http.csrf(req);
    const params = parse(z.object({ id: z.string().regex(/^[1-9][0-9]*$/) }), req.params);
    const context = await http.authenticated(req);
    await identity.revokeOwnSession(context, params.id);
    if (params.id === context.sessionId) http.clear(reply);
    return reply.code(204).send();
  });
  app.post('/:id/sessions/revoke', async (req, reply) => {
    http.csrf(req);
    const params = parse(z.object({ id: z.uuid() }), req.params);
    await identity.revokeUserSessions(await http.authenticated(req), params.id);
    return reply.code(204).send();
  });
}
