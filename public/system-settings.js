(() => {
  const app = window.freeBbsApp;

  if (!app) {
    return;
  }

  const adminContent = document.querySelector('[data-admin-content]');
  const courseForm = document.getElementById('system-course-form');
  const courseRoot = document.getElementById('system-course-root');
  const courseConfigState = document.getElementById('system-course-config-state');
  const courseMessage = document.getElementById('system-course-message');

  function setMessage(target, message = '', isError = false) {
    if (!target) {
      return;
    }

    const messageTarget = target;
    messageTarget.textContent = message;
    messageTarget.classList.toggle('is-error', isError);
  }

  function setFormBusy(form, isBusy) {
    if (!form) {
      return;
    }

    form.setAttribute('aria-busy', String(isBusy));
    form.querySelectorAll('button, input').forEach((control) => {
      const formControl = control;
      formControl.disabled = isBusy;
    });
  }

  function getCourseRoot(payload = {}) {
    return String(
      payload.rootDirectory ??
        payload.courseMaterialsRoot ??
        payload.courseMaterials?.rootDirectory ??
        '',
    ).trim();
  }

  function renderCourseSettings(payload = {}) {
    const rootDirectory = getCourseRoot(payload);

    if (courseRoot) {
      courseRoot.value = rootDirectory;
    }

    if (courseConfigState) {
      courseConfigState.textContent = rootDirectory ? '已配置' : '尚未配置';
    }
  }

  async function loadCourseSettings() {
    if (!courseForm) {
      return;
    }

    setFormBusy(courseForm, true);
    setMessage(courseMessage, '正在读取课程资料配置…');

    try {
      const payload = await app.callApi('/admin/system-settings/course-materials', {
        method: 'GET',
      });
      renderCourseSettings(payload);
      setMessage(courseMessage, '');
    } catch (error) {
      if (courseConfigState) {
        courseConfigState.textContent = '读取失败';
      }
      setMessage(courseMessage, error.message, true);
    } finally {
      setFormBusy(courseForm, false);
    }
  }

  async function saveCourseSettings(event) {
    event.preventDefault();

    const rootDirectory = courseRoot?.value.trim() || '';

    if (!rootDirectory) {
      setMessage(courseMessage, '请输入课程资料根目录。', true);
      courseRoot?.focus();
      return;
    }

    setFormBusy(courseForm, true);
    setMessage(courseMessage, '正在验证并保存目录…');

    try {
      const payload = await app.callApi('/admin/system-settings/course-materials', {
        method: 'PATCH',
        body: JSON.stringify({ rootDirectory }),
      });
      renderCourseSettings(payload);
      setMessage(courseMessage, payload.message || '课程资料根目录已更新。');
    } catch (error) {
      setMessage(courseMessage, error.message, true);
    } finally {
      setFormBusy(courseForm, false);
    }
  }

  async function initializeSystemSettings() {
    await app.sessionReady;

    if (!app.userState.isLoggedIn || !app.userState.isAdmin) {
      return;
    }

    adminContent?.classList.remove('hidden');

    if (courseForm) {
      await loadCourseSettings();
    }
  }

  courseForm?.addEventListener('submit', saveCourseSettings);

  initializeSystemSettings();
})();
