-- Preserve existing tickets/history; version protects edits against stale clients.
ALTER TABLE tickets ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1, ADD KEY idx_tickets_common_wait (organization_id, ticket_type, common_wait_until);
-- Only one current assignment per ticket, including common tickets accepted concurrently.
ALTER TABLE ticket_assignments ADD COLUMN active_ticket_id BIGINT UNSIGNED GENERATED ALWAYS AS (CASE WHEN status='ACTIVE' THEN ticket_id ELSE NULL END) STORED, ADD UNIQUE KEY uq_ticket_active_assignment (active_ticket_id);
