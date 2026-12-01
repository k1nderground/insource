-- Empty seats are not fictitious user accounts. Existing memberships remain unchanged.
ALTER TABLE organization_employees MODIFY COLUMN user_id BIGINT UNSIGNED NULL, ADD COLUMN invitation_hash CHAR(64) NULL, ADD COLUMN invitation_expires_at DATETIME(3) NULL, ADD UNIQUE KEY uq_employee_invitation (invitation_hash);
-- Snapshot of a trusted payment confirmation, not a tariff/payment implementation.
CREATE TABLE organization_provisioning (
  confirmation_id VARCHAR(190) NOT NULL,
  organization_id BIGINT UNSIGNED NULL,
  payload_hash CHAR(64) NOT NULL,
  employee_limit INT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (confirmation_id),
  UNIQUE KEY uq_org_provisioning (organization_id),
  CONSTRAINT fk_provisioning_org FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
-- Existing organization_clients keeps the current unique relationship; events retain transitions.
CREATE TABLE organization_client_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  client_user_id BIGINT UNSIGNED NOT NULL,
  status ENUM('PENDING','CONNECTED','DISCONNECTED','REJECTED') NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_client_events (organization_id,client_user_id,created_at),
  CONSTRAINT fk_client_event_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_client_event_user FOREIGN KEY (client_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
