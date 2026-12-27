import { allowedSenders, generalSetting } from '../general-settings.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Database } from '../database/index.js';
import type { Config } from '../config.js';
import type { Logger } from 'pino';
interface MailPayload {
  subject: string;
  text: string;
}
export class MailService {
  private readonly key: Buffer;
  constructor(private readonly config: Config) {
    this.key = createHash('sha256').update(`mail-outbox-v1:${config.AUTH_TOKEN_SECRET}`).digest();
  }
  encrypt(payload: MailPayload) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    return {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      body: body.toString('base64'),
    };
  }
  decrypt(payload: ReturnType<MailService['encrypt']>): MailPayload {
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(payload.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(payload.body, 'base64')),
        decipher.final(),
      ]).toString('utf8'),
    ) as MailPayload;
  }
  async enqueuePaymentConfirmation(
    tx: PoolConnection,
    email: string,
    order: string,
    amount: string,
    simulated = false,
  ) {
    const payload = this.encrypt({
      subject: simulated
        ? 'InSource: имитация оплаты завершена'
        : 'InSource: подтверждение оплаты подписки',
      text: simulated
        ? `Заказ ${order} оформлен в локальном имитаторе. Сумма: ${amount} RUB. Деньги не списывались.`
        : `Оплата заказа ${order} подтверждена. Сумма: ${amount} RUB. Подписка оформлена. Режим: DEMO.`,
    });
    await tx.execute(
      'INSERT INTO email_outbox (recipient_email, template_key, payload) VALUES (?,?,?)',
      [email, 'PAYMENT_CONFIRMED', JSON.stringify(payload)],
    );
  }
  async enqueueCheckout(tx: PoolConnection, email: string, order: string, token: string) {
    const url = new URL('/checkout', this.config.AUTH_APP_URL);
    url.hash = new URLSearchParams({ order, token }).toString();
    const payload = this.encrypt({
      subject: 'InSource: подтверждение адреса для оплаты',
      text: `Подтвердите адрес для покупки подписки: ${url.href}\nЕсли вы не оформляли покупку, проигнорируйте письмо.`,
    });
    await tx.execute(
      'INSERT INTO email_outbox (recipient_email, template_key, payload) VALUES (?,?,?)',
      [email, 'PAYMENT_CHECKOUT', JSON.stringify(payload)],
    );
  }
  async enqueue(tx: PoolConnection, email: string, template: string, token: string) {
    const page =
      template === 'PASSWORD_RESET'
        ? 'reset-password'
        : template === 'ACTIVATE_ACCOUNT'
          ? 'activate'
          : 'verify-email';
    // Fragment prevents secrets from reaching Nginx access logs or Referer headers.
    const url = new URL(`/${page}`, this.config.AUTH_APP_URL);
    url.hash = `token=${token}`;
    const payload = this.encrypt({
      subject:
        template === 'PASSWORD_RESET'
          ? 'InSource: восстановление пароля'
          : 'InSource: подтверждение аккаунта',
      text: `Откройте ссылку в InSource: ${url.toString()}\nЕсли вы не запрашивали это действие, проигнорируйте письмо.`,
    });
    await tx.execute(
      'INSERT INTO email_outbox (recipient_email, template_key, payload) VALUES (?, ?, ?)',
      [email, template, JSON.stringify(payload)],
    );
  }
}
export function createMailWorker(db: Database, config: Config, logger: Logger) {
  const service = new MailService(config);
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    requireTLS: config.SMTP_REQUIRE_TLS,
    connectionTimeout: 3000,
    socketTimeout: 5000,
    logger: false,
    debug: false,
    ...(config.SMTP_USER ? { auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } } : {}),
  });
  let busy = false;
  let stopped = false;
  let current: Promise<void> = Promise.resolve();
  async function poll() {
    if (busy || stopped) return;
    busy = true;
    try {
      const lease = randomUUID();
      const messages = await db.transaction(async (tx) => {
        await tx.execute(
          "UPDATE email_outbox SET status = 'FAILED', last_error = 'DELIVERY_ATTEMPTS_EXHAUSTED' WHERE status = 'PROCESSING' AND locked_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 MINUTE) AND attempts >= 5",
        );
        const [rows] = await tx.query<RowDataPacket[]>(
          "SELECT id, recipient_email, payload FROM email_outbox WHERE attempts < 5 AND ((status = 'PENDING' AND available_at <= UTC_TIMESTAMP(3)) OR (status = 'PROCESSING' AND locked_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 2 MINUTE))) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED",
        );
        for (const row of rows)
          await tx.execute(
            "UPDATE email_outbox SET status = 'PROCESSING', attempts = attempts + 1, locked_at = UTC_TIMESTAMP(3), processing_token = ? WHERE id = ?",
            [lease, row.id],
          );
        return rows;
      });
      for (const row of messages) {
        try {
          const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
          const message = service.decrypt(payload);
          const sender = (await generalSetting(db.pool, 'system_email')).value;
          await transport.sendMail({
            from: sender && allowedSenders(config).includes(sender) ? sender : config.SMTP_FROM,
            to: String(row.recipient_email),
            subject: message.subject,
            text: message.text,
            messageId: `<insource-outbox-${row.id}@insource.local>`,
          });
          await db.pool.execute(
            "UPDATE email_outbox SET status = 'SENT', sent_at = UTC_TIMESTAMP(3), payload = JSON_OBJECT(), last_error = NULL, locked_at = NULL, processing_token = NULL WHERE id = ? AND processing_token = ?",
            [row.id, lease],
          );
          logger.info({ outboxId: row.id }, 'Mail delivered');
        } catch {
          await db.pool.execute(
            "UPDATE email_outbox SET status = IF(attempts >= 5, 'FAILED', 'PENDING'), available_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 30 SECOND), last_error = 'SMTP_DELIVERY_FAILED', locked_at = NULL, processing_token = NULL WHERE id = ? AND processing_token = ?",
            [row.id, lease],
          );
          logger.warn({ outboxId: row.id }, 'Mail delivery deferred');
        }
      }
    } catch {
      logger.error({ component: 'mail-outbox' }, 'Mail outbox poll failed');
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(() => {
    if (!busy && !stopped) current = poll();
  }, 1000);
  timer.unref();
  current = poll();
  return {
    async close() {
      stopped = true;
      clearInterval(timer);
      await current;
      transport.close();
    },
  };
}
