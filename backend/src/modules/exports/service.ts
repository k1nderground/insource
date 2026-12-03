import { appendNotificationEvent } from '../notifications/index.js';
import { randomUUID, createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { Database } from '../../database/index.js';
import type { Config } from '../../config.js';
import { AppError } from '../../errors.js';
import type { AuthContext, AuthService } from '../auth/index.js';
import { appendAdminAudit } from '../audit/index.js';
import { LocalFileStorage } from '../../storage/index.js';
import { ExportStorage } from './files.js';
import { exportData } from '../administration/index.js';
import { renderExport } from './render.js';

export class ExportsService {
  readonly files: ExportStorage;
  constructor(
    readonly db: Database,
    readonly auth: AuthService,
    readonly config: Config,
  ) {
    this.files = new ExportStorage(resolve(config.STORAGE_ROOT, 'exports'));
  }
  async authorize(actor: AuthContext, write = false) {
    const current = await this.auth.revalidate(actor);
    this.auth.authorize(current, 'platform.write', write);
    if (current.user.status !== 'ACTIVE')
      throw new AppError(403, 'FORBIDDEN', 'Export requires an active administrator');
    return current;
  }
  async create(actor: AuthContext, org: string, formats: string[], reason: string) {
    const current = await this.authorize(actor, true);
    return this.db.transaction(async (tx) => {
      await this.auth.writable(current, tx);
      await tx.query(
        "SELECT id FROM platform_settings WHERE setting_group='general' AND setting_key='platform_name' FOR UPDATE",
      );
      const [[busy]] = await tx.query<RowDataPacket[]>(
        "SELECT id FROM export_jobs WHERE status IN ('QUEUED','RUNNING') LIMIT 1",
      );
      if (busy) throw new AppError(409, 'EXPORT_BUSY', 'Another export is in progress');
      const [[organization]] = await tx.execute<RowDataPacket[]>(
        'SELECT id FROM organizations WHERE public_id=?',
        [org],
      );
      if (!organization) throw new AppError(404, 'NOT_FOUND', 'Organization not found');
      const id = randomUUID();
      await tx.execute(
        'INSERT INTO export_jobs(public_id,organization_id,requested_by,formats,data_scope) VALUES(?,?,?,?,?)',
        [
          id,
          organization.id,
          current.user.id,
          JSON.stringify(formats),
          JSON.stringify({ scope: 'ORGANIZATION', reason }),
        ],
      );
      await appendAdminAudit(
        tx,
        'admin.export.created',
        current.user,
        { type: 'ORGANIZATION', id: organization.id, organizationId: organization.id },
        reason,
        null,
        { formats, scope: 'ORGANIZATION' },
      );
      return { id };
    });
  }
  async list(actor: AuthContext, page: number) {
    const current = await this.authorize(actor);
    const [items] = await this.db.pool.execute<RowDataPacket[]>(
      `SELECT j.public_id id,o.name organization,u.email administrator,j.formats,j.data_scope scope,j.status,
       j.progress_percent progress,j.error_public_message error,j.created_at createdAt,j.files_expires_at expiresAt
       FROM export_jobs j JOIN organizations o ON o.id=j.organization_id JOIN users u ON u.id=j.requested_by
       WHERE j.requested_by=? ORDER BY j.id DESC LIMIT 20 OFFSET ?`,
      [current.user.id, (page - 1) * 20],
    );
    for (const item of items) {
      const [files] = await this.db.pool.execute<RowDataPacket[]>(
        'SELECT id,filename name,file_type format FROM export_files WHERE export_job_id=(SELECT id FROM export_jobs WHERE public_id=?) AND deleted_at IS NULL',
        [item.id],
      );
      item.files = files;
    }
    return { items, page };
  }
  async cancel(actor: AuthContext, id: string) {
    const current = await this.authorize(actor, true);
    await this.db.transaction(async (tx) => {
      await this.auth.writable(current, tx);
      const [[job]] = await tx.execute<RowDataPacket[]>(
        'SELECT id,organization_id FROM export_jobs WHERE public_id=? AND requested_by=? FOR UPDATE',
        [id, current.user.id],
      );
      if (!job) throw new AppError(404, 'NOT_FOUND', 'Export not found');
      const [result] = await tx.execute<ResultSetHeader>(
        "UPDATE export_jobs SET status='CANCELLED',cancelled_at=UTC_TIMESTAMP(3) WHERE public_id=? AND requested_by=? AND status IN ('QUEUED','RUNNING')",
        [id, current.user.id],
      );
      if (!result.affectedRows)
        throw new AppError(409, 'EXPORT_STATE', 'Export is unavailable for cancellation');
      await appendAdminAudit(
        tx,
        'admin.export.cancelled',
        current.user,
        { type: 'ORGANIZATION', id: job.organization_id, organizationId: job.organization_id },
        'Export cancelled by requester',
        null,
        { exportId: id, status: 'CANCELLED' },
      );
    });
  }
  async download(actor: AuthContext, id: string, file: string) {
    const current = await this.authorize(actor);
    return this.db.transaction(async (tx) => {
      const [[row]] = await tx.execute<RowDataPacket[]>(
        `SELECT f.*,j.organization_id FROM export_files f JOIN export_jobs j ON j.id=f.export_job_id
         WHERE j.public_id=? AND j.requested_by=? AND f.id=? AND f.deleted_at IS NULL
         AND j.status='COMPLETED' AND j.files_expires_at>UTC_TIMESTAMP(3) FOR UPDATE`,
        [id, current.user.id, file],
      );
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Export file unavailable');
      const data = await this.files.download(row.storage_key);
      await appendAdminAudit(
        tx,
        'admin.export.downloaded',
        current.user,
        { type: 'ORGANIZATION', id: row.organization_id, organizationId: row.organization_id },
        'Downloaded ' + id,
      );
      return { data, name: String(row.filename) };
    });
  }
  async process(id: string) {
    const lock = await this.db.connection();
    const keys: string[] = [];
    let acquired = false;
    try {
      const [[result]] = await lock.query<RowDataPacket[]>(
        "SELECT GET_LOCK(CONCAT(DATABASE(),':export'),0) acquired",
      );
      acquired = Number(result?.acquired) === 1;
      if (!acquired) return;
      const [[job]] = await lock.execute<RowDataPacket[]>(
        'SELECT * FROM export_jobs WHERE public_id=?',
        [id],
      );
      if (!job || !['QUEUED', 'RUNNING'].includes(job.status)) return;
      await lock.execute(
        "UPDATE export_jobs SET status='RUNNING',started_at=COALESCE(started_at,UTC_TIMESTAMP(3)),progress_percent=5 WHERE id=?",
        [job.id],
      );
      const checkpoint = async () => {
        const [[state]] = await lock.execute<RowDataPacket[]>(
          'SELECT status FROM export_jobs WHERE id=?',
          [job.id],
        );
        if (state?.status !== 'RUNNING') throw new Error('EXPORT_CANCELLED');
      };
      const data = await this.db.transaction(async (tx) => {
        await checkpoint();
        return exportData(tx, String(job.organization_id));
      });
      const formats = typeof job.formats === 'string' ? JSON.parse(job.formats) : job.formats;
      await lock.execute('UPDATE export_jobs SET progress_percent=35 WHERE id=?', [job.id]);
      const artifacts = await renderExport(
        data,
        formats,
        new LocalFileStorage({
          ...this.config,
          STORAGE_ROOT: resolve(this.config.STORAGE_ROOT, 'attachments'),
        }),
        checkpoint,
      );
      const saved: { type: string; name: string; data: Uint8Array; key: string }[] = [];
      for (const artifact of artifacts) {
        await checkpoint();
        const key = await this.files.upload(artifact.data);
        keys.push(key);
        saved.push({ ...artifact, key });
      }
      await this.db.transaction(async (tx) => {
        const [[state]] = await tx.execute<RowDataPacket[]>(
          'SELECT status FROM export_jobs WHERE id=? FOR UPDATE',
          [job.id],
        );
        if (state?.status !== 'RUNNING') throw new Error('EXPORT_CANCELLED');
        const [[user]] = await tx.execute<RowDataPacket[]>(
          'SELECT status,role FROM users WHERE id=?',
          [job.requested_by],
        );
        if (user?.status !== 'ACTIVE' || user.role !== 'PLATFORM_ADMIN')
          throw new Error('EXPORT_PERMISSION_CHANGED');
        for (const file of saved)
          await tx.execute(
            'INSERT INTO export_files(export_job_id,file_type,filename,storage_key,file_size_bytes,checksum_sha256) VALUES(?,?,?,?,?,?)',
            [
              job.id,
              file.type,
              file.name,
              file.key,
              file.data.length,
              createHash('sha256').update(file.data).digest('hex'),
            ],
          );
        await tx.execute(
          "UPDATE export_jobs SET status='COMPLETED',progress_percent=100,completed_at=UTC_TIMESTAMP(3),files_expires_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 24 HOUR) WHERE id=?",
          [job.id],
        );
        await appendAdminAudit(
          tx,
          'admin.export.completed',
          { id: String(job.requested_by), role: 'PLATFORM_ADMIN' },
          {
            type: 'ORGANIZATION',
            id: String(job.organization_id),
            organizationId: String(job.organization_id),
          },
          'Export ' + id + ' completed',
          null,
          { formats, status: 'COMPLETED' },
        );
        await appendNotificationEvent(tx, 'export:' + id, {
          kind: 'export.completed',
          organizationId: String(job.organization_id),
          actorId: null,
          recipientId: String(job.requested_by),
          exportId: id,
          details:
            String(data.datasets['Организация']?.[0]?.name || '') +
            ' · ' +
            new Date().toISOString(),
        });
      });
      keys.length = 0;
    } catch (error) {
      await this.db.pool.execute(
        "UPDATE export_jobs SET status='ERROR',error_code='EXPORT_FAILED',error_public_message='Не удалось сформировать экспорт. Создайте новое задание.' WHERE public_id=? AND status IN ('QUEUED','RUNNING')",
        [id],
      );
      if (this.config.LOG_LEVEL !== 'silent')
        process.stderr.write(
          'Export failed: ' +
            ((error as { code?: string }).code?.match(/^[A-Z_]+$/)?.[0] || 'EXPORT_FAILED') +
            '\n',
        );
    } finally {
      for (const key of keys) await this.files.delete(key);
      if (acquired) await lock.query("SELECT RELEASE_LOCK(CONCAT(DATABASE(),':export'))");
      lock.release();
    }
  }
  async cleanup() {
    const [active] = await this.db.pool.query<RowDataPacket[]>(
      "SELECT id FROM export_jobs WHERE status IN ('QUEUED','RUNNING') LIMIT 1",
    );
    if (!active.length) {
      const [registered] = await this.db.pool.query<RowDataPacket[]>(
        'SELECT storage_key FROM export_files WHERE deleted_at IS NULL',
      );
      const retained = new Set(registered.map((file) => file.storage_key));
      for (const key of await this.files.keys())
        if (!retained.has(key)) await this.files.delete(key);
    }
    const [files] = await this.db.pool.query<RowDataPacket[]>(
      'SELECT f.id,f.storage_key FROM export_files f JOIN export_jobs j ON j.id=f.export_job_id WHERE f.deleted_at IS NULL AND j.files_expires_at<=UTC_TIMESTAMP(3)',
    );
    for (const file of files) {
      await this.files.delete(file.storage_key);
      await this.db.pool.execute('UPDATE export_files SET deleted_at=UTC_TIMESTAMP(3) WHERE id=?', [
        file.id,
      ]);
    }
  }
}
