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
    current_people INTEGER NOT NULL DEFAULT 18,
    max_capacity INTEGER NOT NULL DEFAULT 60,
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
    role TEXT NOT NULL DEFAULT 'member', -- 'member' | 'admin'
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

  CREATE TABLE IF NOT EXISTS classes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day_offset INTEGER NOT NULL DEFAULT 0, -- 0=今天, 1=明天, 2=后天
    day_label TEXT NOT NULL,
    time_range TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL, -- 'group' | 'pt' | 'rehab'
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
    description TEXT NOT NULL,
    featured INTEGER NOT NULL DEFAULT 0,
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
`);

function seedIfEmpty() {
  const storeCount = db.prepare('SELECT COUNT(*) AS c FROM store_status').get().c;
  if (storeCount === 0) {
    db.prepare(`
      INSERT INTO store_status (id, name, address, current_people, max_capacity)
      VALUES (1, 'WT·顽铁 静安旗舰', '静安核心商圈 24H 极简铁馆', 18, 60)
    `).run();
  }

  const zoneCount = db.prepare('SELECT COUNT(*) AS c FROM equipment_zones').get().c;
  if (zoneCount === 0) {
    const insertZone = db.prepare(`
      INSERT INTO equipment_zones (muscle_key, label_zh, title, rack_name, free_count, total_count, preset_moves, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const zones = [
      ['chest', '胸', '胸大肌 Chest', 'Hammer 奥杆卧推凳', 3, 4, '平板杠铃卧推 4×6 · 上斜哑铃推举 4×10', 1],
      ['lats', '背', '背阔肌 Lats', '高位下拉 & 负重引体区', 4, 5, '负重引体 4×8 · 杠铃俯身划船 4×10', 2],
      ['quads', '腿', '股四头肌 Quads', 'Eleiko IPF 竞赛深蹲架', 4, 6, '颈后杠铃深蹲 5×5 · 哈克深蹲 4×10', 3],
      ['shoulders', '肩', '三角肌 Shoulders', '纯黑滚花哑铃墙 2.5–60kg', 8, 10, '坐姿推举 4×10 · 侧平举递减 4×15', 4],
      ['core', '核心', '核心腹肌 Core', '功能铁区 B 悬垂架', 4, 4, '悬垂举腿 4×12 · 龙门架抗旋推举 3×12', 5],
    ];
    for (const z of zones) insertZone.run(...z);
  }

  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (userCount === 0) {
    const adminPass = process.env.ADMIN_PASSWORD || 'wt2026';
    const insertUser = db.prepare(`
      INSERT INTO users (member_no, phone, name, password_hash, role, plan_name, days_left, pt_sessions, weekly_volume, streak_days, rank_percent, bench_kg, squat_kg, deadlift_kg)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertUser.run('WT-0001', 'admin', 'WT 店长', hashPassword(adminPass), 'admin', '黑曜管理权限', 999, 0, 0, 30, 1, 110, 150, 190);
    insertUser.run('WT-0418', '13800138000', '陈默', hashPassword('123456'), 'member', 'OBSIDIAN PASS · 黑曜年卡', 214, 6, 34200, 12, 8, 102.5, 145.0, 185.0);
    insertUser.run('WT-0421', '13900139000', '顾言', hashPassword('123456'), 'member', '顽铁月度畅练卡', 14, 2, 18600, 6, 22, 85.0, 120.0, 155.0);
    insertUser.run('WT-0435', '13700137000', '林屿', hashPassword('123456'), 'member', '黑曜年卡', 302, 10, 26400, 9, 14, 70.0, 105.0, 130.0);
  }

  const classCount = db.prepare('SELECT COUNT(*) AS c FROM classes').get().c;
  if (classCount === 0) {
    const insertClass = db.prepare(`
      INSERT INTO classes (day_offset, day_label, time_range, title, category, coach, room, capacity, booked_count, checked_in_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertClass.run(0, '今天', '19:00–19:50', 'SBD 力量技术精雕小班', 'group', '陈野 · 力量主教练', '自由铁区 A', 8, 6, 4);
    insertClass.run(0, '今天', '20:15–21:05', '高强度心肺代谢循环', 'group', '陆川 · 体能认证师', '功能铁区 B', 10, 6, 2);
    insertClass.run(0, '今天', '21:15–22:00', '深度筋膜与肩髋恢复', 'rehab', '林溪 · 运动康复师', '静谧恢复室', 8, 8, 0);
    insertClass.run(1, '明天', '18:30–19:30', '1v1 三大项动作精雕私教', 'pt', '陈野 · 力量主教练', '私教专属台 02', 1, 0, 0);
    insertClass.run(1, '明天', '19:45–20:35', '臀腿后链力量专项', 'group', '陆川 · 体能认证师', '自由铁区 A', 8, 3, 0);

    // Default booking for demo member 陈默
    const demoUser = db.prepare("SELECT id FROM users WHERE phone = '13800138000'").get();
    const firstClass = db.prepare('SELECT id FROM classes ORDER BY id ASC LIMIT 1').get();
    if (demoUser && firstClass) {
      db.prepare("INSERT OR IGNORE INTO bookings (user_id, class_id, status) VALUES (?, ?, 'booked')").run(demoUser.id, firstClass.id);
    }
  }

  const planCount = db.prepare('SELECT COUNT(*) AS c FROM plans').get().c;
  if (planCount === 0) {
    const insertPlan = db.prepare(`
      INSERT INTO plans (code, tag, name, price, unit, description, featured, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertPlan.run('single', 'SINGLE PASS', '单日体验通行', 39, '/ 24H', '24H 内不限次扫码进出，体验全馆竞赛器械与洗浴。', 0, 1);
    insertPlan.run('monthly', 'MONTHLY TITANIUM', '顽铁月度畅练卡', 268, '/ 月', '全馆 24H 畅练 + 肌群实时查器械 + 免费力量精雕小班，随时可停。', 1, 2);
    insertPlan.run('annual', 'ANNUAL OBSIDIAN', '黑曜限量年卡', 2480, '/ 年', '折合 ¥206/月 · 赠 4 次深度体测 + 45 天弹性请假停卡 + 专属徽章。', 0, 3);
    insertPlan.run('pt12', '1v1 COACHING', '三大项力量私教 12 节', 3600, '/ 12节', '主教练 1v1 周期化力量精雕，含每次动作复盘与体态评估。', 0, 4);
  }

  const leadCount = db.prepare('SELECT COUNT(*) AS c FROM leads').get().c;
  if (leadCount === 0) {
    db.prepare(`
      INSERT INTO leads (name, phone, plan_interest, source, note, status)
      VALUES ('周嘉诚', '13611223344', '单日体验通行 ¥39', 'site', '想周六下午来体验深蹲架区', 'new')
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
    planName: row.plan_name,
    daysLeft: row.days_left,
    ptSessions: row.pt_sessions,
    weeklyVolume: row.weekly_volume,
    streakDays: row.streak_days,
    rankPercent: row.rank_percent,
    benchKg: row.bench_kg,
    squatKg: row.squat_kg,
    deadliftKg: row.deadlift_kg,
    sbdTotal: sbd,
    createdAt: row.created_at,
  };
}

module.exports = {
  db,
  DB_PATH,
  sanitizeUser,
};
