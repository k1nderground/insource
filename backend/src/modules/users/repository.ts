import { randomUUID } from 'node:crypto';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Role, ProfileUpdate } from '@insource/shared';
import { emailSchema } from '@insource/shared';
import type { UserRecord } from './service.js';
export class UserRepository {
  async summaries(ids: string[], tx: PoolConnection) {
    const result = new Map<
      string,
      {
        firstName: string | null;
        lastName: string | null;
        email: string;
        companyName: string | null;
        status: string;
      }
    >();
    if (!ids.length) return result;
    const [rows] = await tx.execute<RowDataPacket[]>(
      `SELECT id, first_name,last_name,email,company_name,status FROM users WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids,
    );
    for (const r of rows)
      result.set(String(r.id), {
        firstName: r.first_name,
        lastName: r.last_name,
        email: r.email,
        companyName: r.company_name,
        status: r.status,
      });
    return result;
  }
  async ticketIdentities(ids: string[], tx: PoolConnection) {
    const result = new Map<
      string,
      {
        publicId: string;
        role: Role;
        firstName: string | null;
        lastName: string | null;
        email: string;
        phone: string | null;
        companyName: string | null;
        status: string;
      }
    >();
    const unique = [...new Set(ids)];
    for (let start = 0; start < unique.length; start += 500) {
      const batch = unique.slice(start, start + 500);
      const [rows] = await tx.execute<RowDataPacket[]>(
        `SELECT id,public_id,role,first_name,last_name,email,phone,company_name,status FROM users WHERE id IN (${batch.map(() => '?').join(',')})`,
        batch,
      );
      for (const row of rows)
        result.set(String(row.id), {
          publicId: row.public_id,
          role: row.role,
          firstName: row.first_name,
          lastName: row.last_name,
          email: row.email,
          phone: row.phone,
          companyName: row.company_name,
          status: row.status,
        });
    }
    return result;
  }
  async byEmail(email: string, tx: PoolConnection) {
    const [rows] = await tx.execute<UserRecord[]>(
      'SELECT * FROM users WHERE email_normalized = ? FOR UPDATE',
      [email],
    );
    return rows[0];
  }
  async byId(id: string, tx: PoolConnection) {
    const [rows] = await tx.execute<UserRecord[]>('SELECT * FROM users WHERE id = ? FOR UPDATE', [
      id,
    ]);
    return rows[0];
  }
  async byPublicId(id: string, tx: PoolConnection) {
    const [rows] = await tx.execute<UserRecord[]>(
      'SELECT * FROM users WHERE public_id = ? FOR UPDATE',
      [id],
    );
    return rows[0];
  }
  async updateProfile(id: string, patch: ProfileUpdate, tx: PoolConnection) {
    const fields = {
      firstName: 'first_name',
      lastName: 'last_name',
      phone: 'phone',
      companyName: 'company_name',
    } as const;
    const entries = Object.entries(patch) as [keyof typeof fields, string | null][];
    await tx.execute(
      `UPDATE users SET ${entries.map(([key]) => `${fields[key]} = ?`).join(', ')} WHERE id = ?`,
      [...entries.map(([, value]) => value), id],
    );
  }
  async security(
    id: string,
    state: { failures: number; lockouts: number; lockedUntil: Date | null },
    tx: PoolConnection,
  ) {
    await tx.execute(
      'UPDATE users SET failed_login_count = ?, consecutive_lockouts = ?, locked_until = ? WHERE id = ?',
      [state.failures, state.lockouts, state.lockedUntil, id],
    );
  }
  async markLogin(id: string, tx: PoolConnection) {
    await tx.execute(
      'UPDATE users SET last_login_at = UTC_TIMESTAMP(3), failed_login_count = 0, locked_until = NULL, consecutive_lockouts = 0 WHERE id = ?',
      [id],
    );
  }
  async password(id: string, hash: string, tx: PoolConnection) {
    await tx.execute(
      'UPDATE users SET password_hash = ?, password_changed_at = UTC_TIMESTAMP(3), must_reset_password = 0, failed_login_count = 0, consecutive_lockouts = 0, locked_until = NULL WHERE id = ?',
      [hash, id],
    );
  }
  async verifyEmail(user: UserRecord, target: string, activate: boolean, tx: PoolConnection) {
    await tx.execute(
      'UPDATE users SET email = ?, email_normalized = ?, email_verified_at = UTC_TIMESTAMP(3), status = ? WHERE id = ?',
      [target, target, activate ? 'ACTIVE' : user.status, user.id],
    );
  }
  async createPending(
    email: string,
    role: Role,
    tx: PoolConnection,
    data: {
      firstName?: string;
      lastName?: string;
      companyName?: string;
      phone?: string;
    } = {},
  ) {
    const normalized = emailSchema.parse(email);
    const [result] = await tx.execute<ResultSetHeader>(
      'INSERT INTO users (public_id, role, email, email_normalized, first_name, last_name, company_name, phone, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        randomUUID(),
        role,
        normalized,
        normalized,
        data.firstName || null,
        data.lastName || null,
        data.companyName || null,
        data.phone || null,
        'PENDING',
      ],
    );
    return (await this.byId(String(result.insertId), tx))!;
  }
}
