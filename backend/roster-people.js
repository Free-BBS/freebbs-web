// The directory is a read model. Display matches never create accounts, transfer
// claims, grant permissions or approve an application.
const { identityOf } = require('./registration-account');
const { isStudent } = require('./registration-whitelist-identity');
const { entryFromRow } = require('./registration-whitelist-policy');

const text = (value) => String(value ?? '').trim();
const mail = (value) => text(value).toLowerCase();
const testing = (user) => /^temp/i.test(text(user?.username));
const application = (row) =>
  row.source === 'application' &&
  row.claimed_user_id == null &&
  ['pending', 'incomplete'].includes(row.status);
const number = (value) => (/^20\d{8}$/.test(text(value)) ? text(value) : '');
const ownerKey = (id) => `account:${id}`;
const rowKey = (row) => `row:${row.id}`;

function accountIndex(users, rows) {
  const ids = new Map(users.map((user) => [user.id, user]));
  const evidence = [
    ...users.map((user) => ({
      id: user.id,
      number: number(user.student_id),
      email: mail(user.email),
    })),
    ...rows
      .filter((row) => ids.has(row.claimed_user_id))
      .map((row) => ({
        id: row.claimed_user_id,
        number: isStudent(row.identity_type) ? number(row.student_id) : '',
        email: mail(row.email),
      })),
  ];
  const by = (key) =>
    Map.groupBy(
      evidence.filter((item) => item[key]),
      (item) => item[key],
    );
  return { ids, numbers: by('number'), emails: by('email') };
}

function ownerOf(row, index) {
  if (row.claimed_user_id != null) {
    const user = index.ids.get(row.claimed_user_id);
    return user ? { user } : { issue: '原关联账号不存在，请核对历史记录。' };
  }
  if (application(row) || row.identity_type === 'alumni') return {};
  const student = isStudent(row.identity_type);
  const id = student && number(row.student_id);
  const address = mail(row.email);
  const numbers = index.numbers.get(id) || [];
  const emails = index.emails.get(address) || [];
  const matches = new Set([...numbers, ...emails].map((item) => item.id));
  if (!matches.size) return {};
  const [candidate] = matches;
  const user = index.ids.get(candidate);
  const named = text(row.full_name) && text(row.full_name) === text(user.full_name);
  const exactMail = address && address === mail(user.email);
  const verified = !Object.hasOwn(user, 'email_verified_at') || user.email_verified_at;
  const agreed =
    matches.size === 1 &&
    identityOf(user) === row.identity_type &&
    (!text(row.full_name) || named) &&
    (!address || exactMail);
  // With a number present, an address alone can never connect two enrollments.
  const same =
    student && text(row.student_id)
      ? id && numbers.length
      : exactMail && named && (!student || verified);
  if (same && agreed) return { user, matched: true };
  return {
    issue: numbers.length
      ? '学号已有账号，请核对姓名、邮箱及所属名单，避免重复注册。'
      : '邮箱已有账号，请核对姓名、学号和所属名单。升学后请在原账号添加学号。',
  };
}

function asEntry(row, owner) {
  const { user, matched, issue } = owner;
  const entry = entryFromRow({
    ...row,
    claimed_user_id: user?.id ?? null,
    full_name: row.full_name || user?.full_name,
    student_id: row.student_id || (isStudent(row.identity_type) && user?.student_id) || null,
    email: row.email || user?.email,
    account_conflict: issue,
  });
  return {
    ...entry,
    ...(row.identity_type === 'alumni' ? { email: '', studentId: '' } : {}),
    ...(user?.username ? { username: user.username } : {}),
    ...(testing(user) ? { source: 'temp' } : {}),
    ...(matched ? { accountMatch: true } : {}),
  };
}

function accountEntry(user) {
  const type = identityOf(user);
  const grade =
    isStudent(type) && !number(user.student_id) && /^(19|20)\d{2}$/.test(text(user.grade));
  return {
    ...asEntry(
      {
        id: -user.id,
        revision: 0,
        identity_type: type,
        status: 'account',
        source: 'account',
        entry_year: grade ? text(user.grade) : null,
      },
      { user },
    ),
    accountOnly: true,
  };
}

// Unregistered legacy fragments can describe the same place. Only join
// compatible evidence. A name alone or a reused mailbox cannot bridge numbers.
function placeGroups(places) {
  const candidates = places.filter((row) => !row.accountConflict && row.source === 'legacy');
  const addresses = Map.groupBy(
    candidates.filter((row) => row.email),
    (row) => mail(row.email),
  );
  const byAddress = new Map(
    [...addresses].map(([address, rows]) => [
      address,
      [...new Set(rows.map((row) => number(row.studentId)).filter(Boolean))],
    ]),
  );
  const key = (row) => {
    if (row.accountConflict || row.source !== 'legacy') return rowKey(row);
    if (number(row.studentId)) return `number:${row.studentId}`;
    if (!row.email || row.studentId) return rowKey(row);
    const associated = byAddress.get(mail(row.email));
    if (associated.length > 1) return rowKey(row);
    return associated.length ? `number:${associated[0]}` : `mail:${mail(row.email)}`;
  };
  const compatible = (rows) =>
    ['fullName', 'email', 'studentId', 'entryYear', 'educationLevel', 'department'].every(
      (field) =>
        new Set(
          rows
            .map((row) => (field === 'email' ? mail(row[field]) : text(row[field])))
            .filter(Boolean),
        ).size <= 1,
    );
  return [...Map.groupBy(places, key).values()].flatMap((rows) => {
    if (rows.length === 1) return [rows];
    if (!compatible(rows))
      return rows.map((row) => [
        { ...row, accountConflict: '旧名单中同一学号或邮箱有不同资料，请核对原始记录。' },
      ]);
    const present = (field) => rows.find((row) => row[field])?.[field] || '';
    return [
      rows.map((row) => ({
        ...row,
        fullName: present('fullName'),
        studentId: present('studentId'),
        email: present('email'),
        entryYear: present('entryYear'),
        educationLevel: present('educationLevel'),
        international: rows.some((item) => item.international),
      })),
    ];
  });
}

function groupsFor(type, rows, users) {
  const index = accountIndex(users, rows);
  const records = rows
    .filter((row) => row.identity_type === type)
    .map((row) => {
      const owner = ownerOf(row, index);
      const alumni = type === 'alumni' && row.alumni_group_id && `alumni:${row.alumni_group_id}`;
      return { key: owner.user ? ownerKey(owner.user.id) : alumni, entry: asEntry(row, owner) };
    });
  const linked = Map.groupBy(
    records.filter((item) => item.key),
    (item) => item.key,
  );
  const missing = users.filter(
    (user) => identityOf(user) === type && !linked.has(ownerKey(user.id)),
  );
  const places = records.filter((item) => !item.key).map((item) => item.entry);
  return [
    ...[...linked.values()].map((items) => items.map((item) => item.entry)),
    ...missing.map((user) => [accountEntry(user)]),
    ...placeGroups(places),
  ];
}

const compare = (a, b) => a.localeCompare(b, 'zh-CN');
const priority = (entry) =>
  Number(entry.status === 'active') * 4 +
  Number(Boolean(entry.studentId)) +
  Number(Boolean(entry.email)) +
  Number(Boolean(entry.fullName));
const rank = (a, b) =>
  priority(b) - priority(a) ||
  compare(b.entryYear, a.entryYear) ||
  compare(b.studentId, a.studentId) ||
  a.id - b.id;

function matchesFilter(entry, query) {
  const { source, category, registered, status, year, search } = query;
  if (source && source !== entry.source && !(source === 'whitelist' && entry.source !== 'temp'))
    return false;
  if (registered && (entry.accountConflict || entry.claimed !== (registered === 'yes')))
    return false;
  if (year && (entry.entryYear || 'unknown') !== year) return false;
  if (status === 'review' && !['incomplete', 'pending'].includes(entry.status)) return false;
  if (status === 'conflict' && !entry.accountConflict) return false;
  if (status && !['review', 'conflict'].includes(status) && entry.status !== status) return false;
  const stage = entry.teacherType || entry.educationLevel || 'unknown';
  if (category && !(category === 'international' ? entry.international : stage === category))
    return false;
  return (
    !search ||
    [entry.username, entry.studentId, entry.fullName, entry.email, entry.department].some((value) =>
      mail(value).includes(search),
    )
  );
}

function counts(entries) {
  const conflicts = entries.filter((item) => item.accountConflict).length;
  return {
    total: entries.length,
    claimed: entries.filter((entry) => entry.claimed).length,
    available: entries.filter(
      (entry) => !entry.claimed && !entry.accountConflict && entry.status === 'active',
    ).length,
    ...(conflicts ? { conflicts } : {}),
  };
}

function rosterPeople(query, rows, users, directory = true) {
  const { type, order, offset, page, pageSize } = query;
  const visible = rows.filter(
    (row) => row.merged_into_id == null && (!directory || !application(row)),
  );
  const groups = groupsFor(type, visible, users);
  const sorted = groups.map((group) => (group.length > 1 ? group.toSorted(rank) : group));
  const requests = directory && query.source === 'application';
  const candidates = requests
    ? rows
        .filter((row) => application(row) && row.identity_type === type)
        .map((row) => [asEntry(row, {})])
    : sorted;
  const filtered = candidates.flatMap((stages) => {
    const entry = stages.find((stage) => matchesFilter(stage, query));
    if (!entry) return [];
    return [stages.length > 1 ? { ...entry, stages } : entry];
  });
  const sort = (a, b) => {
    if (isStudent(type)) {
      const blank = Number(!a.studentId) - Number(!b.studentId);
      return blank || order * compare(a.studentId, b.studentId) || a.id - b.id;
    }
    return order * compare(a.fullName, b.fullName) || a.id - b.id;
  };
  const years = [
    ...new Set(
      candidates
        .flat()
        .map((entry) => entry.entryYear)
        .filter(Boolean),
    ),
  ].toSorted((a, b) => compare(b, a));
  return {
    entries: filtered.toSorted(sort).slice(offset, offset + pageSize),
    page,
    pageSize,
    total: filtered.length,
    stats: counts(sorted.map(([entry]) => entry)),
    filtered: counts(filtered),
    years,
  };
}

module.exports = { rosterPeople };
