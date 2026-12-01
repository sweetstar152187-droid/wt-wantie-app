const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { db, sanitizeUser } = require('./db');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  generateDynamicPass,
  verifyDynamicPass,
} = require('./auth');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 512 * 1024) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getAuthUser(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const payload = verifyToken(match[1]);
  if (!payload || !payload.uid) return null;
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.uid);
  return row || null;
}

function getEffectiveUser(req) {
  const authed = getAuthUser(req);
  if (authed) return authed;
  // Fallback to default preview member so clients opening the preview link see rich live data immediately
  return db.prepare("SELECT * FROM users WHERE phone = '13800138000'").get();
}

function crowdLabel(current, max) {
  const ratio = current / Math.max(1, max);
  if (ratio < 0.45) return '宽松';
  if (ratio < 0.75) return '适中';
  return '高峰';
}

function serveStaticFile(res, filePath) {
  const safePath = path.normalize(filePath);
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(safePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl = ext === '.jpg' || ext === '.png' || ext === '.svg'
    ? 'public, max-age=604800'
    : 'no-cache';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': cacheControl,
  });
  fs.createReadStream(safePath).pipe(res);
}

async function handleApi(req, res, urlObj) {
  const method = req.method;
  const pathname = urlObj.pathname;

  // 1. Health Check (for Sealos K8s liveness/readiness probes)
  if (method === 'GET' && pathname === '/api/health') {
    const members = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'member'").get().c;
    return sendJson(res, 200, { status: 'ok', service: 'wt-wantie-app', members });
  }

  // 2. Public Overview (Store status + Equipment racks + Plans + Current Member)
  if (method === 'GET' && pathname === '/api/overview') {
    const store = db.prepare('SELECT * FROM store_status WHERE id = 1').get();
    const zones = db.prepare('SELECT * FROM equipment_zones ORDER BY sort_order ASC').all();
    const plans = db.prepare('SELECT * FROM plans ORDER BY sort_order ASC').all();
    const user = getEffectiveUser(req);
    const isDemoGuest = !getAuthUser(req);

    const classes = db.prepare('SELECT * FROM classes ORDER BY day_offset ASC, time_range ASC').all();
    const userBookings = user
      ? db.prepare('SELECT class_id, status FROM bookings WHERE user_id = ?').all(user.id)
      : [];
    const bookingMap = new Map(userBookings.map((b) => [b.class_id, b.status]));

    const enrichedClasses = classes.map((c) => ({
      id: c.id,
      dayOffset: c.day_offset,
      dayLabel: c.day_label,
      timeRange: c.time_range,
      title: c.title,
      category: c.category,
      coach: c.coach,
      room: c.room,
      capacity: c.capacity,
      bookedCount: c.booked_count,
      checkedInCount: c.checked_in_count,
      leftCount: Math.max(0, c.capacity - c.booked_count),
      myStatus: bookingMap.get(c.id) || null,
    }));

    return sendJson(res, 200, {
      store: {
        name: store.name,
        address: store.address,
        currentPeople: store.current_people,
        maxCapacity: store.max_capacity,
        crowdLevel: crowdLabel(store.current_people, store.max_capacity),
        updatedAt: store.updated_at,
      },
      zones: zones.map((z) => ({
        key: z.muscle_key,
        labelZh: z.label_zh,
        title: z.title,
        rackName: z.rack_name,
        freeCount: z.free_count,
        totalCount: z.total_count,
        presetMoves: z.preset_moves,
      })),
      classes: enrichedClasses,
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        tag: p.tag,
        name: p.name,
        price: p.price,
        unit: p.unit,
        description: p.description,
        featured: Boolean(p.featured),
      })),
      user: sanitizeUser(user),
      isDemoGuest,
    });
  }

  // 3. Auth: Login (Member or Admin)
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const phone = String(body.phone || '').trim();
    const password = String(body.password || '');
    if (!phone || !password) {
      return sendJson(res, 400, { error: '请输入账号/手机号与密码' });
    }
    const row = db.prepare('SELECT * FROM users WHERE phone = ? OR member_no = ?').get(phone, phone.toUpperCase());
    if (!row || !verifyPassword(password, row.password_hash)) {
      return sendJson(res, 401, { error: '账号或密码不正确' });
    }
    const token = signToken({ uid: row.id, role: row.role });
    return sendJson(res, 200, { token, user: sanitizeUser(row) });
  }

  // 4. Auth: Quick Member Register
  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJsonBody(req);
    const phone = String(body.phone || '').trim();
    const name = String(body.name || '').trim();
    const password = String(body.password || '');
    if (!/^1\d{10}$/.test(phone)) {
      return sendJson(res, 400, { error: '请输入正确的 11 位手机号' });
    }
    if (name.length < 1 || name.length > 20) {
      return sendJson(res, 400, { error: '请输入 1–20 字的称呼' });
    }
    if (password.length < 6) {
      return sendJson(res, 400, { error: '密码至少需要 6 位' });
    }
    const exists = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
    if (exists) {
      return sendJson(res, 409, { error: '该手机号已注册，请直接登录' });
    }
    const nextNum = 440 + db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    const memberNo = `WT-${String(nextNum).padStart(4, '0')}`;
    const info = db.prepare(`
      INSERT INTO users (member_no, phone, name, password_hash, role, plan_name, days_left, pt_sessions, weekly_volume, streak_days, rank_percent, bench_kg, squat_kg, deadlift_kg)
      VALUES (?, ?, ?, ?, 'member', '体验会员（待开卡）', 1, 0, 0, 1, 50, 60.0, 80.0, 100.0)
    `).run(memberNo, phone, name, hashPassword(password));
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    const token = signToken({ uid: user.id, role: user.role });
    return sendJson(res, 201, { token, user: sanitizeUser(user) });
  }

  // 5. Dynamic 60s Entry Pass Code
  if (method === 'GET' && pathname === '/api/pass/qr') {
    const user = getEffectiveUser(req);
    if (!user) return sendJson(res, 401, { error: '未登录' });
    const pass = generateDynamicPass(user.member_no);
    return sendJson(res, 200, {
      memberNo: user.member_no,
      name: user.name,
      planName: user.plan_name,
      daysLeft: user.days_left,
      code: pass.code,
      remainingSec: pass.remainingSec,
    });
  }

  // 6. Book / Cancel / Waitlist Class (Atomic SQLite transaction prevents overselling)
  const bookMatch = pathname.match(/^\/api\/classes\/(\d+)\/toggle-book$/);
  if (method === 'POST' && bookMatch) {
    const classId = Number(bookMatch[1]);
    const user = getEffectiveUser(req);
    if (!user) return sendJson(res, 401, { error: '请先登录' });

    try {
      db.exec('BEGIN IMMEDIATE');
      const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
      if (!cls) {
        db.exec('ROLLBACK');
        return sendJson(res, 404, { error: '课程不存在' });
      }
      const existing = db.prepare('SELECT * FROM bookings WHERE user_id = ? AND class_id = ?').get(user.id, classId);

      let action = '';
      if (existing) {
        db.prepare('DELETE FROM bookings WHERE id = ?').run(existing.id);
        if (existing.status === 'booked') {
          db.prepare('UPDATE classes SET booked_count = MAX(0, booked_count - 1) WHERE id = ?').run(classId);
        }
        action = existing.status === 'waitlist' ? 'unwaitlisted' : 'cancelled';
      } else if (cls.booked_count >= cls.capacity) {
        db.prepare("INSERT INTO bookings (user_id, class_id, status) VALUES (?, ?, 'waitlist')").run(user.id, classId);
        action = 'waitlisted';
      } else {
        db.prepare("INSERT INTO bookings (user_id, class_id, status) VALUES (?, ?, 'booked')").run(user.id, classId);
        db.prepare('UPDATE classes SET booked_count = booked_count + 1 WHERE id = ?').run(classId);
        action = 'booked';
      }
      db.exec('COMMIT');
      return sendJson(res, 200, { ok: true, action });
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      return sendJson(res, 500, { error: '预约操作失败，请重试' });
    }
  }

  // 7. Update Member SBD PR
  if (method === 'POST' && pathname === '/api/pr') {
    const user = getEffectiveUser(req);
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const body = await readJsonBody(req);
    const liftMap = { bench: 'bench_kg', squat: 'squat_kg', deadlift: 'deadlift_kg' };
    const col = liftMap[body.lift];
    if (!col) return sendJson(res, 400, { error: '无效的动作类型' });

    let nextVal;
    if (typeof body.value === 'number' && body.value > 0 && body.value <= 500) {
      nextVal = Math.round(body.value * 2) / 2;
    } else {
      const delta = Number(body.delta ?? 2.5);
      nextVal = Math.min(500, Math.max(20, Math.round((user[col] + delta) * 2) / 2));
    }
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(nextVal, user.id);
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    return sendJson(res, 200, { ok: true, user: sanitizeUser(updated) });
  }

  // 8. Submit Trial / Membership Interest Lead (from H5 or Official Website)
  if (method === 'POST' && pathname === '/api/leads') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const planInterest = String(body.planInterest || '单日体验通行 ¥39').trim();
    const source = String(body.source || 'h5').trim();
    const note = String(body.note || '').trim().slice(0, 200);
    if (!name || !phone) {
      return sendJson(res, 400, { error: '请填写您的称呼和手机号' });
    }
    const info = db.prepare(`
      INSERT INTO leads (name, phone, plan_interest, source, note)
      VALUES (?, ?, ?, ?, ?)
    `).run(name.slice(0, 30), phone.slice(0, 20), planInterest.slice(0, 60), source.slice(0, 20), note);
    return sendJson(res, 201, { ok: true, id: info.lastInsertRowid });
  }

  // ==================== ADMIN ENDPOINTS ====================
  if (pathname.startsWith('/api/admin/')) {
    const admin = getAuthUser(req);
    if (!admin || admin.role !== 'admin') {
      return sendJson(res, 403, { error: '需要店长权限登录' });
    }

    if (method === 'GET' && pathname === '/api/admin/dashboard') {
      const store = db.prepare('SELECT * FROM store_status WHERE id = 1').get();
      const zones = db.prepare('SELECT * FROM equipment_zones ORDER BY sort_order ASC').all();
      const members = db.prepare("SELECT * FROM users WHERE role = 'member' ORDER BY id DESC").all().map(sanitizeUser);
      const classes = db.prepare('SELECT * FROM classes ORDER BY day_offset ASC, time_range ASC').all();
      const leads = db.prepare('SELECT * FROM leads ORDER BY id DESC LIMIT 50').all();
      return sendJson(res, 200, { store, zones, members, classes, leads });
    }

    if (method === 'POST' && pathname === '/api/admin/store') {
      const body = await readJsonBody(req);
      const currentPeople = Math.max(0, Math.min(200, Number(body.currentPeople ?? 18)));
      const maxCapacity = Math.max(10, Math.min(300, Number(body.maxCapacity ?? 60)));
      const name = String(body.name || 'WT·顽铁 静安旗舰').trim().slice(0, 40);
      db.prepare(`
        UPDATE store_status SET name = ?, current_people = ?, max_capacity = ?, updated_at = datetime('now', '+8 hours') WHERE id = 1
      `).run(name, currentPeople, maxCapacity);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/admin/zones') {
      const body = await readJsonBody(req);
      const key = String(body.key || '');
      const freeCount = Math.max(0, Number(body.freeCount ?? 0));
      const zone = db.prepare('SELECT * FROM equipment_zones WHERE muscle_key = ?').get(key);
      if (!zone) return sendJson(res, 404, { error: '器械区不存在' });
      const clamped = Math.min(zone.total_count, freeCount);
      db.prepare('UPDATE equipment_zones SET free_count = ? WHERE muscle_key = ?').run(clamped, key);
      return sendJson(res, 200, { ok: true, freeCount: clamped });
    }

    if (method === 'POST' && pathname === '/api/admin/members') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const phone = String(body.phone || '').trim();
      const planName = String(body.planName || '顽铁月度畅练卡').trim();
      const daysLeft = Math.max(0, Number(body.daysLeft ?? 30));
      const ptSessions = Math.max(0, Number(body.ptSessions ?? 0));
      const password = String(body.password || '123456');
      if (!name || !phone) return sendJson(res, 400, { error: '请填写会员姓名和手机号' });
      const exists = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
      if (exists) return sendJson(res, 409, { error: '该手机号已存在' });
      const nextNum = 440 + db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
      const memberNo = `WT-${String(nextNum).padStart(4, '0')}`;
      db.prepare(`
        INSERT INTO users (member_no, phone, name, password_hash, role, plan_name, days_left, pt_sessions, weekly_volume, streak_days, rank_percent, bench_kg, squat_kg, deadlift_kg)
        VALUES (?, ?, ?, ?, 'member', ?, ?, ?, 0, 1, 50, 60, 80, 100)
      `).run(memberNo, phone, name, hashPassword(password), planName, daysLeft, ptSessions);
      return sendJson(res, 201, { ok: true, memberNo });
    }

    const memberPatch = pathname.match(/^\/api\/admin\/members\/(\d+)\/topup$/);
    if (method === 'POST' && memberPatch) {
      const id = Number(memberPatch[1]);
      const body = await readJsonBody(req);
      const addDays = Number(body.addDays || 0);
      const addPt = Number(body.addPt || 0);
      db.prepare('UPDATE users SET days_left = MAX(0, days_left + ?), pt_sessions = MAX(0, pt_sessions + ?) WHERE id = ? AND role = ?')
        .run(addDays, addPt, id, 'member');
      return sendJson(res, 200, { ok: true });
    }

    const classCheckin = pathname.match(/^\/api\/admin\/classes\/(\d+)\/checkin$/);
    if (method === 'POST' && classCheckin) {
      const id = Number(classCheckin[1]);
      db.prepare('UPDATE classes SET checked_in_count = MIN(booked_count, checked_in_count + 1) WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/admin/classes') {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim();
      const timeRange = String(body.timeRange || '19:00–19:50').trim();
      const coach = String(body.coach || '陈野 · 力量主教练').trim();
      const room = String(body.room || '自由铁区 A').trim();
      const category = ['group', 'pt', 'rehab'].includes(body.category) ? body.category : 'group';
      const dayOffset = Number(body.dayOffset) === 1 ? 1 : 0;
      const dayLabel = dayOffset === 1 ? '明天' : '今天';
      const capacity = Math.max(1, Math.min(30, Number(body.capacity || 8)));
      if (!title) return sendJson(res, 400, { error: '请填写课程名称' });
      db.prepare(`
        INSERT INTO classes (day_offset, day_label, time_range, title, category, coach, room, capacity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(dayOffset, dayLabel, timeRange, title, category, coach, room, capacity);
      return sendJson(res, 201, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/admin/verify-pass') {
      const body = await readJsonBody(req);
      const memberNo = String(body.memberNo || '').trim().toUpperCase();
      const code = String(body.code || '').trim().toUpperCase();
      const member = db.prepare("SELECT * FROM users WHERE member_no = ? AND role = 'member'").get(memberNo);
      if (!member) return sendJson(res, 404, { valid: false, message: '未找到该会员编号' });
      const valid = verifyDynamicPass(member.member_no, code);
      if (valid) {
        db.prepare('UPDATE store_status SET current_people = MIN(max_capacity, current_people + 1) WHERE id = 1').run();
      }
      return sendJson(res, 200, {
        valid,
        memberName: member.name,
        daysLeft: member.days_left,
        message: valid ? `核销通过：${member.name}（剩余 ${member.days_left} 天）已放行` : '动态码已过期或无效，请让会员刷新二维码',
      });
    }

    const leadStatus = pathname.match(/^\/api\/admin\/leads\/(\d+)\/status$/);
    if (method === 'POST' && leadStatus) {
      const id = Number(leadStatus[1]);
      const body = await readJsonBody(req);
      const status = ['new', 'contacted', 'converted'].includes(body.status) ? body.status : 'contacted';
      db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(status, id);
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: 'Admin endpoint not found' });
  }

  return sendJson(res, 404, { error: 'API endpoint not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname.startsWith('/api/')) {
      return await handleApi(req, res, urlObj);
    }

    // Friendly page routes
    if (pathname === '/' || pathname === '/app') {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (pathname === '/site' || pathname === '/website') {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'site.html'));
    }
    if (pathname === '/admin') {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    }

    // Static assets inside /public
    const target = path.join(PUBLIC_DIR, pathname.replace(/^\/+/, ''));
    return serveStaticFile(res, target);
  } catch (err) {
    if (err.message === 'INVALID_JSON') return sendJson(res, 400, { error: '请求体不是有效 JSON' });
    if (err.message === 'PAYLOAD_TOO_LARGE') return sendJson(res, 413, { error: '请求数据过大' });
    console.error('[WT-SERVER-ERROR]', err);
    return sendJson(res, 500, { error: '服务器内部错误' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`WT·顽铁 服务已启动：http://${HOST}:${PORT}`);
  console.log(`  - 手机 H5 会员端：http://localhost:${PORT}/`);
  console.log(`  - 品牌官网：      http://localhost:${PORT}/site`);
  console.log(`  - 店长管理后台：  http://localhost:${PORT}/admin`);
});
