(() => {
  const TOKEN_KEY = 'wt_member_token';

  const state = {
    tab: 'home',
    muscle: 'chest',
    day: 0,
    cat: 'all',
    data: null,
    qrTimer: null,
  };

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  function setToken(token) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  async function api(url, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, { ...options, headers });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `请求失败 (${res.status})`);
    return json;
  }

  // Native Dialog with progressive light-dismiss fallback
  const modal = document.getElementById('wtModal');
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, d) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOut = false;
    modal.addEventListener('pointerdown', (e) => { pressedOut = outside(e, modal); });
    modal.addEventListener('pointerup', (e) => { if (pressedOut && outside(e, modal)) modal.close(); });
  }
  modal.addEventListener('close', () => {
    clearInterval(state.qrTimer);
    modal.returnValue = '';
  });

  function openModal(sub, title, bodyHtml) {
    clearInterval(state.qrTimer);
    document.getElementById('modalSub').textContent = sub;
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = bodyHtml;
    modal.showModal();
  }

  async function openQrPassModal() {
    try {
      const qr = await api('/api/pass/qr');
      let sec = qr.remainingSec || 60;
      openModal(
        'WT·顽铁 // 24H PASS',
        '动态门禁通行码',
        `
          <div style="background:#ffffff;color:#0d0d10;border-radius:22px;padding:20px;display:flex;flex-direction:column;align-items:center;gap:10px;">
            <svg viewBox="0 0 120 120" width="164" height="164" aria-label="WT顽铁动态门禁码">
              <rect width="120" height="120" fill="#ffffff"/>
              <rect x="8" y="8" width="28" height="28" rx="6" fill="none" stroke="#09090b" stroke-width="5"/>
              <rect x="16" y="16" width="12" height="12" rx="2" fill="#09090b"/>
              <rect x="84" y="8" width="28" height="28" rx="6" fill="none" stroke="#09090b" stroke-width="5"/>
              <rect x="92" y="16" width="12" height="12" rx="2" fill="#09090b"/>
              <rect x="8" y="84" width="28" height="28" rx="6" fill="none" stroke="#09090b" stroke-width="5"/>
              <rect x="16" y="92" width="12" height="12" rx="2" fill="#09090b"/>
              <path d="M46 10h8v8h-8zM62 10h12v8H62zM46 26h16v8H46zM70 26h6v14h-6zM10 46h14v8H10zM32 46h8v16h-8zM48 46h24v24H48zM80 46h12v8H80zM100 46h12v16h-12zM10 62h14v12H10zM80 62h14v12H80zM46 78h10v14H46zM64 78h16v8H64zM88 82h24v10H88zM46 100h20v12H46zM74 96h12v16H74zM96 100h16v12H96z" fill="#09090b"/>
              <rect x="51" y="51" width="18" height="18" rx="4" fill="#09090b"/>
              <text x="60" y="63" text-anchor="middle" font-size="7" font-weight="800" fill="#ffffff">WT</text>
            </svg>
            <div id="liveQrCode" class="mono bold text-base" style="letter-spacing:0.18em;">${esc(qr.code)}</div>
            <div class="text-xs muted">${esc(qr.name)} · ${esc(qr.memberNo)} · 剩 ${esc(qr.daysLeft)} 天</div>
          </div>
          <div class="row text-xs white-muted" style="margin-top:12px;">
            <span>每 60 秒加密自动更新</span>
            <span id="liveQrSec" class="mono bold tnum">${sec}s 后刷新</span>
          </div>
          <form method="dialog" style="margin-top:14px;">
            <button type="submit" value="done" autofocus class="btn btn-white btn-block">完成</button>
          </form>
        `
      );
      state.qrTimer = setInterval(async () => {
        sec -= 1;
        if (sec <= 0) {
          try {
            const next = await api('/api/pass/qr');
            sec = next.remainingSec || 60;
            const codeEl = document.getElementById('liveQrCode');
            if (codeEl) codeEl.textContent = next.code;
          } catch {}
        }
        const secEl = document.getElementById('liveQrSec');
        if (secEl) secEl.textContent = `${sec}s 后刷新`;
      }, 1000);
    } catch (err) {
      showToast(err.message);
    }
  }

  function openMedalModal() {
    const u = state.data.user;
    openModal(
      'WT·顽铁 // ACHIEVEMENT',
      'CLUB 100 · 百公斤卧推勋章',
      `
        <div style="text-align:center; padding:8px 0;" class="stack-sm">
          <div class="nike-type" style="font-size:46px; font-weight:900; line-height:1;">CLUB 100</div>
          <p class="text-xs white-muted" style="margin:0;">
            ${esc(u.name)} · 三大项总计 ${esc(u.sbdTotal)} KG · 已认证晋升 WT·顽铁 精英梯队。
          </p>
        </div>
        <div class="glass-dark r-2xl grid-3" style="padding:12px; text-align:center; margin-top:12px;">
          <div><div class="mono bold text-xs">${esc(u.benchKg)} KG</div><div class="text-xs white-subtle">卧推</div></div>
          <div style="border-left:1px solid rgba(255,255,255,0.14);border-right:1px solid rgba(255,255,255,0.14);"><div class="mono bold text-xs">${esc(u.squatKg)} KG</div><div class="text-xs white-subtle">深蹲</div></div>
          <div><div class="mono bold text-xs">${esc(u.deadliftKg)} KG</div><div class="text-xs white-subtle">硬拉</div></div>
        </div>
        <form method="dialog" style="margin-top:14px;">
          <button type="submit" value="done" autofocus class="btn btn-white btn-block">长按截屏分享战报</button>
        </form>
      `
    );
  }

  function openLeadModal(planLabel) {
    const u = state.data?.user;
    openModal(
      'MEMBERSHIP // WT·顽铁',
      `预约 / 开通：${planLabel}`,
      `
        <form id="leadForm" class="stack-sm">
          <p class="text-xs white-muted" style="margin:0 0 6px;">留下您的称呼和手机号，WT·顽铁 店长将在 15 分钟内为您确认到店体验或开通会籍（0 骚扰推销）。</p>
          <div>
            <label class="field-label white-muted" for="leadName">您的称呼</label>
            <input id="leadName" class="field-input-dark" required maxlength="20" value="${u ? esc(u.name) : ''}" placeholder="例如：陈先生" />
          </div>
          <div>
            <label class="field-label white-muted" for="leadPhone">手机号码</label>
            <input id="leadPhone" class="field-input-dark" required maxlength="20" value="${u && /^1\d{10}$/.test(u.phone) ? esc(u.phone) : ''}" placeholder="138xxxxxxxx" />
          </div>
          <div>
            <label class="field-label white-muted" for="leadNote">预计到店时间 / 备注（可选）</label>
            <input id="leadNote" class="field-input-dark" maxlength="100" placeholder="例如：今晚 19:30 来练胸" />
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:10px;">提交预约意向</button>
        </form>
      `
    );
    document.getElementById('leadForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/leads', {
          method: 'POST',
          body: JSON.stringify({
            name: document.getElementById('leadName').value,
            phone: document.getElementById('leadPhone').value,
            planInterest: planLabel,
            source: 'h5',
            note: document.getElementById('leadNote').value,
          }),
        });
        modal.close();
        showToast('提交成功！店长将尽快联系您');
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  function openLoginModal() {
    openModal(
      'ACCOUNT // WT·顽铁',
      '会员登录 / 注册',
      `
        <form id="loginForm" class="stack-sm">
          <p class="text-xs white-muted" style="margin:0;">演示会员账号：<strong style="color:#fff;">13800138000</strong> / 密码 <strong style="color:#fff;">123456</strong></p>
          <div>
            <label class="field-label white-muted" for="authPhone">手机号或会员号</label>
            <input id="authPhone" class="field-input-dark" required value="13800138000" placeholder="手机号或 WT-0418" />
          </div>
          <div>
            <label class="field-label white-muted" for="authPass">密码</label>
            <input id="authPass" type="password" class="field-input-dark" required value="123456" placeholder="请输入密码" />
          </div>
          <div class="grid-2" style="margin-top:8px;">
            <button type="submit" class="btn btn-white">登录账号</button>
            <button type="button" id="switchRegisterBtn" class="btn glass-dark">新会员注册</button>
          </div>
        </form>
      `
    );
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            phone: document.getElementById('authPhone').value,
            password: document.getElementById('authPass').value,
          }),
        });
        setToken(res.token);
        modal.close();
        showToast(`欢迎回来，${res.user.name}`);
        await loadOverview();
      } catch (err) {
        showToast(err.message);
      }
    });
    document.getElementById('switchRegisterBtn').addEventListener('click', openRegisterModal);
  }

  function openRegisterModal() {
    openModal(
      'NEW MEMBER // WT·顽铁',
      '注册新会员（赠 1 日体验）',
      `
        <form id="regForm" class="stack-sm">
          <div>
            <label class="field-label white-muted" for="regName">怎么称呼您</label>
            <input id="regName" class="field-input-dark" required placeholder="输入姓名或昵称" />
          </div>
          <div>
            <label class="field-label white-muted" for="regPhone">11 位手机号</label>
            <input id="regPhone" class="field-input-dark" required placeholder="138xxxxxxxx" />
          </div>
          <div>
            <label class="field-label white-muted" for="regPass">设置登录密码（至少 6 位）</label>
            <input id="regPass" type="password" class="field-input-dark" required minlength="6" placeholder="设置 6 位以上密码" />
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:8px;">完成注册并登录</button>
        </form>
      `
    );
    document.getElementById('regForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            name: document.getElementById('regName').value,
            phone: document.getElementById('regPhone').value,
            password: document.getElementById('regPass').value,
          }),
        });
        setToken(res.token);
        modal.close();
        showToast(`注册成功！您的编号 ${res.user.memberNo}`);
        await loadOverview();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  async function toggleBook(classId) {
    try {
      const res = await api(`/api/classes/${classId}/toggle-book`, { method: 'POST' });
      const labels = {
        booked: '预约成功！名额已锁定',
        cancelled: '已取消预约，名额已释放',
        waitlisted: '已加入候补队列',
        unwaitlisted: '已退出候补',
      };
      showToast(labels[res.action] || '操作成功');
      await loadOverview();
    } catch (err) {
      showToast(err.message);
    }
  }

  async function bumpPr(lift, delta = 2.5) {
    try {
      await api('/api/pr', { method: 'POST', body: JSON.stringify({ lift, delta }) });
      showToast(`已记录新 PR (+${delta} KG)`);
      await loadOverview();
    } catch (err) {
      showToast(err.message);
    }
  }

  function render() {
    if (!state.data) return;
    const { store, zones, classes, plans, user, isDemoGuest } = state.data;
    const main = document.getElementById('appMain');

    if (state.tab === 'home') {
      const activeZone = zones.find((z) => z.key === state.muscle) || zones[0];
      const featuredClass = classes[0];
      const freeText = activeZone.freeCount >= activeZone.totalCount
        ? '全部空闲'
        : `${activeZone.freeCount}/${activeZone.totalCount} 空闲`;

      main.innerHTML = `
        <!-- TOP DARK MONOCHROME EDITORIAL HERO (Client Approved) -->
        <section class="hero-dark hero-dark-home">
          <img src="/assets/wt-hero-barbell.jpg" alt="WT·顽铁 力量空间" class="hero-bg" />
          <div class="hero-scrim"></div>
          <div class="hero-inner row-start" style="padding-top:6px;">
            <div>
              <div class="text-xs mono white-muted" style="letter-spacing:0.18em;">/// ${esc(store.name)}</div>
              <div class="nike-type text-3xl black" style="line-height:0.96; margin-top:4px;">JUST LIFT.</div>
            </div>
            <span class="pill glass-dark">
              <span class="pulse-dot"></span>
              <span class="tnum">${esc(store.currentPeople)}/${esc(store.maxCapacity)} ${esc(store.crowdLevel)}</span>
            </span>
          </div>

          <div class="hero-inner glass-dark r-2xl row" style="padding:14px 15px; margin-top:26px;">
            <div>
              <div class="text-xs mono white-subtle">OBSIDIAN PASS · 剩 ${esc(user.daysLeft)} 天</div>
              <div class="text-base bold" style="margin-top:3px;">${esc(user.name)} · SBD ${esc(user.sbdTotal)} KG</div>
            </div>
            <button type="button" id="homeQrBtn" class="btn btn-white">扫码入馆</button>
          </div>
        </section>

        <!-- LOWER APPLE PORCELAIN GLASS BODY -->
        <div class="pad stack">
          <!-- Muscle Selector -> Realtime Equipment -->
          <section class="stack-sm">
            <div class="row" style="padding:0 2px;">
              <span class="text-sm bold">今天练哪？点选肌群查器械</span>
              <span class="text-xs mono subtle">实时同步</span>
            </div>
            <div class="grid-5">
              ${zones.map((z) => `
                <button type="button" class="muscle-btn ${z.key === state.muscle ? 'active' : ''}" data-muscle="${esc(z.key)}">${esc(z.labelZh)}</button>
              `).join('')}
            </div>
            <div class="glass-light r-2xl" style="padding:14px 16px;">
              <div class="row">
                <span class="text-base bold">${esc(activeZone.title)}</span>
                <span class="text-xs mono muted">(${esc(freeText)})</span>
              </div>
              <div class="text-xs muted" style="margin-top:6px;">${esc(activeZone.rackName)} · ${esc(activeZone.presetMoves)}</div>
            </div>
          </section>

          <!-- Weekly Volume & Medal Dual Cards -->
          <section class="grid-12">
            <div class="col-7 glass-light r-2xl" style="padding:14px 16px;">
              <div class="text-xs mono subtle">WEEKLY VOL</div>
              <div class="nike-type text-2xl black tnum" style="margin-top:4px;">${Number(user.weeklyVolume).toLocaleString('zh-CN')} <span class="text-xs muted" style="font-family:var(--font-sans);font-weight:500;">KG</span></div>
              <div class="text-xs muted" style="margin-top:4px;">连续打卡 ${esc(user.streakDays)} 天 · 排名 ${esc(user.rankPercent)}%</div>
            </div>
            <button type="button" id="homeMedalBtn" class="col-5 glass-light r-2xl" style="padding:14px 10px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;">
              <span class="mono bold text-xs" style="background:rgba(13,13,16,0.08);padding:4px 10px;border-radius:999px;">CLUB 100</span>
              <span class="text-xs muted">晒勋章战报 ›</span>
            </button>
          </section>

          <!-- Bottom Dark Editorial Class Card -->
          ${featuredClass ? `
            <section class="class-photo-card">
              <img src="/assets/wt-athlete-strength.jpg" alt="${esc(featuredClass.title)}" />
              <div class="scrim"></div>
              <div class="bar glass-dark row">
                <div>
                  <div class="text-xs mono white-muted">${esc(featuredClass.timeRange.split('–')[0])} · 仅剩 ${esc(featuredClass.leftCount)} 席</div>
                  <div class="text-sm bold" style="margin-top:2px;">${esc(featuredClass.title)}</div>
                </div>
                <button type="button" data-book-id="${featuredClass.id}" class="btn btn-white btn-sm">
                  ${featuredClass.myStatus === 'booked' ? '已约 ✓' : '约位'}
                </button>
              </div>
            </section>
          ` : ''}

          <!-- Subtle Links to Official Site & Admin Portal for Client Preview -->
          <div class="row text-xs subtle" style="padding:4px 4px 0;">
            <a href="/site">查看品牌官网 →</a>
            <a href="/admin">店长后台 →</a>
          </div>
        </div>
      `;
    } else if (state.tab === 'book') {
      const filtered = classes.filter((c) => c.dayOffset === state.day && (state.cat === 'all' || c.category === state.cat));
      const bookedCount = classes.filter((c) => c.myStatus === 'booked').length;
      main.innerHTML = `
        <section class="hero-dark hero-dark-sub">
          <img src="/assets/wt-iron-rack.jpg" alt="WT·顽铁 课程排期" class="hero-bg" />
          <div class="hero-scrim"></div>
          <div class="hero-inner row" style="padding-top:6px;">
            <span class="text-xs mono white-muted" style="letter-spacing:0.18em;">SCHEDULE // ${esc(store.name)}</span>
            <span class="pill glass-dark">已约 ${bookedCount} 节</span>
          </div>
          <div class="hero-inner">
            <div class="nike-type text-2xl black">空间排期与 1v1</div>
          </div>
        </section>

        <div class="pad stack">
          <div class="grid-2">
            <button type="button" data-day="0" class="btn ${state.day === 0 ? 'btn-dark' : 'glass-light'}">今天排期</button>
            <button type="button" data-day="1" class="btn ${state.day === 1 ? 'btn-dark' : 'glass-light'}">明天排期</button>
          </div>
          <div class="grid-4">
            ${[
              { k: 'all', n: '全部' },
              { k: 'group', n: '力量小班' },
              { k: 'pt', n: '1v1私教' },
              { k: 'rehab', n: '恢复' },
            ].map((c) => `
              <button type="button" data-cat="${c.k}" class="btn btn-sm ${state.cat === c.k ? 'btn-dark' : 'glass-light'}">${c.n}</button>
            `).join('')}
          </div>

          <div class="stack-sm">
            ${filtered.length === 0 ? `
              <div class="glass-light r-2xl pad muted text-xs" style="text-align:center;">该分类暂无排期，请切换日期或选择「全部」。</div>
            ` : filtered.map((c) => {
              const pct = Math.round((c.bookedCount / Math.max(1, c.capacity)) * 100);
              const btnLabel = c.myStatus === 'booked' ? '取消预约' : (c.myStatus === 'waitlist' ? '取消候补' : (c.leftCount === 0 ? '加入候补' : '立即预约'));
              const btnCls = c.myStatus ? 'btn-soft' : (c.leftCount === 0 ? 'btn-outline' : 'btn-dark');
              return `
                <article class="glass-light r-2xl" style="padding:15px 16px;">
                  <div class="row-start">
                    <div>
                      <div class="text-xs mono bold">${esc(c.timeRange)}</div>
                      <div class="text-base bold" style="margin-top:2px;">${esc(c.title)}</div>
                      <div class="text-xs muted" style="margin-top:3px;">${esc(c.coach)} · ${esc(c.room)}</div>
                    </div>
                    <span class="text-xs mono subtle">${c.leftCount === 0 ? '已满' : `余 ${c.leftCount}/${c.capacity}`}</span>
                  </div>
                  <div class="row" style="margin-top:12px;">
                    <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
                    <button type="button" data-book-id="${c.id}" class="btn btn-sm ${btnCls}">${btnLabel}</button>
                  </div>
                </article>
              `;
            }).join('')}
          </div>
        </div>
      `;
    } else if (state.tab === 'pass') {
      main.innerHTML = `
        <section class="hero-dark hero-dark-sub">
          <img src="/assets/wt-iron-macro.jpg" alt="WT·顽铁 会籍" class="hero-bg" />
          <div class="hero-scrim"></div>
          <div class="hero-inner row" style="padding-top:6px;">
            <span class="text-xs mono white-muted" style="letter-spacing:0.18em;">MEMBERSHIP // 0 推销</span>
            <span class="pill glass-dark">透明明码标价</span>
          </div>
          <div class="hero-inner">
            <div class="nike-type text-2xl black">WT·顽铁 会籍与私教</div>
          </div>
        </section>

        <div class="pad stack">
          ${plans.map((p) => `
            <article class="${p.featured ? 'card-black' : 'glass-light'} r-3xl" style="padding:18px;">
              <div class="row-start">
                <div>
                  <div class="text-xs mono ${p.featured ? 'white-subtle' : 'subtle'}">${esc(p.tag)}${p.featured ? ' · 主推' : ''}</div>
                  <div class="text-base bold" style="margin-top:3px;">${esc(p.name)}</div>
                </div>
                <div class="nike-type text-2xl black tnum">¥${Number(p.price).toLocaleString('zh-CN')}<span class="text-xs ${p.featured ? 'white-muted' : 'muted'}" style="font-family:var(--font-sans);font-weight:500;">${esc(p.unit)}</span></div>
              </div>
              <p class="text-xs ${p.featured ? 'white-muted' : 'muted'}" style="margin:10px 0 14px;">${esc(p.description)}</p>
              <button type="button" data-lead="${esc(p.name)} ¥${p.price}" class="btn btn-block ${p.featured ? 'btn-white' : 'btn-dark'}">预约办理 / 咨询体验</button>
            </article>
          `).join('')}
        </div>
      `;
    } else {
      const myClasses = classes.filter((c) => c.myStatus === 'booked' || c.myStatus === 'waitlist');
      main.innerHTML = `
        <section class="hero-dark hero-dark-sub" style="min-height:176px;">
          <img src="/assets/wt-hero-barbell.jpg" alt="WT·顽铁 会员中心" class="hero-bg" style="opacity:0.6;" />
          <div class="hero-scrim"></div>
          <div class="hero-inner row" style="padding-top:6px;">
            <span class="text-xs mono white-muted">${isDemoGuest ? '当前为演示体验视角' : '已安全登录'}</span>
            <button type="button" id="authActionBtn" class="pill glass-dark" style="cursor:pointer;">
              ${isDemoGuest ? '切换 / 登录账号' : '退出登录'}
            </button>
          </div>
          <div class="hero-inner row" style="margin-top:16px;">
            <div class="row-gap">
              <div style="width:46px;height:46px;border-radius:999px;background:#fff;color:#0d0d10;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:14px;">WT</div>
              <div>
                <div class="text-base bold">${esc(user.name)}</div>
                <div class="text-xs mono white-muted">${esc(user.memberNo)} · 剩 ${esc(user.daysLeft)} 天 · ${esc(user.ptSessions)} 节私教</div>
              </div>
            </div>
            <button type="button" id="meQrBtn" class="btn btn-white btn-sm">入馆码</button>
          </div>
        </section>

        <div class="pad stack">
          <!-- SBD PR Card -->
          <section class="glass-light r-3xl stack-sm" style="padding:16px;">
            <div class="row">
              <div>
                <div class="text-xs mono subtle">STRENGTH PR</div>
                <div class="text-base bold">三大项总计 · <span class="mono tnum">${esc(user.sbdTotal)} KG</span></div>
              </div>
              <button type="button" id="meMedalBtn" class="btn btn-dark btn-sm mono">CLUB 100 ›</button>
            </div>
            ${[
              { lift: 'bench', name: '杠铃卧推', en: 'BENCH', val: user.benchKg },
              { lift: 'squat', name: '颈后深蹲', en: 'SQUAT', val: user.squatKg },
              { lift: 'deadlift', name: '传统硬拉', en: 'DEADLIFT', val: user.deadliftKg },
            ].map((item) => `
              <div class="row" style="background:rgba(255,255,255,0.82);border:1px solid rgba(13,13,16,0.06);border-radius:14px;padding:10px 12px;">
                <div>
                  <span class="bold text-sm">${item.name}</span>
                  <span class="mono subtle text-xs" style="margin-left:6px;">${item.en}</span>
                </div>
                <div class="row-gap">
                  <span class="mono bold tnum">${Number(item.val).toFixed(1)} kg</span>
                  <button type="button" data-pr="${item.lift}" class="btn btn-dark btn-sm mono">+2.5</button>
                </div>
              </div>
            `).join('')}
          </section>

          <!-- My Booked Classes -->
          <section class="glass-light r-3xl stack-sm" style="padding:16px;">
            <div class="row">
              <span class="text-base bold">我的待上预约 (${myClasses.length})</span>
              <button type="button" data-goto="book" class="text-xs muted" style="border:none;background:none;">去约课 ›</button>
            </div>
            ${myClasses.length === 0 ? `
              <div class="text-xs subtle" style="text-align:center;padding:12px 0;">暂无待上课程</div>
            ` : myClasses.map((c) => `
              <div class="row" style="background:rgba(255,255,255,0.82);border:1px solid rgba(13,13,16,0.06);border-radius:14px;padding:10px 12px;">
                <div>
                  <div class="bold text-sm">${esc(c.title)}</div>
                  <div class="text-xs muted" style="margin-top:2px;">${esc(c.dayLabel)} ${esc(c.timeRange)} · ${c.myStatus === 'waitlist' ? '候补中' : esc(c.room)}</div>
                </div>
                <button type="button" data-book-id="${c.id}" class="btn btn-soft btn-sm">取消</button>
              </div>
            `).join('')}
          </section>

          <div class="grid-2">
            <a href="/site" class="btn glass-light">WT·顽铁 官网</a>
            <a href="/admin" class="btn glass-light">店长工作台</a>
          </div>
        </div>
      `;
    }

    bindEvents();
  }

  function bindEvents() {
    const main = document.getElementById('appMain');
    const homeQr = document.getElementById('homeQrBtn') || document.getElementById('meQrBtn');
    if (homeQr) homeQr.addEventListener('click', openQrPassModal);

    const medalBtn = document.getElementById('homeMedalBtn') || document.getElementById('meMedalBtn');
    if (medalBtn) medalBtn.addEventListener('click', openMedalModal);

    const authBtn = document.getElementById('authActionBtn');
    if (authBtn) {
      authBtn.addEventListener('click', () => {
        if (state.data.isDemoGuest) openLoginModal();
        else {
          setToken('');
          showToast('已退出登录');
          loadOverview();
        }
      });
    }

    main.querySelectorAll('[data-muscle]').forEach((b) => b.addEventListener('click', () => { state.muscle = b.dataset.muscle; render(); }));
    main.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => { state.day = Number(b.dataset.day); render(); }));
    main.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => { state.cat = b.dataset.cat; render(); }));
    main.querySelectorAll('[data-book-id]').forEach((b) => b.addEventListener('click', () => toggleBook(Number(b.dataset.bookId))));
    main.querySelectorAll('[data-pr]').forEach((b) => b.addEventListener('click', () => bumpPr(b.dataset.pr, 2.5)));
    main.querySelectorAll('[data-lead]').forEach((b) => b.addEventListener('click', () => openLeadModal(b.dataset.lead)));
    main.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.goto)));
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.nav-tab').forEach((b) => {
      b.setAttribute('aria-selected', b.dataset.tab === tab ? 'true' : 'false');
    });
    window.scrollTo({ top: 0 });
    render();
  }

  document.querySelectorAll('.nav-tab').forEach((b) => {
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  });

  async function loadOverview() {
    try {
      state.data = await api('/api/overview');
      render();
    } catch (err) {
      document.getElementById('appMain').innerHTML = `<div class="pad muted" style="text-align:center;padding-top:80px;">连接失败：${esc(err.message)}</div>`;
    }
  }

  loadOverview();
})();
