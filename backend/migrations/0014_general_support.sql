-- General support uses existing conversations/messages. Login boundaries are server-owned.
ALTER TABLE support_conversations ADD UNIQUE KEY uq_support_user (user_id);
ALTER TABLE support_sessions
  ADD COLUMN auth_session_id BIGINT UNSIGNED NULL,
  ADD UNIQUE KEY uq_support_login (conversation_id, auth_session_id),
  ADD CONSTRAINT fk_support_login FOREIGN KEY (auth_session_id) REFERENCES user_sessions(id) ON DELETE SET NULL;
ALTER TABLE support_messages
  ADD COLUMN client_message_id CHAR(36) NULL,
  ADD COLUMN sender_name_snapshot VARCHAR(201) NULL,
  ADD COLUMN sender_public_id_snapshot CHAR(36) NULL,
  ADD UNIQUE KEY uq_support_message_retry (conversation_id, sender_user_id, client_message_id);
