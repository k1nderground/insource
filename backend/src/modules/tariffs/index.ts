import type { BackendModule } from '../contracts.js';
import { registerTariffRoutes } from './routes.js';
export { TariffsService } from './service.js';
export const tariffsModule: BackendModule = {
  name: 'tariffs',
  async register(app, context) {
    if (context.organizations) await registerTariffRoutes(app, context.organizations.tariffs);
  },
};
