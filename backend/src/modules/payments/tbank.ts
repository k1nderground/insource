import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors.js';
import type { PaymentFacts, PaymentProvider, RefundFacts } from './provider.js';

type Scalar = string | number | boolean;

function token(fields: Record<string, unknown>, password: string) {
  const signed = { ...fields, Password: password };
  return createHash('sha256')
    .update(
      Object.entries(signed)
        .filter(
          ([key, value]) =>
            key !== 'Token' && ['string', 'number', 'boolean'].includes(typeof value),
        )
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, value]) => String(value))
        .join(''),
    )
    .digest('hex');
}

const identifier = z
  .union([z.string().regex(/^\d{1,60}$/), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)])
  .transform(String);
const state = z.object({
  PaymentId: identifier,
  OrderId: z.string().min(1).max(36),
  Amount: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  Status: z.string().min(1),
});

function paymentStatus(value: string): PaymentFacts['status'] {
  switch (value) {
    case 'CONFIRMED':
      return 'SUCCEEDED';
    case 'CANCELED':
    case 'REVERSED':
    case 'DEADLINE_EXPIRED':
      return 'CANCELLED';
    case 'REJECTED':
    case 'AUTH_FAIL':
      return 'FAILED';
    case 'REFUNDED':
      return 'REFUNDED';
    case 'PARTIAL_REFUNDED':
      return 'PARTIALLY_REFUNDED';
    default:
      return 'PENDING';
  }
}

function payment(row: z.infer<typeof state>): PaymentFacts {
  return {
    providerPaymentId: row.PaymentId,
    orderId: row.OrderId,
    amountMinor: BigInt(row.Amount),
    currency: 'RUB',
    status: paymentStatus(row.Status),
  };
}

function bankAmount(amount: bigint) {
  if (amount <= 0n || amount > 999999999999n) throw new Error('Amount outside RUB bounds');
  return Number(amount);
}

export class TBankProvider implements PaymentProvider {
  readonly code: string;
  constructor(
    private readonly options: {
      terminalKey: string;
      password: string;
      notificationUrl: URL;
      mode: 'demo' | 'live';
    },
    private readonly request: typeof fetch = fetch,
  ) {
    if (
      !options.password ||
      !options.terminalKey ||
      options.terminalKey.length > 64 ||
      options.terminalKey.endsWith('DEMO') !== (options.mode === 'demo') ||
      options.notificationUrl.protocol !== 'https:' ||
      options.notificationUrl.username ||
      options.notificationUrl.password
    )
      throw new Error('Invalid T-Bank terminal configuration');
    this.code = options.mode === 'demo' ? 'tbank-demo' : 'tbank';
  }

  private async call(method: string, fields: Record<string, Scalar>) {
    const body = { ...fields, TerminalKey: this.options.terminalKey };
    const response = await this.request('https://securepay.tinkoff.ru/v2/' + method, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({ ...body, Token: token(body, this.options.password) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Bank request failed');
    const result = z
      .object({ Success: z.boolean(), TerminalKey: z.string().optional() })
      .passthrough()
      .parse(await response.json());
    if (!result.Success || (result.TerminalKey && result.TerminalKey !== this.options.terminalKey))
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Bank operation was not confirmed');
    return result;
  }

  async createPayment(order: { orderId: string; amountMinor: bigint; expiresAt: Date }) {
    return payment(
      state.parse(
        await this.call('Init', {
          OrderId: order.orderId,
          Amount: bankAmount(order.amountMinor),
          PayType: 'O',
          Description: 'InSource',
          NotificationURL: this.options.notificationUrl.href,
          RedirectDueDate: order.expiresAt.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        }),
      ),
    );
  }

  async getPayment(providerPaymentId: string) {
    return payment(state.parse(await this.call('GetState', { PaymentId: providerPaymentId })));
  }

  async findPayments(orderId: string) {
    const response = z
      .object({ OrderId: z.literal(orderId), Payments: z.array(state.omit({ OrderId: true })) })
      .parse(await this.call('CheckOrder', { OrderId: orderId }));
    return response.Payments.map((row) => payment({ ...row, OrderId: response.OrderId }));
  }

  async getQr(providerPaymentId: string) {
    const response = z.object({ Data: z.url(), PaymentId: identifier }).parse(
      await this.call('GetQr', {
        PaymentId: providerPaymentId,
        DataType: 'PAYLOAD',
        PaymentMethod: 'SBP',
      }),
    );
    const url = new URL(response.Data);
    if (
      response.PaymentId !== providerPaymentId ||
      url.protocol !== 'https:' ||
      url.hostname !== 'qr.nspk.ru' ||
      url.username ||
      url.password ||
      url.port
    )
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'Bank returned an unexpected QR link');
    return url.href;
  }

  verifyWebhook(body: unknown) {
    const fields = z.record(z.string(), z.unknown()).parse(body);
    const parsed = z
      .object({
        TerminalKey: z.literal(this.options.terminalKey),
        PaymentId: identifier,
        OrderId: z.string().min(1).max(36),
        Token: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .safeParse(fields);
    if (
      !parsed.success ||
      !timingSafeEqual(
        Buffer.from(parsed.data.Token),
        Buffer.from(token(fields, this.options.password)),
      )
    )
      throw new AppError(403, 'INVALID_PAYMENT_EVENT', 'Invalid bank notification');
    return { providerPaymentId: parsed.data.PaymentId, orderId: parsed.data.OrderId };
  }

  async createRefund(input: { providerPaymentId: string; amountMinor: bigint; reference: string }) {
    const response = await this.call('Cancel', {
      PaymentId: input.providerPaymentId,
      Amount: bankAmount(input.amountMinor),
    });
    return this.refundFacts(response, input.reference);
  }

  async getRefund(providerPaymentId: string, providerRefundId: string) {
    const response = await this.call('GetQrState', { PaymentId: providerPaymentId });
    return this.refundFacts(response, providerRefundId);
  }

  private refundFacts(response: unknown, reference: string): RefundFacts {
    const data = z
      .object({ Status: z.string(), QrCancelCode: z.string().optional() })
      .parse(response);
    return {
      // The SBP status endpoint is keyed by PaymentId. This is a local operation reference.
      providerRefundId: reference,
      status:
        data.Status === 'REFUNDED'
          ? 'SUCCEEDED'
          : data.QrCancelCode && data.QrCancelCode !== '0'
            ? 'FAILED'
            : 'PROCESSING',
    };
  }
}
