const publicProfileAvatar = document.getElementById('public-profile-avatar');

const publicProfileName = document.getElementById('public-profile-name');

const publicProfileStudentId = document.getElementById('public-profile-student-id');

const publicProfileMajor = document.getElementById('public-profile-major');

const publicProfilePostCount = document.getElementById('public-profile-post-count');

const publicProfileLikeCount = document.getElementById('public-profile-like-count');

const publicProfileBio = document.getElementById('public-profile-bio');

const publicProfileWebsite = document.getElementById('public-profile-website');

const publicProfileMessage = document.getElementById('public-profile-message');

function getProfileUidFromQuery() {
  const params = new URLSearchParams(window.location.search);
  return String(params.get('uid') || params.get('studentId') || '').trim();
}

function setPublicProfileMessage(message) {
  if (publicProfileMessage) {
    publicProfileMessage.textContent = message || '';
  }
}

let publicProfileRequestVersion = 0;

async function loadPublicProfile() {
  if (!isPublicProfilePage()) {
    return;
  }

  publicProfileRequestVersion += 1;
  const version = publicProfileRequestVersion;
  let profileUid = getProfileUidFromQuery();
  const profileQuery = new URLSearchParams(window.location.search);
  const ownRanch =
    document.body.classList.contains('ranch-page') &&
    !profileQuery.has('uid') &&
    !profileQuery.has('studentId');

  if (ownRanch) {
    setPublicProfileMessage('正在确认登录状态…');
    await sessionReady;
    if (version !== publicProfileRequestVersion) return;
    if (!userState.isLoggedIn || !isValidPublicUid(userState.uid)) {
      setPublicProfileMessage(
        userState.token
          ? '暂时无法确认登录状态，请刷新重试'
          : '登录后即可照顾你的 Max，请点击右上角头像登录',
      );
      return;
    }
    profileUid = userState.uid;
    profileQuery.set('uid', profileUid);
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}?${profileQuery}${window.location.hash}`,
    );
  }

  if (!isValidPublicUid(profileUid)) {
    if (publicProfileName) {
      publicProfileName.textContent = '未找到用户';
    }
    if (publicProfileBio) {
      publicProfileBio.textContent = '请从帖子作者头像进入个人主页。';
    }
    setPublicProfileMessage('无效用户 UID');
    return;
  }

  setPublicProfileMessage(
    document.body.classList.contains('ranch-page') ? '正在走进牧场…' : '正在加载个人主页...',
  );
  const profileSessionToken = userState.token;

  try {
    const payload = await callApi(`/users/${encodeURIComponent(profileUid)}/public-profile`, {
      method: 'GET',
    });
    if (version !== publicProfileRequestVersion || profileSessionToken !== userState.token) return;
    const profile = payload.profile || {};

    if (publicProfileAvatar) {
      publicProfileAvatar.src = getAvatarUrl(profile.avatarPath);
    }
    if (publicProfileName) {
      publicProfileName.textContent = profile.username || '未命名用户';
      syncGoldenNameElement(publicProfileName, profile.goldenName);
    }
    window.FreeBbsIdentityBadges?.mount(publicProfileName, profile);
    if (publicProfileStudentId) {
      publicProfileStudentId.textContent = profile.uid ? `UID ${profile.uid}` : '未公开 UID';
    }
    if (publicProfileMajor) {
      const majorParts = [profile.grade, profile.major].filter(Boolean);
      publicProfileMajor.textContent = majorParts.join(' · ');
      publicProfileMajor.hidden = !majorParts.length;
    }
    if (publicProfilePostCount) {
      publicProfilePostCount.textContent = String(profile.postCount ?? 0);
    }
    if (publicProfileLikeCount) {
      publicProfileLikeCount.textContent = String(profile.likeCount ?? 0);
    }
    if (publicProfileBio) {
      publicProfileBio.textContent = profile.bio || '这个人很神秘，什么都没写。';
    }
    if (publicProfileWebsite) {
      const websiteUrl = normalizeWebsiteUrl(profile.websiteUrl);
      publicProfileWebsite.closest('.public-profile-website-row').hidden = !websiteUrl;
      if (websiteUrl) {
        publicProfileWebsite.innerHTML = `<a href="${escapeHtml(websiteUrl)}" target="_blank" rel="noreferrer">${escapeHtml(profile.websiteUrl)}</a>`;
      } else {
        publicProfileWebsite.textContent = '未填写';
      }
    }

    setPublicProfileMessage('');
    window.FreeBbsProfileActivity?.render(profile.activity);
    await window.FreeBbsProfileExtras?.renderProfile(profile);
  } catch (error) {
    if (version !== publicProfileRequestVersion || profileSessionToken !== userState.token) return;
    if (publicProfileName) {
      publicProfileName.textContent = '加载失败';
      window.FreeBbsIdentityBadges?.mount(publicProfileName, null);
    }
    if (publicProfileBio) {
      publicProfileBio.textContent = '暂时无法获取该用户的公开资料。';
    }
    setPublicProfileMessage(error.message);
  }
}

window.addEventListener('freebbs:session-change', () => {
  if (isPublicProfilePage()) {
    window.FreeBbsProfileActivity?.render(null);
    loadPublicProfile();
  }
});

window.addEventListener('storage', (event) => {
  if (isPublicProfilePage() && (event.key === STORAGE_KEY || event.key === null)) {
    publicProfileRequestVersion += 1;
    window.FreeBbsProfileActivity?.render(null);
    setPublicProfileMessage('登录状态已变化，请刷新页面查看当前可见的足迹。');
  }
});

window.FreeBbsFeatures.profile = { initialize: loadPublicProfile };
