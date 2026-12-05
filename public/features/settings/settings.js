const settingsForm = document.getElementById('settings-form');

const settingsMessage = document.getElementById('settings-message');

const settingsFullName = document.getElementById('settings-full-name');

const settingsBio = document.getElementById('settings-bio');

const settingsWebsiteUrl = document.getElementById('settings-website-url');

const settingsAvatarImage = document.getElementById('settings-avatar-image');

const settingsLogoutButton = document.getElementById('settings-logout-button');

const settingsPasswordForm = document.getElementById('settings-password-form');

const settingsPasswordMessage = document.getElementById('settings-password-message');

const settingsCurrentPassword = document.getElementById('settings-current-password');

const settingsNewPassword = document.getElementById('settings-new-password');

const settingsNewPasswordConfirm = document.getElementById('settings-new-password-confirm');

const settingsFontPreset = document.getElementById('settings-font-preset');

const settingsTypeScale = document.getElementById('settings-type-scale');

const settingsTypographyPreview = document.getElementById('settings-typography-preview');

window.addEventListener('freebbs:typography-applied', ({ detail: normalized }) => {
  const preset = TYPOGRAPHY_PRESETS[normalized.fontPreset];
  const scale = TYPE_SCALE_PRESETS[normalized.typeScale];

  if (settingsFontPreset) {
    settingsFontPreset.value = normalized.fontPreset;
  }
  if (settingsTypeScale) {
    settingsTypeScale.value = normalized.typeScale;
  }
  if (settingsTypographyPreview) {
    settingsTypographyPreview.textContent = `${preset.name}：${preset.description} ${scale.name}字号：${scale.description}`;
  }
});

settingsFontPreset?.addEventListener('change', () => {
    applyTypographyPreferences({
      ...window.freeBbsTypography.getCurrentPreferences(),
      fontPreset: settingsFontPreset.value,
    });
  });
  settingsTypeScale?.addEventListener('change', () => {
    applyTypographyPreferences({
      ...window.freeBbsTypography.getCurrentPreferences(),
      typeScale: settingsTypeScale.value,
    });
  });

function setSettingsMessage(message) {
  if (settingsMessage) {
    settingsMessage.textContent = message || '';
  }
}

function setSettingsPasswordMessage(message) {
  if (settingsPasswordMessage) {
    settingsPasswordMessage.textContent = message || '';
  }
}

function renderSettingsForm() {
  if (!settingsForm) {
    return;
  }

  settingsFullName.value = userState.fullName || '';
  settingsBio.value = userState.bio || '';
  settingsWebsiteUrl.value = userState.websiteUrl || '';
  settingsAvatarImage.src = getAvatarUrl(userState.avatarPath);
}

function handleSettingsLogout() {
  if (!isSettingsPage() || !userState.isLoggedIn) {
    return;
  }

  if (window.confirm(`确认退出 ${userState.fullName || userState.username}？`)) {
    clearSession();
    window.location.href = '/';
  }
}

async function handleSettingsSubmit(event) {
  if (!isSettingsPage()) {
    return;
  }

  event.preventDefault();
  setSettingsMessage('正在保存设置...');

  try {
    const payload = await callApi('/profile', {
      method: 'PATCH',
      body: JSON.stringify({
        bio: settingsBio.value.trim(),
        websiteUrl: settingsWebsiteUrl.value.trim(),
      }),
    });

    saveSession(userState.token, payload.user);
    renderSettingsForm();
    setSettingsMessage(payload.message || '个人设置已保存');
  } catch (error) {
    setSettingsMessage(error.message);
  }
}

async function handleSettingsPasswordSubmit(event) {
  if (!isSettingsPage()) {
    return;
  }

  event.preventDefault();

  const currentPassword = settingsCurrentPassword.value;
  const newPassword = settingsNewPassword.value;
  const newPasswordConfirm = settingsNewPasswordConfirm.value;

  if (newPassword.length < 6) {
    setSettingsPasswordMessage('新密码长度至少为 6 位');
    return;
  }

  if (newPassword !== newPasswordConfirm) {
    setSettingsPasswordMessage('两次输入的新密码不一致');
    return;
  }

  setSettingsPasswordMessage('正在更新密码...');

  try {
    const payload = await callApi('/profile/password', {
      method: 'PATCH',
      body: JSON.stringify({
        currentPassword,
        newPassword,
      }),
    });

    settingsPasswordForm.reset();
    setSettingsPasswordMessage(payload.message || '密码已更新');
  } catch (error) {
    setSettingsPasswordMessage(error.message);
  }
}

function initializeAvatarUpload() {
  const root = document.getElementById('settings-avatar-editor');
  if (!root || !window.freeBbsAvatar) return;

  window.freeBbsAvatar.createController({
    root,
    upload: (imageDataUrl) =>
      callApi('/profile/avatar', {
        method: 'POST',
        body: JSON.stringify({ imageDataUrl }),
      }),
    onSaved: (payload) => {
      // Updating an avatar does not save the profile draft or change the auth token.
      userState.avatarPath = payload.user.avatarPath || '';
      renderUser();
    },
  });
}

settingsForm?.addEventListener('submit', handleSettingsSubmit);

settingsPasswordForm?.addEventListener('submit', handleSettingsPasswordSubmit);

initializeAvatarUpload();

settingsLogoutButton?.addEventListener('click', handleSettingsLogout);

window.addEventListener('freebbs:user-rendered', () => {
  if (userState.isLoggedIn && settingsAvatarImage) settingsAvatarImage.src = getAvatarUrl(userState.avatarPath);
});
window.addEventListener('freebbs:account-ready', (event) => {
  // Updating an identity badge while editing must preserve the unsaved profile text.
  const draft = event.detail?.preserveProfileDraft && settingsForm
    ? { bio: settingsBio.value, website: settingsWebsiteUrl.value } : null;
  renderSettingsForm();
  if (draft) {
    settingsBio.value = draft.bio;
    settingsWebsiteUrl.value = draft.website;
  }
});
window.FreeBbsFeatures.settings = { initialize: renderSettingsForm };
