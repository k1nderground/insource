import { TariffsService } from './modules/tariffs/index.js';
import { SubscriptionsService, BillingAdministration } from './modules/subscriptions/index.js';
import { syncClientTicketVisibility } from './modules/tickets/index.js';
import type { Database } from './database/index.js';
import type { AuthService } from './modules/auth/index.js';
import {
  OrganizationsService,
  type PaymentConfirmationProvider,
} from './modules/organizations/index.js';
import { EmployeesService } from './modules/employees/index.js';
import { ClientsService } from './modules/clients/index.js';
import { CategoriesService } from './modules/categories/index.js';
export function createOrganizationRuntime(
  db: Database,
  auth: AuthService,
  payments?: PaymentConfirmationProvider,
) {
  const organizations: OrganizationsService = new OrganizationsService(
    db,
    auth,
    {
      ids: (user, role, tx) =>
        role === 'ORG_EMPLOYEE'
          ? employees.ids(user, tx)
          : role === 'CLIENT'
            ? clients.ids(user, tx)
            : Promise.resolve([]),
      employee: (...args) => employees.member(...args),
      client: (...args) => clients.member(...args),
      usage: (...args) => employees.usage(...args),
      createSeats: (...args) => employees.createSeats(...args),
    },
    payments,
  );
  const employees: EmployeesService = new EmployeesService(organizations);
  const clients: ClientsService = new ClientsService(organizations);
  const categories = new CategoriesService(organizations, employees);
  const tariffs = new TariffsService(db, auth),
    subscriptions = new SubscriptionsService(db, auth, tariffs, organizations),
    billingAdmin = new BillingAdministration(subscriptions);
  organizations.billing = subscriptions;
  auth.organizationArchived = (user, tx) => organizations.archivedAccount(user, tx);
  organizations.seedCategories = (org, tx) => categories.seedTemplates(org, tx);
  tariffs.onNotice = async (tx, tariffId, key, notice, details, actorId) => {
    for (const org of await subscriptions.tariffAudience(tariffId, tx))
      await billingAdmin.notice(tx, org, key + ':' + org, notice, details, actorId);
  };
  clients.onConnected = syncClientTicketVisibility;
  auth.onAccountVerified = async (user, tx) => {
    if (user.role === 'ORG_EMPLOYEE') await employees.verified(user.id, tx);
    if (user.role === 'ORG_DIRECTOR') {
      await organizations.directorVerified(user.id, tx);
      await subscriptions.directorVerified(user.id, tx);
    }
  };
  return { organizations, employees, clients, categories, tariffs, subscriptions, billingAdmin };
}
export type OrganizationRuntime = ReturnType<typeof createOrganizationRuntime>;
