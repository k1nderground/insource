import { isIP } from 'node:net';
import { z } from 'zod';
const secret = z
  .string()
  .min(32)
  .refine((v) => !v.includes('CHANGE_ME'), 'Generate a unique secret');
const envSchema = z.object({
  TRUST_PROXY_CIDRS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  PAYMENT_SIMULATION: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  PAYMENT_SIMULATION_PUBLIC_URL: z.url().optional(),
  AUTH_APP_URL: z.url().default('http://localhost:5173'),
  AUTH_COOKIE_NAME: z
    .string()
    .regex(/^[a-zA-Z0-9_]+$/)
    .default('insource_session'),
  AUTH_IP_LIMIT: z.coerce.number().int().min(5).default(30),
  AUTH_MAIL_IP_LIMIT: z.coerce.number().int().min(1).default(10),
  AUTH_TOKEN_IP_LIMIT: z.coerce.number().int().min(5).default(20),
  HTTP_RATE_LIMIT: z.coerce.number().int().min(10).default(100),
  AUTH_ARGON_MEMORY: z.coerce.number().int().min(19456).max(262144).default(65536),
  SMTP_HOST: z.string().default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_REQUIRE_TLS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.email().default('noreply@insource.test'),
  SMTP_EXTRA_FROM: z
    .string()
    .default('')
    .transform((value) => (value ? value.split(',').map((email) => email.trim()) : []))
    .pipe(z.array(z.email().max(254)).max(15)),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((v) => v.split(',').map((s) => z.url().parse(s.trim()))),
  MYSQL_HOST: z.string().min(1),
  MYSQL_PORT: z.coerce.number().int().positive().default(3306),
  MYSQL_DATABASE: z
    .string()
    .max(64)
    .regex(/^[a-zA-Z0-9_]+$/),
  MYSQL_USER: z.string().min(1),
  MYSQL_PASSWORD: z.string().min(1),
  MYSQL_POOL_SIZE: z.coerce.number().int().min(2).max(50).default(10),
  REDIS_URL: z.url().refine((v) => /^rediss?:/.test(v)),
  APP_SECRET: secret,
  AUTH_TOKEN_SECRET: secret,
  WS_PATH: z
    .string()
    .regex(/^\/[a-zA-Z0-9/_.-]+$/)
    .default('/socket.io'),
  STORAGE_ROOT: z.string().min(1).default('./storage'),
  STORAGE_MAX_BYTES: z.coerce.number().int().positive().max(104857600).default(10485760),
  STORAGE_ALLOWED_MIME: z
    .string()
    .default('image/jpeg,image/png,application/pdf,text/plain')
    .transform((v) => v.split(',').map((s) => s.trim())),
});
export function parseConfig(env: NodeJS.ProcessEnv) {
  const result = envSchema.safeParse(env);
  if (!result.success)
    throw new Error(
      `Invalid environment: ${result.error.issues.map((i) => i.path.join('.') + ': ' + i.message).join('; ')}`,
    );
  const config = result.data;
  const url = new URL(config.AUTH_APP_URL);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw new Error('Invalid AUTH_APP_URL');
  if (
    config.NODE_ENV === 'production' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    url.protocol !== 'https:'
  )
    throw new Error('AUTH_APP_URL must use HTTPS outside localhost');
  if (
    config.NODE_ENV === 'production' &&
    !['localhost', '127.0.0.1', 'mailpit'].includes(config.SMTP_HOST) &&
    !config.SMTP_SECURE &&
    !config.SMTP_REQUIRE_TLS
  )
    throw new Error('External production SMTP requires TLS');
  for (const cidr of config.TRUST_PROXY_CIDRS) {
    const [address, mask] = cidr.split('/');
    const family = isIP(address || '');
    if (
      !family ||
      (mask !== undefined &&
        (!/^\d+$/.test(mask) || Number(mask) < 1 || Number(mask) > (family === 4 ? 32 : 128)))
    )
      throw new Error('Invalid TRUST_PROXY_CIDRS');
  }
  return config;
}
export type Config = ReturnType<typeof parseConfig>;
