import type { HealthDependencies } from '../app.js';
import type { FastifyInstance } from 'fastify';
import type { AuthService } from './auth/index.js';
import type { EventEmitter } from 'node:events';
import type { OrganizationRuntime } from '../organization-runtime.js';
import type { TicketsService } from './tickets/index.js';
import type { ChatService } from './chat/index.js';
import type { NotificationsService } from './notifications/index.js';
export interface ModuleContext {
  health?: HealthDependencies;
  notifications?: NotificationsService;
  chat?: ChatService;
  tickets?: TicketsService;
  organizations?: OrganizationRuntime;
  events: EventEmitter;
  identity?: AuthService;
}
export interface BackendModule {
  name: string;
  register(app: FastifyInstance, context: ModuleContext): Promise<void>;
}
