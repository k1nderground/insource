import type { BackendModule } from '../contracts.js';
import { registerUserRoutes } from './routes.js';
export { UsersService } from './service.js';
export type { UserRecord, BusinessAccountInput, ProvisioningGate } from './service.js';
export const usersModule: BackendModule = {
  name: 'users',
  async register(app, context) {
    if (context.identity) await registerUserRoutes(app, context.identity);
  },
};
