import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import type { Database } from './index.js';
// The agreed root SQL file remains the single source of truth for the baseline.
export function baselineStatements(sql: string) {
  return sql
    .replace(/^--.*$/gm, '')
    .replace(/CREATE DATABASE IF NOT EXISTS insource[\s\S]*?;/i, '')
    .replace(/USE insource;/i, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}
export async function migrate(db: Database) {
  const source = await readFile(
    fileURLToPath(new URL('../../../insource_schema.sql', import.meta.url)),
    'utf8',
  );
  const directory = fileURLToPath(new URL('../../migrations/', import.meta.url));
  const files = (await readdir(directory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  const migrations = [
    { id: '0001_existing_schema', source, statements: baselineStatements(source), baseline: true },
  ];
  for (const file of files) {
    if (file.slice(0, 4) <= '0001') throw new Error('Migration IDs must be greater than 0001');
    const sql = await readFile(directory + '/' + file, 'utf8');
    migrations.push({
      id: file.slice(0, -4),
      source: sql,
      statements: sql
        .replace(/^--.*$/gm, '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean),
      baseline: false,
    });
  }
  const conn = await db.connection();
  let locked = false;
  try {
    const [locks] = await conn.query<RowDataPacket[]>(
      "SELECT GET_LOCK(SHA2(CONCAT(DATABASE(), ':migrations'), 256), 10) AS acquired",
    );
    if (Number(locks[0]?.acquired) !== 1) throw new Error('Migration lock unavailable');
    locked = true;
    await conn.query(
      `CREATE TABLE IF NOT EXISTS infrastructure_migrations (id VARCHAR(100) PRIMARY KEY, checksum CHAR(64) NOT NULL, status ENUM('running','applied') NOT NULL, applied_at DATETIME(3) NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    );
    const [history] = await conn.query<RowDataPacket[]>('SELECT id FROM infrastructure_migrations');
    const inventory = new Set(migrations.map((migration) => migration.id));
    if (history.some((row) => !inventory.has(String(row.id))))
      throw new Error('Applied migration missing from source; restore migration files');
    for (const migration of migrations) {
      const checksum = createHash('sha256').update(migration.source).digest('hex');
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT checksum, status FROM infrastructure_migrations WHERE id = ?',
        [migration.id],
      );
      if (rows.length) {
        if (rows[0]?.status !== 'applied')
          throw new Error('Incomplete DDL migration: inspect database; do not retry automatically');
        if (rows[0]?.checksum !== checksum)
          throw new Error('Baseline checksum changed; create a new migration instead');
        continue;
      }
      if (migration.baseline) {
        const [tables] = await conn.query<RowDataPacket[]>(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> 'infrastructure_migrations'",
        );
        if (tables.length)
          throw new Error(
            'Non-empty database: manual baseline reconciliation required; no business tables changed',
          );
      }
      await conn.execute(
        'INSERT INTO infrastructure_migrations (id, checksum, status) VALUES (?, ?, ?)',
        [migration.id, checksum, 'running'],
      );
      for (const statement of migration.statements) await conn.query(statement);
      await conn.execute(
        "UPDATE infrastructure_migrations SET status = 'applied', applied_at = UTC_TIMESTAMP(3) WHERE id = ?",
        [migration.id],
      );
    }
  } finally {
    try {
      if (locked)
        await conn.query("SELECT RELEASE_LOCK(SHA2(CONCAT(DATABASE(), ':migrations'), 256))");
    } finally {
      conn.release();
    }
  }
}
