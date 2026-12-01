import { z } from 'zod';
import { randomUUID, createHash } from 'node:crypto';
import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { BillingDashboard, SubscriptionSummary } from '@insource/shared';
import type { Database } from '../../database/index.js';
import type { AuthContext, AuthService } from '../auth/index.js';
import type { TariffsService } from '../tariffs/index.js';
import type { OrganizationsService } from '../organizations/index.js';
import { appendBillingAudit, billingAuditHistory } from '../audit/index.js';
import { appendNotificationEvent } from '../notifications/index.js';
import { AppError } from '../../errors.js';
import { calendarPeriod } from './calendar.js';
export interface TrustedSubscriptionConfirmation {
  confirmationId: string;
  organizationId: string;
  tariffVersionId: string;
}
export interface SubscriptionConfirmationProvider {
  verify(reference: string): Promise<TrustedSubscriptionConfirmation>;
}
export type SubscriptionOperation =
  'new' | 'settings' | 'reopen' | 'existing' | 'chat' | 'attachments';
export class SubscriptionsService {
  constructor(
    readonly db: Database,
    readonly auth: AuthService,
    readonly tariffs: TariffsService,
    readonly organizations: OrganizationsService,
  ) {}
  hasChangePayment?: (id: string, tx: PoolConnection) => Promise<boolean>;
  async assertCheckoutChange(id: string, org: string, tx: PoolConnection) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      "SELECT id FROM subscription_changes WHERE public_id=? AND organization_id=? AND status='REQUESTED' FOR UPDATE",
      [id, org],
    );
    if (!rows[0]) throw new AppError(409, 'CHANGE_REQUIRED', 'Scheduled tariff change required');
  }
  async tariffAudience(tariffId: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT DISTINCT organization_id FROM subscriptions WHERE tariff_id=? AND is_current=1',
      [tariffId],
    );
    return r.map((r) => String(r.organization_id));
  }
  async rows(org: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT * FROM subscriptions WHERE organization_id=? ORDER BY starts_at,id',
      [org],
    );
    return r;
  }
  async current(org: string, tx: PoolConnection) {
    return (await this.rows(org, tx)).find((r) => r.is_current);
  }
  async version(id: string, tx: PoolConnection) {
    return this.tariffs.byInternal(id, tx);
  }
  async pauseFor(org: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      "SELECT p.*,x.saved_remaining_seconds,x.subscription_id FROM subscription_pauses p JOIN subscription_pause_organizations x ON x.pause_id=p.id WHERE x.organization_id=? AND p.status='ACTIVE'",
      [org],
    );
    return r[0];
  }
  async capabilities(org: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT * FROM temporary_capabilities WHERE organization_id=? ORDER BY id',
      [org],
    );
    return r;
  }
  async access(org: string, tx: PoolConnection, now = new Date()) {
    const periods = await this.rows(org, tx),
      current =
        periods.find((r) => r.is_current && r.status === 'PAUSED') ||
        periods
          .filter(
            (r) => ['ACTIVE', 'TRIAL'].includes(r.status) && r.starts_at <= now && r.ends_at > now,
          )
          .at(-1) ||
        periods.find((r) => r.is_current),
      pause = await this.pauseFor(org, tx),
      caps = await this.capabilities(org, tx);
    const grants = caps.filter(
      (c) => ['ACTIVE', 'SCHEDULED'].includes(c.status) && c.starts_at <= now && c.ends_at > now,
    );
    const grant = (key: string) =>
      grants
        .filter((c) => c.capability_key === key)
        .map((c) =>
          typeof c.capability_value === 'string'
            ? JSON.parse(c.capability_value)
            : c.capability_value,
        );
    const paused = !!pause && current?.status === 'PAUSED';
    const active =
      !!current &&
      (paused ||
        (['ACTIVE', 'TRIAL'].includes(current.status) &&
          current.starts_at <= now &&
          current.ends_at > now));
    const terms = current ? await this.version(String(current.tariff_version_id), tx) : null;
    const employeeLimit = paused
      ? null
      : Math.max(Number(terms?.employee_limit || 0), ...grant('employeeLimit').map(Number));
    const features = terms
      ? typeof terms.features === 'string'
        ? JSON.parse(terms.features)
        : terms.features
      : { tickets: true, chat: true, attachments: true };
    return {
      active: active || grant('access').includes(true),
      paused,
      employeeLimit,
      features: {
        tickets: paused || !!features.tickets || grant('tickets').includes(true),
        chat: paused || !!features.chat || grant('chat').includes(true),
        attachments: paused || !!features.attachments || grant('attachments').includes(true),
      },
      current,
      pause,
    };
  }
  async require(org: string, operation: SubscriptionOperation, tx: PoolConnection) {
    const a = await this.access(org, tx);
    if (['new', 'settings', 'reopen'].includes(operation) && !a.active)
      throw new AppError(403, 'SUBSCRIPTION_REQUIRED', 'Active subscription required');
    if (operation === 'new' && !a.features.tickets)
      throw new AppError(403, 'FEATURE_UNAVAILABLE', 'Feature unavailable');
    return a;
  }
  async history(
    tx: PoolConnection,
    subscription: RowDataPacket,
    event: string,
    old: unknown,
    next: unknown,
    reason: string,
    actor: AuthContext['user'] | null = null,
  ) {
    await tx.execute(
      'INSERT INTO subscription_history(subscription_id,organization_id,actor_user_id,event_type,old_values,new_values,reason) VALUES(?,?,?,?,?,?,?)',
      [
        subscription.id,
        subscription.organization_id,
        actor?.id || null,
        event,
        JSON.stringify(old),
        JSON.stringify(next),
        reason,
      ],
    );
    await appendBillingAudit(
      tx,
      'billing.subscription.' + event.toLowerCase(),
      actor,
      {
        type: 'SUBSCRIPTION',
        id: String(subscription.id),
        organizationId: String(subscription.organization_id),
      },
      reason,
      old,
      next,
    );
  }
  async notify(
    tx: PoolConnection,
    org: string,
    key: string,
    notice: 'EXPIRING_7' | 'EXPIRING_1' | 'EXPIRED',
    actorId: string | null = null,
  ) {
    await appendNotificationEvent(tx, 'billing:' + key, {
      kind: 'subscription',
      organizationId: org,
      actorId,
      notice,
    });
  }
  async receipt(tx: PoolConnection, key: string, org: string, payload: unknown) {
    if (!key || key.length > 190)
      throw new AppError(400, 'INVALID_INPUT', 'Invalid confirmation identifier');
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    await tx.execute(
      'INSERT INTO subscription_operations(operation_key,payload_hash,organization_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE operation_key=operation_key',
      [key, hash, org],
    );
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT * FROM subscription_operations WHERE operation_key=? FOR UPDATE',
      [key],
    );
    if (r[0]!.payload_hash !== hash || String(r[0]!.organization_id) !== org)
      throw new AppError(409, 'CONFIRMATION_CONFLICT', 'Confirmation payload differs');
    return r[0]!;
  }
  async addPeriod(
    tx: PoolConnection,
    org: string,
    v: RowDataPacket,
    start: Date,
    current: boolean,
    trial = false,
  ) {
    const end = calendarPeriod(start, v.billing_period);
    if (!Number.isFinite(end.getTime()) || end.getUTCFullYear() > 9999)
      throw new AppError(409, 'BILLING_DATE_RANGE', 'Subscription exceeds the database date range');
    const [r] = await tx.execute<ResultSetHeader>(
      'INSERT INTO subscriptions(public_id,organization_id,tariff_id,tariff_version_id,status,starts_at,ends_at,is_current,trial_granted) VALUES(?,?,?,?,?,?,?,?,?)',
      [
        randomUUID(),
        org,
        v.tariff_id,
        v.id,
        trial ? 'TRIAL' : 'ACTIVE',
        start,
        end,
        current ? 1 : 0,
        trial ? 1 : 0,
      ],
    );
    const row = (await this.rows(org, tx)).find((s) => String(s.id) === String(r.insertId))!;
    await this.history(
      tx,
      row,
      'CREATED',
      null,
      { versionId: v.public_id, startsAt: start, endsAt: end },
      trial ? 'Verified one-time trial' : 'Trusted payment confirmation',
    );
    return row;
  }
  /** Called inside the provisioning transaction, never from public HTTP. */
  async provisionPaid(
    org: string,
    versionId: string,
    key: string,
    employeeLimit: number,
    tx: PoolConnection,
    paidOrder = false,
  ) {
    const v = await this.tariffs.version(versionId, tx);
    if (
      v.billing_period === 'TRIAL' ||
      Number(v.employee_limit) < employeeLimit ||
      (!paidOrder &&
        (v.status !== 'PUBLISHED' ||
          Number(v.employee_limit) !== employeeLimit ||
          String(v.current_version_id) !== String(v.id)))
    )
      throw new AppError(409, 'ENTITLEMENT_CONFLICT', 'Current paid tariff conditions required');
    const op = await this.receipt(tx, 'provision:' + key, org, { versionId, employeeLimit });
    if (op.subscription_id) return;
    const row = await this.addPeriod(tx, org, v, new Date(), true);
    await tx.execute('UPDATE subscription_operations SET subscription_id=? WHERE id=?', [
      row.id,
      op.id,
    ]);
    await this.includeGlobalPause(org, row, tx);
  }
  async confirm(
    reference: string,
    provider: SubscriptionConfirmationProvider,
    paidPurpose?: 'RENEWAL' | 'CHANGE',
    changeReference?: string,
  ) {
    const c = z
      .object({
        confirmationId: z.string().min(1).max(190),
        organizationId: z.uuid(),
        tariffVersionId: z.uuid(),
      })
      .strict()
      .parse(await provider.verify(reference));
    return this.db.transaction(async (tx) => {
      await this.tariffs.applyDue(tx, new Date());
      const org = await this.organizations.billingTarget(c.organizationId, tx);
      const op = await this.receipt(tx, c.confirmationId, String(org.id), c);
      if (op.subscription_id)
        return {
          id: (await this.rows(String(org.id), tx)).find(
            (r) => String(r.id) === String(op.subscription_id),
          )!.public_id,
        };
      await this.settle(String(org.id), tx, new Date());
      const v = await this.tariffs.version(c.tariffVersionId, tx),
        rows = await this.rows(String(org.id), tx),
        current = rows.find((r) => r.is_current),
        future = rows.filter((r) => !r.is_current && ['ACTIVE', 'TRIAL'].includes(r.status));
      const tail = future.at(-1) || current;
      if (v.billing_period === 'TRIAL')
        throw new AppError(403, 'TRIAL_NOT_RENEWABLE', 'Trial cannot be renewed');
      const deleted =
        v.status === 'DELETED' &&
        tail &&
        String(tail.tariff_id) === String(v.tariff_id) &&
        String(tail.tariff_version_id) === String(v.id);
      const disabled =
        v.status === 'DISABLED' &&
        tail &&
        String(tail.tariff_id) === String(v.tariff_id) &&
        String(v.current_version_id) === String(v.id);
      if (
        !paidPurpose &&
        !deleted &&
        !disabled &&
        (v.status !== 'PUBLISHED' || String(v.current_version_id) !== String(v.id))
      )
        throw new AppError(409, 'TARIFF_UNAVAILABLE', 'Tariff not available');
      const changesTariff = tail && String(tail.tariff_id) !== String(v.tariff_id);
      if (paidPurpose === 'RENEWAL' && changesTariff)
        throw new AppError(
          409,
          'RENEWAL_CONFLICT',
          'Renewal no longer matches the organization plan',
        );
      if (changesTariff || paidPurpose === 'CHANGE') {
        const [changes] = await tx.execute<RowDataPacket[]>(
          "SELECT * FROM subscription_changes WHERE organization_id=? AND status='REQUESTED' AND tariff_version_id=? AND (? IS NULL OR public_id=?) FOR UPDATE",
          [org.id, v.id, changeReference ?? null, changeReference ?? null],
        );
        if (!changes.length)
          throw new AppError(409, 'CHANGE_REQUIRED', 'Scheduled tariff change required');
        await tx.execute("UPDATE subscription_changes SET status='FUNDED' WHERE id=?", [
          changes[0]!.id,
        ]);
      }
      const paused = current?.status === 'PAUSED';
      const virtualNow = paused ? current.paused_at : new Date();
      const start = tail && tail.ends_at > virtualNow ? tail.ends_at : virtualNow;
      const makeCurrent =
        !current || (!paused && start <= new Date() && current.ends_at <= new Date());
      if (makeCurrent && current)
        await tx.execute('UPDATE subscriptions SET is_current=0 WHERE id=?', [current.id]);
      const row = await this.addPeriod(tx, String(org.id), v, start, makeCurrent);
      await tx.execute('UPDATE subscription_operations SET subscription_id=? WHERE id=?', [
        row.id,
        op.id,
      ]);
      await this.history(
        tx,
        row,
        'RENEWED',
        null,
        { startsAt: row.starts_at, endsAt: row.ends_at },
        'Trusted payment confirmation',
      );
      await this.includeGlobalPause(String(org.id), row, tx);
      return { id: row.public_id };
    });
  }
  async prepareTrial(
    org: string,
    versionId: string,
    key: string,
    employeeLimit: number,
    tx: PoolConnection,
  ) {
    const v = await this.tariffs.version(versionId, tx);
    if (
      v.billing_period !== 'TRIAL' ||
      v.status !== 'PUBLISHED' ||
      String(v.id) !== String(v.current_version_id) ||
      Number(v.employee_limit) !== employeeLimit
    )
      throw new AppError(409, 'ENTITLEMENT_CONFLICT', 'Published trial terms required');
    const op = await this.receipt(tx, 'trial-provision:' + key, org, { versionId, employeeLimit });
    await tx.execute(
      "UPDATE subscription_operations SET purpose='TRIAL',tariff_version_id=? WHERE id=?",
      [v.id, op.id],
    );
  }
  async directorVerified(userId: string, tx: PoolConnection) {
    const orgs = await this.organizations.directorOrganizationIds(userId, tx);
    for (const org of orgs) {
      const [ops] = await tx.execute<RowDataPacket[]>(
        "SELECT * FROM subscription_operations WHERE organization_id=? AND purpose='TRIAL' AND subscription_id IS NULL FOR UPDATE",
        [org],
      );
      for (const op of ops) {
        if ((await this.rows(org, tx)).some((r) => r.trial_granted))
          throw new AppError(409, 'TRIAL_UNAVAILABLE', 'Trial already used');
        const v = await this.version(String(op.tariff_version_id), tx);
        const row = await this.addPeriod(tx, org, v, new Date(), true, true);
        await tx.execute('UPDATE subscription_operations SET subscription_id=? WHERE id=?', [
          row.id,
          op.id,
        ]);
      }
    }
  }
  async grantTrial(orgId: string, versionId: string, confirmationId: string) {
    return this.db.transaction(async (tx) => {
      await this.tariffs.lock(tx);
      const org = await this.organizations.billingTarget(orgId, tx);
      await this.organizations.requireVerifiedDirector(String(org.id), tx);
      const op = await this.receipt(tx, 'trial:' + confirmationId, String(org.id), {
        orgId,
        versionId,
      });
      if (op.subscription_id) return;
      const rows = await this.rows(String(org.id), tx);
      if (
        rows.some((r) => r.trial_granted) ||
        rows.some((r) => r.is_current && r.status !== 'EXPIRED')
      )
        throw new AppError(
          409,
          'TRIAL_UNAVAILABLE',
          'Trial already used or paid subscription exists',
        );
      const v = await this.tariffs.version(versionId, tx);
      if (
        v.billing_period !== 'TRIAL' ||
        v.status !== 'PUBLISHED' ||
        String(v.id) !== String(v.current_version_id)
      )
        throw new AppError(409, 'TARIFF_UNAVAILABLE', 'Published trial required');
      await tx.execute('UPDATE subscriptions SET is_current=0 WHERE organization_id=?', [org.id]);
      const row = await this.addPeriod(tx, String(org.id), v, new Date(), true, true);
      await tx.execute('UPDATE subscription_operations SET subscription_id=? WHERE id=?', [
        row.id,
        op.id,
      ]);
    });
  }
  async schedule(actor: AuthContext, orgId: string, versionId: string) {
    return this.db.transaction(async (tx) => {
      await this.auth.writable(actor, tx);
      await this.tariffs.lock(tx);
      const { row: org } = await this.organizations.managedAccess(actor, orgId, tx);
      if (org.status !== 'ACTIVE')
        throw new AppError(403, 'ORGANIZATION_READ_ONLY', 'Organization is read-only');
      const v = await this.tariffs.version(versionId, tx);
      if (
        v.status !== 'PUBLISHED' ||
        v.billing_period === 'TRIAL' ||
        String(v.id) !== String(v.current_version_id)
      )
        throw new AppError(409, 'TARIFF_UNAVAILABLE', 'Current paid tariff required');
      await this.settle(String(org.id), tx, new Date());
      const current = await this.current(String(org.id), tx);
      if (current && String(current.tariff_id) === String(v.tariff_id))
        throw new AppError(409, 'SAME_TARIFF', 'Use renewal for the current tariff');
      const [r] = await tx.execute<RowDataPacket[]>(
        "SELECT * FROM subscription_changes WHERE organization_id=? AND status IN ('REQUESTED','FUNDED')",
        [org.id],
      );
      if (r[0]) {
        if (String(r[0].tariff_version_id) === String(v.id)) return { id: r[0].public_id };
        throw new AppError(409, 'CHANGE_PENDING', 'Another change is pending');
      }
      const id = randomUUID();
      await tx.execute(
        'INSERT INTO subscription_changes(public_id,organization_id,tariff_version_id,requested_by) VALUES(?,?,?,?)',
        [id, org.id, v.id, actor.user.id],
      );
      await appendBillingAudit(
        tx,
        'billing.change.requested',
        actor.user,
        { type: 'ORGANIZATION', id: String(org.id), organizationId: String(org.id) },
        'Director requested a change; payment not confirmed',
        null,
        { versionId },
      );
      return { id };
    });
  }
  async cancelChange(actor: AuthContext, orgId: string) {
    return this.db.transaction(async (tx) => {
      await this.auth.writable(actor, tx);
      await this.tariffs.lock(tx);
      const { row } = await this.organizations.managedAccess(actor, orgId, tx);
      if (row.status !== 'ACTIVE')
        throw new AppError(403, 'ORGANIZATION_READ_ONLY', 'Organization is read-only');
      const [r] = await tx.execute<RowDataPacket[]>(
        "SELECT * FROM subscription_changes WHERE organization_id=? AND status IN ('REQUESTED','FUNDED')",
        [row.id],
      );
      if (!r[0]) return;
      if (r[0].status === 'FUNDED' || (await this.hasChangePayment?.(String(r[0].public_id), tx)))
        throw new AppError(
          409,
          'PAID_CHANGE',
          'Funded change cannot be cancelled without a payment decision',
        );
      await tx.execute("UPDATE subscription_changes SET status='CANCELLED' WHERE id=?", [r[0].id]);
      await appendBillingAudit(
        tx,
        'billing.change.cancelled',
        actor.user,
        { type: 'ORGANIZATION', id: String(row.id), organizationId: String(row.id) },
        'Director cancelled an unpaid request',
        r[0],
        null,
      );
    });
  }
  async settle(org: string, tx: PoolConnection, now: Date) {
    let rows = await this.rows(org, tx),
      current = rows.find((r) => r.is_current);
    if (current?.status === 'PAUSED') return;
    for (const next of rows.filter(
      (r) => !r.is_current && r.status === 'ACTIVE' && r.starts_at <= now,
    )) {
      if (current && current.ends_at > now) break;
      if (current) {
        await tx.execute(
          "UPDATE subscriptions SET is_current=0,status=IF(status='TRIAL','EXPIRED',IF(status='ACTIVE','EXPIRED',status)) WHERE id=?",
          [current.id],
        );
      }
      await tx.execute('UPDATE subscriptions SET is_current=1 WHERE id=?', [next.id]);
      await tx.execute(
        "UPDATE subscription_changes SET status='APPLIED',applied_at=UTC_TIMESTAMP(3) WHERE organization_id=? AND tariff_version_id=? AND status='FUNDED'",
        [org, next.tariff_version_id],
      );
      if (current && String(current.tariff_id) !== String(next.tariff_id))
        await this.history(
          tx,
          next,
          'TARIFF_CHANGED',
          { tariffId: current.tariff_id },
          { tariffId: next.tariff_id },
          'Funded change reached the next period',
        );
      current = { ...next, is_current: 1 } as RowDataPacket;
    }
    if (current && ['ACTIVE', 'TRIAL'].includes(current.status) && current.ends_at <= now) {
      await tx.execute("UPDATE subscriptions SET status='EXPIRED' WHERE id=?", [current.id]);
      await this.history(
        tx,
        current,
        'EXPIRED',
        { status: current.status },
        { status: 'EXPIRED' },
        'Calendar period ended',
      );
      await this.notify(
        tx,
        org,
        `expired:${current.public_id}:${current.ends_at.toISOString()}`,
        'EXPIRED',
      );
    }
    if (current && ['ACTIVE', 'TRIAL'].includes(current.status) && current.ends_at > now) {
      const left = current.ends_at.getTime() - now.getTime();
      for (const days of [7, 1] as const) {
        const field = days === 7 ? 'warning_7_for' : 'warning_1_for';
        if (left <= days * 86400000 && current[field]?.getTime() !== current.ends_at.getTime()) {
          await this.notify(
            tx,
            org,
            `expiry:${current.public_id}:${current.ends_at.toISOString()}:${days}`,
            days === 7 ? 'EXPIRING_7' : 'EXPIRING_1',
          );
          await tx.execute(`UPDATE subscriptions SET ${field}=? WHERE id=?`, [
            current.ends_at,
            current.id,
          ]);
        }
      }
    }
    rows = await this.rows(org, tx);
    return rows;
  }
  async includeGlobalPause(org: string, row: RowDataPacket, tx: PoolConnection) {
    const [p] = await tx.query<RowDataPacket[]>(
      "SELECT * FROM subscription_pauses WHERE pause_scope='GLOBAL' AND status='ACTIVE'",
    );
    if (!p[0] || !row.is_current || row.status !== 'ACTIVE') return;
    const now = new Date();
    await tx.execute(
      'INSERT INTO subscription_pause_organizations(pause_id,organization_id,subscription_id,saved_remaining_seconds) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE subscription_id=VALUES(subscription_id),saved_remaining_seconds=VALUES(saved_remaining_seconds)',
      [
        p[0].id,
        org,
        row.id,
        Math.max(0, Math.ceil((row.ends_at.getTime() - now.getTime()) / 1000)),
      ],
    );
    await tx.execute(
      "UPDATE subscriptions SET status='PAUSED',paused_at=?,remaining_seconds=? WHERE id=?",
      [now, Math.max(0, Math.ceil((row.ends_at.getTime() - now.getTime()) / 1000)), row.id],
    );
  }
  async checkoutTerms(
    actor: AuthContext,
    publicId: string,
    purpose: 'RENEWAL' | 'CHANGE',
    tx: PoolConnection,
  ) {
    const user = await this.auth.writable(actor, tx);
    await this.tariffs.applyDue(tx, new Date());
    const org = await this.organizations.billingTarget(publicId, tx);
    if (
      user.role !== 'ORG_DIRECTOR' ||
      user.id !== String(org.director_user_id) ||
      org.status !== 'ACTIVE'
    )
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
    if (purpose === 'RENEWAL') {
      const terms = await this.renewalTerms(String(org.id), tx);
      if (!terms) throw new AppError(409, 'RENEWAL_UNAVAILABLE', 'Renewal unavailable');
      return {
        org,
        user,
        version: await this.tariffs.version(terms.versionId, tx),
        changeReference: undefined,
      };
    }
    const [changes] = await tx.execute<RowDataPacket[]>(
      "SELECT tariff_version_id,public_id FROM subscription_changes WHERE organization_id=? AND status='REQUESTED' FOR UPDATE",
      [org.id],
    );
    if (!changes[0]) throw new AppError(409, 'CHANGE_REQUIRED', 'Scheduled tariff change required');
    const version = await this.version(String(changes[0].tariff_version_id), tx);
    if (version.status !== 'PUBLISHED' || String(version.current_version_id) !== String(version.id))
      throw new AppError(409, 'TARIFF_UNAVAILABLE', 'Update the change request before payment');
    return { org, user, version, changeReference: String(changes[0].public_id) };
  }
  async provisioningPeriod(org: string, reference: string, tx: PoolConnection) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT subscription_id FROM subscription_operations WHERE organization_id=? AND operation_key=?',
      [org, 'provision:' + reference],
    );
    if (!rows[0]?.subscription_id) throw new Error('Provisioning period not found');
    return String(rows[0].subscription_id);
  }
  async checkoutSubscriptionId(publicId: string, tx: PoolConnection) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT id FROM subscriptions WHERE public_id=?',
      [publicId],
    );
    if (!rows[0]) throw new Error('Applied subscription not found');
    return String(rows[0].id);
  }
  async renewalTerms(org: string, tx: PoolConnection) {
    const periods = await this.rows(org, tx),
      tail =
        periods.filter((r) => !r.is_current && r.status === 'ACTIVE').at(-1) ||
        periods.find((r) => r.is_current);
    if (!tail) return null;
    const held = await this.version(String(tail.tariff_version_id), tx);
    if (held.status === 'DELETED')
      return held.billing_period === 'TRIAL' ? null : this.tariffs.view(held);
    const latest = await this.tariffs.current(held.tariff_public_id, tx);
    return ['PUBLISHED', 'DISABLED'].includes(latest.status) && latest.billing_period !== 'TRIAL'
      ? this.tariffs.view(latest)
      : null;
  }
  async summary(row: RowDataPacket, tx: PoolConnection): Promise<SubscriptionSummary> {
    const v = await this.version(String(row.tariff_version_id), tx);
    const paused = await this.current(String(row.organization_id), tx);
    const shift =
      paused?.status === 'PAUSED' && (row.is_current || row.status === 'ACTIVE')
        ? Date.now() - paused.paused_at.getTime()
        : 0;
    return {
      id: row.public_id,
      status: row.status,
      startsAt: row.starts_at.toISOString(),
      effectiveStartsAt: new Date(
        row.starts_at.getTime() + (row.is_current ? 0 : shift),
      ).toISOString(),
      endsAt: row.ends_at.toISOString(),
      effectiveEndsAt: new Date(row.ends_at.getTime() + shift).toISOString(),
      tariff: this.tariffs.view(v),
      waiting:
        !row.is_current && row.status === 'ACTIVE' && row.starts_at.getTime() + shift > Date.now(),
    };
  }
  async dashboard(
    actor: AuthContext,
    orgId: string,
    platform = false,
    page = 1,
    pageSize = 20,
  ): Promise<BillingDashboard> {
    return this.db.transaction(async (tx) => {
      const org = platform
        ? (await this.tariffs.admin(actor, tx), await this.organizations.billingTarget(orgId, tx))
        : (await this.organizations.managedAccess(actor, orgId, tx)).row;
      if (platform)
        await appendBillingAudit(
          tx,
          'billing.subscription.viewed',
          actor.user,
          { type: 'SUBSCRIPTION_READ', id: String(org.id), organizationId: String(org.id) },
          'Platform subscription overview',
          null,
          { organizationId: org.public_id },
        );
      const a = await this.access(String(org.id), tx),
        rows = await this.rows(String(org.id), tx),
        [changes] = await tx.execute<RowDataPacket[]>(
          "SELECT * FROM subscription_changes WHERE organization_id=? AND status IN ('REQUESTED','FUNDED')",
          [org.id],
        );
      const stats = await this.organizations.employeeUsage(String(org.id), tx);
      const histories = await billingAuditHistory(
        tx,
        'ORGANIZATION',
        String(org.id),
        page,
        pageSize,
      );
      const [history] = await tx.query<RowDataPacket[]>(
        'SELECT h.* FROM subscription_history h WHERE h.organization_id=? ORDER BY h.id DESC LIMIT ? OFFSET ?',
        [org.id, pageSize, (page - 1) * pageSize],
      );
      return {
        organizationId: org.public_id,
        renewal: await this.renewalTerms(String(org.id), tx),
        current: a.current ? await this.summary(a.current, tx) : null,
        periods: await Promise.all(rows.map((r) => this.summary(r, tx))),
        change: changes[0]
          ? {
              id: changes[0].public_id,
              status: changes[0].status,
              tariff: this.tariffs.view(
                await this.version(String(changes[0].tariff_version_id), tx),
              ),
            }
          : null,
        active: a.active,
        paused: a.paused,
        employeeLimit: a.employeeLimit,
        usedSeats: stats.active,
        freeSeats: stats.free,
        readOnly: actor.user.status === 'BLOCKED' || org.status !== 'ACTIVE',
        history,
        administrativeHistory: histories as RowDataPacket[],
        capabilities: (await this.capabilities(String(org.id), tx)).map((c) => ({
          id: c.public_id,
          key: c.capability_key,
          value:
            typeof c.capability_value === 'string'
              ? JSON.parse(c.capability_value)
              : c.capability_value,
          startsAt: c.starts_at.toISOString(),
          endsAt: c.ends_at.toISOString(),
          status: c.status,
          revision: Number(c.revision),
        })),
      };
    });
  }
}
