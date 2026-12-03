import { resolve } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { generalSetting, type GeneralSetting } from '../../general-settings.js';
import { LocalFileStorage } from '../../storage/index.js';
import type { AuthContext, AuthService } from '../auth/index.js';
import { appendAdminAudit } from '../audit/index.js';
import type { Database } from '../../database/index.js';
import { AppError } from '../../errors.js';

export const LOGO_MAX_BYTES = 256 * 1024;
type Logo = { key: string; mime: 'image/png' | 'image/jpeg' };

export class AdminBranding {
  private readonly storage: LocalFileStorage;

  constructor(
    private readonly db: Database,
    private readonly auth: AuthService,
  ) {
    this.storage = new LocalFileStorage({
      STORAGE_ROOT: resolve(auth.config.STORAGE_ROOT, 'branding'),
      STORAGE_MAX_BYTES: LOGO_MAX_BYTES,
      STORAGE_ALLOWED_MIME: ['image/png', 'image/jpeg'],
    });
  }

  async logo() {
    const { value } = await generalSetting(this.db.pool, 'platform_logo');
    if (!value) return null;
    return { data: await this.storage.download(value.key), mime: value.mime };
  }

  async replaceLogo(
    actor: AuthContext,
    upload: { data: Buffer; mime: Logo['mime'] } | null,
    revision: number,
    reason: string,
  ) {
    let fresh: Logo | null = null;
    if (upload)
      fresh = { mime: upload.mime, key: await this.storage.upload(upload.data, upload.mime) };
    let previous: Logo | null;
    try {
      previous = (await this.update(
        actor,
        'platform_logo',
        fresh,
        revision,
        reason,
      )) as Logo | null;
    } catch (error) {
      if (fresh) await this.storage.delete(fresh.key).catch(() => undefined);
      throw error;
    }
    if (previous?.key) await this.storage.delete(previous.key).catch(() => undefined);
  }

  async update(
    context: AuthContext,
    key: GeneralSetting,
    value: string | Logo | null,
    revision: number,
    reason: string,
  ) {
    return this.db.transaction(async (tx) => {
      const actor = await this.auth.writable(context, tx);
      this.auth.authorize({ ...context, user: actor }, 'platform.write', true);
      // A stable row protects first-time writes and subsequent optimistic updates.
      await tx.execute(
        "SELECT id FROM platform_settings WHERE setting_group='general' AND setting_key='platform_name' FOR UPDATE",
      );
      const [[row]] = await tx.execute<RowDataPacket[]>(
        "SELECT id,setting_value,revision FROM platform_settings WHERE setting_group='general' AND setting_key=? FOR UPDATE",
        [key],
      );
      if (Number(row?.revision ?? 0) !== revision)
        throw new AppError(409, 'ADMIN_CONFLICT', 'Reload settings before saving');
      const stored = JSON.stringify({ value });
      await tx.execute(
        "INSERT INTO platform_settings(setting_group,setting_key,setting_value,updated_by) VALUES ('general',?,?,?) ON DUPLICATE KEY UPDATE setting_value=?,updated_by=?,revision=revision+1",
        [key, stored, actor.id, stored, actor.id],
      );
      const [[record]] = await tx.execute<RowDataPacket[]>(
        "SELECT id FROM platform_settings WHERE setting_group='general' AND setting_key=?",
        [key],
      );
      const old =
        typeof row?.setting_value === 'string'
          ? JSON.parse(row.setting_value)?.value
          : row?.setting_value?.value;
      const projection = (input: unknown) =>
        key === 'platform_logo' ? { active: Boolean(input) } : { contact: input ?? null };
      await appendAdminAudit(
        tx,
        'admin.settings.' + key,
        actor,
        { type: 'PLATFORM_SETTING', id: record?.id },
        reason,
        projection(old),
        projection(value),
      );
      return old ?? null;
    });
  }
}
