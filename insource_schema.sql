-- InSource SaaS platform database schema
-- Target: MySQL 8.0.16+ (InnoDB, utf8mb4)
-- Generated as an initial production-oriented schema draft.
-- Review retention, legal, payment-provider and operational policies before production use.

CREATE DATABASE IF NOT EXISTS insource
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;
USE insource;

SET NAMES utf8mb4;
SET time_zone = '+00:00';
-- 1. Core identity and organizations
CREATE TABLE users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id CHAR(36) NOT NULL,
  role ENUM('PLATFORM_ADMIN','PLATFORM_SUPPORT','ORG_DIRECTOR','ORG_EMPLOYEE','CLIENT') NOT NULL,
  email VARCHAR(254) NOT NULL,
  email_normalized VARCHAR(254) NOT NULL,
  password_hash VARCHAR(255) NULL,
  first_name VARCHAR(100) NULL,
  last_name VARCHAR(100) NULL,
  phone VARCHAR(32) NULL,
  company_name VARCHAR(190) NULL,
  email_verified_at DATETIME(3) NULL,
  status ENUM('PENDING','ACTIVE','BLOCKED','DELETED') NOT NULL DEFAULT 'PENDING',
  blocked_reason TEXT NULL,
  blocked_at DATETIME(3) NULL,
  blocked_by BIGINT UNSIGNED NULL,
  deleted_at DATETIME(3) NULL,
  deleted_reason TEXT NULL,
  last_login_at DATETIME(3) NULL,
  password_changed_at DATETIME(3) NULL,
  failed_login_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until DATETIME(3) NULL,
  consecutive_lockouts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  must_reset_password TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_public_id (public_id),
  UNIQUE KEY uq_users_email_normalized (email_normalized),
  KEY idx_users_role_status (role, status),
  KEY idx_users_created_at (created_at),
  CONSTRAINT fk_users_blocked_by FOREIGN KEY (blocked_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_users_failed_login CHECK (failed_login_count >= 0)
) ENGINE=InnoDB;

CREATE TABLE organizations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id CHAR(36) NOT NULL,
  name VARCHAR(190) NOT NULL,
  director_user_id BIGINT UNSIGNED NOT NULL,
  status ENUM('PENDING_CONFIRMATION','ACTIVE','BLOCKED','ARCHIVED') NOT NULL DEFAULT 'PENDING_CONFIRMATION',
  blocked_reason TEXT NULL,
  blocked_at DATETIME(3) NULL,
  blocked_by BIGINT UNSIGNED NULL,
  archived_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_organizations_public_id (public_id),
  UNIQUE KEY uq_organizations_director (director_user_id),
  KEY idx_organizations_name (name),
  KEY idx_organizations_status (status),
  CONSTRAINT fk_organizations_director FOREIGN KEY (director_user_id) REFERENCES users(id),
  CONSTRAINT fk_organizations_blocked_by FOREIGN KEY (blocked_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;


CREATE TABLE organization_employees (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  employee_status ENUM('PREACCOUNT','INVITED','ACTIVE','DEACTIVATED','DELETED') NOT NULL DEFAULT 'PREACCOUNT',
  invited_email VARCHAR(254) NULL,
  activated_at DATETIME(3) NULL,
  deactivated_at DATETIME(3) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_org_employee (organization_id, user_id),
  KEY idx_org_employees_status (organization_id, employee_status),
  CONSTRAINT fk_org_employees_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_org_employees_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_org_employees_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE organization_clients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  client_user_id BIGINT UNSIGNED NOT NULL,
  connection_status ENUM('PENDING','CONNECTED','DISCONNECTED','REJECTED') NOT NULL DEFAULT 'PENDING',
  connection_method ENUM('ORG_CODE','INVITATION','DIRECTOR_APPROVAL') NOT NULL,
  connected_at DATETIME(3) NULL,
  disconnected_at DATETIME(3) NULL,
  disconnected_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_org_client (organization_id, client_user_id),
  KEY idx_org_clients_status (organization_id, connection_status),
  KEY idx_client_orgs (client_user_id, connection_status),
  CONSTRAINT fk_org_clients_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_org_clients_user FOREIGN KEY (client_user_id) REFERENCES users(id),
  CONSTRAINT fk_org_clients_disconnected_by FOREIGN KEY (disconnected_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE organization_invitations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  email VARCHAR(254) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  invited_by BIGINT UNSIGNED NOT NULL,
  status ENUM('PENDING','ACCEPTED','REVOKED','EXPIRED') NOT NULL DEFAULT 'PENDING',
  expires_at DATETIME(3) NOT NULL,
  accepted_by BIGINT UNSIGNED NULL,
  accepted_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_org_invitation_token (token_hash),
  KEY idx_org_invitation_email (organization_id, email, status),
  CONSTRAINT fk_org_inv_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_org_inv_inviter FOREIGN KEY (invited_by) REFERENCES users(id),
  CONSTRAINT fk_org_inv_acceptor FOREIGN KEY (accepted_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE organization_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  code_hash CHAR(64) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_org_code_hash (code_hash),
  KEY idx_org_code_active (organization_id, is_active),
  CONSTRAINT fk_org_codes_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_org_codes_creator FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE organization_settings (
  organization_id BIGINT UNSIGNED NOT NULL,
  client_connection_mode ENUM('AUTO','APPROVAL') NOT NULL DEFAULT 'APPROVAL',
  client_registration_enabled TINYINT(1) NOT NULL DEFAULT 1,
  accepts_common_tickets TINYINT(1) NOT NULL DEFAULT 0,
  common_ticket_wait_minutes INT UNSIGNED NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (organization_id),
  CONSTRAINT fk_org_settings_org FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB;

-- 2. Authentication and email delivery
CREATE TABLE user_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  session_token_hash CHAR(64) NOT NULL,
  ip_address VARBINARY(16) NULL,
  user_agent VARCHAR(512) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_activity_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NULL,
  terminated_at DATETIME(3) NULL,
  active_user_id BIGINT UNSIGNED GENERATED ALWAYS AS (CASE WHEN terminated_at IS NULL THEN user_id ELSE NULL END) STORED,
  termination_reason ENUM('LOGOUT','NEW_LOGIN','PASSWORD_CHANGE','ADMIN_ACTION','ACCOUNT_BLOCKED','SYSTEM') NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_session_token_hash (session_token_hash),
  UNIQUE KEY uq_one_active_session_per_user (active_user_id),
  KEY idx_sessions_expiry (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE email_verifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  email VARCHAR(254) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_email_verification_token (token_hash),
  KEY idx_email_verification_user (user_id, created_at),
  CONSTRAINT fk_email_verifications_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE password_resets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3) NULL,
  requested_ip VARBINARY(16) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_password_reset_token (token_hash),
  KEY idx_password_reset_user (user_id, created_at),
  CONSTRAINT fk_password_resets_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE login_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email_normalized VARCHAR(254) NOT NULL,
  ip_address VARBINARY(16) NULL,
  was_successful TINYINT(1) NOT NULL DEFAULT 0,
  attempted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_login_attempt_email_time (email_normalized, attempted_at),
  KEY idx_login_attempt_ip_time (ip_address, attempted_at)
) ENGINE=InnoDB;

CREATE TABLE email_outbox (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipient_email VARCHAR(254) NOT NULL,
  template_key VARCHAR(100) NOT NULL,
  payload JSON NOT NULL,
  status ENUM('PENDING','PROCESSING','SENT','FAILED') NOT NULL DEFAULT 'PENDING',
  attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent_at DATETIME(3) NULL,
  last_error TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_email_outbox_queue (status, available_at)
) ENGINE=InnoDB;

-- 3. Tariffs, versions, subscriptions and payments
CREATE TABLE tariffs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(64) NOT NULL,
  current_version_id BIGINT UNSIGNED NULL,
  status ENUM('DRAFT','PUBLISHED','DISABLED','DELETED') NOT NULL DEFAULT 'DRAFT',
  deleted_at DATETIME(3) NULL,
  restored_at DATETIME(3) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_tariffs_code (code),
  KEY idx_tariffs_status (status),
  CONSTRAINT fk_tariffs_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE tariff_versions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tariff_id BIGINT UNSIGNED NOT NULL,
  version_number INT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  billing_period ENUM('TRIAL','MONTH','YEAR') NOT NULL,
  price DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  employee_limit INT UNSIGNED NOT NULL,
  features JSON NOT NULL,
  support_level ENUM('TRIAL','BUSINESS_HOURS','PRIORITY') NOT NULL DEFAULT 'TRIAL',
  effective_from DATETIME(3) NOT NULL,
  effective_until DATETIME(3) NULL,
  created_by BIGINT UNSIGNED NULL,
  change_reason TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_tariff_version (tariff_id, version_number),
  KEY idx_tariff_version_effective (tariff_id, effective_from, effective_until),
  CONSTRAINT fk_tariff_versions_tariff FOREIGN KEY (tariff_id) REFERENCES tariffs(id),
  CONSTRAINT fk_tariff_versions_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_tariff_price CHECK (price >= 0)
) ENGINE=InnoDB;

ALTER TABLE tariffs
  ADD CONSTRAINT fk_tariffs_current_version FOREIGN KEY (current_version_id) REFERENCES tariff_versions(id) ON DELETE SET NULL;

CREATE TABLE scheduled_tariff_changes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tariff_id BIGINT UNSIGNED NOT NULL,
  target_version_id BIGINT UNSIGNED NOT NULL,
  scheduled_at DATETIME(3) NOT NULL,
  status ENUM('SCHEDULED','EXECUTED','CANCELLED','FAILED') NOT NULL DEFAULT 'SCHEDULED',
  change_type ENUM('UPDATE','DELETE') NOT NULL DEFAULT 'UPDATE',
  created_by BIGINT UNSIGNED NOT NULL,
  cancelled_by BIGINT UNSIGNED NULL,
  executed_at DATETIME(3) NULL,
  reason TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_scheduled_tariff_changes (status, scheduled_at),
  CONSTRAINT fk_sched_tariff FOREIGN KEY (tariff_id) REFERENCES tariffs(id),
  CONSTRAINT fk_sched_version FOREIGN KEY (target_version_id) REFERENCES tariff_versions(id),
  CONSTRAINT fk_sched_creator FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_sched_canceller FOREIGN KEY (cancelled_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE subscriptions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  tariff_id BIGINT UNSIGNED NOT NULL,
  tariff_version_id BIGINT UNSIGNED NOT NULL,
  status ENUM('TRIAL','ACTIVE','PAUSED','EXPIRED','CANCELLED') NOT NULL,
  starts_at DATETIME(3) NOT NULL,
  ends_at DATETIME(3) NOT NULL,
  remaining_seconds BIGINT UNSIGNED NULL,
  trial_granted TINYINT(1) NOT NULL DEFAULT 0,
  is_current TINYINT(1) NOT NULL DEFAULT 1,
  current_organization_id BIGINT UNSIGNED GENERATED ALWAYS AS (CASE WHEN is_current = 1 THEN organization_id ELSE NULL END) STORED,
  trial_organization_id BIGINT UNSIGNED GENERATED ALWAYS AS (CASE WHEN trial_granted = 1 THEN organization_id ELSE NULL END) STORED,
  paused_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_one_current_subscription_per_org (current_organization_id),
  UNIQUE KEY uq_one_trial_per_org (trial_organization_id),
  KEY idx_subscriptions_org_current (organization_id, is_current, status),
  KEY idx_subscriptions_expiry (status, ends_at),
  KEY idx_subscriptions_tariff (tariff_id, status),
  CONSTRAINT fk_subscriptions_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_subscriptions_tariff FOREIGN KEY (tariff_id) REFERENCES tariffs(id),
  CONSTRAINT fk_subscriptions_version FOREIGN KEY (tariff_version_id) REFERENCES tariff_versions(id),
  CONSTRAINT chk_subscription_dates CHECK (ends_at > starts_at)
) ENGINE=InnoDB;

CREATE TABLE subscription_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  subscription_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NOT NULL,
  actor_user_id BIGINT UNSIGNED NULL,
  event_type ENUM('CREATED','RENEWED','EXTENDED','DATE_CORRECTED','PAUSED','RESUMED','EXPIRED','TARIFF_CHANGED','CANCELLED') NOT NULL,
  old_values JSON NULL,
  new_values JSON NULL,
  reason TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_subscription_history (subscription_id, created_at),
  KEY idx_subscription_history_org (organization_id, created_at),
  CONSTRAINT fk_sub_history_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id),
  CONSTRAINT fk_sub_history_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_sub_history_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  subscription_id BIGINT UNSIGNED NULL,
  initiated_by BIGINT UNSIGNED NOT NULL,
  provider_code VARCHAR(64) NOT NULL,
  provider_payment_id VARCHAR(190) NULL,
  idempotency_key VARCHAR(190) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  status ENUM('CREATED','PENDING','SUCCEEDED','FAILED','CANCELLED','REFUNDED','PARTIALLY_REFUNDED') NOT NULL DEFAULT 'CREATED',
  payment_url TEXT NULL,
  qr_payload TEXT NULL,
  confirmed_at DATETIME(3) NULL,
  raw_provider_data JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_idempotency (idempotency_key),
  UNIQUE KEY uq_provider_payment (provider_code, provider_payment_id),
  KEY idx_payments_org_status (organization_id, status, created_at),
  CONSTRAINT fk_payments_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_payments_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE SET NULL,
  CONSTRAINT fk_payments_initiator FOREIGN KEY (initiated_by) REFERENCES users(id),
  CONSTRAINT chk_payment_amount CHECK (amount >= 0)
) ENGINE=InnoDB;

CREATE TABLE payment_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id BIGINT UNSIGNED NOT NULL,
  provider_event_id VARCHAR(190) NULL,
  event_type VARCHAR(100) NOT NULL,
  signature_valid TINYINT(1) NOT NULL DEFAULT 0,
  payload JSON NOT NULL,
  processed_at DATETIME(3) NULL,
  processing_status ENUM('RECEIVED','PROCESSED','IGNORED','FAILED') NOT NULL DEFAULT 'RECEIVED',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_payment_provider_event (provider_event_id),
  KEY idx_payment_events_payment (payment_id, created_at),
  CONSTRAINT fk_payment_events_payment FOREIGN KEY (payment_id) REFERENCES payments(id)
) ENGINE=InnoDB;

CREATE TABLE refunds (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NOT NULL,
  requested_by BIGINT UNSIGNED NULL,
  processed_by BIGINT UNSIGNED NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'RUB',
  status ENUM('REQUESTED_EXTERNALLY','APPROVED','REJECTED','PROCESSING','SUCCEEDED','FAILED') NOT NULL,
  reason TEXT NOT NULL,
  provider_refund_id VARCHAR(190) NULL,
  processed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_refunds_org (organization_id, created_at),
  CONSTRAINT fk_refunds_payment FOREIGN KEY (payment_id) REFERENCES payments(id),
  CONSTRAINT fk_refunds_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_refunds_requester FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_refunds_processor FOREIGN KEY (processed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_refund_amount CHECK (amount > 0)
) ENGINE=InnoDB;

-- 4. Ticket categories, tickets, assignment and status history
CREATE TABLE ticket_categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_ticket_category_name (organization_id, name),
  KEY idx_ticket_categories_active (organization_id, is_active),
  CONSTRAINT fk_ticket_categories_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_ticket_categories_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE organization_categories_employees (
  category_id BIGINT UNSIGNED NOT NULL,
  organization_employee_id BIGINT UNSIGNED NOT NULL,
  is_recommended TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (category_id, organization_employee_id),
  CONSTRAINT fk_cat_emp_category FOREIGN KEY (category_id) REFERENCES ticket_categories(id),
  CONSTRAINT fk_cat_emp_employee FOREIGN KEY (organization_employee_id) REFERENCES organization_employees(id)
) ENGINE=InnoDB;

CREATE TABLE tickets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id CHAR(36) NOT NULL,
  organization_id BIGINT UNSIGNED NULL,
  client_user_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NULL,
  title VARCHAR(200) NOT NULL,
  description MEDIUMTEXT NOT NULL,
  ticket_type ENUM('ORGANIZATION','COMMON') NOT NULL DEFAULT 'ORGANIZATION',
  status VARCHAR(40) NOT NULL DEFAULT 'NEW',
  priority ENUM('LOW','NORMAL','HIGH','CRITICAL') NOT NULL DEFAULT 'NORMAL',
  desired_deadline DATETIME(3) NULL,
  current_assignee_user_id BIGINT UNSIGNED NULL,
  parent_ticket_id BIGINT UNSIGNED NULL,
  common_wait_until DATETIME(3) NULL,
  accepted_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  closed_at DATETIME(3) NULL,
  closed_reason VARCHAR(190) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_tickets_public_id (public_id),
  KEY idx_tickets_org_status (organization_id, status, created_at),
  KEY idx_tickets_client_status (client_user_id, status, created_at),
  KEY idx_tickets_assignee_status (current_assignee_user_id, status),
  KEY idx_tickets_deadline (status, desired_deadline),
  KEY idx_tickets_parent (parent_ticket_id),
  CONSTRAINT fk_tickets_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_tickets_client FOREIGN KEY (client_user_id) REFERENCES users(id),
  CONSTRAINT fk_tickets_category FOREIGN KEY (category_id) REFERENCES ticket_categories(id) ON DELETE SET NULL,
  CONSTRAINT fk_tickets_assignee FOREIGN KEY (current_assignee_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_tickets_parent FOREIGN KEY (parent_ticket_id) REFERENCES tickets(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE ticket_organization_visibility (
  ticket_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NOT NULL,
  visibility_status ENUM('ELIGIBLE','ACCEPTED','LOST','WITHDRAWN') NOT NULL DEFAULT 'ELIGIBLE',
  became_visible_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  accepted_at DATETIME(3) NULL,
  PRIMARY KEY (ticket_id, organization_id),
  KEY idx_ticket_org_visibility (organization_id, visibility_status),
  CONSTRAINT fk_ticket_visibility_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_ticket_visibility_org FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB;

CREATE TABLE ticket_assignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NOT NULL,
  assigned_user_id BIGINT UNSIGNED NULL,
  assigned_by BIGINT UNSIGNED NULL,
  assignment_type ENUM('SELF_ACCEPTED','DIRECTOR_ASSIGNED','REASSIGNED','RETURNED_TO_POOL') NOT NULL,
  status ENUM('ACTIVE','DECLINED','RELEASED','COMPLETED','SUPERSEDED') NOT NULL,
  decline_reason TEXT NULL,
  assigned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ended_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_ticket_assignments_ticket (ticket_id, assigned_at),
  KEY idx_ticket_assignments_user (assigned_user_id, status),
  CONSTRAINT fk_ticket_assignments_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_ticket_assignments_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_ticket_assignments_assignee FOREIGN KEY (assigned_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_ticket_assignments_actor FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE ticket_status_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id BIGINT UNSIGNED NOT NULL,
  old_status VARCHAR(40) NULL,
  new_status VARCHAR(40) NOT NULL,
  changed_by BIGINT UNSIGNED NULL,
  reason TEXT NULL,
  metadata JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ticket_status_history (ticket_id, created_at),
  CONSTRAINT fk_ticket_status_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_ticket_status_actor FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 5. Chat, attachments and notifications
CREATE TABLE chat_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id BIGINT UNSIGNED NOT NULL,
  started_by BIGINT UNSIGNED NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ended_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_chat_sessions_ticket (ticket_id, started_at),
  CONSTRAINT fk_chat_sessions_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_chat_sessions_starter FOREIGN KEY (started_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE chat_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id BIGINT UNSIGNED NOT NULL,
  chat_session_id BIGINT UNSIGNED NULL,
  sender_user_id BIGINT UNSIGNED NULL,
  sender_role_snapshot VARCHAR(40) NOT NULL,
  message_type ENUM('TEXT','SYSTEM','SUPPORT') NOT NULL DEFAULT 'TEXT',
  body TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  edited_at DATETIME(3) NULL,
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_chat_messages_ticket (ticket_id, id),
  KEY idx_chat_messages_session (chat_session_id, id),
  CONSTRAINT fk_chat_messages_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_chat_messages_session FOREIGN KEY (chat_session_id) REFERENCES chat_sessions(id) ON DELETE SET NULL,
  CONSTRAINT fk_chat_messages_sender FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE message_attachments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  message_id BIGINT UNSIGNED NOT NULL,
  uploaded_by BIGINT UNSIGNED NULL,
  original_filename VARCHAR(255) NOT NULL,
  storage_key VARCHAR(512) NOT NULL,
  mime_type VARCHAR(150) NOT NULL,
  file_size_bytes BIGINT UNSIGNED NOT NULL,
  checksum_sha256 CHAR(64) NULL,
  scan_status ENUM('PENDING','CLEAN','REJECTED','ERROR') NOT NULL DEFAULT 'PENDING',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_attachment_storage_key (storage_key),
  KEY idx_attachments_message (message_id),
  CONSTRAINT fk_attachments_message FOREIGN KEY (message_id) REFERENCES chat_messages(id),
  CONSTRAINT fk_attachments_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(100) NOT NULL,
  title VARCHAR(190) NOT NULL,
  body TEXT NULL,
  entity_type VARCHAR(64) NULL,
  entity_id BIGINT UNSIGNED NULL,
  payload JSON NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  read_at DATETIME(3) NULL,
  is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  deleted_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_notifications_user_unread (user_id, is_read, is_deleted, created_at),
  KEY idx_notifications_org (organization_id, created_at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_notifications_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 6. Client ratings and reputation
CREATE TABLE ticket_ratings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ticket_id BIGINT UNSIGNED NOT NULL,
  rated_client_user_id BIGINT UNSIGNED NOT NULL,
  rater_user_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NOT NULL,
  score TINYINT UNSIGNED NOT NULL,
  is_counted TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_ticket_rating_rater (ticket_id, rater_user_id),
  KEY idx_client_ratings (rated_client_user_id, is_counted),
  CONSTRAINT fk_ticket_ratings_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  CONSTRAINT fk_ticket_ratings_client FOREIGN KEY (rated_client_user_id) REFERENCES users(id),
  CONSTRAINT fk_ticket_ratings_rater FOREIGN KEY (rater_user_id) REFERENCES users(id),
  CONSTRAINT fk_ticket_ratings_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT chk_ticket_rating_score CHECK (score BETWEEN 1 AND 5)
) ENGINE=InnoDB;

CREATE TABLE ticket_rating_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rating_id BIGINT UNSIGNED NOT NULL,
  changed_by BIGINT UNSIGNED NOT NULL,
  old_score TINYINT UNSIGNED NULL,
  new_score TINYINT UNSIGNED NOT NULL,
  changed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_rating_history (rating_id, changed_at),
  CONSTRAINT fk_rating_history_rating FOREIGN KEY (rating_id) REFERENCES ticket_ratings(id),
  CONSTRAINT fk_rating_history_actor FOREIGN KEY (changed_by) REFERENCES users(id),
  CONSTRAINT chk_rating_history_score CHECK (new_score BETWEEN 1 AND 5 AND (old_score IS NULL OR old_score BETWEEN 1 AND 5))
) ENGINE=InnoDB;

-- 7. Platform support conversations
CREATE TABLE support_conversations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id CHAR(36) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  current_support_user_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_support_conversation_public (public_id),
  KEY idx_support_conversation_owner (current_support_user_id, updated_at),
  CONSTRAINT fk_support_conversation_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_support_conversation_support FOREIGN KEY (current_support_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE support_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  conversation_id BIGINT UNSIGNED NOT NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ended_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_support_sessions_conversation (conversation_id, started_at),
  CONSTRAINT fk_support_sessions_conversation FOREIGN KEY (conversation_id) REFERENCES support_conversations(id)
) ENGINE=InnoDB;

CREATE TABLE support_assignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  conversation_id BIGINT UNSIGNED NOT NULL,
  support_user_id BIGINT UNSIGNED NOT NULL,
  assigned_by BIGINT UNSIGNED NULL,
  assignment_status ENUM('ACTIVE','HANDED_OFF','RELEASED') NOT NULL DEFAULT 'ACTIVE',
  assigned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ended_at DATETIME(3) NULL,
  handoff_reason TEXT NULL,
  PRIMARY KEY (id),
  KEY idx_support_assignments_conversation (conversation_id, assigned_at),
  KEY idx_support_assignments_user (support_user_id, assignment_status),
  CONSTRAINT fk_support_assignments_conversation FOREIGN KEY (conversation_id) REFERENCES support_conversations(id),
  CONSTRAINT fk_support_assignments_user FOREIGN KEY (support_user_id) REFERENCES users(id),
  CONSTRAINT fk_support_assignments_actor FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE support_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  conversation_id BIGINT UNSIGNED NOT NULL,
  support_session_id BIGINT UNSIGNED NULL,
  sender_user_id BIGINT UNSIGNED NULL,
  sender_role_snapshot VARCHAR(40) NOT NULL,
  body TEXT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_support_messages_conversation (conversation_id, id),
  CONSTRAINT fk_support_messages_conversation FOREIGN KEY (conversation_id) REFERENCES support_conversations(id),
  CONSTRAINT fk_support_messages_session FOREIGN KEY (support_session_id) REFERENCES support_sessions(id) ON DELETE SET NULL,
  CONSTRAINT fk_support_messages_sender FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE support_message_reads (
  message_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  read_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (message_id, user_id),
  CONSTRAINT fk_support_reads_message FOREIGN KEY (message_id) REFERENCES support_messages(id),
  CONSTRAINT fk_support_reads_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

-- 8. Platform-level pause and temporary organization capabilities
CREATE TABLE subscription_pauses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  pause_scope ENUM('GLOBAL','SELECTED_ORGANIZATIONS') NOT NULL,
  reason TEXT NOT NULL,
  status ENUM('ACTIVE','RESUMED') NOT NULL DEFAULT 'ACTIVE',
  started_by BIGINT UNSIGNED NOT NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resumed_by BIGINT UNSIGNED NULL,
  resumed_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY idx_subscription_pauses_status (status, started_at),
  CONSTRAINT fk_subscription_pauses_starter FOREIGN KEY (started_by) REFERENCES users(id),
  CONSTRAINT fk_subscription_pauses_resumer FOREIGN KEY (resumed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE subscription_pause_organizations (
  pause_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NOT NULL,
  subscription_id BIGINT UNSIGNED NULL,
  saved_remaining_seconds BIGINT UNSIGNED NULL,
  PRIMARY KEY (pause_id, organization_id),
  CONSTRAINT fk_pause_org_pause FOREIGN KEY (pause_id) REFERENCES subscription_pauses(id),
  CONSTRAINT fk_pause_org_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_pause_org_subscription FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE temporary_capabilities (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  capability_key VARCHAR(120) NOT NULL,
  capability_value JSON NOT NULL,
  reason TEXT NOT NULL,
  starts_at DATETIME(3) NOT NULL,
  ends_at DATETIME(3) NOT NULL,
  status ENUM('SCHEDULED','ACTIVE','EXPIRED','REVOKED') NOT NULL DEFAULT 'SCHEDULED',
  granted_by BIGINT UNSIGNED NOT NULL,
  revoked_by BIGINT UNSIGNED NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_temp_cap_org_status (organization_id, status, ends_at),
  CONSTRAINT fk_temp_cap_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_temp_cap_granter FOREIGN KEY (granted_by) REFERENCES users(id),
  CONSTRAINT fk_temp_cap_revoker FOREIGN KEY (revoked_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_temp_cap_dates CHECK (ends_at > starts_at)
) ENGINE=InnoDB;

-- 9. Archive history and export jobs
CREATE TABLE organization_archive_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  action ENUM('ARCHIVED','RESTORED') NOT NULL,
  reason TEXT NOT NULL,
  performed_by BIGINT UNSIGNED NOT NULL,
  performed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  subscription_remaining_seconds BIGINT UNSIGNED NULL,
  tariff_version_id BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_org_archive_history (organization_id, performed_at),
  CONSTRAINT fk_archive_history_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_archive_history_actor FOREIGN KEY (performed_by) REFERENCES users(id),
  CONSTRAINT fk_archive_history_tariff_version FOREIGN KEY (tariff_version_id) REFERENCES tariff_versions(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE organization_archive_snapshots (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  organization_id BIGINT UNSIGNED NOT NULL,
  archive_history_id BIGINT UNSIGNED NOT NULL,
  snapshot_data JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_archive_snapshot_history (archive_history_id),
  CONSTRAINT fk_archive_snapshot_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_archive_snapshot_history FOREIGN KEY (archive_history_id) REFERENCES organization_archive_history(id)
) ENGINE=InnoDB;

CREATE TABLE export_jobs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id CHAR(36) NOT NULL,
  organization_id BIGINT UNSIGNED NOT NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  status ENUM('QUEUED','RUNNING','COMPLETED','ERROR','CANCELLED') NOT NULL DEFAULT 'QUEUED',
  formats JSON NOT NULL,
  data_scope JSON NOT NULL,
  progress_percent TINYINT UNSIGNED NOT NULL DEFAULT 0,
  error_public_message VARCHAR(500) NULL,
  error_code VARCHAR(100) NULL,
  technical_error_ref VARCHAR(190) NULL,
  started_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  cancelled_at DATETIME(3) NULL,
  files_expires_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_export_public_id (public_id),
  KEY idx_export_jobs_status (status, created_at),
  KEY idx_export_jobs_org (organization_id, created_at),
  CONSTRAINT fk_export_jobs_org FOREIGN KEY (organization_id) REFERENCES organizations(id),
  CONSTRAINT fk_export_jobs_requester FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT chk_export_progress CHECK (progress_percent <= 100)
) ENGINE=InnoDB;

CREATE TABLE export_files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  export_job_id BIGINT UNSIGNED NOT NULL,
  file_type ENUM('CSV','XLSX','ZIP') NOT NULL,
  filename VARCHAR(255) NOT NULL,
  storage_key VARCHAR(512) NOT NULL,
  file_size_bytes BIGINT UNSIGNED NOT NULL,
  checksum_sha256 CHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_export_file_storage (storage_key),
  KEY idx_export_files_job (export_job_id),
  CONSTRAINT fk_export_files_job FOREIGN KEY (export_job_id) REFERENCES export_jobs(id)
) ENGINE=InnoDB;

-- 10. Platform settings and audit logs
CREATE TABLE platform_settings (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  setting_group VARCHAR(64) NOT NULL,
  setting_key VARCHAR(120) NOT NULL,
  setting_value JSON NOT NULL,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_platform_setting (setting_group, setting_key),
  CONSTRAINT fk_platform_settings_actor FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_user_id BIGINT UNSIGNED NULL,
  actor_role_snapshot VARCHAR(40) NULL,
  organization_id BIGINT UNSIGNED NULL,
  action_key VARCHAR(120) NOT NULL,
  entity_type VARCHAR(80) NOT NULL,
  entity_id BIGINT UNSIGNED NULL,
  old_values JSON NULL,
  new_values JSON NULL,
  reason TEXT NULL,
  result ENUM('SUCCESS','FAILURE','CANCELLED') NOT NULL DEFAULT 'SUCCESS',
  ip_address VARBINARY(16) NULL,
  user_agent VARCHAR(512) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_audit_actor_time (actor_user_id, created_at),
  KEY idx_audit_org_time (organization_id, created_at),
  KEY idx_audit_entity (entity_type, entity_id, created_at),
  KEY idx_audit_action_time (action_key, created_at),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE sensitive_access_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_user_id BIGINT UNSIGNED NOT NULL,
  organization_id BIGINT UNSIGNED NULL,
  target_user_id BIGINT UNSIGNED NULL,
  entity_type VARCHAR(80) NOT NULL,
  entity_id BIGINT UNSIGNED NULL,
  access_action ENUM('VIEW','DOWNLOAD','SEARCH','JOIN_CHAT') NOT NULL,
  reason TEXT NULL,
  ip_address VARBINARY(16) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_sensitive_actor_time (actor_user_id, created_at),
  KEY idx_sensitive_target (target_user_id, created_at),
  KEY idx_sensitive_org_time (organization_id, created_at),
  CONSTRAINT fk_sensitive_actor FOREIGN KEY (actor_user_id) REFERENCES users(id),
  CONSTRAINT fk_sensitive_org FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
  CONSTRAINT fk_sensitive_target FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Helpful initial settings. Adjust through controlled migrations/admin UI later.
INSERT INTO platform_settings (setting_group, setting_key, setting_value) VALUES
('security', 'minimum_password_length', JSON_OBJECT('value', 10)),
('security', 'failed_login_limit', JSON_OBJECT('value', 5)),
('security', 'failed_login_lock_minutes', JSON_OBJECT('value', 15)),
('security', 'single_active_session', JSON_OBJECT('value', TRUE)),
('files', 'max_file_size_bytes', JSON_OBJECT('value', 10485760)),
('files', 'allowed_mime_types', JSON_ARRAY('image/jpeg','image/png','application/pdf','text/plain')),
('general', 'platform_name', JSON_OBJECT('value', 'InSource'));

-- IMPORTANT IMPLEMENTATION NOTES:
-- 1. Generated nullable unique columns enforce one current subscription and one trial per org.
-- 2. Generated nullable unique column enforces at most one active session per user while retaining history.
-- 3. Ticket statuses are VARCHAR(40) deliberately, because the final state machine is not yet approved.
-- 4. Rating eligibility and aggregate reputation are enforced/calculated in application logic.
-- 5. Cross-table rules (one active global export, role/org membership, atomic common-ticket
--    acceptance, pause/resume time accounting) require transactions and locks.
-- 6. Do not expose raw provider payloads, password reset tokens, session hashes or private storage keys.
