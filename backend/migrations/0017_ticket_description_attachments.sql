CREATE TABLE ticket_description_attachments (
  ticket_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  mime_type ENUM('image/png','image/jpeg','image/webp') NOT NULL,
  image_bytes MEDIUMBLOB NOT NULL,
  CONSTRAINT fk_ticket_description_attachment FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE
) ENGINE=InnoDB;
