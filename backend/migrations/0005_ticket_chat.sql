-- Additive migration; preserve every existing message and attachment.
ALTER TABLE chat_messages ADD COLUMN public_id CHAR(36) NULL, ADD COLUMN client_message_id CHAR(36) NULL, ADD COLUMN request_digest CHAR(64) NULL, ADD COLUMN sender_name_snapshot VARCHAR(220) NULL;
UPDATE chat_messages m LEFT JOIN users u ON u.id=m.sender_user_id SET m.public_id=UUID(),m.sender_name_snapshot=COALESCE(NULLIF(TRIM(CONCAT_WS(' ',u.first_name,u.last_name)),''),'Пользователь');
ALTER TABLE chat_messages MODIFY COLUMN public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_chat_public (public_id), ADD UNIQUE KEY uq_chat_idempotency (ticket_id,sender_user_id,client_message_id);
ALTER TABLE message_attachments ADD COLUMN public_id CHAR(36) NULL;
UPDATE message_attachments SET public_id=UUID();
ALTER TABLE message_attachments MODIFY COLUMN public_id CHAR(36) NOT NULL, ADD UNIQUE KEY uq_attachment_public (public_id);
ALTER TABLE chat_messages ADD COLUMN sender_public_id_snapshot CHAR(36) NULL;
UPDATE chat_messages m JOIN users u ON u.id=m.sender_user_id SET m.sender_public_id_snapshot=u.public_id;
-- Closing a ticket ends support participation even if it is immediately reopened.
ALTER TABLE tickets ADD COLUMN chat_access_epoch INT UNSIGNED NOT NULL DEFAULT 0;
CREATE TABLE ticket_chat_support_requests (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
 public_id CHAR(36) NOT NULL,
 ticket_id BIGINT UNSIGNED NOT NULL,
 access_epoch INT UNSIGNED NOT NULL,
 requested_by BIGINT UNSIGNED NULL,
 support_user_id BIGINT UNSIGNED NULL,
 requested_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 joined_at DATETIME(3) NULL,
 UNIQUE KEY uq_chat_support_public(public_id),
 UNIQUE KEY uq_chat_support_cycle(ticket_id,access_epoch),
 CONSTRAINT fk_chat_support_ticket FOREIGN KEY(ticket_id) REFERENCES tickets(id),
 CONSTRAINT fk_chat_support_requester FOREIGN KEY(requested_by) REFERENCES users(id) ON DELETE SET NULL,
 CONSTRAINT fk_chat_support_user FOREIGN KEY(support_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
