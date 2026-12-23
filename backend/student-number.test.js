const assert = require('node:assert/strict');
const test = require('node:test');
const { studentMetadata, studentNumberInfo, studentNumberLevels } = require('./student-number');
const { certificationSuggestion } = require('./user-certifications');

test('each enrollment uses the first four digits for year and digits five and six for stage', () => {
  assert.ok(Object.isFrozen(studentNumberLevels));
  for (const [studentId, entryYear, educationLevel] of [
    ['2023010001', '2023', 'undergraduate'],
    ['2027210001', '2027', 'master'],
    [2030310001, '2030', 'doctor'],
    ['2024420131', '2024', ''],
  ]) {
    assert.deepEqual(studentNumberInfo(studentId), {
      entryYear,
      educationLevel,
      international: false,
    });
  }
});

test('international enrollment is independent of education level and grants no certification', () => {
  const studentId = '2024080001';
  assert.deepEqual(studentNumberInfo(studentId), {
    entryYear: '2024',
    educationLevel: '',
    international: true,
  });
  assert.deepEqual(studentMetadata({ studentId, educationLevel: 'doctor' }), {
    entryYear: '2024',
    educationLevel: 'doctor',
    international: true,
  });
  assert.equal(certificationSuggestion(studentId), null);
  for (const code of ['99', '96', '66']) {
    const teacherId = `2024${code}0001`;
    assert.equal(studentNumberInfo(teacherId).educationLevel, '');
    assert.equal(certificationSuggestion(teacherId).type, 'teacher');
  }
});

test('missing or malformed numbers produce no inferred metadata', () => {
  const empty = { entryYear: '', educationLevel: '', international: false };
  for (const value of [
    undefined,
    null,
    '',
    '1999010001',
    '202401001',
    '20240100010',
    '20240100a1',
    ['2024010001'],
  ]) {
    assert.deepEqual(studentNumberInfo(value), empty);
  }
  assert.deepEqual(studentMetadata(), empty);
});

test('explicit fields win independently and metadata lookup leaves its input unchanged', () => {
  const record = Object.freeze({
    studentId: '2024010001',
    entryYear: 2023,
    educationLevel: 'master',
  });
  const expected = { entryYear: '2023', educationLevel: 'master', international: false };
  assert.deepEqual(studentMetadata(record), expected);
  assert.deepEqual(studentMetadata(record), expected);
  assert.deepEqual(studentMetadata({ ...record, entryYear: null }), {
    ...expected,
    entryYear: '2024',
  });
  assert.deepEqual(studentMetadata({ ...record, educationLevel: ' ' }), {
    ...expected,
    educationLevel: 'undergraduate',
  });
  assert.deepEqual(studentMetadata({ ...record, studentId: '' }), expected);
});
