ALTER TABLE organizations
  ADD COLUMN inn VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NULL;

ALTER TABLE payment_orders
  ADD COLUMN organization_inn VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN legal_version VARCHAR(24) NULL,
  ADD COLUMN legal_accepted_at DATETIME(3) NULL;

ALTER TABLE users
  ADD COLUMN registration_legal_version VARCHAR(24) NULL,
  ADD COLUMN registration_legal_accepted_at DATETIME(3) NULL;
