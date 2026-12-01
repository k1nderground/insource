import { paymentRuntime, registerPaymentRoutes } from './modules/payments/index.js';
import { NotificationsService } from './modules/notifications/index.js';
import { resolve } from 'node:path';
import { ChatService } from './modules/chat/index.js';
import { AttachmentsService } from './modules/attachments/index.js';
import { LocalFileStorage } from './storage/index.js';
import Fastify, { LogController } from 'fastify';
import type { FastifyBaseLogger } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import type { AuthService } from './modules/auth/index.js';
import { EventEmitter } from 'node:events';
import { API_PREFIX } from '@insource/shared';
import type { Config } from './config.js';
import type { Logger } from 'pino';
import { AppError } from './errors.js';
import { registerModules } from './modules/index.js';
import { TicketsService } from './modules/tickets/index.js';
import type { OrganizationRuntime } from './organization-runtime.js';
export interface HealthDependencies {
  mysql(): Promise<unknown>;
  redis(): Promise<unknown>;
  worker?(): Promise<boolean>;
  storage?(): Promise<boolean>;
  queue?(): Promise<Record<string, number>>;
}
export async function buildApp(
  config: Config,
  logger: Logger,
  dependencies: HealthDependencies,
  identity?: AuthService,
  organizations?: OrganizationRuntime,
  events = new EventEmitter(),
  notificationChanged?: (userId: string) => void,
) {
  const app = Fastify({
    loggerInstance: logger as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1048576,
    requestTimeout: 10000,
    trustProxy: config.TRUST_PROXY_CIDRS.length ? config.TRUST_PROXY_CIDRS : false,
  });
  await app.register(cookie);
  await app.register(helmet);
  await app.register(cors, { origin: config.CORS_ORIGINS, credentials: true });
  await app.register(rateLimit, { max: config.HTTP_RATE_LIMIT, timeWindow: '1 minute' });
  app.addHook('onResponse', async (req, reply) => {
    logger.info(
      {
        requestId: req.id,
        method: req.method,
        route: req.routeOptions.url,
        status: reply.statusCode,
      },
      'Request completed',
    );
  });
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    const conflict = err.code === 'ER_DUP_ENTRY';
    const status = conflict
      ? 409
      : err instanceof AppError
        ? err.status
        : err.statusCode && err.statusCode < 500
          ? err.statusCode
          : 500;
    if (status >= 500)
      logger.error(
        {
          requestId: req.id,
          code:
            typeof err.code === 'string' && /^[A-Z0-9_]+$/.test(err.code) ? err.code : undefined,
        },
        'Request failed',
      );
    void reply.code(status).send({
      error: {
        code:
          err instanceof AppError
            ? err.code
            : conflict
              ? 'CONFLICT'
              : status === 500
                ? 'INTERNAL_ERROR'
                : 'REQUEST_ERROR',
        message:
          err instanceof AppError
            ? err.message
            : status === 500
              ? 'Internal server error'
              : 'Request rejected',
        requestId: req.id,
      },
    });
  });
  app.setNotFoundHandler((req, reply) => {
    void reply
      .code(404)
      .send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: req.id } });
  });
  app.get(`${API_PREFIX}/health/live`, async () => ({ status: 'ok', service: 'insource' }));
  app.get(`${API_PREFIX}/health/ready`, async (_req, reply) => {
    const results = await Promise.allSettled([dependencies.mysql(), dependencies.redis()]);
    const mysql = results[0]?.status === 'fulfilled';
    const redis = results[1]?.status === 'fulfilled';
    return reply.code(mysql && redis ? 200 : 503).send({
      status: mysql && redis ? 'ok' : 'degraded',
      service: 'insource',
      dependencies: { mysql, redis },
    });
  });
  const tickets = organizations
    ? new TicketsService(organizations, events, logger, async (source, target, actor, tx) => {
        if (!chat) throw new Error('Chat integration required');
        await chat.copyClientAttachments(source, target, actor, tx);
      })
    : undefined;
  const chat: ChatService | undefined =
    tickets && identity && organizations
      ? new ChatService(
          tickets,
          identity,
          new AttachmentsService(
            organizations.organizations.db,
            new LocalFileStorage({
              ...config,
              STORAGE_ROOT: resolve(config.STORAGE_ROOT, 'attachments'),
            }),
          ),
          events,
        )
      : undefined;
  const notifications =
    tickets && identity && organizations
      ? new NotificationsService(
          organizations.organizations.db,
          identity,
          tickets,
          organizations,
          notificationChanged,
        )
      : undefined;
  if (notifications) app.decorate('notificationsService', notifications);
  if (chat) app.decorate('chatService', chat);
  await registerModules(app, {
    events,
    identity,
    organizations,
    tickets,
    chat,
    notifications,
    health: dependencies,
  });
  const payments = organizations && paymentRuntime(config, organizations);
  if (payments && organizations) await registerPaymentRoutes(app, config, organizations, payments);
  return app;
}
