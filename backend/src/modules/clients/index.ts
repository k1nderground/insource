import type { BackendModule } from '../contracts.js';
import { registerClientRoutes } from './routes.js';
export { ClientsService } from './service.js';
export const clientsModule: BackendModule = {
  name: 'clients',
  async register(app, context) {
    if (context.organizations) await registerClientRoutes(app, context.organizations);
  },
};
