const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { db, DB_PATH, sanitizeUser, getBeijingDateStr, runDailyMembershipTick } = require('./db');
const {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  generateDynamicPass,
  verifyDynamicPass,
} = require('./auth');
const { handleCoffeeRequest } = require('./coffee/router');
const { COFFEE_DB_PATH } = require('./coffee/db');
const wxpay = require('./coffee/wxpay');

const COFFEE_HOSTS = new Set(
  String(process.env.COFFEE_HOSTS || process.env.COFFEE_HOST || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
);

function isCoffeeHost(req) {
  if (!COFFEE_HOSTS.size) return false;
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, '');
  return COFFEE_HOSTS.has(rawHost);
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const UPLOADS_DIR = path.join(path.dirname(DB_PATH), 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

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

// Lightweight daily-tick memoizer so we only run DB update once per Beijing calendar day
let lastCheckedDay = '';
function ensureDailyTick() {
  const today = getBeijingDateStr();
  if (lastCheckedDay !== today) {
    runDailyMembershipTick();
    lastCheckedDay = today;
  }
}
ensureDailyTick();

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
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

function getWxCloudOpenId(req) {
  const raw = String(req.headers['x-wx-openid'] || '').trim();
  return raw.length >= 8 ? raw : '';
}

function getMiniClientKey(req) {
  const raw = String(req.headers['x-wt-client-id'] || '').trim();
  return /^wtc_[a-zA-Z0-9_-]{12,64}$/.test(raw) ? `client:${raw}` : '';
}

function getRequestIdentityKey(req) {
  return getWxCloudOpenId(req) || getMiniClientKey(req);
}

async function resolveGymWechatKey(req, body = null) {
  const cloudOpenid = getWxCloudOpenId(req);
  if (cloudOpenid) return cloudOpenid;
  const code = body && body.code ? String(body.code).trim() : '';
  const cfg = wxpay.getConfig();
  if (code && cfg.miniAppId && cfg.miniAppSecret) {
    try {
      const session = await wxpay.exchangeMiniProgramCode(code);
      if (session && session.openid) return session.openid;
    } catch (err) {
      console.warn('[GYM-MINI-SESSION-FALLBACK]', err.message);
    }
  }
  return getMiniClientKey(req);
}

function isStrictAuth(req, urlObj) {
  if (String(req.headers['x-strict-auth'] || '') === '1') return true;
  if (urlObj && urlObj.searchParams.get('strictAuth') === '1') return true;
  return Boolean(getRequestIdentityKey(req));
}

function getAuthUser(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const payload = verifyToken(match[1]);
  if (!payload || !payload.uid) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(payload.uid) || null;
}

function getBoundWechatUser(req, explicitOpenid = '') {
  const openid = explicitOpenid || getRequestIdentityKey(req);
  if (!openid) return null;
  return db.prepare('SELECT * FROM users WHERE wx_openid = ?').get(openid) || null;
}

function getEffectiveUser(req, strict = false) {
  const authed = getAuthUser(req);
  if (authed) return authed;
  const bound = getBoundWechatUser(req);
  if (bound) return bound;
  if (strict) return null;
  return db.prepare("SELECT * FROM users WHERE phone = '13800138000'").get();
}

function crowdLabel(current, max) {
  const ratio = current / Math.max(1, max);
  if (ratio < 0.45) return '宽松';
  if (ratio < 0.75) return '适中';
  return '高峰';
}

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function nextMemberNo() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  for (let n = 440 + count; n < 9999; n++) {
    const candidate = `WT-${String(n).padStart(4, '0')}`;
    if (!db.prepare('SELECT id FROM users WHERE member_no = ?').get(candidate)) {
      return candidate;
    }
  }
  return `WT-${Date.now().toString().slice(-5)}`;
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
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': cacheControl });
  fs.createReadStream(safePath).pipe(res);
}

async function handleApi(req, res, urlObj) {
  const method = req.method;
  const pathname = urlObj.pathname;

  ensureDailyTick();

  // 1. Health Check
  if (method === 'GET' && pathname === '/api/health') {
    const members = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'member'").get().c;
    const store = db.prepare('SELECT last_tick_date FROM store_status WHERE id = 1').get();
    return sendJson(res, 200, {
      status: 'ok',
      service: 'wt-wantie-app',
      version: '3.0',
      members,
      lastTickDate: store?.last_tick_date || '',
    });
  }

  // 2. Public Overview (H5 + Website + MiniProgram strictAuth)
  if (method === 'GET' && pathname === '/api/overview') {
    const strict = isStrictAuth(req, urlObj);
    const store = db.prepare('SELECT * FROM store_status WHERE id = 1').get();
    const zones = db.prepare('SELECT * FROM equipment_zones ORDER BY sort_order ASC').all();
    const plans = db.prepare('SELECT * FROM plans WHERE enabled = 1 ORDER BY sort_order ASC, id ASC').all();
    const coaches = db.prepare('SELECT id, name, title, specialty FROM coaches WHERE active = 1 ORDER BY id ASC').all();
    const authedUser = getAuthUser(req) || getBoundWechatUser(req);
    const user = strict ? authedUser : (authedUser || db.prepare("SELECT * FROM users WHERE phone = '13800138000'").get());
    const isDemoGuest = !authedUser;
    const gymBound = Boolean(authedUser);
    const gymRole = authedUser ? (authedUser.role || 'member') : 'guest';

    const classes = db.prepare('SELECT * FROM classes ORDER BY day_offset ASC, time_range ASC').all();
    const userBookings = user
      ? db.prepare('SELECT class_id, status FROM bookings WHERE user_id = ?').all(user.id)
      : [];
    const bookingMap = new Map(userBookings.map((b) => [b.class_id, b.status]));

    const waitlistStmt = db.prepare("SELECT COUNT(*) AS c FROM bookings WHERE class_id = ? AND status = 'waitlist'");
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
      waitlistCount: waitlistStmt.get(c.id).c,
      leftCount: Math.max(0, c.capacity - c.booked_count),
      myStatus: bookingMap.get(c.id) || null,
    }));

    const myPtLogs = user
      ? db.prepare('SELECT id, coach_name AS coachName, sessions_delta AS delta, remaining_after AS remainingAfter, note, created_at AS createdAt FROM pt_logs WHERE user_id = ? ORDER BY id DESC LIMIT 12').all(user.id)
      : [];
    const myMetrics = user
      ? db.prepare('SELECT id, weight_kg AS weightKg, body_fat_pct AS bodyFatPct, muscle_kg AS muscleKg, note, measured_at AS measuredAt FROM body_metrics WHERE user_id = ? ORDER BY measured_at DESC, id DESC LIMIT 8').all(user.id)
      : [];
    const myWorkouts = user
      ? db.prepare('SELECT id, muscle_key AS muscleKey, exercise, weight_kg AS weightKg, reps, sets, volume_kg AS volumeKg, created_at AS createdAt FROM workout_logs WHERE user_id = ? ORDER BY id DESC LIMIT 8').all(user.id)
      : [];
    const myCheckins = user
      ? db.prepare('SELECT id, method, created_at AS createdAt FROM checkins WHERE user_id = ? OR member_no = ? ORDER BY id DESC LIMIT 8').all(user.id, user.member_no)
      : [];

    return sendJson(res, 200, {
      store: {
        name: store.name,
        address: store.address,
        hours: store.hours,
        notice: store.notice,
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
        imageUrl: z.image_url || '/assets/wt-hero-barbell.jpg',
        description: z.description || '',
        freeCount: z.free_count,
        totalCount: z.total_count,
        presetMoves: z.preset_moves,
      })),
      coaches,
      classes: enrichedClasses,
      plans: plans.map((p) => ({
        id: p.id,
        code: p.code,
        tag: p.tag,
        name: p.name,
        price: p.price,
        unit: p.unit,
        cardType: p.card_type || 'time',
        daysGrant: p.days_grant,
        timesGrant: Number(p.times_grant || 0),
        ptGrant: p.pt_grant,
        description: p.description,
        featured: Boolean(p.featured),
      })),
      user: sanitizeUser(user),
      myPtLogs,
      myMetrics,
      myWorkouts,
      myCheckins,
      isDemoGuest,
      gymBound,
      gymRole,
    });
  }

  // 2b. MiniProgram Silent Gym Identity Check (by Bearer Token, CloudRun x-wx-openid, jscode2session, or x-wt-client-id)
  if (method === 'POST' && pathname === '/api/miniprogram/session') {
    const body = await readJsonBody(req);
    const authed = getAuthUser(req);
    if (authed) {
      return sendJson(res, 200, {
        ok: true,
        bound: true,
        role: authed.role || 'member',
        user: sanitizeUser(authed),
      });
    }
    const wxKey = await resolveGymWechatKey(req, body);
    const bound = getBoundWechatUser(req, wxKey);
    if (bound) {
      const token = signToken({ uid: bound.id, role: bound.role });
      return sendJson(res, 200, {
        ok: true,
        bound: true,
        role: bound.role || 'member',
        token,
        user: sanitizeUser(bound),
      });
    }
    return sendJson(res, 200, {
      ok: true,
      bound: false,
      role: 'guest',
      user: null,
    });
  }

  // 2c. MiniProgram Unbind WeChat from Gym Account (for switching role/account)
  if (method === 'POST' && pathname === '/api/miniprogram/unbind') {
    const body = await readJsonBody(req);
    const openid = await resolveGymWechatKey(req, body);
    const authed = getAuthUser(req);
    if (openid) {
      db.prepare('UPDATE users SET wx_openid = NULL WHERE wx_openid = ?').run(openid);
    }
    if (authed) {
      db.prepare('UPDATE users SET wx_openid = NULL WHERE id = ?').run(authed.id);
    }
    return sendJson(res, 200, { ok: true, bound: false });
  }

  // 3. Auth Login
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const phone = String(body.phone || '').trim();
    const password = String(body.password || '');
    if (!phone || !password) return sendJson(res, 400, { error: '请输入账号/手机号与密码' });
    let row = db.prepare('SELECT * FROM users WHERE phone = ? OR member_no = ?').get(phone, phone.toUpperCase());
    if (!row || !verifyPassword(password, row.password_hash)) {
      return sendJson(res, 401, { error: '账号或密码不正确' });
    }
    const openid = await resolveGymWechatKey(req, body);
    if (openid && body.bindWechat !== false) {
      db.prepare('UPDATE users SET wx_openid = NULL WHERE wx_openid = ? AND id != ?').run(openid, row.id);
      db.prepare('UPDATE users SET wx_openid = ? WHERE id = ?').run(openid, row.id);
      row = db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
    }
    const token = signToken({ uid: row.id, role: row.role });
    return sendJson(res, 200, { token, user: sanitizeUser(row) });
  }

  // 4. Member Register
  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJsonBody(req);
    const phone = String(body.phone || '').trim();
    const name = String(body.name || '').trim();
    const password = String(body.password || '');
    if (!/^1\d{10}$/.test(phone)) return sendJson(res, 400, { error: '请输入正确的 11 位手机号' });
    if (name.length < 1 || name.length > 20) return sendJson(res, 400, { error: '请输入 1–20 字的称呼' });
    if (password.length < 6) return sendJson(res, 400, { error: '密码至少需要 6 位' });
    if (db.prepare('SELECT id FROM users WHERE phone = ?').get(phone)) {
      return sendJson(res, 409, { error: '该手机号已注册，请直接登录' });
    }
    const openid = await resolveGymWechatKey(req, body);
    if (openid) {
      db.prepare('UPDATE users SET wx_openid = NULL WHERE wx_openid = ?').run(openid);
    }
    const memberNo = nextMemberNo();
    const info = db.prepare(`
      INSERT INTO users (member_no, phone, name, password_hash, role, status, plan_name, days_left, pt_sessions, weekly_volume, streak_days, rank_percent, bench_kg, squat_kg, deadlift_kg, wx_openid)
      VALUES (?, ?, ?, ?, 'member', 'active', '体验会员（待开卡）', 1, 0, 0, 1, 50, 60.0, 80.0, 100.0, ?)
    `).run(memberNo, phone, name, hashPassword(password), openid || null);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    const token = signToken({ uid: user.id, role: user.role });
    return sendJson(res, 201, { token, user: sanitizeUser(user) });
  }

  // 4b. Member Self-Service Password Update
  if (method === 'POST' && pathname === '/api/auth/password') {
    const user = getAuthUser(req);
    if (!user) return sendJson(res, 401, { error: '请先登录您的个人账号后再修改密码' });
    const body = await readJsonBody(req);
    const oldPassword = String(body.oldPassword || '');
    const newPassword = String(body.newPassword || '');
    if (!verifyPassword(oldPassword, user.password_hash)) {
      return sendJson(res, 400, { error: '原密码不正确' });
    }
    if (newPassword.length < 6) {
      return sendJson(res, 400, { error: '新密码至少 6 位' });
    }
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), user.id);
    return sendJson(res, 200, { ok: true });
  }

  // 5. Dynamic 60s QR Pass
  if (method === 'GET' && pathname === '/api/pass/qr') {
    const user = getEffectiveUser(req, isStrictAuth(req, urlObj));
    if (!user) return sendJson(res, 401, { error: '尚未绑定 WT·顽铁 铁馆会籍，请先登录绑定' });
    if (user.status === 'paused') return sendJson(res, 403, { error: '您的会籍当前已停卡，请联系门店恢复后通行' });
    const isTimesCard = (user.card_type || 'time') === 'times';
    if (user.role !== 'admin') {
      if (isTimesCard && Number(user.remaining_times || 0) <= 0) {
        return sendJson(res, 403, { error: '您的次卡剩余 0 次，请续充后再扫码入场' });
      }
      if (!isTimesCard && Number(user.days_left || 0) <= 0) {
        return sendJson(res, 403, { error: '您的会籍剩余 0 天，请续卡后再刷码入馆' });
      }
    }
    const pass = generateDynamicPass(user.member_no);
    return sendJson(res, 200, {
      memberNo: user.member_no,
      name: user.name,
      planName: user.plan_name,
      cardType: user.card_type || 'time',
      daysLeft: user.days_left,
      remainingTimes: Number(user.remaining_times || 0),
      status: user.status,
      code: pass.code,
      remainingSec: pass.remainingSec,
    });
  }

  // 6. Toggle Class Booking (Atomic Anti-Oversell + Waitlist FIFO Auto-Promotion)
  const bookMatch = pathname.match(/^\/api\/classes\/(\d+)\/toggle-book$/);
  if (method === 'POST' && bookMatch) {
    const classId = Number(bookMatch[1]);
    const user = getEffectiveUser(req, isStrictAuth(req, urlObj));
    if (!user) return sendJson(res, 401, { error: '请先登录或绑定铁馆会籍后再约课' });
    if (user.status === 'paused') return sendJson(res, 400, { error: '当前处于停卡状态，请联系店长恢复后再约课' });
    const isTimesCard = (user.card_type || 'time') === 'times';
    if (user.role !== 'admin') {
      if (isTimesCard && Number(user.remaining_times || 0) <= 0) {
        return sendJson(res, 400, { error: '当前次卡剩余 0 次，请续充后再约课' });
      }
      if (!isTimesCard && user.days_left <= 0) {
        return sendJson(res, 400, { error: '当前会籍已到期（0天），请续卡后再约课' });
      }
    }

    try {
      db.exec('BEGIN IMMEDIATE');
      const cls = db.prepare('SELECT * FROM classes WHERE id = ?').get(classId);
      if (!cls) {
        db.exec('ROLLBACK');
        return sendJson(res, 404, { error: '课程不存在' });
      }
      const existing = db.prepare('SELECT * FROM bookings WHERE user_id = ? AND class_id = ?').get(user.id, classId);

      let action = '';
      let promotedName = null;
      if (existing) {
        if (existing.status === 'checked_in') {
          db.exec('ROLLBACK');
          return sendJson(res, 400, { error: '该课程已完成签到核销，无法取消' });
        }
        db.prepare('DELETE FROM bookings WHERE id = ?').run(existing.id);
        if (existing.status === 'booked') {
          // Promote earliest waitlisted member if any
          const nextWait = db.prepare(`
            SELECT b.id, u.name FROM bookings b JOIN users u ON u.id = b.user_id
            WHERE b.class_id = ? AND b.status = 'waitlist'
            ORDER BY b.id ASC LIMIT 1
          `).get(classId);
          if (nextWait) {
            db.prepare("UPDATE bookings SET status = 'booked' WHERE id = ?").run(nextWait.id);
            promotedName = nextWait.name;
          } else {
            db.prepare('UPDATE classes SET booked_count = MAX(0, booked_count - 1) WHERE id = ?').run(classId);
          }
          action = 'cancelled';
        } else {
          action = 'unwaitlisted';
        }
      } else if (cls.booked_count >= cls.capacity) {
        db.prepare("INSERT INTO bookings (user_id, class_id, status) VALUES (?, ?, 'waitlist')").run(user.id, classId);
        action = 'waitlisted';
      } else {
        db.prepare("INSERT INTO bookings (user_id, class_id, status) VALUES (?, ?, 'booked')").run(user.id, classId);
        db.prepare('UPDATE classes SET booked_count = booked_count + 1 WHERE id = ?').run(classId);
        action = 'booked';
      }
      db.exec('COMMIT');
      return sendJson(res, 200, { ok: true, action, promotedName });
    } catch {
      try { db.exec('ROLLBACK'); } catch {}
      return sendJson(res, 500, { error: '预约操作失败，请重试' });
    }
  }

  // 7. Member SBD PR Update
  if (method === 'POST' && pathname === '/api/pr') {
    const user = getEffectiveUser(req, isStrictAuth(req, urlObj));
    if (!user) return sendJson(res, 401, { error: '请先登录绑定铁馆会籍后再更新 PR' });
    const body = await readJsonBody(req);
    const col = { bench: 'bench_kg', squat: 'squat_kg', deadlift: 'deadlift_kg' }[body.lift];
    if (!col) return sendJson(res, 400, { error: '无效动作' });
    let nextVal;
    if (typeof body.value === 'number' && !Number.isNaN(body.value) && body.value >= 20 && body.value <= 500) {
      nextVal = Math.round(body.value * 2) / 2;
    } else {
      const delta = Number(body.delta ?? 2.5);
      nextVal = Math.min(500, Math.max(20, Math.round((user[col] + delta) * 2) / 2));
    }
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(nextVal, user.id);
    return sendJson(res, 200, { ok: true, user: sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) });
  }

  // 7b. Member Workout Volume Check-in Log
  if (method === 'POST' && pathname === '/api/workouts') {
    const user = getEffectiveUser(req, isStrictAuth(req, urlObj));
    if (!user) return sendJson(res, 401, { error: '请先登录绑定铁馆会籍后再提交训练打卡' });
    const body = await readJsonBody(req);
    const muscleKey = ['chest', 'lats', 'quads', 'shoulders', 'core'].includes(body.muscleKey) ? body.muscleKey : 'chest';
    const exercise = String(body.exercise || '').trim().slice(0, 40);
    const weightKg = Number(body.weightKg || 0);
    const reps = Math.max(1, Math.min(200, Math.round(Number(body.reps || 0))));
    const sets = Math.max(1, Math.min(30, Math.round(Number(body.sets || 0))));
    if (!exercise || weightKg <= 0 || weightKg > 600) {
      return sendJson(res, 400, { error: '请填写动作名称及有效重量（1–600 kg）' });
    }
    const volumeKg = Math.round(weightKg * reps * sets);
    const today = getBeijingDateStr();
    const hadToday = db.prepare(`
      SELECT COUNT(*) AS c FROM workout_logs
      WHERE user_id = ? AND substr(created_at, 1, 10) = ?
    `).get(user.id, today).c > 0;

    db.prepare(`
      INSERT INTO workout_logs (user_id, muscle_key, exercise, weight_kg, reps, sets, volume_kg)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(user.id, muscleKey, exercise, weightKg, reps, sets, volumeKg);

    db.prepare(`
      UPDATE users
      SET weekly_volume = weekly_volume + ?,
          streak_days = streak_days + ?
      WHERE id = ?
    `).run(volumeKg, hadToday ? 0 : 1, user.id);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    return sendJson(res, 201, { ok: true, volumeKg, user: sanitizeUser(updated) });
  }

  // 8. Submit Trial Lead
  if (method === 'POST' && pathname === '/api/leads') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const planInterest = String(body.planInterest || '单日体验通行 ¥39').trim();
    const source = String(body.source || 'h5').trim();
    const note = String(body.note || '').trim().slice(0, 200);
    if (!name || !phone) return sendJson(res, 400, { error: '请填写您的称呼和手机号' });
    const info = db.prepare(`
      INSERT INTO leads (name, phone, plan_interest, source, note) VALUES (?, ?, ?, ?, ?)
    `).run(name.slice(0, 30), phone.slice(0, 20), planInterest.slice(0, 60), source.slice(0, 20), note);
    return sendJson(res, 201, { ok: true, id: info.lastInsertRowid });
  }

  // ==================== ADMIN MANAGEMENT SYSTEM APIs ====================
  if (pathname.startsWith('/api/admin/')) {
    const admin = getAuthUser(req);
    if (!admin || admin.role !== 'admin') {
      return sendJson(res, 403, { error: '需要店长权限登录' });
    }

    // Full Admin Bootstrap Payload
    if (method === 'GET' && pathname === '/api/admin/dashboard') {
      const store = db.prepare('SELECT * FROM store_status WHERE id = 1').get();
      const zones = db.prepare('SELECT * FROM equipment_zones ORDER BY sort_order ASC').all();
      const members = db.prepare("SELECT * FROM users WHERE role = 'member' ORDER BY id DESC").all().map(sanitizeUser);
      const coaches = db.prepare('SELECT * FROM coaches ORDER BY id ASC').all();
      const plans = db.prepare('SELECT * FROM plans ORDER BY sort_order ASC, id ASC').all();
      const classes = db.prepare('SELECT * FROM classes ORDER BY day_offset ASC, time_range ASC').all();
      const leads = db.prepare('SELECT * FROM leads ORDER BY id DESC LIMIT 100').all();
      const transactions = db.prepare('SELECT * FROM transactions ORDER BY id DESC LIMIT 120').all();
      const checkins = db.prepare('SELECT * FROM checkins ORDER BY id DESC LIMIT 80').all();
      const ptLogs = db.prepare('SELECT * FROM pt_logs ORDER BY id DESC LIMIT 60').all();

      const rosterStmt = db.prepare(`
        SELECT b.id AS bookingId, b.status, u.id AS userId, u.name, u.member_no AS memberNo, u.phone
        FROM bookings b JOIN users u ON u.id = b.user_id
        WHERE b.class_id = ?
        ORDER BY CASE b.status WHEN 'checked_in' THEN 0 WHEN 'booked' THEN 1 ELSE 2 END, b.id ASC
      `);
      const classesWithRoster = classes.map((c) => {
        const roster = rosterStmt.all(c.id);
        return {
          ...c,
          roster,
          waitlistCount: roster.filter((r) => r.status === 'waitlist').length,
        };
      });

      const monthRevenue = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
        WHERE substr(created_at, 1, 7) = substr(datetime('now', '+8 hours'), 1, 7)
      `).get().total;
      const todayRevenue = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS total FROM transactions
        WHERE substr(created_at, 1, 10) = substr(datetime('now', '+8 hours'), 1, 10)
      `).get().total;
      const totalRevenue = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM transactions').get().total;
      const todayCheckins = db.prepare(`
        SELECT COUNT(*) AS c FROM checkins
        WHERE substr(created_at, 1, 10) = substr(datetime('now', '+8 hours'), 1, 10)
      `).get().c;
      const todayPtDeducted = db.prepare(`
        SELECT COUNT(*) AS c FROM pt_logs
        WHERE substr(created_at, 1, 10) = substr(datetime('now', '+8 hours'), 1, 10)
      `).get().c;

      const payBreakdown = db.prepare(`
        SELECT pay_method AS method, COALESCE(SUM(amount), 0) AS total, COUNT(*) AS count
        FROM transactions
        GROUP BY pay_method
        ORDER BY total DESC
      `).all();

      const trend = [];
      for (let i = 6; i >= 0; i--) {
        const dayRow = db.prepare(`
          SELECT substr(datetime('now', '+8 hours', ?), 6, 5) AS label,
                 COUNT(*) AS cnt
          FROM checkins
          WHERE substr(created_at, 1, 10) = substr(datetime('now', '+8 hours', ?), 1, 10)
        `).get(`-${i} days`, `-${i} days`);
        trend.push({ label: dayRow.label, count: dayRow.cnt });
      }

      const expiringCount = members.filter((m) => m.status === 'active' && m.daysLeft > 0 && m.daysLeft <= 15).length;
      const totalPtRemaining = members.reduce((sum, m) => sum + Number(m.ptSessions || 0), 0);
      let dbSizeKb = 0;
      try { dbSizeKb = Math.round(fs.statSync(DB_PATH).size / 1024); } catch {}

      return sendJson(res, 200, {
        admin: sanitizeUser(admin),
        store,
        zones,
        members,
        coaches,
        plans,
        classes: classesWithRoster,
        leads,
        transactions,
        checkins,
        ptLogs,
        stats: {
          monthRevenue,
          todayRevenue,
          totalRevenue,
          todayCheckins,
          todayPtDeducted,
          totalPtRemaining,
          expiringCount,
          activeMembers: members.filter((m) => m.status === 'active' && m.daysLeft > 0).length,
          newLeads: leads.filter((l) => l.status === 'new').length,
          payBreakdown,
          trend,
        },
        system: {
          version: 'WT·OS 3.0',
          lastTickDate: store.last_tick_date || getBeijingDateStr(),
          dbSizeKb,
        },
      });
    }

    // Store settings & live crowd update
    if (method === 'POST' && pathname === '/api/admin/store') {
      const body = await readJsonBody(req);
      const cur = db.prepare('SELECT * FROM store_status WHERE id = 1').get();
      const name = String(body.name ?? cur.name).trim().slice(0, 40) || cur.name;
      const address = String(body.address ?? cur.address).trim().slice(0, 100);
      const hours = String(body.hours ?? cur.hours).trim().slice(0, 40);
      const notice = String(body.notice ?? cur.notice).trim().slice(0, 100);
      const currentPeople = Math.max(0, Math.min(300, Number(body.currentPeople ?? cur.current_people)));
      const maxCapacity = Math.max(10, Math.min(500, Number(body.maxCapacity ?? cur.max_capacity)));
      db.prepare(`
        UPDATE store_status
        SET name = ?, address = ?, hours = ?, notice = ?, current_people = ?, max_capacity = ?, updated_at = datetime('now', '+8 hours')
        WHERE id = 1
      `).run(name, address, hours, notice, currentPeople, maxCapacity);
      return sendJson(res, 200, { ok: true });
    }

    // Upload Equipment / Store Photo (stored in persistent DATA_DIR/uploads)
    if (method === 'POST' && pathname === '/api/admin/upload-image') {
      const body = await readJsonBody(req, 6 * 1024 * 1024);
      const dataUrl = String(body.dataUrl || '');
      const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
      if (!m) return sendJson(res, 400, { error: '仅支持 PNG / JPG / WEBP 图片上传' });
      const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
      const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
      if (buf.length > 4 * 1024 * 1024) return sendJson(res, 400, { error: '单张图片不能超过 4MB' });
      const filename = `equip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), buf);
      return sendJson(res, 200, { ok: true, url: `/uploads/${filename}` });
    }

    // Equipment Showcase Update (Photo, Title, Rack Name, Moves & Description)
    if (method === 'POST' && pathname === '/api/admin/zones') {
      const body = await readJsonBody(req);
      const zone = db.prepare('SELECT * FROM equipment_zones WHERE muscle_key = ?').get(String(body.key || ''));
      if (!zone) return sendJson(res, 404, { error: '器械区不存在' });
      const total = body.totalCount !== undefined ? Math.max(1, Math.min(50, Number(body.totalCount))) : zone.total_count;
      const free = Math.max(0, Math.min(total, Number(body.freeCount ?? zone.free_count)));
      const rackName = body.rackName !== undefined ? String(body.rackName).trim().slice(0, 60) : zone.rack_name;
      const presetMoves = body.presetMoves !== undefined ? String(body.presetMoves).trim().slice(0, 120) : zone.preset_moves;
      const description = body.description !== undefined ? String(body.description).trim().slice(0, 240) : (zone.description || '');
      const imageUrl = body.imageUrl !== undefined ? String(body.imageUrl).trim().slice(0, 300) : (zone.image_url || '');
      db.prepare('UPDATE equipment_zones SET free_count = ?, total_count = ?, rack_name = ?, preset_moves = ?, description = ?, image_url = ? WHERE muscle_key = ?')
        .run(free, total, rackName || zone.rack_name, presetMoves || zone.preset_moves, description, imageUrl, zone.muscle_key);
      return sendJson(res, 200, { ok: true, freeCount: free, totalCount: total, imageUrl });
    }

    // Create Member (+ supports Time Card & Times Card + optional initial revenue record)
    if (method === 'POST' && pathname === '/api/admin/members') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const phone = String(body.phone || '').trim();
      const planName = String(body.planName || '顽铁月度畅练卡').trim();
      const cardType = body.cardType === 'times' ? 'times' : 'time';
      const daysLeft = Math.max(0, Number(body.daysLeft ?? (cardType === 'times' ? 180 : 30)));
      const remainingTimes = Math.max(0, Number(body.remainingTimes ?? (cardType === 'times' ? 10 : 0)));
      const ptSessions = Math.max(0, Number(body.ptSessions ?? 0));
      const notes = String(body.notes || '').trim().slice(0, 200);
      const password = String(body.password || '123456');
      const paidAmount = Math.max(0, Number(body.paidAmount || 0));
      const payMethod = String(body.payMethod || '微信转账').trim();

      if (!name || !phone) return sendJson(res, 400, { error: '请填写会员姓名和手机号' });
      if (db.prepare('SELECT id FROM users WHERE phone = ?').get(phone)) {
        return sendJson(res, 409, { error: '该手机号已存在' });
      }
      const memberNo = nextMemberNo();
      const info = db.prepare(`
        INSERT INTO users (member_no, phone, name, password_hash, role, status, notes, plan_name, card_type, days_left, remaining_times, pt_sessions, weekly_volume, streak_days, rank_percent, bench_kg, squat_kg, deadlift_kg)
        VALUES (?, ?, ?, ?, 'member', 'active', ?, ?, ?, ?, ?, ?, 0, 1, 50, 60, 80, 100)
      `).run(memberNo, phone, name, hashPassword(password), notes, planName, cardType, daysLeft, remainingTimes, ptSessions);

      if (paidAmount > 0) {
        db.prepare(`
          INSERT INTO transactions (user_id, member_name, member_no, item_name, amount, pay_method, operator, note)
          VALUES (?, ?, ?, ?, ?, ?, ?, '新会员开卡')
        `).run(info.lastInsertRowid, name, memberNo, planName, paidAmount, payMethod, admin.name);
      }
      return sendJson(res, 201, { ok: true, id: info.lastInsertRowid, memberNo });
    }

    // Member 360° Detail Profile (PT logs, body metrics, checkins, workouts, transactions)
    const memberDetail = pathname.match(/^\/api\/admin\/members\/(\d+)\/detail$/);
    if (method === 'GET' && memberDetail) {
      const id = Number(memberDetail[1]);
      const member = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'member'").get(id);
      if (!member) return sendJson(res, 404, { error: '会员不存在' });
      return sendJson(res, 200, {
        member: sanitizeUser(member),
        ptLogs: db.prepare('SELECT * FROM pt_logs WHERE user_id = ? ORDER BY id DESC LIMIT 30').all(id),
        metrics: db.prepare('SELECT * FROM body_metrics WHERE user_id = ? ORDER BY measured_at DESC, id DESC LIMIT 20').all(id),
        checkins: db.prepare('SELECT * FROM checkins WHERE user_id = ? OR member_no = ? ORDER BY id DESC LIMIT 20').all(id, member.member_no),
        workouts: db.prepare('SELECT * FROM workout_logs WHERE user_id = ? ORDER BY id DESC LIMIT 20').all(id),
        transactions: db.prepare('SELECT * FROM transactions WHERE user_id = ? OR member_no = ? ORDER BY id DESC LIMIT 20').all(id, member.member_no),
      });
    }

    // Deduct 1 PT Session with Coach & Training Note (Atomic)
    const memberPtDeduct = pathname.match(/^\/api\/admin\/members\/(\d+)\/pt-deduct$/);
    if (method === 'POST' && memberPtDeduct) {
      const id = Number(memberPtDeduct[1]);
      const body = await readJsonBody(req);
      const count = Math.max(1, Math.min(5, Math.round(Number(body.count || 1))));
      const coachName = String(body.coachName || '陈野 · 力量主教练').trim().slice(0, 60);
      const note = String(body.note || '').trim().slice(0, 160);

      try {
        db.exec('BEGIN IMMEDIATE');
        const member = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'member'").get(id);
        if (!member) {
          db.exec('ROLLBACK');
          return sendJson(res, 404, { error: '会员不存在' });
        }
        if (member.pt_sessions < count) {
          db.exec('ROLLBACK');
          return sendJson(res, 400, { error: `${member.name} 当前剩余私教仅 ${member.pt_sessions} 节，无法扣减 ${count} 节` });
        }
        const remainingAfter = member.pt_sessions - count;
        db.prepare('UPDATE users SET pt_sessions = ? WHERE id = ?').run(remainingAfter, id);
        db.prepare(`
          INSERT INTO pt_logs (user_id, member_no, member_name, coach_name, sessions_delta, remaining_after, note, operator)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(member.id, member.member_no, member.name, coachName, -count, remainingAfter, note, admin.name);
        db.exec('COMMIT');
        return sendJson(res, 200, { ok: true, remainingAfter });
      } catch {
        try { db.exec('ROLLBACK'); } catch {}
        return sendJson(res, 500, { error: '私教消课失败，请重试' });
      }
    }

    // Record Body Composition Metric
    const memberMetrics = pathname.match(/^\/api\/admin\/members\/(\d+)\/metrics$/);
    if (method === 'POST' && memberMetrics) {
      const id = Number(memberMetrics[1]);
      const member = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'member'").get(id);
      if (!member) return sendJson(res, 404, { error: '会员不存在' });
      const body = await readJsonBody(req);
      const weightKg = Number(body.weightKg);
      const bodyFatPct = Number(body.bodyFatPct);
      const muscleKg = Number(body.muscleKg);
      const measuredAt = /^\d{4}-\d{2}-\d{2}$/.test(String(body.measuredAt || ''))
        ? String(body.measuredAt)
        : getBeijingDateStr();
      const note = String(body.note || '').trim().slice(0, 160);

      if (!(weightKg > 25 && weightKg < 260) || !(bodyFatPct >= 3 && bodyFatPct <= 60) || !(muscleKg >= 10 && muscleKg <= 120)) {
        return sendJson(res, 400, { error: '请填写合理的体重、体脂率(%)与骨骼肌(kg)数值' });
      }
      db.prepare(`
        INSERT INTO body_metrics (user_id, weight_kg, body_fat_pct, muscle_kg, note, measured_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, Number(weightKg.toFixed(1)), Number(bodyFatPct.toFixed(1)), Number(muscleKg.toFixed(1)), note, measuredAt);
      return sendJson(res, 201, { ok: true });
    }

    // Update Member Profile / Status (Pause/Resume/Notes/Password reset)
    const memberEdit = pathname.match(/^\/api\/admin\/members\/(\d+)$/);
    if (method === 'POST' && memberEdit) {
      const id = Number(memberEdit[1]);
      const member = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'member'").get(id);
      if (!member) return sendJson(res, 404, { error: '会员不存在' });
      const body = await readJsonBody(req);
      const name = String(body.name ?? member.name).trim() || member.name;
      const planName = String(body.planName ?? member.plan_name).trim() || member.plan_name;
      const cardType = ['time', 'times'].includes(body.cardType) ? body.cardType : (member.card_type || 'time');
      const status = ['active', 'paused'].includes(body.status) ? body.status : member.status;
      const notes = String(body.notes ?? member.notes).trim().slice(0, 200);
      const daysLeft = body.daysLeft !== undefined ? Math.max(0, Number(body.daysLeft)) : member.days_left;
      const remainingTimes = body.remainingTimes !== undefined ? Math.max(0, Number(body.remainingTimes)) : Number(member.remaining_times || 0);
      const ptSessions = body.ptSessions !== undefined ? Math.max(0, Number(body.ptSessions)) : member.pt_sessions;

      db.prepare('UPDATE users SET name = ?, plan_name = ?, card_type = ?, status = ?, notes = ?, days_left = ?, remaining_times = ?, pt_sessions = ? WHERE id = ?')
        .run(name, planName, cardType, status, notes, daysLeft, remainingTimes, ptSessions, id);

      if (body.resetPassword && String(body.resetPassword).length >= 6) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(body.resetPassword)), id);
      }
      return sendJson(res, 200, { ok: true });
    }

    // Delete Member
    if (method === 'DELETE' && memberEdit) {
      const id = Number(memberEdit[1]);
      db.prepare("DELETE FROM users WHERE id = ? AND role = 'member'").run(id);
      return sendJson(res, 200, { ok: true });
    }

    // Member Renew / Top-up (+ supports Time Card Days & Times Card Count + automatic transaction logging)
    const memberTopup = pathname.match(/^\/api\/admin\/members\/(\d+)\/topup$/);
    if (method === 'POST' && memberTopup) {
      const id = Number(memberTopup[1]);
      const member = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'member'").get(id);
      if (!member) return sendJson(res, 404, { error: '会员不存在' });
      const body = await readJsonBody(req);
      const addDays = Number(body.addDays || 0);
      const addTimes = Number(body.addTimes || 0);
      const addPt = Number(body.addPt || 0);
      const nextCardType = ['time', 'times'].includes(body.cardType)
        ? body.cardType
        : (addTimes > 0 ? 'times' : (member.card_type || 'time'));
      const amount = Math.max(0, Number(body.amount || 0));
      const defaultItem = addTimes > 0
        ? `次卡充值 +${addTimes} 次`
        : (addPt > 0 ? `私教充值 +${addPt} 节` : `会籍续期 +${addDays} 天`);
      const itemName = String(body.itemName || defaultItem).trim();
      const payMethod = String(body.payMethod || '微信转账').trim();
      const note = String(body.note || '').trim().slice(0, 120);

      db.prepare(`
        UPDATE users
        SET card_type = ?,
            days_left = MAX(0, days_left + ?),
            remaining_times = MAX(0, remaining_times + ?),
            pt_sessions = MAX(0, pt_sessions + ?),
            plan_name = COALESCE(NULLIF(?, ''), plan_name),
            status = 'active'
        WHERE id = ?
      `).run(nextCardType, addDays, addTimes, addPt, String(body.planName || '').trim(), id);

      if (amount > 0) {
        db.prepare(`
          INSERT INTO transactions (user_id, member_name, member_no, item_name, amount, pay_method, operator, note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(member.id, member.name, member.member_no, itemName, amount, payMethod, admin.name, note);
      }
      return sendJson(res, 200, { ok: true });
    }

    // Manual Member Check-in from Member Row (auto-deduct 1 time if Times Card)
    const memberCheckin = pathname.match(/^\/api\/admin\/members\/(\d+)\/checkin$/);
    if (method === 'POST' && memberCheckin) {
      const id = Number(memberCheckin[1]);
      const member = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'member'").get(id);
      if (!member) return sendJson(res, 404, { error: '会员不存在' });
      const isTimes = (member.card_type || 'time') === 'times';
      if (isTimes) {
        if (Number(member.remaining_times || 0) <= 0) {
          return sendJson(res, 400, { error: `${member.name} 次卡剩余 0 次，请先充次` });
        }
        const leftAfter = Number(member.remaining_times) - 1;
        db.prepare('UPDATE users SET remaining_times = ? WHERE id = ?').run(leftAfter, id);
        db.prepare('INSERT INTO checkins (user_id, member_no, member_name, method) VALUES (?, ?, ?, ?)')
          .run(member.id, member.member_no, member.name, `前台手动核销次卡（-1次，余 ${leftAfter} 次）`);
      } else {
        db.prepare("INSERT INTO checkins (user_id, member_no, member_name, method) VALUES (?, ?, ?, '前台手动入馆')")
          .run(member.id, member.member_no, member.name);
      }
      db.prepare('UPDATE store_status SET current_people = MIN(max_capacity, current_people + 1) WHERE id = 1').run();
      return sendJson(res, 200, { ok: true });
    }

    // Verify Member Entry QR Code (auto-identifies Time Card vs Times Card & deducts 1 time atomically!)
    if (method === 'POST' && pathname === '/api/admin/verify-pass') {
      const body = await readJsonBody(req);
      let memberNo = String(body.memberNo || '').trim().toUpperCase();
      let code = String(body.code || '').trim().toUpperCase();
      const qrText = String(body.qrText || '').trim().toUpperCase();
      if (qrText && (!memberNo || !code)) {
        const parts = qrText.split('|').map((s) => s.trim()).filter(Boolean);
        if (parts.length >= 3 && parts[0] === 'WT-PASS') {
          memberNo = memberNo || parts[1];
          code = code || parts[2];
        } else if (parts.length === 2) {
          memberNo = memberNo || parts[0];
          code = code || parts[1];
        }
      }
      const member = db.prepare("SELECT * FROM users WHERE member_no = ? AND role = 'member'").get(memberNo);
      if (!member) return sendJson(res, 404, { valid: false, message: '未找到该会员编号' });
      if (member.status === 'paused') return sendJson(res, 200, { valid: false, message: `${member.name} 当前处于停卡状态，请先恢复会籍` });

      const isTimes = (member.card_type || 'time') === 'times';
      if (isTimes && Number(member.remaining_times || 0) <= 0) {
        return sendJson(res, 200, { valid: false, message: `${member.name} 次卡剩余 0 次，请先续充次数` });
      }
      if (!isTimes && member.days_left <= 0) {
        return sendJson(res, 200, { valid: false, message: `${member.name} 会籍已到期（0天），请提醒续卡` });
      }

      const valid = verifyDynamicPass(member.member_no, code);
      let remainingTimes = Number(member.remaining_times || 0);
      if (valid) {
        db.prepare('UPDATE store_status SET current_people = MIN(max_capacity, current_people + 1) WHERE id = 1').run();
        if (isTimes) {
          remainingTimes = Math.max(0, remainingTimes - 1);
          db.prepare('UPDATE users SET remaining_times = ? WHERE id = ?').run(remainingTimes, member.id);
          db.prepare('INSERT INTO checkins (user_id, member_no, member_name, method) VALUES (?, ?, ?, ?)')
            .run(member.id, member.member_no, member.name, `次卡扫码入馆（-1次，余 ${remainingTimes} 次）`);
        } else {
          db.prepare('INSERT INTO checkins (user_id, member_no, member_name, method) VALUES (?, ?, ?, ?)')
            .run(member.id, member.member_no, member.name, `会员扫码入馆（余 ${member.days_left} 天）`);
        }
      }
      const okMsg = isTimes
        ? `核销通过：${member.name}（次卡已扣 1 次，剩余 ${remainingTimes} 次）已放行`
        : `核销通过：${member.name}（${member.plan_name} · 剩余 ${member.days_left} 天）已放行`;
      return sendJson(res, 200, {
        valid,
        memberName: member.name,
        cardType: member.card_type || 'time',
        daysLeft: member.days_left,
        remainingTimes,
        message: valid ? okMsg : '核销码已过期或无效，请让会员刷新二维码',
      });
    }

    // Classes: Create / Edit / Delete / Check-in / Booking status
    if (method === 'POST' && pathname === '/api/admin/classes') {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim();
      const timeRange = String(body.timeRange || '19:00–19:50').trim();
      const coach = String(body.coach || '陈野 · 力量主教练').trim();
      const room = String(body.room || '自由铁区 A').trim();
      const category = ['group', 'pt', 'rehab'].includes(body.category) ? body.category : 'group';
      const dayOffset = [0, 1, 2].includes(Number(body.dayOffset)) ? Number(body.dayOffset) : 0;
      const dayLabel = ['今天', '明天', '后天'][dayOffset];
      const capacity = Math.max(1, Math.min(40, Number(body.capacity || 8)));
      if (!title) return sendJson(res, 400, { error: '请填写课程名称' });

      if (body.id) {
        db.prepare(`
          UPDATE classes SET day_offset = ?, day_label = ?, time_range = ?, title = ?, category = ?, coach = ?, room = ?, capacity = ?
          WHERE id = ?
        `).run(dayOffset, dayLabel, timeRange, title, category, coach, room, capacity, Number(body.id));
        return sendJson(res, 200, { ok: true });
      }
      db.prepare(`
        INSERT INTO classes (day_offset, day_label, time_range, title, category, coach, room, capacity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(dayOffset, dayLabel, timeRange, title, category, coach, room, capacity);
      return sendJson(res, 201, { ok: true });
    }

    const classDelete = pathname.match(/^\/api\/admin\/classes\/(\d+)$/);
    if (method === 'DELETE' && classDelete) {
      db.prepare('DELETE FROM classes WHERE id = ?').run(Number(classDelete[1]));
      return sendJson(res, 200, { ok: true });
    }

    const classCheckin = pathname.match(/^\/api\/admin\/classes\/(\d+)\/checkin$/);
    if (method === 'POST' && classCheckin) {
      db.prepare('UPDATE classes SET checked_in_count = MIN(booked_count, checked_in_count + 1) WHERE id = ?').run(Number(classCheckin[1]));
      return sendJson(res, 200, { ok: true });
    }

    const bookingCheckin = pathname.match(/^\/api\/admin\/bookings\/(\d+)\/checkin$/);
    if (method === 'POST' && bookingCheckin) {
      const bid = Number(bookingCheckin[1]);
      const bk = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bid);
      if (!bk) return sendJson(res, 404, { error: '预约记录不存在' });
      if (bk.status !== 'checked_in') {
        db.prepare("UPDATE bookings SET status = 'checked_in' WHERE id = ?").run(bid);
        db.prepare('UPDATE classes SET checked_in_count = MIN(capacity, checked_in_count + 1) WHERE id = ?').run(bk.class_id);
      }
      return sendJson(res, 200, { ok: true });
    }

    // Plans Management (Create / Edit / Toggle / Delete)
    if (method === 'POST' && pathname === '/api/admin/plans') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const tag = String(body.tag || 'PASS').trim().toUpperCase().slice(0, 24);
      const price = Math.max(0, Number(body.price || 0));
      const unit = String(body.unit || '/ 月').trim().slice(0, 16);
      const cardType = body.cardType === 'times' ? 'times' : 'time';
      const daysGrant = Math.max(0, Number(body.daysGrant || 0));
      const timesGrant = Math.max(0, Number(body.timesGrant || 0));
      const ptGrant = Math.max(0, Number(body.ptGrant || 0));
      const description = String(body.description || '').trim().slice(0, 200);
      const featured = body.featured ? 1 : 0;
      const enabled = body.enabled === false ? 0 : 1;
      if (!name) return sendJson(res, 400, { error: '请填写卡项名称' });

      if (body.id) {
        db.prepare(`
          UPDATE plans SET tag = ?, name = ?, price = ?, unit = ?, card_type = ?, days_grant = ?, times_grant = ?, pt_grant = ?, description = ?, featured = ?, enabled = ?
          WHERE id = ?
        `).run(tag, name, price, unit, cardType, daysGrant, timesGrant, ptGrant, description, featured, enabled, Number(body.id));
        return sendJson(res, 200, { ok: true });
      }
      const code = `plan_${Date.now().toString(36)}`;
      db.prepare(`
        INSERT INTO plans (code, tag, name, price, unit, card_type, days_grant, times_grant, pt_grant, description, featured, enabled, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 99)
      `).run(code, tag, name, price, unit, cardType, daysGrant, timesGrant, ptGrant, description, featured, enabled);
      return sendJson(res, 201, { ok: true });
    }

    const planDel = pathname.match(/^\/api\/admin\/plans\/(\d+)$/);
    if (method === 'DELETE' && planDel) {
      db.prepare('DELETE FROM plans WHERE id = ?').run(Number(planDel[1]));
      return sendJson(res, 200, { ok: true });
    }

    // Manual Revenue Entry & Void Delete
    if (method === 'POST' && pathname === '/api/admin/transactions') {
      const body = await readJsonBody(req);
      const memberName = String(body.memberName || '散客').trim();
      const itemName = String(body.itemName || '').trim();
      const amount = Number(body.amount || 0);
      const payMethod = String(body.payMethod || '微信转账').trim();
      const note = String(body.note || '').trim().slice(0, 120);
      if (!itemName || amount <= 0) return sendJson(res, 400, { error: '请填写收费项目和正确金额' });
      db.prepare(`
        INSERT INTO transactions (member_name, member_no, item_name, amount, pay_method, operator, note)
        VALUES (?, 'MANUAL', ?, ?, ?, ?, ?)
      `).run(memberName, itemName, amount, payMethod, admin.name, note);
      return sendJson(res, 201, { ok: true });
    }

    const txDel = pathname.match(/^\/api\/admin\/transactions\/(\d+)$/);
    if (method === 'DELETE' && txDel) {
      db.prepare('DELETE FROM transactions WHERE id = ?').run(Number(txDel[1]));
      return sendJson(res, 200, { ok: true });
    }

    // Leads Status & 1-Click Convert to Member
    const leadStatus = pathname.match(/^\/api\/admin\/leads\/(\d+)\/status$/);
    if (method === 'POST' && leadStatus) {
      const id = Number(leadStatus[1]);
      const body = await readJsonBody(req);
      const status = ['new', 'contacted', 'converted'].includes(body.status) ? body.status : 'contacted';
      db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(status, id);
      return sendJson(res, 200, { ok: true });
    }

    const leadConvert = pathname.match(/^\/api\/admin\/leads\/(\d+)\/convert$/);
    if (method === 'POST' && leadConvert) {
      const id = Number(leadConvert[1]);
      const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
      if (!lead) return sendJson(res, 404, { error: '线索不存在' });
      let member = db.prepare('SELECT * FROM users WHERE phone = ?').get(lead.phone);
      if (!member) {
        const memberNo = nextMemberNo();
        const info = db.prepare(`
          INSERT INTO users (member_no, phone, name, password_hash, role, status, notes, plan_name, days_left, pt_sessions, weekly_volume, streak_days, rank_percent, bench_kg, squat_kg, deadlift_kg)
          VALUES (?, ?, ?, ?, 'member', 'active', ?, '单日体验通行', 1, 0, 0, 1, 50, 60, 80, 100)
        `).run(memberNo, lead.phone, lead.name, hashPassword('123456'), `由线索转化：${lead.plan_interest}`);
        member = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
      }
      db.prepare("UPDATE leads SET status = 'converted' WHERE id = ?").run(id);
      return sendJson(res, 200, { ok: true, memberNo: member.member_no });
    }

    // Coaches CRUD (Create / Edit / Delete)
    if (method === 'POST' && pathname === '/api/admin/coaches') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const title = String(body.title || '认证教练').trim();
      const specialty = String(body.specialty || '').trim().slice(0, 120);
      const phone = String(body.phone || '').trim().slice(0, 20);
      if (!name) return sendJson(res, 400, { error: '请填写教练姓名' });
      if (body.id) {
        db.prepare('UPDATE coaches SET name = ?, title = ?, specialty = ?, phone = ? WHERE id = ?')
          .run(name, title, specialty, phone, Number(body.id));
        return sendJson(res, 200, { ok: true });
      }
      db.prepare('INSERT INTO coaches (name, title, specialty, phone) VALUES (?, ?, ?, ?)').run(name, title, specialty, phone);
      return sendJson(res, 201, { ok: true });
    }

    const coachDel = pathname.match(/^\/api\/admin\/coaches\/(\d+)$/);
    if (method === 'DELETE' && coachDel) {
      db.prepare('DELETE FROM coaches WHERE id = ?').run(Number(coachDel[1]));
      return sendJson(res, 200, { ok: true });
    }

    // Change Admin Password
    if (method === 'POST' && pathname === '/api/admin/password') {
      const body = await readJsonBody(req);
      const oldPassword = String(body.oldPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!verifyPassword(oldPassword, admin.password_hash)) {
        return sendJson(res, 400, { error: '当前原密码不正确' });
      }
      if (newPassword.length < 6) {
        return sendJson(res, 400, { error: '新密码至少 6 位' });
      }
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), admin.id);
      return sendJson(res, 200, { ok: true });
    }

    // Export CSV (Members or Transactions)
    if (method === 'GET' && pathname === '/api/admin/export/members.csv') {
      const rows = db.prepare("SELECT * FROM users WHERE role = 'member' ORDER BY id ASC").all();
      const header = ['会员编号', '姓名', '手机号', '状态', '会籍名称', '剩余天数', '私教课时', '卧推KG', '深蹲KG', '硬拉KG', '备注', '建档时间'];
      const lines = [header.join(',')];
      for (const r of rows) {
        lines.push([
          r.member_no, r.name, r.phone, r.status === 'paused' ? '已停卡' : '正常',
          r.plan_name, r.days_left, r.pt_sessions, r.bench_kg, r.squat_kg, r.deadlift_kg, r.notes, r.created_at,
        ].map(csvEscape).join(','));
      }
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="wt-wantie-members.csv"',
      });
      return res.end('\uFEFF' + lines.join('\r\n'));
    }

    if (method === 'GET' && pathname === '/api/admin/export/transactions.csv') {
      const rows = db.prepare('SELECT * FROM transactions ORDER BY id DESC').all();
      const header = ['流水号', '时间', '会员姓名', '会员编号', '收费项目', '实收金额(元)', '支付方式', '经办人', '备注'];
      const lines = [header.join(',')];
      for (const r of rows) {
        lines.push([r.id, r.created_at, r.member_name, r.member_no, r.item_name, r.amount, r.pay_method, r.operator, r.note].map(csvEscape).join(','));
      }
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="wt-wantie-finance.csv"',
      });
      return res.end('\uFEFF' + lines.join('\r\n'));
    }

    // Download Complete JSON Snapshot Backup
    if (method === 'GET' && pathname === '/api/admin/backup.json') {
      const snapshot = {
        exportedAt: new Date().toISOString(),
        version: '3.0',
        store: db.prepare('SELECT * FROM store_status').all(),
        zones: db.prepare('SELECT * FROM equipment_zones').all(),
        coaches: db.prepare('SELECT * FROM coaches').all(),
        plans: db.prepare('SELECT * FROM plans').all(),
        members: db.prepare("SELECT * FROM users WHERE role = 'member'").all().map(sanitizeUser),
        classes: db.prepare('SELECT * FROM classes').all(),
        bookings: db.prepare('SELECT * FROM bookings').all(),
        leads: db.prepare('SELECT * FROM leads').all(),
        transactions: db.prepare('SELECT * FROM transactions').all(),
        checkins: db.prepare('SELECT * FROM checkins').all(),
        ptLogs: db.prepare('SELECT * FROM pt_logs').all(),
        bodyMetrics: db.prepare('SELECT * FROM body_metrics').all(),
        workoutLogs: db.prepare('SELECT * FROM workout_logs').all(),
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="wt-wantie-backup.json"',
      });
      return res.end(JSON.stringify(snapshot, null, 2));
    }

    return sendJson(res, 404, { error: 'Admin endpoint not found' });
  }

  return sendJson(res, 404, { error: 'API endpoint not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // 独立咖啡域名自动分流（支持 Sealos 绑定独立域名 coffee.xxx.com）
    if (isCoffeeHost(req)) {
      return await handleCoffeeRequest(req, res, urlObj, { isDedicatedHost: true });
    }
    // 同域名子路径隔离分流（/coffee、/coffee/admin、/coffee/api/*）
    if (pathname === '/coffee' || pathname.startsWith('/coffee/')) {
      return await handleCoffeeRequest(req, res, urlObj, { isDedicatedHost: false });
    }

    if (pathname.startsWith('/uploads/')) {
      const fname = path.basename(pathname.slice('/uploads/'.length));
      if (!/^[a-zA-Z0-9._-]+$/.test(fname)) {
        res.writeHead(400);
        return res.end('Bad filename');
      }
      const safeFile = path.resolve(UPLOADS_DIR, fname);
      if (!safeFile.startsWith(UPLOADS_DIR) || !fs.existsSync(safeFile)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const ext = path.extname(safeFile).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400',
      });
      return fs.createReadStream(safeFile).pipe(res);
    }

    if (pathname.startsWith('/api/')) {
      return await handleApi(req, res, urlObj);
    }
    if (pathname === '/' || pathname === '/app') {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (pathname === '/site' || pathname === '/website') {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'site.html'));
    }
    if (pathname === '/admin') {
      return serveStaticFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    }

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
  console.log(`[WT·顽铁] Server v3.0 listening on http://${HOST}:${PORT}`);
  console.log(`[WT·顽铁] SQLite DB: ${DB_PATH}`);
  console.log(`[WT·顽铁 coffee] Independent module mounted at /coffee & /coffee/admin (DB: ${COFFEE_DB_PATH})`);
});
