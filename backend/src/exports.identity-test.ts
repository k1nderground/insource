import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { RowDataPacket } from 'mysql2/promise';
import ExcelJS from 'exceljs';
import { ExportsService } from './modules/exports/index.js';
import { safeCell } from './modules/exports/render.js';

import type { Role } from '@insource/shared';
import { buildApp } from './app.js';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { createLogger } from './logging.js';
import { AuthService } from './modules/auth/index.js';
import { UsersService } from './modules/users/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { createRedis } from './redis.js';

if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const storage = mkdtempSync(join(tmpdir(), 'insource-admin-test-'));
const config = parseConfig({ ...process.env, STORAGE_ROOT: storage });
if (
  !config.MYSQL_DATABASE.endsWith('_test') ||
  ![config.MYSQL_HOST, config.SMTP_HOST, new URL(config.REDIS_URL).hostname].every(
    (host) => host === 'localhost' || host === '127.0.0.1',
  )
)
  throw new Error('Only local isolated services may be used');
const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });
const db = createDatabase(config);
const redis = createRedis(config, logger);
const auth = new AuthService(config, db, redis, new UsersService(db));
const password = randomUUID() + '!Secret1';
const reason = 'Isolated administrative verification';
let app: FastifyInstance;
let hash: string;
let nextIp = 1;

beforeAll(async () => {
  await redis.connect();
  await migrate(db);
  await auth.initialize();
  service = new ExportsService(db, auth, config);
  hash = await auth.passwords.hash(password);
  app = await buildApp(
    config,
    logger,
    { mysql: () => db.ping(), redis: () => redis.ping() },
    auth,
    createOrganizationRuntime(db, auth),
  );
});

afterAll(async () => {
  await app?.close();
  redis.disconnect();
  await db.close();
  await rm(storage, { recursive: true, force: true });
});

function browser() {
  const cookies: Record<string, string> = {};
  const remoteAddress = '127.4.0.' + nextIp++;
  async function send(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    path: string,
    payload?: object,
    token?: string,
  ) {
    const response = await app.inject({
      method,
      url: '/api/v1' + path,
      remoteAddress,
      cookies,
      payload,
      headers: { origin: config.CORS_ORIGINS[0], ...(token ? { 'x-csrf-token': token } : {}) },
    });
    for (const cookie of response.cookies) {
      if (cookie.value) cookies[cookie.name] = cookie.value;
      else delete cookies[cookie.name];
    }
    return response;
  }
  return {
    send,
    get: (path: string) => send('GET', path),
    async write(path: string, payload: object, method: 'POST' | 'PATCH' | 'PUT' = 'POST') {
      const csrf = await send('GET', '/auth/csrf');
      return send(method, path, payload, csrf.json().csrfToken);
    },
  };
}

async function principal(role: Role) {
  const id = randomUUID();
  const email = id + '@administration.test';
  await db.pool.execute(
    "INSERT INTO users(public_id,role,email,email_normalized,password_hash,status,email_verified_at) VALUES (?,?,?,?,?,'ACTIVE',UTC_TIMESTAMP(3))",
    [id, role, email, email, hash],
  );
  const session = browser();
  expect((await session.write('/auth/login', { email, password })).statusCode).toBe(200);
  return { id, email, ...session };
}

let service: ExportsService;
it('creates an organization export, renders CSV/XLSX/ZIP and downloads privately', async () => {
  const admin = await principal('PLATFORM_ADMIN');
  const director = await principal('ORG_DIRECTOR');
  const org = randomUUID();
  await db.pool.execute(
    "INSERT INTO organizations(public_id,name,director_user_id,status) SELECT ?,?,id,'ACTIVE' FROM users WHERE public_id=?",
    [org, 'Русская организация', director.id],
  );
  const created = await admin.write('/exports/', {
    organizationId: org,
    formats: ['CSV', 'XLSX'],
    reason,
  });
  expect(created.statusCode, created.body).toBe(201);
  await service.process(created.json().id);
  const list = await admin.get('/exports/');
  const job = list.json().items.find((j: { id: string }) => j.id === created.json().id);
  expect(job.status, JSON.stringify(job)).toBe('COMPLETED');
  expect(job.files).toHaveLength(3);
  const xlsx = job.files.find((f: { format: string }) => f.format === 'XLSX');
  const file = await admin.get('/exports/' + job.id + '/files/' + xlsx.id);
  expect(file.statusCode).toBe(200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(file.rawPayload as never);
  expect(book.getWorksheet('Организация')?.getRow(2).values).toContain('Русская организация');
  const other = await principal('PLATFORM_ADMIN');
  expect((await other.get('/exports/' + job.id + '/files/' + xlsx.id)).statusCode).toBe(404);
  const support = await principal('PLATFORM_SUPPORT');
  expect((await support.get('/exports/')).statusCode).toBe(403);
  expect(safeCell('=HYPERLINK("bad")')).toBe('\'=HYPERLINK("bad")');
  await db.pool.execute(
    'UPDATE export_jobs SET files_expires_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE public_id=?',
    [job.id],
  );
  await service.cleanup();
  expect((await admin.get('/exports/' + job.id + '/files/' + xlsx.id)).statusCode).toBe(404);
});
it('cancels a queued job and enforces a single active export', async () => {
  const admin = await principal('PLATFORM_ADMIN');
  const [[org]] = await db.pool.query<RowDataPacket[]>(
    'SELECT public_id FROM organizations LIMIT 1',
  );
  const body = { organizationId: org!.public_id, formats: ['CSV'], reason };
  const first = await admin.write('/exports/', body);
  expect(first.statusCode).toBe(201);
  expect((await admin.write('/exports/', body)).statusCode).toBe(409);
  expect((await admin.write('/exports/' + first.json().id + '/cancel', {})).statusCode).toBe(204);
  await service.process(first.json().id);
  expect((await admin.get('/exports/')).json().items[0].status).toBe('CANCELLED');
});

it('restores a running job after a worker restart and records a bounded failure', async () => {
  const admin = await principal('PLATFORM_ADMIN');
  const [[org]] = await db.pool.query<RowDataPacket[]>(
    'SELECT public_id FROM organizations LIMIT 1',
  );
  const created = await admin.write('/exports/', {
    organizationId: org!.public_id,
    formats: ['XLSX'],
    reason,
  });
  await db.pool.execute("UPDATE export_jobs SET status='RUNNING' WHERE public_id=?", [
    created.json().id,
  ]);
  await new ExportsService(db, auth, config).process(created.json().id);
  expect((await admin.get('/exports/')).json().items[0].status).toBe('COMPLETED');
  const next = await admin.write('/exports/', {
    organizationId: org!.public_id,
    formats: ['CSV'],
    reason,
  });
  const { vi } = await import('vitest');
  const fail = vi
    .spyOn(service.files, 'upload')
    .mockRejectedValueOnce(new Error('Synthetic storage failure'));
  try {
    await service.process(next.json().id);
  } finally {
    fail.mockRestore();
  }
  expect((await admin.get('/exports/')).json().items[0]).toMatchObject({
    status: 'ERROR',
    files: [],
  });
});

it('renders Cyrillic CSV safely and records missing attachments without path traversal', async () => {
  const { renderExport } = await import('./modules/exports/render.js');
  const { writeFile } = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const artifacts = await renderExport(
    {
      datasets: { Данные: [{ name: '=1+1', text: 'Русский; "текст"' } as RowDataPacket] },
      attachments: [
        {
          id: '1',
          ticket_id: '22',
          original_filename: '../../чужой.txt',
          storage_key: randomUUID(),
        } as RowDataPacket,
      ],
    },
    ['CSV'],
    {
      upload: async () => '',
      download: async () => {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
      exists: async () => false,
      delete: async () => {},
    },
    async () => {},
  );
  const csv = join(storage, 'csv.zip');
  const attachments = join(storage, 'attachments.zip');
  await writeFile(csv, artifacts[0]!.data);
  await writeFile(attachments, artifacts[1]!.data);
  const text = execFileSync('unzip', ['-p', csv, 'Данные.csv']).toString('utf8');
  expect(text.startsWith('\ufeff')).toBe(true);
  expect(text).toContain("'=1+1");
  expect(text).toContain('Русский');
  const manifest = execFileSync('unzip', ['-p', attachments, 'Отсутствующие-файлы.txt']).toString(
    'utf8',
  );
  expect(manifest).toContain('ticket_22/');
  expect(manifest).not.toContain('../');
});
