import type { BackendModule } from '../contracts.js';
import { registerCategoryRoutes } from './routes.js';
export { CategoriesService } from './service.js';
export const categoriesModule: BackendModule = {
  name: 'categories',
  async register(app, context) {
    if (context.organizations) await registerCategoryRoutes(app, context.organizations);
  },
};
