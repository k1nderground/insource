import { z } from 'zod';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Config } from './config.js';

const image = z.object({
  key: z.uuid(),
  mime: z.enum(['image/png', 'image/jpeg']),
});
export const generalSettings = {
  platform_contact_email: z.email().max(254).nullable(),
  platform_logo: image.nullable(),
  system_email: z.email().max(254).nullable(),
};
export type GeneralSetting = keyof typeof generalSettings;

export async function generalSetting<K extends GeneralSetting>(
  db: Pool | PoolConnection,
  key: K,
): Promise<{ value: z.output<(typeof generalSettings)[K]> | null; revision: number }> {
  const [[row]] = await db.execute<RowDataPacket[]>(
    "SELECT revision,setting_value FROM platform_settings WHERE setting_group='general' AND setting_key=?",
    [key],
  );
  const stored =
    typeof row?.setting_value === 'string' ? JSON.parse(row.setting_value) : row?.setting_value;
  const parsed = generalSettings[key].safeParse(stored?.value);
  return {
    value: (parsed.success ? parsed.data : null) as z.output<(typeof generalSettings)[K]> | null,
    revision: Number(row?.revision ?? 0),
  };
}

export function allowedSenders(config: Config) {
  return [...new Set([config.SMTP_FROM, ...config.SMTP_EXTRA_FROM])];
}
