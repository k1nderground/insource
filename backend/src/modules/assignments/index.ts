import type { BackendModule } from '../contracts.js';
export const assignmentsModule: BackendModule = {
  name: 'assignments',
  async register() {
    /* Public module boundary; implementation follows in later stages. */
  },
};

export { AssignmentsService } from './service.js';
