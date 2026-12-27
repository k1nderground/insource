import type { ExecuteValues } from 'mysql2';
import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { Database } from '../../database/index.js';
const statements = {
  recordRegistrationAcceptance:
    'UPDATE users SET registration_legal_version=COALESCE(registration_legal_version,?), registration_legal_accepted_at=COALESCE(registration_legal_accepted_at,UTC_TIMESTAMP(3)) WHERE id=? AND registration_legal_accepted_at IS NULL',
  endSessionsForSecurity:
    "UPDATE user_sessions SET terminated_at = UTC_TIMESTAMP(3), termination_reason = 'SYSTEM' WHERE user_id = ? AND terminated_at IS NULL",
  recordLoginAttempt:
    'INSERT INTO login_attempts (email_normalized, ip_address, was_successful) VALUES (?, INET6_ATON(?), ?)',
  endPreviousSession:
    "UPDATE user_sessions SET terminated_at = UTC_TIMESTAMP(3), termination_reason = 'NEW_LOGIN' WHERE user_id = ? AND terminated_at IS NULL",
  createSession:
    'INSERT INTO user_sessions (user_id, session_token_hash, ip_address, user_agent) VALUES (?, ?, INET6_ATON(?), ?)',
  sessionOwner: 'SELECT id, user_id FROM user_sessions WHERE session_token_hash = ?',
  sessionByHashForUpdate:
    'SELECT id, user_id, expires_at, terminated_at FROM user_sessions WHERE session_token_hash = ? FOR UPDATE',
  endExpiredSession:
    "UPDATE user_sessions SET terminated_at = UTC_TIMESTAMP(3), termination_reason = 'SYSTEM' WHERE id = ?",
  touchSession:
    'UPDATE user_sessions SET last_activity_at = UTC_TIMESTAMP(3) WHERE id = ? AND last_activity_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE)',
  sessionByIdForUpdate:
    'SELECT * FROM user_sessions WHERE id = ? AND session_token_hash = ? FOR UPDATE',
  logoutOwnedSession:
    "UPDATE user_sessions SET terminated_at = UTC_TIMESTAMP(3), termination_reason = 'LOGOUT' WHERE id = ? AND user_id = ? AND terminated_at IS NULL",
  revokeUserSessions:
    'UPDATE user_sessions SET terminated_at = UTC_TIMESTAMP(3), termination_reason = ? WHERE user_id = ? AND terminated_at IS NULL',
  invalidateResetLinks:
    'UPDATE password_resets SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND used_at IS NULL',
  invalidateVerificationLinks:
    'UPDATE email_verifications SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND used_at IS NULL',
  activeSessions:
    'SELECT id, INET6_NTOA(ip_address) AS ip, user_agent, created_at, last_activity_at, expires_at FROM user_sessions WHERE user_id = ? AND terminated_at IS NULL AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP(3))',
  recentVerification:
    'SELECT id FROM email_verifications WHERE user_id = ? AND created_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 5 MINUTE) LIMIT 1',
  createVerification:
    'INSERT INTO email_verifications (user_id,email,token_hash,expires_at,purpose) VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 7 DAY), ?)',
  verificationOwner: 'SELECT user_id FROM email_verifications WHERE token_hash = ?',
  verificationForUpdate: 'SELECT * FROM email_verifications WHERE token_hash = ? FOR UPDATE',
  recentRecovery:
    'SELECT id FROM password_resets WHERE user_id = ? AND created_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 5 MINUTE) LIMIT 1',
  createRecovery:
    'INSERT INTO password_resets (user_id,token_hash,expires_at,requested_ip) VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 30 MINUTE), INET6_ATON(?))',
  recoveryOwner: 'SELECT user_id FROM password_resets WHERE token_hash = ?',
  recoveryForUpdate: 'SELECT * FROM password_resets WHERE token_hash = ? FOR UPDATE',
} as const;
// This repository is private to auth; transaction ownership stays in AuthService.
export class AuthRepository {
  constructor(private readonly db: Database) {}
  execute<T extends RowDataPacket[] | ResultSetHeader = ResultSetHeader>(
    name: keyof typeof statements,
    values: ExecuteValues[],
    tx?: PoolConnection,
  ) {
    return (tx || this.db.pool).execute<T>(statements[name], values);
  }
}
