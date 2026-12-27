import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { RowDataPacket } from 'mysql2/promise';
import type { Database } from '../../database/index.js';
import { AppError } from '../../errors.js';
import type { PaymentFacts, PaymentProvider, RefundFacts } from './provider.js';
export function localSimulationUrl(value: string) {
  const url = new URL(value),
    host = url.hostname;
  const privateIp =
    isIP(host) === 4 &&
    (/^(10\.|192\.168\.|127\.)/.test(host) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host));
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(privateIp || ['localhost', '[::1]'].includes(host))
  )
    throw new Error('Payment simulation requires an explicit loopback/private network URL');
  return url;
}
export class LocalSimulationProvider implements PaymentProvider {
  readonly code = 'local-simulation';
  constructor(
    private db: Database,
    readonly url: URL,
    private secret: string,
  ) {}
  private token(id: string) {
    return createHmac('sha256', this.secret)
      .update('insource-payment-simulation:' + id)
      .digest('base64url');
  }
  private check(id: string, token: string) {
    const expected = this.token(id);
    if (
      Buffer.byteLength(token) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(expected))
    )
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Simulation not found');
  }
  private async row(id: string) {
    const [rows] = await this.db.pool.execute<RowDataPacket[]>(
      'SELECT * FROM payment_simulations WHERE id=?',
      [id],
    );
    if (!rows[0]) throw new AppError(404, 'ORDER_NOT_FOUND', 'Simulation not found');
    return rows[0];
  }
  private facts(row: RowDataPacket): PaymentFacts {
    return {
      providerPaymentId: row.id,
      orderId: row.order_id,
      amountMinor: BigInt(row.amount_minor),
      currency: 'RUB',
      status: row.status === 'PENDING' && row.expires_at <= new Date() ? 'CANCELLED' : row.status,
    };
  }
  async createPayment(order: { orderId: string; amountMinor: bigint; expiresAt: Date }) {
    await this.db.pool.execute(
      'INSERT INTO payment_simulations(id,order_id,amount_minor,expires_at) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE id=id',
      [randomUUID(), order.orderId, order.amountMinor.toString(), order.expiresAt],
    );
    return (await this.findPayments(order.orderId))[0]!;
  }
  async getPayment(id: string) {
    return this.facts(await this.row(id));
  }
  async findPayments(id: string) {
    const [rows] = await this.db.pool.execute<RowDataPacket[]>(
      'SELECT * FROM payment_simulations WHERE order_id=?',
      [id],
    );
    return rows.map((r) => this.facts(r));
  }
  async getQr(id: string) {
    await this.row(id);
    const url = new URL('/simulation/pay/' + id, this.url);
    url.hash = new URLSearchParams({ token: this.token(id) }).toString();
    return url.href;
  }
  async preview(id: string, token: string) {
    this.check(id, token);
    const row = await this.row(id),
      amount = BigInt(row.amount_minor);
    return {
      amount: `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`,
      currency: 'RUB',
      status: this.facts(row).status,
      expiresAt: row.expires_at,
    };
  }
  async confirm(id: string, token: string) {
    this.check(id, token);
    return this.db.transaction(async (tx) => {
      const [rows] = await tx.execute<RowDataPacket[]>(
        'SELECT * FROM payment_simulations WHERE id=? FOR UPDATE',
        [id],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, 'ORDER_NOT_FOUND', 'Simulation not found');
      if (row.status === 'SUCCEEDED') return String(row.order_id);
      if (row.status !== 'PENDING' || row.expires_at <= new Date())
        throw new AppError(409, 'ORDER_EXPIRED', 'Simulation expired');
      await tx.execute(
        "UPDATE payment_simulations SET status='SUCCEEDED',confirmed_at=UTC_TIMESTAMP(3) WHERE id=?",
        [id],
      );
      return String(row.order_id);
    });
  }
  verifyWebhook(): { providerPaymentId: string; orderId: string } {
    throw new AppError(403, 'FORBIDDEN', 'No bank webhooks in simulation mode');
  }
  async createRefund(): Promise<RefundFacts> {
    throw new AppError(409, 'SIMULATION_ONLY', 'Refund simulation is not enabled');
  }
  async getRefund(): Promise<RefundFacts> {
    throw new AppError(409, 'SIMULATION_ONLY', 'Refund simulation is not enabled');
  }
}
