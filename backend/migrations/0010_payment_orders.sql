CREATE TABLE payment_orders (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  idempotency_key_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  purpose ENUM('PROVISION','RENEWAL','CHANGE') NOT NULL,
  organization_id BIGINT UNSIGNED NULL,
  buyer_user_id BIGINT UNSIGNED NULL,
  director_email VARCHAR(254) NULL,
  organization_name VARCHAR(190) NULL,
  contact_phone VARCHAR(32) NULL,
  email_verified_at DATETIME(3) NULL,
  access_token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,

  tariff_version_id BIGINT UNSIGNED NOT NULL,
  employee_seats INT UNSIGNED NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  billing_period ENUM('MONTH','YEAR') NOT NULL,
  terms_snapshot JSON NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_order_idempotency (idempotency_key_hash),
  KEY idx_payment_orders_org (organization_id, created_at, id),
  CONSTRAINT fk_payment_orders_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_payment_orders_buyer FOREIGN KEY (buyer_user_id) REFERENCES users(id),
  CONSTRAINT fk_payment_orders_version FOREIGN KEY (tariff_version_id) REFERENCES tariff_versions(id),
  CONSTRAINT chk_payment_order_amount CHECK (amount > 0 AND currency = 'RUB'),
  CONSTRAINT chk_payment_order_buyer CHECK (
    (purpose = 'PROVISION' AND director_email IS NOT NULL AND organization_name IS NOT NULL)
    OR (purpose <> 'PROVISION' AND organization_id IS NOT NULL AND buyer_user_id IS NOT NULL)
  )
) ENGINE=InnoDB;

ALTER TABLE payments
  MODIFY organization_id BIGINT UNSIGNED NULL,
  MODIFY initiated_by BIGINT UNSIGNED NULL,
  ADD COLUMN order_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN provision_email VARCHAR(254) NULL,
  ADD UNIQUE KEY uq_paid_provision_email (provision_email),
  ADD COLUMN application_status ENUM('PENDING','APPLIED','REVIEW') NOT NULL DEFAULT 'PENDING',
  ADD COLUMN application_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN next_check_at DATETIME(3) NULL,
  ADD COLUMN applied_at DATETIME(3) NULL,
  ADD UNIQUE KEY uq_payment_order (order_id),
  ADD KEY idx_payment_reconcile (next_check_at, id),
  ADD CONSTRAINT fk_payment_order FOREIGN KEY (order_id) REFERENCES payment_orders(id);

ALTER TABLE refunds
  MODIFY organization_id BIGINT UNSIGNED NULL,
  ADD COLUMN operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD UNIQUE KEY uq_refund_operation (operation_id);
