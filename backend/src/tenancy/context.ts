import { AppError } from '../errors.js';
const verified = Symbol('verified tenant');
export interface Principal {
  userId: string;
  level: 'organization' | 'platform-admin' | 'platform-support';
}
export interface TenantContext {
  readonly organizationId: string;
  readonly principal: Principal;
  readonly [verified]: true;
}
export interface MembershipAccess {
  canAccess(principal: Principal, organizationId: string): Promise<boolean>;
}
export async function resolveTenant(
  principal: Principal | undefined,
  organizationId: string,
  access: MembershipAccess,
): Promise<TenantContext> {
  if (!principal) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  if (!/^[1-9][0-9]*$/.test(organizationId))
    throw new AppError(400, 'INVALID_ORGANIZATION', 'Invalid organization');
  if (!(await access.canAccess(principal, organizationId)))
    throw new AppError(403, 'FORBIDDEN', 'Organization access denied');
  return Object.freeze({ organizationId, principal, [verified]: true as const });
}
// Repository methods must require this context; do not accept arbitrary client IDs.
export function tenantId(context: TenantContext): string {
  if (!context || context[verified] !== true)
    throw new AppError(403, 'TENANT_REQUIRED', 'Verified tenant context required');
  return context.organizationId;
}
// No default membership provider: protected endpoints remain unavailable until stage 2.
