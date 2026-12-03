import { parsePlatformPolicy, policySettings, type PolicyKey } from '../../platform-policy.js';
import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import type { Database } from '../../database/index.js';
import { appendAdminAudit } from '../audit/index.js';
import type { AuthContext, AuthService } from '../auth/index.js';
import { AppError } from '../../errors.js';

export class AdminSettings {
  constructor(
    private readonly db: Database,
    private readonly auth: AuthService,
  ) {}

  async branding() {
    const [rows] = await this.db.pool.execute<RowDataPacket[]>(
      "SELECT setting_value,revision FROM platform_settings WHERE setting_group='general' AND setting_key='platform_name'",
    );
    const value =
      typeof rows[0]?.setting_value === 'string'
        ? JSON.parse(rows[0].setting_value)
        : rows[0]?.setting_value;
    return {
      name: typeof value?.value === 'string' ? value.value : 'InSource',
      revision: Number(rows[0]?.revision ?? 1),
    };
  }

  async rename(context: AuthContext, name: string, revision: number, reason: string) {
    return this.db.transaction(async (tx) => {
      const actor = await this.auth.writable(context, tx);
      this.auth.authorize({ ...context, user: actor }, 'platform.write', true);
      const [rows] = await tx.execute<RowDataPacket[]>(
        "SELECT id,setting_value,revision FROM platform_settings WHERE setting_group='general' AND setting_key='platform_name' FOR UPDATE",
      );
      const row = rows[0];
      if (!row || Number(row.revision) !== revision)
        throw new AppError(409, 'ADMIN_CONFLICT', 'Reload settings before saving');
      const value = { value: name };
      await tx.execute(
        'UPDATE platform_settings SET setting_value=?,updated_by=?,revision=revision+1 WHERE id=?',
        [JSON.stringify(value), actor.id, row.id],
      );
      await appendAdminAudit(
        tx,
        'admin.settings.platform_name',
        actor,
        { type: 'PLATFORM_SETTING', id: row.id },
        reason,
        row.setting_value,
        value,
      );
    });
  }

  async policies() {
    const [rows] = await this.db.pool.query<RowDataPacket[]>(
      "SELECT setting_group,setting_key,setting_value,revision FROM platform_settings WHERE setting_group IN ('security','files')",
    );
    return Object.fromEntries(
      (Object.keys(policySettings) as PolicyKey[]).map((key) => {
        const row = rows.find(
          (row) => row.setting_key === key && row.setting_group === policySettings[key].group,
        );
        return [
          key,
          {
            value: parsePlatformPolicy(key, row?.setting_value),
            revision: Number(row?.revision ?? 0),
          },
        ];
      }),
    );
  }

  async changePolicy(
    context: AuthContext,
    key: PolicyKey,
    input: unknown,
    revision: number,
    reason: string,
  ) {
    const definition = policySettings[key];
    const parsed = definition.schema.safeParse(input);
    if (
      !parsed.success ||
      (key === 'max_file_size_bytes' && Number(input) > this.auth.config.STORAGE_MAX_BYTES)
    )
      throw new AppError(400, 'INVALID_INPUT', 'Value exceeds the approved policy bounds');
    await this.db.transaction(async (tx) => {
      const actor = await this.auth.writable(context, tx);
      this.auth.authorize({ ...context, user: actor }, 'platform.write', true);
      const [[row]] = await tx.execute<RowDataPacket[]>(
        'SELECT id,setting_value,revision FROM platform_settings WHERE setting_group=? AND setting_key=? FOR UPDATE',
        [definition.group, key],
      );
      if (!row || Number(row.revision) !== revision)
        throw new AppError(409, 'ADMIN_CONFLICT', 'Reload settings before saving');
      const value = key === 'allowed_mime_types' ? parsed.data : { value: parsed.data };
      await tx.execute(
        'UPDATE platform_settings SET setting_value=?,updated_by=?,revision=revision+1 WHERE id=?',
        [JSON.stringify(value), actor.id, row.id],
      );
      await appendAdminAudit(
        tx,
        'admin.settings.' + key,
        actor,
        { type: 'PLATFORM_SETTING', id: row.id },
        reason,
        { value: parsePlatformPolicy(key, row.setting_value) },
        { value: parsed.data },
      );
    });
  }

  async templates() {
    const [items] = await this.db.pool.query<RowDataPacket[]>(
      'SELECT public_id id,name,is_active active,revision FROM category_templates ORDER BY name,id LIMIT 101',
    );
    return items;
  }

  async template(
    context: AuthContext,
    input: { id?: string; revision?: number; name: string; active: boolean; reason: string },
  ) {
    return this.db.transaction(async (tx) => {
      const actor = await this.auth.writable(context, tx);
      this.auth.authorize({ ...context, user: actor }, 'platform.write', true);
      let row: RowDataPacket;
      const after = { name: input.name, active: input.active };
      if (input.id) {
        const [rows] = await tx.execute<RowDataPacket[]>(
          'SELECT * FROM category_templates WHERE public_id=? FOR UPDATE',
          [input.id],
        );
        if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'Category template not found');
        row = rows[0];
        if (row.revision !== input.revision)
          throw new AppError(409, 'ADMIN_CONFLICT', 'Reload template before saving');
        await tx.execute(
          'UPDATE category_templates SET name=?,is_active=?,revision=revision+1 WHERE id=?',
          [input.name, input.active, row.id],
        );
      } else {
        // Serialize provisioning limits so the UI and organization setup remain bounded.
        await tx.query(
          "SELECT id FROM platform_settings WHERE setting_group='general' AND setting_key='platform_name' FOR UPDATE",
        );
        const [[count]] = await tx.query<RowDataPacket[]>(
          'SELECT COUNT(*) count FROM category_templates',
        );
        if (Number(count?.count) >= 100)
          throw new AppError(409, 'TEMPLATE_LIMIT', 'Category template limit reached');
        const id = randomUUID();
        await tx.execute('INSERT INTO category_templates(public_id,name,is_active) VALUES(?,?,?)', [
          id,
          input.name,
          input.active,
        ]);
        const [[created]] = await tx.execute<RowDataPacket[]>(
          'SELECT id FROM category_templates WHERE public_id=?',
          [id],
        );
        row = created!;
      }
      await appendAdminAudit(
        tx,
        'admin.category_template.saved',
        actor,
        { type: 'CATEGORY_TEMPLATE', id: row.id },
        input.reason,
        input.id ? { name: row.name, active: !!row.is_active } : null,
        after,
      );
    });
  }
}
