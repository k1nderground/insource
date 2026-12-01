ALTER TABLE payment_orders
  ADD COLUMN change_reference CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL;

ALTER TABLE payments
  ADD COLUMN active_change_reference CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD UNIQUE KEY uq_payment_active_change (active_change_reference);
