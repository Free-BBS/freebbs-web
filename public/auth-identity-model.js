// Identity policy. The browser adapter supplies plain values and executes the returned plans.
(function exposeAuthIdentityModel() {
  // Only freeze objects created in this module. No reference supplied by a caller is frozen.
  function immutable(record) {
    const freezeValue = (value) => {
      if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
      return value && typeof value === 'object' ? immutable(value) : value;
    };
    return Object.freeze(
      Object.fromEntries(Object.entries(record).map(([key, value]) => [key, freezeValue(value)])),
    );
  }

  const alumniRequirement =
    '请先在“THUEE人”小程序注册账号。此处填写的姓名和入学年份须与小程序登记信息一致，才能通过系友认证。';
  const identities = immutable({
    student: {
      label: '本系学生',
      fields: ['auth-student-id'],
      login: '已有本系学生账号可直接登录。',
      register:
        '请填写姓名、学号和邮箱。原有白名单只核对已登记项，缺项在注册时补齐，无需再次申请。',
    },
    external: {
      label: '外系学生',
      fields: ['auth-student-id'],
      login: '使用本人账号登录，首次注册无需选课或邀请。',
      register: '请用外系学生白名单登记的姓名、学号和邮箱核验身份，无需选课或邀请。',
    },
    teacher: {
      label: '教师',
      emailLabel: '工作邮箱',
      emailPlaceholder: '请输入本人的工作邮箱',
      loginPlaceholder: '教师账号或已绑定邮箱',
      fields: ['auth-department'],
      login: '请使用教师账号或已绑定的工作邮箱登录。',
      register: '请按教师白名单填写姓名、所属院系和工作邮箱。',
      request: '请填写姓名、所属院系和工作邮箱。管理员核实后，您可使用该邮箱注册。',
    },
    alumni: {
      label: '系友',
      nameLabel: '在校姓名',
      emailLabel: '预留长期邮箱',
      numberLabel: '原学号（选填）',
      numberPlaceholder: '不记得可留空',
      fields: ['auth-student-id', 'auth-education-level', 'auth-entry-year'],
      login: '请使用本人账号或已绑定的长期邮箱登录。',
      register: alumniRequirement,
      request: `${alumniRequirement}申请通过后，请返回此处注册。`,
    },
  });

  const dataKeys = Object.freeze({
    'auth-full-name': 'fullName',
    'auth-student-id': 'studentId',
    'auth-email': 'email',
    'auth-department': 'department',
    'auth-education-level': 'educationLevel',
    'auth-entry-year': 'entryYear',
  });
  const clean = (value) => String(value ?? '').trim();
  const agreementId = 'auth-community-agreement';
  const extraFields = Object.freeze([
    ...new Set(Object.values(identities).flatMap(({ fields }) => fields)),
  ]);
  const typeFor = (key) =>
    Object.prototype.hasOwnProperty.call(identities, key) ? key : 'student';

  function fromLocation(mode, { pathname, search, hash }) {
    const params = new URLSearchParams(search);
    const type = pathname === '/teacher-login' ? 'teacher' : typeFor(params.get('identity'));
    const registration = mode === 'register';
    return Object.freeze({
      mode,
      type,
      requesting: registration && params.get('request') === '1',
      invitation:
        registration && type === 'student'
          ? (new URLSearchParams(hash?.slice(1)).get('training-invite') ?? undefined)
          : undefined,
      challenge: undefined,
    });
  }

  function toggleApplication(state) {
    return Object.freeze({ ...state, requesting: state.mode === 'register' && !state.requesting });
  }
  function withChallenge(state, required) {
    return Object.freeze({
      ...state,
      challenge: typeof required === 'boolean' ? required : undefined,
    });
  }

  function describe({ type, mode, requesting, invitation }) {
    const identity = identities[type];
    const titles = {
      login: '登录',
      register: requesting ? '白名单申请' : '注册',
      remake: '找回密码',
    };
    const pending = {
      login: '正在登录...',
      register: requesting ? '正在提交申请...' : '正在注册...',
      remake: '正在重设密码...',
    };
    const note = requesting
      ? identity.request || '填写真实身份信息并阅读社区公约后提交。经办人核实后，请回到此处注册。'
      : identity.register;
    const identityFields = ['auth-full-name', ...identity.fields, 'auth-email'];
    const registrationFields = [
      'auth-username',
      ...identityFields,
      'auth-email-code',
      'auth-password',
      'auth-password-confirm',
      agreementId,
    ];
    return immutable({
      title: identity.label + titles[mode],
      pending: pending[mode],
      login: identity.login,
      loginPlaceholder: identity.loginPlaceholder || '',
      eligibility: note + (invitation ? '学培部邀请仍须核对本系学生白名单。' : ''),
      emailLabel: identity.emailLabel || '预留邮箱',
      emailPlaceholder: identity.emailPlaceholder || '',
      nameLabel: identity.nameLabel || '姓名',
      numberLabel: identity.numberLabel || '学号',
      numberPlaceholder: identity.numberPlaceholder || '20 开头的 10 位数字',
      sectionTitle: requesting ? '申请人信息' : '核验身份',
      toggle: requesting ? '返回注册' : '申请加入白名单',
      submit: requesting ? '提交白名单申请' : '同意公约并注册',
      optionalFields: extraFields.map((id) => ({
        id,
        active: identity.fields.includes(id),
        required: identity.fields.includes(id) && !(type === 'alumni' && id === 'auth-student-id'),
      })),
      identityFields,
      registrationFields,
      submitFields: requesting ? [...identityFields, agreementId] : registrationFields,
    });
  }

  function authLink(state, { href, origin, next }) {
    const target = new URL(href, origin);
    const path = target.pathname;
    if (target.origin !== origin || !['/login', '/register', '/remake'].includes(path)) return href;
    const type = typeFor(target.searchParams.get('identity') || state.type);
    const params = new URLSearchParams({
      identity: type,
      ...(path === '/register' && state.requesting ? { request: '1' } : {}),
      ...(next ? { next } : {}),
    });
    // A student invitation stays out of the query string and other portals.
    const fragment =
      state.invitation && type === 'student' && path === '/register'
        ? `#${new URLSearchParams({ 'training-invite': state.invitation })}`
        : '';
    return `${path}?${params}${fragment}`;
  }

  function loginBody(state, { identifier, password, newPassword }, acknowledgement) {
    return Object.freeze({
      identifier: clean(identifier),
      password,
      ...acknowledgement,
      identityType: state.type,
      ...(state.type === 'teacher' ? { teacherLogin: true } : {}),
      ...(newPassword !== undefined ? { newPassword } : {}),
    });
  }

  function validationErrors(type, fields, values) {
    const value = (id) => String(values[id] ?? '');
    const alumni = type === 'alumni';
    const studentNumber = alumni ? /^\d{0,10}$/ : /^20\d{8}$/;
    const invalidNumber = alumni
      ? '原学号须为最多 10 位数字，也可以留空'
      : '学号必须是 20 开头的 10 位数字';
    const errors = {
      'auth-username': /^[A-Za-z0-9_]{3,64}$/.test(value('auth-username').trim())
        ? ''
        : '用户名须为 3 至 64 位英文字母、数字或下划线',
      'auth-full-name':
        value('auth-full-name').trim() && value('auth-full-name').trim().length <= 64
          ? ''
          : '请输入姓名，且长度不超过 64 个字符',
      'auth-student-id': studentNumber.test(value('auth-student-id').trim()) ? '' : invalidNumber,
      'auth-department':
        value('auth-department').trim() && value('auth-department').trim().length <= 128
          ? ''
          : '请输入所属院系，最多 128 个字符',
      'auth-education-level': ['undergraduate', 'master', 'doctor'].includes(
        value('auth-education-level'),
      )
        ? ''
        : '请选择在系培养阶段',
      'auth-entry-year': /^(19|20)\d{2}$/.test(value('auth-entry-year').trim())
        ? ''
        : '请填写“THUEE人”小程序登记的四位入学年份，如 2018',
      'auth-email':
        value('auth-email').trim().length <= 128 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value('auth-email').trim())
          ? ''
          : '请输入有效邮箱地址，且长度不超过 128 个字符',
      'auth-email-code': /^\d{6}$/.test(value('auth-email-code').trim())
        ? ''
        : '请输入 6 位邮箱验证码',
      'auth-password': value('auth-password').length >= 6 ? '' : '密码长度至少为 6 位',
      'auth-password-confirm':
        value('auth-password-confirm') && value('auth-password') === value('auth-password-confirm')
          ? ''
          : '两次输入的密码不一致',
      'auth-community-agreement': values[agreementId] === true ? '' : '请先阅读并同意社区公约',
    };

    return Object.freeze(
      Object.fromEntries(fields.filter((id) => errors[id]).map((id) => [id, errors[id]])),
    );
  }

  function registrationPlan(state, values, { mail = false, agreementVersion } = {}) {
    const view = describe(state);
    const fields = mail ? view.identityFields : view.submitFields;
    const errors = validationErrors(state.type, fields, values);
    if (Object.keys(errors).length) return Object.freeze({ fields, errors });
    const identity = {
      identityType: state.type,
      ...Object.fromEntries(
        view.identityFields
          .filter((id) => clean(values[id]))
          .map((id) => [dataKeys[id], clean(values[id])]),
      ),
    };
    const invitation = state.invitation !== undefined ? { trainingInvite: state.invitation } : {};
    const consent = {
      communityAgreementAccepted: true,
      communityAgreementVersion: agreementVersion,
    };
    const plan = (path, body) => Object.freeze({ fields, errors, path, body: Object.freeze(body) });
    if (mail) return plan('/auth/send-email-code', { ...identity, ...invitation });
    if (state.requesting) return plan('/auth/whitelist-request', { ...identity, ...consent });
    return plan('/auth/register', {
      ...identity,
      ...consent,
      ...invitation,
      username: clean(values['auth-username']),
      emailCode: clean(values['auth-email-code']),
      password: values['auth-password'],
    });
  }

  // Unknown settings after a reload require a fresh lookup before sending a password.
  function registrationStep(state, options) {
    if (state.requesting) return 'apply';
    if (state.challenge === undefined && options === undefined) return 'lookup';
    return (state.challenge ?? options?.registrationChallengeRequired) === false
      ? 'submit'
      : 'challenge';
  }

  function registrationError(state, { status, code, message }, sent, current) {
    if (state.mode !== 'register' || !Number.isInteger(status) || status >= 500) return null;
    const { identityFields, registrationFields, submitFields } = describe(state);
    const mappings = [
      [/院系/, 'auth-department'],
      [/培养阶段/, 'auth-education-level'],
      [/年份/, 'auth-entry-year'],
      [/邮箱验证码/, 'auth-email-code'],
      [/用户名/, 'auth-username'],
      [/学号/, 'auth-student-id'],
      [/姓名/, 'auth-full-name'],
      [/邮箱/, 'auth-email'],
      [/密码/, 'auth-password'],
      [/社区公约/, agreementId],
    ];
    const fallback =
      mappings.find(([pattern]) => pattern.test(message))?.[1] ||
      (status === 429 ? 'auth-email-code' : undefined);
    const matches = [
      [/^community_agreement_/.test(code), [agreementId]],
      [
        ['registration_not_whitelisted', 'registration_identity_claimed'].includes(code),
        identityFields,
      ],
      [
        /用户名、学号或邮箱已存在/.test(message),
        ['auth-username', 'auth-student-id', 'auth-email'].filter((id) =>
          registrationFields.includes(id),
        ),
      ],
    ];
    const fields = matches.find(([matched]) => matched)?.[1] || [fallback];
    if (!fields.every((id) => submitFields.includes(id))) return null;
    const stale = sent && fields.some((id) => sent[id] !== current[id]);
    const mismatch = !stale && !state.requesting && code === 'registration_not_whitelisted';
    const mismatchHint =
      state.type === 'alumni'
        ? `未匹配到有效白名单，尚未登记可申请加入白名单。${alumniRequirement}`
        : '未匹配到有效白名单。请核对身份和填写的信息，尚未登记可申请加入白名单。';
    return immutable({
      fields: stale ? [] : fields,
      message: mismatch ? '请核对白名单登记信息' : message || '请求失败',
      hint: mismatch ? mismatchHint : '',
    });
  }

  function mailStatus(state, sent, current, message) {
    const changed = sent && describe(state).identityFields.some((id) => sent[id] !== current[id]);
    return changed ? '身份信息已更改，请重新获取验证码' : message || '验证码已发送';
  }

  const api = Object.freeze({
    fromLocation,
    toggleApplication,
    withChallenge,
    describe,
    authLink,
    loginBody,
    registrationPlan,
    registrationStep,
    registrationError,
    mailStatus,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.freeBbsAuthIdentity = api;
})();
