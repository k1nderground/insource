import { z } from 'zod';
import { CHAT_LIMITS, LOGIN_FAILURE_LIMIT, PASSWORD_MIN_LENGTH } from '@insource/shared';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';

export const policySettings = {
  minimum_password_length: {
    group: 'security',
    schema: z.number().int().min(PASSWORD_MIN_LENGTH).max(128),
    fallback: PASSWORD_MIN_LENGTH,
  },
  failed_login_limit: {
    group: 'security',
    schema: z.number().int().min(1).max(LOGIN_FAILURE_LIMIT),
    fallback: LOGIN_FAILURE_LIMIT,
  },
  max_file_size_bytes: {
    group: 'files',
    schema: z.number().int().min(1).max(CHAT_LIMITS.fileBytes),
    fallback: CHAT_LIMITS.fileBytes,
  },
  allowed_mime_types: {
    group: 'files',
    schema: z
      .array(z.enum(CHAT_LIMITS.mime))
      .max(CHAT_LIMITS.mime.length)
      .refine((mimes) => new Set(mimes).size === mimes.length),
    fallback: [...CHAT_LIMITS.mime],
  },
};
export type PolicyKey = keyof typeof policySettings;

export async function platformPolicy<K extends PolicyKey>(
  query: Pool | PoolConnection,
  key: K,
): Promise<(typeof policySettings)[K]['fallback']> {
  const definition = policySettings[key];
  const [[row]] = await query.execute<RowDataPacket[]>(
    'SELECT setting_value FROM platform_settings WHERE setting_group=? AND setting_key=?',
    [definition.group, key],
  );
  return parsePlatformPolicy(key, row?.setting_value);
}

export function parsePlatformPolicy<K extends PolicyKey>(
  key: K,
  input: unknown,
): (typeof policySettings)[K]['fallback'] {
  const definition = policySettings[key];
  const stored = typeof input === 'string' ? JSON.parse(input) : input;
  const parsed = definition.schema.safeParse(key === 'allowed_mime_types' ? stored : stored?.value);
  return (
    parsed.success ? parsed.data : definition.fallback
  ) as (typeof policySettings)[K]['fallback'];
}
