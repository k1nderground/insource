import type { BackendModule } from '../contracts.js';
import { registerSubscriptionRoutes } from './routes.js';
export { SubscriptionsService } from './service.js';
export type {
  TrustedSubscriptionConfirmation,
  SubscriptionConfirmationProvider,
  SubscriptionOperation,
} from './service.js';
export { BillingAdministration } from './administration.js';
export const subscriptionsModule: BackendModule = {
  name: 'subscriptions',
  async register(app, context) {
    if (context.organizations) await registerSubscriptionRoutes(app, context.organizations);
  },
};
