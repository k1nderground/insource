import { LocalSimulationProvider, localSimulationUrl } from './simulation.js';
import { MailService } from '../../mail/service.js';
import type { PaymentProvider } from './provider.js';
import type { Config } from '../../config.js';
import type { OrganizationRuntime } from '../../organization-runtime.js';
import { PaymentsService, type PurchaseTerms } from './service.js';
import { TBankProvider } from './tbank.js';
import { AppError } from '../../errors.js';

export function paymentRuntime(config: Config, runtime: OrganizationRuntime) {
  if (config.PAYMENT_SIMULATION) {
    if (process.env.TBANK_DEMO_TERMINAL) throw new Error('Choose one payment mode');
    return createPaymentsService(
      runtime,
      new LocalSimulationProvider(
        runtime.organizations.db,
        localSimulationUrl(config.PAYMENT_SIMULATION_PUBLIC_URL || config.AUTH_APP_URL),
        config.APP_SECRET,
      ),
      new MailService(config),
    );
  }
  const key = process.env.TBANK_DEMO_TERMINAL;
  if (!key) return undefined;
  if (!config.MYSQL_DATABASE.endsWith('_test'))
    throw new Error('T-Bank DEMO requires an isolated test database');
  const provider = new TBankProvider({
    terminalKey: key,
    password: process.env.TBANK_DEMO_PASSWORD ?? '',
    notificationUrl: new URL(process.env.TBANK_DEMO_WEBHOOK_URL ?? ''),
    mode: 'demo',
  });
  return createPaymentsService(runtime, provider, new MailService(config));
}

export function createPaymentsService(
  runtime: OrganizationRuntime,
  provider: PaymentProvider,
  mail?: MailService,
) {
  const { organizations, subscriptions, tariffs } = runtime;
  const db = organizations.db;
  const service = new PaymentsService(
    db,
    provider,
    async (order) => {
      const tariff = await db.transaction((tx) => tariffs.byInternal(order.tariffVersionId, tx));
      if (order.purpose === 'PROVISION') {
        const result = await organizations.createFromPaidOrder(order.confirmationId, {
          verify: async () => ({
            confirmationId: order.confirmationId,
            organizationName: order.organizationName!,
            ...(order.organizationInn ? { organizationInn: order.organizationInn } : {}),
            directorEmail: order.directorEmail!,
            tariffVersionId: tariff.public_id,
            employeeLimit: order.employeeSeats,
          }),
        });
        return db.transaction(async (tx) => {
          const organization = await organizations.billingTarget(result.id, tx);
          const subscription = await subscriptions.provisioningPeriod(
            String(organization.id),
            order.confirmationId,
            tx,
          );
          return {
            organizationId: String(organization.id),
            subscriptionId: subscription,
          };
        });
      }
      const publicId = await db.transaction(async (tx) => {
        const settings = await organizations.ticketSettings(order.organizationId!, tx);
        if (!settings) throw new Error('Organization not found');
        return settings.public_id;
      });
      const result = await subscriptions.confirm(
        order.confirmationId,
        {
          verify: async () => ({
            confirmationId: order.confirmationId,
            organizationId: publicId,
            tariffVersionId: tariff.public_id,
          }),
        },
        order.purpose,
        order.changeReference ?? undefined,
      );
      const subscriptionId = await db.transaction((tx) =>
        subscriptions.checkoutSubscriptionId(result.id, tx),
      );
      return { organizationId: order.organizationId!, subscriptionId };
    },
    {
      lock: (tx) => tariffs.lock(tx),
      assertChange: (id, org, tx) => subscriptions.assertCheckoutChange(id, org, tx),
      assertNewDirector: async (email, tx) => {
        if (await organizations.auth.users.byEmail(email, tx))
          throw new AppError(409, 'ORDER_UNAVAILABLE', 'Order cannot be started');
      },
    },
    mail &&
      (async (buyer, tx) => {
        const email =
          buyer.email ??
          (buyer.userId && (await organizations.auth.users.byId(buyer.userId, tx))?.email);
        if (email)
          await mail.enqueuePaymentConfirmation(
            tx,
            email,
            buyer.id,
            buyer.amount,
            provider.code === 'local-simulation',
          );
      }),
  );
  subscriptions.hasChangePayment = (id, tx) => service.hasChangePayment(id, tx);
  return service;
}

export function checkoutQuote(
  tariffs: OrganizationRuntime['tariffs'],
  row: Parameters<OrganizationRuntime['tariffs']['view']>[0],
  seats?: number,
): PurchaseTerms {
  const snapshot = tariffs.view(row);
  const { billingPeriod, price, employeeLimit } = snapshot.terms;
  if (
    billingPeriod === 'TRIAL' ||
    price === '0.00' ||
    (seats !== undefined && seats > employeeLimit)
  )
    throw new AppError(400, 'INVALID_PAID_TERMS', 'Choose a paid tariff and allowed seat count');
  return {
    versionId: String(row.id),
    period: billingPeriod,
    amount: price,
    seats: seats ?? employeeLimit,
    snapshot,
  };
}
