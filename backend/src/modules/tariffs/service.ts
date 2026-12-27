import { randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { TariffTerms, TariffView } from '@insource/shared';
import type { AuthService, AuthContext } from '../auth/index.js';
import { appendBillingAudit, billingAuditHistory } from '../audit/index.js';
import type { Database } from '../../database/index.js';
import { AppError } from '../../errors.js';
export class TariffsService {
  constructor(
    readonly db: Database,
    readonly auth: AuthService,
  ) {}
  async admin(actor: AuthContext, tx: PoolConnection, write = false) {
    // HTTP supplies a validated session; refresh account facts on the same connection.
    // Borrowing another pool connection from inside this transaction can exhaust the pool.
    const user = write
      ? await this.auth.writable(actor, tx)
      : await this.auth.users.byId(actor.user.id, tx);
    if (!user || !['ACTIVE', 'BLOCKED'].includes(user.status))
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    const current = { ...actor, user };
    this.auth.authorize(current, write ? 'platform.write' : 'platform.read', write);
    return current;
  }
  async lock(tx: PoolConnection) {
    await tx.query('SELECT id FROM subscription_control WHERE id=1 FOR UPDATE');
  }
  async version(publicId: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT v.*,t.status,t.code,t.public_id tariff_public_id,t.revision,t.current_version_id FROM tariff_versions v JOIN tariffs t ON t.id=v.tariff_id WHERE v.public_id=?',
      [publicId],
    );
    if (!r[0]) throw new AppError(404, 'TARIFF_NOT_FOUND', 'Tariff not found');
    return r[0];
  }
  async byInternal(id: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT public_id FROM tariff_versions WHERE id=?',
      [id],
    );
    if (!r[0]) throw new AppError(404, 'TARIFF_NOT_FOUND', 'Tariff not found');
    return this.version(r[0].public_id, tx);
  }
  async current(id: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT v.*,t.status,t.code,t.public_id tariff_public_id,t.revision,t.current_version_id FROM tariffs t JOIN tariff_versions v ON v.id=t.current_version_id WHERE t.public_id=?',
      [id],
    );
    if (!r[0]) throw new AppError(404, 'TARIFF_NOT_FOUND', 'Tariff not found');
    return r[0];
  }
  view(r: RowDataPacket, includeCode = false): TariffView {
    return {
      id: r.tariff_public_id,
      ...(includeCode ? { code: r.code } : {}),
      status: r.status,
      revision: Number(r.revision),
      versionId: r.public_id,
      version: Number(r.version_number),
      effectiveFrom: r.effective_from.toISOString(),
      terms: {
        name: r.name,
        description: r.description,
        billingPeriod: r.billing_period,
        price: String(r.price),
        currency: r.currency,
        employeeLimit: Number(r.employee_limit),
        features: typeof r.features === 'string' ? JSON.parse(r.features) : r.features,
        supportLevel: r.support_level,
      },
    };
  }
  async insertVersion(
    tx: PoolConnection,
    id: string,
    number: number,
    terms: TariffTerms,
    at: Date,
    actor: string,
    reason: string,
  ) {
    const [r] = await tx.execute<ResultSetHeader>(
      'INSERT INTO tariff_versions(public_id,tariff_id,version_number,name,description,billing_period,price,currency,employee_limit,features,support_level,effective_from,created_by,change_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [
        randomUUID(),
        id,
        number,
        terms.name,
        terms.description,
        terms.billingPeriod,
        terms.price,
        terms.currency,
        terms.employeeLimit,
        JSON.stringify(terms.features),
        terms.supportLevel,
        at,
        actor,
        reason,
      ],
    );
    return String(r.insertId);
  }
  async list(actor?: AuthContext, page = 1, pageSize = 20) {
    return this.db.transaction(async (tx) => {
      const current = actor ? await this.admin(actor, tx) : undefined;
      await this.applyDue(tx, new Date());
      const [r] = await tx.query<RowDataPacket[]>(
        `SELECT v.*,t.status,t.code,t.public_id tariff_public_id,t.revision FROM tariffs t JOIN tariff_versions v ON v.id=t.current_version_id ${actor ? '' : "WHERE t.status='PUBLISHED'"} ORDER BY t.id DESC LIMIT ? OFFSET ?`,
        [pageSize, (page - 1) * pageSize],
      );
      return r.map((r) => this.view(r, current?.user.role === 'PLATFORM_ADMIN'));
    });
  }
  async detail(id: string) {
    return this.db.transaction(async (tx) => {
      await this.applyDue(tx, new Date());
      const row = await this.current(id, tx);
      if (row.status !== 'PUBLISHED')
        throw new AppError(404, 'TARIFF_NOT_FOUND', 'Tariff not found');
      return this.view(row);
    });
  }
  async create(actor: AuthContext, input: { terms: TariffTerms; reason: string }) {
    return this.db.transaction(async (tx) => {
      await this.admin(actor, tx, true);
      await this.lock(tx);
      const id = randomUUID();
      const [r] = await tx.execute<ResultSetHeader>(
        'INSERT INTO tariffs(public_id,code,created_by) VALUES(?,?,?)',
        [id, 'tariff-' + id, actor.user.id],
      );
      const version = await this.insertVersion(
        tx,
        String(r.insertId),
        1,
        input.terms,
        new Date(),
        actor.user.id,
        input.reason,
      );
      await tx.execute('UPDATE tariffs SET current_version_id=? WHERE id=?', [version, r.insertId]);
      await appendBillingAudit(
        tx,
        'billing.tariff.created',
        actor.user,
        { type: 'TARIFF', id: String(r.insertId) },
        input.reason,
        null,
        input.terms,
      );
      return this.view(await this.current(id, tx), true);
    });
  }
  async revise(
    actor: AuthContext,
    id: string,
    input: { revision: number; terms: TariffTerms; reason: string },
  ) {
    return this.db.transaction(async (tx) => {
      await this.admin(actor, tx, true);
      await this.applyDue(tx, new Date());
      const old = await this.current(id, tx);
      this.checkRevision(old, input.revision);
      const [[n]] = await tx.query<RowDataPacket[]>(
        'SELECT MAX(version_number)+1 n FROM tariff_versions WHERE tariff_id=?',
        [old.tariff_id],
      );
      const version = await this.insertVersion(
        tx,
        String(old.tariff_id),
        Number(n!.n),
        input.terms,
        new Date(),
        actor.user.id,
        input.reason,
      );
      await tx.execute('UPDATE tariffs SET current_version_id=?,revision=revision+1 WHERE id=?', [
        version,
        old.tariff_id,
      ]);
      await appendBillingAudit(
        tx,
        'billing.tariff.revised',
        actor.user,
        { type: 'TARIFF', id: String(old.tariff_id) },
        input.reason,
        this.view(old),
        input.terms,
      );
      return this.view(await this.current(id, tx));
    });
  }
  checkRevision(row: RowDataPacket, revision: number) {
    if (Number(row.revision) !== revision)
      throw new AppError(409, 'BILLING_CONFLICT', 'Billing data changed');
  }
  async state(
    actor: AuthContext,
    id: string,
    input: { revision: number; status: string; reason: string },
  ) {
    return this.db.transaction(async (tx) => {
      await this.admin(actor, tx, true);
      await this.applyDue(tx, new Date());
      const old = await this.current(id, tx);
      this.checkRevision(old, input.revision);
      await tx.execute(
        "UPDATE tariffs SET status=?,revision=revision+1,deleted_at=IF(?='DELETED',UTC_TIMESTAMP(3),deleted_at),restored_at=IF(?='PUBLISHED',UTC_TIMESTAMP(3),restored_at) WHERE id=?",
        [input.status, input.status, input.status, old.tariff_id],
      );
      if (input.status === 'PUBLISHED') {
        const [deletions] = await tx.execute<RowDataPacket[]>(
          "SELECT id FROM scheduled_tariff_changes WHERE tariff_id=? AND status='SCHEDULED' AND change_type='DELETE'",
          [old.tariff_id],
        );
        for (const d of deletions)
          await this.onNotice?.(
            tx,
            String(old.tariff_id),
            'tariff-delete-cancel:' + d.id,
            'TARIFF_DELETE_CANCELLED',
            input.reason,
            actor.user.id,
          );
        await tx.execute(
          "UPDATE scheduled_tariff_changes SET status='CANCELLED',cancelled_by=? WHERE tariff_id=? AND status='SCHEDULED' AND change_type='DELETE'",
          [actor.user.id, old.tariff_id],
        );
      }
      if (input.status === 'DELETED' || old.status === 'DELETED')
        await tx.execute(
          "UPDATE scheduled_tariff_changes SET status='CANCELLED',cancelled_by=? WHERE tariff_id=? AND status='SCHEDULED'",
          [actor.user.id, old.tariff_id],
        );
      await appendBillingAudit(
        tx,
        'billing.tariff.state',
        actor.user,
        { type: 'TARIFF', id: String(old.tariff_id) },
        input.reason,
        { status: old.status },
        { status: input.status },
      );
      return this.view(await this.current(id, tx));
    });
  }
  async versions(actor: AuthContext, id: string, page: number, pageSize: number) {
    return this.db.transaction(async (tx) => {
      const current = await this.admin(actor, tx);
      const includeCode = current.user.role === 'PLATFORM_ADMIN';
      const t = await this.current(id, tx);
      const [r] = await tx.query<RowDataPacket[]>(
        'SELECT v.*,t.status,t.code,t.public_id tariff_public_id,t.revision FROM tariff_versions v JOIN tariffs t ON t.id=v.tariff_id WHERE v.tariff_id=? ORDER BY v.version_number DESC LIMIT ? OFFSET ?',
        [t.tariff_id, pageSize, (page - 1) * pageSize],
      );
      const history = (await billingAuditHistory(
        tx,
        'TARIFF',
        String(t.tariff_id),
        page,
        pageSize,
      )) as RowDataPacket[];
      // Older audit snapshots can contain the tariff code; keep them private too.
      const snapshot = (value: unknown) => {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const copy = { ...parsed };
          delete copy.code;
          return typeof value === 'string' ? JSON.stringify(copy) : copy;
        }
        return value;
      };
      return {
        versions: r.map((r) => this.view(r, includeCode)),
        history: includeCode
          ? history
          : history.map((entry) => ({
              ...entry,
              old_values: snapshot(entry.old_values),
              new_values: snapshot(entry.new_values),
            })),
      };
    });
  }
  onNotice?: (
    tx: PoolConnection,
    tariffId: string,
    key: string,
    notice: 'TARIFF_CHANGE_7' | 'TARIFF_DELETE_SCHEDULED' | 'TARIFF_DELETE_CANCELLED',
    details: string,
    actorId: string | null,
  ) => Promise<void>;
  async schedule(
    actor: AuthContext,
    id: string,
    input: {
      revision: number;
      at: string;
      change: 'UPDATE' | 'DELETE';
      terms?: TariffTerms;
      reason: string;
    },
  ) {
    return this.db.transaction(async (tx) => {
      await this.admin(actor, tx, true);
      await this.applyDue(tx, new Date());
      const old = await this.current(id, tx);
      this.checkRevision(old, input.revision);
      if (old.status === 'DELETED' || new Date(input.at) <= new Date())
        throw new AppError(409, 'SCHEDULE_UNAVAILABLE', 'Future date and existing tariff required');
      const version = input.terms
        ? await this.insertVersion(
            tx,
            String(old.tariff_id),
            Number(
              (
                await tx.query<RowDataPacket[]>(
                  'SELECT MAX(version_number)+1 n FROM tariff_versions WHERE tariff_id=?',
                  [old.tariff_id],
                )
              )[0][0]!.n,
            ),
            input.terms,
            new Date(input.at),
            actor.user.id,
            input.reason,
          )
        : String(old.id);
      const [r] = await tx.execute<ResultSetHeader>(
        'INSERT INTO scheduled_tariff_changes(tariff_id,target_version_id,scheduled_at,change_type,created_by,reason) VALUES(?,?,?,?,?,?)',
        [old.tariff_id, version, new Date(input.at), input.change, actor.user.id, input.reason],
      );
      await tx.execute('UPDATE tariffs SET revision=revision+1 WHERE id=?', [old.tariff_id]);
      await appendBillingAudit(
        tx,
        'billing.tariff.scheduled',
        actor.user,
        { type: 'TARIFF', id: String(old.tariff_id) },
        input.reason,
        null,
        { id: String(r.insertId), ...input },
      );
      if (input.change === 'DELETE')
        await this.onNotice?.(
          tx,
          String(old.tariff_id),
          'tariff-delete:' + r.insertId,
          'TARIFF_DELETE_SCHEDULED',
          `Удаление ${old.name}: ${input.at}`,
          actor.user.id,
        );
      return { id: String(r.insertId) };
    });
  }
  async schedules(actor: AuthContext, page: number, pageSize: number) {
    return this.db.transaction(async (tx) => {
      await this.admin(actor, tx);
      const [r] = await tx.query<RowDataPacket[]>(
        'SELECT s.id,s.scheduled_at,s.status,s.change_type,s.reason,t.revision,t.public_id tariffId,v.public_id versionId FROM scheduled_tariff_changes s JOIN tariffs t ON t.id=s.tariff_id JOIN tariff_versions v ON v.id=s.target_version_id ORDER BY s.scheduled_at DESC,s.id DESC LIMIT ? OFFSET ?',
        [pageSize, (page - 1) * pageSize],
      );
      return r;
    });
  }
  async editSchedule(
    actor: AuthContext,
    id: string,
    input: { revision: number; at: string; terms?: TariffTerms; reason: string },
  ) {
    return this.db.transaction(async (tx) => {
      await this.admin(actor, tx, true);
      await this.applyDue(tx, new Date());
      const [r] = await tx.execute<RowDataPacket[]>(
        'SELECT s.*,t.revision,t.status tariff_status FROM scheduled_tariff_changes s JOIN tariffs t ON t.id=s.tariff_id WHERE s.id=?',
        [id],
      );
      const row = r[0];
      if (!row) throw new AppError(404, 'SCHEDULE_NOT_FOUND', 'Schedule not found');
      this.checkRevision(row, input.revision);
      if (
        row.status !== 'SCHEDULED' ||
        row.scheduled_at <= new Date() ||
        new Date(input.at) <= new Date() ||
        row.tariff_status === 'DELETED'
      )
        throw new AppError(409, 'SCHEDULE_EXECUTED', 'Scheduled change cannot be edited');
      const oldVersion = await this.byInternal(String(row.target_version_id), tx);
      const [[n]] = await tx.query<RowDataPacket[]>(
        'SELECT MAX(version_number)+1 n FROM tariff_versions WHERE tariff_id=?',
        [row.tariff_id],
      );
      const version =
        row.change_type === 'UPDATE'
          ? await this.insertVersion(
              tx,
              String(row.tariff_id),
              Number(n!.n),
              input.terms || this.view(oldVersion).terms,
              new Date(input.at),
              actor.user.id,
              input.reason,
            )
          : String(row.target_version_id);
      await tx.execute(
        'UPDATE scheduled_tariff_changes SET scheduled_at=?,target_version_id=?,reason=? WHERE id=?',
        [new Date(input.at), version, input.reason, id],
      );
      await tx.execute('UPDATE tariffs SET revision=revision+1 WHERE id=?', [row.tariff_id]);
      await appendBillingAudit(
        tx,
        'billing.tariff.schedule.edited',
        actor.user,
        { type: 'TARIFF', id: String(row.tariff_id) },
        input.reason,
        row,
        { at: input.at, terms: input.terms },
      );
      if (row.change_type === 'DELETE')
        await this.onNotice?.(
          tx,
          String(row.tariff_id),
          'tariff-delete-edited:' + id + ':' + (input.revision + 1),
          'TARIFF_DELETE_SCHEDULED',
          `Новая дата удаления: ${input.at}`,
          actor.user.id,
        );
    });
  }
  async cancelSchedule(actor: AuthContext, id: string, reason: string) {
    return this.db.transaction(async (tx) => {
      await this.admin(actor, tx, true);
      await this.applyDue(tx, new Date());
      const [r] = await tx.execute<RowDataPacket[]>(
        'SELECT * FROM scheduled_tariff_changes WHERE id=?',
        [id],
      );
      const row = r[0];
      if (!row) throw new AppError(404, 'SCHEDULE_NOT_FOUND', 'Schedule not found');
      if (row.status === 'CANCELLED') return;
      if (row.status !== 'SCHEDULED' || row.scheduled_at <= new Date())
        throw new AppError(409, 'SCHEDULE_EXECUTED', 'Scheduled change is no longer editable');
      await tx.execute(
        "UPDATE scheduled_tariff_changes SET status='CANCELLED',cancelled_by=? WHERE id=?",
        [actor.user.id, row.id],
      );
      await tx.execute('UPDATE tariffs SET revision=revision+1 WHERE id=?', [row.tariff_id]);
      await appendBillingAudit(
        tx,
        'billing.tariff.schedule.cancelled',
        actor.user,
        { type: 'TARIFF', id: String(row.tariff_id) },
        reason,
        row,
        null,
      );
      if (row.change_type === 'DELETE')
        await this.onNotice?.(
          tx,
          String(row.tariff_id),
          'tariff-delete-cancel:' + row.id,
          'TARIFF_DELETE_CANCELLED',
          reason,
          actor.user.id,
        );
    });
  }
  async applyDue(tx: PoolConnection, now: Date) {
    await this.lock(tx);
    const [rows] = await tx.execute<RowDataPacket[]>(
      "SELECT s.*,t.status tariff_status,t.current_version_id FROM scheduled_tariff_changes s JOIN tariffs t ON t.id=s.tariff_id WHERE s.status='SCHEDULED' AND s.scheduled_at<=TIMESTAMPADD(DAY,7,?) ORDER BY s.scheduled_at,s.id",
      [now],
    );
    const removed = new Set<string>();
    for (const row of rows) {
      if (removed.has(String(row.tariff_id))) continue;
      if (row.tariff_status === 'DELETED') {
        await tx.execute("UPDATE scheduled_tariff_changes SET status='CANCELLED' WHERE id=?", [
          row.id,
        ]);
        continue;
      }
      if (row.scheduled_at > now) {
        if (
          row.change_type === 'UPDATE' &&
          row.scheduled_at.getTime() - now.getTime() <= 7 * 86400000
        ) {
          const next = await this.byInternal(String(row.target_version_id), tx);
          await this.onNotice?.(
            tx,
            String(row.tariff_id),
            'tariff-change:' + row.id + ':' + row.scheduled_at.toISOString(),
            'TARIFF_CHANGE_7',
            `${next.name}; с ${row.scheduled_at.toISOString()}: ${JSON.stringify(this.view(next).terms)}`,
            null,
          );
        }
        continue;
      }
      await tx.execute(
        "UPDATE tariffs SET current_version_id=IF(?='UPDATE',?,current_version_id),status=IF(?='DELETE','DELETED',status),deleted_at=IF(?='DELETE',?,deleted_at),revision=revision+1 WHERE id=?",
        [
          row.change_type,
          row.target_version_id,
          row.change_type,
          row.change_type,
          now,
          row.tariff_id,
        ],
      );
      await tx.execute(
        "UPDATE scheduled_tariff_changes SET status='EXECUTED',executed_at=? WHERE id=?",
        [now, row.id],
      );
      if (row.change_type === 'DELETE') removed.add(String(row.tariff_id));
      if (row.change_type === 'DELETE')
        await tx.execute(
          "UPDATE scheduled_tariff_changes SET status='CANCELLED' WHERE tariff_id=? AND status='SCHEDULED'",
          [row.tariff_id],
        );
      await appendBillingAudit(
        tx,
        'billing.tariff.schedule.executed',
        null,
        { type: 'TARIFF', id: String(row.tariff_id) },
        row.reason,
        row,
        { at: now, change: row.change_type },
      );
    }
  }
}
