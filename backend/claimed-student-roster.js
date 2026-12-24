// A claim proves the account link. Each student number identifies one enrollment.
const {
  fingerprintIdentity,
  isStudent,
  RegistrationWhitelistError,
  validateStoredIdentity,
} = require('./registration-whitelist-identity');
const { studentMetadata } = require('./student-number');

const text = (value) => String(value ?? '').trim();
const email = (value) => text(value).toLowerCase();

// Empty evidence can be supplied by another source. Disagreement is never a tie-break.
function agreed(values) {
  const present = new Set(values.filter(Boolean));
  return present.size > 1 ? null : [...present][0] || '';
}

function eligible(row) {
  if (!isStudent(row.identity_type) || row.claimed_user_id == null || row.merged_into_id != null)
    return false;
  if (row.status === 'active') return Number(row.active) === 1;
  return (
    row.source === 'legacy' &&
    row.status === 'incomplete' &&
    row.reviewed_at == null &&
    row.reviewed_by == null
  );
}

function enrollment(rows) {
  const [first] = rows;
  const studentId = text(first.student_id) || text(first.user_student_id);
  const fullName = agreed(rows.flatMap((row) => [text(row.full_name), text(row.user_full_name)]));
  const rosterEmail = agreed(rows.map((row) => email(row.email)));
  // A previous stage can have a different recorded mailbox. Do not replace it
  // when a later enrollment becomes the account's current number.
  const current = rows.some((row) => text(row.user_student_id) === studentId);
  const accountEmail = agreed(rows.map((row) => email(row.user_email)));
  const entryYear = agreed(rows.map((row) => text(row.entry_year)));
  const educationLevel = agreed(rows.map((row) => text(row.education_level)));
  const department = agreed(rows.map((row) => text(row.department)));
  if ([fullName, rosterEmail, accountEmail, entryYear, educationLevel, department].includes(null))
    return null;
  if (current && rosterEmail && accountEmail && rosterEmail !== accountEmail) return null;
  try {
    return validateStoredIdentity({
      identityType: first.identity_type,
      studentId,
      fullName,
      email: rosterEmail || accountEmail,
      department,
      ...studentMetadata({ studentId, entryYear, educationLevel }),
    });
  } catch (error) {
    if (error instanceof RegistrationWhitelistError) return null;
    throw error;
  }
}

function planEnrollment(rows) {
  const identity = enrollment(rows);
  if (!identity) return [];
  const canonical = fingerprintIdentity(identity);
  // Keep the existing complete record, preferably with its original unique key.
  const rank = (row) =>
    Number(row.fingerprint === canonical) * 4 +
    Number(Boolean(row.student_id && row.full_name && row.email)) * 2 +
    Number(row.status === 'active');
  const [primary] = rows.toSorted((a, b) => rank(b) - rank(a) || a.id - b.id);
  const { studentId, fullName, email: address, entryYear, educationLevel, department } = identity;
  return rows.flatMap((row) => {
    const mergedIntoId = row.id === primary.id ? null : primary.id;
    if (
      mergedIntoId == null &&
      row.status === 'active' &&
      studentId === row.student_id &&
      fullName === row.full_name &&
      address === row.email &&
      department === (row.department || '') &&
      entryYear === (row.entry_year || '') &&
      educationLevel === (row.education_level || '')
    )
      return [];
    return [
      {
        id: row.id,
        revision: row.revision,
        studentId,
        fullName,
        email: address,
        department,
        entryYear,
        educationLevel,
        mergedIntoId,
        status: 'active',
        active: 1,
      },
    ];
  });
}

function planClaimedStudents(rows) {
  const numbered = Map.groupBy(
    rows.filter(eligible),
    (row) => text(row.student_id) || text(row.user_student_id),
  );
  return [...numbered.values()].flatMap((group) => {
    if (!agreed(group.map((row) => text(row.claimed_user_id)))) return [];
    const lists = Map.groupBy(group, (row) => row.identity_type);
    return [...lists.values()].flatMap(planEnrollment);
  });
}

module.exports = { planClaimedStudents };
