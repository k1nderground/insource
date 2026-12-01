import argon2 from 'argon2';
import zxcvbn from 'zxcvbn';
import { AppError } from '../errors.js';
export class Passwords {
  constructor(private readonly memoryCost: number) {}
  validate(password: string, hints: string[] = []) {
    const base = password
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\p{P}\p{S}\p{N}\s]/gu, '');
    const common = [
      'пароль',
      'йцукен',
      'администратор',
      'привет',
      'password',
      'qwerty',
      'letmein',
      'admin',
      'administrator',
      'insource',
    ].includes(base);
    if (
      common ||
      Array.from(password).length < 10 ||
      password.length > 128 ||
      Buffer.byteLength(password) > 512 ||
      Buffer.from(password).toString() !== password ||
      zxcvbn(password, ['insource', ...hints]).score < 3
    )
      throw new AppError(400, 'WEAK_PASSWORD', 'Use a longer, uncommon password or passphrase');
  }
  async hash(password: string, hints: string[] = []) {
    this.validate(password, hints);
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: this.memoryCost,
      timeCost: 3,
      parallelism: 1,
    });
  }
  async verify(hash: string, password: string) {
    if (Buffer.from(password).toString() !== password) return false;
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }
  async dummyHash() {
    return argon2.hash('unavailable-user-constant-comparison-only', {
      type: argon2.argon2id,
      memoryCost: this.memoryCost,
      timeCost: 3,
      parallelism: 1,
    });
  }
}
