CREATE TABLE category_templates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id CHAR(36) NOT NULL,
  name VARCHAR(120) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_category_template_id (public_id),
  UNIQUE KEY uq_category_template_name (name)
) ENGINE=InnoDB;

ALTER TABLE platform_settings ADD COLUMN revision INT UNSIGNED NOT NULL DEFAULT 1;
