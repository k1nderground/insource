import { appendAdminAudit } from '../audit/index.js';
import type { Role } from '@insource/shared';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { AppError } from '../../errors.js';
import type { Database } from '../../database/index.js';
import { toMinorUnits, type PaymentFacts, type PaymentProvider } from './provider.js';

export interface PurchaseTerms {
  versionId: string;
  period: 'MONTH' | 'YEAR';
  amount: string;
  seats: number;
  snapshot: object;
}

export type Buyer =
  | {
      purpose: 'PROVISION';
      email: string;
      name: string;
      phone: string | null;
      inn?: string;
      legalVersion?: string;
    }
  | {
      purpose: 'RENEWAL' | 'CHANGE';
      organizationId: string;
      userId: string;
      changeReference?: string;
    };

type Checkout = RowDataPacket & {
  id: string;
  purpose: Buyer['purpose'];
  order_organization_id: string | null;
  change_reference: string | null;
  buyer_user_id: string | null;
  director_email: string | null;
  organization_name: string | null;
  organization_inn: string | null;
  contact_phone: string | null;
  email_verified_at: Date | null;
  tariff_version_id: string;
  employee_seats: number;
  amount: string;
  currency: string;
  expires_at: Date;
  request_hash: string;
  payment_id: string | null;
  provider_code: string | null;
  provider_payment_id: string | null;
  status: PaymentFacts['status'] | 'CREATED' | null;
  application_status: 'PENDING' | 'APPLIED' | 'REVIEW' | null;
  qr_payload: string | null;
};

export interface PaidOrder {
  confirmationId: string;
  purpose: Buyer['purpose'];
  organizationId: string | null;
  directorEmail: string | null;
  organizationName: string | null;
  organizationInn?: string;
  changeReference: string | null;
  contactPhone: string | null;
  tariffVersionId: string;
  employeeSeats: number;
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const missing = () => new AppError(404, 'ORDER_NOT_FOUND', 'Payment order not found');
const conflict = () =>
  new AppError(409, 'PAYMENT_CONFLICT', 'Payment order conflicts with bank records');

export class PaymentsService {
  constructor(
    private readonly db: Database,
    readonly provider: PaymentProvider,
    private readonly apply: (
      order: PaidOrder,
    ) => Promise<{ organizationId: string; subscriptionId?: string }>,
    private readonly checkoutPolicy?: {
      lock(tx: PoolConnection): Promise<void>;
      assertChange(id: string, org: string, tx: PoolConnection): Promise<void>;
      assertNewDirector(email: string, tx: PoolConnection): Promise<void>;
    },
    private readonly notifyApplied?: (
      buyer: { id: string; email: string | null; userId: string | null; amount: string },
      tx: PoolConnection,
    ) => Promise<void>,
  ) {}

  private async read(tx: PoolConnection, id: string) {
    const [rows] = await tx.execute<Checkout[]>(
      `SELECT o.*,o.organization_id AS order_organization_id,p.id AS payment_id,p.provider_code,
        p.provider_payment_id,p.status,p.application_status,p.qr_payload
        FROM payment_orders o LEFT JOIN payments p ON p.order_id=o.id WHERE o.id=? FOR UPDATE`,
      [id],
    );
    if (!rows[0]) throw missing();
    return rows[0];
  }

  /** Input comes from the server's authorized quote policy, within the same transaction. */
  async createOrder(
    tx: PoolConnection,
    buyer: Buyer,
    key: string,
    request: object,
    terms: PurchaseTerms,
    expiresAt: Date,
  ) {
    if (toMinorUnits(terms.amount) <= 0n || !Number.isInteger(terms.seats) || terms.seats < 0)
      throw new AppError(400, 'INVALID_ORDER', 'Invalid paid terms');
    const keyHash = digest(
      JSON.stringify([
        buyer.purpose,
        buyer.purpose === 'PROVISION' ? buyer.email : buyer.userId,
        key,
      ]),
    );
    const requestHash = digest(JSON.stringify(request));
    await tx.execute(
      `INSERT INTO payment_orders (id,idempotency_key_hash,request_hash,purpose,organization_id,buyer_user_id,director_email,organization_name,contact_phone,tariff_version_id,employee_seats,amount,billing_period,terms_snapshot,expires_at,change_reference,organization_inn,legal_version,legal_accepted_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,IF(? IS NULL,NULL,UTC_TIMESTAMP(3))) ON DUPLICATE KEY UPDATE id=id`,
      [
        randomUUID(),
        keyHash,
        requestHash,
        buyer.purpose,
        buyer.purpose === 'PROVISION' ? null : buyer.organizationId,
        buyer.purpose === 'PROVISION' ? null : buyer.userId,
        buyer.purpose === 'PROVISION' ? buyer.email : null,
        buyer.purpose === 'PROVISION' ? buyer.name : null,
        buyer.purpose === 'PROVISION' ? buyer.phone : null,
        terms.versionId,
        terms.seats,
        terms.amount,
        terms.period,
        JSON.stringify(terms.snapshot),
        expiresAt,
        buyer.purpose === 'CHANGE' ? (buyer.changeReference ?? null) : null,
        buyer.purpose === 'PROVISION' ? (buyer.inn ?? null) : null,
        buyer.purpose === 'PROVISION' ? (buyer.legalVersion ?? null) : null,
        buyer.purpose === 'PROVISION' ? (buyer.legalVersion ?? null) : null,
      ],
    );
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT id,request_hash FROM payment_orders WHERE idempotency_key_hash=? FOR UPDATE',
      [keyHash],
    );
    if (rows[0]?.request_hash !== requestHash) throw conflict();
    return { id: String(rows[0].id) };
  }

  async issueEmailToken(tx: PoolConnection, id: string, token: string) {
    const [result] = await tx.execute<import('mysql2/promise').ResultSetHeader>(
      'UPDATE payment_orders SET access_token_hash=?,email_last_sent_at=UTC_TIMESTAMP(3) WHERE id=? AND access_token_hash IS NULL',
      [digest(token), id],
    );
    return result.affectedRows === 1;
  }

  async rotateEmailToken(tx: PoolConnection, email: string, token: string) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      `SELECT o.id FROM payment_orders o LEFT JOIN payments p ON p.order_id=o.id
       WHERE o.director_email=? AND o.purpose='PROVISION'
        AND o.created_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 7 DAY)
        AND (p.status IS NULL OR p.status IN ('CREATED','PENDING'))
       ORDER BY o.created_at DESC,o.id DESC LIMIT 1 FOR UPDATE`,
      [email],
    );
    if (!rows[0]) return null;
    const [result] = await tx.execute<import('mysql2/promise').ResultSetHeader>(
      `UPDATE payment_orders SET access_token_hash=?,email_last_sent_at=UTC_TIMESTAMP(3)
       WHERE id=? AND (email_last_sent_at IS NULL OR email_last_sent_at<=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE))`,
      [digest(token), rows[0].id],
    );
    return result.affectedRows ? String(rows[0].id) : null;
  }

  async guest(id: string, token: string, verify = false) {
    return this.db.transaction(async (tx) => {
      const [rows] = await tx.execute<RowDataPacket[]>(
        "SELECT id FROM payment_orders WHERE id=? AND purpose='PROVISION' AND access_token_hash=? AND created_at > DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 7 DAY) FOR UPDATE",
        [id, digest(token)],
      );
      if (!rows[0]) throw missing();
      if (verify)
        await tx.execute(
          'UPDATE payment_orders SET email_verified_at=COALESCE(email_verified_at,UTC_TIMESTAMP(3)) WHERE id=?',
          [id],
        );
      return this.view(await this.read(tx, id));
    });
  }

  async directorOrder(id: string, organizationId: string) {
    return this.db.transaction(async (tx) => {
      const order = await this.read(tx, id);
      if (!order.order_organization_id || order.order_organization_id !== organizationId)
        throw missing();
      return this.view(order);
    });
  }

  async hasChangePayment(changeId: string, tx: PoolConnection) {
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT id FROM payments WHERE active_change_reference=? FOR UPDATE',
      [changeId],
    );
    return rows.length > 0;
  }

  async history(organizationId: string, offset: number) {
    const [rows] = await this.db.pool.query<RowDataPacket[]>(
      `SELECT p.order_id AS id,o.purpose,p.amount,p.currency,p.status,
       p.application_status AS applicationStatus,p.provider_code AS provider,p.created_at AS createdAt
       FROM payments p JOIN payment_orders o ON o.id=p.order_id
       WHERE p.organization_id=? ORDER BY p.id DESC LIMIT 20 OFFSET ?`,
      [organizationId, offset],
    );
    return { payments: rows };
  }

  async refund(
    tx: PoolConnection,
    orderId: string,
    actorId: string,
    operationId: string,
    reason: string,
  ) {
    const order = await this.read(tx, orderId);
    if (
      !order.payment_id ||
      !order.provider_payment_id ||
      order.provider_code !== this.provider.code
    )
      throw conflict();
    const [rows] = await tx.execute<RowDataPacket[]>(
      "SELECT operation_id,reason FROM refunds WHERE payment_id=? AND (operation_id=? OR status IN ('PROCESSING','SUCCEEDED')) FOR UPDATE",
      [order.payment_id, operationId],
    );
    const existing = rows.find((row) => row.operation_id === operationId);
    if (existing) {
      if (existing.reason !== reason) throw conflict();
      return null;
    }
    if (rows.length || order.status !== 'SUCCEEDED' || order.application_status === 'PENDING')
      throw conflict();
    await tx.execute(
      `INSERT INTO refunds (payment_id,organization_id,processed_by,amount,currency,status,reason,operation_id,next_check_at)
       VALUES (?,?,?,?,?,'PROCESSING',?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND))`,
      [
        order.payment_id,
        order.order_organization_id,
        actorId,
        order.amount,
        order.currency,
        reason,
        operationId,
      ],
    );
    return {
      providerPaymentId: order.provider_payment_id,
      amountMinor: toMinorUnits(order.amount),
      reference: operationId,
    };
  }

  async requestReplay(
    tx: PoolConnection,
    id: string,
    actor: { id: string; role: Role },
    reason: string,
  ) {
    const order = await this.read(tx, id);
    if (
      !order.payment_id ||
      order.provider_code !== this.provider.code ||
      order.application_status !== 'REVIEW' ||
      order.status !== 'SUCCEEDED'
    )
      throw conflict();
    await tx.execute(
      "UPDATE payments SET application_status='PENDING',application_attempts=0,next_check_at=UTC_TIMESTAMP(3) WHERE id=?",
      [order.payment_id],
    );
    await appendAdminAudit(
      tx,
      'admin.finance.application_retry',
      actor,
      { type: 'PAYMENT', id: order.payment_id },
      reason,
      { status: 'REVIEW' },
      { status: 'PENDING' },
    );
  }

  async refundAudit(
    tx: PoolConnection,
    id: string,
    actor: { id: string; role: Role },
    reason: string,
    operationId: string,
  ) {
    const order = await this.read(tx, id);
    if (!order.payment_id) throw missing();
    await appendAdminAudit(
      tx,
      'admin.finance.refund_requested',
      actor,
      { type: 'PAYMENT', id: order.payment_id },
      reason,
      null,
      { operationId, amount: order.amount, currency: order.currency },
    );
  }

  async sendRefund(input: Parameters<PaymentProvider['createRefund']>[0]) {
    const result = await this.provider.createRefund(input);
    await this.saveRefund(input.reference, result.status);
  }

  async refreshRefund(operationId: string) {
    const [rows] = await this.db.pool.execute<RowDataPacket[]>(
      `SELECT p.provider_payment_id FROM refunds r JOIN payments p ON p.id=r.payment_id
       WHERE r.operation_id=? AND r.status='PROCESSING' AND p.provider_code=?`,
      [operationId, this.provider.code],
    );
    if (!rows[0]) return;
    const result = await this.provider.getRefund(rows[0].provider_payment_id, operationId);
    await this.saveRefund(operationId, result.status);
  }

  private async saveRefund(
    operationId: string,
    status: Awaited<ReturnType<PaymentProvider['getRefund']>>['status'],
  ) {
    if (status === 'PROCESSING') return;
    await this.db.transaction(async (tx) => {
      const [rows] = await tx.execute<RowDataPacket[]>(
        "SELECT payment_id FROM refunds WHERE operation_id=? AND status='PROCESSING' FOR UPDATE",
        [operationId],
      );
      if (!rows[0]) return;
      await tx.execute(
        'UPDATE refunds SET status=?,processed_at=UTC_TIMESTAMP(3),next_check_at=NULL WHERE operation_id=?',
        [status, operationId],
      );
      if (status === 'SUCCEEDED')
        await tx.execute(
          "UPDATE payments SET status='REFUNDED',next_check_at=NULL,qr_payload=NULL WHERE id=?",
          [rows[0].payment_id],
        );
    });
  }

  async reconcileRefund() {
    const job = await this.db.transaction(async (tx) => {
      const [rows] = await tx.execute<RowDataPacket[]>(
        `SELECT r.id,r.operation_id FROM refunds r JOIN payments p ON p.id=r.payment_id
         WHERE p.provider_code=? AND r.status='PROCESSING' AND r.next_check_at<=UTC_TIMESTAMP(3)
         ORDER BY r.next_check_at,r.id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [this.provider.code],
      );
      if (!rows[0]) return null;
      await tx.execute(
        `UPDATE refunds SET next_check_at=IF(check_attempts>=9,NULL,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 2 MINUTE)),
         check_attempts=check_attempts+1 WHERE id=?`,
        [rows[0].id],
      );
      return String(rows[0].operation_id);
    });
    if (job) await this.refreshRefund(job);
  }

  private view(order: Checkout) {
    return {
      id: order.id,
      amount: order.amount,
      currency: order.currency,
      expiresAt: order.expires_at.toISOString(),
      status: order.status,
      applicationStatus: order.application_status,
    };
  }

  /** Called after buyer authorization. The durable claim is committed before any bank call. */
  async start(id: string) {
    const claim = await this.db.transaction(async (tx) => {
      await this.checkoutPolicy?.lock(tx);
      const order = await this.read(tx, id);
      if (order.purpose === 'PROVISION' && !order.email_verified_at)
        throw new AppError(403, 'EMAIL_CONFIRMATION_REQUIRED', 'Confirm email before payment');
      if (!order.payment_id && order.expires_at <= new Date())
        throw new AppError(409, 'ORDER_EXPIRED', 'Payment offer has expired');
      if (order.payment_id) return { order, created: false };
      if (order.purpose === 'PROVISION' && order.director_email)
        await this.checkoutPolicy?.assertNewDirector(order.director_email, tx);
      if (order.purpose === 'CHANGE' && this.checkoutPolicy) {
        if (!order.change_reference || !order.order_organization_id) throw conflict();
        await this.checkoutPolicy.assertChange(
          order.change_reference,
          order.order_organization_id,
          tx,
        );
      }
      await tx.execute(
        `INSERT INTO payments (organization_id,initiated_by,provider_code,idempotency_key,amount,currency,order_id,provision_email,active_change_reference,next_check_at)
         VALUES (?,?,?,?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 30 SECOND))`,
        [
          order.order_organization_id,
          order.buyer_user_id,
          this.provider.code,
          id,
          order.amount,
          order.currency,
          id,
          order.director_email,
          order.change_reference,
        ],
      );
      return { order, created: true };
    });
    if (claim.created) {
      const facts = await this.provider.createPayment({
        orderId: id,
        amountMinor: toMinorUnits(claim.order.amount),
        expiresAt: claim.order.expires_at,
      });
      await this.record(id, facts);
    }
    const order = await this.db.transaction((tx) => this.read(tx, id));
    if (order.provider_code !== this.provider.code) throw conflict();
    const view = this.view(order);
    if (!order.provider_payment_id || order.status !== 'PENDING' || order.expires_at <= new Date())
      return { ...view, qr: null };
    const qr = order.qr_payload ?? (await this.provider.getQr(order.provider_payment_id));
    if (!order.qr_payload)
      await this.db.pool.execute(
        "UPDATE payments SET qr_payload=? WHERE order_id=? AND status='PENDING'",
        [qr, id],
      );
    return { ...view, qr };
  }

  async receiveWebhook(body: unknown) {
    const event = this.provider.verifyWebhook(body);
    const facts = await this.provider.getPayment(event.providerPaymentId);
    if (facts.providerPaymentId !== event.providerPaymentId || facts.orderId !== event.orderId)
      throw conflict();
    await this.record(event.orderId, facts);
  }

  private async record(id: string, facts: PaymentFacts) {
    await this.db.transaction(async (tx) => {
      const order = await this.read(tx, id);
      if (
        !order.payment_id ||
        order.provider_code !== this.provider.code ||
        facts.orderId !== id ||
        facts.currency !== order.currency ||
        facts.amountMinor !== toMinorUnits(order.amount) ||
        (order.provider_payment_id && order.provider_payment_id !== facts.providerPaymentId)
      )
        throw conflict();
      if (
        order.status === facts.status ||
        (facts.status === 'PENDING' && order.status !== 'CREATED') ||
        (['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(order.status ?? '') &&
          !['PARTIALLY_REFUNDED', 'REFUNDED'].includes(facts.status)) ||
        order.status === 'REFUNDED'
      )
        return;
      const status = facts.status;
      await tx.execute(
        `UPDATE payments SET provider_payment_id=?,status=?,
         confirmed_at=IF(?='SUCCEEDED',COALESCE(confirmed_at,UTC_TIMESTAMP(3)),confirmed_at),
         qr_payload=IF(?='PENDING',qr_payload,NULL),
         provision_email=IF(? IN ('FAILED','CANCELLED'),NULL,provision_email),
         active_change_reference=IF(? IN ('FAILED','CANCELLED'),NULL,active_change_reference),
         next_check_at=CASE WHEN ?='SUCCEEDED' THEN UTC_TIMESTAMP(3)
          WHEN ?='PENDING' THEN DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 SECOND) ELSE NULL END
         WHERE id=?`,
        [
          facts.providerPaymentId,
          status,
          status,
          status,
          status,
          status,
          status,
          status,
          order.payment_id,
        ],
      );
      await tx.execute(
        `INSERT INTO payment_events (payment_id,event_type,signature_valid,payload,processed_at,processing_status)
         VALUES (?,?,1,?,UTC_TIMESTAMP(3),'PROCESSED')`,
        [order.payment_id, status, JSON.stringify({ providerPaymentId: facts.providerPaymentId })],
      );
    });
  }

  /** Called by reconciliation. Use the same confirmation ID across every application retry. */
  async reconcile(id: string) {
    let order = await this.db.transaction((tx) => this.read(tx, id));
    if (!order.payment_id || order.provider_code !== this.provider.code) throw missing();
    if (order.status === 'CREATED' || order.status === 'PENDING') {
      if (order.provider_payment_id) {
        await this.record(id, await this.provider.getPayment(order.provider_payment_id));
      } else {
        const found = await this.provider.findPayments(id);
        if (found.length > 1) throw conflict();
        if (found[0]) await this.record(id, found[0]);
        else if (order.expires_at <= new Date())
          throw new AppError(409, 'PAYMENT_UNCERTAIN', 'Bank operation not found');
      }
      order = await this.db.transaction((tx) => this.read(tx, id));
    }
    if (order.status !== 'SUCCEEDED' || order.application_status !== 'PENDING') return;
    const result = await this.apply({
      confirmationId: 'checkout:' + id,
      purpose: order.purpose,
      organizationId: order.order_organization_id,
      directorEmail: order.director_email,
      organizationName: order.organization_name,
      ...(order.organization_inn ? { organizationInn: order.organization_inn } : {}),
      changeReference: order.change_reference,
      contactPhone: order.contact_phone,
      tariffVersionId: String(order.tariff_version_id),
      employeeSeats: order.employee_seats,
    });
    await this.db.transaction(async (tx) => {
      const [updated] = await tx.execute<import('mysql2/promise').ResultSetHeader>(
        "UPDATE payments SET organization_id=?,subscription_id=?,application_status='APPLIED',applied_at=UTC_TIMESTAMP(3),next_check_at=NULL WHERE order_id=? AND application_status='PENDING'",
        [result.organizationId, result.subscriptionId ?? null, id],
      );
      if (updated.affectedRows === 1)
        await this.notifyApplied?.(
          {
            id,
            email: order.director_email,
            userId: order.buyer_user_id,
            amount: order.amount,
          },
          tx,
        );
    });
  }

  /** Database lease survives Worker restarts. Uncertain Init is reconciled by CheckOrder, never repeated. */
  async reconcileDue(limit = 10) {
    for (let i = 0; i < limit; i += 1) {
      const lease = await this.db.transaction(async (tx) => {
        const [rows] = await tx.query<RowDataPacket[]>(
          `SELECT id,order_id,application_attempts FROM payments WHERE provider_code=? AND next_check_at<=UTC_TIMESTAMP(3)
           ORDER BY next_check_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [this.provider.code],
        );
        const row = rows[0];
        if (!row) return null;
        await tx.execute(
          'UPDATE payments SET next_check_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 2 MINUTE) WHERE id=?',
          [row.id],
        );
        return { id: String(row.order_id), attempts: Number(row.application_attempts) };
      });
      if (!lease) break;
      try {
        await this.reconcile(lease.id);
      } catch {
        const review = lease.attempts >= 9;
        await this.db.pool.execute(
          `UPDATE payments SET application_attempts=application_attempts+1,
           application_status=IF(?,'REVIEW',application_status),
           next_check_at=IF(?,NULL,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE))
           WHERE order_id=? AND application_status='PENDING'`,
          [review, review, lease.id],
        );
      }
    }
    await this.reconcileRefund();
  }
}
