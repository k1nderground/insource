import { appendIdentityAudit } from '../audit/index.js';
import { UserRepository } from './repository.js';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Database } from '../../database/index.js';
import type { Role, UserProfile } from '@insource/shared';
import { z } from 'zod';
import { emailSchema, rolePermissions } from '@insource/shared';
import { AppError } from '../../errors.js';
export interface UserRecord extends RowDataPacket {
  id: string;
  public_id: string;
  role: Role;
  email: string;
  email_normalized: string;
  password_hash: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  company_name: string | null;
  email_verified_at: Date | null;
  status: 'PENDING' | 'ACTIVE' | 'BLOCKED' | 'DELETED';
  blocked_reason: string | null;
  failed_login_count: number;
  consecutive_lockouts: number;
  locked_until: Date | null;
  must_reset_password: number;
}
export interface BusinessAccountInput {
  flow: 'DIRECTOR_PAYMENT' | 'DIRECTOR_TRIAL' | 'EMPLOYEE_ORGANIZATION' | 'CLIENT_ORGANIZATION';
  email: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  organizationId?: string;
  phone?: string;
  reference: string;
}
export interface ProvisioningGate {
  authorize(input: BusinessAccountInput, tx: PoolConnection): Promise<boolean>;
  attach(userId: string, input: BusinessAccountInput, tx: PoolConnection): Promise<void>;
}
export class UsersService {
  private readonly repository = new UserRepository();
  constructor(
    private readonly db: Database,
    private readonly gate?: ProvisioningGate,
  ) {}
  byEmail = this.repository.byEmail.bind(this.repository);
  byId = this.repository.byId.bind(this.repository);
  byPublicId = this.repository.byPublicId.bind(this.repository);
  profile(user: UserRecord): UserProfile {
    return {
      id: user.public_id,
      email: user.email,
      role: user.role,
      firstName: user.first_name,
      lastName: user.last_name,
      phone: user.phone,
      companyName: user.company_name,
      emailVerified: !!user.email_verified_at,
      status: user.status === 'BLOCKED' ? 'BLOCKED' : 'ACTIVE',
      readOnly: user.status === 'BLOCKED',
      blockedReason: user.status === 'BLOCKED' ? user.blocked_reason : null,
      mustChangePassword: !!user.must_reset_password,
      permissions: rolePermissions[user.role],
    };
  }
  async avatar(id: string) {
    const [rows] = await this.db.pool.execute<(RowDataPacket & { jpeg: Buffer })[]>(
      'SELECT jpeg FROM user_avatars WHERE user_id = ?',
      [id],
    );
    return rows[0]?.jpeg ?? null;
  }
  async setAvatar(id: string, jpeg: Buffer | null, tx: PoolConnection) {
    if (jpeg)
      await tx.execute(
        'INSERT INTO user_avatars (user_id, jpeg) VALUES (?, ?) ON DUPLICATE KEY UPDATE jpeg = ?',
        [id, jpeg, jpeg],
      );
    else await tx.execute('DELETE FROM user_avatars WHERE user_id = ?', [id]);
  }
  updateProfile = this.repository.updateProfile.bind(this.repository);
  security = this.repository.security.bind(this.repository);
  markLogin = this.repository.markLogin.bind(this.repository);
  password = this.repository.password.bind(this.repository);
  verifyEmail = this.repository.verifyEmail.bind(this.repository);
  private createPending = this.repository.createPending.bind(this.repository);
  async provision(
    input: BusinessAccountInput,
    deliverActivation: (user: UserRecord, tx: PoolConnection) => Promise<void>,
    transaction?: PoolConnection,
    gate: ProvisioningGate | undefined = this.gate,
  ) {
    if (!gate)
      throw new AppError(
        403,
        'BUSINESS_APPROVAL_REQUIRED',
        'Provisioning requires an approved organization business flow',
      );
    const parsed = z
      .object({
        flow: z.enum([
          'DIRECTOR_PAYMENT',
          'DIRECTOR_TRIAL',
          'EMPLOYEE_ORGANIZATION',
          'CLIENT_ORGANIZATION',
        ]),
        email: emailSchema,
        organizationId: z
          .string()
          .regex(/^[1-9][0-9]*$/)
          .optional(),
        reference: z.string().min(1).max(190),
        firstName: z.string().trim().min(1).max(100).optional(),
        lastName: z.string().trim().min(1).max(100).optional(),
        companyName: z.string().trim().min(1).max(190).optional(),
        phone: z.string().trim().max(32).optional(),
      })
      .strict()
      .safeParse(input);
    if (
      !parsed.success ||
      (!['DIRECTOR_PAYMENT', 'DIRECTOR_TRIAL'].includes(parsed.data.flow) &&
        !parsed.data.organizationId)
    )
      throw new AppError(400, 'INVALID_PROVISIONING', 'Invalid provisioning context');
    input = parsed.data;
    const role = {
      DIRECTOR_PAYMENT: 'ORG_DIRECTOR',
      DIRECTOR_TRIAL: 'ORG_DIRECTOR',
      EMPLOYEE_ORGANIZATION: 'ORG_EMPLOYEE',
      CLIENT_ORGANIZATION: 'CLIENT',
    }[input.flow] as Role;
    if (role === 'CLIENT' && (!input.firstName || !input.lastName || !input.companyName))
      throw new AppError(400, 'INVALID_PROVISIONING', 'Client name and company required');
    const run = async (tx: PoolConnection) => {
      if (!(await gate.authorize(input, tx)))
        throw new AppError(403, 'BUSINESS_APPROVAL_REQUIRED', 'Business approval required');
      const user = await this.createPending(input.email, role, tx, input);
      await gate.attach(user.id, input, tx);
      await deliverActivation(user, tx);
      return { id: user.public_id };
    };
    return transaction ? run(transaction) : this.db.transaction(run);
  }

  ticketIdentities = this.repository.ticketIdentities.bind(this.repository);
  async summaries(ids: string[], tx: PoolConnection) {
    return this.repository.summaries(ids, tx);
  }

  async bootstrap(email: string, deliver: (user: UserRecord, tx: PoolConnection) => Promise<void>) {
    return this.db.transaction(async (tx) => {
      const [locks] = await tx.query<RowDataPacket[]>(
        "SELECT id FROM platform_settings WHERE setting_group = 'security' AND setting_key = 'identity_bootstrap_lock' FOR UPDATE",
      );
      if (locks.length !== 1)
        throw new AppError(503, 'BOOTSTRAP_UNAVAILABLE', 'Bootstrap migration required');
      const [rows] = await tx.query<RowDataPacket[]>(
        "SELECT id FROM users WHERE role = 'PLATFORM_ADMIN' LIMIT 1",
      );
      if (rows.length)
        throw new AppError(409, 'BOOTSTRAP_ALREADY_USED', 'An administrator already exists');
      const user = await this.createPending(email, 'PLATFORM_ADMIN', tx);
      await deliver(user, tx);
      await appendIdentityAudit(tx, 'identity.bootstrap', undefined, user.id);
      return { id: user.public_id };
    });
  }
  async createSupport(email: string, tx: PoolConnection) {
    return this.createPending(email, 'PLATFORM_SUPPORT', tx);
  }

  async administrativeState(
    user: UserRecord,
    target: 'ACTIVE' | 'BLOCKED' | 'DELETED',
    actorId: string,
    reason: string,
    tx: PoolConnection,
  ) {
    if (
      user.role === 'PLATFORM_ADMIN' ||
      user.id === actorId ||
      (user.role === 'ORG_DIRECTOR' && target === 'DELETED')
    )
      throw new AppError(409, 'ADMIN_STATE_FORBIDDEN', 'This account cannot be changed here');
    if (user.status === target) return false;
    if (
      user.status === 'DELETED' ||
      (target === 'ACTIVE' && user.status !== 'BLOCKED') ||
      (target === 'BLOCKED' && user.status !== 'ACTIVE')
    )
      throw new AppError(409, 'INVALID_ACCOUNT_STATE', 'Invalid account state transition');

    await tx.execute(
      `UPDATE users SET status=?,blocked_reason=?,blocked_by=?,blocked_at=IF(?='BLOCKED',UTC_TIMESTAMP(3),NULL),
       deleted_reason=?,deleted_at=IF(?='DELETED',UTC_TIMESTAMP(3),NULL) WHERE id=?`,
      [
        target,
        target === 'BLOCKED' ? reason : null,
        target === 'BLOCKED' ? actorId : null,
        target,
        target === 'DELETED' ? reason : null,
        target,
        user.id,
      ],
    );
    return true;
  }
  // Called only by future administration through a public contract; no HTTP endpoint yet.
  async block(id: string, reason: string) {
    if (!reason.trim() || reason.length > 1000)
      throw new AppError(400, 'REASON_REQUIRED', 'Blocking reason required');
    await this.db.transaction(async (tx) => {
      await this.byId(id, tx);
      await tx.execute(
        "UPDATE users SET status = 'BLOCKED', blocked_reason = ?, blocked_at = UTC_TIMESTAMP(3) WHERE id = ?",
        [reason, id],
      );
      await appendIdentityAudit(tx, 'identity.account.blocked', undefined, id);
    });
  }
}
