import type { BackendModule } from '../contracts.js';
export const paymentsModule: BackendModule = {
  name: 'payments',
  async register() {
    /* Registered with the configured provider at the composition root. */
  },
};
export { paymentRuntime } from './runtime.js';
export { registerPaymentRoutes } from './routes.js';
