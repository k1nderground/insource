import { randomUUID } from 'node:crypto';
import type { RowDataPacket, PoolConnection } from 'mysql2/promise';
import type { AuthContext } from '../auth/index.js';
import type { SubscriptionsService } from './service.js';
import { appendBillingAudit, billingAuditHistory } from '../audit/index.js';
import { appendNotificationEvent } from '../notifications/index.js';
import { AppError } from '../../errors.js';
import { calendarPeriod } from './calendar.js';
import type { billingNotices } from '@insource/shared';
export class BillingAdministration {
  constructor(readonly subscriptions: SubscriptionsService) {}
  get db() {
    return this.subscriptions.db;
  }
  async notice(
    tx: PoolConnection,
    org: string,
    key: string,
    notice: (typeof billingNotices)[number],
    details: string,
    actorId: string | null = null,
  ) {
    await appendNotificationEvent(tx, 'billing:' + key, {
      kind: 'billing',
      organizationId: org,
      actorId,
      notice,
      details: details.slice(0, 4000),
    });
  }
  async adjust(
    actor: AuthContext,
    orgId: string,
    input: { operationId: string; days?: number; endsAt?: string; reason: string },
  ) {
    const s = this.subscriptions;
    return this.db.transaction(async (tx) => {
      await s.tariffs.admin(actor, tx, true);
      await s.tariffs.lock(tx);
      const org = await s.organizations.billingTarget(orgId, tx);
      if (org.status === 'ARCHIVED')
        throw new AppError(409, 'ORGANIZATION_ARCHIVED', 'Archived organization is read-only');
      const op = await s.receipt(tx, 'admin:' + input.operationId, String(org.id), input);
      if (op.subscription_id) return;
      const row = await s.current(String(org.id), tx);
      if (!row) throw new AppError(409, 'SUBSCRIPTION_REQUIRED', 'Existing subscription required');
      const paused = row.status === 'PAUSED';
      const oldEnd = row.ends_at;
      let end = input.days
        ? new Date(
            Math.max(oldEnd.getTime(), paused ? row.paused_at.getTime() : Date.now()) +
              input.days * 86400000,
          )
        : new Date(input.endsAt!);
      if (paused && input.endsAt)
        end = new Date(end.getTime() - (Date.now() - row.paused_at.getTime()));
      if (!Number.isFinite(end.getTime()) || end.getUTCFullYear() > 9999 || end <= row.starts_at)
        throw new AppError(400, 'INVALID_INPUT', 'End must follow start');
      await tx.execute(
        'UPDATE subscriptions SET ends_at=?,status=?,remaining_seconds=? WHERE id=?',
        [
          end,
          paused
            ? 'PAUSED'
            : end > new Date()
              ? row.trial_granted
                ? 'TRIAL'
                : 'ACTIVE'
              : 'EXPIRED',
          paused ? Math.max(0, Math.ceil((end.getTime() - row.paused_at.getTime()) / 1000)) : null,
          row.id,
        ],
      );
      let start = end;
      for (const future of (await s.rows(String(org.id), tx)).filter(
        (r) => !r.is_current && r.status === 'ACTIVE',
      )) {
        const v = await s.version(String(future.tariff_version_id), tx);
        const next = calendarPeriod(start, v.billing_period);
        await tx.execute('UPDATE subscriptions SET starts_at=?,ends_at=? WHERE id=?', [
          start,
          next,
          future.id,
        ]);
        start = next;
      }
      await s.history(
        tx,
        row,
        input.days ? 'EXTENDED' : 'DATE_CORRECTED',
        { endsAt: oldEnd },
        { endsAt: end },
        input.reason,
        actor.user,
      );
      await tx.execute('UPDATE subscription_operations SET subscription_id=? WHERE id=?', [
        row.id,
        op.id,
      ]);
    });
  }
  async freezeArchived(
    org: string,
    reason: string,
    actor: AuthContext['user'],
    tx: PoolConnection,
    now: Date,
  ) {
    const s = this.subscriptions;
    await s.settle(org, tx, now);
    const current = await s.current(org, tx);
    if (!current || current.trial_granted || !['ACTIVE', 'PAUSED'].includes(current.status)) return;
    if (current.status === 'ACTIVE') {
      const remaining = Math.max(0, Math.ceil((current.ends_at.getTime() - now.getTime()) / 1000));
      await tx.execute(
        "UPDATE subscriptions SET status='PAUSED',paused_at=COALESCE(paused_at,?),remaining_seconds=? WHERE id=?",
        [now, remaining, current.id],
      );
      await s.history(
        tx,
        current,
        'PAUSED',
        { endsAt: current.ends_at },
        { remainingSeconds: remaining },
        reason,
        actor,
      );
      return { remaining, version: String(current.tariff_version_id) };
    }
    return {
      remaining: Number(current.remaining_seconds),
      version: String(current.tariff_version_id),
    };
  }

  private async resumePeriod(
    org: string,
    current: RowDataPacket,
    now: Date,
    reason: string,
    actor: AuthContext['user'],
    tx: PoolConnection,
  ) {
    const s = this.subscriptions;
    const delta = now.getTime() - current.paused_at.getTime();
    for (const row of (await s.rows(org, tx)).filter(
      (r) => (r.is_current || r.status === 'ACTIVE') && r.starts_at >= current.starts_at,
    )) {
      await tx.execute(
        "UPDATE subscriptions SET starts_at=IF(is_current=1,starts_at,TIMESTAMPADD(MICROSECOND,?,starts_at)),ends_at=TIMESTAMPADD(MICROSECOND,?,ends_at),status=IF(status='PAUSED','ACTIVE',status),remaining_seconds=NULL,paused_at=NULL WHERE id=?",
        [delta * 1000, delta * 1000, row.id],
      );
    }
    await s.history(
      tx,
      current,
      'RESUMED',
      { endsAt: current.ends_at },
      {
        endsAt: new Date(current.ends_at.getTime() + delta),
      },
      reason,
      actor,
    );
  }

  async resumeArchived(
    org: string,
    reason: string,
    actor: AuthContext['user'],
    tx: PoolConnection,
    now: Date,
  ) {
    const s = this.subscriptions;
    const current = await s.current(org, tx);
    if (!current || current.status !== 'PAUSED' || (await s.pauseFor(org, tx))) return;
    const [[global]] = await tx.query<RowDataPacket[]>(
      "SELECT id FROM subscription_pauses WHERE pause_scope='GLOBAL' AND status='ACTIVE'",
    );
    if (global) {
      await tx.execute(
        'INSERT INTO subscription_pause_organizations(pause_id,organization_id,subscription_id,saved_remaining_seconds) VALUES(?,?,?,?)',
        [global.id, org, current.id, current.remaining_seconds],
      );
    } else await this.resumePeriod(org, current, now, reason, actor, tx);
  }

  async pause(
    actor: AuthContext,
    input: {
      scope: 'GLOBAL' | 'SELECTED_ORGANIZATIONS';
      organizationIds: string[];
      reason: string;
    },
  ) {
    const s = this.subscriptions;
    return this.db.transaction(async (tx) => {
      await s.tariffs.admin(actor, tx, true);
      await s.tariffs.lock(tx);
      const [active] = await tx.query<RowDataPacket[]>(
        "SELECT * FROM subscription_pauses WHERE status='ACTIVE'",
      );
      if (input.scope === 'GLOBAL' && active.length) {
        if (active.length === 1 && active[0]!.pause_scope === 'GLOBAL')
          return { id: active[0]!.public_id };
        throw new AppError(409, 'PAUSE_OVERLAP', 'Resume selected pauses before a global pause');
      }
      if (
        input.scope === 'SELECTED_ORGANIZATIONS' &&
        active.some((r) => r.pause_scope === 'GLOBAL')
      )
        throw new AppError(409, 'PAUSE_OVERLAP', 'Global pause is active');
      const ids = await Promise.all(
        input.organizationIds.map((id) => s.organizations.billingTarget(id, tx)),
      );
      if (input.scope === 'SELECTED_ORGANIZATIONS') {
        for (const o of ids)
          if (await s.pauseFor(String(o.id), tx))
            throw new AppError(409, 'PAUSE_OVERLAP', 'An organization is already paused');
      }
      const publicId = randomUUID();
      const [r] = await tx.execute<import('mysql2/promise').ResultSetHeader>(
        'INSERT INTO subscription_pauses(public_id,pause_scope,reason,started_by) VALUES(?,?,?,?)',
        [publicId, input.scope, input.reason, actor.user.id],
      );
      const rows =
        input.scope === 'GLOBAL'
          ? (
              await tx.query<RowDataPacket[]>(
                "SELECT * FROM subscriptions WHERE is_current=1 AND status='ACTIVE' AND ends_at>UTC_TIMESTAMP(3)",
              )
            )[0]
          : (await Promise.all(ids.map((o) => s.current(String(o.id), tx)))).filter(
              (row): row is RowDataPacket =>
                !!row &&
                ((row.status === 'ACTIVE' && row.ends_at > new Date()) || row.status === 'PAUSED'),
            );
      const now = new Date();
      for (const row of rows) {
        const remaining =
          row.status === 'PAUSED'
            ? row.remaining_seconds
            : Math.max(0, Math.ceil((row.ends_at.getTime() - now.getTime()) / 1000));
        await tx.execute(
          'INSERT INTO subscription_pause_organizations(pause_id,organization_id,subscription_id,saved_remaining_seconds) VALUES(?,?,?,?)',
          [r.insertId, row.organization_id, row.id, remaining],
        );
        await tx.execute(
          "UPDATE subscriptions SET status='PAUSED',paused_at=COALESCE(paused_at,?),remaining_seconds=? WHERE id=?",
          [now, remaining, row.id],
        );
        await s.history(
          tx,
          row,
          'PAUSED',
          { endsAt: row.ends_at },
          { remainingSeconds: remaining },
          input.reason,
          actor.user,
        );
        await this.notice(
          tx,
          String(row.organization_id),
          'pause:' + publicId + ':' + row.organization_id,
          'PAUSE_STARTED',
          input.reason,
          actor.user.id,
        );
      }
      await appendBillingAudit(
        tx,
        'billing.pause.started',
        actor.user,
        { type: 'SUBSCRIPTION_PAUSE', id: String(r.insertId) },
        input.reason,
        null,
        { scope: input.scope, organizations: rows.map((r) => String(r.organization_id)) },
      );
      return { id: publicId };
    });
  }
  async resume(actor: AuthContext, id: string, reason: string) {
    const s = this.subscriptions;
    return this.db.transaction(async (tx) => {
      await s.tariffs.admin(actor, tx, true);
      await s.tariffs.lock(tx);
      const [pauses] = await tx.execute<RowDataPacket[]>(
        'SELECT * FROM subscription_pauses WHERE public_id=?',
        [id],
      );
      const p = pauses[0];
      if (!p) throw new AppError(404, 'PAUSE_NOT_FOUND', 'Pause not found');
      if (p.status === 'RESUMED') return;
      const [affected] = await tx.execute<RowDataPacket[]>(
        'SELECT * FROM subscription_pause_organizations WHERE pause_id=? ORDER BY organization_id',
        [p.id],
      );
      const now = new Date();
      for (const a of affected) {
        const rows = await s.rows(String(a.organization_id), tx),
          current = rows.find((r) => String(r.id) === String(a.subscription_id));
        if (!current || current.status !== 'PAUSED') continue;
        const organization = await s.organizations.notificationTarget(
          String(a.organization_id),
          tx,
        );
        if (organization?.status === 'ARCHIVED') continue;
        await this.resumePeriod(String(a.organization_id), current, now, reason, actor.user, tx);
        await this.notice(
          tx,
          String(a.organization_id),
          'resume:' + id + ':' + a.organization_id,
          'PAUSE_ENDED',
          reason,
          actor.user.id,
        );
      }
      await tx.execute(
        "UPDATE subscription_pauses SET status='RESUMED',resumed_by=?,resumed_at=? WHERE id=?",
        [actor.user.id, now, p.id],
      );
      await appendBillingAudit(
        tx,
        'billing.pause.resumed',
        actor.user,
        { type: 'SUBSCRIPTION_PAUSE', id: String(p.id) },
        reason,
        p,
        { resumedAt: now },
      );
    });
  }
  async capability(
    actor: AuthContext,
    orgId: string,
    input: {
      key: string;
      value: boolean | number;
      startsAt: string;
      endsAt: string;
      reason: string;
    },
    outer?: PoolConnection,
  ) {
    const s = this.subscriptions;
    const run = async (tx: PoolConnection) => {
      await s.tariffs.admin(actor, tx, true);
      await s.tariffs.lock(tx);
      const org = await s.organizations.billingTarget(orgId, tx);
      if (org.status === 'ARCHIVED')
        throw new AppError(409, 'ORGANIZATION_ARCHIVED', 'Archived organization is read-only');
      const id = randomUUID();
      const state = new Date(input.startsAt) <= new Date() ? 'ACTIVE' : 'SCHEDULED';
      await tx.execute(
        'INSERT INTO temporary_capabilities(public_id,organization_id,capability_key,capability_value,reason,starts_at,ends_at,status,granted_by) VALUES(?,?,?,?,?,?,?,?,?)',
        [
          id,
          org.id,
          input.key,
          JSON.stringify(input.value),
          input.reason,
          new Date(input.startsAt),
          new Date(input.endsAt),
          state,
          actor.user.id,
        ],
      );
      await appendBillingAudit(
        tx,
        'billing.capability.granted',
        actor.user,
        { type: 'ORGANIZATION', id: String(org.id), organizationId: String(org.id) },
        input.reason,
        null,
        { id, ...input },
      );
      if (state === 'ACTIVE')
        await this.notice(
          tx,
          String(org.id),
          'capability:' + id + ':grant',
          'CAPABILITY_GRANTED',
          `${input.key}: ${input.value}; до ${input.endsAt}`,
          actor.user.id,
        );
      return { id };
    };
    return outer ? run(outer) : this.db.transaction(run);
  }
  async grantBatch(
    actor: AuthContext,
    ids: string[],
    input: Parameters<BillingAdministration['capability']>[2],
  ) {
    return this.db.transaction(async (tx) => {
      const grants = [];
      for (const id of [...ids].sort()) grants.push(await this.capability(actor, id, input, tx));
      return grants;
    });
  }
  async updateCapability(
    actor: AuthContext,
    orgId: string,
    id: string,
    input: { revision: number; endsAt?: string; revoke?: boolean; reason: string },
  ) {
    const s = this.subscriptions;
    return this.db.transaction(async (tx) => {
      await s.tariffs.admin(actor, tx, true);
      await s.tariffs.lock(tx);
      const org = await s.organizations.billingTarget(orgId, tx);
      if (org.status === 'ARCHIVED')
        throw new AppError(409, 'ORGANIZATION_ARCHIVED', 'Archived organization is read-only');
      const [r] = await tx.execute<RowDataPacket[]>(
        'SELECT * FROM temporary_capabilities WHERE public_id=? AND organization_id=?',
        [id, org.id],
      );
      const c = r[0];
      if (!c) throw new AppError(404, 'CAPABILITY_NOT_FOUND', 'Capability not found');
      if (Number(c.revision) !== input.revision)
        throw new AppError(409, 'BILLING_CONFLICT', 'Capability changed');
      if (!['SCHEDULED', 'ACTIVE'].includes(c.status) || c.ends_at <= new Date())
        throw new AppError(
          409,
          'CAPABILITY_EXPIRED',
          'Create a new grant for an expired capability',
        );
      const end = input.endsAt ? new Date(input.endsAt) : c.ends_at;
      if (!input.revoke && (end <= new Date() || end <= c.starts_at))
        throw new AppError(400, 'INVALID_INPUT', 'Future end required');
      await tx.execute(
        'UPDATE temporary_capabilities SET revision=revision+1,ends_at=?,status=?,revoked_by=?,revoked_at=? WHERE id=?',
        [
          end,
          input.revoke ? 'REVOKED' : c.status,
          input.revoke ? actor.user.id : null,
          input.revoke ? new Date() : null,
          c.id,
        ],
      );
      await appendBillingAudit(
        tx,
        'billing.capability.' + (input.revoke ? 'revoked' : 'extended'),
        actor.user,
        { type: 'ORGANIZATION', id: String(org.id), organizationId: String(org.id) },
        input.reason,
        c,
        { endsAt: end, status: input.revoke ? 'REVOKED' : c.status },
      );
      if (input.revoke)
        await this.notice(
          tx,
          String(org.id),
          'capability:' + id + ':revoke',
          'CAPABILITY_REVOKED',
          c.capability_key,
          actor.user.id,
        );
    });
  }
  async sweep(now = new Date()) {
    const s = this.subscriptions;
    await this.db.transaction((tx) => s.tariffs.applyDue(tx, now));
    const [orgs] = await this.db.pool.execute<RowDataPacket[]>(
      `SELECT DISTINCT organization_id FROM subscriptions p WHERE
     (is_current=1 AND status IN ('ACTIVE','TRIAL') AND
      (ends_at<=? OR (ends_at<=TIMESTAMPADD(DAY,7,?) AND (warning_7_for IS NULL OR warning_7_for<>ends_at)) OR
       (ends_at<=TIMESTAMPADD(DAY,1,?) AND (warning_1_for IS NULL OR warning_1_for<>ends_at)))) OR
     (is_current=0 AND status='ACTIVE' AND starts_at<=? AND NOT EXISTS
       (SELECT 1 FROM subscriptions c WHERE c.organization_id=p.organization_id AND c.is_current=1 AND c.status='PAUSED'))
     ORDER BY organization_id LIMIT 100`,
      [now, now, now, now],
    );
    for (const org of orgs)
      await this.db.transaction(async (tx) => {
        await s.tariffs.lock(tx);
        await s.settle(String(org.organization_id), tx, now);
      });
    const [caps] = await this.db.pool.execute<RowDataPacket[]>(
      `SELECT id FROM temporary_capabilities WHERE
      (status='SCHEDULED' AND starts_at<=?) OR
      (status='ACTIVE' AND (ends_at<=? OR (ends_at<=TIMESTAMPADD(DAY,1,?) AND (warning_for IS NULL OR warning_for<>ends_at))))
      ORDER BY ends_at,id LIMIT 100`,
      [now, now, now],
    );
    for (const item of caps)
      await this.db.transaction(async (tx) => {
        await s.tariffs.lock(tx);
        const [rows] = await tx.execute<RowDataPacket[]>(
          'SELECT * FROM temporary_capabilities WHERE id=?',
          [item.id],
        );
        const c = rows[0];
        if (!c || !['SCHEDULED', 'ACTIVE'].includes(c.status) || c.starts_at > now) return;
        if (c.ends_at <= now) {
          await tx.execute(
            "UPDATE temporary_capabilities SET status='EXPIRED',revision=revision+1 WHERE id=?",
            [c.id],
          );
          await this.notice(
            tx,
            String(c.organization_id),
            'capability:' + c.public_id + ':expire',
            'CAPABILITY_EXPIRED',
            c.capability_key,
          );
          await appendBillingAudit(
            tx,
            'billing.capability.expired',
            null,
            {
              type: 'ORGANIZATION',
              id: String(c.organization_id),
              organizationId: String(c.organization_id),
            },
            'Temporary grant expired',
            c,
            { status: 'EXPIRED' },
          );
        } else {
          if (c.status === 'SCHEDULED') {
            await tx.execute("UPDATE temporary_capabilities SET status='ACTIVE' WHERE id=?", [
              c.id,
            ]);
            await this.notice(
              tx,
              String(c.organization_id),
              'capability:' + c.public_id + ':grant',
              'CAPABILITY_GRANTED',
              `${c.capability_key}; до ${c.ends_at.toISOString()}`,
            );
          }
          if (
            c.ends_at.getTime() - now.getTime() <= 86400000 &&
            c.warning_for?.getTime() !== c.ends_at.getTime()
          ) {
            await this.notice(
              tx,
              String(c.organization_id),
              'capability:' + c.public_id + ':warning:' + c.ends_at.toISOString(),
              'CAPABILITY_EXPIRING',
              c.capability_key,
            );
            await tx.execute('UPDATE temporary_capabilities SET warning_for=? WHERE id=?', [
              c.ends_at,
              c.id,
            ]);
          }
        }
      });
  }
  async pauses(actor: AuthContext, page: number, pageSize: number) {
    const s = this.subscriptions;
    return this.db.transaction(async (tx) => {
      await s.tariffs.admin(actor, tx);
      const [r] = await tx.query<RowDataPacket[]>(
        'SELECT public_id id,pause_scope scope,status,reason,started_at,resumed_at FROM subscription_pauses ORDER BY id DESC LIMIT ? OFFSET ?',
        [pageSize, (page - 1) * pageSize],
      );
      return r;
    });
  }
  async pauseHistory(actor: AuthContext, id: string, page: number, pageSize: number) {
    const s = this.subscriptions;
    return this.db.transaction(async (tx) => {
      await s.tariffs.admin(actor, tx);
      const [r] = await tx.execute<RowDataPacket[]>(
        'SELECT id FROM subscription_pauses WHERE public_id=?',
        [id],
      );
      if (!r[0]) throw new AppError(404, 'PAUSE_NOT_FOUND', 'Pause not found');
      return billingAuditHistory(tx, 'SUBSCRIPTION_PAUSE', String(r[0].id), page, pageSize);
    });
  }
}
