// The account shell and the sign-in pages share the same theme controls.
(function exposeThemeControls(root) {
  const THEME_STORAGE_KEY = 'free_bbs_theme_mode';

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
      button.title = isLight ? '切换到暗色模式' : '切换到明亮模式';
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
        // A blocked preference store must not prevent the current page changing theme.
      }
    }
    applyThemeModeWithTransition(nextMode, event);
  }

  root.FreeBbsThemeControls = Object.freeze({
    getStoredThemeMode,
    applyThemeMode,
    toggleThemeMode,
  });
})(globalThis);
