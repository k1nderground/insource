import type { BackendModule } from '../contracts.js';
import { registerNotificationRoutes } from './routes.js';
export { appendNotificationEvent } from './outbox.js';
export { NotificationsService } from './service.js';
export { NotificationDelivery } from './delivery.js';
export const notificationsModule: BackendModule = {
  name: 'notifications',
  async register(app, context) {
    if (context.notifications) await registerNotificationRoutes(app, context.notifications);
  },
};
