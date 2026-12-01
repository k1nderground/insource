import type { BackendModule } from '../contracts.js';
import { registerAuthRoutes } from './http.js';
export { AuthService } from './service.js';
export type { AuthContext } from './service.js';
export { identityHttp, parse } from './http.js';
export const authModule: BackendModule = {
  name: 'auth',
  async register(app, context) {
    if (context.identity) await registerAuthRoutes(app, context.identity);
  },
};
