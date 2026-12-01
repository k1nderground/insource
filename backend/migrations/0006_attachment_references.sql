-- Immutable file bytes may be referenced by copied client attachments after a ticket move.
-- Download authorization remains scoped to each message/ticket, never to storage_key.
ALTER TABLE message_attachments DROP INDEX uq_attachment_storage_key, ADD KEY idx_attachment_storage_key(storage_key);
