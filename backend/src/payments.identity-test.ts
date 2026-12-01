import { buildApp } from './app.js';
import { MailService } from './mail/service.js';
import { registerPaymentRoutes } from './modules/payments/routes.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { parseConfig } from './config.js';
import { createDatabase } from './database/index.js';
import { migrate } from './database/migrate.js';
import { PaymentsService } from './modules/payments/service.js';
import { createPaymentsService } from './modules/payments/runtime.js';
import { AuthService } from './modules/auth/index.js';
import { UsersService } from './modules/users/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { createLogger } from './logging.js';
import { createRedis } from './redis.js';
import type { Buyer, PurchaseTerms } from './modules/payments/service.js';
import type { PaymentFacts, PaymentProvider } from './modules/payments/provider.js';

if (!process.env.IDENTITY_TEST_ENV) throw new Error('Dedicated IDENTITY_TEST_ENV required');
loadEnvFile(process.env.IDENTITY_TEST_ENV);
const config = parseConfig(process.env);
if (
  !config.MYSQL_DATABASE.endsWith('_test') ||
  !['localhost', '127.0.0.1'].includes(config.MYSQL_HOST)
)
  throw new Error('Only a local isolated test database');
const db = createDatabase(config);
let versionId: string;
beforeAll(async () => {
  await migrate(db);
  versionId = await db.transaction(async (tx) => {
    const [tariff] = await tx.execute<ResultSetHeader>(
      'INSERT INTO tariffs (code,public_id) VALUES (?,?)',
      [randomUUID(), randomUUID()],
    );
    const [version] = await tx.execute<ResultSetHeader>(
      `INSERT INTO tariff_versions (tariff_id,public_id,version_number,name,billing_period,price,employee_limit,features,effective_from)
       VALUES (?,?,1,'Synthetic checkout','MONTH',123.45,3,'{}',UTC_TIMESTAMP(3))`,
      [tariff.insertId, randomUUID()],
    );
    return String(version.insertId);
  });
});
afterAll(() => db.close());

function fixture(createService?: (provider: PaymentProvider) => PaymentsService) {
  let facts: PaymentFacts;
  const provider = {
    code: 'checkout-test',
    createPayment: vi.fn<PaymentProvider['createPayment']>(async (input) => {
      facts = {
        orderId: input.orderId,
        providerPaymentId: randomUUID(),
        amountMinor: input.amountMinor,
        currency: 'RUB',
        status: 'PENDING',
      };
      return { ...facts };
    }),
    getPayment: vi.fn(async () => ({ ...facts })),
    getQr: vi.fn(async () => 'https://qr.nspk.ru/synthetic'),
    findPayments: vi.fn(async () => (facts ? [{ ...facts }] : [])),
    verifyWebhook: vi.fn(() => ({
      orderId: facts.orderId,
      providerPaymentId: facts.providerPaymentId,
    })),
    createRefund: vi.fn<PaymentProvider['createRefund']>(),
    getRefund: vi.fn<PaymentProvider['getRefund']>(),
  } satisfies PaymentProvider;
  const apply = vi
    .fn<ConstructorParameters<typeof PaymentsService>[2]>()
    .mockRejectedValue(new Error('Synthetic application failure'));
  const service = createService?.(provider) ?? new PaymentsService(db, provider, apply);
  const token = randomBytes(32).toString('base64url');
  const buyer = {
    purpose: 'PROVISION' as const,
    name: 'Synthetic checkout',
    email: randomUUID() + '@example.test',
    phone: null,
  };
  const terms = {
    versionId,
    period: 'MONTH' as const,
    seats: 2,
    amount: '123.45',
    snapshot: { versionId },
  };
  const key = randomUUID();
  const create = (request: object = buyer) =>
    db.transaction(async (tx) => {
      const order = await service.createOrder(
        tx,
        buyer,
        key,
        request,
        terms,
        new Date(Date.now() + 60000),
      );
      await service.issueEmailToken(tx, order.id, token);
      return order.id;
    });
  return {
    service,
    token,
    provider,
    apply,
    create,
    modify: (update: Partial<PaymentFacts>) => {
      facts = { ...facts, ...update };
    },
  };
}

it('persists a single order and requires email proof before initiating the bank payment', async () => {
  const { service, token, provider, create } = fixture();
  const id = await create();
  expect(await create()).toBe(id);
  await expect(create({ changed: true })).rejects.toMatchObject({ code: 'PAYMENT_CONFLICT' });
  await expect(service.start(id)).rejects.toMatchObject({ code: 'EMAIL_CONFIRMATION_REQUIRED' });
  await expect(service.guest(id, 'wrong', true)).rejects.toMatchObject({ status: 404 });
  expect(provider.createPayment).not.toHaveBeenCalled();
  await service.guest(id, token, true);
  const [first, second] = await Promise.all([service.start(id), service.start(id)]);
  expect(first.qr || second.qr).toBe('https://qr.nspk.ru/synthetic');
  expect(provider.createPayment).toHaveBeenCalledTimes(1);
  expect(provider.createPayment.mock.calls[0]?.[0].amountMinor).toBe(12345n);
});

it('rejects incorrect amount, deduplicates bank facts and retains captured funds after apply failure', async () => {
  const { service, token, apply, create, modify } = fixture();
  const id = await create();
  await service.guest(id, token, true);
  await service.start(id);
  modify({ status: 'SUCCEEDED', amountMinor: 12344n });
  await expect(service.receiveWebhook({})).rejects.toMatchObject({ code: 'PAYMENT_CONFLICT' });
  modify({ amountMinor: 12345n });
  await Promise.all([service.receiveWebhook({}), service.receiveWebhook({})]);
  await expect(service.reconcile(id)).rejects.toThrow('Synthetic application failure');
  await expect(service.reconcile(id)).rejects.toThrow('Synthetic application failure');
  expect(apply.mock.calls.map(([paid]) => paid.confirmationId)).toEqual([
    'checkout:' + id,
    'checkout:' + id,
  ]);
  const [events] = await db.pool.execute<RowDataPacket[]>(
    `SELECT e.event_type FROM payment_events e JOIN payments p ON p.id=e.payment_id WHERE p.order_id=? ORDER BY e.id`,
    [id],
  );
  expect(events.map((e) => e.event_type)).toEqual(['PENDING', 'SUCCEEDED']);
  expect(await service.guest(id, token)).toMatchObject({
    status: 'SUCCEEDED',
    applicationStatus: 'PENDING',
  });
});

it('recovers an unknown Init outcome via order lookup without creating another bank payment', async () => {
  const { service, token, provider, create } = fixture();
  const id = await create();
  await service.guest(id, token, true);
  const initialize = provider.createPayment.getMockImplementation()!;
  provider.createPayment.mockImplementationOnce(async (input) => {
    await initialize(input);
    throw new Error('Connection lost');
  });
  await expect(service.start(id)).rejects.toThrow('Connection lost');
  await service.reconcile(id);
  expect(await service.start(id)).toMatchObject({
    status: 'PENDING',
    qr: 'https://qr.nspk.ru/synthetic',
  });
  expect(provider.createPayment).toHaveBeenCalledTimes(1);
});

it('provisions the organization only after payment and retains the quoted tariff version after a revision', async () => {
  const redis = createRedis(config, createLogger({ ...config, LOG_LEVEL: 'silent' }));
  try {
    const auth = new AuthService(config, db, redis, new UsersService(db));
    const runtime = createOrganizationRuntime(db, auth);
    const { service, token, create, modify, provider } = fixture((provider) =>
      createPaymentsService(runtime, provider),
    );
    await db.pool.execute(
      "UPDATE tariffs t JOIN tariff_versions v ON v.tariff_id=t.id SET t.status='PUBLISHED',t.current_version_id=v.id WHERE v.id=?",
      [versionId],
    );
    const id = await create();
    await service.guest(id, token, true);
    await service.start(id);
    const [before] = await db.pool.execute<RowDataPacket[]>(
      'SELECT organization_id FROM payments WHERE order_id=?',
      [id],
    );
    expect(before[0]?.organization_id).toBeNull();
    await db.transaction(async (tx) => {
      const [next] = await tx.execute<ResultSetHeader>(
        `INSERT INTO tariff_versions (tariff_id,public_id,version_number,name,billing_period,price,employee_limit,features,effective_from)
         SELECT tariff_id,?,2,name,billing_period,999.99,employee_limit,features,UTC_TIMESTAMP(3)
         FROM tariff_versions WHERE id=?`,
        [randomUUID(), versionId],
      );
      await tx.execute('UPDATE tariffs SET current_version_id=? WHERE current_version_id=?', [
        next.insertId,
        versionId,
      ]);
    });
    modify({ status: 'SUCCEEDED' });
    await service.receiveWebhook({});
    await service.reconcile(id);
    await service.reconcile(id);
    expect(await service.guest(id, token)).toMatchObject({
      status: 'SUCCEEDED',
      applicationStatus: 'APPLIED',
    });
    const [rows] = await db.pool.execute<RowDataPacket[]>(
      `SELECT s.tariff_version_id,o.status,p.application_status
       FROM payments p JOIN organizations o ON p.organization_id=o.id
       JOIN subscriptions s ON s.id=p.subscription_id WHERE p.order_id=?`,
      [id],
    );
    expect(rows).toEqual([
      {
        tariff_version_id: versionId,
        status: 'PENDING_CONFIRMATION',
        application_status: 'APPLIED',
      },
    ]);
    const [actors] = await db.pool.execute<RowDataPacket[]>(
      'SELECT o.director_user_id FROM organizations o JOIN payments p ON p.organization_id=o.id WHERE p.order_id=?',
      [id],
    );
    const actorId = String(actors[0]?.director_user_id);
    const operationId = randomUUID();
    const reason = 'Synthetic approved refund';
    const refund = () =>
      db.transaction((tx) => service.refund(tx, id, actorId, operationId, reason));
    const command = await refund();
    expect(command).toMatchObject({ amountMinor: 12345n });
    provider.createRefund.mockRejectedValueOnce(new Error('Lost refund response'));
    await expect(service.sendRefund(command!)).rejects.toThrow('Lost refund response');
    expect(await refund()).toBeNull();
    provider.getRefund.mockResolvedValueOnce({
      providerRefundId: operationId,
      status: 'SUCCEEDED',
    });
    await service.refreshRefund(operationId);
    expect(await refund()).toBeNull();
    expect(provider.createRefund).toHaveBeenCalledTimes(1);
    expect(await service.guest(id, token)).toMatchObject({
      status: 'REFUNDED',
      applicationStatus: 'APPLIED',
    });
    const [organization] = await db.pool.execute<RowDataPacket[]>(
      'SELECT p.organization_id,s.ends_at FROM payments p JOIN subscriptions s ON p.subscription_id=s.id WHERE p.order_id=?',
      [id],
    );
    const org = String(organization[0]!.organization_id);
    const providerFactory = (adapter: PaymentProvider) => createPaymentsService(runtime, adapter);
    async function payPeriod(buyer: Buyer, terms: PurchaseTerms) {
      const attempt = fixture(providerFactory);
      const order = await db.transaction((tx) =>
        attempt.service.createOrder(
          tx,
          buyer,
          randomUUID(),
          buyer,
          terms,
          new Date(Date.now() + 60000),
        ),
      );
      await attempt.service.start(order.id);
      attempt.modify({ status: 'SUCCEEDED' });
      await attempt.service.receiveWebhook({});
      await attempt.service.reconcile(order.id);
      return order.id;
    }
    const renewal = await payPeriod(
      { purpose: 'RENEWAL', organizationId: org, userId: actorId },
      {
        versionId,
        seats: 3,
        period: 'MONTH',
        amount: '123.45',
        snapshot: {},
      },
    );
    const change = await db.transaction(async (tx) => {
      const [nextTariff] = await tx.execute<ResultSetHeader>(
        "INSERT INTO tariffs (code,public_id,status) VALUES (?,?,'PUBLISHED')",
        [randomUUID(), randomUUID()],
      );
      const [nextVersion] = await tx.execute<ResultSetHeader>(
        `INSERT INTO tariff_versions (tariff_id,public_id,version_number,name,billing_period,price,employee_limit,features,effective_from)
         VALUES (?,?,1,'Synthetic annual plan','YEAR',500.00,4,'{}',UTC_TIMESTAMP(3))`,
        [nextTariff.insertId, randomUUID()],
      );
      await tx.execute('UPDATE tariffs SET current_version_id=? WHERE id=?', [
        nextVersion.insertId,
        nextTariff.insertId,
      ]);
      const changeId = randomUUID();
      await tx.execute(
        'INSERT INTO subscription_changes(public_id,organization_id,tariff_version_id,requested_by) VALUES(?,?,?,?)',
        [changeId, org, nextVersion.insertId, actorId],
      );
      return { id: changeId, version: String(nextVersion.insertId) };
    });
    const changed = await payPeriod(
      { purpose: 'CHANGE', organizationId: org, userId: actorId, changeReference: change.id },
      {
        versionId: change.version,
        seats: 4,
        period: 'YEAR',
        amount: '500.00',
        snapshot: {},
      },
    );
    const [periods] = await db.pool.execute<RowDataPacket[]>(
      `SELECT s.starts_at,s.ends_at,s.tariff_version_id FROM payments p JOIN subscriptions s ON s.id=p.subscription_id
       WHERE p.order_id IN (?,?) ORDER BY s.starts_at`,
      [renewal, changed],
    );
    expect(periods).toHaveLength(2);
    expect(periods[0]!.starts_at).toEqual(organization[0]!.ends_at);
    expect(periods[1]!.starts_at).toEqual(periods[0]!.ends_at);
    expect(periods[1]!.tariff_version_id).toBe(change.version);
  } finally {
    redis.disconnect();
  }
});

it('uses the real checkout routes, encrypted mail outbox and CSRF before any bank request', async () => {
  const logger = createLogger({ ...config, LOG_LEVEL: 'silent' });
  const redis = createRedis(config, logger);
  const auth = new AuthService(config, db, redis, new UsersService(db));
  const runtime = createOrganizationRuntime(db, auth);
  const app = await buildApp(
    config,
    logger,
    { mysql: () => db.ping(), redis: () => redis.ping() },
    auth,
    runtime,
  );
  try {
    const { provider, modify } = fixture();
    const service = createPaymentsService(runtime, provider, new MailService(config));
    await registerPaymentRoutes(app, config, runtime, service);
    const tariffId = randomUUID();
    const [tariff] = await db.pool.execute<ResultSetHeader>(
      "INSERT INTO tariffs(public_id,code,status,current_version_id) VALUES (?,?, 'PUBLISHED',NULL)",
      [tariffId, tariffId],
    );
    const [version] = await db.pool.execute<ResultSetHeader>(
      `INSERT INTO tariff_versions (tariff_id,public_id,version_number,name,billing_period,price,employee_limit,features,effective_from)
       VALUES (?,?,1,'Synthetic REST checkout','MONTH',123.45,3,'{"tickets":true,"chat":true,"attachments":true}',UTC_TIMESTAMP(3))`,
      [tariff.insertId, randomUUID()],
    );
    await db.pool.execute('UPDATE tariffs SET current_version_id=? WHERE id=?', [
      version.insertId,
      tariff.insertId,
    ]);
    const email = randomUUID() + '@example.test';
    const payload = { operationId: randomUUID(), name: 'Checkout API', email, seats: 2, tariffId };
    const prefix = '/api/v1/payments';
    const rejected = await app.inject({ method: 'POST', url: prefix + '/provision', payload });
    expect(rejected.statusCode).toBe(403);
    const csrf = await app.inject({ method: 'GET', url: '/api/v1/auth/csrf' });
    const headers = {
      cookie: csrf.cookies.map((x) => x.name + '=' + x.value).join('; '),
      origin: config.CORS_ORIGINS[0],
      'x-csrf-token': csrf.json().csrfToken,
    };
    const accepted = await app.inject({
      method: 'POST',
      url: prefix + '/provision',
      headers,
      payload,
    });
    expect(accepted.statusCode).toBe(204);
    expect(provider.createPayment).not.toHaveBeenCalled();
    const [messages] = await db.pool.execute<RowDataPacket[]>(
      "SELECT payload FROM email_outbox WHERE recipient_email=? AND template_key='PAYMENT_CHECKOUT'",
      [email],
    );
    expect(messages).toHaveLength(1);
    const mail = new MailService(config).decrypt(messages[0]!.payload);
    const tokenUrl = new URL(mail.text.match(/https?:\/\/[^\s]+/)![0]);
    const hash = new URLSearchParams(tokenUrl.hash.slice(1));
    const proof = { id: hash.get('order'), token: hash.get('token') };
    const payment = await app.inject({
      method: 'POST',
      url: prefix + '/guest/start',
      headers,
      payload: proof,
    });
    expect(payment.statusCode).toBe(200);
    expect(payment.json()).toMatchObject({ status: 'PENDING', amount: '123.45' });
    modify({ status: 'SUCCEEDED' });
    const webhook = await app.inject({
      method: 'POST',
      url: prefix + '/webhook/tbank',
      payload: {},
    });
    expect(webhook.body).toBe('OK');
    await service.reconcile(proof.id!);
    await service.reconcile(proof.id!);
    const [confirmation] = await db.pool.execute<RowDataPacket[]>(
      "SELECT id FROM email_outbox WHERE recipient_email=? AND template_key='PAYMENT_CONFIRMED'",
      [email],
    );
    expect(confirmation).toHaveLength(1);
  } finally {
    await app.close();
    redis.disconnect();
  }
});
