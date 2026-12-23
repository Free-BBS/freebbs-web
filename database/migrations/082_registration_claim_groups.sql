-- Retain every consumed registration place for audit. A merged row cannot be
-- edited or offered for a second signup. The app reconciles claims under lock.
SET @merge_ddl = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
         AND table_name = 'registration_whitelist' AND column_name = 'merged_into_id'),
  'SELECT 1',
  'ALTER TABLE registration_whitelist
     ADD COLUMN merged_into_id BIGINT UNSIGNED NULL,
     ADD INDEX idx_whitelist_owner (claimed_user_id,identity_type,merged_into_id)'
);
PREPARE merge_stmt FROM @merge_ddl;
EXECUTE merge_stmt;
DEALLOCATE PREPARE merge_stmt;

-- Only an explicitly grouped alumni import links distinct enrollments.
SET @alumni_ddl = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
         AND table_name = 'registration_whitelist' AND column_name = 'alumni_group_id'),
  'SELECT 1',
  'ALTER TABLE registration_whitelist
     ADD COLUMN alumni_group_id BIGINT UNSIGNED NULL,
     ADD INDEX idx_whitelist_alumni_group (alumni_group_id)'
);
PREPARE merge_stmt FROM @alumni_ddl;
EXECUTE merge_stmt;
DEALLOCATE PREPARE merge_stmt;
