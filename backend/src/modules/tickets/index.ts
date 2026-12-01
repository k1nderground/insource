import type { BackendModule } from '../contracts.js';
import { registerTicketRoutes } from './routes.js';
export { TicketsService } from './service.js';
export const ticketsModule: BackendModule = {
  name: 'tickets',
  async register(app, context) {
    if (context.tickets) await registerTicketRoutes(app, context.tickets);
  },
};

export { syncClientTicketVisibility } from './integration.js';
