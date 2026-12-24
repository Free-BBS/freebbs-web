const studentNumberLevels = Object.freeze({ '01': 'undergraduate', 21: 'master', 31: 'doctor' });

function field(value) {
  return typeof value === 'string' || Number.isSafeInteger(value) ? String(value).trim() : '';
}

// A number describes one enrollment. It does not identify a person across enrollments.
function studentNumberInfo(value) {
  const number = field(value);
  if (!/^20\d{8}$/.test(number)) {
    return { entryYear: '', educationLevel: '', international: false };
  }
  const code = number.slice(4, 6);
  return {
    entryYear: number.slice(0, 4),
    educationLevel: studentNumberLevels[code] || '',
    international: code === '08',
  };
}

function studentMetadata({ studentId, entryYear, educationLevel } = {}) {
  const inferred = studentNumberInfo(studentId);
  return {
    entryYear: field(entryYear) || inferred.entryYear,
    educationLevel: field(educationLevel) || inferred.educationLevel,
    international: inferred.international,
  };
}

module.exports = { studentNumberInfo, studentMetadata, studentNumberLevels };
