CREATE TABLE user_avatars (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  jpeg BLOB NOT NULL,
  CONSTRAINT fk_user_avatars_user FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;
