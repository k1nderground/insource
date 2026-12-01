import { expect, it } from 'vitest';
import { MailService } from '../mail/service.js';
import { parseConfig } from '../config.js';
import { Passwords } from './password.js';
import { csrfToken, equalSecret, newToken, tokenHash } from './tokens.js';
import { hasPermission, roles, profileUpdateSchema } from '@insource/shared';
it('Argon2id with unique salts verifies passwords and rejects common passwords', async () => {
  const passwords = new Passwords(19456);
  expect(() => passwords.validate('Password123!')).toThrow();
  expect(() => passwords.validate('Пароль12345!')).toThrow();
  expect(() => passwords.validate('😀😁😂😃😄')).toThrow();
  const a = await passwords.hash('Cedar!marble7-orbit-Passphrase');
  const b = await passwords.hash('Cedar!marble7-orbit-Passphrase');
  expect(a).toMatch(/^\$argon2id\$/);
  expect(a).not.toBe(b);
  expect(await passwords.verify(a, 'Cedar!marble7-orbit-Passphrase')).toBe(true);
  expect(await passwords.verify(a, 'incorrect')).toBe(false);
});
it('CSRF is bound to both browser nonce and session and tokens are high entropy', () => {
  const nonce = newToken();
  const sid = newToken();
  expect(nonce).toHaveLength(43);
  expect(tokenHash(nonce)).toHaveLength(64);
  expect(equalSecret(csrfToken(nonce, sid, 'key'), csrfToken(nonce, 'other', 'key'))).toBe(false);
});
it('RBAC has no support write/admin escalation and schemas reject mass assignment', () => {
  for (const role of roles) expect(hasPermission(role, 'profile.read.own')).toBe(true);
  expect(hasPermission('PLATFORM_SUPPORT', 'platform.write')).toBe(false);
  expect(hasPermission('PLATFORM_SUPPORT', 'sessions.revoke.any')).toBe(false);
  expect(hasPermission('PLATFORM_ADMIN', 'sessions.revoke.any')).toBe(true);
  for (const key of ['role', 'organizationId', 'status', 'password_hash', 'email', 'permissions'])
    expect(profileUpdateSchema.safeParse({ firstName: 'Name', [key]: 'forged' }).success).toBe(
      false,
    );
});

it('mail payload encrypts link secrets and detects tampering', () => {
  const config = parseConfig({
    MYSQL_HOST: 'localhost',
    MYSQL_USER: 'test',
    MYSQL_PASSWORD: 'test',
    MYSQL_DATABASE: 'test',
    REDIS_URL: 'redis://localhost:6379',
    APP_SECRET: 'a'.repeat(32),
    AUTH_TOKEN_SECRET: 'b'.repeat(32),
  });
  const mail = new MailService(config);
  const payload = { subject: 'test', text: 'sensitive-single-use-link' };
  const encrypted = mail.encrypt(payload);
  expect(JSON.stringify(encrypted)).not.toContain(payload.text);
  expect(mail.decrypt(encrypted)).toEqual(payload);
  expect(() => mail.decrypt({ ...encrypted, tag: Buffer.alloc(16).toString('base64') })).toThrow();
});

it('production config refuses untrusted proxy wildcards, plaintext external mail and HTTP app domains', () => {
  const env = {
    MYSQL_HOST: 'localhost',
    MYSQL_USER: 'test',
    MYSQL_PASSWORD: 'test',
    MYSQL_DATABASE: 'test',
    REDIS_URL: 'redis://localhost:6379',
    APP_SECRET: 'a'.repeat(32),
    AUTH_TOKEN_SECRET: 'b'.repeat(32),
    NODE_ENV: 'production',
  };
  expect(() => parseConfig({ ...env, TRUST_PROXY_CIDRS: '*' })).toThrow('TRUST_PROXY_CIDRS');
  expect(() => parseConfig({ ...env, SMTP_HOST: 'smtp.external.example' })).toThrow('TLS');
  expect(() => parseConfig({ ...env, AUTH_APP_URL: 'http://app.external.example' })).toThrow(
    'HTTPS',
  );
});
