import { ExportsService } from './modules/exports/index.js';
import { createExportWorker } from './export-worker.js';
import { startWorkerHeartbeat } from './worker-heartbeat.js';
import { paymentRuntime } from './modules/payments/index.js';
import { createSubscriptionWorker } from './subscription-worker.js';
import { createNotificationWorker } from './notification-worker.js';
import { NotificationDelivery } from './modules/notifications/index.js';
import { UsersService } from './modules/users/index.js';
import { AuthService } from './modules/auth/index.js';
import { createOrganizationRuntime } from './organization-runtime.js';
import { resolve } from 'node:path';
import { LocalFileStorage } from './storage/index.js';
import { createAttachmentMaintenance } from './modules/attachments/index.js';
import { parseConfig } from './config.js';
import { createLogger } from './logging.js';
import { createRedis } from './redis.js';
import { createWorker } from './jobs/index.js';
import { createDatabase } from './database/index.js';
import { createMailWorker } from './mail/service.js';
import { installShutdown } from './lifecycle.js';
const config = parseConfig(process.env);
const logger = createLogger(config);
const redis = createRedis(config, logger, true);
const worker = createWorker(redis, logger);
const db = createDatabase(config);
const mail = createMailWorker(db, config, logger);
const users = new UsersService(db),
  identity = new AuthService(config, db, redis, users),
  organizations = createOrganizationRuntime(db, identity);
const subscriptions = createSubscriptionWorker(organizations.billingAdmin, redis, config, logger);
const notifications = createNotificationWorker(
  new NotificationDelivery(db, organizations.organizations, users),
  redis,
  config,
  logger,
);
const attachments = createAttachmentMaintenance(
  db,
  new LocalFileStorage({ ...config, STORAGE_ROOT: resolve(config.STORAGE_ROOT, 'attachments') }),
  logger,
);
const exports = createExportWorker(new ExportsService(db, identity, config), redis, logger);
const payments = paymentRuntime(config, organizations);
let pendingPaymentSweep: Promise<void> | undefined;
const paymentTimer =
  payments &&
  setInterval(() => {
    if (pendingPaymentSweep) return;
    pendingPaymentSweep = payments
      .reconcileDue()
      .catch(() => logger.error('Payment reconciliation failed'))
      .finally(() => {
        pendingPaymentSweep = undefined;
      });
  }, 10000);
await worker.waitUntilReady();
const stopHeartbeat = startWorkerHeartbeat(redis, config.MYSQL_DATABASE);

installShutdown(async () => {
  stopHeartbeat();
  await exports.close();
  if (paymentTimer) clearInterval(paymentTimer);
  await pendingPaymentSweep;
  await subscriptions.close();
  await notifications.close();
  await attachments.close();
  await mail.close();
  await worker.close();
  await db.close();
  redis.disconnect();
}, logger);
logger.info('Worker ready');
