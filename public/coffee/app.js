(() => {
  const BASE = window.location.pathname.startsWith('/coffee') ? '/coffee' : '';
  const TOKEN_KEY = 'yunbian_coffee_token';
  const CART_KEY = 'yunbian_coffee_cart';

  const state = {
    tab: 'home',
    orderFilter: 'active',
    activeCategoryId: null,
    searchQuery: '',
    store: null,
    categories: [],
    products: [],
    recommended: [],
    availableCoupons: [],
    myCoupons: [],
    favoriteIds: new Set(),
    addresses: [],
    myOrders: [],
    tables: [],
    user: null,
    isDemoGuest: true,
    wxPay: { effectiveMode: 'demo', hasOAuth: false },
    orderMode: 'pickup', // 'dine_in' | 'pickup' | 'delivery'
    tableNo: '',
    selectedAddressId: null,
    cart: loadCart(),
    detailProduct: null,
    detailSelections: {},
    detailQty: 1,
    pollTimer: null,
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtMoney(n) {
    return Number(n || 0).toFixed(2);
  }

  function fmtPriceShort(n) {
    const num = Number(n || 0);
    return Number.isInteger(num) ? String(num) : num.toFixed(2);
  }

  function resolveAsset(url) {
    if (!url) return `${BASE}/assets/item-latte.jpg`;
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    if (BASE === '' && url.startsWith('/coffee/')) return url.slice('/coffee'.length);
    if (BASE === '/coffee' && url.startsWith('/assets/')) return `/coffee${url}`;
    return url;
  }

  function loadCart() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveCart() {
    localStorage.setItem(CART_KEY, JSON.stringify(state.cart));
    renderFloatingCart();
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  async function api(path, options = {}) {
    const token = localStorage.getItem(TOKEN_KEY);
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const resp = await fetch(`${BASE}${path}`, {
      ...options,
      headers,
      body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `请求失败 (${resp.status})`);
    }
    return data;
  }

  function isWeChatBrowser() {
    return /MicroMessenger/i.test(navigator.userAgent || '');
  }

  // ==================== 启动与数据加载 ====================
  function consumeUrlParams() {
    const url = new URL(window.location.href);
    const wxtoken = url.searchParams.get('wxtoken');
    const wxerr = url.searchParams.get('wxerr');
    const tableParam = url.searchParams.get('table');

    if (wxtoken) {
      localStorage.setItem(TOKEN_KEY, wxtoken);
      url.searchParams.delete('wxtoken');
      window.history.replaceState({}, '', url.toString());
    }
    if (wxerr) {
      showToast(`微信授权提示：${wxerr}`);
      url.searchParams.delete('wxerr');
      window.history.replaceState({}, '', url.toString());
    }
    if (tableParam) {
      state.orderMode = 'dine_in';
      state.tableNo = tableParam.trim().toUpperCase();
    }
  }

  async function loadBootstrap(silent = false) {
    try {
      const q = state.tableNo ? `?table=${encodeURIComponent(state.tableNo)}` : '';
      const data = await api(`/api/bootstrap${q}`);
      state.store = data.store;
      state.categories = data.categories || [];
      state.products = data.products || [];
      state.recommended = data.recommended || [];
      state.availableCoupons = data.availableCoupons || [];
      state.myCoupons = data.myCoupons || [];
      state.favoriteIds = new Set(data.favoriteIds || []);
      state.addresses = data.addresses || [];
      state.myOrders = data.myOrders || [];
      state.tables = data.tables || [];
      state.user = data.user;
      state.isDemoGuest = Boolean(data.isDemoGuest);
      state.wxPay = data.wxPay || { effectiveMode: 'demo', hasOAuth: false };

      if (!state.activeCategoryId && state.categories.length) {
        state.activeCategoryId = state.categories[0].id;
      }
      if (!state.selectedAddressId && state.addresses.length) {
        state.selectedAddressId = (state.addresses.find((a) => a.isDefault) || state.addresses[0]).id;
      }
      if (data.scannedTable && !silent) {
        state.orderMode = 'dine_in';
        state.tableNo = data.scannedTable.tableNo;
        showToast(`已识别 ${state.tableNo} 桌 · 扫码点单直达吧台 ☕`);
      }

      renderAll();
    } catch (err) {
      if (!silent) showToast(err.message || '加载门店菜单失败');
    }
  }

  function renderAll() {
    renderStoreTexts();
    renderModeIndicators();
    renderHome();
    renderMenu();
    renderOrders();
    renderProfile();
    renderFloatingCart();
  }

  function renderStoreTexts() {
    const s = state.store;
    if (!s) return;
    document.title = `${s.name} · 扫码点单`;
    $('storeNameHome').textContent = s.name;
    $('storeSloganHome').textContent = `— ${s.slogan} —`;
    $('heroStoreTitle').textContent = s.name;
    $('heroNoticeText').textContent = s.notice;
    $('storeNameMenu').textContent = s.name;
    $('storeSubSloganMenu').textContent = `— ${s.subSlogan} —`;
    $('storeNameProfile').textContent = s.name;
    $('storeEngProfile').textContent = `—— ${s.englishName} ——`;
    $('profileQuoteText').textContent = s.profileQuote;
    $('detailBrandTitle').textContent = s.name;

    $('newBannerTitle').textContent = s.newBannerTitle || '新品上市';
    $('newBannerItem').textContent = `— · ${s.newBannerItem || '桂花拿铁'} · —`;
    $('newBannerDesc').textContent = s.newBannerDesc || '花香与咖啡的美妙邂逅';

    $('promoTitleText').textContent = s.promoTitle || '消费满 50 送 10';
    $('promoSubtitleText').textContent = s.promoSubtitle || '成为会员 享更多专属福利';

    const fq = String(s.footerQuote || '好的咖啡 值得等待').split(/\s+/);
    $('footerQuoteLine1').textContent = fq[0] || '好的咖啡';
    $('footerQuoteLine2').textContent = `${fq.slice(1).join(' ') || '值得等待'} ♥`;
  }

  function renderModeIndicators() {
    let label = '到店自提 · 扫码免排队';
    let shortLabel = '到店自提';
    if (state.orderMode === 'dine_in' && state.tableNo) {
      label = `堂食点单 · ${state.tableNo} 桌`;
      shortLabel = `堂食 ${state.tableNo} 桌`;
    } else if (state.orderMode === 'delivery') {
      label = '预约配送 · 送达指定地址';
      shortLabel = '预约配送';
    }
    $('quickModeText').textContent = label;
    $('menuModeLabel').textContent = shortLabel;
  }

  // ==================== 首页渲染 ====================
  function renderHome() {
    const list = state.recommended.length ? state.recommended.slice(0, 3) : state.products.slice(0, 3);
    $('homeRecommendGrid').innerHTML = list.map((p) => `
      <article class="rec-card" data-open-product="${p.id}">
        <div class="rec-img-wrap">
          <img src="${esc(resolveAsset(p.imageUrl))}" alt="${esc(p.name)}" loading="lazy" />
        </div>
        <h3 class="rec-name">${esc(p.name)}</h3>
        <p class="rec-sub">${esc(p.subtitle)}</p>
        <div class="rec-foot">
          <span class="price-text">¥${fmtPriceShort(p.price)}</span>
          <button class="mini-add-btn" type="button" data-quick-add="${p.id}" aria-label="加入购物车">+</button>
        </div>
      </article>
    `).join('');
  }

  // ==================== 菜单页渲染 ====================
  function catIconSvg(icon) {
    if (icon === 'tea') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M5 10h11v4a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5v-4Z"/><path d="M16 11h2a2 2 0 0 1 0 4h-2"/><path d="M10 3c1.8 1.4 2.2 3.2 1.2 4.8C9.4 6.5 8.8 4.8 10 3Z"/></svg>';
    }
    if (icon === 'light') {
      return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 15c0-4 3.6-7 8-7s8 3 8 7H4Z"/><path d="M3 18h18"/><path d="M12 5v3"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9"><ellipse cx="12" cy="12" rx="6.5" ry="8.5" transform="rotate(-24 12 12)"/><path d="M9.6 6.8c2 2.8 2.8 6.5 1.4 10.6"/></svg>';
  }

  function renderMenu() {
    $('categoryTabs').innerHTML = state.categories.map((c) => `
      <button class="cat-pill ${c.id === state.activeCategoryId ? 'active' : ''}" type="button" data-cat-id="${c.id}">
        ${catIconSvg(c.icon)}
        <span>${esc(c.name)}</span>
      </button>
    `).join('');

    const kw = state.searchQuery.trim().toLowerCase();
    const filtered = state.products.filter((p) => {
      if (kw) {
        return p.name.toLowerCase().includes(kw) || p.subtitle.toLowerCase().includes(kw) || p.description.toLowerCase().includes(kw);
      }
      return p.categoryId === state.activeCategoryId;
    });

    if (!filtered.length) {
      $('menuProductGrid').innerHTML = `<div class="empty-box" style="grid-column:1/-1;">没有找到匹配的饮品或轻食 ☕</div>`;
      return;
    }

    $('menuProductGrid').innerHTML = filtered.map((p) => {
      const isFav = state.favoriteIds.has(p.id);
      return `
        <article class="menu-card" data-open-product="${p.id}">
          <div class="menu-card-img">
            <img src="${esc(resolveAsset(p.imageUrl))}" alt="${esc(p.name)}" loading="lazy" />
            ${p.badge ? `<span class="item-badge">${esc(p.badge)}</span>` : ''}
            <button class="card-fav-dot ${isFav ? 'active' : ''}" type="button" data-toggle-fav="${p.id}" aria-label="收藏">${isFav ? '♥' : '♡'}</button>
          </div>
          <div class="menu-card-body">
            <h3 class="menu-card-name">${esc(p.name)}</h3>
            <p class="menu-card-sub">${esc(p.subtitle)}</p>
            <div class="menu-card-foot">
              <div class="menu-price">
                ¥${fmtPriceShort(p.price)}
                ${p.originalPrice ? `<small>¥${fmtPriceShort(p.originalPrice)}</small>` : ''}
              </div>
              <button class="spec-btn" type="button" data-open-product="${p.id}">选规格</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  // ==================== 商品详情全屏页（复刻参考图2） ====================
  function openProductDetail(productId) {
    const product = state.products.find((p) => p.id === Number(productId));
    if (!product) return;
    state.detailProduct = product;
    state.detailQty = 1;
    state.detailSelections = {};
    (product.options || []).forEach((g) => {
      if (g.choices && g.choices.length) {
        state.detailSelections[g.key] = g.choices[0].label;
      }
    });

    $('detailImg').src = resolveAsset(product.imageUrl);
    $('detailName').textContent = product.name;
    $('detailDesc').textContent = product.description || product.subtitle;
    updateDetailFavBtn();
    renderDetailOptions();
    updateDetailPricing();

    $('productDetailOverlay').classList.remove('hidden');
    $('productDetailOverlay').setAttribute('aria-hidden', 'false');
  }

  function closeProductDetail() {
    $('productDetailOverlay').classList.add('hidden');
    $('productDetailOverlay').setAttribute('aria-hidden', 'true');
  }

  function updateDetailFavBtn() {
    const p = state.detailProduct;
    if (!p) return;
    const isFav = state.favoriteIds.has(p.id);
    const btn = $('btnDetailFav');
    btn.textContent = isFav ? '♥' : '♡';
    btn.classList.toggle('active', isFav);
  }

  function optionGroupIcon(icon) {
    if (icon === 'sugar') return '🍬';
    if (icon === 'spark') return '✨';
    return '☕';
  }

  function renderDetailOptions() {
    const p = state.detailProduct;
    if (!p) return;
    const groups = p.options || [];
    $('detailOptionsContainer').innerHTML = groups.map((g) => `
      <div class="opt-group">
        <div class="opt-group-label">
          <span>${optionGroupIcon(g.icon)}</span>
          <span>${esc(g.label)}</span>
        </div>
        <div class="opt-pills">
          ${(g.choices || []).map((ch) => {
            const active = state.detailSelections[g.key] === ch.label;
            return `
              <button class="opt-pill ${active ? 'active' : ''}" type="button" data-opt-key="${esc(g.key)}" data-opt-val="${esc(ch.label)}">
                ${esc(ch.label)}
                ${ch.priceDelta > 0 ? `<small>+¥${ch.priceDelta}</small>` : ''}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `).join('');
  }

  function calcDetailUnitPrice() {
    const p = state.detailProduct;
    if (!p) return 0;
    let extra = 0;
    (p.options || []).forEach((g) => {
      const chosen = (g.choices || []).find((c) => c.label === state.detailSelections[g.key]);
      if (chosen) extra += Number(chosen.priceDelta || 0);
    });
    return Number((Number(p.price) + extra).toFixed(2));
  }

  function updateDetailPricing() {
    const unit = calcDetailUnitPrice();
    const total = Number((unit * state.detailQty).toFixed(2));
    $('detailPrice').textContent = fmtMoney(unit);
    $('detailQtyVal').textContent = String(state.detailQty);
    $('detailAddTotal').textContent = `¥${fmtMoney(total)}`;
  }

  function addItemToCart(product, selectedOptions, quantity = 1) {
    let delta = 0;
    const specParts = [];
    (product.options || []).forEach((g) => {
      const chosenLabel = selectedOptions[g.key] || g.choices?.[0]?.label || '';
      const found = (g.choices || []).find((c) => c.label === chosenLabel) || g.choices?.[0];
      if (found) {
        delta += Number(found.priceDelta || 0);
        specParts.push(found.label);
      }
    });
    const specsText = specParts.join(' / ');
    const unitPrice = Number((Number(product.price) + delta).toFixed(2));
    const cartKey = `${product.id}__${specsText}`;

    const existing = state.cart.find((c) => c.cartKey === cartKey);
    if (existing) {
      existing.quantity += quantity;
    } else {
      state.cart.push({
        cartKey,
        productId: product.id,
        name: product.name,
        imageUrl: product.imageUrl,
        selectedOptions: { ...selectedOptions },
        specsText,
        unitPrice,
        quantity,
      });
    }
    saveCart();
    showToast(`已加入购物车：${product.name}`);
  }

  // ==================== 悬浮购物车与结算核算 ====================
  function computeCartSummary(selectedUserCouponId = null) {
    const count = state.cart.reduce((s, i) => s + Number(i.quantity || 0), 0);
    const subtotal = Number(state.cart.reduce((s, i) => s + Number(i.unitPrice) * Number(i.quantity), 0).toFixed(2));
    const th = Number(state.store?.promoThreshold || 0);
    const disc = Number(state.store?.promoDiscount || 0);
    const promoDiscount = th > 0 && disc > 0 && subtotal >= th ? disc : 0;

    let couponDiscount = 0;
    if (selectedUserCouponId) {
      const uc = state.myCoupons.find((c) => c.id === Number(selectedUserCouponId) && c.status === 'unused');
      if (uc && subtotal >= Number(uc.minSpend)) {
        couponDiscount = Number(uc.discount);
      }
    }
    const payAmount = Math.max(0.01, Number((subtotal - promoDiscount - couponDiscount).toFixed(2)));
    const gapForPromo = th > 0 && subtotal < th ? Number((th - subtotal).toFixed(2)) : 0;
    return { count, subtotal, promoDiscount, couponDiscount, payAmount, gapForPromo, th, disc };
  }

  function renderFloatingCart() {
    const bar = $('floatingCartBar');
    const summary = computeCartSummary();
    if (!summary.count || state.tab === 'orders' || state.tab === 'profile') {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    $('cartCountBadge').textContent = String(summary.count);
    $('cartTotalPrice').textContent = `¥${fmtMoney(summary.subtotal - summary.promoDiscount)}`;
    if (summary.promoDiscount > 0) {
      $('cartSavedTag').textContent = `已减¥${summary.promoDiscount}`;
      $('cartSavedTag').classList.remove('hidden');
      $('cartPromoProgress').textContent = `已享消费满 ${summary.th} 送 ${summary.disc} 优惠`;
    } else {
      $('cartSavedTag').classList.add('hidden');
      $('cartPromoProgress').textContent = summary.th > 0
        ? `再凑 ¥${fmtPriceShort(summary.gapForPromo)} 即享满 ${summary.th} 立减 ${summary.disc}`
        : '现磨现萃 · 支持微信支付';
    }
  }

  // ==================== 通用抽屉 ====================
  function openSheet(title, html) {
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = html;
    $('sheetBackdrop').classList.remove('hidden');
    $('bottomSheet').classList.remove('hidden');
  }

  function closeSheet() {
    $('sheetBackdrop').classList.add('hidden');
    $('bottomSheet').classList.add('hidden');
  }

  function openCartDrawer() {
    if (!state.cart.length) {
      showToast('购物车还是空的，去选一杯咖啡吧 ☕');
      return;
    }
    const summary = computeCartSummary();
    const html = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:12px;color:var(--ink-muted);">
        <span>共 ${summary.count} 件商品</span>
        <button id="btnClearCart" type="button" style="border:none;background:none;color:#B2443A;font-size:12px;cursor:pointer;">清空购物车</button>
      </div>
      <div class="sheet-card">
        ${state.cart.map((item, idx) => `
          <div class="order-item-row" style="padding:8px 0;${idx ? 'border-top:1px dashed rgba(140,88,48,0.14);' : ''}">
            <img src="${esc(resolveAsset(item.imageUrl))}" alt="${esc(item.name)}" />
            <div class="order-item-info">
              <strong>${esc(item.name)}</strong>
              <span>${esc(item.specsText || '默认规格')}</span>
              <div style="margin-top:3px;color:var(--caramel);font-weight:700;font-size:13px;">¥${fmtMoney(item.unitPrice)}</div>
            </div>
            <div class="qty-stepper">
              <button type="button" data-cart-dec="${idx}">−</button>
              <span>${item.quantity}</span>
              <button type="button" data-cart-inc="${idx}">+</button>
            </div>
          </div>
        `).join('')}
      </div>
      <button id="btnCartToCheckout" class="btn-caramel-full" type="button">
        去确认结算 · ¥${fmtMoney(summary.subtotal - summary.promoDiscount)}
      </button>
    `;
    openSheet('我的购物袋', html);

    $('btnClearCart').onclick = () => {
      state.cart = [];
      saveCart();
      closeSheet();
    };
    $('btnCartToCheckout').onclick = () => openCheckoutSheet();
    $('sheetBody').querySelectorAll('[data-cart-dec]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.cartDec);
        state.cart[idx].quantity -= 1;
        if (state.cart[idx].quantity <= 0) state.cart.splice(idx, 1);
        saveCart();
        if (state.cart.length) openCartDrawer();
        else closeSheet();
      };
    });
    $('sheetBody').querySelectorAll('[data-cart-inc]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.cartInc);
        state.cart[idx].quantity += 1;
        saveCart();
        openCartDrawer();
      };
    });
  }

  // ==================== 切换就餐模式 / 桌号抽屉 ====================
  function openModePickerSheet() {
    const html = `
      <div class="seg-row">
        <button class="seg-btn ${state.orderMode === 'dine_in' ? 'active' : ''}" data-pick-mode="dine_in" type="button">🪑 堂食桌码</button>
        <button class="seg-btn ${state.orderMode === 'pickup' ? 'active' : ''}" data-pick-mode="pickup" type="button">🛍 到店自提</button>
        <button class="seg-btn ${state.orderMode === 'delivery' ? 'active' : ''}" data-pick-mode="delivery" type="button">🛵 预约配送</button>
      </div>
      <div id="modePickerExtra"></div>
      <button id="btnConfirmMode" class="btn-caramel-full" type="button">确认点单方式</button>
    `;
    openSheet('选择点单方式', html);

    let tempMode = state.orderMode;
    let tempTable = state.tableNo || (state.tables[0]?.tableNo || 'A01');

    function renderExtra() {
      const box = $('modePickerExtra');
      if (tempMode === 'dine_in') {
        box.innerHTML = `
          <p style="font-size:12px;color:var(--ink-secondary);margin:4px 0 6px;">点选您的座位号（扫码桌贴时系统会自动识别）</p>
          <div class="table-grid">
            ${state.tables.map((t) => `
              <button class="table-btn ${t.tableNo === tempTable ? 'active' : ''}" type="button" data-table-pick="${esc(t.tableNo)}">
                <strong>${esc(t.tableNo)}</strong>
                <span>${esc(t.label || t.area)}</span>
              </button>
            `).join('')}
          </div>
          <div class="field-group">
            <label>或手动输入桌号</label>
            <input id="customTableInput" class="field-input" value="${esc(tempTable)}" placeholder="如 A03" />
          </div>
        `;
        box.querySelectorAll('[data-table-pick]').forEach((b) => {
          b.onclick = () => {
            tempTable = b.dataset.tablePick;
            renderExtra();
          };
        });
        const inp = $('customTableInput');
        if (inp) inp.oninput = () => { tempTable = inp.value.trim().toUpperCase(); };
      } else if (tempMode === 'pickup') {
        box.innerHTML = `
          <div class="sheet-card" style="font-size:13px;line-height:1.6;color:var(--ink-secondary);">
            <strong>${esc(state.store?.name || 'WT·顽铁 coffee')}</strong><br/>
            📍 ${esc(state.store?.address || '')}<br/>
            🕒 营业时间：${esc(state.store?.hours || '08:00 - 21:30')}<br/>
            下单后系统立即生成取餐码，吧台出杯后手机实时提示取餐。
          </div>
        `;
      } else {
        box.innerHTML = `
          <div class="sheet-card" style="font-size:13px;line-height:1.6;color:var(--ink-secondary);">
            门店周边 2 公里内支持配送，结算时可选择「地址管理」中的常用收货地址。
          </div>
        `;
      }
    }

    renderExtra();
    $('sheetBody').querySelectorAll('[data-pick-mode]').forEach((btn) => {
      btn.onclick = () => {
        tempMode = btn.dataset.pickMode;
        $('sheetBody').querySelectorAll('[data-pick-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        renderExtra();
      };
    });

    $('btnConfirmMode').onclick = () => {
      state.orderMode = tempMode;
      if (tempMode === 'dine_in') state.tableNo = tempTable || 'A01';
      renderModeIndicators();
      closeSheet();
      showToast(tempMode === 'dine_in' ? `已切换为堂食 ${state.tableNo} 桌` : (tempMode === 'delivery' ? '已切换为预约配送' : '已切换为到店自提'));
    };
  }

  // ==================== 确认结算与正式微信支付 ====================
  function openCheckoutSheet() {
    if (!state.cart.length) {
      showToast('请先添加想喝的饮品');
      return;
    }

    const unusedCoupons = state.myCoupons.filter((c) => c.status === 'unused');
    const baseSub = computeCartSummary().subtotal;
    const bestCoupon = unusedCoupons
      .filter((c) => baseSub >= Number(c.minSpend))
      .sort((a, b) => Number(b.discount) - Number(a.discount))[0];
    let selectedCouponId = bestCoupon ? bestCoupon.id : '';
    let checkoutMode = state.orderMode;
    let checkoutTable = state.tableNo || (state.tables[0]?.tableNo || 'A01');
    let checkoutAddrId = state.selectedAddressId || (state.addresses[0]?.id || '');
    let remarkText = '';

    function renderCheckout() {
      const sum = computeCartSummary(selectedCouponId);
      const isLivePay = state.wxPay.effectiveMode === 'live';
      const html = `
        <div class="seg-row">
          <button class="seg-btn ${checkoutMode === 'dine_in' ? 'active' : ''}" data-co-mode="dine_in" type="button">🪑 堂食桌码</button>
          <button class="seg-btn ${checkoutMode === 'pickup' ? 'active' : ''}" data-co-mode="pickup" type="button">🛍 到店自提</button>
          <button class="seg-btn ${checkoutMode === 'delivery' ? 'active' : ''}" data-co-mode="delivery" type="button">🛵 配送</button>
        </div>

        <div class="sheet-card">
          ${checkoutMode === 'dine_in' ? `
            <div class="field-group" style="margin-bottom:0;">
              <label>当前堂食桌号（咖啡做好后将送至桌面）</label>
              <select id="coTableSelect" class="field-select">
                ${state.tables.map((t) => `<option value="${esc(t.tableNo)}" ${t.tableNo === checkoutTable ? 'selected' : ''}>${esc(t.tableNo)} · ${esc(t.label)}（${esc(t.area)}）</option>`).join('')}
                ${!state.tables.some((t) => t.tableNo === checkoutTable) && checkoutTable ? `<option value="${esc(checkoutTable)}" selected>${esc(checkoutTable)} 桌</option>` : ''}
              </select>
            </div>
          ` : checkoutMode === 'pickup' ? `
            <div style="font-size:13px;color:var(--ink-secondary);line-height:1.5;">
              <strong>自提门店：${esc(state.store?.name || 'WT·顽铁 coffee')}</strong><br/>
              📍 ${esc(state.store?.address || '')} · 支付后立即出取餐码
            </div>
          ` : `
            <div class="field-group" style="margin-bottom:0;">
              <label>选择配送地址</label>
              ${state.addresses.length ? `
                <select id="coAddrSelect" class="field-select">
                  ${state.addresses.map((a) => `<option value="${a.id}" ${Number(checkoutAddrId) === a.id ? 'selected' : ''}>[${esc(a.tag)}] ${esc(a.address)}（${esc(a.contactName)} ${esc(a.phone)}）</option>`).join('')}
                </select>
              ` : `<input id="coAddrManual" class="field-input" placeholder="请输入收货详细地址与楼层" />`}
            </div>
          `}
        </div>

        <div class="sheet-card">
          ${state.cart.map((i) => `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:13px;">
              <div>
                <strong>${esc(i.name)}</strong> <span style="color:var(--ink-muted);">×${i.quantity}</span>
                <div style="font-size:11px;color:var(--ink-muted);">${esc(i.specsText)}</div>
              </div>
              <span style="font-weight:600;">¥${fmtMoney(i.unitPrice * i.quantity)}</span>
            </div>
          `).join('')}

          <div class="field-group" style="margin-top:10px;">
            <label>使用优惠券（${unusedCoupons.length} 张可用）</label>
            <select id="coCouponSelect" class="field-select">
              <option value="">不使用优惠券</option>
              ${unusedCoupons.map((c) => {
                const eligible = sum.subtotal >= Number(c.minSpend);
                return `<option value="${c.id}" ${Number(selectedCouponId) === c.id ? 'selected' : ''} ${eligible ? '' : 'disabled'}>${esc(c.title)}（省¥${c.discount}${eligible ? '' : ` · 满¥${c.minSpend}可用`}）</option>`;
              }).join('')}
            </select>
          </div>

          <div class="field-group" style="margin-bottom:4px;">
            <label>饮品口味备注</label>
            <input id="coRemarkInput" class="field-input" value="${esc(remarkText)}" placeholder="如：少冰、纸袋打包、吸管两根..." />
            <div class="quick-tags">
              ${['打包带走', '需要纸袋', '奶泡绵密一点', '去冰块', '两根吸管'].map((t) => `<button class="quick-tag" type="button" data-add-remark="${t}">+ ${t}</button>`).join('')}
            </div>
          </div>
        </div>

        <div class="sheet-card">
          <div class="summary-row"><span>商品小计</span><span>¥${fmtMoney(sum.subtotal)}</span></div>
          ${sum.promoDiscount > 0 ? `<div class="summary-row"><span>满减活动（满${sum.th}送${sum.disc}）</span><span class="discount-num">−¥${fmtMoney(sum.promoDiscount)}</span></div>` : ''}
          ${sum.couponDiscount > 0 ? `<div class="summary-row"><span>优惠券抵扣</span><span class="discount-num">−¥${fmtMoney(sum.couponDiscount)}</span></div>` : ''}
          <div class="summary-row total"><span>微信实付金额</span><strong>¥${fmtMoney(sum.payAmount)}</strong></div>
        </div>

        <button id="btnPayWechat" class="btn-wxpay" type="button">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M9.5 4C5.36 4 2 6.84 2 10.35c0 2.02 1.11 3.82 2.84 4.98l-.71 2.15 2.48-1.24c.9.25 1.88.4 2.89.4.32 0 .64-.02.95-.05a5.5 5.5 0 0 1-.25-1.64c0-3.2 2.95-5.8 6.6-5.8.27 0 .54.02.8.05C17.07 6.23 13.64 4 9.5 4Zm-2.5 5.2a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm5 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm4.8 1.5c-3.04 0-5.5 2.08-5.5 4.65 0 2.57 2.46 4.65 5.5 4.65.69 0 1.35-.11 1.97-.31l1.82.91-.52-1.58c1.35-.86 2.23-2.18 2.23-3.67 0-2.57-2.46-4.65-5.5-4.65Zm-1.8 3.95a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6Zm3.6 0a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6Z"/></svg>
          <span>微信支付 ¥${fmtMoney(sum.payAmount)}${isLivePay ? '' : '（演示通道）'}</span>
        </button>
        <button id="btnPayCounter" class="btn-counter-pay" type="button">先下单 · 到前台收款码付款核销</button>
      `;

      openSheet('确认订单与支付', html);

      $('sheetBody').querySelectorAll('[data-co-mode]').forEach((b) => {
        b.onclick = () => {
          checkoutMode = b.dataset.coMode;
          renderCheckout();
        };
      });
      if ($('coTableSelect')) $('coTableSelect').onchange = (e) => { checkoutTable = e.target.value; };
      if ($('coAddrSelect')) $('coAddrSelect').onchange = (e) => { checkoutAddrId = e.target.value; };
      if ($('coCouponSelect')) $('coCouponSelect').onchange = (e) => { selectedCouponId = e.target.value; renderCheckout(); };
      if ($('coRemarkInput')) $('coRemarkInput').oninput = (e) => { remarkText = e.target.value; };
      $('sheetBody').querySelectorAll('[data-add-remark]').forEach((b) => {
        b.onclick = () => {
          const t = b.dataset.addRemark;
          remarkText = remarkText ? `${remarkText}，${t}` : t;
          if ($('coRemarkInput')) $('coRemarkInput').value = remarkText;
        };
      });

      $('btnPayWechat').onclick = () => submitAndPay('wechat');
      $('btnPayCounter').onclick = () => submitAndPay('counter');
    }

    async function submitAndPay(method) {
      try {
        let addrText = '';
        if (checkoutMode === 'delivery') {
          const found = state.addresses.find((a) => a.id === Number(checkoutAddrId));
          addrText = found ? `${found.address}（${found.contactName} ${found.phone}）` : ($('coAddrManual')?.value?.trim() || '');
          if (!addrText) return showToast('请先填写配送地址');
        }
        state.orderMode = checkoutMode;
        if (checkoutMode === 'dine_in') state.tableNo = checkoutTable;
        renderModeIndicators();

        const created = await api('/api/orders', {
          method: 'POST',
          body: {
            orderType: checkoutMode,
            tableNo: checkoutMode === 'dine_in' ? checkoutTable : '',
            addressText: addrText,
            remark: remarkText,
            userCouponId: selectedCouponId ? Number(selectedCouponId) : null,
            items: state.cart.map((i) => ({
              productId: i.productId,
              quantity: i.quantity,
              selectedOptions: i.selectedOptions,
            })),
          },
        });

        const order = created.order;
        state.cart = [];
        saveCart();

        if (method === 'counter') {
          await api(`/api/orders/${order.id}/pay`, { method: 'POST', body: { channel: 'counter' } });
          closeSheet();
          showToast(`下单成功！取餐号 ${order.pickupCode}，请到前台付款`);
          switchTab('orders');
          await loadBootstrap(true);
          return;
        }

        await triggerWechatPayment(order);
      } catch (err) {
        showToast(err.message || '提交订单失败');
      }
    }

    renderCheckout();
  }

  async function triggerWechatPayment(order) {
    const channel = isWeChatBrowser() ? 'wechat_jsapi' : 'wechat_h5';
    const res = await api(`/api/orders/${order.id}/pay`, {
      method: 'POST',
      body: { channel },
    });

    if (res.alreadyPaid) {
      closeSheet();
      showToast('订单已完成支付 ☕');
      switchTab('orders');
      await loadBootstrap(true);
      return;
    }

    // 正式微信支付 v3：需要微信静默 OAuth 获取 openid
    if (res.mode === 'live' && res.needOAuth) {
      const returnTo = window.location.pathname + window.location.search;
      window.location.href = `${res.oauthUrl}?returnTo=${encodeURIComponent(returnTo)}`;
      return;
    }

    // 正式微信内 JSAPI 支付：调起原生 WeixinJSBridge
    if (res.mode === 'live' && res.channel === 'wechat_jsapi' && res.jsapiParams) {
      const invokeBridge = () => {
        window.WeixinJSBridge.invoke('getBrandWCPayRequest', res.jsapiParams, async (wxRes) => {
          if (wxRes.err_msg === 'get_brand_wcpay_request:ok') {
            showToast(`微信支付成功！取餐号 ${order.pickupCode}`);
            closeSheet();
            switchTab('orders');
            await api(`/api/orders/${order.id}/status`);
            await loadBootstrap(true);
          } else if (wxRes.err_msg === 'get_brand_wcpay_request:cancel') {
            showToast('您已取消微信支付，可在订单页继续付款');
            closeSheet();
            switchTab('orders');
            await loadBootstrap(true);
          } else {
            showToast('微信支付未完成，请重试');
          }
        });
      };
      if (typeof window.WeixinJSBridge === 'undefined') {
        document.addEventListener('WeixinJSBridgeReady', invokeBridge, false);
      } else {
        invokeBridge();
      }
      return;
    }

    // 正式外部手机浏览器 H5 微信支付
    if (res.mode === 'live' && res.channel === 'wechat_h5' && res.h5Url) {
      const sep = res.h5Url.includes('?') ? '&' : '?';
      window.location.href = `${res.h5Url}${sep}redirect_url=${encodeURIComponent(window.location.href)}`;
      return;
    }

    // 演示微信支付收银台弹窗（未配商户证书前，完整走通支付 + 出取餐码 + 吧台响铃）
    openDemoWechatCashier(order, res.hint);
  }

  function openDemoWechatCashier(order, hint) {
    const html = `
      <div class="wx-cashier-box">
        <span class="wx-cashier-brand">✓ 微信支付收银台</span>
        <div class="wx-cashier-amount">¥${fmtMoney(order.payAmount)}</div>
        <div class="wx-cashier-meta">收款商户：${esc(state.store?.name || 'WT·顽铁 coffee')} · 取餐号 ${esc(order.pickupCode)}</div>
        <div class="wx-demo-note">
          <strong>当前为扫码点单演示模式：</strong><br/>
          ${esc(hint || '已在后端内置完整微信支付 API v3（JSAPI + H5 + 回调验签 + 原路退款）。填入顾客的微信公众号 AppID 与微信支付商户号后即可零改动切换真实收款。')}
        </div>
        <button id="btnConfirmDemoWxPay" class="btn-wxpay" type="button">确认微信支付 ¥${fmtMoney(order.payAmount)}</button>
        <button id="btnCancelDemoWxPay" class="btn-counter-pay" type="button">稍后在订单页支付</button>
      </div>
    `;
    openSheet('微信安全支付', html);

    $('btnConfirmDemoWxPay').onclick = async () => {
      try {
        $('btnConfirmDemoWxPay').disabled = true;
        $('btnConfirmDemoWxPay').textContent = '正在支付并通知吧台...';
        const done = await api(`/api/orders/${order.id}/demo-pay-confirm`, { method: 'POST' });
        closeSheet();
        showToast(`支付成功！取餐号 ${done.order.pickupCode}，咖啡师已收到订单 ☕`);
        switchTab('orders');
        await loadBootstrap(true);
      } catch (err) {
        showToast(err.message || '支付确认失败');
        $('btnConfirmDemoWxPay').disabled = false;
      }
    };

    $('btnCancelDemoWxPay').onclick = () => {
      closeSheet();
      switchTab('orders');
      loadBootstrap(true);
    };
  }

  // ==================== 订单页渲染 ====================
  const STATUS_TEXT = {
    pending_pay: '待支付',
    paid: '待制作',
    making: '制作中',
    ready: '请取餐',
    completed: '已完成',
    cancelled: '已取消',
    refunded: '已退款',
  };

  function orderStepIndex(status) {
    if (status === 'paid') return 1;
    if (status === 'making') return 2;
    if (status === 'ready') return 3;
    if (status === 'completed') return 4;
    return 0;
  }

  function renderOrders() {
    const activeStatuses = new Set(['pending_pay', 'paid', 'making', 'ready']);
    const list = state.orderFilter === 'active'
      ? state.myOrders.filter((o) => activeStatuses.has(o.orderStatus))
      : state.myOrders;

    if (!list.length) {
      $('ordersList').innerHTML = `
        <div class="empty-box">
          <p>${state.orderFilter === 'active' ? '当前没有正在制作的咖啡订单' : '还没有点过单哦'}</p>
          <button class="btn-caramel-pill" type="button" data-goto="menu" style="margin-top:8px;">去菜单逛逛 ›</button>
        </div>
      `;
      return;
    }

    $('ordersList').innerHTML = list.map((o) => {
      const step = orderStepIndex(o.orderStatus);
      const modeBadge = o.orderType === 'dine_in'
        ? `堂食 · ${esc(o.tableNo)} 桌`
        : (o.orderType === 'delivery' ? '预约配送' : '到店自提');
      return `
        <article class="order-card">
          <div class="order-top">
            <div class="pickup-box">
              <span class="pickup-label">${modeBadge} · 取餐号</span>
              <strong class="pickup-code">${esc(o.pickupCode)}</strong>
            </div>
            <span class="order-status-pill status-${esc(o.orderStatus)}">${STATUS_TEXT[o.orderStatus] || o.orderStatus}</span>
          </div>

          ${step > 0 ? `
            <div class="order-progress">
              ${['已接单', '制作中', '请取餐', '已完成'].map((lbl, idx) => `
                <div class="prog-step ${step >= idx + 1 ? 'done' : ''}">
                  <div class="prog-dot"></div>
                  <span>${lbl}</span>
                </div>
              `).join('')}
            </div>
          ` : ''}

          ${o.orderStatus === 'ready' ? `
            <div class="ready-banner">✨ 您的咖啡已出品，请凭取餐号 <strong>${esc(o.pickupCode)}</strong> ${o.orderType === 'dine_in' ? `在 ${esc(o.tableNo)} 桌等待上桌或前往吧台领取` : '前往吧台取餐'}</div>
          ` : ''}

          <div class="order-items-mini">
            ${(o.items || []).map((i) => `
              <div class="order-item-row">
                <img src="${esc(resolveAsset(i.imageUrl))}" alt="${esc(i.name)}" />
                <div class="order-item-info">
                  <strong>${esc(i.name)} × ${i.quantity}</strong>
                  <span>${esc(i.specs || '标准规格')}</span>
                </div>
                <strong style="color:var(--ink-primary);font-size:13px;">¥${fmtMoney(i.lineTotal)}</strong>
              </div>
            `).join('')}
          </div>

          ${o.remark ? `<div style="font-size:11px;color:var(--ink-muted);margin-bottom:8px;">备注：${esc(o.remark)}</div>` : ''}

          <div class="order-foot">
            <div>
              <div style="font-size:13px;font-weight:700;color:var(--caramel);">实付 ¥${fmtMoney(o.payAmount)}</div>
              <div class="order-meta-time">${esc(o.createdAt)}</div>
            </div>
            <div class="order-actions">
              ${o.payStatus === 'unpaid' && o.orderStatus === 'pending_pay' ? `<button class="btn-caramel-sm" type="button" data-continue-pay="${o.id}">立即微信支付</button>` : ''}
              <button class="btn-outline-sm" type="button" data-reorder="${o.id}">再来一单</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  // ==================== 我的页面渲染与抽屉 ====================
  function renderProfile() {
    const u = state.user;
    if (!u) return;
    $('userAvatarImg').src = resolveAsset(u.avatar);
    $('userNickname').textContent = u.nickname || '咖啡小爱';
    $('userBio').textContent = u.bio || '品味生活，从一杯好咖啡开始 ☕';
    $('userLevelBadge').textContent = `♛ ${u.levelName || '尊享会员 Lv.3'}`;
    $('userPointsText').textContent = `积分 ${u.points || 0}`;

    const activeOrdersCount = state.myOrders.filter((o) => ['pending_pay', 'paid', 'making', 'ready'].includes(o.orderStatus)).length;
    const activeBadge = $('badgeActiveOrders');
    if (activeOrdersCount > 0) {
      activeBadge.textContent = `${activeOrdersCount} 单进行中`;
      activeBadge.classList.remove('hidden');
    } else {
      activeBadge.classList.add('hidden');
    }

    const unusedCoupons = state.myCoupons.filter((c) => c.status === 'unused').length;
    $('badgeCouponsCount').textContent = `${unusedCoupons} 张可用`;
    $('badgeFavCount').textContent = `${state.favoriteIds.size} 款`;
    $('accountSettingHint').textContent = state.isDemoGuest
      ? '演示账号体验中 · 点击登录或注册个人账号'
      : `已登录：${u.phone || u.memberNo}`;
  }

  function openCouponsSheet() {
    const myUnused = state.myCoupons.filter((c) => c.status === 'unused');
    const html = `
      <p style="font-size:12px;font-weight:700;color:var(--ink-secondary);margin:0 0 8px;">🎁 可领取的门店福利</p>
      ${state.availableCoupons.length ? state.availableCoupons.map((c) => `
        <div class="coupon-card">
          <div class="coupon-val">
            <strong>¥${fmtPriceShort(c.discount)}</strong>
            <span>${c.minSpend > 0 ? `满${c.minSpend}可用` : '无门槛'}</span>
          </div>
          <div class="coupon-info">
            <strong>${esc(c.title)}</strong>
            <p>${esc(c.subtitle || `领取后 ${c.validDays} 天内有效`)}</p>
          </div>
          <button class="${c.claimedByMe ? 'btn-outline-sm' : 'btn-caramel-sm'}" type="button" data-claim-coupon="${c.id}" ${c.claimedByMe ? 'disabled' : ''}>
            ${c.claimedByMe ? '已领取' : '领取'}
          </button>
        </div>
      `).join('') : '<div class="empty-box">暂无新券可领</div>'}

      <p style="font-size:12px;font-weight:700;color:var(--ink-secondary);margin:16px 0 8px;">🎫 我的可用优惠券（${myUnused.length} 张）</p>
      ${myUnused.length ? myUnused.map((c) => `
        <div class="coupon-card">
          <div class="coupon-val">
            <strong>¥${fmtPriceShort(c.discount)}</strong>
            <span>${c.minSpend > 0 ? `满${c.minSpend}可用` : '无门槛'}</span>
          </div>
          <div class="coupon-info">
            <strong>${esc(c.title)}</strong>
            <p>有效期至 ${esc(c.expiresAt)}</p>
          </div>
          <button class="btn-outline-sm" type="button" data-use-coupon-go>去使用</button>
        </div>
      `).join('') : '<div class="empty-box">暂无可用优惠券，快去上方领取吧</div>'}
    `;
    openSheet('云边优惠券与福利', html);

    $('sheetBody').querySelectorAll('[data-claim-coupon]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          const res = await api(`/api/coupons/${btn.dataset.claimCoupon}/claim`, { method: 'POST' });
          showToast(res.message || '领取成功！');
          await loadBootstrap(true);
          openCouponsSheet();
        } catch (err) {
          showToast(err.message);
        }
      };
    });
    $('sheetBody').querySelectorAll('[data-use-coupon-go]').forEach((btn) => {
      btn.onclick = () => {
        closeSheet();
        switchTab('menu');
      };
    });
  }

  function openFavoritesSheet() {
    const favProducts = state.products.filter((p) => state.favoriteIds.has(p.id));
    const html = favProducts.length ? favProducts.map((p) => `
      <div class="sheet-card" style="display:flex;align-items:center;gap:12px;cursor:pointer;" data-fav-open="${p.id}">
        <img src="${esc(resolveAsset(p.imageUrl))}" alt="${esc(p.name)}" style="width:58px;height:58px;border-radius:12px;object-fit:cover;" />
        <div style="flex:1;min-width:0;">
          <strong style="display:block;font-size:15px;">${esc(p.name)}</strong>
          <span style="font-size:11px;color:var(--ink-muted);">${esc(p.subtitle)}</span>
          <div style="margin-top:4px;font-weight:700;color:var(--caramel);">¥${fmtPriceShort(p.price)}</div>
        </div>
        <button class="btn-caramel-sm" type="button">去点单</button>
      </div>
    `).join('') : `<div class="empty-box">还没有收藏喜欢的咖啡哦 ♡<br/><button class="btn-caramel-pill" style="margin-top:10px;" type="button" id="btnFavGoMenu">去逛逛菜单</button></div>`;
    openSheet('我的收藏夹', html);

    $('sheetBody').querySelectorAll('[data-fav-open]').forEach((el) => {
      el.onclick = () => {
        closeSheet();
        openProductDetail(el.dataset.favOpen);
      };
    });
    if ($('btnFavGoMenu')) {
      $('btnFavGoMenu').onclick = () => { closeSheet(); switchTab('menu'); };
    }
  }

  function openAddressesSheet() {
    const html = `
      ${state.addresses.map((a) => `
        <div class="sheet-card" style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
          <div>
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">
              <span class="pm-badge">${esc(a.tag)}</span>
              ${a.isDefault ? '<span class="pm-badge muted">默认</span>' : ''}
              <strong>${esc(a.contactName)}</strong>
              <span style="font-size:12px;color:var(--ink-muted);">${esc(a.phone)}</span>
            </div>
            <div style="font-size:13px;color:var(--ink-secondary);">${esc(a.address)}</div>
          </div>
          <button type="button" data-del-addr="${a.id}" style="border:none;background:none;color:#B2443A;font-size:12px;cursor:pointer;">删除</button>
        </div>
      `).join('')}

      <div class="sheet-card">
        <strong style="display:block;margin-bottom:10px;font-size:14px;">+ 新增常用地址</strong>
        <div class="field-group"><label>联系人</label><input id="addrName" class="field-input" placeholder="如：林小姐" /></div>
        <div class="field-group"><label>联系电话</label><input id="addrPhone" class="field-input" placeholder="11 位手机号" /></div>
        <div class="field-group"><label>详细地址</label><input id="addrDetail" class="field-input" placeholder="大厦 / 楼层 / 门牌号" /></div>
        <div class="field-group"><label>标签</label><input id="addrTag" class="field-input" value="公司" placeholder="公司 / 家 / 工作室" /></div>
        <button id="btnSaveAddr" class="btn-caramel-full" type="button">保存地址</button>
      </div>
    `;
    openSheet('地址管理', html);

    $('sheetBody').querySelectorAll('[data-del-addr]').forEach((b) => {
      b.onclick = async () => {
        await api(`/api/addresses/${b.dataset.delAddr}`, { method: 'DELETE' });
        showToast('已删除地址');
        await loadBootstrap(true);
        openAddressesSheet();
      };
    });

    $('btnSaveAddr').onclick = async () => {
      try {
        await api('/api/addresses', {
          method: 'POST',
          body: {
            contactName: $('addrName').value.trim(),
            phone: $('addrPhone').value.trim(),
            address: $('addrDetail').value.trim(),
            tag: $('addrTag').value.trim() || '常用',
            isDefault: state.addresses.length === 0,
          },
        });
        showToast('地址保存成功');
        await loadBootstrap(true);
        openAddressesSheet();
      } catch (err) {
        showToast(err.message);
      }
    };
  }

  function openEditProfileSheet() {
    const u = state.user || {};
    const html = `
      <div class="sheet-card">
        <div class="field-group"><label>我的昵称</label><input id="profNick" class="field-input" value="${esc(u.nickname || '')}" /></div>
        <div class="field-group"><label>个性签名</label><input id="profBio" class="field-input" value="${esc(u.bio || '')}" /></div>
        <button id="btnSaveProf" class="btn-caramel-full" type="button">保存个人资料</button>
      </div>
    `;
    openSheet('编辑个人资料', html);
    $('btnSaveProf').onclick = async () => {
      try {
        await api('/api/profile', {
          method: 'POST',
          body: { nickname: $('profNick').value.trim(), bio: $('profBio').value.trim() },
        });
        showToast('资料已更新');
        closeSheet();
        await loadBootstrap(true);
      } catch (err) {
        showToast(err.message);
      }
    };
  }

  function openAccountSheet() {
    const u = state.user || {};
    const html = `
      <div class="sheet-card" style="font-size:13px;line-height:1.6;">
        <div>当前身份：<strong>${esc(u.nickname || '演示账号')}</strong>（${esc(u.memberNo || 'YB-1001')}）</div>
        <div style="color:var(--ink-muted);font-size:12px;">会员等级：${esc(u.levelName || '')} · 累计消费 ¥${fmtMoney(u.totalSpent || 0)}</div>
        ${!state.isDemoGuest ? `<button id="btnLogout" class="btn-outline-sm" style="margin-top:8px;" type="button">退出当前账号</button>` : ''}
      </div>

      <div class="sheet-card">
        <strong style="display:block;margin-bottom:10px;">手机号登录 / 新会员注册</strong>
        <div class="field-group"><label>手机号</label><input id="authPhone" class="field-input" placeholder="13800138888" /></div>
        <div class="field-group"><label>密码（演示账号密码 123456）</label><input id="authPass" class="field-input" type="password" placeholder="至少 6 位密码" /></div>
        <div class="field-group"><label>昵称（仅新注册时需要）</label><input id="authNick" class="field-input" placeholder="如：咖啡爱好者" /></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <button id="btnDoLogin" class="btn-caramel-full" type="button" style="font-size:14px;padding:11px;">登录</button>
          <button id="btnDoReg" class="btn-counter-pay" type="button" style="margin-top:0;">注册送券</button>
        </div>
      </div>

      <div style="text-align:center;margin-top:10px;">
        <a href="${BASE}/admin" style="font-size:12px;color:var(--ink-muted);text-decoration:underline;">店员 / 吧台接单后台入口 ›</a>
      </div>
    `;
    openSheet('账号与系统设置', html);

    if ($('btnLogout')) {
      $('btnLogout').onclick = () => {
        localStorage.removeItem(TOKEN_KEY);
        closeSheet();
        showToast('已切换回默认体验账号');
        loadBootstrap(true);
      };
    }
    $('btnDoLogin').onclick = async () => {
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: { phone: $('authPhone').value.trim(), password: $('authPass').value },
        });
        localStorage.setItem(TOKEN_KEY, res.token);
        closeSheet();
        showToast(`欢迎回来，${res.user.nickname} ☕`);
        loadBootstrap(true);
      } catch (err) {
        showToast(err.message);
      }
    };
    $('btnDoReg').onclick = async () => {
      try {
        const res = await api('/api/auth/register', {
          method: 'POST',
          body: {
            phone: $('authPhone').value.trim(),
            password: $('authPass').value,
            nickname: $('authNick').value.trim() || '云边新客',
          },
        });
        localStorage.setItem(TOKEN_KEY, res.token);
        closeSheet();
        showToast('注册成功！已赠送新客立减券 🎁');
        loadBootstrap(true);
      } catch (err) {
        showToast(err.message);
      }
    };
  }

  // ==================== Tab 切换与事件绑定 ====================
  function switchTab(tabName) {
    state.tab = tabName;
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${tabName}`));
    document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.tab === tabName));
    renderFloatingCart();
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (tabName === 'orders') {
      refreshMyOrders();
    }
  }

  async function refreshMyOrders() {
    try {
      const data = await api('/api/orders/mine');
      state.myOrders = data.orders || [];
      renderOrders();
      renderProfile();
    } catch {}
  }

  async function toggleFavorite(productId) {
    try {
      const res = await api('/api/favorites/toggle', {
        method: 'POST',
        body: { productId: Number(productId) },
      });
      if (res.favorited) state.favoriteIds.add(Number(productId));
      else state.favoriteIds.delete(Number(productId));
      renderMenu();
      renderProfile();
      updateDetailFavBtn();
      showToast(res.favorited ? '已加入收藏夹 ♥' : '已取消收藏');
    } catch (err) {
      showToast(err.message);
    }
  }

  function bindEvents() {
    // 底部导航
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 快捷跳转
    document.body.addEventListener('click', (e) => {
      const gotoBtn = e.target.closest('[data-goto]');
      if (gotoBtn) {
        switchTab(gotoBtn.dataset.goto);
        return;
      }

      const favBtn = e.target.closest('[data-toggle-fav]');
      if (favBtn) {
        e.stopPropagation();
        toggleFavorite(favBtn.dataset.toggleFav);
        return;
      }

      const quickAdd = e.target.closest('[data-quick-add]');
      if (quickAdd) {
        e.stopPropagation();
        const p = state.products.find((x) => x.id === Number(quickAdd.dataset.quickAdd));
        if (p) addItemToCart(p, {}, 1);
        return;
      }

      const openProd = e.target.closest('[data-open-product]');
      if (openProd) {
        openProductDetail(openProd.dataset.openProduct);
        return;
      }

      const catBtn = e.target.closest('[data-cat-id]');
      if (catBtn) {
        state.activeCategoryId = Number(catBtn.dataset.catId);
        state.searchQuery = '';
        $('menuSearchInput').value = '';
        renderMenu();
        return;
      }

      const optPill = e.target.closest('[data-opt-key]');
      if (optPill) {
        state.detailSelections[optPill.dataset.optKey] = optPill.dataset.optVal;
        renderDetailOptions();
        updateDetailPricing();
        return;
      }

      const contPay = e.target.closest('[data-continue-pay]');
      if (contPay) {
        const order = state.myOrders.find((o) => o.id === Number(contPay.dataset.continuePay));
        if (order) triggerWechatPayment(order);
        return;
      }

      const reorder = e.target.closest('[data-reorder]');
      if (reorder) {
        const order = state.myOrders.find((o) => o.id === Number(reorder.dataset.reorder));
        if (order) {
          (order.items || []).forEach((it) => {
            const prod = state.products.find((p) => p.id === it.productId);
            if (prod) addItemToCart(prod, {}, it.quantity || 1);
          });
          switchTab('menu');
          openCartDrawer();
        }
      }
    });

    $('btnHeroOrderNow').onclick = () => switchTab('menu');
    $('btnQuickMode').onclick = () => openModePickerSheet();
    $('btnMenuModeSwitch').onclick = () => openModePickerSheet();

    $('newBannerCard').onclick = () => {
      const targetId = state.store?.newBannerProductId || state.products.find((p) => p.isNew)?.id || state.products[0]?.id;
      if (targetId) openProductDetail(targetId);
    };

    $('btnOpenCouponsFromHome').onclick = () => openCouponsSheet();
    $('btnJoinPromo').onclick = () => openCouponsSheet();
    $('memberPromoCard').onclick = (e) => {
      if (e.target.closest('button')) return;
      openCouponsSheet();
    };

    $('menuSearchInput').oninput = (e) => {
      state.searchQuery = e.target.value;
      renderMenu();
    };

    // 商品详情交互
    $('btnCloseDetail').onclick = closeProductDetail;
    $('btnDetailFav').onclick = () => {
      if (state.detailProduct) toggleFavorite(state.detailProduct.id);
    };
    $('btnDetailQtyMinus').onclick = () => {
      state.detailQty = Math.max(1, state.detailQty - 1);
      updateDetailPricing();
    };
    $('btnDetailQtyPlus').onclick = () => {
      state.detailQty = Math.min(20, state.detailQty + 1);
      updateDetailPricing();
    };
    $('btnDetailAddCart').onclick = () => {
      if (!state.detailProduct) return;
      addItemToCart(state.detailProduct, state.detailSelections, state.detailQty);
      closeProductDetail();
    };

    // 悬浮购物车
    $('btnOpenCartDrawer').onclick = openCartDrawer;
    $('btnGoCheckout').onclick = openCheckoutSheet;

    // 订单筛选
    document.querySelectorAll('[data-order-filter]').forEach((btn) => {
      btn.onclick = () => {
        state.orderFilter = btn.dataset.orderFilter;
        document.querySelectorAll('[data-order-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderOrders();
      };
    });

    // 我的菜单
    $('btnEditProfile').onclick = openEditProfileSheet;
    document.querySelectorAll('.profile-menu-item').forEach((item) => {
      item.onclick = () => {
        const act = item.dataset.action;
        if (act === 'orders') switchTab('orders');
        else if (act === 'coupons') openCouponsSheet();
        else if (act === 'favorites') openFavoritesSheet();
        else if (act === 'addresses') openAddressesSheet();
        else if (act === 'settings') openAccountSheet();
      };
    });

    // 关闭抽屉
    $('btnCloseSheet').onclick = closeSheet;
    $('sheetBackdrop').onclick = closeSheet;
  }

  // 启动实时订单状态轮询（每 6 秒同步吧台制作/叫号状态）
  function startOrderPolling() {
    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => {
      if (state.tab === 'orders' || state.myOrders.some((o) => ['paid', 'making', 'ready'].includes(o.orderStatus))) {
        refreshMyOrders();
      }
    }, 6000);
  }

  consumeUrlParams();
  bindEvents();
  loadBootstrap();
  startOrderPolling();
})();
