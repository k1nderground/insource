-- Preserve existing token tables and baseline. Purposes distinguish initial activation and email changes.
ALTER TABLE email_verifications ADD COLUMN purpose ENUM('VERIFY_EMAIL','CHANGE_EMAIL','ACTIVATE_ACCOUNT') NOT NULL DEFAULT 'VERIFY_EMAIL';
ALTER TABLE email_outbox ADD COLUMN locked_at DATETIME(3) NULL, ADD COLUMN processing_token CHAR(36) NULL, ADD INDEX idx_email_outbox_lease (status, locked_at);
-- A single well-known row serializes first-admin bootstrap across processes.
INSERT INTO platform_settings (setting_group, setting_key, setting_value) VALUES ('security', 'identity_bootstrap_lock', JSON_OBJECT('initialized', FALSE));
