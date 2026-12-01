import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { TBankProvider } from './tbank.js';
import { toMinorUnits } from './provider.js';

const testConfig = {
  mode: 'demo' as const,
  terminalKey: 'fixtureDEMO',
  password: 'synthetic-secret',
  notificationUrl: new URL('https://example.test/api/v1/payments/webhook/tbank'),
};
describe('T-Bank SBP contract', () => {
  it('converts decimal RUB exactly', () => {
    expect(toMinorUnits('9999999999.99')).toBe(999999999999n);
    expect(() => toMinorUnits('1.001')).toThrow();
  });
  it('normalizes confirmation from GetState and signs the decimal amount as integer kopecks', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify({
            Success: true,
            OrderId: 'order-1',
            PaymentId: '1234567890123456789',
            Amount: 12345,
            Status: String(url).endsWith('/Init') ? 'NEW' : 'CONFIRMED',
          }),
        ),
    );
    const adapter = new TBankProvider(testConfig, request);
    await adapter.createPayment({
      orderId: 'order-1',
      amountMinor: 12345n,
      expiresAt: new Date('2026-12-01T00:00:00Z'),
    });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({
      Amount: 12345,
      PayType: 'O',
      Token: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    await expect(adapter.getPayment('1234567890123456789')).resolves.toMatchObject({
      status: 'SUCCEEDED',
      amountMinor: 12345n,
    });
  });
  it('authenticates webhook parameters and rejects tampered status or terminal', () => {
    const adapter = new TBankProvider(testConfig);
    const event = {
      Amount: 12345,
      OrderId: 'order-1',
      PaymentId: '42',
      Status: 'CONFIRMED',
      TerminalKey: 'fixtureDEMO',
    };
    const Token = createHash('sha256')
      .update('12345order-1synthetic-secret42CONFIRMEDfixtureDEMO')
      .digest('hex');
    expect(adapter.verifyWebhook({ ...event, Token, Data: { nested: true } })).toEqual({
      orderId: 'order-1',
      providerPaymentId: '42',
    });
    expect(() => adapter.verifyWebhook({ ...event, Token, Status: 'FAILED' })).toThrow();
    expect(() => adapter.verifyWebhook({ ...event, Token, TerminalKey: 'otherDEMO' })).toThrow();
  });
  it('rejects QR URLs outside the verified NSPK host', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          Success: true,
          Data: 'https://qr.nspk.ru.example.test/qr',
          PaymentId: '42',
        }),
      ),
    );
    const adapter = new TBankProvider(testConfig, request);
    await expect(adapter.getQr('42')).rejects.toMatchObject({ code: 'PAYMENT_PROVIDER_ERROR' });
  });
});
