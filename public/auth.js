const API_BASE_URL = (() => {
  if (window.FREEBBS_API_BASE) return window.FREEBBS_API_BASE;
  if (window.location.protocol === 'file:') return 'http://127.0.0.1:3001/api';
  // The frontend server forwards /api to the backend, including local development.
  return `${window.location.origin}/api`;
})();

const STORAGE_KEY = 'free_bbs_auth_token';
const THEME_STORAGE_KEY = 'free_bbs_theme_mode';

const authForm = document.getElementById('auth-page-form');
const authMode = authForm?.dataset.authMode;
const model = window.freeBbsAuthIdentity;
const requestToggle = document.getElementById('auth-request-toggle');
// This adapter owns the current immutable page value and the browser controls.
const { pathname, search, hash } = window.location;
let authState = model.fromLocation(authMode, { pathname, search, hash });
const { identityFields, registrationFields } = model.describe(authState);

const authMessage = document.getElementById('auth-message');
const authSubmit = document.getElementById('auth-submit');
const sendEmailCodeButton = document.getElementById('send-email-code');
const EMAIL_CODE_RESEND_SECONDS = 60;
let emailCodeCountdownTimer = null;
let emailCodeCountdownUntil = 0;
let emailCodeSending = false;
const EMAIL_CODE_COOLDOWN_KEY = `free_bbs_email_code_cooldown:${authForm?.dataset.authMode || ''}`;

function getStoredThemeMode() {
  if (window.freeBbsTheme) return window.freeBbsTheme.getCurrentMode();
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return document.body.classList.contains('theme-light') ? 'light' : 'dark';
  }
}

function applyThemeMode(mode) {
  if (window.freeBbsTheme) {
    window.freeBbsTheme.applyMode(mode);
    return;
  }
  const normalizedMode = mode === 'light' ? 'light' : 'dark';
  document.body.classList.toggle('theme-light', normalizedMode === 'light');
  document.body.classList.toggle('theme-dark', normalizedMode !== 'light');
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    const isLight = normalizedMode === 'light';
    button.setAttribute('aria-pressed', String(isLight));
    button.innerHTML = `
      <img class="nav-icon theme-toggle-icon" src="/assets/icons/${isLight ? 'moon' : 'sun'}.svg" alt="" aria-hidden="true" />
      <span>${isLight ? '暗色模式' : '明亮模式'}</span>
    `;
    button.setAttribute('aria-label', isLight ? '切换到暗色模式' : '切换到明亮模式');
  });
}

function applyThemeModeWithTransition(mode, event) {
  const button = event?.currentTarget;

  button?.classList.add('is-theme-switching');
  applyThemeMode(mode);

  if (button) {
    window.setTimeout(() => {
      button.classList.remove('is-theme-switching');
    }, 620);
  }
}

function toggleThemeMode(event) {
  const nextMode = document.body.classList.contains('theme-light') ? 'dark' : 'light';
  if (window.freeBbsTheme) window.freeBbsTheme.saveMode(nextMode);
  else {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextMode);
    } catch {
      // Changing the current page does not require storage permission.
    }
  }
  applyThemeModeWithTransition(nextMode, event);
}

function initializeThemeMode() {
  if (document.querySelector('[data-theme-toggle]')) {
    applyThemeMode(getStoredThemeMode());
    return;
  }

  const button = document.createElement('button');
  button.className = 'theme-toggle auth-theme-toggle';
  button.type = 'button';
  button.dataset.themeToggle = 'true';
  button.addEventListener('click', toggleThemeMode);
  document.body.appendChild(button);
  applyThemeMode(getStoredThemeMode());
}

function setMessage(message) {
  authMessage.textContent = message || '';
}

function renderEligibilityNote(hint = '') {
  const note = document.getElementById('registration-eligibility-note');
  note.dataset.mismatch = String(Boolean(hint));
  note.textContent = hint || model.describe(authState).eligibility;
  if (hint) note.scrollIntoView?.({ block: 'center' });
}

function renderIdentityPage(state) {
  const view = model.describe(state);
  document.title = `FREE BBS · ${view.title}`;
  document.getElementById('auth-page-title').textContent = view.title;
  if (state.mode === 'login') {
    document.getElementById('auth-login-note').textContent = view.login;
    document.getElementById('auth-identifier').placeholder = view.loginPlaceholder;
    return;
  }

  for (const { id, active, required } of view.optionalFields) {
    document.getElementById(`${id}-field`).hidden = !active;
    const input = document.getElementById(id);
    input.disabled = !active;
    input.required = required;
  }
  document.getElementById('auth-full-name-label').textContent = view.nameLabel;
  document.getElementById('auth-email-label').textContent = view.emailLabel;
  document.getElementById('auth-email').placeholder = view.emailPlaceholder;
  document.getElementById('auth-student-id-label').textContent = view.numberLabel;
  document.getElementById('auth-student-id').placeholder = view.numberPlaceholder;
  document.getElementById('auth-identity-title').textContent = view.sectionTitle;
  for (const id of ['auth-privacy-after', 'auth-code-field', 'auth-account-fields']) {
    document.getElementById(id).hidden = state.requesting;
  }
  for (const id of ['auth-email-code', 'auth-username', 'auth-password', 'auth-password-confirm']) {
    document.getElementById(id).disabled = state.requesting;
  }
  requestToggle.textContent = view.toggle;
  requestToggle.setAttribute('aria-pressed', String(state.requesting));
  authSubmit.textContent = view.submit;
  renderEligibilityNote();
}

function initializeIdentityPage() {
  if (!['login', 'register'].includes(authMode)) return;
  for (const link of document.querySelectorAll('.auth-identities a')) {
    if (link.dataset.identity === authState.type) {
      link.setAttribute('aria-current', 'page');
      link.addEventListener('click', (event) => event.preventDefault());
    }
  }
  renderIdentityPage(authState);
  requestToggle?.addEventListener('click', () => {
    if (authSubmit.disabled || emailCodeSending) return;
    authState = model.toggleApplication(authState);
    renderIdentityPage(authState);
    initializeAuthReturnLinks();
    if (window.history?.replaceState) {
      const href = model.authLink(authState, {
        href: window.location.href,
        origin: window.location.origin,
        next: activityReturnPath(),
      });
      window.history.replaceState(window.history.state, '', href);
    }
    for (const id of registrationFields) clearRegistrationFieldError(id);
    document.getElementById('auth-community-agreement').checked = false;
    setEmailCodeStatus('');
    document.getElementById('auth-full-name').focus();
  });
}

const registrationErrorGroups = new Map();

function clearRegistrationFieldError(id) {
  const group = registrationErrorGroups.get(id) || [id];
  if (group.length > 1 && identityFields.includes(id)) renderEligibilityNote();
  for (const fieldId of group) {
    const input = document.getElementById(fieldId);
    const message = document.getElementById(`${fieldId}-error`);
    if (input) input.setAttribute('aria-invalid', 'false');
    if (message) {
      message.textContent = '';
      message.hidden = true;
    }
    registrationErrorGroups.delete(fieldId);
  }
}

function setRegistrationFieldError(ids, message) {
  const fields = Array.isArray(ids) ? ids : [ids];
  for (const id of fields) {
    const input = document.getElementById(id);
    const hint = document.getElementById(`${id}-error`);
    if (!input || !hint) continue;
    input.setAttribute('aria-invalid', 'true');
    hint.textContent = message;
    hint.hidden = false;
    registrationErrorGroups.set(id, fields);
  }
}

function registrationSnapshot() {
  return Object.fromEntries(
    registrationFields.map((id) => {
      const input = document.getElementById(id);
      return [id, id === 'auth-community-agreement' ? input?.checked : input?.value];
    }),
  );
}

function prepareRegistration(values, mail = false) {
  const plan = model.registrationPlan(authState, values, {
    mail,
    agreementVersion: document.getElementById('auth-community-agreement').dataset.version,
  });
  for (const id of plan.fields) clearRegistrationFieldError(id);
  const invalid = Object.entries(plan.errors);
  for (const [id, message] of invalid) setRegistrationFieldError(id, message);
  if (invalid.length) document.getElementById(invalid[0][0])?.focus();
  return invalid.length ? null : plan;
}

function showRegistrationError(error, snapshot) {
  if (authMode !== 'register') return false;
  const feedback = model.registrationError(authState, error, snapshot, registrationSnapshot());
  if (!feedback) return false;
  setRegistrationFieldError(feedback.fields, feedback.message);
  setMessage('');
  document.getElementById(feedback.fields[0])?.focus();
  if (feedback.hint) renderEligibilityNote(feedback.hint);
  return true;
}

function setEmailCodeStatus(message) {
  const status = document.getElementById('auth-email-code-status');
  if (authForm?.dataset.authMode !== 'register' || !status) {
    setMessage(message);
    return;
  }
  status.textContent = message || '';
  status.hidden = !message;
  setMessage('');
}

if (authForm?.dataset.authMode === 'register') {
  for (const id of registrationFields) {
    const input = document.getElementById(id);
    const clear = () => {
      clearRegistrationFieldError(id);
      if (id === 'auth-password') clearRegistrationFieldError('auth-password-confirm');
      if (identityFields.includes(id)) {
        document.getElementById('auth-email-code').value = '';
        setEmailCodeStatus('');
      }
    };
    input?.addEventListener('input', clear);
    input?.addEventListener('change', clear);
  }
}

function refreshEmailCodeCountdown() {
  if (!sendEmailCodeButton) return;
  const remaining = Math.max(0, Math.ceil((emailCodeCountdownUntil - Date.now()) / 1000));
  if (!remaining) {
    window.clearInterval(emailCodeCountdownTimer);
    emailCodeCountdownTimer = null;
    emailCodeCountdownUntil = 0;
    try {
      window.sessionStorage.removeItem(EMAIL_CODE_COOLDOWN_KEY);
    } catch {
      /* The in-memory deadline still works when storage is blocked. */
    }
  }
  sendEmailCodeButton.disabled = emailCodeSending || remaining > 0;
  sendEmailCodeButton.textContent = remaining ? `${remaining} s 后重发` : '发送验证码';
}

function setEmailCodeButtonCountdown(seconds) {
  if (!sendEmailCodeButton) return;
  window.clearInterval(emailCodeCountdownTimer);
  emailCodeCountdownUntil = Date.now() + Math.max(0, Number(seconds) || 0) * 1000;
  try {
    window.sessionStorage.setItem(EMAIL_CODE_COOLDOWN_KEY, String(emailCodeCountdownUntil));
  } catch {
    /* Storage is optional; server-side resend throttling remains authoritative. */
  }
  refreshEmailCodeCountdown();
  if (emailCodeCountdownUntil > Date.now())
    emailCodeCountdownTimer = window.setInterval(refreshEmailCodeCountdown, 1000);
}

function initializeEmailCodeCountdown() {
  if (!sendEmailCodeButton) return;
  try {
    const until = Number(window.sessionStorage.getItem(EMAIL_CODE_COOLDOWN_KEY));
    const remaining = until - Date.now();
    if (
      Number.isFinite(remaining) &&
      remaining > 0 &&
      remaining <= EMAIL_CODE_RESEND_SECONDS * 1000
    )
      setEmailCodeButtonCountdown(remaining / 1000);
    else refreshEmailCodeCountdown();
  } catch {
    refreshEmailCodeCountdown();
  }
  document.addEventListener?.('visibilitychange', refreshEmailCodeCountdown);
  window.addEventListener?.('focus', refreshEmailCodeCountdown);
  window.addEventListener?.('pageshow', refreshEmailCodeCountdown);
}

async function callApi(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      payload.detail ? `${payload.message}：${payload.detail}` : payload.message || '请求失败',
    );
    error.status = response.status;
    error.code = payload.code;
    throw error;
  }

  return payload;
}

function resetIdentity() {
  const method = document.getElementById('auth-reset-method')?.value || 'studentId';
  return method === 'username'
    ? { identifier: document.getElementById('auth-reset-identifier').value.trim() }
    : { studentId: document.getElementById('auth-student-id').value.trim() };
}

document.getElementById('auth-reset-method')?.addEventListener('change', (event) => {
  const username = event.target.value === 'username';
  document.getElementById('auth-reset-username-field').hidden = !username;
  document.getElementById('auth-reset-student-field').hidden = username;
  const identifier = document.getElementById('auth-reset-identifier');
  const studentId = document.getElementById('auth-student-id');
  identifier.disabled = !username;
  identifier.required = username;
  studentId.disabled = username;
  studentId.required = !username;
});

function post(path, body) {
  return callApi(path, { method: 'POST', body: JSON.stringify(body) });
}

async function submitRegistration(state, { path, body }) {
  // A code issued before a reload has no in-memory challenge setting.
  const options =
    model.registrationStep(state) === 'lookup'
      ? await callApi('/auth/registration-options', { method: 'GET', cache: 'no-store' })
      : undefined;
  if (model.registrationStep(state, options) === 'submit') return post(path, body);
  if (!window.freeBbsAuthChallenge) throw new Error('注册验证未加载，请刷新页面后重试');
  setMessage('请在弹窗中完成实验验证');
  return window.freeBbsAuthChallenge.run({
    mode: 'register',
    identity: body.email,
    agreementVersion: body.communityAgreementVersion,
    request: callApi,
    submit: (captcha) => post(path, { ...body, captcha }),
  });
}

async function submitLogin(state) {
  if (!window.freeBbsPrivacy) throw new Error('隐私政策未加载，请刷新后重试');
  const setup = document.getElementById('teacher-setup');
  const changing = setup && !setup.hidden && setup.dataset?.active === 'yes';
  const newPassword = changing ? document.getElementById('teacher-new').value : undefined;
  if (changing && newPassword !== document.getElementById('teacher-confirm').value)
    throw new Error('两次输入的个人密码不一致');
  const credentials = {
    identifier: document.getElementById('auth-identifier').value,
    password: document.getElementById('auth-password').value,
    newPassword,
  };
  return post(
    '/auth/login',
    model.loginBody(state, credentials, await window.freeBbsPrivacy.loginAcknowledgement()),
  );
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  if (authSubmit.disabled) return;
  const state = authState;
  const { mode } = state;
  const submittedFields = mode === 'register' ? registrationSnapshot() : null;
  const plan = submittedFields && prepareRegistration(submittedFields);
  if (submittedFields && !plan) {
    setMessage('');
    return;
  }
  authSubmit.disabled = true;
  if (requestToggle) requestToggle.disabled = true;
  setMessage(model.describe(state).pending);

  try {
    if (mode === 'register' && model.registrationStep(state) === 'apply') {
      const result = await post(plan.path, plan.body);
      setMessage(result.message || '白名单申请已提交，核实通过后请返回注册。');
      return;
    }
    const initialAuthToken = localStorage.getItem(STORAGE_KEY);
    if (mode === 'remake') {
      const studentId = document.getElementById('auth-student-id').value.trim();
      const password = document.getElementById('auth-password').value;
      const passwordConfirm = document.getElementById('auth-password-confirm').value;

      if (Object.hasOwn(resetIdentity(), 'identifier') && !resetIdentity().identifier) {
        throw new Error('请输入登录用户名');
      }
      if (!Object.hasOwn(resetIdentity(), 'identifier') && !/^20\d{8}$/.test(studentId)) {
        throw new Error('学号必须是 20 开头的 10 位数字');
      }

      if (password !== passwordConfirm) {
        throw new Error('两次输入的密码不一致');
      }
    }

    const submit = {
      login: () => submitLogin(state),
      register: () => submitRegistration(state, plan),
      remake: () =>
        post('/auth/reset-password', {
          ...resetIdentity(),
          email: document.getElementById('auth-email').value.trim(),
          emailCode: document.getElementById('auth-email-code').value.trim(),
          password: document.getElementById('auth-password').value,
        }),
    };
    const payload = await submit[mode]();

    if (!payload) {
      setMessage('已取消验证，填写内容已保留。');
      return;
    }
    if (localStorage.getItem(STORAGE_KEY) !== initialAuthToken) {
      throw new Error('登录状态已在其他页面更改，请刷新后重新操作。');
    }
    if (localStorage.getItem(STORAGE_KEY) !== payload.token) {
      try {
        sessionStorage.removeItem('freebbs_activity_receipts_v2');
      } catch {
        /* Storage may be blocked. */
      }
    }
    localStorage.setItem(STORAGE_KEY, payload.token);
    if (!window.freeBbsPrivacy) throw new Error('隐私政策未加载，请刷新后重试');
    await window.freeBbsPrivacy.ensureAccepted(payload.token, payload.privacyPolicy);
    if (payload.user?.requiresUsernameChange) {
      await window.freeBbsAccount.requireValidUsername(payload.user);
    }
    window.location.href =
      (payload.teacherActivated ? '/teacher#profile' : '') ||
      activityReturnPath() ||
      (window.matchMedia?.('(max-width: 900px)').matches ? '/discussion' : '/');
  } catch (error) {
    if (error.code === 'teacher_setup') {
      const setup = document.getElementById('teacher-setup');
      setup.hidden = false;
      setup.dataset.active = 'yes';
      setup.querySelectorAll('input').forEach((input) => {
        input.required = true;
      });
      authSubmit.textContent = '设置密码并登录';
      document.getElementById('teacher-new').focus();
    }
    if (error.code === 'privacy_declined')
      window.freeBbsPrivacy?.clearDeclinedSession(error.sessionToken);
    if (!showRegistrationError(error, submittedFields)) setMessage(error.message);
  } finally {
    authSubmit.disabled = false;
    if (requestToggle) requestToggle.disabled = emailCodeSending;
  }
}

async function handleSendEmailCode() {
  const emailInput = document.getElementById('auth-email');
  const studentIdInput = document.getElementById('auth-student-id');
  const mode = authForm.dataset.authMode;

  if (
    authSubmit.disabled ||
    authState.requesting ||
    emailCodeSending ||
    emailCodeCountdownUntil > Date.now()
  ) {
    return;
  }
  const submittedFields = mode === 'register' ? registrationSnapshot() : null;
  const plan = submittedFields && prepareRegistration(submittedFields, true);
  if (submittedFields && !plan) {
    setEmailCodeStatus('');
    return;
  }
  if (mode === 'register') clearRegistrationFieldError('auth-email-code');

  if (!emailInput || !emailInput.value.trim()) {
    setMessage('请先输入邮箱地址');
    return;
  }

  if (
    mode === 'remake' &&
    !Object.hasOwn(resetIdentity(), 'identifier') &&
    (!studentIdInput || !/^20\d{8}$/.test(studentIdInput.value.trim()))
  ) {
    setMessage('请先输入 20 开头的 10 位学号');
    return;
  }
  if (
    mode === 'remake' &&
    Object.hasOwn(resetIdentity(), 'identifier') &&
    !resetIdentity().identifier
  ) {
    setMessage('请先输入登录用户名');
    return;
  }

  emailCodeSending = true;
  if (requestToggle) requestToggle.disabled = true;
  sendEmailCodeButton.disabled = true;
  setEmailCodeStatus('正在发送验证码...');

  try {
    const payload = plan
      ? await post(plan.path, plan.body)
      : await post('/auth/send-reset-code', { email: emailInput.value.trim(), ...resetIdentity() });
    if (plan) authState = model.withChallenge(authState, payload.registrationChallengeRequired);
    setEmailCodeStatus(
      model.mailStatus(
        authState,
        submittedFields,
        plan ? registrationSnapshot() : null,
        payload.message,
      ),
    );
    setEmailCodeButtonCountdown(EMAIL_CODE_RESEND_SECONDS);
  } catch (error) {
    setEmailCodeStatus('');
    if (!showRegistrationError(error, submittedFields)) setMessage(error.message);
    if (error.status === 429) {
      setEmailCodeButtonCountdown(EMAIL_CODE_RESEND_SECONDS);
    } else {
      sendEmailCodeButton.disabled = false;
      sendEmailCodeButton.textContent = '发送验证码';
    }
  } finally {
    emailCodeSending = false;
    if (requestToggle) requestToggle.disabled = authSubmit.disabled;
    refreshEmailCodeCountdown();
  }
}

function activityReturnPath() {
  try {
    const value = new URLSearchParams(window.location.search).get('next');
    if (!value) return '';
    const next = new URL(value, window.location.origin);
    const allowed =
      next.pathname === '/publish' ||
      next.pathname === '/moderation' ||
      next.pathname === '/surveys' ||
      next.pathname === '/training' ||
      next.pathname.startsWith('/development/') ||
      (next.pathname === '/discussion' &&
        /^[a-zA-Z0-9_-]{1,80}$/.test(next.searchParams.get('post') || ''));
    return next.origin === window.location.origin && allowed
      ? `${next.pathname}${next.search}${next.hash}`
      : '';
  } catch {
    return '';
  }
}
function initializeAuthReturnLinks() {
  const next = activityReturnPath();
  const switchLinks = document.querySelectorAll('.auth-page-switch a');
  const identityLinks = document.querySelectorAll('.auth-identities a');
  if (window.location.protocol === 'file:') return;
  for (const link of [...switchLinks, ...identityLinks]) {
    link.href = model.authLink(authState, {
      href: link.getAttribute('href'),
      origin: window.location.origin,
      next,
    });
  }
}
initializeIdentityPage();
initializeAuthReturnLinks();
authForm?.addEventListener('submit', handleAuthSubmit);
sendEmailCodeButton?.addEventListener('click', handleSendEmailCode);
initializeEmailCodeCountdown();
initializeThemeMode();
