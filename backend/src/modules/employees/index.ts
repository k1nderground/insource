import type { BackendModule } from '../contracts.js';
import { registerEmployeeRoutes } from './routes.js';
export { EmployeesService } from './service.js';
export const employeesModule: BackendModule = {
  name: 'employees',
  async register(app, context) {
    if (context.organizations) await registerEmployeeRoutes(app, context.organizations);
  },
};
