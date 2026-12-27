import { platformPolicy } from '../../platform-policy.js';
import { appendAdminAudit } from '../audit/index.js';
import { AuthRepository } from './repository.js';
import { appendIdentityAudit } from '../audit/index.js';
import { resolveTenant } from '../../tenancy/context.js';
import type { MembershipAccess } from '../../tenancy/context.js';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Redis } from 'ioredis';
import type { Config } from '../../config.js';
import type { Database } from '../../database/index.js';
import type { ProfileUpdate, Permission } from '@insource/shared';
import { hasPermission } from '@insource/shared';
import type {
  UsersService,
  UserRecord,
  BusinessAccountInput,
  ProvisioningGate,
} from '../users/index.js';
import { Passwords } from '../../security/password.js';
import { newToken, tokenHash } from '../../security/tokens.js';
import { MailService } from '../../mail/service.js';
import { AppError } from '../../errors.js';
export interface AuthContext {
  user: UserRecord;
  sessionId: string;
  sessionHash: string;
}
interface SessionRecord extends RowDataPacket {
  id: string;
  user_id: string;
  expires_at: Date | null;
  terminated_at: Date | null;
}
interface LinkRecord extends RowDataPacket {
  id: string;
  user_id: string;
  email: string;
  expires_at: Date;
  used_at: Date | null;
  purpose: 'VERIFY_EMAIL' | 'CHANGE_EMAIL' | 'ACTIVATE_ACCOUNT';
}
const invalidLogin = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
const invalidLink = () =>
  new AppError(400, 'INVALID_LINK', 'Link is invalid, expired or already used');
export class AuthService {
  readonly passwords: Passwords;
  private readonly mail: MailService;
  private readonly repository: AuthRepository;
  private dummy = '';
  onAccountVerified?: (user: UserRecord, tx: PoolConnection) => Promise<void>;
  constructor(
    readonly config: Config,
    private readonly db: Database,
    private readonly redis: Redis,
    readonly users: UsersService,
  ) {
    this.repository = new AuthRepository(db);
    this.passwords = new Passwords(config.AUTH_ARGON_MEMORY);
    this.mail = new MailService(config);
  }
  organizationArchived?: (user: UserRecord, tx: PoolConnection) => Promise<boolean>;
  private async effectiveUser(user: UserRecord, tx: PoolConnection): Promise<UserRecord> {
    return user.status === 'ACTIVE' && (await this.organizationArchived?.(user, tx))
      ? { ...user, status: 'BLOCKED' }
      : user;
  }
  private async hashPassword(password: string, personalData: string[], tx?: PoolConnection) {
    const minimum = await platformPolicy(tx ?? this.db.pool, 'minimum_password_length');
    if (password.length < minimum)
      throw new AppError(
        400,
        'PASSWORD_POLICY',
        'Password must contain at least ' + minimum + ' characters',
      );
    return this.passwords.hash(password, personalData);
  }
  async initialize() {
    this.dummy = await this.passwords.dummyHash();
  }
  async rate(key: string, max: number, seconds: number) {
    try {
      const count = await this.redis.eval(
        "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
        1,
        `identity:${tokenHash(key + this.config.APP_SECRET)}`,
        seconds,
      );
      return Number(count) <= max;
    } catch {
      throw new AppError(503, 'IDENTITY_UNAVAILABLE', 'Authentication service unavailable');
    }
  }
  async login(email: string, password: string, ip: string, agent: string) {
    if (!(await this.rate(`login-ip:${ip}`, this.config.AUTH_IP_LIMIT, 60)))
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Try again later');
    const raw = newToken();
    const result = await this.db.transaction(async (tx) => {
      const user = await this.users.byEmail(email, tx);
      const valid = await this.passwords.verify(user?.password_hash || this.dummy, password);
      let accepted = false;
      if (
        user &&
        ['ACTIVE', 'BLOCKED'].includes(user.status) &&
        user.email_verified_at &&
        user.password_hash
      ) {
        const locked = !!user.locked_until && user.locked_until.getTime() > Date.now();
        if (!locked && Number(user.consecutive_lockouts) < 3) {
          if (valid) accepted = true;
          else {
            const failures = Number(user.failed_login_count) + 1;
            const lockout = failures >= (await platformPolicy(tx, 'failed_login_limit'));
            await this.users.security(
              user.id,
              {
                failures: lockout ? 0 : failures,
                lockouts: Number(user.consecutive_lockouts) + (lockout ? 1 : 0),
                lockedUntil: lockout ? new Date(Date.now() + 15 * 60000) : null,
              },
              tx,
            );
            if (lockout && Number(user.consecutive_lockouts) + 1 >= 3)
              await this.repository.execute('endSessionsForSecurity', [user.id], tx);
          }
        }
      }
      await this.repository.execute('recordLoginAttempt', [email, ip, accepted ? 1 : 0], tx);
      if (!accepted || !user) return undefined;
      await this.repository.execute('endPreviousSession', [user.id], tx);
      await this.repository.execute(
        'createSession',
        [user.id, tokenHash(raw), ip, agent.slice(0, 512)],
        tx,
      );
      await this.users.markLogin(user.id, tx);
      await appendIdentityAudit(tx, 'identity.login', user);
      return this.users.profile(await this.effectiveUser(user, tx));
    });
    if (!result) throw invalidLogin();
    return { raw, user: result };
  }
  async authenticate(raw: string | undefined): Promise<AuthContext> {
    if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw))
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    return this.authenticateHash(tokenHash(raw));
  }
  async revalidate(context: AuthContext) {
    return this.authenticateHash(context.sessionHash);
  }
  async issueRealtimeTicket(context: AuthContext) {
    await this.revalidate(context);
    const raw = newToken();
    await this.redis.set('identity:ws:' + tokenHash(raw), context.sessionHash, 'EX', 30);
    return raw;
  }
  async consumeRealtimeTicket(raw: unknown) {
    if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw))
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    const hash = await this.redis.getdel('identity:ws:' + tokenHash(raw));
    if (!hash) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    return this.authenticateHash(hash);
  }
  private async authenticateHash(hash: string): Promise<AuthContext> {
    const result = await this.db.transaction(async (tx) => {
      const [candidates] = await this.repository.execute<SessionRecord[]>(
        'sessionOwner',
        [hash],
        tx,
      );
      const candidate = candidates[0];
      if (!candidate) return undefined;
      const user = await this.users.byId(String(candidate.user_id), tx);
      if (!user) return undefined;
      const [sessions] = await this.repository.execute<SessionRecord[]>(
        'sessionByHashForUpdate',
        [hash],
        tx,
      );
      const session = sessions[0];
      if (!session || session.terminated_at) return undefined;
      if (
        !['ACTIVE', 'BLOCKED'].includes(user.status) ||
        Number(user.consecutive_lockouts) >= 3 ||
        !user.email_verified_at ||
        (session.expires_at && session.expires_at.getTime() <= Date.now())
      ) {
        await this.repository.execute('endExpiredSession', [session.id], tx);
        return undefined;
      }
      await this.repository.execute('touchSession', [session.id], tx);
      return {
        user: await this.effectiveUser(user, tx),
        sessionId: String(session.id),
        sessionHash: hash,
      };
    });
    if (!result) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    return result;
  }
  authorize(context: AuthContext, permission: Permission, write = false, allowForced = false) {
    if (!hasPermission(context.user.role, permission))
      throw new AppError(403, 'FORBIDDEN', 'Permission denied');
    if (write && context.user.status === 'BLOCKED')
      throw new AppError(403, 'ACCOUNT_READ_ONLY', 'Account is read-only');
    if (context.user.must_reset_password && !allowForced)
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Password change required');
  }
  async writable(context: AuthContext, tx: PoolConnection, allowForced = false) {
    const user = await this.users.byId(context.user.id, tx);
    const [sessions] = await this.repository.execute<SessionRecord[]>(
      'sessionByIdForUpdate',
      [context.sessionId, context.sessionHash],
      tx,
    );
    const session = sessions[0];
    if (
      !user ||
      !['ACTIVE', 'BLOCKED'].includes(user.status) ||
      !session ||
      session.terminated_at ||
      (session.expires_at && session.expires_at.getTime() <= Date.now())
    )
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    if ((await this.effectiveUser(user, tx)).status === 'BLOCKED')
      throw new AppError(403, 'ACCOUNT_READ_ONLY', 'Account is read-only');
    if (user.must_reset_password && !allowForced)
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Password change required');
    return user;
  }
  async logout(context: AuthContext) {
    await this.db.transaction(async (tx) => {
      await this.users.byId(context.user.id, tx);
      await this.repository.execute('logoutOwnedSession', [context.sessionId, context.user.id], tx);
      await appendIdentityAudit(tx, 'identity.logout', context.user);
    });
  }
  async profile(context: AuthContext) {
    return this.users.profile(context.user);
  }
  avatar(context: AuthContext) {
    return this.users.avatar(context.user.id);
  }
  async setAvatar(context: AuthContext, data: Buffer | null) {
    this.authorize(context, 'profile.update.own', true);
    await this.db.transaction(async (tx) => {
      const user = await this.writable(context, tx);
      await this.users.setAvatar(user.id, data, tx);
      await appendIdentityAudit(tx, 'identity.profile.updated', user);
    });
  }
  async updateProfile(context: AuthContext, patch: ProfileUpdate) {
    this.authorize(context, 'profile.update.own', true);
    return this.db.transaction(async (tx) => {
      const user = await this.writable(context, tx);
      await this.users.updateProfile(user.id, patch, tx);
      await appendIdentityAudit(tx, 'identity.profile.updated', user);
      return this.users.profile((await this.users.byId(user.id, tx))!);
    });
  }
  private async revoke(
    userId: string,
    tx: PoolConnection,
    reason: 'PASSWORD_CHANGE' | 'ADMIN_ACTION' = 'PASSWORD_CHANGE',
  ) {
    await this.repository.execute('revokeUserSessions', [reason, userId], tx);
  }
  private async invalidateLinks(userId: string, tx: PoolConnection) {
    await this.repository.execute('invalidateResetLinks', [userId], tx);
    await this.repository.execute('invalidateVerificationLinks', [userId], tx);
  }
  async changePassword(context: AuthContext, current: string, next: string) {
    this.authorize(context, 'password.change.own', true, true);
    await this.db.transaction(async (tx) => {
      const user = await this.writable(context, tx, true);
      if (!user.password_hash || !(await this.passwords.verify(user.password_hash, current)))
        throw new AppError(400, 'CURRENT_PASSWORD_INVALID', 'Current password is invalid');
      const hash = await this.hashPassword(next, [user.email, user.first_name || ''], tx);
      await this.users.password(user.id, hash, tx);
      await this.revoke(user.id, tx);
      await appendIdentityAudit(tx, 'identity.credentials.updated', user);
      await this.invalidateLinks(user.id, tx);
    });
  }
  /** Internal communication modules bind delivery to the owner's current login, never to a browser-provided session ID. */
  async activeSessionId(userId: string, tx: PoolConnection): Promise<string | null> {
    const [rows] = await this.repository.execute<RowDataPacket[]>('activeSessions', [userId], tx);
    return rows[0] ? String(rows[0].id) : null;
  }
  async sessions(context: AuthContext) {
    this.authorize(context, 'sessions.read.own');
    const [rows] = await this.repository.execute<RowDataPacket[]>('activeSessions', [
      context.user.id,
    ]);
    return rows.map((row) => ({
      id: String(row.id),
      current: String(row.id) === context.sessionId,
      ip: row.ip,
      userAgent: row.user_agent,
      createdAt: row.created_at,
      lastActivityAt: row.last_activity_at,
      expiresAt: row.expires_at,
    }));
  }
  async revokeOwnSession(context: AuthContext, id: string) {
    this.authorize(context, 'sessions.revoke.own', true);
    await this.db.transaction(async (tx) => {
      await this.writable(context, tx);
      await this.repository.execute('logoutOwnedSession', [id, context.user.id], tx);
      await appendIdentityAudit(tx, 'identity.session.revoked', context.user);
    });
  }
  async revokeUserSessions(context: AuthContext, publicId: string) {
    this.authorize(context, 'sessions.revoke.any', true);
    await this.db.transaction(async (tx) => {
      const actor = await this.writable(context, tx);
      this.authorize({ ...context, user: actor }, 'sessions.revoke.any', true);
      const target = await this.users.byPublicId(publicId, tx);
      if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found');
      await this.revoke(target.id, tx, 'ADMIN_ACTION');
      await appendIdentityAudit(tx, 'identity.sessions.revoked', context.user, target.id);
    });
  }
  private async verification(
    user: UserRecord,
    tx: PoolConnection,
    purpose: LinkRecord['purpose'],
    email = user.email,
  ) {
    const [last] = await this.repository.execute<RowDataPacket[]>(
      'recentVerification',
      [user.id],
      tx,
    );
    if (last.length) return false;
    await this.repository.execute('invalidateVerificationLinks', [user.id], tx);
    const raw = newToken();
    await this.repository.execute(
      'createVerification',
      [user.id, email, tokenHash(raw), purpose],
      tx,
    );
    await this.mail.enqueue(tx, email, purpose, raw);
    return true;
  }
  async requestVerification(email: string, ip: string) {
    if (
      !(await this.rate(`mail-ip:${ip}`, this.config.AUTH_MAIL_IP_LIMIT, 300)) ||
      !(await this.rate(`verification-email:${email}`, 1, 300))
    )
      return;
    await this.db.transaction(async (tx) => {
      const user = await this.users.byEmail(email, tx);
      if (!user || user.status !== 'PENDING') return;
      await this.verification(user, tx, user.password_hash ? 'VERIFY_EMAIL' : 'ACTIVATE_ACCOUNT');
    });
  }
  async changeEmail(context: AuthContext, email: string, password: string) {
    this.authorize(context, 'profile.update.own', true);
    return this.db.transaction(async (tx) => {
      const user = await this.writable(context, tx);
      if (!user.password_hash || !(await this.passwords.verify(user.password_hash, password)))
        throw new AppError(400, 'CURRENT_PASSWORD_INVALID', 'Current password is invalid');
      if (email === user.email_normalized)
        throw new AppError(400, 'EMAIL_UNCHANGED', 'Choose a different email');
      if (!(await this.verification(user, tx, 'CHANGE_EMAIL', email)))
        throw new AppError(429, 'MAIL_COOLDOWN', 'Try again in five minutes');
    });
  }
  async consumeVerification(
    raw: string,
    activation?: { password: string; firstName: string; legalVersion?: string },
  ) {
    const [initial] = await this.repository.execute<LinkRecord[]>('verificationOwner', [
      tokenHash(raw),
    ]);
    if (!initial[0]) throw invalidLink();
    try {
      await this.db.transaction(async (tx) => {
        const user = await this.users.byId(String(initial[0]!.user_id), tx);
        const [rows] = await this.repository.execute<LinkRecord[]>(
          'verificationForUpdate',
          [tokenHash(raw)],
          tx,
        );
        const link = rows[0];
        if (
          !user ||
          !link ||
          link.used_at ||
          link.expires_at.getTime() <= Date.now() ||
          !['PENDING', 'ACTIVE'].includes((await this.effectiveUser(user, tx)).status)
        )
          throw invalidLink();
        if (link.purpose === 'ACTIVATE_ACCOUNT') {
          if (
            !activation ||
            user.status !== 'PENDING' ||
            user.password_hash ||
            user.email_normalized !== link.email.toLowerCase()
          )
            throw invalidLink();
          const hash = await this.hashPassword(
            activation.password,
            [user.email, activation.firstName, user.last_name || '', user.company_name || ''],
            tx,
          );
          await this.users.password(user.id, hash, tx);
          await this.users.updateProfile(user.id, { firstName: activation.firstName }, tx);
          if (activation.legalVersion)
            await this.recordRegistrationAcceptance(user.id, activation.legalVersion, tx);
        } else if (
          activation ||
          (link.purpose === 'VERIFY_EMAIL' &&
            (!user.password_hash || user.email_normalized !== link.email.toLowerCase()))
        )
          throw invalidLink();
        if (link.purpose === 'CHANGE_EMAIL' && user.status !== 'ACTIVE') throw invalidLink();
        await this.users.verifyEmail(user, link.email.toLowerCase(), true, tx);
        await this.onAccountVerified?.(user, tx);
        await this.invalidateLinks(user.id, tx);
        await this.revoke(user.id, tx);
        await appendIdentityAudit(tx, 'identity.credentials.updated', user);
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw invalidLink();
      throw error;
    }
  }
  async requestRecovery(email: string, ip: string) {
    if (
      !(await this.rate(`mail-ip:${ip}`, this.config.AUTH_MAIL_IP_LIMIT, 300)) ||
      !(await this.rate(`recovery-email:${email}`, 1, 300))
    )
      return;
    await this.db.transaction(async (tx) => {
      const user = await this.users.byEmail(email, tx);
      if (
        !user ||
        (await this.effectiveUser(user, tx)).status !== 'ACTIVE' ||
        !user.email_verified_at
      )
        return;
      const [last] = await this.repository.execute<RowDataPacket[]>(
        'recentRecovery',
        [user.id],
        tx,
      );
      if (last.length) return;
      await this.repository.execute('invalidateResetLinks', [user.id], tx);
      const raw = newToken();
      await this.repository.execute('createRecovery', [user.id, tokenHash(raw), ip], tx);
      await this.mail.enqueue(tx, user.email, 'PASSWORD_RESET', raw);
    });
  }
  async resetPassword(raw: string, password: string) {
    const [initial] = await this.repository.execute<LinkRecord[]>('recoveryOwner', [
      tokenHash(raw),
    ]);
    if (!initial[0]) throw invalidLink();
    await this.db.transaction(async (tx) => {
      const user = await this.users.byId(String(initial[0]!.user_id), tx);
      const [rows] = await this.repository.execute<LinkRecord[]>(
        'recoveryForUpdate',
        [tokenHash(raw)],
        tx,
      );
      const token = rows[0];
      if (
        !user ||
        (await this.effectiveUser(user, tx)).status !== 'ACTIVE' ||
        !user.email_verified_at ||
        !token ||
        token.used_at ||
        token.expires_at.getTime() <= Date.now()
      )
        throw invalidLink();
      const hash = await this.hashPassword(
        password,
        [user.email, user.first_name || '', user.last_name || '', user.company_name || ''],
        tx,
      );
      await this.users.password(user.id, hash, tx);
      await this.revoke(user.id, tx);
      await appendIdentityAudit(tx, 'identity.credentials.updated', user);
      await this.invalidateLinks(user.id, tx);
    });
  }
  async organizationContext(
    context: AuthContext,
    organizationId: string,
    memberships: MembershipAccess,
  ) {
    this.authorize(context, 'profile.read.own');
    const level =
      context.user.role === 'PLATFORM_ADMIN'
        ? 'platform-admin'
        : context.user.role === 'PLATFORM_SUPPORT'
          ? 'platform-support'
          : 'organization';
    return resolveTenant({ userId: context.user.id, level }, organizationId, memberships);
  }
  async createSupportAccount(context: AuthContext, email: string, reason: string) {
    return this.db.transaction(async (tx) => {
      const actor = await this.writable(context, tx);
      this.authorize({ ...context, user: actor }, 'platform.write', true);
      const account = await this.users.createSupport(email, tx);
      await this.verification(account, tx, 'ACTIVATE_ACCOUNT');
      await appendAdminAudit(
        tx,
        'admin.support.created',
        actor,
        { type: 'USER', id: account.id },
        reason,
        null,
        { role: account.role, status: account.status },
      );
      return { id: account.public_id };
    });
  }

  async administerAccount(
    context: AuthContext,
    id: string,
    operation: 'BLOCK' | 'UNBLOCK' | 'DELETE' | 'REVOKE_SESSIONS' | 'RESET_PASSWORD',
    reason: string,
    ip: string,
  ) {
    return this.db.transaction(async (tx) => {
      const actor = await this.writable(context, tx);
      this.authorize({ ...context, user: actor }, 'platform.write', true);
      const target = await this.users.byPublicId(id, tx);
      if (!target) throw new AppError(404, 'NOT_FOUND', 'User not found');
      if (target.role === 'PLATFORM_ADMIN')
        throw new AppError(409, 'ADMIN_STATE_FORBIDDEN', 'Platform administrator is protected');
      const entity = { type: 'USER', id: target.id };
      if (operation === 'REVOKE_SESSIONS') {
        await this.revoke(target.id, tx, 'ADMIN_ACTION');
        await appendAdminAudit(tx, 'admin.user.sessions_revoked', actor, entity, reason);
        return;
      }
      if (operation === 'RESET_PASSWORD') {
        if (target.status !== 'ACTIVE' || !target.email_verified_at)
          throw new AppError(
            409,
            'RECOVERY_UNAVAILABLE',
            'An active account with verified email is required',
          );
        const [recent] = await this.repository.execute<RowDataPacket[]>(
          'recentRecovery',
          [target.id],
          tx,
        );
        if (recent.length) throw new AppError(429, 'MAIL_COOLDOWN', 'Try again in five minutes');
        await this.repository.execute('invalidateResetLinks', [target.id], tx);
        const raw = newToken();
        await this.repository.execute('createRecovery', [target.id, tokenHash(raw), ip], tx);
        await this.mail.enqueue(tx, target.email, 'PASSWORD_RESET', raw);
        await appendAdminAudit(tx, 'admin.user.password_reset_requested', actor, entity, reason);
        return;
      }
      const state = { BLOCK: 'BLOCKED', UNBLOCK: 'ACTIVE', DELETE: 'DELETED' }[operation] as
        'BLOCKED' | 'ACTIVE' | 'DELETED';
      if (!(await this.users.administrativeState(target, state, actor.id, reason, tx))) return;
      if (state !== 'ACTIVE') await this.revoke(target.id, tx, 'ADMIN_ACTION');
      if (state === 'DELETED') await this.invalidateLinks(target.id, tx);
      await appendAdminAudit(
        tx,
        'admin.user.' + operation.toLowerCase(),
        actor,
        entity,
        reason,
        { status: target.status },
        { status: state },
      );
    });
  }

  async bootstrap(email: string) {
    return this.users.bootstrap(email, (user, tx) =>
      this.verification(user, tx, 'ACTIVATE_ACCOUNT').then(() => {}),
    );
  }
  /** Called in the same transaction that creates the registration account. */
  async recordRegistrationAcceptance(userId: string, version: string, tx: PoolConnection) {
    await this.repository.execute('recordRegistrationAcceptance', [version, userId], tx);
  }

  async provision(
    input: BusinessAccountInput,
    initialPassword?: string,
    transaction?: PoolConnection,
    gate?: ProvisioningGate,
  ) {
    if (initialPassword && input.flow === 'EMPLOYEE_ORGANIZATION')
      throw new AppError(
        400,
        'ACTIVATION_REQUIRED',
        'Employees set their own password through activation',
      );
    const hash = initialPassword
      ? await this.hashPassword(
          initialPassword,
          [input.email, input.firstName || '', input.lastName || '', input.companyName || ''],
          transaction,
        )
      : undefined;
    return this.users.provision(
      input,
      async (user, tx) => {
        if (hash) {
          await this.users.password(user.id, hash, tx);
          user.password_hash = hash;
        }
        await this.verification(user, tx, hash ? 'VERIFY_EMAIL' : 'ACTIVATE_ACCOUNT');
      },
      transaction,
      gate,
    );
  }
}
