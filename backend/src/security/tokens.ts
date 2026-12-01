import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const csrfToken = (nonce: string, session: string, key: string) =>
  createHmac('sha256', key).update(`csrf-v1:${nonce}:${session}`).digest('base64url');
export function equalSecret(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
