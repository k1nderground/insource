-- Reconciliation checkpoints prevent repeated scans/writes of inactive history.
ALTER TABLE subscriptions ADD COLUMN warning_7_for DATETIME(3) NULL, ADD COLUMN warning_1_for DATETIME(3) NULL, ADD KEY idx_subscription_activation(status,is_current,starts_at,id);
ALTER TABLE temporary_capabilities ADD COLUMN warning_for DATETIME(3) NULL;
