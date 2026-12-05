window.freeBbsApp = {
  apiBaseUrl: API_BASE_URL,
  callApi,
  refreshEconomy: async () => window.FreeBbsFeatures.economy?.refresh(),
  syncWallet: (() => {
    let blocked = false;
    window.addEventListener('storage', (event) => {
      if (event.key === STORAGE_KEY || event.key === null) blocked = true;
    });
    window.addEventListener('freebbs:session-change', () => {
      blocked = false;
    });
    return (user, token) => {
      // Use the fresh response user, never a replayed transaction's old balance snapshot.
      // A cross-tab credential change invalidates even an unchanged in-memory token.
      if (
        blocked ||
        !userState.isLoggedIn ||
        token !== userState.token ||
        user?.uid !== userState.uid
      )
        return false;
      for (const field of ['electrons', 'manetrons', 'heat']) {
        const value = Number(user[field]);
        if (Number.isFinite(value) && value >= 0) userState[field] = value;
      }
      renderUser();
      return true;
    };
  })(),
  toggleThemeMode,
  renderHeaderBalances,
  openFortuneModal,
  clearSession,
  enhanceMarkdownContent,
  get sessionReady() {
    return sessionReady;
  },
  get discussionReady() {
    return window.FreeBbsFeatures.discussion?.ready || Promise.resolve();
  },
  getStoredTypographyPreferences,
  applyTypographyPreferences,
  typographyPresets: TYPOGRAPHY_PRESETS,
  typeScalePresets: TYPE_SCALE_PRESETS,
  get userState() {
    return userState;
  },
  renderMarkdownContent,
  resolveAssetUrl,
  streamAiChatResponse,
  streamKnowledgeRagResponse,
  streamCircuitChatResponse,
  startAiBackgroundTask,
  getAiBackgroundTask,
  getLatestAiBackgroundTask,
  setAiBackgroundTaskPresence,
  leaveAiBackgroundTask,
  acknowledgeAiBackgroundTask,
  resumeAiBackgroundTask,
  cancelAiBackgroundTask,
};

userName.addEventListener('click', handleAuthEntry);

avatarButtons.forEach((button) => button.addEventListener('click', handleAvatarEntry));

userStatus?.addEventListener('click', (event) => {
  if (event.target.closest('[data-currency-guide]')) openElectromagneticModal();
});

userStatus?.addEventListener('keydown', (event) => {
  if (
    event.target === userStatus &&
    userStatus.getAttribute('role') === 'button' &&
    ['Enter', ' '].includes(event.key)
  ) {
    event.preventDefault();
    openElectromagneticModal();
  }
});

userSettingsButton?.addEventListener('click', handleUserSettingsClick);

userLogoutButton?.addEventListener('click', handleUserLogoutClick);

fortuneLinks.forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    openFortuneModal();
  });
});

document.addEventListener('click', (event) => {
  const economyLink = event.target.closest('.electromagnetic-link, .inventory-link');

  if (!economyLink || userState.isLoggedIn) {
    return;
  }

  event.preventDefault();
  openModal('login');
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    document.getElementById('fortune-modal')?.classList.add('hidden');
    closeCodeCopyMenus();
  }
});

recordRecentLearningRoute();

renderUser();

loadFortuneConfig();

sessionReady = restoreSession().finally(() => {
  sessionRestored = true;
  renderAccountNavigation();
  loadCheckinShortcutState();
  window.dispatchEvent(new CustomEvent('freebbs:session-restored'));
});

renderAccountNavigation();

initializeDashboardShell();

initializeThemeMode();

initializeTypographyPreferences();

initializeEconomyNavigation();

initializeUserEconomyShortcuts();

loadMaxGuide().catch(() => {
  const status =
    document.getElementById('guide-module-status') || document.getElementById('guide-sync-status');
  if (!status) return;
  status.hidden = false;
  status.textContent = '导引暂未加载，其他功能可照常使用。';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.id = 'guide-module-retry';
  retry.className = 'max-tour-later';
  retry.textContent = '重新加载导引';
  retry.addEventListener('click', async () => {
    if (retry.disabled) return;
    retry.disabled = true;
    status.textContent = '正在加载导引…';
    try {
      await loadMaxGuide();
      status.textContent = '';
      if (status.id === 'guide-module-status') status.hidden = true;
      retry.remove();
    } catch {
      status.textContent = '网络暂不可用，稍后可重新加载导引。';
      retry.disabled = false;
    }
  });
  status.after(retry);
});

renderAccountNavigation();

// Restore has started and the shell is ready. Set up only the features this page requested.
for (const name of ['admin', 'settings', 'home', 'discussion', 'aichat', 'profile', 'economy', 'workbench']) {
  window.FreeBbsFeatures[name]?.initialize?.();
}

window.addEventListener('freebbs:username-updated', handleAccountIdentityUpdated);

window.addEventListener('freebbs:identity-updated', handleAccountIdentityUpdated);

window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY || event.key === null) {
    try {
      sessionStorage.removeItem('freebbs_activity_receipts_v2');
    } catch {
      /* Storage may be blocked. */
    }
  }
});
