-- Explicit local course-project simulation; never a bank settlement.
CREATE TABLE payment_simulations (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  order_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_minor BIGINT UNSIGNED NOT NULL,
  status ENUM('PENDING','SUCCEEDED','CANCELLED') NOT NULL DEFAULT 'PENDING',
  expires_at DATETIME(3) NOT NULL,
  confirmed_at DATETIME(3) NULL,
  PRIMARY KEY(id),
  UNIQUE KEY uq_simulation_order(order_id),
  CONSTRAINT fk_simulation_order FOREIGN KEY(order_id) REFERENCES payment_orders(id)
) ENGINE=InnoDB;
