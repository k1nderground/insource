import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from './config.js';
import { createLogger } from './logging.js';
import { resolveTenant, tenantId } from './tenancy/context.js';
import type { TenantContext } from './tenancy/context.js';
import { LocalFileStorage } from './storage/index.js';
import { buildApp } from './app.js';
import { baselineStatements } from './database/migrate.js';
export const testEnvironment = {
  MYSQL_HOST: 'localhost',
  MYSQL_USER: 'test',
  MYSQL_PASSWORD: 'test',
  MYSQL_DATABASE: 'test',
  REDIS_URL: 'redis://localhost:6379',
  APP_SECRET: 'a'.repeat(32),
  AUTH_TOKEN_SECRET: 'b'.repeat(32),
  LOG_LEVEL: 'silent',
};
const config = parseConfig(testEnvironment);
const logger = createLogger(config);
const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
describe('configuration', () => {
  it('rejects invalid ports and placeholder secrets without echoing secrets', () => {
    expect(() => parseConfig({ ...testEnvironment, PORT: '0' })).toThrow('PORT');
    expect(() =>
      parseConfig({ ...testEnvironment, APP_SECRET: 'CHANGE_ME_' + 's'.repeat(40) }),
    ).toThrow('APP_SECRET');
    expect(() => parseConfig({ ...testEnvironment, REDIS_URL: 'https://example.com' })).toThrow(
      'REDIS_URL',
    );
  });
});
describe('tenant isolation', () => {
  const principal = { userId: '1', level: 'organization' as const };
  it('requires authenticated membership and refuses cross-tenant access', async () => {
    const access = { canAccess: async (_p: unknown, org: string) => org === '7' };
    await expect(resolveTenant(undefined, '7', access)).rejects.toMatchObject({ status: 401 });
    await expect(resolveTenant(principal, '8', access)).rejects.toMatchObject({ status: 403 });
    expect(tenantId(await resolveTenant(principal, '7', access))).toBe('7');
    expect(() => tenantId({ organizationId: '8' } as TenantContext)).toThrow();
  });
  it('does not silently give platform roles tenant access', async () => {
    await expect(
      resolveTenant({ userId: '2', level: 'platform-admin' }, '7', {
        canAccess: async () => false,
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
describe('private local storage', () => {
  it('round-trips bytes, rejects traversal, oversize and spoofed MIME', async () => {
    const root = await mkdtemp(join(tmpdir(), 'insource-'));
    temporary.push(root);
    const storage = new LocalFileStorage({
      STORAGE_ROOT: root,
      STORAGE_MAX_BYTES: 100,
      STORAGE_ALLOWED_MIME: ['text/plain', 'image/png'],
    });
    const bytes = Buffer.from('private content');
    const key = await storage.upload(bytes, 'text/plain');
    expect(await storage.exists(key)).toBe(true);
    expect(Buffer.from(await storage.download(key))).toEqual(bytes);
    await expect(storage.download('../secret')).rejects.toThrow();
    await expect(storage.upload(Buffer.alloc(101), 'text/plain')).rejects.toMatchObject({
      status: 413,
    });
    await expect(storage.upload(bytes, 'image/png')).rejects.toMatchObject({ status: 415 });
    await storage.delete(key);
    await storage.delete(key);
    expect(await storage.exists(key)).toBe(false);
  });
});
describe('HTTP foundation', () => {
  it('reports real dependency failures and includes security headers', async () => {
    const app = await buildApp(config, logger, {
      mysql: async () => {
        throw new Error('password=hidden');
      },
      redis: async () => 'PONG',
    });
    try {
      const response = await app.inject('/api/v1/health/ready');
      expect(response.statusCode).toBe(503);
      expect(response.json().dependencies).toEqual({ mysql: false, redis: true });
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.body).not.toContain('hidden');
      const missing = await app.inject('/missing');
      expect(missing.json().error.code).toBe('NOT_FOUND');
      const cors = await app.inject({
        url: '/api/v1/health/live',
        headers: { origin: 'https://evil.example' },
      });
      expect(cors.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('hides internal errors and returns a request ID', async () => {
    const app = await buildApp(config, logger, { mysql: async () => {}, redis: async () => {} });
    app.get('/internal-failure', async () => {
      throw new Error('secret internal detail');
    });
    try {
      const response = await app.inject('/internal-failure');
      expect(response.statusCode).toBe(500);
      expect(response.json().error.code).toBe('INTERNAL_ERROR');
      expect(response.json().error.requestId).toBeTruthy();
      expect(response.body).not.toContain('secret internal detail');
    } finally {
      await app.close();
    }
  });
  it('rate limits requests', async () => {
    const app = await buildApp(config, logger, { mysql: async () => {}, redis: async () => {} });
    try {
      for (let i = 0; i < 100; i++) await app.inject('/api/v1/health/live');
      expect((await app.inject('/api/v1/health/live')).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
it('baseline selects the configured database without changing business DDL', () => {
  const statements = baselineStatements(
    '-- comment\nCREATE DATABASE IF NOT EXISTS insource CHARACTER SET utf8mb4; USE insource; CREATE TABLE users (id INT);',
  );
  expect(statements).toEqual(['CREATE TABLE users (id INT)']);
});
