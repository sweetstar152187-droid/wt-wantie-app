const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'wt_wantie.sqlite');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS store_status (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    hours TEXT NOT NULL DEFAULT '24H 全天候开放',
    notice TEXT NOT NULL DEFAULT '0 现场推销 · 扫码 3 秒入馆',
    current_people INTEGER NOT NULL DEFAULT 18,
    max_capacity INTEGER NOT NULL DEFAULT 60,
    last_tick_date TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS equipment_zones (
    muscle_key TEXT PRIMARY KEY,
    label_zh TEXT NOT NULL,
    title TEXT NOT NULL,
    rack_name TEXT NOT NULL,
    free_count INTEGER NOT NULL,
    total_count INTEGER NOT NULL,
    preset_moves TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_no TEXT UNIQUE NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    status TEXT NOT NULL DEFAULT 'active', -- 'active' | 'paused'
    notes TEXT NOT NULL DEFAULT '',
    plan_name TEXT NOT NULL DEFAULT '黑曜年卡',
    days_left INTEGER NOT NULL DEFAULT 180,
    pt_sessions INTEGER NOT NULL DEFAULT 6,
    weekly_volume INTEGER NOT NULL DEFAULT 34200,
    streak_days INTEGER NOT NULL DEFAULT 12,
    rank_percent INTEGER NOT NULL DEFAULT 8,
    bench_kg REAL NOT NULL DEFAULT 102.5,
    squat_kg REAL NOT NULL DEFAULT 145.0,
    deadlift_kg REAL NOT NULL DEFAULT 185.0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coaches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    title TEXT NOT NULL,
    specialty TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS classes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day_offset INTEGER NOT NULL DEFAULT 0,
    day_label TEXT NOT NULL,
    time_range TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    coach TEXT NOT NULL,
    room TEXT NOT NULL,
    capacity INTEGER NOT NULL DEFAULT 8,
    booked_count INTEGER NOT NULL DEFAULT 0,
    checked_in_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'booked', -- 'booked' | 'waitlist' | 'checked_in'
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    UNIQUE(user_id, class_id)
  );

  CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    tag TEXT NOT NULL,
    name TEXT NOT NULL,
    price INTEGER NOT NULL,
    unit TEXT NOT NULL,
    days_grant INTEGER NOT NULL DEFAULT 30,
    pt_grant INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL,
    featured INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    plan_interest TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'h5',
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new', -- 'new' | 'contacted' | 'converted'
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    member_name TEXT NOT NULL,
    member_no TEXT NOT NULL DEFAULT '',
    item_name TEXT NOT NULL,
    amount REAL NOT NULL,
    pay_method TEXT NOT NULL DEFAULT '微信转账',
    operator TEXT NOT NULL DEFAULT 'WT 店长',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS checkins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    member_no TEXT NOT NULL,
    member_name TEXT NOT NULL,
    method TEXT NOT NULL DEFAULT '动态门禁码',
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS pt_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_no TEXT NOT NULL,
    member_name TEXT NOT NULL,
    coach_name TEXT NOT NULL,
    sessions_delta INTEGER NOT NULL DEFAULT -1,
    remaining_after INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    operator TEXT NOT NULL DEFAULT 'WT 店长',
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS body_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    weight_kg REAL NOT NULL,
    body_fat_pct REAL NOT NULL,
    muscle_kg REAL NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    measured_at TEXT NOT NULL DEFAULT (substr(datetime('now', '+8 hours'), 1, 10)),
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS workout_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    muscle_key TEXT NOT NULL DEFAULT 'chest',
    exercise TEXT NOT NULL,
    weight_kg REAL NOT NULL,
    reps INTEGER NOT NULL,
    sets INTEGER NOT NULL,
    volume_kg INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );
`);

// Safe non-destructive schema migrations for existing SQLite files
function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('store_status', 'hours', "TEXT NOT NULL DEFAULT '24H 全天候开放'");
ensureColumn('store_status', 'notice', "TEXT NOT NULL DEFAULT '0 现场推销 · 扫码 3 秒入馆'");
ensureColumn('store_status', 'last_tick_date', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'status', "TEXT NOT NULL DEFAULT 'active'");
ensureColumn('users', 'notes', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'wx_openid', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_users_wx_openid ON users(wx_openid)');
ensureColumn('users', 'card_type', "TEXT NOT NULL DEFAULT 'time'");
ensureColumn('users', 'remaining_times', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('equipment_zones', 'image_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('equipment_zones', 'description', "TEXT NOT NULL DEFAULT ''");
ensureColumn('plans', 'days_grant', 'INTEGER NOT NULL DEFAULT 30');
ensureColumn('plans', 'pt_grant', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('plans', 'card_type', "TEXT NOT NULL DEFAULT 'time'");
ensureColumn('plans', 'times_grant', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('plans', 'enabled', 'INTEGER NOT NULL DEFAULT 1');

function getBeijingDateStr(now = new Date()) {
  const utcMs = now.getTime() + 8 * 3600 * 1000;
  return new Date(utcMs).toISOString().slice(0, 10);
}

/**
 * Automatic daily membership countdown:
 * Decrements days_left by elapsed Beijing calendar days ONLY for active members
 * (paused members stay frozen and do not lose days).
 */
function runDailyMembershipTick(now = new Date()) {
  const today = getBeijingDateStr(now);
  const store = db.prepare('SELECT last_tick_date FROM store_status WHERE id = 1').get();
  if (!store) return { ticked: false, today, elapsedDays: 0 };

  if (!store.last_tick_date) {
    db.prepare('UPDATE store_status SET last_tick_date = ? WHERE id = 1').run(today);
    return { ticked: false, today, elapsedDays: 0 };
  }

  if (store.last_tick_date >= today) {
    return { ticked: false, today, elapsedDays: 0 };
  }

  const prevMs = Date.parse(`${store.last_tick_date}T00:00:00Z`);
  const curMs = Date.parse(`${today}T00:00:00Z`);
  const elapsedDays = Math.max(0, Math.min(365, Math.floor((curMs - prevMs) / 86400000)));
  if (elapsedDays > 0) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        UPDATE users
        SET days_left = MAX(0, days_left - ?)
        WHERE role = 'member' AND status = 'active' AND days_left > 0
      `).run(elapsedDays);
      db.prepare('UPDATE store_status SET last_tick_date = ? WHERE id = 1').run(today);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }
  return { ticked: elapsedDays > 0, today, elapsedDays };
}

function seedIfEmpty() {
  const todayStr = getBeijingDateStr();

  if (db.prepare('SELECT COUNT(*) AS c FROM store_status').get().c === 0) {
    db.prepare(`
      INSERT INTO store_status (id, name, address, hours, notice, current_people, max_capacity, last_tick_date)
      VALUES (1, 'WT·顽铁 沧源旗舰馆', '云南省临沧市沧源县勐董镇辰鑫酒店右副楼二楼', '24H 全天候开放', '0 现场推销 · 扫码 3 秒入馆 · 馆内现磨咖啡', 18, 60, ?)
    `).run(todayStr);
  } else {
    db.prepare("UPDATE store_status SET last_tick_date = ? WHERE id = 1 AND (last_tick_date IS NULL OR last_tick_date = '')").run(todayStr);
    // 无损迁移：若仍为旧演示默认店名，自动升级为沧源县顽铁健身房真实门店信息
    db.prepare(`
      UPDATE store_status
      SET name = 'WT·顽铁 沧源旗舰馆',
          address = '云南省临沧市沧源县勐董镇辰鑫酒店右副楼二楼',
          notice = CASE WHEN notice = '0 现场推销 · 扫码 3 秒入馆' THEN '0 现场推销 · 扫码 3 秒入馆 · 馆内现磨咖啡' ELSE notice END
      WHERE id = 1 AND name = 'WT·顽铁 静安旗舰'
    `).run();
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM equipment_zones').get().c === 0) {
    const ins = db.prepare(`
      INSERT INTO equipment_zones (muscle_key, label_zh, title, rack_name, free_count, total_count, preset_moves, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    [
      ['chest', '胸', '胸大肌 Chest', 'Hammer 奥杆卧推凳', 3, 4, '平板杠铃卧推 4×6 · 上斜哑铃推举 4×10', 1],
      ['lats', '背', '背阔肌 Lats', '高位下拉 & 负重引体区', 4, 5, '负重引体 4×8 · 杠铃俯身划船 4×10', 2],
      ['quads', '腿', '股四头肌 Quads', 'Eleiko IPF 竞赛深蹲架', 4, 6, '颈后杠铃深蹲 5×5 · 哈克深蹲 4×10', 3],
      ['shoulders', '肩', '三角肌 Shoulders', '纯黑滚花哑铃墙 2.5–60kg', 8, 10, '坐姿推举 4×10 · 侧平举递减 4×15', 4],
      ['core', '核心', '核心腹肌 Core', '功能铁区 B 悬垂架', 4, 4, '悬垂举腿 4×12 · 龙门架抗旋推举 3×12', 5],
    ].forEach((z) => ins.run(...z));
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM coaches').get().c === 0) {
    const ins = db.prepare('INSERT INTO coaches (name, title, specialty, phone) VALUES (?, ?, ?, ?)');
    ins.run('陈野', '力量主教练', '三大项 SBD 力量举 / 增肌周期', '13800010001');
    ins.run('陆川', '体能认证师', '功能性减脂 / 臀腿力量塑形', '13800010002');
    ins.run('林溪', '运动康复师', '肩髋体态矫正 / 筋膜恢复', '13800010003');
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0) {
    const adminPass = process.env.ADMIN_PASSWORD || 'wt2026';
    const ins = db.prepare(`
      INSERT INTO users (member_no, phone, name, password_hash, role, status, notes, plan_name, days_left, pt_sessions, weekly_volume, streak_days, rank_percent, bench_kg, squat_kg, deadlift_kg)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    ins.run('WT-0001', 'admin', 'WT 店长', hashPassword(adminPass), 'admin', 'active', '系统主管理员', '黑曜管理权限', 999, 0, 0, 30, 1, 110, 150, 190);
    ins.run('WT-0418', '13800138000', '陈默', hashPassword('123456'), 'member', 'active', '力量举高阶会员，偏好晚间 19:00', '黑曜限量年卡', 214, 6, 34200, 12, 8, 102.5, 145.0, 185.0);
    ins.run('WT-0421', '13900139000', '顾言', hashPassword('123456'), 'member', 'active', '即将到期，建议推送续卡优惠', '顽铁月度畅练卡', 9, 2, 18600, 6, 22, 85.0, 120.0, 155.0);
    ins.run('WT-0435', '13700137000', '林屿', hashPassword('123456'), 'member', 'active', '减脂塑形私教客户', '黑曜限量年卡', 302, 10, 26400, 9, 14, 70.0, 105.0, 130.0);
    ins.run('WT-0439', '13600136000', '许安然', hashPassword('123456'), 'member', 'paused', '出差停卡 14 天', '顽铁月度畅练卡', 21, 0, 9800, 3, 35, 50.0, 75.0, 90.0);
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM classes').get().c === 0) {
    const ins = db.prepare(`
      INSERT INTO classes (day_offset, day_label, time_range, title, category, coach, room, capacity, booked_count, checked_in_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    ins.run(0, '今天', '19:00–19:50', 'SBD 力量技术精雕小班', 'group', '陈野 · 力量主教练', '自由铁区 A', 8, 6, 4);
    ins.run(0, '今天', '20:15–21:05', '高强度心肺代谢循环', 'group', '陆川 · 体能认证师', '功能铁区 B', 10, 6, 2);
    ins.run(0, '今天', '21:15–22:00', '深度筋膜与肩髋恢复', 'rehab', '林溪 · 运动康复师', '静谧恢复室', 8, 8, 0);
    ins.run(1, '明天', '18:30–19:30', '1v1 三大项动作精雕私教', 'pt', '陈野 · 力量主教练', '私教专属台 02', 1, 0, 0);
    ins.run(1, '明天', '19:45–20:35', '臀腿后链力量专项', 'group', '陆川 · 体能认证师', '自由铁区 A', 8, 3, 0);

    const demoUser = db.prepare("SELECT id FROM users WHERE phone = '13800138000'").get();
    const firstClass = db.prepare('SELECT id FROM classes ORDER BY id ASC LIMIT 1').get();
    if (demoUser && firstClass) {
      db.prepare("INSERT OR IGNORE INTO bookings (user_id, class_id, status) VALUES (?, ?, 'booked')").run(demoUser.id, firstClass.id);
    }
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM plans').get().c === 0) {
    const ins = db.prepare(`
      INSERT INTO plans (code, tag, name, price, unit, days_grant, pt_grant, description, featured, enabled, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    ins.run('single', 'SINGLE PASS', '单日体验通行', 39, '/ 24H', 1, 0, '24H 内不限次扫码进出，体验全馆竞赛器械与洗浴。', 0, 1);
    ins.run('monthly', 'MONTHLY TITANIUM', '顽铁月度畅练卡', 268, '/ 月', 30, 0, '全馆 24H 畅练 + 肌群实时查器械 + 免费力量精雕小班，随时可停。', 1, 2);
    ins.run('annual', 'ANNUAL OBSIDIAN', '黑曜限量年卡', 2480, '/ 年', 365, 0, '折合 ¥206/月 · 赠 4 次深度体测 + 45 天弹性请假停卡 + 专属徽章。', 0, 3);
    ins.run('pt12', '1v1 COACHING', '三大项力量私教 12 节', 3600, '/ 12节', 0, 12, '主教练 1v1 周期化力量精雕，含每次动作复盘与体态评估。', 0, 4);
  } else {
    db.prepare("UPDATE plans SET days_grant = 1, pt_grant = 0 WHERE code = 'single' AND days_grant = 30").run();
    db.prepare("UPDATE plans SET days_grant = 365, pt_grant = 0 WHERE code = 'annual' AND days_grant = 30").run();
    db.prepare("UPDATE plans SET days_grant = 0, pt_grant = 12 WHERE code = 'pt12' AND pt_grant = 0").run();
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM leads').get().c === 0) {
    db.prepare(`
      INSERT INTO leads (name, phone, plan_interest, source, note, status)
      VALUES ('周嘉诚', '13611223344', '单日体验通行 ¥39', 'site', '想周六下午来体验深蹲架区', 'new')
    `).run();
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM transactions').get().c === 0) {
    const ins = db.prepare(`
      INSERT INTO transactions (member_name, member_no, item_name, amount, pay_method, operator, note, created_at)
      VALUES (?, ?, ?, ?, ?, 'WT 店长', ?, datetime('now', '+8 hours', ?))
    `);
    ins.run('陈默', 'WT-0418', '黑曜限量年卡', 2480, '微信转账', '续卡老会员', '-12 days');
    ins.run('林屿', 'WT-0435', '三大项力量私教 12 节', 3600, '微信转账', '陈野教练跟进', '-5 days');
    ins.run('顾言', 'WT-0421', '顽铁月度畅练卡', 268, '支付宝', '线上体验转化', '-2 days');
    ins.run('散客体验', 'GUEST', '单日体验通行 ¥39', 39, '微信转账', '前台扫码', '-3 hours');
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM checkins').get().c === 0) {
    const ins = db.prepare(`
      INSERT INTO checkins (member_no, member_name, method, created_at)
      VALUES (?, ?, ?, datetime('now', '+8 hours', ?))
    `);
    ins.run('WT-0418', '陈默', '动态门禁码', '-2 hours');
    ins.run('WT-0435', '林屿', '动态门禁码', '-4 hours');
    ins.run('WT-0421', '顾言', '前台核销', '-1 days');
    ins.run('WT-0418', '陈默', '动态门禁码', '-2 days');
    ins.run('WT-0435', '林屿', '动态门禁码', '-3 days');
  }

  // Seed sample PT logs, body metrics & workout logs for demo member (safe on migration!)
  const demoUser = db.prepare("SELECT * FROM users WHERE phone = '13800138000'").get();
  if (demoUser) {
    if (db.prepare('SELECT COUNT(*) AS c FROM pt_logs').get().c === 0) {
      const ins = db.prepare(`
        INSERT INTO pt_logs (user_id, member_no, member_name, coach_name, sessions_delta, remaining_after, note, operator, created_at)
        VALUES (?, ?, ?, ?, -1, ?, ?, 'WT 店长', datetime('now', '+8 hours', ?))
      `);
      ins.run(demoUser.id, demoUser.member_no, demoUser.name, '陈野 · 力量主教练', demoUser.pt_sessions + 1, '卧推起桥与落点轨迹优化（100kg×3）', '-6 days');
      ins.run(demoUser.id, demoUser.member_no, demoUser.name, '陈野 · 力量主教练', demoUser.pt_sessions, '硬拉锁定段发力与腹压呼吸巩固', '-2 days');
    }

    if (db.prepare('SELECT COUNT(*) AS c FROM body_metrics').get().c === 0) {
      const ins = db.prepare(`
        INSERT INTO body_metrics (user_id, weight_kg, body_fat_pct, muscle_kg, note, measured_at, created_at)
        VALUES (?, ?, ?, ?, ?, substr(datetime('now', '+8 hours', ?), 1, 10), datetime('now', '+8 hours', ?))
      `);
      ins.run(demoUser.id, 77.6, 15.8, 37.8, '周期前基线体测', '-30 days', '-30 days');
      ins.run(demoUser.id, 76.4, 14.2, 38.6, '力量增长且体脂下降 1.6%', '-3 days', '-3 days');
    }

    if (db.prepare('SELECT COUNT(*) AS c FROM workout_logs').get().c === 0) {
      const ins = db.prepare(`
        INSERT INTO workout_logs (user_id, muscle_key, exercise, weight_kg, reps, sets, volume_kg, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', '+8 hours', ?))
      `);
      ins.run(demoUser.id, 'chest', '平板杠铃卧推', 90, 6, 5, 2700, '-1 days');
      ins.run(demoUser.id, 'quads', '颈后杠铃深蹲', 130, 5, 5, 3250, '-3 days');
    }
  }
  // 为器械区补齐默认实拍展示图与介绍文案（已自定义过的绝不覆盖）
  const defaultZoneVisuals = [
    ['chest', '/assets/wt-hero-barbell.jpg', '配备专业竞赛级卧推架、上斜/平板推胸器与可调哑铃凳，轨迹顺滑稳固，专注胸部力量塑形。'],
    ['lats', '/assets/wt-iron-rack.jpg', '涵盖高位下拉、坐姿划船、助力引体与自由杠铃硬拉区，满足背部宽度与厚度全面训练。'],
    ['quads', '/assets/wt-athlete-strength.jpg', '专业深蹲架、哈克深蹲、倒蹬机与腿屈伸组合，提供稳固安全保护杆，练腿无顾虑。'],
    ['shoulders', '/assets/wt-iron-macro.jpg', '全套 2.5–60kg 滚花包胶哑铃墙、坐姿推肩与飞鸟器械，精准雕琢立体肩部线条。'],
    ['core', '/assets/wt-hero-barbell.jpg', '独立功能训练区配备龙门架、壶铃、悬垂举腿架与核心稳态垫，兼顾力量与体态核心。'],
  ];
  const fillZoneStmt = db.prepare(`
    UPDATE equipment_zones
    SET image_url = CASE WHEN image_url = '' THEN ? ELSE image_url END,
        description = CASE WHEN description = '' THEN ? ELSE description END
    WHERE muscle_key = ?
  `);
  defaultZoneVisuals.forEach(([k, img, desc]) => fillZoneStmt.run(img, desc, k));

  // 若卡种表尚未包含次卡方案，幂等补入「顽铁 10 次畅练卡」供门店直接使用或改价
  if (!db.prepare("SELECT id FROM plans WHERE code = 'times10'").get()) {
    db.prepare(`
      INSERT INTO plans (code, tag, name, price, unit, days_grant, pt_grant, card_type, times_grant, description, featured, enabled, sort_order)
      VALUES ('times10', 'FLEX PASS', '顽铁 10 次畅练卡', 299, '/10次', 180, 0, 'times', 10, '半年内灵活到店核销 10 次，进场扫码自动扣次，适合每周 1–2 练', 0, 1, 2)
    `).run();
  }
}

seedIfEmpty();

function sanitizeUser(row) {
  if (!row) return null;
  const sbd = Number((row.bench_kg + row.squat_kg + row.deadlift_kg).toFixed(1));
  return {
    id: row.id,
    memberNo: row.member_no,
    phone: row.phone,
    name: row.name,
    role: row.role,
    status: row.status || 'active',
    notes: row.notes || '',
    planName: row.plan_name,
    cardType: row.card_type || 'time',
    daysLeft: row.days_left,
    remainingTimes: Number(row.remaining_times || 0),
    ptSessions: row.pt_sessions,
    weeklyVolume: row.weekly_volume,
    streakDays: row.streak_days,
    rankPercent: row.rank_percent,
    benchKg: row.bench_kg,
    squatKg: row.squat_kg,
    deadliftKg: row.deadlift_kg,
    sbdTotal: sbd,
    hasWechatBound: Boolean(row.wx_openid),
    createdAt: row.created_at,
  };
}

module.exports = {
  db,
  DB_PATH,
  sanitizeUser,
  getBeijingDateStr,
  runDailyMembershipTick,
};
