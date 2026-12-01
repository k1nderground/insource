-- Keep the agreed notification table and all historical rows.
ALTER TABLE notifications ADD COLUMN public_id CHAR(36) NULL, ADD COLUMN source_event_id CHAR(36) NULL;
UPDATE notifications SET public_id=UUID();
ALTER TABLE notifications MODIFY COLUMN public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_notifications_public(public_id), ADD UNIQUE KEY uq_notifications_event_user_type(source_event_id,user_id,event_type), ADD KEY idx_notifications_list(user_id,is_deleted,created_at,id), ADD KEY idx_notifications_count(user_id,is_deleted,is_read);
CREATE TABLE notification_outbox (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 public_id CHAR(36) NOT NULL,
 event_key VARCHAR(190) NOT NULL,
 payload JSON NOT NULL,
 status ENUM('PENDING','DELIVERED','DEAD') NOT NULL DEFAULT 'PENDING',
 attempts INT UNSIGNED NOT NULL DEFAULT 0,
 available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 delivered_at DATETIME(3) NULL,
 last_error_code VARCHAR(64) NULL,
 UNIQUE KEY uq_notification_outbox_public(public_id),
 UNIQUE KEY uq_notification_outbox_key(event_key),
 KEY idx_notification_outbox_pending(status,available_at,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
