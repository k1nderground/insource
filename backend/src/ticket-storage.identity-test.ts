import { beforeAll, afterAll, it, expect } from 'vitest';
import { loadEnvFile } from 'node:process';
import { randomUUID } from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const config = parseConfig(process.env);
if (
  !config.MYSQL_DATABASE.endsWith('_test') ||
  !['127.0.0.1', 'localhost'].includes(config.MYSQL_HOST)
)
  throw new Error('Only a local *_test database');
const db = createDatabase(config);
let userId: string, organizationId: string, ticketId: string;
beforeAll(async () => {
  await migrate(db);
  await db.transaction(async (tx) => {
    const email = `ticket-storage-${randomUUID()}@identity.test`;
    const [user] = await tx.execute<ResultSetHeader>(
      "INSERT INTO users(public_id,role,email,email_normalized) VALUES (?,'ORG_DIRECTOR',?,?)",
      [randomUUID(), email, email],
    );
    userId = String(user.insertId);
    const [org] = await tx.execute<ResultSetHeader>(
      "INSERT INTO organizations(public_id,name,director_user_id) VALUES (?,'Isolated ticket storage fixture',?)",
      [randomUUID(), userId],
    );
    organizationId = String(org.insertId);
    const [ticket] = await tx.execute<ResultSetHeader>(
      "INSERT INTO tickets(public_id,organization_id,client_user_id,title,description) VALUES (?,?,?,'Storage fixture','Only isolated database constraints')",
      [randomUUID(), organizationId, userId],
    );
    ticketId = String(ticket.insertId);
  });
});
afterAll(async () => {
  await db.close();
});
it('migration is repeatable and supplies version=1 without changing baseline', async () => {
  await migrate(db);
  const [rows] = await db.pool.execute<RowDataPacket[]>('SELECT version FROM tickets WHERE id=?', [
    ticketId,
  ]);
  expect(rows[0]!.version).toBe(1);
});
it('MySQL rejects simultaneous ACTIVE assignments for one ticket', async () => {
  const insert = () =>
    db.transaction((tx) =>
      tx.execute(
        "INSERT INTO ticket_assignments(ticket_id,organization_id,assigned_user_id,assigned_by,assignment_type,status) VALUES (?,?,?,?,'SELF_ACCEPTED','ACTIVE')",
        [ticketId, organizationId, userId, userId],
      ),
    );
  const result = await Promise.allSettled([insert(), insert()]);
  expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(result.filter((r) => r.status === 'rejected')).toHaveLength(1);
  const [rows] = await db.pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) n FROM ticket_assignments WHERE ticket_id=? AND status='ACTIVE'",
    [ticketId],
  );
  expect(Number(rows[0]!.n)).toBe(1);
});
it('ticket history and version changes roll back together', async () => {
  await expect(
    db.transaction(async (tx) => {
      await tx.execute('UPDATE tickets SET version=version+1 WHERE id=?', [ticketId]);
      await tx.execute(
        "INSERT INTO ticket_status_history(ticket_id,new_status,changed_by,metadata) VALUES (?,'NEW',?,?)",
        [ticketId, userId, JSON.stringify({ fixture: 'rollback' })],
      );
      throw new Error('Injected rollback');
    }),
  ).rejects.toThrow('Injected rollback');
  const [tickets] = await db.pool.execute<RowDataPacket[]>(
    'SELECT version FROM tickets WHERE id=?',
    [ticketId],
  );
  const [history] = await db.pool.execute<RowDataPacket[]>(
    'SELECT id FROM ticket_status_history WHERE ticket_id=?',
    [ticketId],
  );
  expect(tickets[0]!.version).toBe(1);
  expect(history).toHaveLength(0);
});
