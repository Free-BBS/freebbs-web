// All state transitions and view decisions are independent of browser and transport APIs.
(() => {
  const levels = { undergraduate: '本科生', master: '硕士生', doctor: '博士生' };
  const teachers = { management: '本系管理教师', teaching: '本系教学教师', other: '其他院系教师' };
  const names = { student: '本系学生', external: '外系学生', teacher: '教师', alumni: '系友' };
  const states = { active: '已生效', pending: '待核实', incomplete: '待补齐', disabled: '已停用' };
  const sources = { application: '本人申请', admin: '管理员录入', legacy: '原有名单' };
  const legacyStudentRule =
    '已生效的原有名单按已登记项核对，缺项由本人注册时补齐，无需再次人工核实。';

  const student = {
    fullName: '姓名',
    studentId: '学号',
    email: '邮箱',
    entryYear: '入学年级',
    educationLevel: '培养阶段',
  };
  const fields = {
    student,
    external: { ...student, department: '院系或书院' },
    teacher: {
      fullName: '姓名',
      department: '所属院系',
      teacherType: '教师类别',
      email: '工作邮箱',
    },
    alumni: {
      fullName: '在校姓名',
      studentId: '原学号',
      entryYear: '入学或离系年份',
      educationLevel: '培养阶段',
      email: '长期邮箱',
    },
  };
  const rules = {
    student: '姓名、学号、邮箱三项必填且须同一行匹配。年级按入学年份统计。已有账号继续使用。',
    external: '姓名、学号、邮箱三项必填且须同一行匹配。年级按入学年份统计。无需选课或邀请。',
    teacher:
      '教师申请时填写姓名、所属院系和工作邮箱。管理员核对这三项，补齐教师类别后核实启用。类别仅在后台维护，岗位权限另行授权。',
    alumni: '请核实在校姓名、培养阶段、入学或离系年份和长期邮箱。原学号选填，无需提供企业信息。',
  };
  const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function isStudent(type) {
    return type === 'student' || type === 'external';
  }
  const canImportReviewed = (type) => type === 'student' || type === 'teacher';
  function optional(type, key) {
    if (isStudent(type)) return ['entryYear', 'educationLevel', 'department'].includes(key);
    return type === 'alumni' && key === 'studentId';
  }

  const columns = (type) => ({
    ...fields[type],
    claimed: '注册状态',
    status: '名单状态',
    source: '来源',
  });
  const teacherApplication = (type, entry) => type === 'teacher' && entry?.source === 'application';
  const needsTeacherDetails = (type, entry) =>
    teacherApplication(type, entry) && entry.status === 'incomplete';
  const canSupplement = (type, entry) =>
    Boolean(
      entry?.claimed &&
      isStudent(type) &&
      !['disabled', 'incomplete'].includes(entry.status) &&
      (!entry.entryYear || !entry.educationLevel || (type === 'external' && !entry.department)),
    );
  const defaultAction = (type, entry) =>
    needsTeacherDetails(type, entry)
      ? 'edit'
      : { pending: 'verify', disabled: 'recheck', incomplete: 'view', active: 'view' }[
          entry?.status
        ] || 'add';
  const filterKeys = ['search', 'year', 'category', 'registered', 'status', 'source'];
  const filtersOf = (input = {}) =>
    Object.fromEntries(filterKeys.map((key) => [key, String(input[key] ?? '').trim()]));
  const metrics = {
    total: { registered: '', status: '' },
    claimed: { registered: 'yes', status: '' },
    unclaimed: { registered: 'no', status: '' },
    available: { registered: 'no', status: 'active' },
  };
  const closedDialog = (version) => ({
    version,
    action: '',
    entry: null,
    busy: false,
    mode: 'append',
    reviewed: false,
    preview: null,
    error: '',
  });
  function initialState() {
    return {
      session: '',
      blocked: false,
      type: 'student',
      page: 1,
      pageSize: 10,
      order: 'asc',
      filters: filtersOf(),
      generation: 0,
      payload: null,
      notice: '',
      error: '',
      dialog: closedDialog(0),
    };
  }
  const reload = (s, changes) => ({
    ...s,
    payload: null,
    generation: s.generation + 1,
    error: '',
    notice: '',
    ...changes,
  });
  const filter = (s, input, pageSize = s.pageSize) =>
    reload(s, { filters: filtersOf(input), page: 1, pageSize });
  const modal = (s, changes) => ({ ...s, dialog: { ...s.dialog, ...changes } });
  const open = (s, action = '', entry = null) => ({
    ...s,
    dialog: { ...closedDialog(s.dialog.version + 1), action, entry },
  });
  const totalPages = (payload) => Math.max(1, Math.ceil(payload.total / payload.pageSize));
  const scope = (s, session = '', blocked = false) => ({
    ...initialState(),
    session,
    blocked,
    generation: s.generation + 1,
    dialog: closedDialog(s.dialog.version + 1),
  });
  const lastPage = (s, payload) =>
    s.page > totalPages(payload)
      ? reload(s, { page: totalPages(payload), notice: s.notice })
      : { ...s, payload };
  const sessionKey = (user) =>
    user?.isLoggedIn && user.isAdmin && user.token ? `${user.uid || ''}:${user.token}` : '';

  function afterSave(s, { result, request }) {
    const {
      type,
      dialog: { entry, action },
    } = s;
    const messages = {
      add: result.duplicates ? '该记录已在名单中，请查看原记录。' : '白名单已录入，请核实后启用。',
      disable: '资格已停用，已有账号不受影响。',
      recheck: '此记录已重新送核。',
      verify: '身份已核实，资格已启用。',
      upload: importNotice(type, result, s.dialog.reviewed),
    };
    const edit = canSupplement(type, entry)
      ? '名单资料已补充，原账号和名单状态不变。'
      : '更正已保存，请重新核实。';
    const notice =
      messages[action] ||
      (needsTeacherDetails(type, entry) ? '教师类别已补齐，请核实后启用。' : edit);
    const next = open(s);
    if (action === 'add' || action === 'upload')
      return { ...filter(next, { search: request.body?.email }), notice };
    const review =
      action === 'edit' && needsTeacherDetails(type, entry) && s.filters.status === 'incomplete';
    return reload(next, {
      notice,
      filters: review ? { ...s.filters, status: 'review' } : s.filters,
    });
  }

  // Versioned effects allow a stale list, form or session response to be discarded by identity.
  const transitions = {
    session: (s, e) => (s.session === e.session && !s.blocked ? s : scope(s, e.session)),
    block: (s) => scope(s, '', true),
    reset: (s) => scope(s),
    refresh: (s) => reload(s, {}),
    select: (s, e) =>
      e.list === s.type
        ? s
        : reload(open(s), { type: e.list, order: 'asc', page: 1, filters: filtersOf() }),
    search: (s, e) => filter(s, e.filters, e.pageSize),
    clear: (s) => filter(s),
    inbox: (s) =>
      filter(s, { source: 'application', status: s.type === 'teacher' ? 'review' : 'pending' }),
    metric: (s, e) => filter(s, { ...e.filters, ...metrics[e.key] }),
    sort: (s) => reload(s, { order: s.order === 'asc' ? 'desc' : 'asc', page: 1 }),
    move: (s, e) => reload(s, { page: Math.max(1, s.page + e.delta) }),
    loaded: (s, e) => (e.generation === s.generation ? lastPage(s, e.payload) : s),
    failed: (s, e) => (e.generation === s.generation ? { ...s, error: e.message } : s),
    record: (s, e) => open(s, defaultAction(s.type, e.entry), e.entry),
    upload: (s) => open(s, 'upload'),
    mode: (s, e) =>
      modal(s, {
        mode: e.mode,
        reviewed: canImportReviewed(s.type) && !e.fileChanged && e.reviewed === true,
        preview: null,
        error: '',
      }),
    edit: (s) => open(s, 'edit', s.dialog.entry),
    disable: (s) => open(s, 'disable', s.dialog.entry),
    close: (s) => (s.dialog.busy ? s : open(s)),
    submit: (s) => modal(s, { busy: true, error: '' }),
    rejected: (s, e) =>
      e.version !== s.dialog.version
        ? s
        : modal(s, { busy: false, error: e.message, preview: null }),
    saved: (s, e) => (e.version === s.dialog.version ? afterSave(s, e) : s),
    preview: importPreview,
  };
  const reduce = (state, event) => transitions[event.kind](state, event);

  const listRequest = ({ type, page, pageSize, order, filters }) => ({
    path: '',
    params: {
      identityType: type,
      page,
      pageSize,
      order,
      ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)),
    },
  });
  const templateRequest = (type) => ({
    path: '/template',
    params: { identityType: type },
    download: `${names[type]}-注册白名单模板.xlsx`,
  });
  function errorMessage(result, status) {
    if (status === 404 && !result?.code) return '新版白名单服务暂不可用，请稍后刷新页面再试。';
    return [
      result?.message || '白名单操作失败',
      ...(result?.errors || []).map((e) => `第 ${e.row} 行，${e.message}`),
    ].join('\n');
  }

  function yearsFor(type, years, selected) {
    const values = [
      ...new Set([...years, selected].map(String).filter((year) => /^\d{4}$/.test(year))),
    ];
    return [
      ['', type === 'alumni' ? '全部年份' : '全部年级'],
      ...values
        .toSorted((a, b) => Number(b) - Number(a))
        .map((year) => [year, type === 'alumni' ? year : `${year} 级`]),
      ...(isStudent(type) ? [['unknown', '待确认']] : []),
    ];
  }
  function header({ type, order }) {
    const teacher = type === 'teacher';
    const sortable = isStudent(type) ? 'studentId' : 'fullName';
    return {
      rule:
        type === 'student'
          ? `新名单须在同一行填齐姓名、学号和邮箱。${legacyStudentRule}`
          : rules[type],
      search: teacher ? '姓名、院系或邮箱' : '姓名、学号或邮箱',
      showYear: !teacher,
      year: type === 'alumni' ? '入学或离系年份' : '入学年级',
      category: teacher ? '教师类别' : '培养阶段',
      statuses: [
        ['', '全部'],
        ...(teacher ? [['review', '待补齐或核实']] : []),
        ...Object.entries(states),
      ],
      categories: [
        ['', teacher ? '全部类别' : '全部阶段'],
        ...Object.entries(teacher ? teachers : levels),
        ...(isStudent(type) ? [['unknown', '待确认']] : []),
      ],
      headings: Object.entries({ ...columns(type), action: '操作' }).map(([key, label]) => ({
        label,
        sortable: key === sortable,
      })),
      sortLabel: `${fields[type][sortable]} ${order === 'asc' ? '↑' : '↓'}`,
      direction: order === 'asc' ? 'ascending' : 'descending',
    };
  }
  const activeLegacyStudent = (type, entry) =>
    type === 'student' && entry?.source === 'legacy' && entry.status === 'active' && !entry.claimed;
  function row(type, entry) {
    const values = {
      ...entry,
      educationLevel: levels[entry.educationLevel],
      teacherType: teachers[entry.teacherType],
      entryYear: entry.entryYear && isStudent(type) ? `${entry.entryYear} 级` : entry.entryYear,
      source: sources[entry.source],
      claimed: entry.claimed ? '已注册' : '未注册',
      status: states[entry.status],
    };
    const cells = Object.entries(columns(type)).map(([key, label]) => {
      const missing = key === 'studentId' ? '—' : '待确认';
      const requiredHint = activeLegacyStudent(type, entry) ? '注册时补齐' : '待补齐';
      return {
        key,
        label,
        text: values[key] || (optional(type, key) ? missing : requiredHint),
        status: key === 'status' ? entry.status : null,
      };
    });
    const action = { verify: '核实', edit: '补齐类别' }[defaultAction(type, entry)] || '查看';
    return {
      cells,
      action,
      aria: `${action} ${entry.fullName || entry.studentId || entry.email}`,
      entry,
    };
  }
  function listView({ type, filters, page, payload, error }) {
    const { stats, filtered = stats } = payload || {};
    const last = payload ? totalPages(payload) : 1;
    const waiting = error ? '加载失败' : '';
    const counts = stats ? { ...stats, unclaimed: stats.total - stats.claimed } : {};
    const totals = Object.entries(metrics).map(([key, preset]) => ({
      key,
      value: counts[key] ?? '—',
      pressed:
        Boolean(stats) &&
        filters.status === preset.status &&
        filters.registered === preset.registered,
    }));
    return {
      years: yearsFor(type, payload?.years || [], filters.year),
      totals,
      loading: !payload,
      count: stats ? `${names[type]} · ${stats.total} 人` : waiting,
      result: filtered
        ? `筛选结果 ${filtered.total} 人 · 已注册 ${filtered.claimed} 人 · 未注册 ${filtered.total - filtered.claimed} 人（可注册 ${filtered.available ?? '—'} 人）`
        : '',
      pageLabel: payload ? `第 ${page} / ${last} 页` : '',
      prev: !!payload && page > 1,
      next: !!payload && page < last,
      rows: (payload?.entries || []).map((entry) => row(type, entry)),
      empty: stats?.total
        ? '没有匹配的记录，可重置筛选。'
        : '名单为空，请单条录入或通过 Excel 批量导入。',
    };
  }

  const formats = {
    entryYear: { inputMode: 'numeric', pattern: '(19|20)[0-9]{2}', placeholder: '四位年份' },
    studentId: { inputMode: 'numeric', pattern: '20[0-9]{8}', placeholder: '20 开头的 10 位学号' },
    alumniId: { inputMode: 'numeric', pattern: '[0-9]{1,10}', placeholder: '不超过 10 位的数字' },
  };

  function recordFields({ type, dialog: { action, entry } }) {
    const editing = action === 'add' || action === 'edit';
    return Object.entries(fields[type]).map(([key, label]) => {
      const value = entry?.[key] ?? '';
      const choices = { teacherType: teachers, educationLevel: levels }[key];
      const required = !optional(type, key);
      const locked =
        !editing ||
        Boolean(entry?.claimed && value) ||
        (key === 'email' && teacherApplication(type, entry));
      const format = key === 'studentId' && type === 'alumni' ? 'alumniId' : key;
      return {
        label: required ? label : `${label}（选填）`,
        name: key,
        required,
        value,
        disabled: locked,
        options: choices ? [['', '请选择'], ...Object.entries(choices)] : null,
        input: { type: key === 'email' ? 'email' : 'text', ...formats[format] },
      };
    });
  }

  function viewHelp(type, entry) {
    if (entry?.claimed) return '此记录已关联账号，不可再次注册。名单缺项不影响已有账号登录。';
    return activeLegacyStudent(type, entry)
      ? `${legacyStudentRule}注册时仍需验证邮箱。`
      : '只有完整且已生效的资格可以注册。';
  }
  function recordView(state) {
    const {
      type,
      dialog: { entry, action },
    } = state;
    const editing = action === 'add' || action === 'edit';
    const completing = needsTeacherDetails(type, entry);
    const supplement = canSupplement(type, entry);
    const editTitle = entry?.claimed ? '补齐资料' : '更正资料';
    const editHelp = supplement
      ? '只能补充缺失的资料，已有账号和名单状态不变。'
      : '保存更正后需要重新核实。修改名单不会更改已有账号。';
    const verifyHelp = entry?.claimed
      ? '已关联账号，仅核实补齐的资料，不会开放新的注册名额。'
      : '请先与获准使用的名册核对本人资料。启用后仅可注册一次，岗位权限另行授予。';
    const [title, submit, tip] = {
      add: ['单条录入', '提交待核实', rules[type]],
      edit: [
        completing ? '补齐教师类别' : editTitle,
        supplement ? '保存资料' : '保存并送核',
        teacherApplication(type, entry)
          ? '请对照院系任职名册核实姓名、所属院系和工作邮箱，再选择教师类别。申请邮箱已锁定。'
          : editHelp,
      ],
      verify: [
        '身份核实',
        '核实并启用',
        type === 'teacher'
          ? '请确认姓名、所属院系和工作邮箱与名册一致，并检查教师类别。启用后可注册，岗位权限另行授予。'
          : verifyHelp,
      ],
      recheck: ['恢复资格', '重新送核', '恢复后需重新核实，已经使用的资格不会再次开放。'],
      disable: ['停用资格', '确认停用', '停用后无法凭此记录注册。已有账号和历史记录均保留。'],
      view: ['查看资料', '', viewHelp(type, entry)],
    }[action];
    return {
      title: `${names[type]} · ${title}`,
      submit,
      tip,
      fields: recordFields(state),
      summary: entry
        ? [sources[entry.source], entry.claimed ? '已注册' : '未注册', states[entry.status]].join(
            ' · ',
          )
        : '先提交名单记录，再核实启用。',
      confirm: action === 'verify',
      danger: action === 'disable',
      canEdit:
        !editing &&
        action !== 'disable' &&
        (!entry?.claimed || entry.status === 'incomplete' || supplement),
      editLabel: entry?.status === 'incomplete' || supplement ? '补齐资料' : '更正资料',
      canDisable: (!editing || completing) && action !== 'disable' && entry?.status !== 'disabled',
    };
  }

  function recordRequest(state, input) {
    const {
      type,
      dialog: { action, entry, busy },
    } = state;
    if (busy || !['add', 'edit', 'verify', 'recheck', 'disable'].includes(action)) return null;
    if (action === 'verify' && (!input.confirmed || entry.status !== 'pending')) return null;
    const editing = action === 'add' || action === 'edit';
    const controls = editing ? recordFields(state) : [];
    const values = Object.fromEntries(
      controls.map((field) => [
        field.name,
        String((field.disabled ? field.value : input[field.name]) ?? '').trim(),
      ]),
    );
    const missing = controls.find((field) => field.required && !values[field.name]);
    if (missing) return { error: `请填写${missing.label}。` };
    const add = action === 'add';
    return {
      path: add ? '' : `/${entry.id}`,
      params: { identityType: type },
      method: add ? 'POST' : 'PATCH',
      body: add ? values : { action, revision: entry.revision, ...values },
    };
  }

  const hasActivationCount = (result) =>
    Number.isSafeInteger(result.activated) && result.activated >= 0;

  function importSummary(result, reviewed) {
    const additions = reviewed
      ? `${result.imported} 条新增生效，${result.activated} 条待核实转为生效。\n`
      : `${result.imported} 条新增，`;
    return `${additions}${result.duplicates} 条重复，${result.deactivate ?? 0} 条停用`;
  }
  function importNotice(type, result, reviewed) {
    if (reviewed && !hasActivationCount(result))
      return '服务未返回生效数量，请刷新名单核对状态，避免重复导入。';
    const next = reviewed ? '注册时仍需验证邮箱。' : '请核实新增记录。';
    return `${names[type]}名单已导入，${importSummary(result, reviewed)}。${next}`;
  }
  function importPreview(s, { version, file, mode, reviewed = false, result }) {
    if (version !== s.dialog.version) return s;
    if (mode !== s.dialog.mode || reviewed !== s.dialog.reviewed)
      return modal(s, { busy: false, preview: null });
    if (
      reviewed &&
      (!hasActivationCount(result) || typeof result.token !== 'string' || !result.token.trim())
    )
      return modal(s, {
        busy: false,
        preview: null,
        error: '白名单服务暂不支持直接生效，请在服务更新后刷新页面并重新预检。',
      });
    return modal(s, {
      busy: false,
      preview: {
        file,
        mode,
        reviewed,
        token: result.token,
        worksheetName: result.worksheetName,
        summary: importSummary(result, reviewed),
      },
    });
  }
  function uploadView({ type, dialog: { mode, reviewed, preview } }) {
    const replace = mode === 'replace';
    const source = preview?.worksheetName
      ? `第一张工作表“${preview.worksheetName}”`
      : `${names[type]}白名单`;
    const impact = replace ? `未列入第一张工作表的生效资格会停用，已有账号和注册记录保留。\n` : '';
    const reminder = reviewed
      ? '停用资格不恢复。注册仍需验证邮箱。'
      : '新增记录待核实，已有账号不受影响。';
    const label = replace ? '确认替换本名单' : '确认追加';
    const reviewedLabel = replace ? '确认替换并生效' : '确认追加并生效';
    return {
      title: `${names[type]} · 批量导入`,
      rule:
        type === 'teacher'
          ? '姓名、所属院系、工作邮箱和教师类别均为必填项。岗位权限另行授予。'
          : rules[type],
      allowReviewed: canImportReviewed(type),
      reviewed,
      help: preview ? `${source}预检通过。\n${preview.summary}。\n${reminder}` : impact + reminder,
      ready: Boolean(preview),
      label: reviewed ? reviewedLabel : label,
      danger: replace,
    };
  }
  function uploadRequest({ type, dialog }, { commit, mode, file, reviewed = false }) {
    if (dialog.busy || dialog.action !== 'upload') return null;
    if (!file || !/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024)
      return { error: '请选择不超过 5 MB 的 .xlsx 文件。' };
    const { preview } = dialog;
    const needsToken = mode === 'replace' || reviewed;
    if (reviewed !== dialog.reviewed || (reviewed && !canImportReviewed(type)))
      return { error: '生效方式已变化，请重新预检本次文件。' };
    if (
      commit &&
      (!preview ||
        preview.file !== file ||
        preview.mode !== mode ||
        preview.reviewed !== reviewed ||
        (needsToken && !preview.token))
    )
      return { error: '请重新预检本次文件。' };
    const token = needsToken && commit ? { token: preview.token } : {};
    return {
      path: '/import',
      method: 'POST',
      params: {
        identityType: type,
        mode,
        ...(reviewed ? { reviewed: '1' } : {}),
        ...(commit ? token : { preview: '1' }),
      },
      contentType: xlsx,
      body: file,
    };
  }

  const api = Object.freeze({
    initialState,
    reduce,
    sessionKey,
    header,
    listView,
    recordView,
    uploadView,
    listRequest,
    templateRequest,
    errorMessage,
    recordRequest,
    uploadRequest,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.registrationWhitelistModel = api;
})();
