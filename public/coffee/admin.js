(() => {
  const BASE = window.location.pathname.startsWith('/coffee') ? '/coffee' : '';
  const ADMIN_TOKEN_KEY = 'yunbian_coffee_admin_token';

  const PRESET_IMAGES = [
    { label: '招牌热拿铁（水彩）', url: '/coffee/assets/item-latte.jpg' },
    { label: '层次冰拿铁（水彩）', url: '/coffee/assets/item-iced-latte.jpg' },
    { label: '冰美式/冷萃（水彩）', url: '/coffee/assets/item-americano.jpg' },
    { label: '焦糖玛奇朵（水彩）', url: '/coffee/assets/item-caramel.jpg' },
    { label: '桂花拿铁（水彩）', url: '/coffee/assets/osmanthus-latte.jpg' },
    { label: '白桃乌龙茶饮（水彩）', url: '/coffee/assets/item-tea.jpg' },
    { label: '可颂与巴斯克（水彩）', url: '/coffee/assets/item-lightfood.jpg' },
  ];

  const state = {
    section: 'kds',
    data: null,
    selectedQrTarget: { type: 'pickup', tableNo: '', label: '前台扫码自提' },
    lastMaxOrderId: 0,
    liveTimer: null,
  };

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fmtMoney(n) { return Number(n || 0).toFixed(2); }

  function resolveAsset(url) {
    if (!url) return `${BASE}/assets/item-latte.jpg`;
    if (BASE === '' && url.startsWith('/coffee/')) return url.slice('/coffee'.length);
    return url;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('adminToast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  // 温暖咖啡馆风铃新单提示音（纯 Web Audio API，零音频文件依赖）
  function playOrderChime() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [523.25, 659.25, 783.99].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const t0 = ctx.currentTime + i * 0.13;
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.48);
      });
    } catch {}
  }

  async function api(path, options = {}) {
    const token = localStorage.getItem(ADMIN_TOKEN_KEY);
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`${BASE}${path}`, {
      ...options,
      headers,
      body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body,
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401 || resp.status === 403) {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      showLogin();
      throw new Error(data.error || '请重新登录 WT·顽铁 coffee 吧台后台');
    }
    if (!resp.ok) throw new Error(data.error || `请求失败 (${resp.status})`);
    return data;
  }

  function showLogin() {
    $('loginGate').classList.remove('hidden');
    $('adminShell').classList.add('hidden');
    clearInterval(state.liveTimer);
  }

  function showDashboard() {
    $('loginGate').classList.add('hidden');
    $('adminShell').classList.remove('hidden');
  }

  async function doLogin() {
    $('loginErr').classList.add('hidden');
    try {
      const res = await fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account: $('loginAccount').value.trim(),
          password: $('loginPassword').value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '登录失败');
      if (data.user?.role !== 'admin') throw new Error('该账号无 WT·顽铁 coffee 吧台主理人权限');
      localStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      showDashboard();
      await loadDashboard();
      startLivePolling();
    } catch (err) {
      $('loginErr').textContent = err.message;
      $('loginErr').classList.remove('hidden');
    }
  }

  async function loadDashboard() {
    const data = await api('/api/admin/dashboard');
    state.data = data;
    const maxId = (data.orders || []).reduce((m, o) => Math.max(m, o.id), 0);
    if (!state.lastMaxOrderId) state.lastMaxOrderId = maxId;

    renderHeaderAndKpi();
    renderKds();
    renderOrdersAndCharts();
    renderProducts();
    renderTablesSection();
    renderMarketing();
    renderSettings();
  }

  function renderHeaderAndKpi() {
    const { store, stats, wxPayStatus, system } = state.data;
    $('sideStoreName').textContent = store.name;
    $('kpiTodayRev').textContent = `¥${fmtMoney(stats.todayRevenue)}`;
    $('kpiMonthRev').textContent = `本月 ¥${fmtMoney(stats.monthRevenue)} · 累计 ¥${fmtMoney(stats.totalRevenue)}`;
    $('kpiTodayCups').textContent = `${stats.todayCups} 杯`;
    $('kpiTodayOrders').textContent = `今日共 ${stats.todayOrdersCount} 笔订单`;
    $('kpiBusyCount').textContent = `${stats.pendingMakeCount + stats.makingCount} 单`;
    $('kpiReadyCount').textContent = `${stats.readyCount} 单待取餐/上桌`;
    $('kpiMembers').textContent = `${stats.memberCount} 人`;
    $('kpiDbInfo').textContent = `${system.dbFile} (${system.dbSizeKb} KB)`;

    const badge = $('navBadgePending');
    if (stats.pendingMakeCount > 0) {
      badge.textContent = String(stats.pendingMakeCount);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const chip = $('wxModeChip');
    const isLive = wxPayStatus.effectiveMode === 'live';
    chip.textContent = isLive ? '微信支付：正式收款已启用' : '微信支付：演示模式（填商户号自动切换）';
    chip.className = `status-chip ${isLive ? 'live' : 'demo'}`;

    const token = localStorage.getItem(ADMIN_TOKEN_KEY);
    // 导出链接通过 fetch 带鉴权下载，避免无 token 403
    $('btnExportOrdersCsv').onclick = (e) => { e.preventDefault(); downloadAuthedFile('/api/admin/export/orders.csv', 'yunbian-coffee-orders.csv'); };
    $('btnExportBackupJson').onclick = (e) => { e.preventDefault(); downloadAuthedFile('/api/admin/backup.json', 'yunbian-coffee-backup.json'); };
    void token;
  }

  async function downloadAuthedFile(path, filename) {
    try {
      const token = localStorage.getItem(ADMIN_TOKEN_KEY);
      const resp = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!resp.ok) throw new Error('导出失败');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast(err.message);
    }
  }

  // ==================== KDS 吧台接单看板 ====================
  function renderTicketCard(o) {
    const modeLabel = o.orderType === 'dine_in'
      ? `堂食 ${o.tableNo} 桌`
      : (o.orderType === 'delivery' ? '预约配送' : '到店自提');
    let primaryBtn = '';
    if (o.orderStatus === 'pending_pay') {
      primaryBtn = `<button class="btn-green-sm" data-order-next="${o.id}:making">确认已收款并制作</button>`;
    } else if (o.orderStatus === 'paid') {
      primaryBtn = `<button class="btn-primary sm" data-order-next="${o.id}:making">接单 · 开始制作</button>`;
    } else if (o.orderStatus === 'making') {
      primaryBtn = `<button class="btn-green-sm" data-order-next="${o.id}:ready">出杯 · 通知取餐</button>`;
    } else if (o.orderStatus === 'ready') {
      primaryBtn = `<button class="btn-primary sm" data-order-next="${o.id}:completed">核销已完成</button>`;
    }

    return `
      <div class="ticket-card">
        <div class="ticket-top">
          <div>
            <span class="ticket-code">${esc(o.pickupCode)}</span>
            <div style="font-size:11px;color:var(--ink-sub);">${esc(o.customerName)} · ${esc(o.createdAt.slice(11, 16))}</div>
          </div>
          <span class="ticket-mode">${esc(modeLabel)}</span>
        </div>
        ${(o.items || []).map((it) => `
          <div class="ticket-item">
            <div>
              <strong>${esc(it.name)}</strong>
              <small>${esc(it.specs || '标准规格')}</small>
            </div>
            <strong>× ${it.quantity}</strong>
          </div>
        `).join('')}
        ${o.addressText ? `<div class="ticket-remark">📍 配送：${esc(o.addressText)}</div>` : ''}
        ${o.remark ? `<div class="ticket-remark">📝 备注：${esc(o.remark)}</div>` : ''}
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--ink-sub);margin-top:6px;">
          <span>实付 ¥${fmtMoney(o.payAmount)}</span>
          <span>${o.payStatus === 'paid' ? '已支付' : '待付款'}</span>
        </div>
        <div class="ticket-actions">
          ${primaryBtn}
          ${o.payStatus === 'paid' ? `<button class="btn-danger-xs" data-order-refund="${o.id}">退款</button>` : `<button class="btn-danger-xs" data-order-next="${o.id}:cancelled">取消</button>`}
        </div>
      </div>
    `;
  }

  function renderKds() {
    const orders = state.data.orders || [];
    const paid = orders.filter((o) => o.orderStatus === 'paid');
    const making = orders.filter((o) => o.orderStatus === 'making');
    const ready = orders.filter((o) => o.orderStatus === 'ready');
    const unpaid = orders.filter((o) => o.orderStatus === 'pending_pay');

    $('kdsCountPaid').textContent = String(paid.length);
    $('kdsCountMaking').textContent = String(making.length);
    $('kdsCountReady').textContent = String(ready.length);

    $('kdsListPaid').innerHTML = paid.length ? paid.map(renderTicketCard).join('') : '<div class="muted" style="text-align:center;padding:28px 0;">暂无待制作新单 ☕</div>';
    $('kdsListMaking').innerHTML = making.length ? making.map(renderTicketCard).join('') : '<div class="muted" style="text-align:center;padding:28px 0;">吧台空闲中</div>';
    $('kdsListReady').innerHTML = ready.length ? ready.map(renderTicketCard).join('') : '<div class="muted" style="text-align:center;padding:28px 0;">暂无待取餐饮品</div>';

    const unpaidWrap = $('kdsUnpaidWrap');
    if (unpaid.length) {
      unpaidWrap.classList.remove('hidden');
      $('kdsListUnpaid').innerHTML = unpaid.map(renderTicketCard).join('');
    } else {
      unpaidWrap.classList.add('hidden');
    }
  }

  // ==================== 全部订单与图表 ====================
  const STATUS_ZH = {
    pending_pay: '待支付', paid: '待制作', making: '制作中',
    ready: '待取餐', completed: '已完成', cancelled: '已取消', refunded: '已退款',
  };

  function renderOrdersAndCharts() {
    const { stats, topProducts, orders } = state.data;
    const maxRev = Math.max(10, ...(stats.trend || []).map((t) => t.revenue));
    $('trendChart').innerHTML = (stats.trend || []).map((t) => {
      const h = Math.max(8, Math.round((t.revenue / maxRev) * 110));
      return `
        <div class="bar-col">
          <span class="bar-val">¥${Math.round(t.revenue)}</span>
          <div class="bar-fill" style="height:${h}px;" title="${t.label}: ¥${fmtMoney(t.revenue)} / ${t.cups}杯"></div>
          <span class="bar-lbl">${esc(t.label)}</span>
        </div>
      `;
    }).join('');

    $('topProductsList').innerHTML = (topProducts || []).map((p, i) => `
      <div class="top-row">
        <span class="top-rank">${i + 1}</span>
        <img src="${esc(resolveAsset(p.imageUrl))}" alt="${esc(p.name)}" />
        <div style="flex:1;"><strong>${esc(p.name)}</strong><div class="muted">¥${p.price}</div></div>
        <strong style="color:var(--caramel-dark);">${p.salesCount} 杯</strong>
      </div>
    `).join('');

    const kw = ($('orderSearch')?.value || '').trim().toLowerCase();
    const filtered = orders.filter((o) => {
      if (!kw) return true;
      return o.pickupCode.toLowerCase().includes(kw) || o.orderNo.toLowerCase().includes(kw) || (o.tableNo || '').toLowerCase().includes(kw) || (o.customerName || '').toLowerCase().includes(kw);
    });

    $('ordersTableBody').innerHTML = filtered.map((o) => `
      <tr>
        <td>
          <strong style="font-size:15px;color:var(--caramel-dark);">${esc(o.pickupCode)}</strong>
          <div class="muted">${o.orderType === 'dine_in' ? `堂食 ${esc(o.tableNo)}` : (o.orderType === 'delivery' ? '配送' : '自提')}</div>
          <div class="muted" style="font-size:11px;">${esc(o.orderNo)}</div>
        </td>
        <td>
          ${(o.items || []).map((i) => `<div>${esc(i.name)} ×${i.quantity} <span class="muted">(${esc(i.specs)})</span></div>`).join('')}
          ${o.remark ? `<div class="muted">备注：${esc(o.remark)}</div>` : ''}
        </td>
        <td>
          <strong>¥${fmtMoney(o.payAmount)}</strong>
          <div class="muted">${esc(o.payChannel)} · ${o.payStatus}</div>
        </td>
        <td><span class="status-chip ${o.orderStatus === 'completed' || o.orderStatus === 'ready' ? 'live' : 'demo'}">${STATUS_ZH[o.orderStatus] || o.orderStatus}</span></td>
        <td class="muted">${esc(o.createdAt)}</td>
        <td>
          ${o.payStatus === 'paid' && o.orderStatus !== 'refunded' ? `<button class="btn-danger-xs" data-order-refund="${o.id}">退款</button>` : '<span class="muted">-</span>'}
        </td>
      </tr>
    `).join('');
  }

  // ==================== 菜单商品管理 ====================
  function renderProducts() {
    const catMap = new Map((state.data.categories || []).map((c) => [c.id, c.name]));
    $('adminProductsGrid').innerHTML = (state.data.products || []).map((p) => `
      <div class="admin-prod-card ${p.isAvailable ? '' : 'off'}">
        <div class="admin-prod-top">
          <img src="${esc(resolveAsset(p.imageUrl))}" alt="${esc(p.name)}" />
          <div class="admin-prod-meta">
            <strong>${esc(p.name)} ${p.badge ? `<span class="muted">[${esc(p.badge)}]</span>` : ''}</strong>
            <p>${esc(catMap.get(p.categoryId) || '')} · 销量 ${p.salesCount}</p>
            <p>${esc(p.subtitle)}</p>
            <strong style="color:var(--caramel);">¥${fmtMoney(p.price)}</strong>
          </div>
        </div>
        <div class="admin-prod-foot">
          <span class="muted">${p.isAvailable ? '● 上架中' : '○ 已售罄下架'}${p.isRecommended ? ' · 首页推荐' : ''}</span>
          <div class="btn-group">
            <button class="btn-outline sm" data-edit-prod="${p.id}">编辑</button>
            <button class="btn-outline sm" data-toggle-prod="${p.id}">${p.isAvailable ? '下架' : '上架'}</button>
            <button class="btn-danger-xs" data-del-prod="${p.id}">删</button>
          </div>
        </div>
      </div>
    `).join('');
  }

  function openProductModal(prod = null) {
    const cats = state.data.categories || [];
    const html = `
      <div class="form-grid-2">
        <div class="form-row"><label>商品名称</label><input id="pmName" class="input" value="${esc(prod?.name || '')}" placeholder="如：生椰拿铁" /></div>
        <div class="form-row"><label>所属分类</label>
          <select id="pmCat" class="input">
            ${cats.map((c) => `<option value="${c.id}" ${prod?.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="form-grid-2">
        <div class="form-row"><label>售价（元）</label><input id="pmPrice" class="input" type="number" step="0.5" value="${prod?.price ?? 18}" /></div>
        <div class="form-row"><label>划线原价（可选）</label><input id="pmOrigPrice" class="input" type="number" step="0.5" value="${prod?.originalPrice ?? ''}" /></div>
      </div>
      <div class="form-grid-2">
        <div class="form-row"><label>简短卖点</label><input id="pmSub" class="input" value="${esc(prod?.subtitle || '')}" placeholder="醇香丝滑 · 经典之选" /></div>
        <div class="form-row"><label>角标（如 招牌/新品/限量）</label><input id="pmBadge" class="input" value="${esc(prod?.badge || '')}" /></div>
      </div>
      <div class="form-row"><label>详情简介文案</label><textarea id="pmDesc" class="input" rows="3">${esc(prod?.description || '')}</textarea></div>
      <div class="form-row">
        <label>手绘水彩配图（可选内置素材或粘贴外部图片 URL）</label>
        <select id="pmImgPreset" class="input" style="margin-bottom:6px;">
          <option value="">— 选择内置水彩插画 —</option>
          ${PRESET_IMAGES.map((img) => `<option value="${img.url}" ${prod?.imageUrl === img.url ? 'selected' : ''}>${img.label}</option>`).join('')}
        </select>
        <input id="pmImgUrl" class="input" value="${esc(prod?.imageUrl || '/coffee/assets/item-latte.jpg')}" />
      </div>
      <div class="form-grid-2" style="margin-bottom:14px;">
        <label style="font-size:13px;"><input id="pmRec" type="checkbox" ${prod?.isRecommended ? 'checked' : ''} /> 展示在首页「推荐饮品」</label>
        <label style="font-size:13px;"><input id="pmNew" type="checkbox" ${prod?.isNew ? 'checked' : ''} /> 标记为新品</label>
      </div>
      <button id="btnSaveProdModal" class="btn-primary full" type="button">保存商品</button>
    `;
    openModal(prod ? `编辑商品：${prod.name}` : '新增咖啡/轻食商品', html);

    $('pmImgPreset').onchange = (e) => {
      if (e.target.value) $('pmImgUrl').value = e.target.value;
    };
    $('btnSaveProdModal').onclick = async () => {
      try {
        await api('/api/admin/products', {
          method: 'POST',
          body: {
            id: prod?.id,
            name: $('pmName').value.trim(),
            categoryId: Number($('pmCat').value),
            price: Number($('pmPrice').value),
            originalPrice: $('pmOrigPrice').value ? Number($('pmOrigPrice').value) : null,
            subtitle: $('pmSub').value.trim(),
            badge: $('pmBadge').value.trim(),
            description: $('pmDesc').value.trim(),
            imageUrl: $('pmImgUrl').value.trim(),
            isRecommended: $('pmRec').checked,
            isNew: $('pmNew').checked,
            isAvailable: prod ? prod.isAvailable : true,
            options: prod?.options,
          },
        });
        closeModal();
        showToast('商品保存成功');
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };
  }

  // ==================== 桌码与高清打印立牌生成 ====================
  function defaultCustomerBaseUrl() {
    const cleanOrigin = window.location.origin;
    return `${cleanOrigin}${BASE || ''}`;
  }

  function renderTablesSection() {
    if (!$('qrBaseUrlInput').value) {
      $('qrBaseUrlInput').value = defaultCustomerBaseUrl();
    }
    const tables = state.data.tables || [];
    const sel = state.selectedQrTarget;

    const cards = [
      `
        <div class="t-card ${sel.type === 'pickup' ? 'active' : ''}" data-select-qr="pickup">
          <strong>🛍 前台自提码</strong>
          <span>扫码即点 · 生成取餐码</span>
          <span class="muted">入口总码</span>
        </div>
      `,
      ...tables.map((t) => `
        <div class="t-card ${sel.type === 'table' && sel.tableNo === t.table_no ? 'active' : ''}" data-select-qr="table:${esc(t.table_no)}">
          <strong>🪑 ${esc(t.table_no)} 桌</strong>
          <span>${esc(t.label)} · ${esc(t.area)}</span>
          <button class="btn-danger-xs" type="button" data-del-table="${t.id}">删除</button>
        </div>
      `),
    ];
    $('tablesCardList').innerHTML = cards.join('');
    renderPlacardCanvas();
  }

  let placardLogoImg = null;
  function ensurePlacardLogo(onReady) {
    if (placardLogoImg && placardLogoImg.complete && placardLogoImg.naturalWidth > 0) return placardLogoImg;
    if (!placardLogoImg) {
      placardLogoImg = new Image();
      placardLogoImg.onload = () => { if (onReady) onReady(); };
      placardLogoImg.src = `${BASE}/assets/logo-wt-icon.png`;
    }
    return null;
  }

  function renderPlacardCanvas() {
    const base = ($('qrBaseUrlInput').value || defaultCustomerBaseUrl()).replace(/\/+$/, '');
    const sel = state.selectedQrTarget;
    const targetUrl = sel.type === 'table'
      ? `${base}/?table=${encodeURIComponent(sel.tableNo)}`
      : `${base}/`;

    const titleText = sel.type === 'table' ? `堂食桌贴预览 · ${sel.tableNo} 桌` : '前台自提点单立牌预览';
    $('qrPreviewTitle').textContent = titleText;
    $('qrPreviewUrl').textContent = `扫码目标链接：${targetUrl}`;

    const canvas = $('placardCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const storeName = state.data?.store?.name || 'WT·顽铁 coffee';
    const slogan = state.data?.store?.slogan || '一杯咖啡，触及云端';
    const logoImg = ensurePlacardLogo(() => renderPlacardCanvas());

    // 暖米宣纸背景
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#FCF8F0');
    grad.addColorStop(1, '#F3E7D5');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // 双线复古细边框
    ctx.strokeStyle = 'rgba(157, 90, 42, 0.35)';
    ctx.lineWidth = 4;
    ctx.strokeRect(26, 26, W - 52, H - 52);
    ctx.strokeStyle = 'rgba(157, 90, 42, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(38, 38, W - 76, H - 76);

    // 顶部 WT·顽铁 coffee Logo 图形 + 店名
    ctx.textAlign = 'center';
    if (logoImg) {
      ctx.drawImage(logoImg, (W - 106) / 2, 56, 106, 106);
    }

    ctx.fillStyle = '#2C190F';
    ctx.font = 'bold 46px "Songti SC", "STSong", serif';
    ctx.fillText(storeName, W / 2, 208);

    ctx.fillStyle = '#8C6A52';
    ctx.font = '21px "PingFang SC", sans-serif';
    ctx.fillText(`— ${slogan} —`, W / 2, 244);

    // 桌号/自提徽章
    ctx.fillStyle = '#9D5A2A';
    const pillW = 300;
    const pillH = 56;
    const pillX = (W - pillW) / 2;
    const pillY = 266;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 28);
    ctx.fill();

    ctx.fillStyle = '#FFFDF9';
    ctx.font = 'bold 28px "PingFang SC", sans-serif';
    ctx.fillText(sel.type === 'table' ? `堂食 · ${sel.tableNo} 桌` : '微信扫码 · 免排队自提', W / 2, pillY + 38);

    // 白色二维码底卡
    const qrSize = 390;
    const qrX = (W - qrSize) / 2;
    const qrY = 358;
    ctx.fillStyle = '#FFFDF9';
    ctx.beginPath();
    ctx.roundRect(qrX - 22, qrY - 22, qrSize + 44, qrSize + 44, 24);
    ctx.fill();
    ctx.strokeStyle = 'rgba(157, 90, 42, 0.22)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 绘制标准二维码
    const tmpCanvas = document.createElement('canvas');
    window.YunbianQR.drawQRToCanvas(tmpCanvas, targetUrl, {
      size: qrSize,
      quiet: 3,
      fg: '#2C190F',
      bg: '#FFFDF9',
    });
    ctx.drawImage(tmpCanvas, qrX, qrY, qrSize, qrSize);

    // 底部提示文案
    ctx.fillStyle = '#4A2C1D';
    ctx.font = 'bold 31px "PingFang SC", sans-serif';
    ctx.fillText('微信扫一扫 · 自助点单', W / 2, 836);

    ctx.fillStyle = '#8C6A52';
    ctx.font = '21px "PingFang SC", sans-serif';
    ctx.fillText(sel.type === 'table' ? '下单后现磨现萃，为您送至本桌' : '支持微信支付 · 手机实时查看取餐号', W / 2, 878);

    ctx.fillStyle = '#B08F76';
    ctx.font = '18px "PingFang SC", sans-serif';
    ctx.fillText(state.data?.store?.hours || '08:00 - 21:30', W / 2, 920);
  }

  // ==================== 营销活动与优惠券 ====================
  function renderMarketing() {
    const s = state.data.store;
    $('mktPromoTitle').value = s.promo_title || '';
    $('mktPromoSub').value = s.promo_subtitle || '';
    $('mktThreshold').value = s.promo_threshold ?? 50;
    $('mktDiscount').value = s.promo_discount ?? 10;
    $('mktNewTitle').value = s.new_banner_title || '';
    $('mktNewItem').value = s.new_banner_item || '';
    $('mktNewDesc').value = s.new_banner_desc || '';
    $('mktNewProdId').innerHTML = (state.data.products || []).map((p) =>
      `<option value="${p.id}" ${p.id === s.new_banner_product_id ? 'selected' : ''}>${esc(p.name)} (¥${p.price})</option>`
    ).join('');

    $('adminCouponsList').innerHTML = (state.data.coupons || []).map((c) => `
      <div class="wx-check-row" style="margin-bottom:9px;">
        <div>
          <strong>${esc(c.title)}</strong>
          <div class="muted">${c.min_spend > 0 ? `满 ¥${c.min_spend} 减 ¥${c.discount}` : `无门槛立减 ¥${c.discount}`} · 已领 ${c.claimed_count}/${c.total_count} · 有效 ${c.valid_days} 天</div>
        </div>
        <button class="btn-danger-xs" data-del-coupon="${c.id}">删除</button>
      </div>
    `).join('') || '<div class="muted">暂无优惠券</div>';
  }

  // ==================== 门店配置与微信支付中心 ====================
  function renderSettings() {
    const s = state.data.store;
    $('stName').value = s.name || '';
    $('stEngName').value = s.english_name || '';
    $('stSlogan').value = s.slogan || '';
    $('stSubSlogan').value = s.sub_slogan || '';
    $('stProfileQuote').value = s.profile_quote || '';
    $('stFooterQuote').value = s.footer_quote || '';
    $('stAddress').value = s.address || '';
    $('stHours').value = s.hours || '';
    $('stPickupPrefix').value = s.pickup_prefix || 'A';
    $('stNotice').value = s.notice || '';
    $('stWxPayMode').value = s.wx_pay_mode || 'auto';
    if ($('stMiniReviewMode')) $('stMiniReviewMode').value = s.mini_review_mode ? '1' : '0';

    const wx = state.data.wxPayStatus;
    const isLive = wx.effectiveMode === 'live';
    $('wxLiveBadge').textContent = isLive ? '● 正式微信支付已就绪' : '○ 当前使用演示通道';
    $('wxLiveBadge').className = `status-chip ${isLive ? 'live' : 'demo'}`;

    const notifyOrigin = state.data.origin || window.location.origin;
    $('wxNotifyUrlText').textContent = `${notifyOrigin}${BASE}/api/pay/wechat/notify`;

    $('wxChecksList').innerHTML = (wx.checks || []).map((c) => `
      <div class="wx-check-row">
        <div>
          <code>${esc(c.key)}</code>
          <div class="muted">${esc(c.label)}</div>
        </div>
        <span class="${c.ready ? 'dot-ok' : 'dot-wait'}">${c.ready ? '✓ 已配置' : (c.required ? '待填入环境变量' : '可选')}</span>
      </div>
    `).join('');
  }

  // ==================== 弹窗控制 ====================
  function openModal(title, html) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = html;
    $('modalBackdrop').classList.remove('hidden');
    $('modalBox').classList.remove('hidden');
  }

  function closeModal() {
    $('modalBackdrop').classList.add('hidden');
    $('modalBox').classList.add('hidden');
  }

  // ==================== 实时轮询与响铃 ====================
  function startLivePolling() {
    clearInterval(state.liveTimer);
    state.liveTimer = setInterval(async () => {
      try {
        const live = await api('/api/admin/orders/live');
        if (live.latestOrderId > state.lastMaxOrderId) {
          state.lastMaxOrderId = live.latestOrderId;
          if ($('chkSound').checked) playOrderChime();
          showToast('🔔 收到新的 WT·顽铁 coffee 点单！');
          await loadDashboard();
        }
      } catch {}
    }, 5000);
  }

  // ==================== 事件绑定 ====================
  const SEC_TITLES = {
    kds: ['吧台实时接单看板', '每 5 秒自动同步新单 · 支持一键流转制作与叫号'],
    orders: ['订单流水与营业报表', '独立咖啡财务账本 · 支持导出 CSV 与 JSON 备份'],
    products: ['菜单与饮品管理', '随时增删改商品、调价、上下架或换配图'],
    tables: ['扫码桌贴与立牌生成', '纯本地高清渲染，支持一键下载打印亚克力桌牌'],
    marketing: ['满减活动与优惠券', '灵活配置消费满 50 送 10、新品横幅与领券活动'],
    settings: ['门店配置与微信支付 v3 对接', '随时替换为顾客真实店名，填入商户号即启用真微信支付'],
  };

  function bindEvents() {
    $('btnLogin').onclick = doLogin;
    $('loginPassword').onkeydown = (e) => { if (e.key === 'Enter') doLogin(); };
    $('btnTestBell').onclick = playOrderChime;
    $('btnRefreshAll').onclick = () => loadDashboard().then(() => showToast('数据已刷新'));
    $('btnAdminLogout').onclick = () => { localStorage.removeItem(ADMIN_TOKEN_KEY); showLogin(); };
    $('btnCloseModal').onclick = closeModal;
    $('modalBackdrop').onclick = closeModal;

    document.querySelectorAll('.side-link').forEach((btn) => {
      btn.onclick = () => {
        const sec = btn.dataset.sec;
        state.section = sec;
        document.querySelectorAll('.side-link').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.panel-section').forEach((p) => p.classList.toggle('active', p.id === `sec-${sec}`));
        const [t, sub] = SEC_TITLES[sec] || ['WT·顽铁 coffee 吧台后台', ''];
        $('pageTitle').textContent = t;
        $('pageSub').textContent = sub;
        if (sec === 'tables') renderPlacardCanvas();
      };
    });

    $('orderSearch').oninput = () => renderOrdersAndCharts();
    $('qrBaseUrlInput').oninput = () => renderPlacardCanvas();

    $('btnDownloadPlacard').onclick = () => {
      const link = document.createElement('a');
      const sel = state.selectedQrTarget;
      const brand = (state.data?.store?.name || 'WT-顽铁coffee').replace(/\s+/g, '');
      link.download = sel.type === 'table' ? `${brand}-${sel.tableNo}桌扫码立牌.png` : `${brand}-前台自提扫码立牌.png`;
      link.href = $('placardCanvas').toDataURL('image/png');
      link.click();
      showToast('已导出高清打印立牌 PNG');
    };

    $('btnAddProduct').onclick = () => openProductModal(null);

    $('btnAddTable').onclick = () => {
      openModal('新增门店桌号', `
        <div class="form-row"><label>桌号编码（如 A04 / 窗边03）</label><input id="tbNo" class="input" placeholder="A04" /></div>
        <div class="form-row"><label>座位名称</label><input id="tbLabel" class="input" placeholder="阳光双人座" /></div>
        <div class="form-grid-2">
          <div class="form-row"><label>区域</label><input id="tbArea" class="input" value="大厅窗边" /></div>
          <div class="form-row"><label>座位数</label><input id="tbSeats" class="input" type="number" value="2" /></div>
        </div>
        <button id="btnSaveTableModal" class="btn-primary full" type="button">保存桌号并生成桌码</button>
      `);
      $('btnSaveTableModal').onclick = async () => {
        try {
          const tableNo = $('tbNo').value.trim().toUpperCase();
          await api('/api/admin/tables', {
            method: 'POST',
            body: { tableNo, label: $('tbLabel').value.trim(), area: $('tbArea').value.trim(), seats: Number($('tbSeats').value) },
          });
          state.selectedQrTarget = { type: 'table', tableNo };
          closeModal();
          showToast(`已新增 ${tableNo} 桌`);
          await loadDashboard();
        } catch (err) {
          showToast(err.message);
        }
      };
    };

    $('btnAddCoupon').onclick = () => {
      openModal('发布新优惠券', `
        <div class="form-row"><label>优惠券标题</label><input id="cpTitle" class="input" placeholder="如：周末下午茶立减 8 元" /></div>
        <div class="form-row"><label>说明文案</label><input id="cpSub" class="input" placeholder="全场饮品与轻食通用" /></div>
        <div class="form-grid-2">
          <div class="form-row"><label>满多少元可用（0=无门槛）</label><input id="cpMin" class="input" type="number" value="30" /></div>
          <div class="form-row"><label>立减金额（元）</label><input id="cpDisc" class="input" type="number" value="8" /></div>
        </div>
        <div class="form-grid-2">
          <div class="form-row"><label>领取后有效天数</label><input id="cpDays" class="input" type="number" value="30" /></div>
          <div class="form-row"><label>发放总张数</label><input id="cpTotal" class="input" type="number" value="500" /></div>
        </div>
        <button id="btnSaveCouponModal" class="btn-primary full" type="button">立即发布优惠券</button>
      `);
      $('btnSaveCouponModal').onclick = async () => {
        try {
          await api('/api/admin/coupons', {
            method: 'POST',
            body: {
              title: $('cpTitle').value.trim(),
              subtitle: $('cpSub').value.trim(),
              minSpend: Number($('cpMin').value),
              discount: Number($('cpDisc').value),
              validDays: Number($('cpDays').value),
              totalCount: Number($('cpTotal').value),
            },
          });
          closeModal();
          showToast('优惠券已上架');
          await loadDashboard();
        } catch (err) {
          showToast(err.message);
        }
      };
    };

    $('btnSaveMarketing').onclick = async () => {
      try {
        await api('/api/admin/store', {
          method: 'POST',
          body: {
            promoTitle: $('mktPromoTitle').value.trim(),
            promoSubtitle: $('mktPromoSub').value.trim(),
            promoThreshold: Number($('mktThreshold').value),
            promoDiscount: Number($('mktDiscount').value),
            newBannerTitle: $('mktNewTitle').value.trim(),
            newBannerItem: $('mktNewItem').value.trim(),
            newBannerDesc: $('mktNewDesc').value.trim(),
            newBannerProductId: Number($('mktNewProdId').value),
          },
        });
        showToast('营销与新品横幅已保存');
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };

    $('btnSaveStore').onclick = async () => {
      try {
        await api('/api/admin/store', {
          method: 'POST',
          body: {
            name: $('stName').value.trim(),
            englishName: $('stEngName').value.trim(),
            slogan: $('stSlogan').value.trim(),
            subSlogan: $('stSubSlogan').value.trim(),
            profileQuote: $('stProfileQuote').value.trim(),
            footerQuote: $('stFooterQuote').value.trim(),
            address: $('stAddress').value.trim(),
            hours: $('stHours').value.trim(),
            pickupPrefix: $('stPickupPrefix').value.trim(),
            notice: $('stNotice').value.trim(),
          },
        });
        showToast('门店信息已同步到顾客点单端');
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };

    $('btnSavePayMode').onclick = async () => {
      try {
        await api('/api/admin/store', {
          method: 'POST',
          body: {
            wxPayMode: $('stWxPayMode').value,
            miniReviewMode: $('stMiniReviewMode') ? $('stMiniReviewMode').value === '1' : false,
          },
        });
        showToast('支付与提审展示模式已更新');
        await loadDashboard();
      } catch (err) {
        showToast(err.message);
      }
    };

    $('btnChangePw').onclick = async () => {
      try {
        await api('/api/admin/password', {
          method: 'POST',
          body: { oldPassword: $('pwOld').value, newPassword: $('pwNew').value },
        });
        $('pwOld').value = '';
        $('pwNew').value = '';
        showToast('主理人密码已修改');
      } catch (err) {
        showToast(err.message);
      }
    };

    // 委托点击
    document.body.addEventListener('click', async (e) => {
      const nextBtn = e.target.closest('[data-order-next]');
      if (nextBtn) {
        const [id, status] = nextBtn.dataset.orderNext.split(':');
        try {
          await api(`/api/admin/orders/${id}/status`, { method: 'POST', body: { status } });
          showToast('订单状态已更新并同步至顾客手机');
          await loadDashboard();
        } catch (err) { showToast(err.message); }
        return;
      }

      const refBtn = e.target.closest('[data-order-refund]');
      if (refBtn) {
        if (!window.confirm('确认对该订单执行退款？若为微信真支付单将原路退回顾客微信账户。')) return;
        try {
          await api(`/api/admin/orders/${refBtn.dataset.orderRefund}/refund`, { method: 'POST', body: { reason: '吧台取消退款' } });
          showToast('订单已退款');
          await loadDashboard();
        } catch (err) { showToast(err.message); }
        return;
      }

      const editProd = e.target.closest('[data-edit-prod]');
      if (editProd) {
        const p = (state.data.products || []).find((x) => x.id === Number(editProd.dataset.editProd));
        if (p) openProductModal(p);
        return;
      }

      const togProd = e.target.closest('[data-toggle-prod]');
      if (togProd) {
        await api(`/api/admin/products/${togProd.dataset.toggleProd}/toggle`, { method: 'POST' });
        showToast('商品上下架状态已更新');
        await loadDashboard();
        return;
      }

      const delProd = e.target.closest('[data-del-prod]');
      if (delProd) {
        if (!window.confirm('确认永久删除该商品？')) return;
        await api(`/api/admin/products/${delProd.dataset.delProd}`, { method: 'DELETE' });
        showToast('商品已删除');
        await loadDashboard();
        return;
      }

      const delTable = e.target.closest('[data-del-table]');
      if (delTable) {
        e.stopPropagation();
        await api(`/api/admin/tables/${delTable.dataset.delTable}`, { method: 'DELETE' });
        state.selectedQrTarget = { type: 'pickup', tableNo: '' };
        showToast('桌号已删除');
        await loadDashboard();
        return;
      }

      const selQr = e.target.closest('[data-select-qr]');
      if (selQr) {
        const val = selQr.dataset.selectQr;
        if (val === 'pickup') state.selectedQrTarget = { type: 'pickup', tableNo: '' };
        else state.selectedQrTarget = { type: 'table', tableNo: val.slice(6) };
        renderTablesSection();
        return;
      }

      const delCoupon = e.target.closest('[data-del-coupon]');
      if (delCoupon) {
        await api(`/api/admin/coupons/${delCoupon.dataset.delCoupon}`, { method: 'DELETE' });
        showToast('优惠券已删除');
        await loadDashboard();
      }
    });
  }

  bindEvents();
  if (localStorage.getItem(ADMIN_TOKEN_KEY)) {
    showDashboard();
    loadDashboard().then(startLivePolling).catch(showLogin);
  } else {
    showLogin();
  }
})();
