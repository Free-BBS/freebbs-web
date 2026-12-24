const { hash } = require('node:crypto');

class RegistrationWhitelistError extends Error {
  constructor(message, { status = 400, code = 'whitelist_invalid', errors = [] } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.errors = errors;
  }
}

const types = Object.freeze({
  student: '本系学生',
  external: '外系学生',
  teacher: '教师',
  alumni: '系友',
});
const levels = Object.freeze({ undergraduate: '本科生', master: '硕士生', doctor: '博士生' });
const staff = Object.freeze({ management: '本系管理', teaching: '本系教学', other: '其他系教师' });
const required = Object.freeze({
  student: Object.freeze(['fullName', 'studentId', 'email']),
  external: Object.freeze(['fullName', 'studentId', 'email', 'department']),
  teacher: Object.freeze(['fullName', 'department', 'teacherType', 'email']),
  alumni: Object.freeze(['fullName', 'educationLevel', 'entryYear']),
});
const labels = Object.freeze({
  fullName: '姓名',
  studentId: '学号',
  email: '邮箱',
  entryYear: '入学年份',
  educationLevel: '培养阶段',
  department: '所属院系',
  teacherType: '教师类别',
});

function fieldLabel(type, key) {
  if (type === 'alumni' && key === 'email') return '联系邮箱';
  return type === 'external' && key === 'department' ? '就读院系' : labels[key];
}

function listType(value = 'student') {
  if (typeof value !== 'string' || !Object.hasOwn(types, value))
    throw new RegistrationWhitelistError('请选择有效的白名单类别');
  return value;
}

function isStudent(type) {
  return type === 'student' || type === 'external';
}

function normalizeIdentity(identity = {}, { includeContact = false } = {}) {
  const identityType = listType(identity.identityType);
  function read(key) {
    const value = identity[key] ?? '';
    if (typeof value !== 'string' && !Number.isSafeInteger(value))
      throw new RegistrationWhitelistError(`${fieldLabel(identityType, key)}格式不正确`);
    return String(value).trim();
  }
  return Object.freeze({
    identityType,
    fullName: read('fullName'),
    studentId: isStudent(identityType) ? read('studentId') : '',
    email: identityType === 'alumni' && !includeContact ? '' : read('email').toLowerCase(),
    department: identityType === 'alumni' ? '' : read('department'),
    teacherType: identityType === 'teacher' ? read('teacherType') : '',
    educationLevel: identityType === 'teacher' ? '' : read('educationLevel'),
    entryYear: identityType === 'teacher' ? '' : read('entryYear'),
  });
}

function validateFields(identity, fields) {
  const data = normalizeIdentity(identity, { includeContact: fields?.includes('email') });
  const {
    identityType,
    studentId,
    fullName,
    email,
    department,
    teacherType,
    educationLevel,
    entryYear,
  } = data;
  const missing = (fields || required[identityType]).filter((key) => !data[key]);
  if (missing.length)
    throw new RegistrationWhitelistError(
      `缺少${missing.map((key) => fieldLabel(identityType, key)).join('、')}`,
    );
  if (fullName.length > 64) throw new RegistrationWhitelistError('姓名不能超过 64 个字符');
  if (department.length > 128)
    throw new RegistrationWhitelistError(
      `${fieldLabel(identityType, 'department')}不能超过 128 个字符`,
    );
  if (email && (email.length > 128 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    throw new RegistrationWhitelistError(
      `${fieldLabel(identityType, 'email')}格式不正确或超过 128 个字符`,
    );
  if (isStudent(identityType) && !/^20\d{8}$/.test(studentId))
    throw new RegistrationWhitelistError('学号必须是 20 开头的 10 位数字');
  if (teacherType && !Object.hasOwn(staff, teacherType))
    throw new RegistrationWhitelistError('教师类别应为本系管理、本系教学或其他系教师');
  if (entryYear && !/^(19|20)\d{2}$/.test(entryYear))
    throw new RegistrationWhitelistError('年份应为四位数字');
  if (educationLevel && !Object.hasOwn(levels, educationLevel))
    throw new RegistrationWhitelistError('培养阶段应为本科生、硕士生或博士生');
  return data;
}

function validateIdentity(identity) {
  return validateFields(identity);
}

// Linked enrollments may predate collection of the external student's department.
function validateStoredIdentity(identity) {
  return validateFields(
    identity,
    identity?.identityType === 'external' ? required.student : undefined,
  );
}

// Both admission requests and registration checks use the same user-facing
// evidence. The teacher category is set exclusively on the administrative side.
const teacherEvidence = Object.freeze(['fullName', 'department', 'email']);
const alumniRegistration = Object.freeze([...required.alumni, 'email']);
function validateRegistrationIdentity(identity = {}) {
  const type = listType(identity.identityType);
  if (isStudent(type)) {
    const { fullName, studentId, email } = identity;
    const department = type === 'external' ? identity.department : '';
    return validateIdentity({ identityType: type, fullName, studentId, email, department });
  }
  if (type === 'alumni') return validateFields(identity, alumniRegistration);
  const { identityType, fullName, department, email } = validateFields(
    {
      identityType: 'teacher',
      fullName: identity.fullName,
      department: identity.department,
      email: identity.email,
    },
    teacherEvidence,
  );
  return Object.freeze({ identityType, fullName, department, email });
}

// Adding a department must not create a second roster key or application for
// an external student. Preserve the original field order for each list.
const fingerprintFields = Object.freeze({
  ...required,
  external: required.student,
  teacher: teacherEvidence,
});

function fingerprintIdentity(identity) {
  const data = normalizeIdentity(identity);
  // Keep the original student key for existing, disabled, and claimed records.
  const keys = fingerprintFields[data.identityType];
  const fields =
    data.identityType === 'student'
      ? [data.studentId, data.fullName, data.email]
      : [data.identityType, ...keys.map((key) => data[key])];
  return hash('sha256', JSON.stringify(fields));
}

module.exports = {
  RegistrationWhitelistError,
  types,
  staff,
  levels,
  required,
  labels,
  fieldLabel,
  listType,
  isStudent,
  normalizeIdentity,
  validateIdentity,
  validateStoredIdentity,
  validateRegistrationIdentity,
  fingerprintIdentity,
};
