CREATE TABLE IF NOT EXISTS teacher_observers (
  user_id BIGINT PRIMARY KEY,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  pending_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
  expires_at DATETIME NULL,
  activated_at DATETIME NULL,
  display_name VARCHAR(32) NOT NULL DEFAULT '',
  education VARCHAR(600) NOT NULL DEFAULT '',
  publish_education TINYINT(1) NOT NULL DEFAULT 0,
  changed_by BIGINT NULL,
  changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_teacher_observer_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
