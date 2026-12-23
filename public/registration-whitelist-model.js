// All state transitions and view decisions are independent of browser and transport APIs.
(() => {
  const levels = { undergraduate: '本科生', master: '硕士生', doctor: '博士生' };
  const teachers = { management: '本系管理教师', teaching: '本系教学教师', other: '其他院系教师' };
  const names = { student: '本系学生', external: '外系学生', teacher: '教师', alumni: '系友' };
  const states = { pending: '待核实', incomplete: '待补齐资料', disabled: '名单已停用' };
  const registration = { claimed: '已注册', unclaimed: '未注册', conflict: '归属待核对' };
  const sourceLabel = (entry) => (entry.source === 'temp' ? '测试账号' : '白名单');
  const accountOnly = (entry) =>
    Boolean(entry?.accountOnly || entry?.id < 0 || entry?.status === 'account');
  const isRegistered = (entry) =>
    Boolean(entry?.claimed || entry?.accountMatch || accountOnly(entry));
  const legacyStudentRule = '原有名单按已登记项核对，缺项由本人注册时补齐，无需再次人工核实。';

  const student = {
    fullName: '姓名',
    studentId: '学号',
    email: '邮箱',
    entryYear: '入学年份',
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
      entryYear: '入学年份',
      educationLevel: '培养阶段',
      email: '长期邮箱',
    },
  };
  const rules = {
    student: '姓名、学号、邮箱三项必填且须同一行匹配。已有账号继续使用。',
    external: '姓名、学号、邮箱三项必填且须同一行匹配。无需选课或邀请。',
    teacher:
      '教师申请时填写姓名、所属院系和工作邮箱。管理员核对这三项并补齐教师类别。类别仅在后台维护，岗位权限另行授权。',
    alumni:
      '系友须在“THUEE人”小程序中有账号，且姓名与入学年份均与小程序记录一致，方可通过认证。请同时核对培养阶段和长期邮箱。原学号选填。',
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
    ...(isStudent(type) ? student : fields[type]),
    status: '注册状态',
    source: '来源',
  });
  const teacherApplication = (type, entry) => type === 'teacher' && entry?.source === 'application';
  const needsTeacherDetails = (type, entry) =>
    teacherApplication(type, entry) && entry.status === 'incomplete';
  const canSupplement = (type, entry) =>
    Boolean(
      entry?.claimed &&
      !accountOnly(entry) &&
      isStudent(type) &&
      !['disabled', 'incomplete'].includes(entry.status) &&
      (!entry.entryYear || !entry.educationLevel || (type === 'external' && !entry.department)),
    );
  const hasConflict = (entry) => !isRegistered(entry) && Boolean(entry?.accountConflict);
  function registrationKey(entry) {
    if (hasConflict(entry)) return 'conflict';
    return isRegistered(entry) ? 'claimed' : 'unclaimed';
  }
  function defaultAction(type, entry) {
    if (!entry) return 'add';
    if (accountOnly(entry)) return 'view';
    if (needsTeacherDetails(type, entry)) return 'edit';
    if (hasConflict(entry)) return 'view';
    return { pending: 'verify', disabled: 'recheck' }[entry.status] || 'view';
  }
  const stagesFor = (entry) => (entry?.stages?.length > 1 ? entry.stages : []);
  const numberCount = (stages) =>
    new Set(stages.map((item) => String(item.studentId ?? '').trim()).filter(Boolean)).size;
  function stageHint(type, entry) {
    const stages = stagesFor(entry);
    if (!stages.length) return '';
    const count = numberCount(stages);
    return isStudent(type) && count > 1 ? `共 ${count} 个学号` : `共 ${stages.length} 份记录`;
  }
  const canSwitchStage = (type, entry, action) =>
    ['view', 'verify', 'recheck'].includes(action) ||
    (action === 'edit' && needsTeacherDetails(type, entry));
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
    const notice =
      messages[action] ||
      (needsTeacherDetails(type, entry) ? '教师类别已补齐，请核实资料。' : edit);
    const next = open(s);
    if (action === 'add' || action === 'upload')
      return { ...filter(next, { search: request.body?.email }), notice };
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
    addStage: (s) =>
      !s.dialog.busy && s.dialog.action === 'view' && canAddStage(s.type, s.dialog.entry)
        ? open(s, 'addStage', s.dialog.entry)
        : s,
    upload: (s) => open(s, 'upload'),
    mode: (s, e) =>
      modal(s, {
        mode: e.mode,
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
  function header({ type, order }) {
    const teacher = type === 'teacher';
    const sortable = isStudent(type) ? 'studentId' : 'fullName';
    const category = isStudent(type) ? '阶段与生源' : '培养阶段';
    const rule =
      type === 'student'
        ? `新名单须在同一行填齐姓名、学号和邮箱。${legacyStudentRule}`
        : rules[type];
    return {
      rule: isStudent(type)
        ? `${rule} 学号第 5、6 位的 01、21、31 分别表示本科、硕士、博士。08 标记国际生，培养阶段另记。同一账号的多个学号可在详情中切换。`
        : rule,
      search: teacher ? '姓名、用户名、院系或邮箱' : '姓名、用户名、学号或邮箱',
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
      [isStudent(type) ? 'studentId' : 'fullName']: stageHint(type, entry),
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
    const action =
      (inbox && { verify: '核实', edit: '补齐类别' }[defaultAction(type, entry)]) || '查看';
    return {
      cells,
      action,
      aria: `${action} ${values.fullName || entry.studentId || entry.email}`,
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
    alumniId: { inputMode: 'numeric', pattern: '[0-9]{1,10}', placeholder: '不超过 10 位的数字' },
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
      const value = entry?.[key] || fallbackName || '';
      const choices = { teacherType: teachers, educationLevel: levels }[key];
      const required = !optional(type, key);
      const locked =
        !editing ||
        Boolean(entry?.claimed && value) ||
        (key === 'email' && teacherApplication(type, entry));
      const format = key === 'studentId' && type === 'alumni' ? 'alumniId' : key;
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
          ...formats[format],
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
    return activeLegacyStudent(type, entry)
      ? `${legacyStudentRule}注册时仍需验证邮箱。`
      : '首次注册须通过白名单核对并验证邮箱。';
  }
  function stageChoices(type, { entry, action, version }) {
    if (!canSwitchStage(type, entry, action)) return [];
    const records = stagesFor(entry);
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
      number: isStudent(type) ? stage.studentId || '学号未登记' : stage.email || '邮箱未登记',
    }));
  }
  function recordSummary(type, { action, entry }) {
    if (!entry) return '先录入白名单，再核实资料。';
    if (action === 'addStage') return [entry.fullName, entry.studentId, entry.email].join(' · ');
    return [
      sourceLabel(entry),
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
    const completing = needsTeacherDetails(type, entry);
    const supplement = canSupplement(type, entry);
    const editTitle = entry?.claimed ? '补齐资料' : '更正资料';
    const editHelp = supplement
      ? '只能补充缺失的资料，已有账号和名单状态不变。'
      : '保存更正后需要重新核实。修改名单不会更改已有账号。';
    const verifyHelp = isRegistered(entry)
      ? '已关联账号，仅核实补齐的资料，不会开放新的注册名额。'
      : '请先对照名册核实本人资料。白名单仅限本人注册一次，岗位权限另行授予。';
    const verifyRule =
      {
        teacher: '请确认姓名、所属院系和工作邮箱与名册一致，并检查教师类别。岗位权限另行授予。',
        alumni: rules.alumni,
      }[type] || verifyHelp;
    const verifyConfirmation =
      type === 'alumni'
        ? '我已核对“THUEE人”小程序中的账号，确认姓名和入学年份均一致，并已核对长期邮箱'
        : '我已核对真实身份及预留邮箱';
    const [title, submit, tip] = {
      add: ['单条录入', '提交待核实', rules[type]],
      addStage: [
        '添加学号',
        '确认添加',
        '新学号将关联到上方账号。保留原学号，不新建账号或授予权限。',
      ],
      edit: [
        completing ? '补齐教师类别' : editTitle,
        supplement ? '保存资料' : '保存并送核',
        teacherApplication(type, entry)
          ? '请对照院系任职名册核实姓名、所属院系和工作邮箱，再选择教师类别。申请邮箱已锁定。'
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
    }[action];
    return {
      title: `${names[type]} · ${title}`,
      submit,
      tip,
      fields: recordFields(state),
      stages: stageChoices(type, state.dialog),
      stageLabel: isStudent(type) ? '切换记录查看各阶段资料' : '切换记录查看原始资料',
      summary: recordSummary(type, state.dialog),
      confirm: action === 'verify' || action === 'addStage',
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
    if (!['add', 'edit', 'verify', 'recheck', 'disable'].includes(action)) return null;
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
      ? `${result.imported} 条新增并通过审核，${result.activated} 条待核实记录通过审核。\n`
      : `${result.imported} 条新增，`;
    return `${additions}${result.duplicates} 条重复，${result.deactivate ?? 0} 条停用`;
  }
  function importNotice(type, result, reviewed) {
    if (reviewed && !hasActivationCount(result))
      return '服务未返回通过审核的数量，请刷新名单核对状态，避免重复导入。';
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
        error: '白名单服务暂不支持导入已核实名单，请在服务更新后刷新页面并重新预检。',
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
    const impact = replace
      ? `白名单中已通过审核但未列入第一张工作表的记录将停用，已有账号和注册记录保留。\n`
      : '';
    const reminder = reviewed
      ? '已停用的记录不恢复。注册仍需验证邮箱。'
      : '新增记录待核实，已有账号不受影响。';
    const label = replace ? '确认替换本名单' : '确认追加';
    const reviewedLabel = replace ? '确认替换已核实名单' : '确认追加已核实名单';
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
      return { error: '核实选项已变化，请重新预检本次文件。' };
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
