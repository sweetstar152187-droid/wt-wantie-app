(() => {
  const ADMIN_TOKEN_KEY = 'wt_admin_token';

  const ui = {
    section: 'overview',
    memberSearch: '',
    memberFilter: 'all', // all | active | expiring | paused | expired
    lastVerifyMsg: '',
    lastVerifyOk: null,
    dash: null,
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
  }

  function getToken() {
    return localStorage.getItem(ADMIN_TOKEN_KEY) || '';
  }

  async function api(url, options = {}) {
    const token = getToken();
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `请求失败 (${res.status})`);
    return json;
  }

  async function downloadWithAuth(url, filename) {
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error('导出失败');
      const blob = await res.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      toast(`已导出 ${filename}`);
    } catch (err) {
      toast(err.message);
    }
  }

  // Native Dialog Setup
  const dlg = document.getElementById('adminDialog');
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, d) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let downOut = false;
    dlg.addEventListener('pointerdown', (e) => { downOut = outside(e, dlg); });
    dlg.addEventListener('pointerup', (e) => { if (downOut && outside(e, dlg)) dlg.close(); });
  }
  dlg.addEventListener('close', () => { dlg.returnValue = ''; });

  function openModal(sub, title, bodyHtml) {
    document.getElementById('adminDialogSub').textContent = sub;
    document.getElementById('adminDialogTitle').textContent = title;
    document.getElementById('adminDialogBody').innerHTML = bodyHtml;
    if (!dlg.open) dlg.showModal();
  }

  // ==================== LOGIN SCREEN ====================
  function renderLogin() {
    document.getElementById('adminApp').innerHTML = `
      <div style="min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;">
        <div class="glass-light r-3xl" style="width:100%;max-width:420px;padding:30px;">
          <div class="row-gap" style="margin-bottom:18px;">
            <div style="width:40px;height:40px;border-radius:12px;background:#0d0d10;color:#fff;font-weight:900;display:flex;align-items:center;justify-content:center;">WT</div>
            <div>
              <div class="mono text-xs subtle">WT·OS OPERATIONS 3.0</div>
              <div class="text-lg bold">WT·顽铁 门店管理系统</div>
            </div>
          </div>
          <p class="text-xs muted" style="margin:0 0 18px;">
            请使用门店管理员账号登录（登录后可在「门店与设置」随时修改管理员密码）。
          </p>
          <form id="loginForm" class="stack-sm">
            <div>
              <label class="field-label" for="lUser">店长账号</label>
              <input id="lUser" class="field-input" autocomplete="username" placeholder="请输入管理员账号（如 admin）" required />
            </div>
            <div>
              <label class="field-label" for="lPass">登录密码</label>
              <input id="lPass" type="password" class="field-input" autocomplete="current-password" placeholder="请输入登录密码" required />
            </div>
            <button type="submit" class="btn btn-dark btn-block" style="margin-top:10px;">进入 WT·OS 控制台</button>
          </form>
          <div class="row text-xs subtle" style="margin-top:18px;">
            <a href="/">← 手机会员端</a>
            <a href="/coffee/admin" style="color:#9A5220;font-weight:700;">☕ 切换咖啡吧台后台 →</a>
          </div>
        </div>
      </div>
    `;
    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            phone: document.getElementById('lUser').value,
            password: document.getElementById('lPass').value,
          }),
        });
        if (res.user.role !== 'admin') throw new Error('该账号无店长管理权限');
        localStorage.setItem(ADMIN_TOKEN_KEY, res.token);
        toast('欢迎进入 WT·OS 3.0');
        await loadDash();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  // ==================== MODALS ====================
  function openAddMemberModal() {
    const plans = ui.dash.plans.filter((p) => p.enabled);
    openModal(
      'NEW MEMBER // WT·顽铁',
      '新增会员建档（同步记入财务）',
      `
        <form id="addMemForm" class="stack-sm">
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="amName">会员姓名</label>
              <input id="amName" class="field-input-dark" required placeholder="例如：张明" />
            </div>
            <div>
              <label class="field-label white-muted" for="amPhone">手机号（登录账号）</label>
              <input id="amPhone" class="field-input-dark" required placeholder="138xxxxxxxx" />
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="amPlan">选择办理卡项</label>
            <select id="amPlan" class="field-input-dark">
              ${plans.map((p) => `<option value="${esc(p.name)}" data-cardtype="${p.card_type || 'time'}" data-days="${p.days_grant}" data-times="${p.times_grant || 0}" data-pt="${p.pt_grant}" data-price="${p.price}" style="color:#000;">${esc(p.name)}（¥${p.price}${p.card_type === 'times' ? ` · ${p.times_grant || 10}次` : ''}）</option>`).join('')}
            </select>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="amCardType">卡类型</label>
              <select id="amCardType" class="field-input-dark">
                <option value="time" style="color:#000;">时长卡（按天数有效）</option>
                <option value="times" style="color:#000;">次卡（进场扫码自动扣 1 次）</option>
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="amTimes">次卡初始次数</label>
              <input id="amTimes" type="number" class="field-input-dark" value="${plans[0]?.times_grant ?? 0}" min="0" />
            </div>
          </div>
          <div class="grid-3">
            <div>
              <label class="field-label white-muted" for="amDays">有效天数</label>
              <input id="amDays" type="number" class="field-input-dark" value="${plans[0]?.days_grant ?? 30}" min="0" />
            </div>
            <div>
              <label class="field-label white-muted" for="amPt">私教课时</label>
              <input id="amPt" type="number" class="field-input-dark" value="${plans[0]?.pt_grant ?? 0}" min="0" />
            </div>
            <div>
              <label class="field-label white-muted" for="amAmount">实收(元)</label>
              <input id="amAmount" type="number" class="field-input-dark" value="${plans[0]?.price ?? 268}" min="0" />
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="amPay">收款方式</label>
              <select id="amPay" class="field-input-dark">
                <option value="微信转账" style="color:#000;">微信转账</option>
                <option value="支付宝" style="color:#000;">支付宝</option>
                <option value="刷卡/POS" style="color:#000;">刷卡/POS</option>
                <option value="现金" style="color:#000;">现金</option>
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="amPass">初始密码</label>
              <input id="amPass" class="field-input-dark" value="123456" />
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="amNotes">会员备注（训练目标/伤病/来源）</label>
            <input id="amNotes" class="field-input-dark" placeholder="选填，例如：备赛力量举 / 左肩旧伤" />
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:8px;">确认建档并入账</button>
        </form>
      `
    );

    const sel = document.getElementById('amPlan');
    const syncPlanDefaults = () => {
      const opt = sel.options[sel.selectedIndex];
      if (!opt) return;
      document.getElementById('amCardType').value = opt.dataset.cardtype || 'time';
      document.getElementById('amTimes').value = opt.dataset.times || 0;
      document.getElementById('amDays').value = opt.dataset.days || 30;
      document.getElementById('amPt').value = opt.dataset.pt || 0;
      document.getElementById('amAmount').value = opt.dataset.price || 0;
    };
    sel.addEventListener('change', syncPlanDefaults);
    syncPlanDefaults();

    document.getElementById('addMemForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/admin/members', {
          method: 'POST',
          body: JSON.stringify({
            name: document.getElementById('amName').value,
            phone: document.getElementById('amPhone').value,
            planName: sel.value,
            cardType: document.getElementById('amCardType').value,
            remainingTimes: Number(document.getElementById('amTimes').value),
            daysLeft: Number(document.getElementById('amDays').value),
            ptSessions: Number(document.getElementById('amPt').value),
            paidAmount: Number(document.getElementById('amAmount').value),
            payMethod: document.getElementById('amPay').value,
            password: document.getElementById('amPass').value,
            notes: document.getElementById('amNotes').value,
          }),
        });
        dlg.close();
        toast(`建档成功：${res.memberNo}`);
        await loadDash();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  function openRenewModal(member) {
    const plans = ui.dash.plans.filter((p) => p.enabled);
    const isTimes = member.cardType === 'times';
    openModal(
      `RENEW // ${member.memberNo}`,
      `续卡 / 充次 / 私教 — ${member.name}`,
      `
        <form id="renewForm" class="stack-sm">
          <div>
            <label class="field-label white-muted" for="rnPreset">快捷套用卡项</label>
            <select id="rnPreset" class="field-input-dark">
              <option value="" style="color:#000;">— 手动自定义天数 / 次数 / 课时 —</option>
              ${plans.map((p) => `<option value="${esc(p.name)}" data-cardtype="${p.card_type || 'time'}" data-days="${p.days_grant}" data-times="${p.times_grant || 0}" data-pt="${p.pt_grant}" data-price="${p.price}" style="color:#000;">${esc(p.name)}（${p.card_type === 'times' ? `+${p.times_grant || 10}次` : `+${p.days_grant}天`} / ¥${p.price}）</option>`).join('')}
            </select>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="rnCardType">卡类型</label>
              <select id="rnCardType" class="field-input-dark">
                <option value="time" ${!isTimes ? 'selected' : ''} style="color:#000;">时长卡（按天数）</option>
                <option value="times" ${isTimes ? 'selected' : ''} style="color:#000;">次卡（扫码进场自动扣次）</option>
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="rnTimes">增加次数（次卡）</label>
              <input id="rnTimes" type="number" class="field-input-dark" value="${isTimes ? 10 : 0}" min="0" />
            </div>
          </div>
          <div class="grid-3">
            <div>
              <label class="field-label white-muted" for="rnDays">增加天数</label>
              <input id="rnDays" type="number" class="field-input-dark" value="${isTimes ? 0 : 30}" min="0" />
            </div>
            <div>
              <label class="field-label white-muted" for="rnPt">增加私教节</label>
              <input id="rnPt" type="number" class="field-input-dark" value="0" min="0" />
            </div>
            <div>
              <label class="field-label white-muted" for="rnAmount">实收金额(元)</label>
              <input id="rnAmount" type="number" class="field-input-dark" value="${isTimes ? 299 : 268}" min="0" />
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="rnPay">支付方式</label>
              <select id="rnPay" class="field-input-dark">
                <option value="微信转账" style="color:#000;">微信转账</option>
                <option value="支付宝" style="color:#000;">支付宝</option>
                <option value="刷卡/POS" style="color:#000;">刷卡/POS</option>
                <option value="现金" style="color:#000;">现金</option>
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="rnNote">备注</label>
              <input id="rnNote" class="field-input-dark" placeholder="例如：老客续费立减" />
            </div>
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:8px;">确认续费并自动入账</button>
        </form>
      `
    );

    const sel = document.getElementById('rnPreset');
    sel.addEventListener('change', () => {
      const opt = sel.options[sel.selectedIndex];
      if (!opt.value) return;
      document.getElementById('rnCardType').value = opt.dataset.cardtype || 'time';
      document.getElementById('rnTimes').value = opt.dataset.times || 0;
      document.getElementById('rnDays').value = opt.dataset.days || 0;
      document.getElementById('rnPt').value = opt.dataset.pt || 0;
      document.getElementById('rnAmount').value = opt.dataset.price || 0;
    });

    document.getElementById('renewForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api(`/api/admin/members/${member.id}/topup`, {
          method: 'POST',
          body: JSON.stringify({
            planName: sel.value || undefined,
            cardType: document.getElementById('rnCardType').value,
            itemName: sel.value || (Number(document.getElementById('rnTimes').value) > 0 ? '次卡充值' : '会籍/课时充值'),
            addDays: Number(document.getElementById('rnDays').value),
            addTimes: Number(document.getElementById('rnTimes').value),
            addPt: Number(document.getElementById('rnPt').value),
            amount: Number(document.getElementById('rnAmount').value),
            payMethod: document.getElementById('rnPay').value,
            note: document.getElementById('rnNote').value,
          }),
        });
        dlg.close();
        toast(`已为 ${member.name} 完成续卡/充次并记录财务流水`);
        await loadDash();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  // Equipment Photo & Description Showcase Editor
  function openEditZoneModal(zone) {
    let uploadedUrl = zone.image_url || '/assets/wt-hero-barbell.jpg';
    openModal(
      `EQUIPMENT // ${zone.label_zh}`,
      `编辑器械展示与实拍图 — ${zone.title}`,
      `
        <form id="zoneEditForm" class="stack-sm">
          <div>
            <label class="field-label white-muted">当前器械展示实拍图（小程序同步展示，不显示台数）</label>
            <div style="display:flex;align-items:center;gap:12px;margin-top:6px;">
              <img id="zePreview" src="${esc(uploadedUrl)}" alt="器械图" style="width:128px;height:86px;object-fit:cover;border-radius:12px;border:1px solid rgba(255,255,255,0.2);" />
              <div class="stack-sm" style="flex:1;">
                <input id="zeFile" type="file" accept="image/png,image/jpeg,image/webp" class="field-input-dark" style="padding:8px;" />
                <div id="zeUploadHint" class="text-xs white-muted">支持直接选择实拍器械照片，自动压缩上传保存</div>
              </div>
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="zeRack">主打器械名称</label>
            <input id="zeRack" class="field-input-dark" required value="${esc(zone.rack_name || '')}" placeholder="例如：Hammer 竞赛卧推凳 / 史密斯架" />
          </div>
          <div>
            <label class="field-label white-muted" for="zeDesc">器械亮点宣传介绍</label>
            <textarea id="zeDesc" rows="3" class="field-input-dark" placeholder="像画册一样介绍本区器械特色...">${esc(zone.description || '')}</textarea>
          </div>
          <div>
            <label class="field-label white-muted" for="zeMoves">推荐训练动作（选填）</label>
            <input id="zeMoves" class="field-input-dark" value="${esc(zone.preset_moves || '')}" />
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:8px;">保存器械实拍展示</button>
        </form>
      `
    );

    const fileInput = document.getElementById('zeFile');
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const hint = document.getElementById('zeUploadHint');
      hint.textContent = '正在压缩并上传实拍照片...';
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const img = new Image();
            img.onload = () => {
              const maxW = 1200;
              const scale = img.width > maxW ? maxW / img.width : 1;
              const c = document.createElement('canvas');
              c.width = Math.round(img.width * scale);
              c.height = Math.round(img.height * scale);
              c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
              resolve(c.toDataURL('image/jpeg', 0.84));
            };
            img.onerror = () => resolve(reader.result);
            img.src = reader.result;
          };
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const up = await api('/api/admin/upload-image', {
          method: 'POST',
          body: JSON.stringify({ dataUrl }),
        });
        uploadedUrl = up.url;
        document.getElementById('zePreview').src = uploadedUrl;
        hint.textContent = '✓ 实拍照片上传成功，点击下方保存生效';
      } catch (err) {
        hint.textContent = '上传失败：' + err.message;
      }
    });

    document.getElementById('zoneEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/zones', {
          method: 'POST',
          body: JSON.stringify({
            key: zone.muscle_key,
            rackName: document.getElementById('zeRack').value,
            description: document.getElementById('zeDesc').value,
            presetMoves: document.getElementById('zeMoves').value,
            imageUrl: uploadedUrl,
          }),
        });
        dlg.close();
        toast(`${zone.label_zh}区器械实拍展示已更新`);
        await loadDash();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  // Member 360° Profile Modal: PT Deduction + Body Composition Metrics
  async function openMemberProfileModal(memberId, activeTab = 'pt') {
    try {
      const detail = await api(`/api/admin/members/${memberId}/detail`);
      const m = detail.member;
      const coaches = ui.dash.coaches;

      const ptHtml = `
        <div class="glass-dark r-2xl row" style="padding:12px 14px;margin-bottom:12px;">
          <div>
            <div class="mono text-xs white-subtle">REMAINING PT SESSIONS</div>
            <div class="text-xl bold tnum">${m.ptSessions} 节 <span class="text-xs white-muted" style="font-weight:500;">· 会籍剩 ${m.daysLeft} 天</span></div>
          </div>
          <span class="pill glass-dark">SBD ${m.sbdTotal} kg</span>
        </div>

        <form id="ptDeductForm" class="stack-sm" style="margin-bottom:14px;">
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="pdCoach">授课教练</label>
              <select id="pdCoach" class="field-input-dark">
                ${coaches.length ? coaches.map((co) => `<option value="${esc(co.name)} · ${esc(co.title)}" style="color:#000;">${esc(co.name)} · ${esc(co.title)}</option>`).join('') : '<option value="值班主教练" style="color:#000;">值班主教练</option>'}
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="pdCount">本次核销节数</label>
              <input id="pdCount" type="number" min="1" max="5" value="1" class="field-input-dark" />
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="pdNote">本次训练内容与复盘（会员端同步可见）</label>
            <input id="pdNote" class="field-input-dark" placeholder="例如：深蹲动作精雕 120kg×5×4，髋屈改善" />
          </div>
          <button type="submit" class="btn btn-white btn-block" ${m.ptSessions <= 0 ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''}>
            ${m.ptSessions <= 0 ? '暂无可用私教课时' : '确认核销消课并同步至会员手机'}
          </button>
        </form>

        <div class="mono text-xs white-subtle" style="margin-bottom:6px;">消课审计流水 (${detail.ptLogs.length})</div>
        <div class="stack-sm">
          ${detail.ptLogs.length === 0 ? `<div class="text-xs white-muted">暂无消课记录</div>` : detail.ptLogs.map((l) => `
            <div class="glass-dark r-xl" style="padding:10px 12px;">
              <div class="row">
                <span class="text-xs bold">${esc(l.coach_name)}</span>
                <span class="mono text-xs" style="color:#fda4af;">${l.sessions_delta} 节（余 ${l.remaining_after} 节）</span>
              </div>
              ${l.note ? `<div class="text-xs white-muted" style="margin-top:3px;">${esc(l.note)}</div>` : ''}
              <div class="mono text-xs white-subtle" style="margin-top:3px;">${esc(l.created_at)} · 经办 ${esc(l.operator)}</div>
            </div>
          `).join('')}
        </div>
      `;

      const latest = detail.metrics[0];
      const metricsHtml = `
        <form id="metricForm" class="stack-sm" style="margin-bottom:14px;">
          <div class="grid-3">
            <div>
              <label class="field-label white-muted" for="mtWeight">体重 (kg)</label>
              <input id="mtWeight" type="number" step="0.1" required class="field-input-dark" value="${latest ? latest.weight_kg : 70.0}" />
            </div>
            <div>
              <label class="field-label white-muted" for="mtFat">体脂率 (%)</label>
              <input id="mtFat" type="number" step="0.1" required class="field-input-dark" value="${latest ? latest.body_fat_pct : 16.5}" />
            </div>
            <div>
              <label class="field-label white-muted" for="mtMuscle">骨骼肌 (kg)</label>
              <input id="mtMuscle" type="number" step="0.1" required class="field-input-dark" value="${latest ? latest.muscle_kg : 34.5}" />
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="mtNote">体测评估建议（会员端同步展示）</label>
            <input id="mtNote" class="field-input-dark" placeholder="例如：核心肌量提升明显，下月继续增肌周期" />
          </div>
          <button type="submit" class="btn btn-white btn-block">录入本次体测数据</button>
        </form>

        <div class="mono text-xs white-subtle" style="margin-bottom:6px;">历次体测档案 (${detail.metrics.length})</div>
        <div class="stack-sm">
          ${detail.metrics.length === 0 ? `<div class="text-xs white-muted">暂无体测记录，上方可立即录入。</div>` : detail.metrics.map((r) => `
            <div class="glass-dark r-xl" style="padding:10px 12px;">
              <div class="row">
                <span class="mono text-xs white-subtle">${esc(r.measured_at)}</span>
                <span class="mono text-xs bold tnum">体重 ${r.weight_kg}kg · 体脂 ${r.body_fat_pct}% · 骨骼肌 ${r.muscle_kg}kg</span>
              </div>
              ${r.note ? `<div class="text-xs white-muted" style="margin-top:4px;">${esc(r.note)}</div>` : ''}
            </div>
          `).join('')}
        </div>
      `;

      openModal(
        `360° PROFILE // ${m.memberNo}`,
        `${m.name} — 私教消课与体测档案`,
        `
          <div class="modal-tab-row">
            <button type="button" data-mtab="pt" class="modal-tab ${activeTab === 'pt' ? 'active' : ''}">私教消课 (${m.ptSessions}节)</button>
            <button type="button" data-mtab="metrics" class="modal-tab ${activeTab === 'metrics' ? 'active' : ''}">体测档案 (${detail.metrics.length})</button>
          </div>
          ${activeTab === 'pt' ? ptHtml : metricsHtml}
        `
      );

      document.querySelectorAll('[data-mtab]').forEach((b) => {
        b.addEventListener('click', () => openMemberProfileModal(memberId, b.dataset.mtab));
      });

      const pdForm = document.getElementById('ptDeductForm');
      if (pdForm) {
        pdForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const res = await api(`/api/admin/members/${memberId}/pt-deduct`, {
              method: 'POST',
              body: JSON.stringify({
                coachName: document.getElementById('pdCoach').value,
                count: Number(document.getElementById('pdCount').value),
                note: document.getElementById('pdNote').value,
              }),
            });
            toast(`消课成功！剩余私教 ${res.remainingAfter} 节`);
            await loadDash();
            await openMemberProfileModal(memberId, 'pt');
          } catch (err) { toast(err.message); }
        });
      }

      const mtForm = document.getElementById('metricForm');
      if (mtForm) {
        mtForm.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await api(`/api/admin/members/${memberId}/metrics`, {
              method: 'POST',
              body: JSON.stringify({
                weightKg: Number(document.getElementById('mtWeight').value),
                bodyFatPct: Number(document.getElementById('mtFat').value),
                muscleKg: Number(document.getElementById('mtMuscle').value),
                note: document.getElementById('mtNote').value,
              }),
            });
            toast('体测数据已录入并同步到会员端');
            await openMemberProfileModal(memberId, 'metrics');
          } catch (err) { toast(err.message); }
        });
      }
    } catch (err) {
      toast(err.message);
    }
  }

  function openEditMemberModal(member) {
    openModal(
      `EDIT // ${member.memberNo}`,
      `编辑会员资料与状态 — ${member.name}`,
      `
        <form id="editMemForm" class="stack-sm">
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="emName">姓名</label>
              <input id="emName" class="field-input-dark" value="${esc(member.name)}" required />
            </div>
            <div>
              <label class="field-label white-muted" for="emStatus">会籍状态</label>
              <select id="emStatus" class="field-input-dark">
                <option value="active" ${member.status === 'active' ? 'selected' : ''} style="color:#000;">正常有效（每日自动扣天）</option>
                <option value="paused" ${member.status === 'paused' ? 'selected' : ''} style="color:#000;">请假停卡（自动冻结不扣天）</option>
              </select>
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="emCardType">卡类型</label>
              <select id="emCardType" class="field-input-dark">
                <option value="time" ${member.cardType !== 'times' ? 'selected' : ''} style="color:#000;">时长卡（按天数）</option>
                <option value="times" ${member.cardType === 'times' ? 'selected' : ''} style="color:#000;">次卡（扫码进场自动扣次）</option>
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="emTimes">次卡剩余次数</label>
              <input id="emTimes" type="number" class="field-input-dark" value="${member.remainingTimes || 0}" min="0" />
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="emDays">剩余天数</label>
              <input id="emDays" type="number" class="field-input-dark" value="${member.daysLeft}" min="0" />
            </div>
            <div>
              <label class="field-label white-muted" for="emPt">剩余私教课时</label>
              <input id="emPt" type="number" class="field-input-dark" value="${member.ptSessions}" min="0" />
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="emPlan">会籍标签名称</label>
            <input id="emPlan" class="field-input-dark" value="${esc(member.planName)}" />
          </div>
          <div>
            <label class="field-label white-muted" for="emNotes">店长备注</label>
            <input id="emNotes" class="field-input-dark" value="${esc(member.notes)}" placeholder="停卡原因、偏好、伤病提醒等" />
          </div>
          <div>
            <label class="field-label white-muted" for="emReset">重置登录密码（留空则不修改）</label>
            <input id="emReset" class="field-input-dark" placeholder="至少 6 位，留空保持原密码" />
          </div>
          <div class="grid-2" style="margin-top:8px;">
            <button type="submit" class="btn btn-white">保存修改</button>
            <button type="button" id="delMemberBtn" class="btn glass-dark" style="color:#fda4af;">删除会员</button>
          </div>
        </form>
      `
    );

    document.getElementById('editMemForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api(`/api/admin/members/${member.id}`, {
          method: 'POST',
          body: JSON.stringify({
            name: document.getElementById('emName').value,
            status: document.getElementById('emStatus').value,
            cardType: document.getElementById('emCardType').value,
            remainingTimes: Number(document.getElementById('emTimes').value),
            daysLeft: Number(document.getElementById('emDays').value),
            ptSessions: Number(document.getElementById('emPt').value),
            planName: document.getElementById('emPlan').value,
            notes: document.getElementById('emNotes').value,
            resetPassword: document.getElementById('emReset').value.trim() || undefined,
          }),
        });
        dlg.close();
        toast('会员资料已更新');
        await loadDash();
      } catch (err) {
        toast(err.message);
      }
    });

    document.getElementById('delMemberBtn').addEventListener('click', async () => {
      if (!confirm(`确定删除会员 ${member.name}（${member.memberNo}）？删除后无法恢复。`)) return;
      try {
        await api(`/api/admin/members/${member.id}`, { method: 'DELETE' });
        dlg.close();
        toast('已删除该会员');
        await loadDash();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  function openEditClassModal(cls) {
    const coaches = ui.dash.coaches;
    openModal(
      'EDIT SCHEDULE // WT·顽铁',
      `编辑排课 — ${cls.title}`,
      `
        <form id="editClsForm" class="stack-sm">
          <div>
            <label class="field-label white-muted" for="ecTitle">课程名称</label>
            <input id="ecTitle" class="field-input-dark" required value="${esc(cls.title)}" />
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="ecDay">日期</label>
              <select id="ecDay" class="field-input-dark">
                <option value="0" ${cls.day_offset === 0 ? 'selected' : ''} style="color:#000;">今天</option>
                <option value="1" ${cls.day_offset === 1 ? 'selected' : ''} style="color:#000;">明天</option>
                <option value="2" ${cls.day_offset === 2 ? 'selected' : ''} style="color:#000;">后天</option>
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="ecTime">上课时段</label>
              <input id="ecTime" class="field-input-dark" required value="${esc(cls.time_range)}" />
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="ecCoach">授课教练</label>
              <select id="ecCoach" class="field-input-dark">
                ${coaches.map((co) => {
                  const val = `${co.name} · ${co.title}`;
                  return `<option value="${esc(val)}" ${cls.coach === val ? 'selected' : ''} style="color:#000;">${esc(val)}</option>`;
                }).join('')}
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="ecCat">类型</label>
              <select id="ecCat" class="field-input-dark">
                <option value="group" ${cls.category === 'group' ? 'selected' : ''} style="color:#000;">力量小班</option>
                <option value="pt" ${cls.category === 'pt' ? 'selected' : ''} style="color:#000;">1v1 私教</option>
                <option value="rehab" ${cls.category === 'rehab' ? 'selected' : ''} style="color:#000;">体态恢复</option>
              </select>
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="ecRoom">训练区域</label>
              <input id="ecRoom" class="field-input-dark" value="${esc(cls.room)}" />
            </div>
            <div>
              <label class="field-label white-muted" for="ecCap">名额上限</label>
              <input id="ecCap" type="number" min="1" max="40" class="field-input-dark" value="${cls.capacity}" />
            </div>
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:8px;">保存排课变更</button>
        </form>
      `
    );

    document.getElementById('editClsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/classes', {
          method: 'POST',
          body: JSON.stringify({
            id: cls.id,
            title: document.getElementById('ecTitle').value,
            dayOffset: Number(document.getElementById('ecDay').value),
            timeRange: document.getElementById('ecTime').value,
            coach: document.getElementById('ecCoach').value,
            category: document.getElementById('ecCat').value,
            room: document.getElementById('ecRoom').value,
            capacity: Number(document.getElementById('ecCap').value),
          }),
        });
        dlg.close();
        toast('排课已更新');
        await loadDash();
      } catch (err) { toast(err.message); }
    });
  }

  function openCoachModal(coach = null) {
    openModal(
      'COACH PROFILE // WT·顽铁',
      coach ? `编辑教练：${coach.name}` : '新增教练成员',
      `
        <form id="coachEditForm" class="stack-sm">
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="ceName">姓名</label>
              <input id="ceName" class="field-input-dark" required value="${esc(coach?.name || '')}" />
            </div>
            <div>
              <label class="field-label white-muted" for="ceTitle">头衔</label>
              <input id="ceTitle" class="field-input-dark" value="${esc(coach?.title || '认证力量教练')}" />
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="ceSpec">擅长方向（同步展示在官网教练团队）</label>
            <input id="ceSpec" class="field-input-dark" value="${esc(coach?.specialty || '')}" placeholder="例如：SBD 力量举 / 减脂塑形 / 体态康复" />
          </div>
          <div>
            <label class="field-label white-muted" for="cePhone">联系电话（仅后台可见）</label>
            <input id="cePhone" class="field-input-dark" value="${esc(coach?.phone || '')}" placeholder="138xxxxxxxx" />
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:6px;">保存并同步至官网</button>
        </form>
      `
    );
    document.getElementById('coachEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/coaches', {
          method: 'POST',
          body: JSON.stringify({
            id: coach?.id,
            name: document.getElementById('ceName').value,
            title: document.getElementById('ceTitle').value,
            specialty: document.getElementById('ceSpec').value,
            phone: document.getElementById('cePhone').value,
          }),
        });
        dlg.close();
        toast('教练档案已同步更新');
        await loadDash();
      } catch (err) { toast(err.message); }
    });
  }

  function openPlanModal(plan = null) {
    openModal(
      'PLAN CONFIG // WT·顽铁',
      plan ? `编辑卡种：${plan.name}` : '新增会员卡 / 课包',
      `
        <form id="planForm" class="stack-sm">
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="plName">卡项名称</label>
              <input id="plName" class="field-input-dark" required value="${esc(plan?.name || '')}" placeholder="例如：顽铁季卡" />
            </div>
            <div>
              <label class="field-label white-muted" for="plTag">英文角标</label>
              <input id="plTag" class="field-input-dark" value="${esc(plan?.tag || 'QUARTERLY PASS')}" />
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="plPrice">售价（元）</label>
              <input id="plPrice" type="number" class="field-input-dark" required value="${plan?.price ?? 750}" min="0" />
            </div>
            <div>
              <label class="field-label white-muted" for="plUnit">单位显示</label>
              <input id="plUnit" class="field-input-dark" value="${esc(plan?.unit || '/ 季')}" />
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="plCardType">卡类型</label>
              <select id="plCardType" class="field-input-dark">
                <option value="time" ${plan?.card_type !== 'times' ? 'selected' : ''} style="color:#000;">时长卡（按天有效）</option>
                <option value="times" ${plan?.card_type === 'times' ? 'selected' : ''} style="color:#000;">次卡（按次扫码核销）</option>
              </select>
            </div>
            <div>
              <label class="field-label white-muted" for="plTimes">包含次数（次卡填写）</label>
              <input id="plTimes" type="number" class="field-input-dark" value="${plan?.times_grant ?? 0}" min="0" />
            </div>
          </div>
          <div class="grid-2">
            <div>
              <label class="field-label white-muted" for="plDays">包含会籍天数</label>
              <input id="plDays" type="number" class="field-input-dark" value="${plan?.days_grant ?? 90}" min="0" />
            </div>
            <div>
              <label class="field-label white-muted" for="plPt">包含私教课时</label>
              <input id="plPt" type="number" class="field-input-dark" value="${plan?.pt_grant ?? 0}" min="0" />
            </div>
          </div>
          <div>
            <label class="field-label white-muted" for="plDesc">权益描述（直接显示在官网与 H5）</label>
            <input id="plDesc" class="field-input-dark" value="${esc(plan?.description || '')}" placeholder="24H 全馆畅练 + 免费力量精雕小班" />
          </div>
          <div class="row text-xs white-muted" style="padding:4px 0;">
            <label class="row-gap"><input id="plFeat" type="checkbox" ${plan?.featured ? 'checked' : ''} /> 设为主推黑金卡样式</label>
            <label class="row-gap"><input id="plEn" type="checkbox" ${plan ? (plan.enabled ? 'checked' : '') : 'checked'} /> 上架展示</label>
          </div>
          <button type="submit" class="btn btn-white btn-block" style="margin-top:6px;">保存并同步至 H5 与官网</button>
        </form>
      `
    );

    document.getElementById('planForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/plans', {
          method: 'POST',
          body: JSON.stringify({
            id: plan?.id,
            name: document.getElementById('plName').value,
            tag: document.getElementById('plTag').value,
            price: Number(document.getElementById('plPrice').value),
            unit: document.getElementById('plUnit').value,
            cardType: document.getElementById('plCardType').value,
            timesGrant: Number(document.getElementById('plTimes').value),
            daysGrant: Number(document.getElementById('plDays').value),
            ptGrant: Number(document.getElementById('plPt').value),
            description: document.getElementById('plDesc').value,
            featured: document.getElementById('plFeat').checked,
            enabled: document.getElementById('plEn').checked,
          }),
        });
        dlg.close();
        toast('卡项价格已更新并同步全端');
        await loadDash();
      } catch (err) {
        toast(err.message);
      }
    });
  }

  function openRosterModal(cls) {
    openModal(
      `ROSTER // ${cls.day_label} ${cls.time_range}`,
      `${cls.title} — 学员名单 (${cls.roster.length})`,
      `
        <div class="stack-sm">
          ${cls.roster.length === 0 ? `<p class="text-xs white-muted">当前暂无学员预约该时段。</p>` : cls.roster.map((r) => `
            <div class="glass-dark r-xl row" style="padding:10px 12px;">
              <div>
                <div class="text-sm bold">${esc(r.name)} <span class="mono text-xs white-subtle">${esc(r.memberNo)}</span></div>
                <div class="text-xs white-muted">${esc(r.phone)} · ${r.status === 'checked_in' ? '已签到' : (r.status === 'waitlist' ? '候补排队中' : '已预约待签')}</div>
              </div>
              ${r.status === 'checked_in'
                ? `<span class="pill glass-dark">已签 ✓</span>`
                : (r.status === 'waitlist'
                  ? `<span class="pill glass-dark" style="color:#fdba74;">候补</span>`
                  : `<button type="button" data-bk-check="${r.bookingId}" class="btn btn-white btn-sm">签到核销</button>`)}
            </div>
          `).join('')}
        </div>
        <form method="dialog" style="margin-top:14px;">
          <button type="submit" value="done" class="btn btn-white btn-block">关闭</button>
        </form>
      `
    );

    document.querySelectorAll('[data-bk-check]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/admin/bookings/${b.dataset.bkCheck}/checkin`, { method: 'POST' });
          toast('学员已签到核销');
          dlg.close();
          await loadDash();
        } catch (err) {
          toast(err.message);
        }
      });
    });
  }

  // ==================== MAIN SECTION RENDERERS ====================
  function renderSectionBody() {
    const { store, zones, members, coaches, plans, classes, leads, transactions, checkins, ptLogs, stats, system } = ui.dash;

    if (ui.section === 'overview') {
      const maxBar = Math.max(4, ...stats.trend.map((t) => t.count));
      return `
        <div class="stack-lg">
          <!-- KPI Row -->
          <section class="kpi-grid">
            <div class="glass-light r-2xl" style="padding:18px;">
              <div class="row">
                <span class="mono text-xs subtle">LIVE CROWD</span>
                <span class="tag tag-ok">实时联动</span>
              </div>
              <div class="nike-type text-3xl black tnum" style="margin-top:6px;">${store.current_people} <span class="text-sm muted" style="font-family:var(--font-sans);">/ ${store.max_capacity}</span></div>
              <div class="text-xs muted" style="margin-top:4px;">当前在馆人数 / 限流</div>
            </div>

            <div class="card-black r-2xl" style="padding:18px;">
              <div class="row">
                <span class="mono text-xs white-subtle">MONTH REVENUE</span>
                <span class="pill glass-dark" style="padding:2px 8px;">今日 ¥${Number(stats.todayRevenue).toLocaleString('zh-CN')}</span>
              </div>
              <div class="nike-type text-3xl black tnum" style="margin-top:6px;">¥${Number(stats.monthRevenue).toLocaleString('zh-CN')}</div>
              <div class="text-xs white-muted" style="margin-top:4px;">本月实收（累计 ¥${Number(stats.totalRevenue).toLocaleString('zh-CN')}）</div>
            </div>

            <div class="glass-light r-2xl" style="padding:18px;">
              <div class="row">
                <span class="mono text-xs subtle">ACTIVE MEMBERS</span>
                ${stats.expiringCount > 0 ? `<button type="button" id="jumpExpiring" class="tag tag-warn" style="border:none;">${stats.expiringCount} 人将到期 ›</button>` : `<span class="tag tag-ok">健康</span>`}
              </div>
              <div class="nike-type text-3xl black tnum" style="margin-top:6px;">${stats.activeMembers} <span class="text-sm muted" style="font-family:var(--font-sans);">/ ${members.length}</span></div>
              <div class="text-xs muted" style="margin-top:4px;">有效会员 · 剩余私教池 ${stats.totalPtRemaining} 节</div>
            </div>

            <div class="glass-light r-2xl" style="padding:18px;">
              <div class="row">
                <span class="mono text-xs subtle">CHECK-INS &amp; LEADS</span>
                ${stats.newLeads > 0 ? `<button type="button" id="jumpLeads" class="tag tag-dark" style="border:none;">${stats.newLeads} 条新线索</button>` : `<span class="tag tag-ok">已清零</span>`}
              </div>
              <div class="nike-type text-3xl black tnum" style="margin-top:6px;">${stats.todayCheckins}</div>
              <div class="text-xs muted" style="margin-top:4px;">今日核销入馆 · 今日消私教 ${stats.todayPtDeducted} 节</div>
            </div>
          </section>

          <!-- Trend Chart + Dynamic QR Verifier -->
          <section class="split-12">
            <div class="glass-light r-3xl stack" style="padding:22px;">
              <div class="row">
                <div>
                  <div class="mono text-xs subtle">7-DAY CHECK-IN TREND</div>
                  <h2 class="text-base bold" style="margin:2px 0 0;">近 7 日到店核销趋势</h2>
                </div>
                <span class="text-xs muted">自动记录每次入馆核销</span>
              </div>
              <div class="bar-chart">
                ${stats.trend.map((t, idx) => `
                  <div class="bar-col">
                    <span class="mono text-xs muted tnum">${t.count}</span>
                    <div class="bar-stick ${idx === 6 ? 'today' : ''}" style="height:${Math.max(10, Math.round((t.count / maxBar) * 100))}%;"></div>
                    <span class="mono text-xs subtle">${t.label}</span>
                  </div>
                `).join('')}
              </div>
            </div>

            <div class="card-black r-3xl stack" style="padding:22px;">
              <div>
                <div class="mono text-xs white-subtle">FRONT DESK VERIFY</div>
                <h2 class="text-base bold" style="margin:2px 0 0;">动态门禁码 1 秒核销放行</h2>
              </div>
              <p class="text-xs white-muted" style="margin:0;">输入会员编号与手机每 60 秒刷新的动态码，自动检验是否停卡/到期，通过后自动 +1 在馆人数并写入签到日志。</p>
              <form id="verifyPassForm" class="stack-sm">
                <div class="grid-2">
                  <div>
                    <label class="field-label white-muted" for="vpNo">会员编号</label>
                    <input id="vpNo" class="field-input-dark" value="WT-0418" required />
                  </div>
                  <div>
                    <label class="field-label white-muted" for="vpCode">动态通行码</label>
                    <input id="vpCode" class="field-input-dark" placeholder="WT-XXXX-XXXX" required />
                  </div>
                </div>
                <button type="submit" class="btn btn-white btn-block" style="margin-top:4px;">核销并放行</button>
              </form>
              <div id="verifyResult" class="text-xs" style="min-height:18px;color:${ui.lastVerifyOk === true ? '#86efac' : (ui.lastVerifyOk === false ? '#fda4af' : 'rgba(255,255,255,0.68)')};">${esc(ui.lastVerifyMsg)}</div>
            </div>
          </section>

          <!-- Live Crowd & Equipment Racks Controller -->
          <section class="glass-light r-3xl stack" style="padding:22px;">
            <div class="row" style="flex-wrap:wrap;">
              <div>
                <div class="mono text-xs subtle">LIVE FLOOR &amp; EQUIPMENT SHOWCASE</div>
                <h2 class="text-base bold" style="margin:2px 0 0;">实时在馆人数调控 &amp; 5 大肌群器械实拍画册（上传实拍图即时同步小程序）</h2>
              </div>
              <form id="quickCrowdForm" class="row-gap">
                <label class="text-xs muted" for="qPeople">在馆人数</label>
                <input id="qPeople" type="number" min="0" max="300" class="field-input" style="width:82px;padding:6px 10px;" value="${store.current_people}" />
                <button type="submit" class="btn btn-dark btn-sm">同步更新</button>
              </form>
            </div>
            <div class="split-2" style="gap:12px;">
              ${zones.map((z) => `
                <div class="row" style="background:rgba(255,255,255,0.82);border:1px solid rgba(13,13,16,0.06);border-radius:16px;padding:12px;gap:12px;">
                  <img src="${esc(z.image_url || '/assets/wt-hero-barbell.jpg')}" alt="${esc(z.title)}" style="width:78px;height:58px;object-fit:cover;border-radius:10px;flex-shrink:0;" />
                  <div style="flex:1;min-width:0;">
                    <div class="text-sm bold">${esc(z.title)}</div>
                    <div class="text-xs muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(z.rack_name)}</div>
                  </div>
                  <button type="button" data-zedit="${z.muscle_key}" class="btn btn-dark btn-sm" style="flex-shrink:0;">📷 传图 / 编辑</button>
                </div>
              `).join('')}
            </div>
          </section>
        </div>
      `;
    }

    if (ui.section === 'members') {
      const q = ui.memberSearch.trim().toLowerCase();
      const filtered = members.filter((m) => {
        if (q && !(m.name.toLowerCase().includes(q) || m.phone.includes(q) || m.memberNo.toLowerCase().includes(q))) return false;
        if (ui.memberFilter === 'active') return m.status === 'active' && m.daysLeft > 0;
        if (ui.memberFilter === 'expiring') return m.status === 'active' && m.daysLeft > 0 && m.daysLeft <= 15;
        if (ui.memberFilter === 'paused') return m.status === 'paused';
        if (ui.memberFilter === 'expired') return m.daysLeft <= 0;
        return true;
      });

      return `
        <div class="glass-light r-3xl stack" style="padding:22px;">
          <div class="row" style="flex-wrap:wrap;">
            <div>
              <div class="mono text-xs subtle">MEMBER CRM (${members.length})</div>
              <h2 class="text-base bold" style="margin:2px 0 0;">会员资产、续费、私教消课、体测与停卡档案</h2>
            </div>
            <div class="row-gap" style="flex-wrap:wrap;">
              <button type="button" id="exportMemCsv" class="btn btn-outline btn-sm">导出 CSV 表格</button>
              <button type="button" id="openAddMemBtn" class="btn btn-dark btn-sm">+ 新增会员开卡</button>
            </div>
          </div>

          <div class="row" style="flex-wrap:wrap; gap:12px;">
            <div class="chip-row">
              ${[
                { k: 'all', l: `全部 (${members.length})` },
                { k: 'active', l: '正常有效' },
                { k: 'expiring', l: `15天临期 (${stats.expiringCount})` },
                { k: 'paused', l: '请假停卡' },
                { k: 'expired', l: '已到期' },
              ].map((c) => `<button type="button" data-mfilter="${c.k}" class="chip ${ui.memberFilter === c.k ? 'active' : ''}">${c.l}</button>`).join('')}
            </div>
            <input id="memSearchInput" class="field-input" style="max-width:260px;padding:7px 12px;" placeholder="搜姓名 / 手机号 / 编号…" value="${esc(ui.memberSearch)}" />
          </div>

          <div class="table-wrap">
            <table class="wt-table">
              <thead>
                <tr><th>编号</th><th>会员</th><th>状态</th><th>会籍 &amp; 备注</th><th>剩余权益（天/次）</th><th>私教课时</th><th style="text-align:right;">操作</th></tr>
              </thead>
              <tbody>
                ${filtered.length === 0 ? `<tr><td colspan="7" class="muted" style="text-align:center;padding:28px;">没有匹配的会员记录</td></tr>` : filtered.map((m) => {
                  const isTimes = m.cardType === 'times';
                  const exhausted = isTimes ? (m.remainingTimes <= 0) : (m.daysLeft <= 0);
                  const low = isTimes ? (m.remainingTimes > 0 && m.remainingTimes <= 2) : (m.daysLeft > 0 && m.daysLeft <= 15);
                  const badge = m.status === 'paused'
                    ? '<span class="tag tag-warn">已停卡</span>'
                    : (exhausted ? '<span class="tag tag-danger">已用完/到期</span>' : (low ? '<span class="tag tag-warn">即将用完</span>' : '<span class="tag tag-ok">正常</span>'));
                  return `
                    <tr>
                      <td class="mono bold">${esc(m.memberNo)}</td>
                      <td>
                        <div class="bold">${esc(m.name)}</div>
                        <div class="mono text-xs subtle">${esc(m.phone)}</div>
                      </td>
                      <td>${badge}</td>
                      <td>
                        <div>${esc(m.planName)} ${isTimes ? '<span class="tag" style="background:#dbeafe;color:#1d4ed8;">次卡</span>' : ''}</div>
                        ${m.notes ? `<div class="text-xs subtle">${esc(m.notes)}</div>` : ''}
                      </td>
                      <td class="mono bold tnum">${isTimes ? `剩 ${m.remainingTimes} 次` : `${m.daysLeft} 天`}</td>
                      <td class="mono tnum">${m.ptSessions} 节</td>
                      <td style="text-align:right;white-space:nowrap;">
                        <button type="button" data-m-profile="${m.id}" class="btn btn-dark btn-sm">消课/体测</button>
                        <button type="button" data-m-renew="${m.id}" class="btn btn-soft btn-sm">${isTimes ? '充次' : '续卡'}</button>
                        <button type="button" data-m-edit="${m.id}" class="btn btn-outline btn-sm">编辑</button>
                        <button type="button" data-m-in="${m.id}" class="btn btn-outline btn-sm">${isTimes ? '扣次入馆' : '入馆'}</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    if (ui.section === 'schedule') {
      return `
        <div class="stack-lg">
          <section class="glass-light r-3xl stack" style="padding:22px;">
            <div class="mono text-xs subtle">PUBLISH CLASS</div>
            <h2 class="text-base bold" style="margin:0;">发布新团课 / 1v1 私教档期（满员自动开启候补递补）</h2>
            <form id="newClassForm" class="kpi-grid" style="align-items:end;">
              <div>
                <label class="field-label" for="ncTitle">课程名称</label>
                <input id="ncTitle" class="field-input" required placeholder="例如：硬拉技术精雕小班" />
              </div>
              <div>
                <label class="field-label" for="ncDay">日期</label>
                <select id="ncDay" class="field-input">
                  <option value="0">今天</option>
                  <option value="1">明天</option>
                  <option value="2">后天</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="ncTime">上课时段</label>
                <input id="ncTime" class="field-input" value="19:30–20:20" required />
              </div>
              <div>
                <label class="field-label" for="ncCoach">授课教练</label>
                <select id="ncCoach" class="field-input">
                  ${coaches.length ? coaches.map((co) => `<option value="${esc(co.name)} · ${esc(co.title)}">${esc(co.name)} · ${esc(co.title)}</option>`).join('') : '<option value="值班主教练">值班主教练</option>'}
                </select>
              </div>
              <div>
                <label class="field-label" for="ncCat">类型</label>
                <select id="ncCat" class="field-input">
                  <option value="group">力量小班</option>
                  <option value="pt">1v1 私教</option>
                  <option value="rehab">体态恢复</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="ncRoom">训练区域</label>
                <input id="ncRoom" class="field-input" value="自由铁区 A" />
              </div>
              <div>
                <label class="field-label" for="ncCap">名额上限</label>
                <input id="ncCap" type="number" class="field-input" value="8" min="1" max="30" />
              </div>
              <button type="submit" class="btn btn-dark" style="height:42px;">+ 发布排课</button>
            </form>
          </section>

          <section class="glass-light r-3xl stack" style="padding:22px;">
            <h2 class="text-base bold" style="margin:0;">全部排课与预约点名</h2>
            <div class="table-wrap">
              <table class="wt-table">
                <thead>
                  <tr><th>日期与时段</th><th>课程名称</th><th>教练与场地</th><th>预约/名额</th><th>已签到</th><th style="text-align:right;">操作</th></tr>
                </thead>
                <tbody>
                  ${classes.map((c) => `
                    <tr>
                      <td class="mono bold">${esc(c.day_label)} ${esc(c.time_range)}</td>
                      <td class="bold">${esc(c.title)} ${c.waitlistCount > 0 ? `<span class="tag tag-warn">候补 ${c.waitlistCount}</span>` : ''}</td>
                      <td class="muted">${esc(c.coach)} · ${esc(c.room)}</td>
                      <td class="mono tnum">${c.booked_count} / ${c.capacity}</td>
                      <td class="mono tnum">${c.checked_in_count} 人</td>
                      <td style="text-align:right;white-space:nowrap;">
                        <button type="button" data-roster="${c.id}" class="btn btn-dark btn-sm">点名 (${c.roster.length})</button>
                        <button type="button" data-edit-cls="${c.id}" class="btn btn-soft btn-sm">编辑</button>
                        <button type="button" data-quick-ci="${c.id}" class="btn btn-outline btn-sm">签到+1</button>
                        <button type="button" data-del-cls="${c.id}" class="btn btn-outline btn-sm">删除</button>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      `;
    }

    if (ui.section === 'plans') {
      return `
        <div class="glass-light r-3xl stack" style="padding:22px;">
          <div class="row" style="flex-wrap:wrap;">
            <div>
              <div class="mono text-xs subtle">PRICING &amp; PACKAGES</div>
              <h2 class="text-base bold" style="margin:2px 0 0;">卡种商品与定价配置（修改后即时同步至 H5 与品牌官网）</h2>
            </div>
            <button type="button" id="addPlanBtn" class="btn btn-dark btn-sm">+ 新增卡种 / 课包</button>
          </div>
          <div class="split-2">
            ${plans.map((p) => `
              <div class="${p.featured ? 'card-black' : 'glass-light'} r-2xl stack-sm" style="padding:20px;">
                <div class="row-start">
                  <div>
                    <div class="mono text-xs ${p.featured ? 'white-subtle' : 'subtle'}">${esc(p.tag)} ${p.enabled ? '' : '· 已下架'}</div>
                    <div class="text-base bold" style="margin-top:3px;">${esc(p.name)}</div>
                  </div>
                  <div class="nike-type text-2xl black tnum">¥${Number(p.price).toLocaleString('zh-CN')}<span class="text-xs" style="font-family:var(--font-sans);font-weight:500;">${esc(p.unit)}</span></div>
                </div>
                <div class="text-xs ${p.featured ? 'white-muted' : 'muted'}">${esc(p.description)}</div>
                <div class="text-xs mono ${p.featured ? 'white-subtle' : 'subtle'}">自动权益：+${p.days_grant} 天会籍 / +${p.pt_grant} 节私教</div>
                <div class="row-gap" style="padding-top:6px;">
                  <button type="button" data-edit-plan="${p.id}" class="btn btn-sm ${p.featured ? 'btn-white' : 'btn-dark'}">编辑价格/权益</button>
                  <button type="button" data-del-plan="${p.id}" class="btn btn-sm ${p.featured ? 'glass-dark' : 'btn-soft'}">删除</button>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    if (ui.section === 'finance') {
      const totalRev = Math.max(1, Number(stats.totalRevenue || 0));
      return `
        <div class="stack-lg">
          <section class="grid-3">
            <div class="card-black r-2xl" style="padding:20px;">
              <div class="mono text-xs white-subtle">TODAY REVENUE</div>
              <div class="nike-type text-3xl black tnum" style="margin-top:6px;">¥${Number(stats.todayRevenue).toLocaleString('zh-CN')}</div>
              <div class="text-xs white-muted">今日实收</div>
            </div>
            <div class="glass-light r-2xl" style="padding:20px;">
              <div class="mono text-xs subtle">MONTH REVENUE</div>
              <div class="nike-type text-3xl black tnum" style="margin-top:6px;">¥${Number(stats.monthRevenue).toLocaleString('zh-CN')}</div>
              <div class="text-xs muted">本月累计实收</div>
            </div>
            <div class="glass-light r-2xl" style="padding:20px;">
              <div class="mono text-xs subtle">ALL-TIME REVENUE</div>
              <div class="nike-type text-3xl black tnum" style="margin-top:6px;">¥${Number(stats.totalRevenue).toLocaleString('zh-CN')}</div>
              <div class="text-xs muted">历史总流水（${transactions.length} 笔）</div>
            </div>
          </section>

          <section class="split-2">
            <div class="glass-light r-3xl stack" style="padding:22px;">
              <div class="mono text-xs subtle">PAYMENT CHANNELS</div>
              <h2 class="text-base bold" style="margin:0;">收款渠道分布统计</h2>
              <div class="stack-sm">
                ${stats.payBreakdown.length === 0 ? `<div class="text-xs subtle">暂无流水</div>` : stats.payBreakdown.map((ch) => {
                  const pct = Math.max(4, Math.round((ch.total / totalRev) * 100));
                  return `
                    <div class="pay-row">
                      <div class="row text-xs">
                        <span class="bold">${esc(ch.method)} <span class="muted" style="font-weight:500;">(${ch.count} 笔)</span></span>
                        <span class="mono bold tnum">¥${Number(ch.total).toLocaleString('zh-CN')} (${pct}%)</span>
                      </div>
                      <div class="pay-track"><div class="pay-fill" style="width:${pct}%;"></div></div>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>

            <div class="glass-light r-3xl stack" style="padding:22px;">
              <div class="mono text-xs subtle">PT CONSUMPTION AUDIT</div>
              <h2 class="text-base bold" style="margin:0;">近期私教消课核销流水</h2>
              <div class="stack-sm">
                ${ptLogs.length === 0 ? `<div class="text-xs subtle">暂无消课记录</div>` : ptLogs.slice(0, 5).map((l) => `
                  <div class="row" style="background:rgba(255,255,255,0.78);border-radius:12px;padding:9px 12px;">
                    <div>
                      <div class="text-xs bold">${esc(l.member_name)} · <span class="muted" style="font-weight:500;">${esc(l.coach_name)}</span></div>
                      <div class="text-xs subtle">${esc(l.note || '常规私教训练')} · ${esc(l.created_at)}</div>
                    </div>
                    <span class="tag tag-warn mono">${l.sessions_delta}节 (余${l.remaining_after})</span>
                  </div>
                `).join('')}
              </div>
            </div>
          </section>

          <section class="glass-light r-3xl stack" style="padding:22px;">
            <div class="row" style="flex-wrap:wrap;">
              <h2 class="text-base bold" style="margin:0;">手动记一笔营收（散客单次 / 蛋白粉 / 镁粉等）</h2>
              <button type="button" id="exportFinCsv" class="btn btn-outline btn-sm">导出财务对账 CSV</button>
            </div>
            <form id="manualTxForm" class="kpi-grid" style="align-items:end;">
              <div>
                <label class="field-label" for="txName">客户/会员名</label>
                <input id="txName" class="field-input" value="散客" required />
              </div>
              <div>
                <label class="field-label" for="txItem">收费项目</label>
                <input id="txItem" class="field-input" required placeholder="例如：单日体验通行 ¥39" />
              </div>
              <div>
                <label class="field-label" for="txAmt">实收金额（元）</label>
                <input id="txAmt" type="number" step="0.01" class="field-input" required placeholder="39" />
              </div>
              <div class="row-gap">
                <select id="txPay" class="field-input" style="flex:1;">
                  <option value="微信转账">微信转账</option>
                  <option value="支付宝">支付宝</option>
                  <option value="现金">现金</option>
                  <option value="刷卡/POS">刷卡/POS</option>
                </select>
                <button type="submit" class="btn btn-dark" style="height:42px;white-space:nowrap;">记账</button>
              </div>
            </form>

            <div class="table-wrap">
              <table class="wt-table">
                <thead>
                  <tr><th>时间</th><th>客户</th><th>收费项目</th><th>金额</th><th>支付方式</th><th>经办 / 备注</th><th style="text-align:right;">操作</th></tr>
                </thead>
                <tbody>
                  ${transactions.map((t) => `
                    <tr>
                      <td class="mono text-xs subtle">${esc(t.created_at)}</td>
                      <td class="bold">${esc(t.member_name)} <span class="mono text-xs subtle">${esc(t.member_no)}</span></td>
                      <td>${esc(t.item_name)}</td>
                      <td class="mono bold tnum">+¥${Number(t.amount).toLocaleString('zh-CN')}</td>
                      <td><span class="tag tag-ok">${esc(t.pay_method)}</span></td>
                      <td class="text-xs muted">${esc(t.operator)}${t.note ? ` · ${esc(t.note)}` : ''}</td>
                      <td style="text-align:right;"><button type="button" data-del-tx="${t.id}" class="btn btn-soft btn-sm">作废</button></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      `;
    }

    if (ui.section === 'leads') {
      return `
        <div class="split-2">
          <section class="glass-light r-3xl stack" style="padding:22px;">
            <div>
              <div class="mono text-xs subtle">TRIAL LEADS CRM</div>
              <h2 class="text-base bold" style="margin:2px 0 0;">体验与办卡线索（支持一键转正建档）</h2>
            </div>
            <div class="stack-sm">
              ${leads.length === 0 ? `<div class="text-xs subtle">暂无预约线索</div>` : leads.map((l) => `
                <div style="background:rgba(255,255,255,0.82);border:1px solid rgba(13,13,16,0.06);border-radius:16px;padding:13px 14px;" class="stack-sm">
                  <div class="row">
                    <div>
                      <span class="bold">${esc(l.name)}</span>
                      <span class="mono text-xs muted" style="margin-left:6px;">${esc(l.phone)}</span>
                    </div>
                    <span class="tag ${l.status === 'new' ? 'tag-dark' : (l.status === 'converted' ? 'tag-ok' : 'tag-warn')}">
                      ${l.status === 'new' ? '待跟进' : (l.status === 'converted' ? '已转正' : '已联系')}
                    </span>
                  </div>
                  <div class="text-xs muted">${esc(l.plan_interest)} · 来源 ${esc(l.source)}${l.note ? ` · ${esc(l.note)}` : ''}</div>
                  <div class="row-gap">
                    ${l.status === 'new' ? `<button type="button" data-lead-st="${l.id}" class="btn btn-soft btn-sm">标记已联系</button>` : ''}
                    ${l.status !== 'converted' ? `<button type="button" data-lead-conv="${l.id}" class="btn btn-dark btn-sm">一键转正为会员</button>` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          </section>

          <section class="glass-light r-3xl stack" style="padding:22px;">
            <div>
              <div class="mono text-xs subtle">ENTRY AUDIT LOG</div>
              <h2 class="text-base bold" style="margin:2px 0 0;">最近入馆核销流水</h2>
            </div>
            <div class="table-wrap">
              <table class="wt-table">
                <thead><tr><th>时间</th><th>会员</th><th>核销方式</th></tr></thead>
                <tbody>
                  ${checkins.map((ci) => `
                    <tr>
                      <td class="mono text-xs subtle">${esc(ci.created_at)}</td>
                      <td class="bold">${esc(ci.member_name)} <span class="mono text-xs subtle">${esc(ci.member_no)}</span></td>
                      <td><span class="tag tag-ok">${esc(ci.method)}</span></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      `;
    }

    // Settings & Coaches
    return `
      <div class="split-2">
        <section class="glass-light r-3xl stack" style="padding:22px;">
          <div class="mono text-xs subtle">STORE PROFILE</div>
          <h2 class="text-base bold" style="margin:0;">门店信息配置（即时同步至 H5 与官网）</h2>
          <form id="storeProfileForm" class="stack-sm">
            <div>
              <label class="field-label" for="spName">门店名称</label>
              <input id="spName" class="field-input" value="${esc(store.name)}" required />
            </div>
            <div>
              <label class="field-label" for="spAddr">门店地址</label>
              <input id="spAddr" class="field-input" value="${esc(store.address)}" />
            </div>
            <div class="grid-2">
              <div>
                <label class="field-label" for="spHours">营业时间</label>
                <input id="spHours" class="field-input" value="${esc(store.hours || '24H 全天候开放')}" />
              </div>
              <div>
                <label class="field-label" for="spCap">最大舒适限流</label>
                <input id="spCap" type="number" class="field-input" value="${store.max_capacity}" min="10" max="500" />
              </div>
            </div>
            <div>
              <label class="field-label" for="spNotice">门店标语 / 实时公告（展示在会员端首页与官网）</label>
              <input id="spNotice" class="field-input" value="${esc(store.notice || '')}" />
            </div>
            <button type="submit" class="btn btn-dark btn-block" style="margin-top:6px;">保存门店信息</button>
          </form>

          <div style="border-top:1px solid rgba(13,13,16,0.08);padding-top:16px;" class="stack-sm">
            <h3 class="text-sm bold" style="margin:0;">修改店长登录密码</h3>
            <form id="pwdForm" class="grid-3" style="align-items:end;">
              <div>
                <label class="field-label" for="oldPwd">原密码</label>
                <input id="oldPwd" type="password" class="field-input" required />
              </div>
              <div>
                <label class="field-label" for="newPwd">新密码(≥6位)</label>
                <input id="newPwd" type="password" class="field-input" minlength="6" required />
              </div>
              <button type="submit" class="btn btn-outline" style="height:42px;">更新密码</button>
            </form>
          </div>
        </section>

        <div class="stack">
          <section class="glass-light r-3xl stack" style="padding:22px;">
            <div class="row">
              <div>
                <div class="mono text-xs subtle">COACH TEAM</div>
                <h2 class="text-base bold" style="margin:2px 0 0;">教练团队管理（同步官网 &amp; 排课）</h2>
              </div>
              <button type="button" id="openAddCoachBtn" class="btn btn-dark btn-sm">+ 添加教练</button>
            </div>
            <div class="stack-sm">
              ${coaches.map((co) => `
                <div class="row" style="background:rgba(255,255,255,0.8);border-radius:12px;padding:10px 12px;">
                  <div>
                    <div class="text-sm bold">${esc(co.name)} · <span class="muted" style="font-weight:500;">${esc(co.title)}</span></div>
                    ${co.specialty ? `<div class="text-xs subtle">${esc(co.specialty)}</div>` : ''}
                  </div>
                  <div class="row-gap">
                    <button type="button" data-edit-coach="${co.id}" class="btn btn-soft btn-sm">编辑</button>
                    <button type="button" data-del-coach="${co.id}" class="btn btn-outline btn-sm">移除</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>

          <section class="card-black r-3xl stack-sm" style="padding:22px;">
            <div class="row">
              <span class="mono text-xs white-subtle">ENGINE &amp; DATA OWNERSHIP</span>
              <span class="pill glass-dark">${esc(system?.version || 'WT·OS 3.0')}</span>
            </div>
            <h2 class="text-base bold" style="margin:0;">自动扣天引擎与数据自主备份</h2>
            <p class="text-xs white-muted" style="margin:0;">
              每日自然日自动扣减有效会员天数（请假停卡自动冻结不扣天），最近同步日：<strong style="color:#fff;">${esc(system?.lastTickDate || '')}</strong> · 数据库大小 ${esc(system?.dbSizeKb || 0)} KB。
            </p>
            <div class="grid-2" style="padding-top:6px;">
              <button type="button" id="dlBackupJson" class="btn btn-white btn-sm">下载全量 JSON 备份</button>
              <button type="button" id="dlBackupCsv" class="btn glass-dark btn-sm">导出全部会员 CSV</button>
            </div>
          </section>
        </div>
      </div>
    `;
  }

  // ==================== RENDER APP SHELL ====================
  function renderShell() {
    const { store, stats } = ui.dash;
    const navItems = [
      { id: 'overview', label: '经营总览', badge: `${store.current_people}/${store.max_capacity}` },
      { id: 'members', label: '会员管理', badge: String(ui.dash.members.length) },
      { id: 'schedule', label: '排课与点名', badge: String(ui.dash.classes.length) },
      { id: 'plans', label: '卡种与改价', badge: String(ui.dash.plans.length) },
      { id: 'finance', label: '财务收款', badge: `¥${Math.round(stats.monthRevenue)}` },
      { id: 'leads', label: '核销与客资', badge: stats.newLeads > 0 ? `${stats.newLeads}新` : '' },
      { id: 'settings', label: '门店与设置', badge: '' },
    ];
    const currentTitle = navItems.find((n) => n.id === ui.section)?.label || '经营总览';

    document.getElementById('adminApp').innerHTML = `
      <div class="os-shell">
        <aside class="os-sidebar">
          <div>
            <div class="os-brand">
              <div class="os-logo">WT</div>
              <div>
                <div class="bold text-sm">WT·OS 运营台</div>
                <div class="text-xs white-subtle">${esc(store.name)}</div>
              </div>
            </div>
            <nav class="os-nav" aria-label="后台模块导航">
              ${navItems.map((n) => `
                <button type="button" class="os-nav-btn" data-sec="${n.id}" ${ui.section === n.id ? 'aria-current="page"' : ''}>
                  <span>${n.label}</span>
                  ${n.badge ? `<span class="os-badge tnum">${esc(n.badge)}</span>` : ''}
                </button>
              `).join('')}
            </nav>
          </div>

          <div class="os-sidebar-foot stack-sm" style="border-top:1px solid rgba(255,255,255,0.10);padding-top:14px;">
            <a href="/coffee/admin" class="os-nav-btn" style="padding:9px 10px;background:rgba(181,106,52,0.22);color:#FBD7B8;font-weight:700;">☕ 切换咖啡吧台 KDS ↗</a>
            <a href="/" class="os-nav-btn" style="padding:8px 10px;">打开手机会员端 ↗</a>
            <a href="/site" class="os-nav-btn" style="padding:8px 10px;">打开品牌官网 ↗</a>
            <button type="button" id="logoutBtn" class="os-nav-btn" style="padding:8px 10px;color:#fda4af;">退出店长登录</button>
          </div>
        </aside>

        <div class="os-main">
          <header class="os-topbar">
            <div class="os-topbar-inner">
              <div>
                <div class="mono text-xs subtle">WT·WANTIE OPERATIONS OS</div>
                <h1 class="text-lg bold" style="margin:0;">${currentTitle}</h1>
              </div>
              <div class="row-gap" style="flex-wrap:wrap;">
                <a href="/coffee/admin" class="btn btn-outline btn-sm" style="border-color:rgba(154,82,32,0.35);color:#9A5220;">☕ 咖啡吧台后台</a>
                <a href="/" class="btn btn-soft btn-sm mobile-only">会员端</a>
                <button type="button" id="mobileLogoutBtn" class="btn btn-soft btn-sm mobile-only" style="color:#be123c;">退出</button>
                <button type="button" id="topAddMemBtn" class="btn btn-dark btn-sm">+ 新增会员</button>
                <button type="button" id="refreshBtn" class="btn btn-outline btn-sm">刷新数据</button>
              </div>
            </div>
          </header>
          <main class="os-content">${renderSectionBody()}</main>
        </div>
      </div>
    `;

    bindShellEvents();
  }

  function bindShellEvents() {
    document.querySelectorAll('[data-sec]').forEach((b) => {
      b.addEventListener('click', () => {
        ui.section = b.dataset.sec;
        renderShell();
      });
    });

    const doLogout = () => { localStorage.removeItem(ADMIN_TOKEN_KEY); renderLogin(); };
    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) logoutBtn.addEventListener('click', doLogout);
    const mobileLogoutBtn = document.getElementById('mobileLogoutBtn');
    if (mobileLogoutBtn) mobileLogoutBtn.addEventListener('click', doLogout);

    document.getElementById('topAddMemBtn').addEventListener('click', openAddMemberModal);
    document.getElementById('refreshBtn').addEventListener('click', async () => { await loadDash(); toast('数据已刷新'); });

    // Overview bindings
    const jumpExp = document.getElementById('jumpExpiring');
    if (jumpExp) jumpExp.addEventListener('click', () => { ui.section = 'members'; ui.memberFilter = 'expiring'; renderShell(); });
    const jumpLeads = document.getElementById('jumpLeads');
    if (jumpLeads) jumpLeads.addEventListener('click', () => { ui.section = 'leads'; renderShell(); });

    const qCrowd = document.getElementById('quickCrowdForm');
    if (qCrowd) {
      qCrowd.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/admin/store', {
            method: 'POST',
            body: JSON.stringify({ currentPeople: Number(document.getElementById('qPeople').value) }),
          });
          toast('在馆人数已同步到全端');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    }

    document.querySelectorAll('[data-zedit]').forEach((b) => {
      b.addEventListener('click', () => {
        const z = (ui.dash.zones || []).find((x) => x.muscle_key === b.dataset.zedit);
        if (z) openEditZoneModal(z);
      });
    });

    const vpForm = document.getElementById('verifyPassForm');
    if (vpForm) {
      vpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api('/api/admin/verify-pass', {
            method: 'POST',
            body: JSON.stringify({
              memberNo: document.getElementById('vpNo').value,
              code: document.getElementById('vpCode').value,
            }),
          });
          ui.lastVerifyMsg = res.message;
          ui.lastVerifyOk = Boolean(res.valid);
          document.getElementById('verifyResult').textContent = res.message;
          document.getElementById('verifyResult').style.color = res.valid ? '#86efac' : '#fda4af';
          toast(res.valid ? '核销放行成功' : '通行码无效');
          if (res.valid) await loadDash();
        } catch (err) {
          ui.lastVerifyMsg = err.message;
          ui.lastVerifyOk = false;
          document.getElementById('verifyResult').textContent = err.message;
          document.getElementById('verifyResult').style.color = '#fda4af';
        }
      });
    }

    // Members bindings
    const openAddMem = document.getElementById('openAddMemBtn');
    if (openAddMem) openAddMem.addEventListener('click', openAddMemberModal);
    const expMem = document.getElementById('exportMemCsv');
    if (expMem) expMem.addEventListener('click', () => downloadWithAuth('/api/admin/export/members.csv', 'wt-wantie-members.csv'));

    document.querySelectorAll('[data-mfilter]').forEach((b) => {
      b.addEventListener('click', () => { ui.memberFilter = b.dataset.mfilter; renderShell(); });
    });
    const mSearch = document.getElementById('memSearchInput');
    if (mSearch) {
      const applySearch = (el) => {
        ui.memberSearch = el.value;
        const pos = el.selectionStart;
        renderShell();
        const next = document.getElementById('memSearchInput');
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      };
      mSearch.addEventListener('input', (e) => {
        if (e.isComposing) return;
        applySearch(e.target);
      });
      mSearch.addEventListener('compositionend', (e) => applySearch(e.target));
    }

    document.querySelectorAll('[data-m-profile]').forEach((b) => {
      b.addEventListener('click', () => openMemberProfileModal(Number(b.dataset.mProfile), 'pt'));
    });
    document.querySelectorAll('[data-m-renew]').forEach((b) => {
      b.addEventListener('click', () => {
        const mem = ui.dash.members.find((x) => x.id === Number(b.dataset.mRenew));
        if (mem) openRenewModal(mem);
      });
    });
    document.querySelectorAll('[data-m-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const mem = ui.dash.members.find((x) => x.id === Number(b.dataset.mEdit));
        if (mem) openEditMemberModal(mem);
      });
    });
    document.querySelectorAll('[data-m-in]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/admin/members/${b.dataset.mIn}/checkin`, { method: 'POST' });
          toast('已手动登记入馆 +1');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });

    // Schedule bindings
    const ncForm = document.getElementById('newClassForm');
    if (ncForm) {
      ncForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/admin/classes', {
            method: 'POST',
            body: JSON.stringify({
              title: document.getElementById('ncTitle').value,
              dayOffset: Number(document.getElementById('ncDay').value),
              timeRange: document.getElementById('ncTime').value,
              coach: document.getElementById('ncCoach').value,
              category: document.getElementById('ncCat').value,
              room: document.getElementById('ncRoom').value,
              capacity: Number(document.getElementById('ncCap').value),
            }),
          });
          toast('新排课已发布');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    }
    document.querySelectorAll('[data-roster]').forEach((b) => {
      b.addEventListener('click', () => {
        const cls = ui.dash.classes.find((x) => x.id === Number(b.dataset.roster));
        if (cls) openRosterModal(cls);
      });
    });
    document.querySelectorAll('[data-edit-cls]').forEach((b) => {
      b.addEventListener('click', () => {
        const cls = ui.dash.classes.find((x) => x.id === Number(b.dataset.editCls));
        if (cls) openEditClassModal(cls);
      });
    });
    document.querySelectorAll('[data-quick-ci]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/admin/classes/${b.dataset.quickCi}/checkin`, { method: 'POST' });
          toast('课程签到 +1');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });
    document.querySelectorAll('[data-del-cls]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('确定删除该节排课？')) return;
        try {
          await api(`/api/admin/classes/${b.dataset.delCls}`, { method: 'DELETE' });
          toast('已删除排课');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });

    // Plans bindings
    const addPlan = document.getElementById('addPlanBtn');
    if (addPlan) addPlan.addEventListener('click', () => openPlanModal(null));
    document.querySelectorAll('[data-edit-plan]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = ui.dash.plans.find((x) => x.id === Number(b.dataset.editPlan));
        if (p) openPlanModal(p);
      });
    });
    document.querySelectorAll('[data-del-plan]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('确定删除该卡种？')) return;
        try {
          await api(`/api/admin/plans/${b.dataset.delPlan}`, { method: 'DELETE' });
          toast('已删除卡种');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });

    // Finance bindings
    const expFin = document.getElementById('exportFinCsv');
    if (expFin) expFin.addEventListener('click', () => downloadWithAuth('/api/admin/export/transactions.csv', 'wt-wantie-finance.csv'));
    const txForm = document.getElementById('manualTxForm');
    if (txForm) {
      txForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/admin/transactions', {
            method: 'POST',
            body: JSON.stringify({
              memberName: document.getElementById('txName').value,
              itemName: document.getElementById('txItem').value,
              amount: Number(document.getElementById('txAmt').value),
              payMethod: document.getElementById('txPay').value,
            }),
          });
          toast('已记入营收账本');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    }
    document.querySelectorAll('[data-del-tx]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('确认作废并删除这笔财务流水？')) return;
        try {
          await api(`/api/admin/transactions/${b.dataset.delTx}`, { method: 'DELETE' });
          toast('已作废该笔流水');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });

    // Leads bindings
    document.querySelectorAll('[data-lead-st]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/admin/leads/${b.dataset.leadSt}/status`, { method: 'POST', body: JSON.stringify({ status: 'contacted' }) });
          toast('已标记为已联系');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });
    document.querySelectorAll('[data-lead-conv]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          const res = await api(`/api/admin/leads/${b.dataset.leadConv}/convert`, { method: 'POST' });
          toast(`已转正建档为会员：${res.memberNo}`);
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });

    // Settings bindings
    const spForm = document.getElementById('storeProfileForm');
    if (spForm) {
      spForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/admin/store', {
            method: 'POST',
            body: JSON.stringify({
              name: document.getElementById('spName').value,
              address: document.getElementById('spAddr').value,
              hours: document.getElementById('spHours').value,
              maxCapacity: Number(document.getElementById('spCap').value),
              notice: document.getElementById('spNotice').value,
            }),
          });
          toast('门店信息已保存并同步全端');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    }

    const pwdForm = document.getElementById('pwdForm');
    if (pwdForm) {
      pwdForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/admin/password', {
            method: 'POST',
            body: JSON.stringify({
              oldPassword: document.getElementById('oldPwd').value,
              newPassword: document.getElementById('newPwd').value,
            }),
          });
          e.target.reset();
          toast('店长密码已更新');
        } catch (err) { toast(err.message); }
      });
    }

    const addCoBtn = document.getElementById('openAddCoachBtn');
    if (addCoBtn) addCoBtn.addEventListener('click', () => openCoachModal(null));
    document.querySelectorAll('[data-edit-coach]').forEach((b) => {
      b.addEventListener('click', () => {
        const co = ui.dash.coaches.find((x) => x.id === Number(b.dataset.editCoach));
        if (co) openCoachModal(co);
      });
    });
    document.querySelectorAll('[data-del-coach]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('确认移除该教练？')) return;
        try {
          await api(`/api/admin/coaches/${b.dataset.delCoach}`, { method: 'DELETE' });
          toast('已移除教练');
          await loadDash();
        } catch (err) { toast(err.message); }
      });
    });

    const dlJson = document.getElementById('dlBackupJson');
    if (dlJson) dlJson.addEventListener('click', () => downloadWithAuth('/api/admin/backup.json', 'wt-wantie-backup.json'));
    const dlCsv = document.getElementById('dlBackupCsv');
    if (dlCsv) dlCsv.addEventListener('click', () => downloadWithAuth('/api/admin/export/members.csv', 'wt-wantie-members.csv'));
  }

  async function loadDash() {
    try {
      ui.dash = await api('/api/admin/dashboard');
      renderShell();
    } catch {
      renderLogin();
    }
  }

  loadDash();
})();
