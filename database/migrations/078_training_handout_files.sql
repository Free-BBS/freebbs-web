CREATE TABLE IF NOT EXISTS training_handout_files (
    material_id BIGINT PRIMARY KEY,
    file_key CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
    byte_size INT UNSIGNED NOT NULL,
    sha256 BINARY(32) NOT NULL,
    FOREIGN KEY (material_id) REFERENCES training_materials (id) ON DELETE CASCADE
) ENGINE=InnoDB;
