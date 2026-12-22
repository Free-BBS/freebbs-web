-- NULL preserves the original login path for legacy accounts, including temp accounts.
-- Role and administrative privileges remain independent of registration identity.
SET @identity_ddl = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
         AND table_name = 'users' AND column_name = 'identity_type'),
  'SELECT 1',
  'ALTER TABLE users ADD COLUMN identity_type ENUM(''student'',''external'',''teacher'',''alumni'') NULL'
);
PREPARE identity_stmt FROM @identity_ddl;
EXECUTE identity_stmt;
DEALLOCATE PREPARE identity_stmt;
