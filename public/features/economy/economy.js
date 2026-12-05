let economyShopItems = [];

async function getCurrentAssets() {
  const payload = await callApi('/electromagnetic', { method: 'GET' });
  return payload.assets || [];
}

function renderEconomyBalances(target, user = userState) {
  if (!target) {
    return;
  }

  target.innerHTML = [
    renderCurrency('electric', user.electrons ?? 0),
    renderCurrency('magnetic', user.manetrons ?? 0),
    renderCurrency('heat', user.heat ?? 0),
  ].join('');
}

function renderShopCost(cost = {}, priceMode = 'alternative') {
  const parts = [];

  if (Number(cost.electric || 0) > 0) {
    parts.push(`${Number(cost.electric)} 电元`);
  }

  if (Number(cost.magnetic || 0) > 0) {
    parts.push(`${Number(cost.magnetic)} 磁元`);
  }

  return parts.join(priceMode === 'combined' ? ' ＋ ' : ' 或 ') || '未定价';
}

function renderShopItemMedia(item, { id = '', fallback = '/assets/icons/battery.svg' } = {}) {
  const extras = window.FreeBbsProfileExtras;
  const preview =
    item.key === 'max_pet' ? extras?.ranchPreview?.() : extras?.cosmeticPreview?.(item.key);
  if (preview) return preview;
  return `<img ${id ? `id="${escapeHtml(id)}"` : ''} src="${escapeHtml(item.image || fallback)}" alt="" aria-hidden="true" loading="lazy" decoding="async" width="512" height="512" />`;
}

function ensureShopInspectModal() {
  let modal = document.getElementById('shop-inspect-modal');

  if (modal) {
    return modal;
  }

  modal = document.createElement('div');
  modal.id = 'shop-inspect-modal';
  modal.className = 'fortune-modal shop-inspect-modal hidden';
  modal.innerHTML = `
    <div class="fortune-backdrop" data-action="close-shop-inspect"></div>
    <section class="fortune-panel shop-inspect-panel" role="dialog" aria-modal="true" aria-labelledby="shop-inspect-title" tabindex="-1">
      <button class="fortune-close" type="button" data-action="close-shop-inspect" aria-label="关闭"><img class="ui-icon" src="/assets/icons/close.svg" alt="" aria-hidden="true" /></button>
      <div class="shop-inspect-layout">
        <div class="shop-inspect-image">
          <img id="shop-inspect-image" src="/assets/icons/battery.svg" alt="" aria-hidden="true" />
        </div>
        <div class="shop-inspect-copy">
          <p class="discussion-kicker" id="shop-inspect-class"></p>
          <h2 id="shop-inspect-title"></h2>
          <p id="shop-inspect-desc"></p>
          <strong id="shop-inspect-price"></strong>
        </div>
        <div class="shop-inspect-actions" id="shop-inspect-actions"></div>
        <p class="discussion-message" id="shop-inspect-message" role="status" aria-live="polite"></p>
      </div>
    </section>
  `;
  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeShopInspectModal();
      event.stopPropagation();
    }
    if (event.key !== 'Tab') return;
    const controls = [...modal.querySelectorAll('button:not(:disabled), input:not(:disabled)')];
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
  document.body.append(modal);
  return modal;
}

function showShopInspectModal(modal) {
  if (modal.classList.contains('hidden')) modal.returnFocus = document.activeElement;
  modal.classList.remove('hidden');
  modal.querySelector('.fortune-close').focus();
}

function closeShopInspectModal() {
  const modal = document.getElementById('shop-inspect-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  if (modal.returnFocus?.isConnected) modal.returnFocus.focus();
  else {
    // Buying or using an item re-renders the cards, replacing the original trigger.
    const triggerData = modal.returnFocus?.dataset;
    const replacement = [
      ...document.querySelectorAll(
        '[data-action="inspect-item"], [data-action="inspect-inventory-item"]',
      ),
    ].find(
      (element) =>
        triggerData &&
        element.dataset.action === triggerData.action &&
        element.dataset.itemKey === triggerData.itemKey &&
        element.dataset.assetKey === triggerData.assetKey,
    );
    replacement?.focus();
  }
}

function getCurrencyOwned(currency) {
  if (currency === 'electric') {
    return Number(userState.electrons || 0);
  }

  if (currency === 'magnetic') {
    return Number(userState.manetrons || 0);
  }

  return 0;
}

function renderActivationButton(item, currency) {
  if ((item.requiresPersonalPrice && !item.purchasePolicy) || item.purchasePolicy?.soldOut)
    return '';
  if (item.priceMode === 'combined') {
    if (currency !== 'electric') return '';
    const electric = Number(item.cost?.electric || 0);
    const magnetic = Number(item.cost?.magnetic || 0);
    if (!electric || !magnetic) return '';
    const disabled =
      getCurrencyOwned('electric') < electric || getCurrencyOwned('magnetic') < magnetic;
    return `<button class="electromagnetic-button economy-activation-button" data-action="purchase-item" data-item-key="${escapeHtml(item.key)}" data-currency="combined" type="button" ${disabled ? 'disabled' : ''}><span><b>合价购买 · ${electric} 电元 ＋ ${magnetic} 磁元</b><small>同时支付两种货币${disabled ? ' · 余额不足' : ''}</small></span></button>`;
  }
  const price = Number(item.cost?.[currency] || 0);

  if (!price) {
    return '';
  }

  const icon = currency === 'electric' ? 'electron' : 'magnetron';
  const label = currency === 'electric' ? '电元购买' : '磁元购买';
  const unit = currency === 'electric' ? '电元' : '磁元';
  const owned = getCurrencyOwned(currency);

  return `
    <button
      class="electromagnetic-button economy-activation-button"
      data-action="purchase-item"
      data-item-key="${escapeHtml(item.key)}"
      data-currency="${currency}"
      ${owned < price ? 'disabled' : ''}
      type="button"
    >
      <img src="/assets/icons/${icon}.svg" alt="" aria-hidden="true" />
      <span><b>${label} · ${price} ${unit}</b><small>持有 ${owned}${owned < price ? ' · 余额不足' : ''}</small></span>
    </button>
  `;
}

function normalizeShopCatalogItem(item) {
  const key = String(item?.key || '').trim();

  return {
    ...item,
    key,
    assetKey: String(item?.assetKey || key).trim(),
    name: String(item?.name || key).trim(),
    class: String(item?.class || 'usable').trim(),
    description: String(item?.description || '').trim(),
    desc: String(item?.desc || item?.description || '').trim(),
    image: String(item?.image || '').trim(),
    isGift: !(item?.isgift === false || item?.is_gift === false || item?.isGift === false),
    cost:
      item?.requiresPersonalPrice && !item?.purchasePolicy
        ? {}
        : item?.cost && typeof item.cost === 'object'
          ? item.cost
          : {},
  };
}

function renderShopItemPrice(item) {
  if (item.requiresPersonalPrice && !item.purchasePolicy) return '请刷新以获取账号价格';
  if (item.purchasePolicy?.soldOut) return '已达购买上限';
  return renderShopCost(item.cost, item.priceMode);
}

function renderPurchaseProgress(item) {
  if (!item.purchasePolicy || item.purchasePolicy.purchaseLimit === null) return '';
  const { purchasedCount, purchaseLimit, soldOut } = item.purchasePolicy;
  return `<p class="shop-purchase-progress">累计计数 ${Number(purchasedCount)} / ${Number(purchaseLimit)}${soldOut ? ' · 不可再购买' : ` · 下次购买第 ${Number(purchasedCount) + 1} 个`}</p>`;
}

function renderShopPurchaseActions(item) {
  if (item.key === 'laser' && item.laser?.owned)
    return '<p class="fortune-record-empty">已拥有激光器。<a href="/inventory">前往仓库充值</a></p>';
  return (
    [renderActivationButton(item, 'electric'), renderActivationButton(item, 'magnetic')].join('') ||
    `<p class="fortune-record-empty">${item.purchasePolicy?.soldOut ? '已达到该物品的购买上限，已有物品仍保留在仓库。' : '商品价格暂不可用，请刷新后再试。'}</p>`
  );
}

function renderShopRules(item) {
  const hint =
    item.key === 'golden_name_card'
      ? `<p class="shop-purchase-progress">购买后请到<a href="/inventory">仓库</a>点击「使用黄金名片」，使用时才开始计算 7 天有效期。</p>`
      : '';
  return (
    hint +
    (item.rules
      ? `<details class="shop-trade-rules" open><summary>购买与使用说明</summary><p>${escapeHtml(item.rules)}</p></details>`
      : '')
  );
}

async function resolveShopCatalog(payload) {
  // Personalized prices and sold-out state must not be overwritten by the static JSON catalog.
  if (Array.isArray(payload.shopItems)) return payload.shopItems.map(normalizeShopCatalogItem);
  return loadShopCatalogFromJson();
}

async function loadShopCatalogFromJson() {
  try {
    const response = await fetch('/data/shop-items.json', {
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new Error('shop catalog unavailable');
    }

    const payload = await response.json();
    const items = Array.isArray(payload.items) ? payload.items : [];
    return items
      .filter((item) => item.enabled !== false)
      .map(normalizeShopCatalogItem)
      .filter((item) => item.key);
  } catch {
    return [];
  }
}

function openShopInspectModal(itemKey) {
  const item = economyShopItems.find((shopItem) => shopItem.key === itemKey);

  if (!item) {
    return;
  }

  const modal = ensureShopInspectModal();
  modal.dataset.itemKey = item.key;
  modal.querySelector('.shop-inspect-image').innerHTML = renderShopItemMedia(item, {
    id: 'shop-inspect-image',
  });
  modal.querySelector('#shop-inspect-class').textContent =
    item.class === 'useless' ? '无用类' : '资产';
  modal.querySelector('#shop-inspect-title').textContent = item.name || item.key;
  modal.querySelector('#shop-inspect-desc').textContent = item.desc || item.description || '';
  modal.querySelector('#shop-inspect-price').textContent = renderShopItemPrice(item);
  modal.querySelector('#shop-inspect-message').textContent = '';
  modal.querySelector('#shop-inspect-actions').innerHTML =
    renderShopRules(item) + renderPurchaseProgress(item) + renderShopPurchaseActions(item);
  showShopInspectModal(modal);
}

function renderLaserControls(item) {
  if (item.key !== 'laser') return '';
  const { laser } = item;
  if (!laser?.owned) return '<p>请刷新仓库以获取激光器状态。</p>';
  const end = new Date(laser.expiresAtMs).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  });
  const active = laser.expiresAtMs > laser.serverNowMs;
  return `<section class="laser-controls" aria-label="激光器充值">
    <strong>${active ? '柔光已开启' : '激光器待充电'}</strong>
    <p>${active ? `发光至 ${escapeHtml(end)}（北京时间）` : '激发后即可开启柔光。'}<br />每 ${Number(laser.dailyPrice)} 电元＋${Number(laser.dailyMagnetic)} 磁元激发 24 小时，可累加时长。</p>
    <div>${[1, 7, 30]
      .map(
        (days) => `<button class="electromagnetic-button" type="button"
      data-action="charge-laser" data-days="${days}" ${getCurrencyOwned('electric') < days * laser.dailyPrice || getCurrencyOwned('magnetic') < days * laser.dailyMagnetic ? 'disabled' : ''}>
      激发 ${days} 天 · ${days * laser.dailyPrice} 电元＋${days * laser.dailyMagnetic} 磁元</button>`,
      )
      .join('')}</div>
    <p>提前充值会延长到期时间；停止充值不会消耗钱包余额。</p>
  </section>`;
}

async function handleLaserCharge(button) {
  const modal = ensureShopInspectModal();
  if (modal.dataset.charging === 'true') return;
  const item = economyShopItems.find((entry) => entry.key === 'laser');
  if (!item?.laser?.owned) return;
  const days = Number(button.dataset.days);
  const { dailyPrice, dailyMagnetic } = item.laser;
  const { token } = userState;
  // Retain the same request after an ambiguous failure, even if the modal is reopened.
  const scope = `${days}:${dailyPrice}:${dailyMagnetic}`;
  if (modal.laserIntent?.scope !== scope || modal.laserIntent?.token !== token)
    modal.laserIntent = { scope, token, key: window.crypto.randomUUID() };
  if (
    !window.confirm(
      `确认支付 ${days * dailyPrice} 电元＋${days * dailyMagnetic} 磁元，激发 ${days} 天？不会自动续费。`,
    )
  )
    return;
  modal.dataset.charging = 'true';
  modal.querySelectorAll('[data-action="charge-laser"]').forEach((node) => {
    node.disabled = true;
  });
  const message = modal.querySelector('#shop-inspect-message');
  message.textContent = '正在充值…';
  try {
    const payload = await callApi('/electromagnetic/laser/charge', {
      method: 'POST',
      body: JSON.stringify({
        currency: 'combined',
        days,
        quotedDailyPrice: dailyPrice,
        quotedDailyMagnetic: dailyMagnetic,
        requestKey: modal.laserIntent.key,
      }),
    });
    if (token !== userState.token || !userState.isLoggedIn) return;
    if (payload.user) saveSession(token, payload.user);
    if (Array.isArray(payload.shopItems))
      economyShopItems = payload.shopItems.map(normalizeShopCatalogItem);
    delete modal.laserIntent;
    await loadInventoryPage();
    if (token !== userState.token || !userState.isLoggedIn) return;
    const asset = (window.freeBbsInventoryAssets || []).find((entry) => entry.key === 'laser');
    if (asset && modal.dataset.assetKey === 'laser' && !modal.classList.contains('hidden')) {
      openInventoryInspectModal(asset);
      modal.querySelector('#shop-inspect-message').textContent = payload.purchase.replayed
        ? '已确认原订单，没有重复扣款。'
        : '充值成功，发光时间已更新。';
    }
  } catch (error) {
    if (token !== userState.token || !userState.isLoggedIn) return;
    if (error.status === 409) {
      await loadInventoryPage();
      delete modal.laserIntent;
    }
    if (modal.dataset.assetKey === 'laser') message.textContent = error.message;
  } finally {
    delete modal.dataset.charging;
    if (token === userState.token) {
      modal.querySelectorAll('[data-action="charge-laser"]').forEach((node) => {
        node.disabled =
          getCurrencyOwned('magnetic') < Number(node.dataset.days) * dailyMagnetic ||
          getCurrencyOwned('electric') <
            Number(node.dataset.days) *
              (economyShopItems.find((entry) => entry.key === 'laser')?.laser?.dailyPrice ||
                dailyPrice);
      });
    }
  }
}

function formatGoldenNameExpiry(value) {
  const expiresAtMs = Number(value || 0);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) return '未知时间';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(expiresAtMs));
}

function openInventoryInspectModal(asset) {
  if (!asset) {
    return;
  }

  const catalogItem = economyShopItems.find(
    (shopItem) => shopItem.assetKey === asset.key || shopItem.key === asset.key,
  );
  const item = catalogItem || asset.item || asset.metadata || {};
  const modal = ensureShopInspectModal();
  modal.dataset.itemKey = '';
  modal.dataset.assetKey = asset.key;
  modal.querySelector('.shop-inspect-image').innerHTML = renderShopItemMedia(
    { ...item, key: item.key || asset.key },
    { id: 'shop-inspect-image', fallback: '/assets/icons/inventory.svg' },
  );
  modal.querySelector('#shop-inspect-class').textContent =
    item.class === 'useless' ? '无用类' : '资产';
  modal.querySelector('#shop-inspect-title').textContent = item.name || asset.key || '资产';
  modal.querySelector('#shop-inspect-desc').textContent =
    item.desc || item.description || '这个资产还没有说明。';
  modal.querySelector('#shop-inspect-price').textContent = `持有 ${Number(asset.quantity || 0)} 个`;
  modal.querySelector('#shop-inspect-message').textContent = '';
  const canGift = Boolean(catalogItem) && catalogItem.isGift !== false;
  const converterActions =
    asset.key === 'differential_converter'
      ? `
      <button class="electromagnetic-button" data-action="convert" data-direction="electric_to_magnetic" type="button" title="10 电元转 10 磁元">电 → 磁</button>
      <button class="electromagnetic-button" data-action="convert" data-direction="magnetic_to_electric" type="button" title="10 磁元转 10 电元">磁 → 电</button>
    `
      : '';
  const goldenNameActions =
    asset.key === 'golden_name_card'
      ? `
      <div class="inventory-golden-name-actions">
        <p class="fortune-record-empty">${
          isGoldenNameActive(catalogItem?.goldenName)
            ? `当前黄金名片有效至 ${escapeHtml(formatGoldenNameExpiry(catalogItem.goldenName.expiresAtMs))}；再次使用会顺延 7 天。`
            : '使用后，名字将在接下来的 7 天显示为黄金色泽。'
        }</p>
        <button class="electromagnetic-button" data-action="use-golden-name" type="button">使用黄金名片</button>
      </div>
    `
      : '';
  const giftActions = canGift
    ? `
      <div class="inventory-gift-form" data-gift-asset-key="${escapeHtml(asset.key)}">
        <input class="inventory-gift-input" type="text" aria-label="接收者 UID 或昵称" placeholder="输入 UID 或昵称" maxlength="64" />
        <button class="electromagnetic-button" data-action="gift-inventory-item" data-asset-key="${escapeHtml(asset.key)}" type="button">赠与</button>
      </div>
    `
    : `<p class="fortune-record-empty">这个资产不能赠与。</p>`;
  modal.querySelector('#shop-inspect-actions').innerHTML = [
    renderShopRules(item),
    renderPurchaseProgress(item),
    renderLaserControls(item),
    window.FreeBbsProfileExtras?.inventoryActions(asset.key),
    goldenNameActions,
    converterActions,
    giftActions,
  ]
    .filter(Boolean)
    .join('');
  showShopInspectModal(modal);
}

function refreshOpenShopInspectActions(itemKey) {
  const modal = document.getElementById('shop-inspect-modal');

  if (!modal || modal.classList.contains('hidden') || modal.dataset.itemKey !== itemKey) {
    return;
  }

  const item = economyShopItems.find((shopItem) => shopItem.key === itemKey);
  const actions = modal.querySelector('#shop-inspect-actions');

  if (!item || !actions) {
    return;
  }

  const focusedCurrency = document.activeElement?.closest?.('[data-action="purchase-item"]')
    ?.dataset.currency;
  modal.querySelector('#shop-inspect-price').textContent = renderShopItemPrice(item);
  actions.innerHTML =
    renderShopRules(item) + renderPurchaseProgress(item) + renderShopPurchaseActions(item);
  if (focusedCurrency) {
    const next = [...actions.querySelectorAll('button:not(:disabled)')].find(
      (element) => element.dataset.currency === focusedCurrency,
    );
    (next || modal.querySelector('.fortune-close')).focus();
  }
}

function groupShopItems(items) {
  const groups = [
    {
      key: 'appearance',
      title: '装扮',
      description: '给每一次相遇，添一点自己的颜色。',
      items: [],
    },
    {
      key: 'collection',
      title: '收藏',
      description: '把好奇与发现，留在自己的收藏里。',
      items: [],
    },
    {
      key: 'consumables',
      title: '消耗品',
      description: '为下一次尝试，准备一点小小的助力。',
      items: [],
    },
    { key: 'companions', title: '伙伴', description: '一位新邻居，和草地上的小日常。', items: [] },
  ];
  const classes = {
    avatar_frame: 0,
    profile_card: 0,
    nameplate: 0,
    name_effect: 0,
    device: 0,
    collectible: 1,
    scholar_relic: 1,
    converter: 2,
    consumable: 2,
    pet: 3,
    pet_food: 3,
    pet_tool: 3,
    decoration: 3,
  };
  const order = [
    'frame_orbit',
    'frame_aurora',
    'card_blueprint',
    'card_twilight',
    'plate_observer',
    'plate_maxwell',
    'golden_name_card',
    'laser',
    'mysterious_fragment',
    'maxwell_spectacles',
    'faraday_ring',
    'shannon_coin',
    'hertz_resonator',
    'differential_converter',
    'fortune_bag',
    'max_pet',
    'fish',
    'fishbone',
  ];
  const rank = (item) => (order.includes(item.key) ? order.indexOf(item.key) : order.length);
  items
    .filter((item) => item.enabled !== false)
    .forEach((item) => {
      groups[classes[item.class] ?? 2].items.push(item);
    });
  groups.forEach((group) => group.items.sort((a, b) => rank(a) - rank(b)));
  return groups.filter((group) => group.items.length);
}

async function loadElectromagneticPage() {
  if (!isElectromagneticPage() && !isCurrentPath('/ranch')) {
    return;
  }

  const grid = document.getElementById('shop-grid');
  const message = document.getElementById('economy-message');

  if (!userState.isLoggedIn) {
    return;
  }

  const sessionToken = userState.token;
  try {
    if (message) {
      message.textContent = '正在加载商店...';
    }
    const payload = await callApi('/electromagnetic', { method: 'GET' });
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    if (payload.user) {
      saveSession(userState.token, payload.user);
    }
    const catalog = await resolveShopCatalog(payload);
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    economyShopItems = catalog;
    const assetQuantityByKey = new Map(
      (payload.assets || []).map((asset) => [asset.key, Number(asset.quantity || 0)]),
    );
    if (grid) {
      grid.innerHTML =
        groupShopItems(economyShopItems)
          .map(
            (group) => `
        <section class="shop-section" data-shop-section="${group.key}" aria-labelledby="shop-section-${group.key}">
          <header class="shop-section-heading">
            <h2 id="shop-section-${group.key}">${group.title}</h2>
            <p>${group.description}</p>
          </header>
          <div class="shop-grid">
        ${group.items
          .map(
            (item) => `
        <article class="shop-item-card" data-item-key="${escapeHtml(item.key)}" data-product-class="${escapeHtml(item.class)}">
          <span class="asset-quantity-badge">已拥有 ${assetQuantityByKey.get(item.assetKey || item.key) || 0}</span>
          <div class="shop-item-image">
            ${renderShopItemMedia(item)}
          </div>
          <div class="shop-item-copy">
            <span class="shop-category">${escapeHtml({ avatar_frame: '头像框', nameplate: '铭牌', name_effect: '名字特效', profile_card: '主页主题', pet: '牧场伙伴', pet_food: '牧场食物', pet_tool: '牧场工具', scholar_relic: '学者收藏', collectible: '神秘收藏', decoration: '牧场纪念', device: '发光设备', converter: '货币转换', consumable: '消耗品' }[item.class] || '小物件')}</span>
            <h2>${escapeHtml(item.name)}</h2>
            <p>${escapeHtml(item.description || '查看详情，了解这个物品。')}</p>
            <strong class="shop-item-price">${escapeHtml(renderShopItemPrice(item))}</strong>
            ${renderPurchaseProgress(item)}
          </div>
          <div class="shop-item-actions">
            <button class="electromagnetic-button" data-action="inspect-item" data-item-key="${escapeHtml(item.key)}" type="button" aria-label="查看${escapeHtml(item.name)}详情">端详物品</button>
          </div>
        </article>
      `,
          )
          .join('')}
          </div>
        </section>`,
          )
          .join('') || `<p class="fortune-record-empty">暂无商品。</p>`;
    }
    if (message) {
      message.textContent = '';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  }
}

async function loadInventoryPage() {
  if (!isInventoryPage()) {
    return;
  }

  const list = document.getElementById('inventory-list');
  const message = document.getElementById('inventory-message');
  const balances = document.getElementById('inventory-balance-row');

  if (!userState.isLoggedIn) {
    return;
  }

  const sessionToken = userState.token;
  try {
    if (message) {
      message.textContent = '正在加载仓库...';
    }
    const payload = await callApi('/electromagnetic', { method: 'GET' });
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    if (payload.user) {
      saveSession(userState.token, payload.user);
    }
    const catalog = await resolveShopCatalog(payload);
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    economyShopItems = catalog;
    const shopItemByAsset = new Map(
      economyShopItems.flatMap((item) => [
        [item.assetKey || item.key, item],
        [item.key, item],
      ]),
    );
    const assets = (payload.assets || []).map((asset) => {
      const catalogItem = shopItemByAsset.get(asset.key);
      return catalogItem
        ? {
            ...asset,
            item: catalogItem,
            isGift: catalogItem.isGift !== false,
          }
        : asset;
    });
    window.freeBbsInventoryAssets = assets;
    window.dispatchEvent(new CustomEvent('freebbs:inventory-change', { detail: { assets } }));
    renderEconomyBalances(balances);
    if (list) {
      list.innerHTML =
        assets
          // Earned bones have their own quantity/quote controls in the recycling section.
          .filter((asset) => !['ordinary_fishbone', 'golden_fishbone'].includes(asset.key))
          .map((asset) => {
            const item = asset.item || asset.metadata || {};
            return `
          <article class="inventory-item-row" data-asset-key="${escapeHtml(asset.key)}">
            <span class="asset-quantity-badge">已拥有 ${Number(asset.quantity || 0)}</span>
            <div class="inventory-item-image">
              ${renderShopItemMedia({ ...item, key: item.key || asset.key }, { fallback: '/assets/icons/inventory.svg' })}
            </div>
            <div class="inventory-item-copy">
              <h2>${escapeHtml(item.name || asset.key)}</h2>
              <p>${escapeHtml(item.description || '查看物品详情与可用操作。')}</p>
              ${renderPurchaseProgress(item)}
            </div>
            <div class="inventory-item-actions">
              <button class="electromagnetic-button" data-action="inspect-inventory-item" data-asset-key="${escapeHtml(asset.key)}" type="button" aria-label="查看${escapeHtml(item.name || asset.key)}详情">端详物品</button>
            </div>
          </article>
        `;
          })
          .join('') || `<p class="fortune-record-empty">仓库里还没有物品。</p>`;
    }
    if (message) {
      message.textContent = '';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  }
}

async function handleElectromagneticPageClick(event) {
  const closeInspect = event.target.closest("[data-action='close-shop-inspect']");
  if (closeInspect) {
    closeShopInspectModal();
    return;
  }

  const button = event.target.closest('[data-action]');

  if (
    !button ||
    button.disabled ||
    (!isElectromagneticPage() && !isCurrentPath('/ranch')) ||
    !['inspect-item', 'purchase-item'].includes(button.dataset.action)
  ) {
    return;
  }

  const message = document.getElementById('economy-message');
  if (button.dataset.action === 'inspect-item') {
    if (isCurrentPath('/ranch')) {
      const token = userState.token;
      await loadElectromagneticPage();
      if (token !== userState.token || !userState.isLoggedIn) return;
    }
    openShopInspectModal(button.dataset.itemKey || '');
    return;
  }
  const inspectModal = ensureShopInspectModal();
  if (inspectModal.dataset.purchasing === 'true') return;
  inspectModal.dataset.purchasing = 'true';
  inspectModal.querySelectorAll('[data-action="purchase-item"]').forEach((action) => {
    action.disabled = true;
  });
  inspectModal.querySelector('#shop-inspect-message').textContent = '正在激发...';
  if (message) {
    message.textContent = '处理中...';
  }

  const sessionToken = userState.token;
  try {
    if (button.dataset.action === 'purchase-item') {
      const itemKey = button.dataset.itemKey || '';
      const body = { currency: button.dataset.currency };
      const item = economyShopItems.find((entry) => entry.key === itemKey);
      if (item?.requiresPersonalPrice || item?.purchasePolicy) {
        if (!item?.purchasePolicy || item.purchasePolicy.soldOut) {
          throw new Error('请刷新商品，确认购买次数和价格后再试');
        }
        body.expectedPurchaseCount = item.purchasePolicy.purchasedCount;
        body.quotedCost = item.cost;
        const scope = `${itemKey}:${body.currency}:${body.expectedPurchaseCount}:${JSON.stringify(item.cost)}`;
        if (
          inspectModal.dataset.purchaseScope !== scope ||
          inspectModal.purchaseSession !== sessionToken
        ) {
          inspectModal.dataset.purchaseScope = scope;
          inspectModal.dataset.purchaseRequestKey = window.crypto.randomUUID();
          inspectModal.purchaseSession = sessionToken;
        }
        body.requestKey = inspectModal.dataset.purchaseRequestKey;
      }
      const payload = await callApi(
        `/electromagnetic/shop/${encodeURIComponent(itemKey)}/purchase`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        },
      );
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (payload.user) {
        saveSession(userState.token, payload.user);
      }
      if (Array.isArray(payload.shopItems))
        economyShopItems = payload.shopItems.map(normalizeShopCatalogItem);
      if (payload.purchase?.unlocked?.includes('plate_fishbone_master'))
        window.dispatchEvent(
          new CustomEvent('freebbs:achievement-unlocked', {
            detail: { key: 'plate_fishbone_master', uid: userState.uid, token: sessionToken },
          }),
        );
      await loadElectromagneticPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      const modal = document.getElementById('shop-inspect-modal');
      const modalMessage = modal?.querySelector('#shop-inspect-message');
      if (modalMessage && modal.dataset.itemKey === itemKey) {
        modalMessage.textContent = payload.purchase
          ? `${item?.name || '物品'}已到账，花费 ${renderShopCost(payload.purchase.cost || { electric: payload.purchase.amount }, 'combined')}${payload.purchase.replayed ? '（已确认原订单，未重复扣款）' : ''}`
          : '已激发';
        if (payload.purchase?.unlocked?.includes('plate_fishbone_master'))
          modalMessage.textContent += ' 已解锁成就铭牌「鱼骨达人」，可前往个人主页佩戴。';
        if (itemKey === 'golden_name_card')
          modalMessage.textContent +=
            ' 尚未启用：请前往仓库，点击「使用黄金名片」后名字才会变为金色。';
      }
    }

    if (message) {
      message.textContent = '已更新';
    }
  } catch (error) {
    if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    if (error.status === 409) {
      await loadElectromagneticPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
    }
    if (message) {
      message.textContent = error.message;
    }
    if (inspectModal.dataset.itemKey === button.dataset.itemKey) {
      inspectModal.querySelector('#shop-inspect-message').textContent = error.message;
    }
  } finally {
    delete inspectModal.dataset.purchasing;
    if (sessionToken === userState.token && userState.isLoggedIn)
      refreshOpenShopInspectActions(inspectModal.dataset.itemKey);
  }
}

// Keep unresolved inventory intents across modal closes/reopens, scoped to the login session.
const inventoryGiftIntents = new Map();

let inventoryGiftSession = null;

let goldenNameUseIntent = null;

async function handleInventoryPageClick(event) {
  const closeInspect = event.target.closest("[data-action='close-shop-inspect']");
  if (closeInspect) {
    closeShopInspectModal();
    return;
  }

  const button = event.target.closest('[data-action]');

  if (!button || button.disabled || !isInventoryPage()) {
    return;
  }

  const message = document.getElementById('inventory-message');

  if (button.dataset.action === 'inspect-inventory-item') {
    const assets = window.freeBbsInventoryAssets || [];
    openInventoryInspectModal(assets.find((asset) => asset.key === button.dataset.assetKey));
    if (message) {
      message.textContent = '';
    }
    return;
  }

  if (button.dataset.action === 'charge-laser') {
    await handleLaserCharge(button);
    return;
  }

  if (button.dataset.action === 'use-golden-name') {
    const sessionToken = userState.token;
    if (!userState.isLoggedIn) return;
    if (!goldenNameUseIntent || goldenNameUseIntent.sessionToken !== sessionToken) {
      goldenNameUseIntent = {
        requestKey: window.crypto.randomUUID(),
        sessionToken,
        pending: false,
      };
    }
    if (goldenNameUseIntent.pending) return;
    goldenNameUseIntent.pending = true;
    button.disabled = true;
    const modal = document.getElementById('shop-inspect-modal');
    const modalMessage = modal?.querySelector('#shop-inspect-message');
    if (message) message.textContent = '正在使用黄金名片…';
    if (modalMessage) modalMessage.textContent = '正在使用黄金名片…';
    try {
      const payload = await callApi('/electromagnetic/golden-name/use', {
        method: 'POST',
        body: JSON.stringify({ requestKey: goldenNameUseIntent.requestKey }),
      });
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (payload.user) saveSession(sessionToken, payload.user);
      if (Array.isArray(payload.shopItems)) {
        economyShopItems = payload.shopItems.map(normalizeShopCatalogItem);
      }
      goldenNameUseIntent = null;
      await loadInventoryPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      const asset = (window.freeBbsInventoryAssets || []).find(
        (entry) => entry.key === 'golden_name_card',
      );
      if (asset && modal && !modal.classList.contains('hidden')) {
        openInventoryInspectModal(asset);
      } else if (modal && !asset) {
        modal.classList.add('hidden');
      }
      const success = payload.use?.replayed
        ? '已确认原操作，没有重复消耗名片。'
        : `黄金名片已生效，有效至 ${formatGoldenNameExpiry(payload.use?.expiresAtMs)}。`;
      if (message) message.textContent = success;
      const refreshedMessage = document.getElementById('shop-inspect-message');
      if (refreshedMessage) refreshedMessage.textContent = success;
    } catch (error) {
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (error.status === 409) {
        await loadInventoryPage();
        goldenNameUseIntent = null;
      }
      if (message) message.textContent = error.message;
      if (modalMessage) modalMessage.textContent = error.message;
    } finally {
      if (goldenNameUseIntent) goldenNameUseIntent.pending = false;
      button.disabled = false;
    }
    return;
  }

  if (button.dataset.action === 'gift-inventory-item') {
    const sessionToken = userState.token;
    if (!userState.isLoggedIn) return;
    if (inventoryGiftSession !== sessionToken) {
      inventoryGiftIntents.clear();
      inventoryGiftSession = sessionToken;
    }
    const modal = document.getElementById('shop-inspect-modal');
    const modalMessage = modal?.querySelector('#shop-inspect-message');
    const targetInput = modal?.querySelector('.inventory-gift-input');
    const target = targetInput?.value.trim() || '';

    if (!target) {
      if (modalMessage) {
        modalMessage.textContent = '请输入接收者 UID 或昵称';
      }
      return;
    }

    const assetKey = button.dataset.assetKey || '';
    const scope = JSON.stringify([assetKey, target]);
    let intent = inventoryGiftIntents.get(scope);
    if (!intent) {
      intent = { requestKey: window.crypto.randomUUID(), pending: false };
      inventoryGiftIntents.set(scope, intent);
    }
    if (intent.pending) return;
    intent.pending = true;
    button.disabled = true;
    if (message) {
      message.textContent = '正在赠与...';
    }
    if (modalMessage) {
      modalMessage.textContent = '正在赠与...';
    }

    try {
      const payload = await callApi(
        `/electromagnetic/assets/${encodeURIComponent(assetKey)}/gift`,
        {
          method: 'POST',
          body: JSON.stringify({ target, requestKey: intent.requestKey }),
        },
      );
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      await loadInventoryPage();
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      const assets = window.freeBbsInventoryAssets || [];
      const activeAsset = assets.find((asset) => asset.key === assetKey);
      if (activeAsset) {
        openInventoryInspectModal(activeAsset);
      } else {
        modal?.classList.add('hidden');
      }
      const recipient = payload.recipient?.username || payload.recipient?.uid || target;
      if (message) {
        message.textContent = `已赠与给 ${recipient}`;
      }
      const refreshedMessage = document.getElementById('shop-inspect-message');
      if (refreshedMessage) {
        refreshedMessage.textContent = `已赠与给 ${recipient}`;
      }
      // Only a confirmed, displayed success starts a new gift intent.
      inventoryGiftIntents.delete(scope);
    } catch (error) {
      if (sessionToken !== userState.token || !userState.isLoggedIn) return;
      if (message) {
        message.textContent = error.message;
      }
      if (modalMessage) {
        modalMessage.textContent = error.message;
      }
    } finally {
      intent.pending = false;
      button.disabled = false;
    }
    return;
  }

  if (button.dataset.action !== 'convert') {
    return;
  }

  button.disabled = true;
  if (message) {
    message.textContent = '正在转换...';
  }

  try {
    await callApi('/electromagnetic/convert', {
      method: 'POST',
      body: JSON.stringify({
        direction: button.dataset.direction,
        requestKey: getEconomyIntent(`convert:${button.dataset.direction}`),
      }),
    });
    economyIntents.delete(`convert:${button.dataset.direction}`);
    await loadInventoryPage();
    const modal = document.getElementById('shop-inspect-modal');
    const activeAssetKey =
      modal && !modal.classList.contains('hidden') ? 'differential_converter' : '';
    if (activeAssetKey) {
      const assets = window.freeBbsInventoryAssets || [];
      const activeAsset = assets.find((asset) => asset.key === activeAssetKey);
      if (activeAsset) {
        openInventoryInspectModal(activeAsset);
      } else {
        modal.classList.add('hidden');
      }
    }
    if (message) {
      message.textContent = '已转换';
    }
  } catch (error) {
    if (message) {
      message.textContent = error.message;
    }
  } finally {
    button.disabled = false;
  }
}

function isElectromagneticPage() {
  return isCurrentPath('/electromagnetic');
}

function isInventoryPage() {
  return isCurrentPath('/inventory');
}

function isEconomyPage() {
  return isElectromagneticPage() || isInventoryPage();
}

document.addEventListener('click', handleElectromagneticPageClick);

document.addEventListener('click', handleInventoryPageClick);

function initializeInventoryProfileLink() {
  sessionReady.then(() => {
    const link = document.getElementById('inventory-profile-link');
    if (link && userState.isLoggedIn && isValidPublicUid(userState.uid)) {
      link.href = getProfileHref(userState.uid);
      link.hidden = false;
    }
  });
}

window.addEventListener('freebbs:user-rendered', () => {
  if (isEconomyPage()) document.body.classList.toggle('is-economy-authenticated', userState.isLoggedIn);
});

window.addEventListener('freebbs:session-restored', () => {
  loadElectromagneticPage();
  loadInventoryPage();
});

window.FreeBbsFeatures.economy = { initialize: initializeInventoryProfileLink, refresh: loadInventoryPage };
