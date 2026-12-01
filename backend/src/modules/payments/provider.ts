export interface PaymentFacts {
  providerPaymentId: string;
  orderId: string;
  amountMinor: bigint;
  currency: 'RUB';
  status: 'PENDING' | 'SUCCEEDED' | 'CANCELLED' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED';
}

export interface PaymentProvider {
  readonly code: string;
  createPayment(order: {
    orderId: string;
    amountMinor: bigint;
    expiresAt: Date;
  }): Promise<PaymentFacts>;
  getPayment(providerPaymentId: string): Promise<PaymentFacts>;
  findPayments(orderId: string): Promise<PaymentFacts[]>;
  getQr(providerPaymentId: string): Promise<string>;
  verifyWebhook(body: unknown): { providerPaymentId: string; orderId: string };
  createRefund(input: {
    providerPaymentId: string;
    amountMinor: bigint;
    reference: string;
  }): Promise<RefundFacts>;
  getRefund(providerPaymentId: string, providerRefundId: string): Promise<RefundFacts>;
}

export type RefundFacts = {
  providerRefundId: string;
  status: 'PROCESSING' | 'SUCCEEDED' | 'FAILED';
};

export function toMinorUnits(rubles: string): bigint {
  if (!/^\d{1,10}\.\d{2}$/.test(rubles)) throw new Error('Invalid RUB amount');
  return BigInt(rubles.replace('.', ''));
}
