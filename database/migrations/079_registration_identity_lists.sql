-- Extend the existing list in place. No user or claim is removed.
SET @missing_list_columns = (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'registration_whitelist'
    AND column_name = 'identity_type'
) = 0;
SET @list_ddl = IF(@missing_list_columns, '
  ALTER TABLE registration_whitelist
    ADD COLUMN identity_type ENUM(''student'',''external'',''teacher'',''alumni'') NOT NULL DEFAULT ''student'',
    ADD COLUMN entry_year CHAR(4) CHARACTER SET ascii NULL,
    ADD COLUMN education_level VARCHAR(20) CHARACTER SET ascii NULL,
    ADD COLUMN department VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    ADD COLUMN teacher_type VARCHAR(20) CHARACTER SET ascii NULL,
    ADD COLUMN status ENUM(''incomplete'',''pending'',''active'',''disabled'') NOT NULL DEFAULT ''pending'',
    ADD COLUMN source ENUM(''legacy'',''admin'',''application'') NOT NULL DEFAULT ''legacy'',
    ADD COLUMN reviewed_by BIGINT UNSIGNED NULL,
    ADD COLUMN reviewed_at DATETIME NULL,
    ADD COLUMN revision INT UNSIGNED NOT NULL DEFAULT 1,
    ADD INDEX idx_whitelist_list_status (identity_type,status,claimed_user_id),
    ADD INDEX idx_whitelist_grade (identity_type,entry_year,student_id),
    ADD INDEX idx_whitelist_student_id (student_id),
    ADD INDEX idx_whitelist_email (email(128))', 'SELECT 1');
PREPARE list_ddl FROM @list_ddl;
EXECUTE list_ddl;
DEALLOCATE PREPARE list_ddl;

-- A former partial match is not evidence of a new user's identity.
-- Match legacy users only by a complete and exact student identity.
UPDATE registration_whitelist w
JOIN users u ON u.student_id = w.student_id AND u.email = w.email
  AND BINARY TRIM(u.full_name) = BINARY w.full_name
  AND BINARY LOWER(TRIM(u.email)) = BINARY w.email
SET w.claimed_user_id = u.id, w.claimed_at = CURRENT_TIMESTAMP
WHERE w.identity_type = 'student' AND w.source = 'legacy' AND w.revision = 1 AND w.status = 'pending'
  AND w.claimed_user_id IS NULL AND w.active = 1
  AND w.student_id REGEXP '^20[0-9]{8}$' AND w.full_name <> '' AND w.email <> '';

UPDATE registration_whitelist
SET status = CASE
  WHEN active = 0 THEN 'disabled'
  WHEN COALESCE(TRIM(student_id),'') = '' OR COALESCE(TRIM(full_name),'') = ''
    OR COALESCE(TRIM(email),'') = '' THEN 'incomplete'
  WHEN claimed_user_id IS NOT NULL THEN 'active'
  ELSE 'pending' END,
  active = IF(status = 'active', 1, 0),
  revision = 2
WHERE identity_type = 'student' AND source = 'legacy' AND revision = 1 AND status = 'pending';

-- Only an administrator may supply the teaching/management category.
-- Keep original requests, claims, and disabled entries. Any unreviewed
-- self-submitted category must be re-entered by the responsible administrator.
UPDATE registration_whitelist
SET teacher_type = NULL, status = 'incomplete', active = 0, revision = revision + 1
WHERE identity_type = 'teacher' AND source = 'application' AND status = 'pending'
  AND revision = 1 AND claimed_user_id IS NULL AND reviewed_by IS NULL;

UPDATE registration_whitelist
SET status = 'incomplete', active = 0, revision = revision + 1
WHERE identity_type = 'teacher' AND status IN ('active','pending') AND claimed_user_id IS NULL
  AND (COALESCE(TRIM(full_name),'') = '' OR COALESCE(TRIM(department),'') = ''
    OR COALESCE(TRIM(email),'') = '' OR COALESCE(teacher_type,'') NOT IN ('management','teaching','other'));
