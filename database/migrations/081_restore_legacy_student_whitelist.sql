-- Only 079's untouched, formerly enabled student rows can regain eligibility.
-- Keep their original evidence and never fill a missing field during migration.
UPDATE registration_whitelist w
LEFT JOIN users student_owner ON student_owner.student_id = NULLIF(TRIM(w.student_id), '')
LEFT JOIN users email_owner ON LOWER(TRIM(email_owner.email)) = NULLIF(TRIM(w.email), '')
-- Only a shared number or email can indicate a conflict. Overlapping legacy
-- entries can coexist if every field supplied on both sides agrees.
LEFT JOIN registration_whitelist other
  ON other.id <> w.id
  AND (other.student_id = NULLIF(TRIM(w.student_id), '') OR other.email = NULLIF(TRIM(w.email), ''))
  AND (other.claimed_user_id IS NOT NULL OR (
    other.status <> 'disabled' AND (other.source <> 'application' OR other.status = 'active')
    AND (other.identity_type <> 'student' OR other.source <> 'legacy'
      OR other.reviewed_by IS NOT NULL OR other.reviewed_at IS NOT NULL
      OR (other.revision <> 2 AND other.status <> 'active')
      OR NULLIF(TRIM(other.student_id), '') <> NULLIF(TRIM(w.student_id), '')
      OR NULLIF(TRIM(other.full_name), '') <> NULLIF(TRIM(w.full_name), '')
      OR NULLIF(TRIM(other.email), '') <> NULLIF(TRIM(w.email), ''))
  ))
SET w.status = 'active', w.active = 1, w.revision = w.revision + 1
WHERE w.identity_type = 'student' AND w.source = 'legacy' AND w.revision = 2
  AND w.status IN ('pending', 'incomplete') AND w.active = 0
  AND w.claimed_user_id IS NULL AND w.claimed_at IS NULL
  AND w.reviewed_by IS NULL AND w.reviewed_at IS NULL
  AND (NULLIF(TRIM(w.student_id), '') IS NOT NULL OR w.full_name REGEXP '[^[:space:]]'
    OR NULLIF(TRIM(w.email), '') IS NOT NULL)
  AND (NULLIF(TRIM(w.student_id), '') IS NULL OR w.student_id REGEXP '^20[0-9]{8}$')
  AND (NULLIF(TRIM(w.email), '') IS NULL OR (CHAR_LENGTH(w.email) <= 128 AND w.email = LOWER(w.email)
    AND w.email REGEXP '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'))
  AND student_owner.id IS NULL AND email_owner.id IS NULL
  AND other.id IS NULL;
