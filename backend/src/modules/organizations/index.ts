import type { BackendModule } from '../contracts.js';
import { registerOrganizationRoutes } from './routes.js';
export { OrganizationsService } from './service.js';
export type {
  PaymentConfirmationProvider,
  VerifiedOrganizationPayment,
  OrganizationAccess,
} from './service.js';
export const organizationsModule: BackendModule = {
  name: 'organizations',
  async register(app, context) {
    if (context.organizations) await registerOrganizationRoutes(app, context.organizations);
  },
};
