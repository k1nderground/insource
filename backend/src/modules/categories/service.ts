import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { CategoryView } from '@insource/shared';
import type { OrganizationsService } from '../organizations/index.js';
import type { EmployeesService } from '../employees/index.js';
import type { AuthContext } from '../auth/index.js';
import { tenantId, type TenantContext } from '../../tenancy/context.js';
import { AppError } from '../../errors.js';
import { appendOrganizationAudit } from '../audit/index.js';
export class CategoriesService {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly employees: EmployeesService,
  ) {}
  async seedTemplates(organizationId: string, tx: PoolConnection) {
    await tx.execute(
      'INSERT INTO ticket_categories(organization_id,name) SELECT ?,name FROM category_templates WHERE is_active=1',
      [organizationId],
    );
  }
  async rows(context: TenantContext, tx: PoolConnection): Promise<CategoryView[]> {
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT id,name FROM ticket_categories WHERE organization_id=? AND is_active=1 ORDER BY name',
      [tenantId(context)],
    );
    return rows.map((r) => ({ id: String(r.id), name: r.name }));
  }
  async ticketCategory(organizationId: string, id: string, tx: PoolConnection, active = false) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      `SELECT id,name,is_active FROM ticket_categories WHERE organization_id=? AND id=?${active ? ' AND is_active=1' : ''}`,
      [organizationId, id],
    );
    return rows[0] ? { id: String(rows[0].id), name: String(rows[0].name) } : null;
  }
  async list(actor: AuthContext, org: string) {
    return this.organizations.db.transaction(async (tx) => {
      const { context } = await this.organizations.access(actor, org, tx);
      return this.rows(context, tx);
    });
  }
  async create(actor: AuthContext, org: string, name: string) {
    return this.organizations.db.transaction(async (tx) => {
      const { context } = await this.organizations.access(actor, org, tx, true);
      await tx.execute(
        'INSERT INTO ticket_categories(organization_id,name,created_by) VALUES (?,?,?)',
        [tenantId(context), name, actor.user.id],
      );
      await appendOrganizationAudit(tx, 'organization.category.created', actor.user, context);
    });
  }
  async update(actor: AuthContext, org: string, id: string, name?: string) {
    return this.organizations.db.transaction(async (tx) => {
      const { context } = await this.organizations.access(actor, org, tx, true);
      const rows = await this.rows(context, tx);
      if (!rows.some((r) => r.id === id))
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found');
      await tx.execute(
        name
          ? 'UPDATE ticket_categories SET name=? WHERE organization_id=? AND id=?'
          : 'UPDATE ticket_categories SET is_active=0 WHERE organization_id=? AND id=?',
        name ? [name, tenantId(context), id] : [tenantId(context), id],
      );
      await appendOrganizationAudit(tx, 'organization.category.updated', actor.user, context);
    });
  }
  async assignments(context: TenantContext, tx: PoolConnection) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT a.organization_employee_id,a.category_id,a.is_recommended FROM organization_categories_employees a JOIN ticket_categories c ON c.id=a.category_id WHERE c.organization_id=? AND c.is_active=1',
      [tenantId(context)],
    );
    return rows;
  }
  async employeesList(actor: AuthContext, org: string) {
    return this.organizations.db.transaction(async (tx) => {
      const { context } = await this.organizations.managedAccess(actor, org, tx);
      const employees = await this.employees.listWithin(context, tx);
      const assignments = await this.assignments(context, tx);
      return employees.map((e) => ({
        ...e,
        categoryIds: assignments
          .filter((r) => String(r.organization_employee_id) === e.id)
          .map((r) => String(r.category_id)),
        recommendedIds: assignments
          .filter((r) => String(r.organization_employee_id) === e.id && r.is_recommended)
          .map((r) => String(r.category_id)),
      }));
    });
  }
  async assign(
    actor: AuthContext,
    org: string,
    employee: string,
    ids: string[],
    recommended: string[],
  ) {
    return this.organizations.db.transaction(async (tx) => {
      const { context } = await this.organizations.access(actor, org, tx, true);
      await this.employees.require(context, employee, tx);
      const available = await this.rows(context, tx);
      if (!ids.every((id) => available.some((r) => r.id === id)))
        throw new AppError(400, 'INVALID_CATEGORY', 'Category not in organization');
      await tx.execute(
        'DELETE a FROM organization_categories_employees a JOIN ticket_categories c ON c.id=a.category_id WHERE c.organization_id=? AND a.organization_employee_id=?',
        [tenantId(context), employee],
      );
      for (const id of ids)
        await tx.execute(
          'INSERT INTO organization_categories_employees(category_id,organization_employee_id,is_recommended) VALUES (?,?,?)',
          [id, employee, recommended.includes(id)],
        );
      await appendOrganizationAudit(
        tx,
        'organization.employee.categories.updated',
        actor.user,
        context,
      );
    });
  }
}
