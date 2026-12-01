ALTER TABLE payment_orders ADD COLUMN email_last_sent_at DATETIME(3) NULL;

UPDATE payment_orders SET email_last_sent_at=created_at WHERE access_token_hash IS NOT NULL;

CREATE INDEX idx_checkout_email ON payment_orders(director_email, created_at, id);

ALTER TABLE refunds
  ADD COLUMN next_check_at DATETIME(3) NULL,
  ADD COLUMN check_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  ADD KEY idx_refund_reconcile (next_check_at,id);
