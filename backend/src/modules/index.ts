import { authModule } from './auth/index.js';
import { usersModule } from './users/index.js';
import { organizationsModule } from './organizations/index.js';
import { employeesModule } from './employees/index.js';
import { clientsModule } from './clients/index.js';
import { ticketsModule } from './tickets/index.js';
import { assignmentsModule } from './assignments/index.js';
import { categoriesModule } from './categories/index.js';
import { chatModule } from './chat/index.js';
import { attachmentsModule } from './attachments/index.js';
import { notificationsModule } from './notifications/index.js';
import { tariffsModule } from './tariffs/index.js';
import { subscriptionsModule } from './subscriptions/index.js';
import { paymentsModule } from './payments/index.js';
import { administrationModule } from './administration/index.js';
import { supportModule } from './support/index.js';
import { exportsModule } from './exports/index.js';
import { ratingsModule } from './ratings/index.js';
import { auditModule } from './audit/index.js';
import type { BackendModule, ModuleContext } from './contracts.js';
import type { FastifyInstance } from 'fastify';
export const modules: BackendModule[] = [
  authModule,
  usersModule,
  organizationsModule,
  employeesModule,
  clientsModule,
  ticketsModule,
  assignmentsModule,
  categoriesModule,
  chatModule,
  attachmentsModule,
  notificationsModule,
  tariffsModule,
  subscriptionsModule,
  paymentsModule,
  administrationModule,
  supportModule,
  exportsModule,
  ratingsModule,
  auditModule,
];
export async function registerModules(app: FastifyInstance, context: ModuleContext) {
  const names = new Set<string>();
  for (const module of modules) {
    if (names.has(module.name)) throw new Error('Duplicate module');
    names.add(module.name);
    await app.register(async (scope) => module.register(scope, context), {
      prefix: `/api/v1/${module.name}`,
    });
  }
}
