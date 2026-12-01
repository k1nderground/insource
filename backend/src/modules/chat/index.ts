import type { BackendModule } from '../contracts.js';
import { registerChatRoutes } from './routes.js';
export { ChatService } from './service.js';
export type { ChatScope } from './service.js';
export const chatModule: BackendModule = {
  name: 'chat',
  async register(app, context) {
    if (context.chat) await registerChatRoutes(app, context.chat);
  },
};
