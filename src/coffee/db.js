const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// 独立 SQLite 文件，与健身房 wt_wantie.sqlite 物理隔离
const COFFEE_DB_PATH = path.join(DATA_DIR, 'coffee.sqlite');
const db = new DatabaseSync(COFFEE_DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS coffee_store (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL DEFAULT 'WT·顽铁 coffee',
    english_name TEXT NOT NULL DEFAULT 'WT · WANTIE COFFEE',
    slogan TEXT NOT NULL DEFAULT '一杯咖啡，触及云端',
    sub_slogan TEXT NOT NULL DEFAULT '一杯咖啡，遇见更好的自己',
    profile_quote TEXT NOT NULL DEFAULT '一杯咖啡，让生活多一点诗意',
    footer_quote TEXT NOT NULL DEFAULT '好的咖啡 值得等待',
    address TEXT NOT NULL DEFAULT '云南省临沧市沧源县勐董镇辰鑫酒店右副楼二楼',
    hours TEXT NOT NULL DEFAULT '08:00 - 21:30',
    phone TEXT NOT NULL DEFAULT '15198955427',
    notice TEXT NOT NULL DEFAULT '扫码点单免排队 · 现磨现萃约 3–5 分钟出杯',
    promo_title TEXT NOT NULL DEFAULT '消费满 50 送 10',
    promo_subtitle TEXT NOT NULL DEFAULT '成为会员 享更多专属福利',
    promo_threshold REAL NOT NULL DEFAULT 50,
    promo_discount REAL NOT NULL DEFAULT 10,
    new_banner_title TEXT NOT NULL DEFAULT '新品上市',
    new_banner_item TEXT NOT NULL DEFAULT '桂花拿铁',
    new_banner_desc TEXT NOT NULL DEFAULT '花香与咖啡的美妙邂逅',
    new_banner_product_id INTEGER DEFAULT NULL,
    pickup_prefix TEXT NOT NULL DEFAULT 'A',
    last_order_date TEXT NOT NULL DEFAULT '',
    daily_seq INTEGER NOT NULL DEFAULT 0,
    wx_pay_mode TEXT NOT NULL DEFAULT 'auto', -- 'auto' | 'mock' | 'live'
    mini_review_mode INTEGER NOT NULL DEFAULT 0, -- 0: 正常在线点单 | 1: 过审展示模式（仅浏览菜单，到吧台下单）
    updated_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coffee_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'coffee',
    sort_order INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS coffee_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER NOT NULL REFERENCES coffee_categories(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    price REAL NOT NULL,
    original_price REAL DEFAULT NULL,
    image_url TEXT NOT NULL DEFAULT '/coffee/assets/item-latte.jpg',
    badge TEXT NOT NULL DEFAULT '',
    options_json TEXT NOT NULL DEFAULT '[]',
    is_recommended INTEGER NOT NULL DEFAULT 0,
    is_new INTEGER NOT NULL DEFAULT 0,
    is_available INTEGER NOT NULL DEFAULT 1,
    sales_count INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coffee_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_no TEXT UNIQUE NOT NULL,
    phone TEXT UNIQUE,
    openid TEXT UNIQUE,
    nickname TEXT NOT NULL DEFAULT '云边咖啡客',
    bio TEXT NOT NULL DEFAULT '品味生活，从一杯好咖啡开始 ☕',
    avatar TEXT NOT NULL DEFAULT '/coffee/assets/avatar-girl.jpg',
    password_hash TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'member', -- 'member' | 'admin'
    level_name TEXT NOT NULL DEFAULT '云端新客 Lv.1',
    points INTEGER NOT NULL DEFAULT 0,
    total_spent REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coffee_coupons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    min_spend REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 5,
    valid_days INTEGER NOT NULL DEFAULT 30,
    total_count INTEGER NOT NULL DEFAULT 500,
    claimed_count INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coffee_user_coupons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES coffee_users(id) ON DELETE CASCADE,
    coupon_id INTEGER REFERENCES coffee_coupons(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    min_spend REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 5,
    status TEXT NOT NULL DEFAULT 'unused', -- 'unused' | 'used' | 'expired'
    used_order_id INTEGER DEFAULT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coffee_favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES coffee_users(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES coffee_products(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours')),
    UNIQUE(user_id, product_id)
  );

  CREATE TABLE IF NOT EXISTS coffee_addresses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES coffee_users(id) ON DELETE CASCADE,
    contact_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    address TEXT NOT NULL,
    tag TEXT NOT NULL DEFAULT '公司',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coffee_tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_no TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    area TEXT NOT NULL DEFAULT '大厅窗边',
    seats INTEGER NOT NULL DEFAULT 2,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );

  CREATE TABLE IF NOT EXISTS coffee_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no TEXT UNIQUE NOT NULL,
    pickup_code TEXT NOT NULL,
    user_id INTEGER REFERENCES coffee_users(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL DEFAULT '云边咖啡客',
    customer_phone TEXT NOT NULL DEFAULT '',
    order_type TEXT NOT NULL DEFAULT 'pickup', -- 'dine_in' | 'pickup' | 'delivery'
    table_no TEXT NOT NULL DEFAULT '',
    address_text TEXT NOT NULL DEFAULT '',
    remark TEXT NOT NULL DEFAULT '',
    items_json TEXT NOT NULL DEFAULT '[]',
    item_count INTEGER NOT NULL DEFAULT 1,
    subtotal REAL NOT NULL DEFAULT 0,
    promo_discount REAL NOT NULL DEFAULT 0,
    user_coupon_id INTEGER DEFAULT NULL,
    coupon_discount REAL NOT NULL DEFAULT 0,
    pay_amount REAL NOT NULL DEFAULT 0,
    pay_status TEXT NOT NULL DEFAULT 'unpaid', -- 'unpaid' | 'paid' | 'refunded'
    pay_channel TEXT NOT NULL DEFAULT 'wechat_mock', -- 'wechat_jsapi' | 'wechat_h5' | 'wechat_mock' | 'counter'
    wx_prepay_id TEXT NOT NULL DEFAULT '',
    wx_transaction_id TEXT NOT NULL DEFAULT '',
    order_status TEXT NOT NULL DEFAULT 'pending_pay', -- 'pending_pay' | 'paid' | 'making' | 'ready' | 'completed' | 'cancelled' | 'refunded'
    paid_at TEXT DEFAULT NULL,
    ready_at TEXT DEFAULT NULL,
    completed_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now', '+8 hours'))
  );
`);

function getBeijingDateStr(now = new Date()) {
  const utcMs = now.getTime() + 8 * 3600 * 1000;
  return new Date(utcMs).toISOString().slice(0, 10);
}

function getBeijingDateTimeStr(now = new Date()) {
  const utcMs = now.getTime() + 8 * 3600 * 1000;
  return new Date(utcMs).toISOString().replace('T', ' ').slice(0, 19);
}

function addDaysBeijing(days) {
  const target = new Date(Date.now() + (days * 86400 + 8 * 3600) * 1000);
  return target.toISOString().slice(0, 10);
}

function computeMemberLevel(totalSpent) {
  const s = Number(totalSpent || 0);
  if (s >= 500) return '云边黑金 Lv.4';
  if (s >= 200) return '尊享会员 Lv.3';
  if (s >= 60) return '醇香会员 Lv.2';
  return '云端新客 Lv.1';
}

function nextPickupCode() {
  const today = getBeijingDateStr();
  const store = db.prepare('SELECT pickup_prefix, last_order_date, daily_seq FROM coffee_store WHERE id = 1').get();
  const prefix = (store?.pickup_prefix || 'A').toUpperCase().slice(0, 2);
  let seq = 1;
  if (store && store.last_order_date === today) {
    seq = Number(store.daily_seq || 0) + 1;
  }
  db.prepare('UPDATE coffee_store SET last_order_date = ?, daily_seq = ? WHERE id = 1').run(today, seq);
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

function generateOrderNo() {
  const today = getBeijingDateStr().replace(/-/g, '');
  const rnd = Math.floor(100000 + Math.random() * 900000);
  const ts = String(Date.now()).slice(-4);
  return `YB${today}${ts}${rnd}`;
}

function nextCoffeeMemberNo() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM coffee_users').get().c;
  for (let n = 1001 + count; n < 99999; n++) {
    const candidate = `YB-${n}`;
    if (!db.prepare('SELECT id FROM coffee_users WHERE member_no = ?').get(candidate)) {
      return candidate;
    }
  }
  return `YB-${Date.now().toString().slice(-6)}`;
}

const DEFAULT_COFFEE_OPTIONS = JSON.stringify([
  {
    key: 'temp',
    label: '温度选择',
    icon: 'cup',
    choices: [
      { label: '热饮', priceDelta: 0 },
      { label: '冰饮', priceDelta: 0 },
      { label: '少冰', priceDelta: 0 },
    ],
  },
  {
    key: 'sugar',
    label: '甜度选择',
    icon: 'sugar',
    choices: [
      { label: '不加糖', priceDelta: 0 },
      { label: '微糖', priceDelta: 0 },
      { label: '正常糖', priceDelta: 0 },
    ],
  },
  {
    key: 'extra',
    label: '风味定制',
    icon: 'spark',
    choices: [
      { label: '经典牛乳', priceDelta: 0 },
      { label: '换燕麦奶', priceDelta: 3 },
      { label: '加浓缩一份', priceDelta: 4 },
    ],
  },
]);

const DEFAULT_ICED_ONLY_OPTIONS = JSON.stringify([
  {
    key: 'temp',
    label: '冰度选择',
    icon: 'cup',
    choices: [
      { label: '标准冰', priceDelta: 0 },
      { label: '少冰', priceDelta: 0 },
      { label: '去冰', priceDelta: 0 },
    ],
  },
  {
    key: 'sugar',
    label: '甜度选择',
    icon: 'sugar',
    choices: [
      { label: '不加糖', priceDelta: 0 },
      { label: '微糖', priceDelta: 0 },
      { label: '正常糖', priceDelta: 0 },
    ],
  },
]);

const DEFAULT_TEA_OPTIONS = JSON.stringify([
  {
    key: 'temp',
    label: '温度选择',
    icon: 'cup',
    choices: [
      { label: '冰饮', priceDelta: 0 },
      { label: '少冰', priceDelta: 0 },
      { label: '热饮', priceDelta: 0 },
    ],
  },
  {
    key: 'sugar',
    label: '甜度选择',
    icon: 'sugar',
    choices: [
      { label: '不加糖', priceDelta: 0 },
      { label: '微糖', priceDelta: 0 },
      { label: '五分糖', priceDelta: 0 },
    ],
  },
]);

const DEFAULT_LIGHT_OPTIONS = JSON.stringify([
  {
    key: 'warm',
    label: '温度处理',
    icon: 'cup',
    choices: [
      { label: '现烤复热', priceDelta: 0 },
      { label: '常温打包', priceDelta: 0 },
    ],
  },
  {
    key: 'cut',
    label: '贴心服务',
    icon: 'spark',
    choices: [
      { label: '完整出品', priceDelta: 0 },
      { label: '帮忙对切', priceDelta: 0 },
    ],
  },
]);

function seedCoffeeIfEmpty() {
  const today = getBeijingDateStr();

  if (db.prepare('SELECT COUNT(*) AS c FROM coffee_store').get().c === 0) {
    db.prepare(`
      INSERT INTO coffee_store (
        id, name, english_name, slogan, sub_slogan, profile_quote, footer_quote,
        address, hours, phone, notice, promo_title, promo_subtitle, promo_threshold, promo_discount,
        new_banner_title, new_banner_item, new_banner_desc, pickup_prefix, last_order_date, daily_seq, wx_pay_mode
      ) VALUES (
        1, 'WT·顽铁 coffee', 'WT · WANTIE COFFEE', '一杯咖啡，触及云端', '一杯咖啡，遇见更好的自己',
        '一杯咖啡，让生活多一点诗意', '好的咖啡 值得等待',
        'WT·顽铁力量空间 1F 咖啡吧台', '08:00 - 21:30', '400-820-6688',
        '扫码点单免排队 · 现磨现萃约 3–5 分钟出杯',
        '消费满 50 送 10', '成为会员 享更多专属福利', 50, 10,
        '新品上市', '桂花拿铁', '花香与咖啡的美妙邂逅',
        'A', ?, 2, 'auto'
      )
    `).run(today);
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM coffee_categories').get().c === 0) {
    const ins = db.prepare('INSERT INTO coffee_categories (slug, name, icon, sort_order, enabled) VALUES (?, ?, ?, ?, 1)');
    ins.run('coffee', '咖啡', 'coffee', 1);
    ins.run('tea', '茶饮', 'tea', 2);
    ins.run('light', '轻食', 'light', 3);
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM coffee_products').get().c === 0) {
    const catCoffee = db.prepare("SELECT id FROM coffee_categories WHERE slug = 'coffee'").get().id;
    const catTea = db.prepare("SELECT id FROM coffee_categories WHERE slug = 'tea'").get().id;
    const catLight = db.prepare("SELECT id FROM coffee_categories WHERE slug = 'light'").get().id;

    const ins = db.prepare(`
      INSERT INTO coffee_products
        (category_id, name, subtitle, description, price, original_price, image_url, badge, options_json, is_recommended, is_new, is_available, sales_count, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);

    ins.run(
      catCoffee, '招牌拿铁', '绵密奶泡 · 经典之作',
      '精选优质咖啡豆，搭配新鲜牛奶，绵密奶泡与醇厚咖啡完美融合，口感顺滑，是我们最受欢迎的经典之作。',
      18, 22, '/coffee/assets/item-latte.jpg', '招牌', DEFAULT_COFFEE_OPTIONS, 0, 0, 326, 1
    );
    ins.run(
      catCoffee, '美式咖啡', '甘醇清爽 · 零脂提神',
      '采用中深烘精品拼配豆现磨萃取，入口微苦回甘，带着淡淡烤坚果与黑巧尾韵，清爽无负担。',
      16, 18, '/coffee/assets/item-americano.jpg', '人气', DEFAULT_COFFEE_OPTIONS, 0, 0, 289, 2
    );
    ins.run(
      catCoffee, '冰拿铁', '醇香丝滑 清爽不腻',
      '冷萃感双份浓缩缓缓注入冰鲜牛乳，层次分明，搅拌后呈现丝绒般顺滑奶咖风味。',
      16, 20, '/coffee/assets/item-iced-latte.jpg', '推荐', DEFAULT_ICED_ONLY_OPTIONS, 1, 0, 412, 3
    );
    ins.run(
      catCoffee, '焦糖玛奇朵', '香甜丝滑 经典之选',
      '绵密奶泡之上轻淋手作海盐焦糖酱，香甜焦糖与意式浓缩交织，治愈午后疲惫。',
      18, 22, '/coffee/assets/item-caramel.jpg', '推荐', DEFAULT_COFFEE_OPTIONS, 1, 0, 275, 4
    );
    ins.run(
      catCoffee, '冷萃咖啡', '低温慢萃 清新回甘',
      '甄选埃塞俄比亚水洗单品豆，14 小时低温慢速萃取，低酸顺滑，带着柑橘与白花清香。',
      15, 19, '/coffee/assets/item-americano.jpg', '推荐', DEFAULT_ICED_ONLY_OPTIONS, 1, 0, 238, 5
    );
    const osmanthus = ins.run(
      catCoffee, '桂花拿铁', '花香与咖啡的美妙邂逅',
      '秋日限定金桂蜜融入醇厚丝绒拿铁，表层轻撒烘干金桂花瓣，第一口是温柔花香，余韵是柔和奶咖。',
      22, 26, '/coffee/assets/osmanthus-latte.jpg', '新品', DEFAULT_COFFEE_OPTIONS, 0, 1, 194, 6
    );
    ins.run(
      catCoffee, '香草拿铁', '马达加斯加香草温柔甜香',
      '天然香草荚熬制风味糖浆搭配现磨浓缩与新鲜热奶，柔和甜润，香气宜人。',
      20, 24, '/coffee/assets/item-caramel.jpg', '', DEFAULT_COFFEE_OPTIONS, 0, 0, 162, 7
    );
    ins.run(
      catCoffee, '冰滴咖啡', '限量慢滴 · 琥珀醇香',
      '每日限量 20 杯，冰水逐滴滴滤 8 小时，风味纯净通透，呈现酒香与莓果甜感。',
      21, 25, '/coffee/assets/item-americano.jpg', '限量', DEFAULT_ICED_ONLY_OPTIONS, 0, 0, 121, 8
    );
    ins.run(
      catCoffee, '澳白咖啡', '双份精萃 · 丝绒微泡',
      '采用 Ristretto 精萃双份浓缩与轻薄丝绒微奶泡，咖啡风味更突出，奶香浓醇细腻。',
      19, 22, '/coffee/assets/item-latte.jpg', '', DEFAULT_COFFEE_OPTIONS, 0, 0, 208, 9
    );

    ins.run(
      catTea, '白桃乌龙冰茶', '鲜甜桃香 · 炭焙清雅',
      '高山炭焙乌龙现萃茶底，加入蜜桃果肉与少量冰块，入口满是阳光桃香，清甜解腻。',
      18, 22, '/coffee/assets/item-tea.jpg', '招牌', DEFAULT_TEA_OPTIONS, 0, 0, 185, 10
    );
    ins.run(
      catTea, '桂花冷泡乌龙', '清冽花香 · 零糖零卡',
      '精选四季春乌龙与干桂花 12 小时冷泡，汤色金黄透亮，不加糖也自带自然回甘。',
      15, 18, '/coffee/assets/item-tea.jpg', '清爽', DEFAULT_TEA_OPTIONS, 0, 0, 147, 11
    );

    ins.run(
      catLight, '法式现烤牛角可颂', '法国发酵黄油 · 酥脆分层',
      '每日清晨门店现烤，蜂窝组织轻盈蓬松，咬下满口天然乳脂焦香，搭配美式或拿铁绝佳。',
      16, 19, '/coffee/assets/item-lightfood.jpg', '手作', DEFAULT_LIGHT_OPTIONS, 0, 0, 219, 12
    );
    ins.run(
      catLight, '焦糖半熟巴斯克', '绵密芝士 · 微苦焦香',
      '进口奶油芝士高温烘焙，表层焦香微苦，内里丝滑细腻，甜而不腻的治愈系甜点。',
      24, 28, '/coffee/assets/item-lightfood.jpg', '人气', DEFAULT_LIGHT_OPTIONS, 0, 0, 168, 13
    );

    db.prepare('UPDATE coffee_store SET new_banner_product_id = ? WHERE id = 1').run(osmanthus.lastInsertRowid);
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM coffee_users').get().c === 0) {
    const adminPass = process.env.COFFEE_ADMIN_PASSWORD || 'yb2026';
    const ins = db.prepare(`
      INSERT INTO coffee_users (member_no, phone, nickname, bio, avatar, password_hash, role, level_name, points, total_spent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    ins.run(
      'YB-0001', 'coffee_admin', 'WT·顽铁 coffee 主理人', '用心做好每一杯 WT·顽铁 coffee',
      '/coffee/assets/logo-wt-icon.png', hashPassword(adminPass), 'admin', '主理人', 9999, 0
    );
    ins.run(
      'YB-1001', '13800138888', '咖啡小爱', '品味生活，从一杯好咖啡开始 ☕',
      '/coffee/assets/avatar-girl.jpg', hashPassword('123456'), 'member', '尊享会员 Lv.3', 360, 268
    );
  }

  const demoUser = db.prepare("SELECT * FROM coffee_users WHERE phone = '13800138888'").get();

  if (db.prepare('SELECT COUNT(*) AS c FROM coffee_coupons').get().c === 0) {
    const ins = db.prepare(`
      INSERT INTO coffee_coupons (title, subtitle, min_spend, discount, valid_days, total_count, claimed_count, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `);
    const c1 = ins.run('会员专享满 50 减 10', '全场饮品与轻食通用', 50, 10, 30, 500, 1);
    const c2 = ins.run('午后暖心立减 5 元', '满 20 元可用 · 招牌拿铁立省', 20, 5, 15, 500, 1);
    ins.run('新客首单立减 3 元', '无门槛通用 · 欢迎来到 WT·顽铁 coffee', 0, 3, 30, 1000, 0);

    if (demoUser) {
      const uIns = db.prepare(`
        INSERT INTO coffee_user_coupons (user_id, coupon_id, title, min_spend, discount, status, expires_at)
        VALUES (?, ?, ?, ?, ?, 'unused', ?)
      `);
      uIns.run(demoUser.id, c1.lastInsertRowid, '会员专享满 50 减 10', 50, 10, addDaysBeijing(30));
      uIns.run(demoUser.id, c2.lastInsertRowid, '午后暖心立减 5 元', 20, 5, addDaysBeijing(15));
    }
  }

  if (demoUser && db.prepare('SELECT COUNT(*) AS c FROM coffee_favorites').get().c === 0) {
    const prods = db.prepare("SELECT id FROM coffee_products WHERE name IN ('招牌拿铁', '桂花拿铁', '冰拿铁')").all();
    const ins = db.prepare('INSERT OR IGNORE INTO coffee_favorites (user_id, product_id) VALUES (?, ?)');
    prods.forEach((p) => ins.run(demoUser.id, p.id));
  }

  if (demoUser && db.prepare('SELECT COUNT(*) AS c FROM coffee_addresses').get().c === 0) {
    db.prepare(`
      INSERT INTO coffee_addresses (user_id, contact_name, phone, address, tag, is_default)
      VALUES (?, '顽铁咖友', '13800138888', '沧源县勐董镇辰鑫酒店右副楼二楼 WT·顽铁', '门店', 1)
    `).run(demoUser.id);
  }

  if (db.prepare('SELECT COUNT(*) AS c FROM coffee_tables').get().c === 0) {
    const ins = db.prepare('INSERT INTO coffee_tables (table_no, label, area, seats, active) VALUES (?, ?, ?, ?, 1)');
    ins.run('A01', '窗边双人座', '阳光窗景区', 2);
    ins.run('A02', '窗边双人座', '阳光窗景区', 2);
    ins.run('A03', '云端卡座', '大厅舒适区', 4);
    ins.run('B01', '吧台高脚座', '手冲吧台区', 1);
    ins.run('B02', '庭院露台座', '户外花园', 4);
    ins.run('VIP1', '静谧阅读间', '安静办公区', 6);
  }

  if (demoUser && db.prepare('SELECT COUNT(*) AS c FROM coffee_orders').get().c === 0) {
    const latte = db.prepare("SELECT * FROM coffee_products WHERE name = '招牌拿铁'").get();
    const osmanthus = db.prepare("SELECT * FROM coffee_products WHERE name = '桂花拿铁'").get();
    if (latte && osmanthus) {
      const items1 = [
        {
          productId: osmanthus.id,
          name: osmanthus.name,
          imageUrl: osmanthus.image_url,
          specs: '热饮 / 微糖 / 经典牛乳',
          unitPrice: osmanthus.price,
          quantity: 1,
          lineTotal: osmanthus.price,
        },
      ];
      const items2 = [
        {
          productId: latte.id,
          name: latte.name,
          imageUrl: latte.image_url,
          specs: '热饮 / 不加糖 / 经典牛乳',
          unitPrice: latte.price,
          quantity: 1,
          lineTotal: latte.price,
        },
      ];
      const nowStr = getBeijingDateTimeStr();
      db.prepare(`
        INSERT INTO coffee_orders
          (order_no, pickup_code, user_id, customer_name, customer_phone, order_type, table_no, remark, items_json, item_count, subtotal, promo_discount, coupon_discount, pay_amount, pay_status, pay_channel, order_status, paid_at, created_at)
        VALUES (?, 'A001', ?, '咖啡小爱', '13800138888', 'dine_in', 'A03', '桂花多撒一点点谢谢', ?, 1, 22, 0, 0, 22, 'paid', 'wechat_mock', 'making', ?, ?)
      `).run(generateOrderNo(), demoUser.id, JSON.stringify(items1), nowStr, nowStr);

      db.prepare(`
        INSERT INTO coffee_orders
          (order_no, pickup_code, user_id, customer_name, customer_phone, order_type, table_no, remark, items_json, item_count, subtotal, promo_discount, coupon_discount, pay_amount, pay_status, pay_channel, order_status, paid_at, ready_at, completed_at, created_at)
        VALUES (?, 'A002', ?, '咖啡小爱', '13800138888', 'pickup', '', '打包带走', ?, 1, 18, 0, 0, 18, 'paid', 'wechat_mock', 'completed', datetime('now', '+8 hours', '-2 hours'), datetime('now', '+8 hours', '-115 minutes'), datetime('now', '+8 hours', '-110 minutes'), datetime('now', '+8 hours', '-2 hours'))
      `).run(generateOrderNo(), demoUser.id, JSON.stringify(items2));
    }
  }
  // 安全幂等列迁移：新增小程序提审合规展示开关 mini_review_mode
  const storeCols = db.prepare('PRAGMA table_info(coffee_store)').all().map((c) => c.name);
  if (!storeCols.includes('mini_review_mode')) {
    db.exec('ALTER TABLE coffee_store ADD COLUMN mini_review_mode INTEGER NOT NULL DEFAULT 0');
  }

  // 安全幂等迁移：若线上已有库仍使用旧示范品牌名/地址，自动升级为 WT·顽铁 coffee 沧源店
  db.prepare(`
    UPDATE coffee_store
    SET name = CASE WHEN name = '云边咖啡' THEN 'WT·顽铁 coffee' ELSE name END,
        english_name = CASE WHEN english_name = 'YUNBIAN COFFEE' OR english_name = '' THEN 'WT · WANTIE COFFEE' ELSE english_name END,
        address = CASE WHEN address IN ('云边慢生活街区 18 号一楼转角', 'WT·顽铁力量空间 1F 咖啡吧台') THEN '云南省临沧市沧源县勐董镇辰鑫酒店右副楼二楼' ELSE address END,
        phone = CASE WHEN phone = '400-820-6688' THEN '15198955427' ELSE phone END
    WHERE id = 1
  `).run();
  db.prepare(`
    UPDATE coffee_coupons
    SET subtitle = '无门槛通用 · 欢迎来到 WT·顽铁 coffee'
    WHERE subtitle LIKE '%云边咖啡%'
  `).run();
  db.prepare(`
    UPDATE coffee_users
    SET avatar = '/coffee/assets/logo-wt-icon.png'
    WHERE avatar = '/coffee/assets/logo-cloud.jpg'
  `).run();
}

seedCoffeeIfEmpty();

function sanitizeCoffeeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    memberNo: row.member_no,
    phone: row.phone || '',
    hasOpenid: Boolean(row.openid),
    nickname: row.nickname,
    bio: row.bio,
    avatar: row.avatar,
    role: row.role,
    levelName: row.level_name,
    points: row.points,
    totalSpent: Number(row.total_spent || 0),
    createdAt: row.created_at,
  };
}

function parseJsonSafe(str, fallback = []) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

module.exports = {
  db,
  COFFEE_DB_PATH,
  getBeijingDateStr,
  getBeijingDateTimeStr,
  addDaysBeijing,
  computeMemberLevel,
  nextPickupCode,
  generateOrderNo,
  nextCoffeeMemberNo,
  sanitizeCoffeeUser,
  parseJsonSafe,
  DEFAULT_COFFEE_OPTIONS,
};
