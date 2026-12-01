-- Preserve business tables; add public identifiers and concurrency metadata.
ALTER TABLE tariffs ADD COLUMN public_id CHAR(36) NULL, ADD COLUMN revision INT UNSIGNED NOT NULL DEFAULT 1;
UPDATE tariffs SET public_id=UUID();
ALTER TABLE tariffs MODIFY public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_tariff_public(public_id);
ALTER TABLE tariff_versions ADD COLUMN public_id CHAR(36) NULL;
UPDATE tariff_versions SET public_id=UUID();
ALTER TABLE tariff_versions MODIFY public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_tariff_version_public(public_id);
ALTER TABLE subscriptions ADD COLUMN public_id CHAR(36) NULL;
UPDATE subscriptions SET public_id=UUID();
ALTER TABLE subscriptions MODIFY public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_subscription_public(public_id), ADD KEY idx_subscription_future(organization_id,is_current,starts_at,status);
ALTER TABLE temporary_capabilities ADD COLUMN public_id CHAR(36) NULL, ADD COLUMN revision INT UNSIGNED NOT NULL DEFAULT 1;
UPDATE temporary_capabilities SET public_id=UUID();
ALTER TABLE temporary_capabilities MODIFY public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_capability_public(public_id), ADD KEY idx_capability_due(status,ends_at,id);
ALTER TABLE subscription_pauses ADD COLUMN public_id CHAR(36) NULL;
UPDATE subscription_pauses SET public_id=UUID();
ALTER TABLE subscription_pauses MODIFY public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_pause_public(public_id);
CREATE TABLE subscription_control (
 id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 CONSTRAINT chk_subscription_control_singleton CHECK(id=1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT INTO subscription_control(id) VALUES(1);
CREATE TABLE subscription_operations (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 operation_key VARCHAR(190) NOT NULL,
 payload_hash CHAR(64) NOT NULL,
 organization_id BIGINT UNSIGNED NOT NULL,
 subscription_id BIGINT UNSIGNED NULL,
 tariff_version_id BIGINT UNSIGNED NULL,
 purpose ENUM('PAID','TRIAL','ADMIN') NOT NULL DEFAULT 'PAID',
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE KEY uq_subscription_operation(operation_key),
 CONSTRAINT fk_sub_op_org FOREIGN KEY(organization_id) REFERENCES organizations(id),
 CONSTRAINT fk_sub_op_version FOREIGN KEY(tariff_version_id) REFERENCES tariff_versions(id),
 CONSTRAINT fk_sub_op_sub FOREIGN KEY(subscription_id) REFERENCES subscriptions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE subscription_changes (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 public_id CHAR(36) NOT NULL,
 organization_id BIGINT UNSIGNED NOT NULL,
 tariff_version_id BIGINT UNSIGNED NOT NULL,
 requested_by BIGINT UNSIGNED NOT NULL,
 status ENUM('REQUESTED','FUNDED','APPLIED','CANCELLED') NOT NULL DEFAULT 'REQUESTED',
 active_organization_id BIGINT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status IN ('REQUESTED','FUNDED') THEN organization_id ELSE NULL END) STORED,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 applied_at DATETIME(3) NULL,
 UNIQUE KEY uq_subscription_change_public(public_id),
 UNIQUE KEY uq_subscription_change_active(active_organization_id),
 CONSTRAINT fk_sub_change_org FOREIGN KEY(organization_id) REFERENCES organizations(id),
 CONSTRAINT fk_sub_change_version FOREIGN KEY(tariff_version_id) REFERENCES tariff_versions(id),
 CONSTRAINT fk_sub_change_actor FOREIGN KEY(requested_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
