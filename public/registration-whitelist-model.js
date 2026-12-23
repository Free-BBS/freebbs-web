// All state transitions and view decisions are independent of browser and transport APIs.
(() => {
  const levels = { undergraduate: '本科生', master: '硕士生', doctor: '博士生' };
  const teachers = { management: '本系管理教师', teaching: '本系教学教师', other: '其他院系教师' };
  const names = { student: '本系学生', external: '外系学生', teacher: '教师', alumni: '系友' };
  const states = { pending: '待核实', incomplete: '待补齐资料', disabled: '名单已停用' };
  const registration = { claimed: '已注册', unclaimed: '未注册', conflict: '归属待核对' };
  const sourceLabel = (entry) => (entry.source === 'temp' ? '测试账号' : '白名单');
  const tempUsername = (entry) =>
    entry.source === 'temp' && entry.fullName && entry.username !== entry.fullName
      ? entry.username || ''
      : '';
  const accountOnly = (entry) =>
    Boolean(entry?.accountOnly || entry?.id < 0 || entry?.status === 'account');
  const isRegistered = (entry) =>
    Boolean(entry?.claimed || entry?.accountMatch || accountOnly(entry));
  const legacyStudentRule = '原有名单按已登记项核对，缺项由本人注册时补齐，无需再次人工核实。';
  const teacherAccess =
    '本系管理教师默认可在教师工作台查看学情概览。所有教师的课程资料权限均在“管理教师”中按人、按课程授予。';

  const student = {
    fullName: '姓名',
    studentId: '学号',
    email: '清华邮箱',
    entryYear: '入学年份',
    educationLevel: '培养阶段',
  };
  const fields = {
    student,
    external: { ...student, department: '就读院系' },
    teacher: {
      fullName: '姓名',
      department: '所属院系',
      teacherType: '教师类别',
      email: '工作邮箱',
    },
    alumni: {
      fullName: '姓名',
      educationLevel: '培养阶段',
      entryYear: '入学年份',
    },
  };
  const alumniCheck =
    '请在“THUEE人”小程序核对姓名与入学年份，两项一致并确认培养阶段后方可通过认证。';
  const alumniImport =
    '只填姓名、培养阶段和入学年份三列。同一人的多段经历填在同一行，两列按相同顺序用顿号、逗号或换行分隔，阶段与年份须一一对应。例如培养阶段填“本科生、硕士生”，入学年份填“2018、2022”。';
  const rules = {
    student: '姓名、学号、清华邮箱三项必填且须同一行匹配。已有账号继续使用。',
    external:
      '外系学生的姓名、学号、清华邮箱、就读院系四项必填。批量导入时请在模板同一行填齐四项。',
    teacher: `管理员核对姓名、所属院系和工作邮箱，并选择教师类别。${teacherAccess}`,
    alumni: `系友名单只填姓名、培养阶段和入学年份。多段经历可用同一行导入。${alumniCheck}`,
  };
  const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function isStudent(type) {
    return type === 'student' || type === 'external';
  }
  const canImportReviewed = (type) => type === 'student' || type === 'teacher';
  function optional(type, key) {
    if (isStudent(type)) return ['entryYear', 'educationLevel'].includes(key);
    return false;
  }

  const columns = (type) => ({
    ...fields[type],
    status: '注册状态',
    source: '来源',
  });
  const teacherApplication = (type, entry) => type === 'teacher' && entry?.source === 'application';
  const needsTeacherDetails = (type, entry) =>
    teacherApplication(type, entry) && entry.status === 'incomplete' && !entry.teacherType;
  const missingDepartment = (type, entry) => type === 'external' && !entry?.department?.trim();
  const needsDetails = (type, entry) =>
    needsTeacherDetails(type, entry) ||
    (missingDepartment(type, entry) && ['pending', 'incomplete'].includes(entry?.status));
  const canSupplement = (type, entry) =>
    Boolean(
      entry?.claimed &&
      !accountOnly(entry) &&
      isStudent(type) &&
      !['disabled', 'incomplete'].includes(entry.status) &&
      (!entry.entryYear || !entry.educationLevel || missingDepartment(type, entry)),
    );
  const legacyGaps = (type, entry) =>
    type === 'student' &&
    entry?.source === 'legacy' &&
    !entry.claimed &&
    entry.status !== 'disabled' &&
    (!entry.email || !entry.studentId || !entry.fullName);
  const hasConflict = (entry) => !isRegistered(entry) && Boolean(entry?.accountConflict);
  function registrationKey(entry) {
    if (hasConflict(entry)) return 'conflict';
    return isRegistered(entry) ? 'claimed' : 'unclaimed';
  }
  function defaultAction(type, entry) {
    if (!entry) return 'add';
    if (accountOnly(entry)) return 'view';
    if (hasConflict(entry)) return 'view';
    if (needsDetails(type, entry)) return 'edit';
    return { pending: 'verify', disabled: 'recheck' }[entry.status] || 'view';
  }
  const stagesFor = (entry) => (entry?.stages?.length > 1 ? entry.stages : []);
  const numberCount = (stages) =>
    new Set(stages.map((item) => String(item.studentId ?? '').trim()).filter(Boolean)).size;
  function stageHint(type, entry) {
    const stages = stagesFor(entry);
    if (!stages.length) return '';
    if (type === 'alumni') return `共 ${stages.length} 段经历`;
    const count = numberCount(stages);
    return isStudent(type) && count > 1 ? `共 ${count} 个学号` : `共 ${stages.length} 份记录`;
  }
  const canSwitchStage = (type, entry, action) =>
    ['view', 'verify', 'recheck'].includes(action) ||
    (action === 'edit' && needsDetails(type, entry));
  const canAddStage = (type, entry) =>
    Boolean(
      isStudent(type) &&
      !entry?.accountMatch &&
      (accountOnly(entry) || (entry?.claimed && entry.status === 'active')) &&
      entry.fullName &&
      entry.studentId &&
      entry.email,
    );
  const filterKeys = ['search', 'year', 'category', 'registered', 'source'];
  const filtersOf = (input = {}) =>
    Object.fromEntries(filterKeys.map((key) => [key, String(input[key] ?? '').trim()]));
  const metrics = { total: '', claimed: 'yes', unclaimed: 'no', conflicts: 'conflict' };
  const closedDialog = (version) => ({
    version,
    action: '',
    entry: null,
    busy: false,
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
      inbox: false,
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
  const filter = (s, input, pageSize = s.pageSize, inbox = false) =>
    reload(s, { filters: filtersOf(input), page: 1, pageSize, inbox });
  const modal = (s, changes) => ({ ...s, dialog: { ...s.dialog, ...changes } });
  const open = (s, action = '', entry = null) => ({
    ...s,
    dialog: { ...closedDialog(s.dialog.version + 1), action, entry },
  });
  function selectStage(s, event) {
    const { entry, action, version, busy } = s.dialog;
    if (busy || event.version !== version || !canSwitchStage(s.type, entry, action)) return s;
    const stages = stagesFor(entry);
    const stage = stages.find((item) => item.id === event.id);
    if (!stage || stage.id === entry.id) return s;
    // A stage change replaces the entire record, including the target id and revision.
    return open(s, defaultAction(s.type, stage), { ...stage, stages });
  }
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

  const canCreateTemp = (s) => s.type === 'student' && Boolean(s.session);
  const tempRequest = (s) =>
    canCreateTemp(s) && s.dialog.action === 'temp' && !s.dialog.busy
      ? {
          path: '/temp',
          method: 'POST',
          params: { identityType: 'student' },
          body: { confirmed: true },
        }
      : null;
  const tempCredentials = ({ username, studentId, initialPassword }) =>
    [username, studentId, initialPassword].every(
      (value) => typeof value === 'string' && value.trim(),
    )
      ? `登录入口  本系学生\n用户名  ${username}\n学号  ${studentId}\n初始密码  ${initialPassword}`
      : '';
  function tempView({ dialog: { action } }) {
    if (action === 'temp')
      return {
        title: '创建测试账号',
        tip: '系统将分配一个新的 temp 用户名和 2077 开头的十位学号。测试账号与本系学生权限相同，已有账号不变。',
        note: '初始密码仅在创建成功时显示一次，请及时保存。',
        create: true,
      };
    if (action === 'tempResult')
      return {
        title: '测试账号已创建',
        tip: '请使用用户名和初始密码从本系学生入口登录。',
        note: '关闭后将清除本页的初始密码。请先复制登录信息，仅交给使用人。',
        showCredentials: true,
      };
    if (action === 'tempMissing')
      return {
        title: '请核对测试账号',
        tip: '服务未返回完整登录信息。',
        note: '请先查看测试账号列表，避免重复创建。',
      };
    return null;
  }

  function afterSave(s, { result, request }) {
    const {
      type,
      dialog: { entry, action },
    } = s;
    const messages = {
      add: result.duplicates ? '该记录已在名单中，请查看原记录。' : '白名单已录入，请核实资料。',
      addStage: '新学号已关联原账号，原学号和原有权限保留。',
      disable: '名单记录已停用，已有账号不受影响。',
      recheck: '此记录已重新送核。',
      verify: '已核实身份并通过审核。',
      upload: importNotice(type, result, s.dialog.reviewed),
    };
    const edit = canSupplement(type, entry)
      ? '名单资料已补充，原账号和名单状态不变。'
      : '更正已保存，请重新核实。';
    const standardNotice =
      messages[action] || (needsTeacherDetails(type, entry) ? '已确认教师类别并通过审核。' : edit);
    const notice =
      result.updated === 1 && (action === 'add' || (action === 'edit' && legacyGaps(type, entry)))
        ? '已补齐原白名单资料，保留原有注册资格。'
        : standardNotice;
    const next = open(s);
    if (action === 'add' || action === 'upload')
      return { ...filter(next, { search: request.body?.email || request.body?.fullName }), notice };
    return reload(next, { notice });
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
        : reload(open(s), {
            type: e.list,
            order: 'asc',
            page: 1,
            filters: filtersOf(),
            inbox: false,
          }),
    search: (s, e) =>
      filter(
        s,
        e.filters,
        e.pageSize,
        s.inbox &&
          e.filters.source !== 'temp' &&
          !['yes', 'conflict'].includes(e.filters.registered),
      ),
    clear: (s) => filter(s),
    inbox: (s) => filter(s, {}, s.pageSize, !s.inbox),
    metric: (s, e) => filter(s, { ...e.filters, registered: metrics[e.key] }),
    sort: (s) => reload(s, { order: s.order === 'asc' ? 'desc' : 'asc', page: 1 }),
    move: (s, e) => reload(s, { page: Math.max(1, s.page + e.delta) }),
    loaded: (s, e) => (e.generation === s.generation ? lastPage(s, e.payload) : s),
    failed: (s, e) => (e.generation === s.generation ? { ...s, error: e.message } : s),
    record: (s, e) => open(s, defaultAction(s.type, e.entry), e.entry),
    stage: selectStage,
    temp: (s) => (canCreateTemp(s) && !s.dialog.action ? open(s, 'temp') : s),
    tempCreated: (s, e) =>
      s.dialog.action === 'temp' && s.dialog.busy && s.dialog.version === e.version
        ? filter(open(s, e.complete ? 'tempResult' : 'tempMissing'), {
            source: 'temp',
            search: e.username,
          })
        : s,
    dismissTemp: (s) => (tempView(s) ? open(s) : s),
    addStage: (s) =>
      !s.dialog.busy && s.dialog.action === 'view' && canAddStage(s.type, s.dialog.entry)
        ? open(s, 'addStage', s.dialog.entry)
        : s,
    upload: (s) => open(s, 'upload'),
    uploadOptions: (s, e) =>
      modal(s, {
        reviewed: canImportReviewed(s.type) && !e.fileChanged && e.reviewed === true,
        preview: null,
        error: '',
      }),
    edit: (s) => (accountOnly(s.dialog.entry) ? s : open(s, 'edit', s.dialog.entry)),
    disable: (s) => (accountOnly(s.dialog.entry) ? s : open(s, 'disable', s.dialog.entry)),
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

  function listFilters({ registered, ...filters }, inbox) {
    if (inbox) return { ...filters, source: 'application', status: 'review', registered };
    if (registered === 'conflict') return { ...filters, status: 'conflict' };
    return { ...filters, registered };
  }
  const listRequest = ({ type, page, pageSize, order, filters, inbox }) => ({
    path: '',
    params: {
      identityType: type,
      page,
      pageSize,
      order,
      ...Object.fromEntries(
        Object.entries(listFilters(filters, inbox)).filter(([, value]) => value),
      ),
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
      ['', '全部年份'],
      ...values.toSorted((a, b) => Number(b) - Number(a)).map((year) => [year, `${year} 年`]),
      ...(isStudent(type) ? [['unknown', '待确认']] : []),
    ];
  }
  function header({ type, order, session }) {
    const teacher = type === 'teacher';
    const sortable = isStudent(type) ? 'studentId' : 'fullName';
    const category = isStudent(type) ? '阶段与生源' : '培养阶段';
    const rule =
      type === 'student'
        ? `新名单须在同一行填齐姓名、学号和清华邮箱。${legacyStudentRule}`
        : rules[type];
    return {
      rule: isStudent(type)
        ? `${rule} 学号第 5、6 位的 01、21、31 分别表示本科、硕士、博士。08 标记国际生，培养阶段另记。同一账号的多个学号可在详情中切换。`
        : rule,
      search:
        {
          teacher: '姓名、用户名、院系或工作邮箱',
          alumni: '姓名或用户名',
        }[type] || '姓名、用户名、学号或清华邮箱',
      canCreateTemp: canCreateTemp({ type, session }),
      showYear: !teacher,
      year: '入学年份',
      category: teacher ? '教师类别' : category,
      registrationOptions: [
        ['', '全部'],
        ['yes', registration.claimed],
        ['no', registration.unclaimed],
        ['conflict', registration.conflict],
      ],
      categories: [
        ['', teacher || isStudent(type) ? '全部类别' : '全部阶段'],
        ...Object.entries(teacher ? teachers : levels),
        ...(isStudent(type)
          ? [
              ['international', '国际生'],
              ['unknown', '阶段待确认'],
            ]
          : []),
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
    type === 'student' &&
    entry?.source === 'legacy' &&
    entry.status === 'active' &&
    !isRegistered(entry) &&
    !entry.accountConflict;
  function missingField(type, entry, key) {
    if (optional(type, key)) return key === 'studentId' ? '—' : '待确认';
    if (isRegistered(entry) || hasConflict(entry)) return '未登记';
    return activeLegacyStudent(type, entry) ? '注册时补齐' : '待补齐';
  }
  function row(type, entry, inbox) {
    const status = registrationKey(entry);
    const notes = {
      fullName: isStudent(type) ? tempUsername(entry) : stageHint(type, entry),
      studentId: isStudent(type) ? stageHint(type, entry) : '',
      educationLevel: isStudent(type) && entry.international ? '国际生' : '',
    };
    const values = {
      ...entry,
      fullName: entry.fullName || entry.username,
      educationLevel: levels[entry.educationLevel],
      teacherType: teachers[entry.teacherType],
      entryYear: entry.entryYear && `${entry.entryYear} 年`,
      source: sourceLabel(entry),
      status: registration[status],
    };
    const cells = Object.entries(columns(type)).map(([key, label]) => ({
      key,
      label,
      text: values[key] || missingField(type, entry, key),
      note: notes[key],
      status: key === 'status' ? status : null,
    }));
    const edit = type === 'external' ? '补齐院系' : '指定类别并审核';
    const action = (inbox && { verify: '核实', edit }[defaultAction(type, entry)]) || '查看';
    return {
      cells,
      action,
      aria: `${action} ${values.fullName || (isStudent(type) && entry.studentId) || (type !== 'alumni' && entry.email) || names[type]}`,
      entry,
    };
  }
  const unclaimed = ({ total, claimed, conflicts = 0 }) => total - claimed - conflicts;
  function resultSummary(filtered) {
    if (!filtered) return '';
    const conflicts = filtered.conflicts
      ? ` · ${registration.conflict} ${filtered.conflicts} 人`
      : '';
    return `筛选结果 ${filtered.total} 人 · 已注册 ${filtered.claimed} 人 · 未注册 ${unclaimed(filtered)} 人${conflicts}`;
  }
  function listView({ type, filters, page, payload, error, inbox }) {
    const { stats, filtered = stats } = payload || {};
    const last = payload ? totalPages(payload) : 1;
    const waiting = error ? '加载失败' : '';
    const counts = stats ? { ...stats, unclaimed: unclaimed(stats) } : {};
    const showConflicts = counts.conflicts > 0;
    const totals = Object.entries(metrics)
      .filter(([key]) => key !== 'conflicts' || showConflicts)
      .map(([key, preset]) => ({
        key,
        value: counts[key] ?? '—',
        pressed: Boolean(stats) && !inbox && filters.registered === preset,
      }));
    return {
      years: yearsFor(type, payload?.years || [], filters.year),
      totals,
      showConflicts,
      inboxLabel: inbox ? '返回全部名单' : '待核实申请',
      loading: !payload,
      count: stats ? `${names[type]} · ${stats.total} 人` : waiting,
      result: resultSummary(filtered),
      pageLabel: payload ? `第 ${page} / ${last} 页` : '',
      prev: !!payload && page > 1,
      next: !!payload && page < last,
      rows: (payload?.entries || []).map((entry) => row(type, entry, inbox)),
      empty: inbox ? '没有匹配的待核实申请。' : '没有匹配的记录，可重置筛选。',
    };
  }

  const formats = {
    entryYear: { inputMode: 'numeric', pattern: '(19|20)[0-9]{2}', placeholder: '四位年份' },
    studentId: { inputMode: 'numeric', pattern: '20[0-9]{8}', placeholder: '20 开头的 10 位学号' },
  };

  function recordFields({ type, dialog: { action, entry } }) {
    if (action === 'addStage')
      return [
        {
          label: '新学号',
          name: 'studentId',
          required: true,
          disabled: false,
          value: '',
          input: { type: 'text', ...formats.studentId },
        },
      ];
    const editing = action === 'add' || action === 'edit';
    return Object.entries(fields[type]).map(([key, label]) => {
      const fallbackName = !editing && key === 'fullName' ? entry?.username : '';
      const fieldValue = key === 'department' ? entry?.department?.trim() : entry?.[key];
      const value = fieldValue || fallbackName || '';
      const choices = { teacherType: teachers, educationLevel: levels }[key];
      const required = !optional(type, key);
      const locked =
        !editing ||
        (needsTeacherDetails(type, entry) && key !== 'teacherType') ||
        Boolean(entry?.claimed && value) ||
        (key === 'email' && teacherApplication(type, entry));
      const empty = !editing && !value ? missingField(type, entry, key) : '';
      const placeholder =
        type === 'alumni' && editing && key === 'entryYear' ? '与“THUEE人”入学年份一致' : empty;
      return {
        label: required || !editing ? label : `${label}（选填）`,
        name: key,
        required,
        value,
        disabled: locked,
        options: choices ? [['', placeholder || '请选择'], ...Object.entries(choices)] : null,
        input: {
          type: key === 'email' ? 'email' : 'text',
          ...formats[key],
          ...(placeholder ? { placeholder } : {}),
        },
      };
    });
  }

  function viewHelp(type, entry) {
    if (accountOnly(entry)) return '此账号没有单独的白名单记录，账号资料只读。';
    if (hasConflict(entry)) return `归属待核对，暂不能注册。${entry.accountConflict}`;
    if (entry?.accountMatch) return '此记录与已有账号匹配，尚未正式关联。请先核对账号归属。';
    if (entry?.claimed) return '此记录已关联账号，不能重复注册。停用名单记录不影响已有账号登录。';
    if (type === 'alumni') return alumniCheck;
    return activeLegacyStudent(type, entry)
      ? `${legacyStudentRule}注册时仍需验证清华邮箱。`
      : `首次注册须通过白名单核对并验证${fields[type].email}。`;
  }
  function stageChoices(type, { entry, action, version }) {
    if (!canSwitchStage(type, entry, action)) return [];
    const records = stagesFor(entry);
    if (type === 'alumni')
      return records.map((stage) => ({
        id: stage.id,
        version,
        selected: stage.id === entry.id,
        label: levels[stage.educationLevel] || '阶段待确认',
        number: stage.entryYear ? `${stage.entryYear} 年入学` : '入学年份待确认',
      }));
    const repeated = numberCount(records) < records.length;
    return records.map((stage, index) => ({
      id: stage.id,
      version,
      selected: stage.id === entry.id,
      label: isStudent(type)
        ? [
            repeated && `记录 ${index + 1}`,
            stage.entryYear && `${stage.entryYear} 年`,
            levels[stage.educationLevel] || '阶段待确认',
            stage.international && '国际生',
          ]
            .filter(Boolean)
            .join(' · ')
        : `记录 ${index + 1}`,
      number: isStudent(type)
        ? stage.studentId || '学号未登记'
        : stage.email || `${fields[type].email}未登记`,
    }));
  }
  function recordSummary(type, { action, entry }) {
    if (!entry) return '先录入白名单，再核实资料。';
    if (action === 'addStage') return [entry.fullName, entry.studentId, entry.email].join(' · ');
    return [
      sourceLabel(entry),
      tempUsername(entry),
      registration[registrationKey(entry)],
      !accountOnly(entry) && states[entry.status],
      isStudent(type) && entry.international && '国际生',
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function recordView(state) {
    const {
      type,
      dialog: { entry, action },
    } = state;
    const editing = ['add', 'edit', 'addStage'].includes(action);
    const completing = needsDetails(type, entry);
    const classifyTeacher = action === 'edit' && needsTeacherDetails(type, entry);
    const supplement = canSupplement(type, entry);
    const editTitle = entry?.claimed ? '补齐资料' : '更正资料';
    const standardEditHelp = supplement
      ? '只能补充缺失的资料，已有账号和名单状态不变。'
      : '保存更正后需要重新核实。修改名单不会更改已有账号。';
    const editHelp = legacyGaps(type, entry)
      ? '只补齐旧名单空项可保留原有注册资格。若改动已登记的资料，须重新核实。'
      : standardEditHelp;
    const verifyHelp = isRegistered(entry)
      ? '已关联账号，仅核实补齐的资料，不会开放新的注册名额。'
      : '请先对照名册核实本人资料。白名单仅限本人注册一次，岗位权限另行授予。';
    const verifyRule =
      {
        external: '请对照名册核实姓名、学号、清华邮箱和就读院系。四项均一致后方可通过审核。',
        teacher: `请确认姓名、所属院系和工作邮箱与名册一致，并检查教师类别。${teacherAccess}`,
        alumni: alumniCheck,
      }[type] || verifyHelp;
    const verifyConfirmation =
      {
        external: '我已核对姓名、学号、清华邮箱和就读院系，确认均与名册一致',
        alumni: '我已核对“THUEE人”小程序中的账号，确认姓名和入学年份均一致，并已核对培养阶段',
        teacher: '我已核对姓名、所属院系、工作邮箱和教师类别',
      }[type] || '我已核对真实身份及清华邮箱';
    const [title, submit, tip] = {
      add: ['单条录入', '提交待核实', rules[type]],
      addStage: [
        '添加学号',
        '确认添加',
        '新学号将关联到上方账号。保留原学号，不新建账号或授予权限。',
      ],
      classify: [
        '指定教师类别并审核',
        '确认类别并通过审核',
        `请对照院系任职名册核实姓名、所属院系和工作邮箱，再选择教师类别。提交后将直接通过审核。${teacherAccess}`,
      ],
      edit: [
        completing ? '补齐就读院系' : editTitle,
        supplement || legacyGaps(type, entry) ? '保存资料' : '保存并送核',
        teacherApplication(type, entry)
          ? `请对照院系任职名册核实姓名、所属院系和工作邮箱，再选择教师类别。工作邮箱已锁定。${teacherAccess}`
          : editHelp,
      ],
      verify: ['身份核实', '确认通过审核', verifyRule],
      recheck: [
        '恢复名单记录',
        '恢复并重新送核',
        '停用名单记录不影响已有账号登录。恢复后需重新核实，已注册的账号不能重复注册。',
      ],
      disable: ['停用名单记录', '确认停用', '停用后无法凭此记录注册。已有账号和历史记录均保留。'],
      view: ['查看资料', '', viewHelp(type, entry)],
    }[classifyTeacher ? 'classify' : action];
    return {
      title: `${names[type]} · ${title}`,
      submit,
      tip,
      fields: recordFields(state),
      stages: stageChoices(type, state.dialog),
      stageLabel:
        { teacher: '切换记录查看原始资料', alumni: '选择培养阶段和对应的入学年份' }[type] ||
        '切换记录查看各阶段资料',
      summary: recordSummary(type, state.dialog),
      confirm: classifyTeacher || action === 'verify' || action === 'addStage',
      confirmText: action === 'addStage' ? '我已核对新学号与原账号属于同一人' : verifyConfirmation,
      canAddStage: action === 'view' && canAddStage(type, entry),
      danger: action === 'disable',
      canEdit:
        !accountOnly(entry) &&
        !editing &&
        action !== 'disable' &&
        (!entry?.claimed || entry.status === 'incomplete' || supplement),
      editLabel: entry?.status === 'incomplete' || supplement ? '补齐资料' : '更正资料',
      canDisable:
        !accountOnly(entry) &&
        (!editing || completing) &&
        action !== 'disable' &&
        entry?.status !== 'disabled',
    };
  }

  function addStageRequest(type, entry, input) {
    if (!canAddStage(type, entry) || input.confirmed !== true) return null;
    const studentId = String(input.studentId ?? '').trim();
    if (!/^20\d{8}$/.test(studentId)) return { error: '请填写 20 开头的十位学号。' };
    if (
      entry.studentId === studentId ||
      stagesFor(entry).some((stage) => stage.studentId === studentId)
    )
      return { error: '此学号已关联该账号。' };
    return {
      path: `/${entry.id}`,
      params: { identityType: type },
      method: 'PATCH',
      body: {
        action: 'addStage',
        revision: accountOnly(entry) ? 0 : entry.revision,
        studentId,
        confirmed: true,
      },
    };
  }

  function recordRequest(state, input) {
    const {
      type,
      dialog: { action, entry, busy },
    } = state;
    if (busy) return null;
    if (action === 'addStage') return addStageRequest(type, entry, input);
    if (accountOnly(entry)) return null;
    if (action === 'edit' && needsTeacherDetails(type, entry)) {
      const { teacherType, confirmed } = input;
      if (typeof teacherType !== 'string' || !Object.hasOwn(teachers, teacherType))
        return { error: '请选择教师类别。' };
      if (confirmed !== true) return null;
      return {
        path: `/${entry.id}`,
        method: 'PATCH',
        params: { identityType: type },
        body: { action: 'verify', revision: entry.revision, teacherType, confirmed: true },
      };
    }
    if (!['add', 'edit', 'verify', 'recheck', 'disable'].includes(action)) return null;
    if (action === 'verify' && (!input.confirmed || entry.status !== 'pending')) return null;
    if (action === 'verify' && missingDepartment(type, entry))
      return { error: '请先补齐就读院系。' };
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
      ? `${result.imported} 条新增并通过审核，${result.activated} 条待核实记录通过审核。\n`
      : `${result.imported} 条新增，`;
    const updated = result.updated > 0 ? `补齐 ${result.updated} 条，` : '';
    return `${additions}${updated}${result.duplicates} 条重复`;
  }
  function importNotice(type, result, reviewed) {
    if (reviewed && !hasActivationCount(result))
      return '服务未返回通过审核的数量，请刷新名单核对状态，避免重复导入。';
    const next = reviewed ? `注册时仍需验证${fields[type].email}。` : '请核实新增记录。';
    return `${names[type]}名单已导入，${importSummary(result, reviewed)}。${next}`;
  }
  function importPreview(s, { version, file, reviewed = false, result }) {
    if (version !== s.dialog.version) return s;
    if (reviewed !== s.dialog.reviewed) return modal(s, { busy: false, preview: null });
    if (
      reviewed &&
      (!hasActivationCount(result) || typeof result.token !== 'string' || !result.token.trim())
    )
      return modal(s, {
        busy: false,
        preview: null,
        error: '白名单服务暂不支持导入已核实名单，请在服务更新后刷新页面并重新预检。',
      });
    return modal(s, {
      busy: false,
      preview: {
        file,
        reviewed,
        token: result.token,
        worksheetName: result.worksheetName,
        summary: importSummary(result, reviewed),
      },
    });
  }
  function uploadView({ type, dialog: { reviewed, preview } }) {
    const source = preview?.worksheetName
      ? `第一张工作表“${preview.worksheetName}”`
      : `${names[type]}白名单`;
    const reminder = reviewed
      ? `已停用的记录不恢复。注册仍需验证${fields[type].email}。`
      : '新增记录待核实，已有账号不受影响。';
    return {
      title: `${names[type]} · 批量导入`,
      rule:
        {
          student:
            '新名单须在同一行填齐姓名、学号和清华邮箱，三项必填。系统按学号匹配旧名单，只补齐空项。原有名单中仅有学号的本系学生也可直接注册，已有账号可正常登录。',
          teacher: `姓名、所属院系、工作邮箱和教师类别均为必填项。${teacherAccess}`,
          alumni: alumniImport,
        }[type] || rules[type],
      allowReviewed: canImportReviewed(type),
      reviewed,
      help: preview ? `${source}预检通过。\n${preview.summary}。\n${reminder}` : reminder,
      ready: Boolean(preview),
      label: reviewed ? '确认追加已核实名单' : '确认追加',
    };
  }
  function uploadRequest({ type, dialog }, { commit, file, reviewed = false }) {
    if (dialog.busy || dialog.action !== 'upload') return null;
    if (!file || !/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024)
      return { error: '请选择不超过 5 MB 的 .xlsx 文件。' };
    const { preview } = dialog;
    if (reviewed !== dialog.reviewed || (reviewed && !canImportReviewed(type)))
      return { error: '核实选项已变化，请重新预检本次文件。' };
    if (
      commit &&
      (!preview ||
        preview.file !== file ||
        preview.reviewed !== reviewed ||
        (reviewed && !preview.token))
    )
      return { error: '请重新预检本次文件。' };
    const token = reviewed && commit ? { token: preview.token } : {};
    return {
      path: '/import',
      method: 'POST',
      params: {
        identityType: type,
        mode: 'append',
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
    tempRequest,
    tempCredentials,
    tempView,
    uploadRequest,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.registrationWhitelistModel = api;
})();
