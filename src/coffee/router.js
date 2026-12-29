const fs = require('node:fs');
const path = require('node:path');
const {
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
} = require('./db');
const { hashPassword, verifyPassword, signCoffeeToken, verifyCoffeeToken } = require('./auth');
const wxpay = require('./wxpay');

const COFFEE_PUBLIC_DIR = path.join(__dirname, '..', '..', 'public', 'coffee');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readRawBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('INVALID_JSON');
  }
}

function serveCoffeeStatic(res, filePath) {
  const safePath = path.normalize(filePath);
  if (!safePath.startsWith(COFFEE_PUBLIC_DIR)) {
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
  const cacheControl = ext === '.jpg' || ext === '.png' || ext === '.webp' || ext === '.svg'
    ? 'public, max-age=604800'
    : 'no-cache';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': cacheControl });
  fs.createReadStream(safePath).pipe(res);
}

function getWxCloudOpenId(req) {
  const raw = String(req.headers['x-wx-openid'] || '').trim();
  return raw.length >= 8 ? raw : '';
}

function getMiniClientKey(req) {
  const raw = String(req.headers['x-wt-client-id'] || '').trim();
  return /^wtc_[a-zA-Z0-9_-]{12,64}$/.test(raw) ? `client:${raw}` : '';
}

function findOrCreateWechatCoffeeUser(openid) {
  if (!openid) return null;
  let user = db.prepare('SELECT * FROM coffee_users WHERE openid = ?').get(openid);
  if (user) return user;
  const memberNo = nextCoffeeMemberNo();
  const info = db.prepare(`
    INSERT INTO coffee_users (member_no, openid, nickname, bio, role, level_name, points, total_spent)
    VALUES (?, ?, ?, '品味生活，从一杯好咖啡开始 ☕', 'member', '云端新客 Lv.1', 20, 0)
  `).run(memberNo, openid, `顽铁咖友 ${memberNo.slice(-4)}`);
  const userId = info.lastInsertRowid;
  // 为新微信顾客自动发一张新人欢迎券
  try {
    const welcomeCoupon = db.prepare('SELECT * FROM coffee_coupons WHERE enabled = 1 ORDER BY min_spend ASC LIMIT 1').get();
    if (welcomeCoupon) {
      db.prepare(`
        INSERT INTO coffee_user_coupons (user_id, coupon_id, title, min_spend, discount, status, expires_at)
        VALUES (?, ?, ?, ?, ?, 'unused', ?)
      `).run(userId, welcomeCoupon.id, welcomeCoupon.title, welcomeCoupon.min_spend, welcomeCoupon.discount, addDaysBeijing(welcomeCoupon.valid_days));
      db.prepare('UPDATE coffee_coupons SET claimed_count = claimed_count + 1 WHERE id = ?').run(welcomeCoupon.id);
    }
  } catch (e) {}
  return db.prepare('SELECT * FROM coffee_users WHERE id = ?').get(userId);
}

function getAuthCoffeeUser(req) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const payload = verifyCoffeeToken(match[1]);
  if (!payload || !payload.uid) return null;
  return db.prepare('SELECT * FROM coffee_users WHERE id = ?').get(payload.uid) || null;
}

function getEffectiveCoffeeUser(req) {
  const authed = getAuthCoffeeUser(req);
  if (authed) return authed;
  const wxOpenid = getWxCloudOpenId(req) || getMiniClientKey(req);
  if (wxOpenid) return findOrCreateWechatCoffeeUser(wxOpenid);
  return db.prepare("SELECT * FROM coffee_users WHERE phone = '13800138888'").get() || null;
}

function formatProduct(row, assetPrefix = '/coffee') {
  let imageUrl = row.image_url || '/coffee/assets/item-latte.jpg';
  if (assetPrefix === '' && imageUrl.startsWith('/coffee/')) {
    imageUrl = imageUrl.slice('/coffee'.length);
  }
  return {
    id: row.id,
    categoryId: row.category_id,
    name: row.name,
    subtitle: row.subtitle,
    description: row.description,
    price: Number(row.price),
    originalPrice: row.original_price ? Number(row.original_price) : null,
    imageUrl,
    badge: row.badge || '',
    options: parseJsonSafe(row.options_json, []),
    isRecommended: Boolean(row.is_recommended),
    isNew: Boolean(row.is_new),
    isAvailable: Boolean(row.is_available),
    salesCount: Number(row.sales_count || 0),
    sortOrder: Number(row.sort_order || 0),
  };
}

function formatOrder(row) {
  return {
    id: row.id,
    orderNo: row.order_no,
    pickupCode: row.pickup_code,
    userId: row.user_id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    orderType: row.order_type,
    tableNo: row.table_no,
    addressText: row.address_text,
    remark: row.remark,
    items: parseJsonSafe(row.items_json, []),
    itemCount: Number(row.item_count || 0),
    subtotal: Number(row.subtotal || 0),
    promoDiscount: Number(row.promo_discount || 0),
    userCouponId: row.user_coupon_id,
    couponDiscount: Number(row.coupon_discount || 0),
    payAmount: Number(row.pay_amount || 0),
    payStatus: row.pay_status,
    payChannel: row.pay_channel,
    wxTransactionId: row.wx_transaction_id || '',
    orderStatus: row.order_status,
    paidAt: row.paid_at,
    readyAt: row.ready_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

function getExternalOrigin(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
  return `${proto}://${host}`;
}

function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (fwd) return fwd;
  return (req.socket?.remoteAddress || '127.0.0.1').replace(/^::ffff:/, '');
}

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * 幂等标记订单支付成功：更新订单、核销优惠券、累计销量、加积分并自动升级会员等级
 */
function markOrderPaidIdempotent(orderId, { payChannel, wxTransactionId = '' } = {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const order = db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(orderId);
    if (!order) {
      db.exec('ROLLBACK');
      return null;
    }
    if (order.pay_status === 'paid') {
      db.exec('COMMIT');
      return order;
    }
    const nowStr = getBeijingDateTimeStr();
    db.prepare(`
      UPDATE coffee_orders
      SET pay_status = 'paid',
          pay_channel = COALESCE(NULLIF(?, ''), pay_channel),
          wx_transaction_id = COALESCE(NULLIF(?, ''), wx_transaction_id),
          order_status = CASE WHEN order_status = 'pending_pay' THEN 'paid' ELSE order_status END,
          paid_at = ?
      WHERE id = ?
    `).run(payChannel || '', wxTransactionId || '', nowStr, orderId);

    if (order.user_coupon_id) {
      db.prepare(`
        UPDATE coffee_user_coupons SET status = 'used', used_order_id = ?
        WHERE id = ? AND status = 'unused'
      `).run(orderId, order.user_coupon_id);
    }

    const items = parseJsonSafe(order.items_json, []);
    const bumpSales = db.prepare('UPDATE coffee_products SET sales_count = sales_count + ? WHERE id = ?');
    for (const item of items) {
      if (item.productId) {
        bumpSales.run(Math.max(1, Number(item.quantity || 1)), item.productId);
      }
    }

    if (order.user_id) {
      const user = db.prepare('SELECT * FROM coffee_users WHERE id = ?').get(order.user_id);
      if (user) {
        const nextSpent = Number((Number(user.total_spent || 0) + Number(order.pay_amount || 0)).toFixed(2));
        const earnedPoints = Math.max(1, Math.floor(Number(order.pay_amount || 0)));
        const nextPoints = Number(user.points || 0) + earnedPoints;
        const nextLevel = user.role === 'admin' ? user.level_name : computeMemberLevel(nextSpent);
        db.prepare(`
          UPDATE coffee_users SET total_spent = ?, points = ?, level_name = ? WHERE id = ?
        `).run(nextSpent, nextPoints, nextLevel, user.id);
      }
    }

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(orderId);
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

/**
 * 归一化路由：既支持共享域名子路径 (/coffee, /coffee/admin, /coffee/api/*)
 * 又支持独立咖啡域名 (COFFEE_HOST 指向 /, /admin, /api/*)
 */
async function handleCoffeeRequest(req, res, urlObj, { isDedicatedHost = false } = {}) {
  const method = req.method;
  const rawPath = urlObj.pathname;
  const basePrefix = isDedicatedHost ? '' : '/coffee';

  let subPath = rawPath;
  if (!isDedicatedHost) {
    if (subPath === '/coffee') subPath = '/';
    else if (subPath.startsWith('/coffee/')) subPath = subPath.slice('/coffee'.length);
  }

  // ==================== STATIC PAGES & ASSETS ====================
  if (!subPath.startsWith('/api/')) {
    // 规范化目录斜杠，确保相对路径资源（styles.css / assets/*）100% 命中咖啡目录
    if (!isDedicatedHost && rawPath === '/coffee') {
      res.writeHead(302, { Location: `/coffee/${urlObj.search || ''}` });
      return res.end();
    }
    if (subPath === '/admin/') {
      const targetLoc = isDedicatedHost ? `/admin${urlObj.search || ''}` : `/coffee/admin${urlObj.search || ''}`;
      res.writeHead(302, { Location: targetLoc });
      return res.end();
    }
    if (subPath === '/' || subPath === '/index.html') {
      return serveCoffeeStatic(res, path.join(COFFEE_PUBLIC_DIR, 'index.html'));
    }
    if (subPath === '/admin' || subPath === '/admin.html') {
      return serveCoffeeStatic(res, path.join(COFFEE_PUBLIC_DIR, 'admin.html'));
    }
    const target = path.join(COFFEE_PUBLIC_DIR, subPath.replace(/^\/+/, ''));
    return serveCoffeeStatic(res, target);
  }

  // ==================== PUBLIC & CUSTOMER APIs ====================

  // 1. Health Check
  if (method === 'GET' && subPath === '/api/health') {
    const store = db.prepare('SELECT name, wx_pay_mode FROM coffee_store WHERE id = 1').get();
    const orderCount = db.prepare('SELECT COUNT(*) AS c FROM coffee_orders').get().c;
    return sendJson(res, 200, {
      status: 'ok',
      service: 'yunbian-coffee',
      storeName: store?.name || 'WT·顽铁 coffee',
      orderCount,
      wxPay: wxpay.getWechatPayStatus(store?.wx_pay_mode || 'auto').effectiveMode,
    });
  }

  // 2. Customer Bootstrap
  if (method === 'GET' && subPath === '/api/bootstrap') {
    const store = db.prepare('SELECT * FROM coffee_store WHERE id = 1').get();
    const categories = db.prepare('SELECT * FROM coffee_categories WHERE enabled = 1 ORDER BY sort_order ASC, id ASC').all();
    const products = db.prepare('SELECT * FROM coffee_products WHERE is_available = 1 ORDER BY sort_order ASC, id ASC')
      .all()
      .map((p) => formatProduct(p, basePrefix));
    const user = getEffectiveCoffeeUser(req);
    const isDemoGuest = !getAuthCoffeeUser(req);
    const today = getBeijingDateStr();

    const availableCoupons = db.prepare(`
      SELECT * FROM coffee_coupons WHERE enabled = 1 AND claimed_count < total_count ORDER BY discount DESC, id ASC
    `).all();

    const myCoupons = user
      ? db.prepare(`
          SELECT * FROM coffee_user_coupons
          WHERE user_id = ?
          ORDER BY CASE status WHEN 'unused' THEN 0 ELSE 1 END, id DESC
        `).all(user.id).map((c) => ({
          id: c.id,
          couponId: c.coupon_id,
          title: c.title,
          minSpend: Number(c.min_spend),
          discount: Number(c.discount),
          status: c.status === 'unused' && c.expires_at < today ? 'expired' : c.status,
          expiresAt: c.expires_at,
        }))
      : [];

    const favoriteIds = user
      ? db.prepare('SELECT product_id FROM coffee_favorites WHERE user_id = ?').all(user.id).map((r) => r.product_id)
      : [];

    const addresses = user
      ? db.prepare('SELECT * FROM coffee_addresses WHERE user_id = ? ORDER BY is_default DESC, id DESC').all(user.id).map((a) => ({
          id: a.id,
          contactName: a.contact_name,
          phone: a.phone,
          address: a.address,
          tag: a.tag,
          isDefault: Boolean(a.is_default),
        }))
      : [];

    const myOrders = user
      ? db.prepare('SELECT * FROM coffee_orders WHERE user_id = ? ORDER BY id DESC LIMIT 30').all(user.id).map(formatOrder)
      : [];

    const tables = db.prepare('SELECT table_no AS tableNo, label, area, seats FROM coffee_tables WHERE active = 1 ORDER BY id ASC').all();
    const reqTable = String(urlObj.searchParams.get('table') || '').trim().toUpperCase();
    const matchedTable = reqTable ? tables.find((t) => t.tableNo.toUpperCase() === reqTable) || { tableNo: reqTable, label: `${reqTable} 桌`, area: '堂食区', seats: 2 } : null;

    const payStatus = wxpay.getWechatPayStatus(store.wx_pay_mode);
    const safeUser = sanitizeCoffeeUser(user);
    if (safeUser && basePrefix === '' && safeUser.avatar.startsWith('/coffee/')) {
      safeUser.avatar = safeUser.avatar.slice('/coffee'.length);
    }

    return sendJson(res, 200, {
      basePrefix,
      store: {
        name: store.name,
        englishName: store.english_name,
        slogan: store.slogan,
        subSlogan: store.sub_slogan,
        profileQuote: store.profile_quote,
        footerQuote: store.footer_quote,
        address: store.address,
        hours: store.hours,
        phone: store.phone,
        notice: store.notice,
        promoTitle: store.promo_title,
        promoSubtitle: store.promo_subtitle,
        promoThreshold: Number(store.promo_threshold || 0),
        promoDiscount: Number(store.promo_discount || 0),
        newBannerTitle: store.new_banner_title,
        newBannerItem: store.new_banner_item,
        newBannerDesc: store.new_banner_desc,
        newBannerProductId: store.new_banner_product_id,
        miniReviewMode: Boolean(store.mini_review_mode),
      },
      categories: categories.map((c) => ({ id: c.id, slug: c.slug, name: c.name, icon: c.icon })),
      products,
      recommended: products.filter((p) => p.isRecommended).slice(0, 6),
      availableCoupons: availableCoupons.map((c) => ({
        id: c.id,
        title: c.title,
        subtitle: c.subtitle,
        minSpend: Number(c.min_spend),
        discount: Number(c.discount),
        validDays: c.valid_days,
        claimedByMe: myCoupons.some((mc) => mc.couponId === c.id && mc.status === 'unused'),
      })),
      myCoupons,
      favoriteIds,
      addresses,
      myOrders,
      tables,
      scannedTable: matchedTable,
      user: safeUser,
      coffeeRole: safeUser?.role || 'member',
      isStaff: safeUser?.role === 'admin',
      isDemoGuest,
      wxPay: {
        effectiveMode: payStatus.effectiveMode,
        hasOAuth: payStatus.hasOAuth,
      },
    });
  }

  // 3. Coffee Auth Login (Customer or Coffee Admin)
  if (method === 'POST' && subPath === '/api/auth/login') {
    const body = await readJsonBody(req);
    const account = String(body.account || body.phone || '').trim();
    const password = String(body.password || '');
    if (!account || !password) return sendJson(res, 400, { error: '请输入手机号/账号与密码' });
    const row = db.prepare('SELECT * FROM coffee_users WHERE phone = ? OR member_no = ?').get(account, account.toUpperCase());
    if (!row || !verifyPassword(password, row.password_hash)) {
      return sendJson(res, 401, { error: '账号或密码不正确' });
    }
    const token = signCoffeeToken({ uid: row.id, role: row.role });
    return sendJson(res, 200, { token, user: sanitizeCoffeeUser(row) });
  }

  // 4. Coffee Customer Register
  if (method === 'POST' && subPath === '/api/auth/register') {
    const body = await readJsonBody(req);
    const phone = String(body.phone || '').trim();
    const nickname = String(body.nickname || '').trim() || '顽铁咖友';
    const password = String(body.password || '');
    if (!/^1\d{10}$/.test(phone)) return sendJson(res, 400, { error: '请输入正确的 11 位手机号' });
    if (password.length < 6) return sendJson(res, 400, { error: '密码至少需要 6 位' });
    if (db.prepare('SELECT id FROM coffee_users WHERE phone = ?').get(phone)) {
      return sendJson(res, 409, { error: '该手机号已注册，请直接登录' });
    }
    const memberNo = nextCoffeeMemberNo();
    const info = db.prepare(`
      INSERT INTO coffee_users (member_no, phone, nickname, password_hash, role, level_name, points, total_spent)
      VALUES (?, ?, ?, ?, 'member', '云端新客 Lv.1', 20, 0)
    `).run(memberNo, phone, nickname.slice(0, 20), hashPassword(password));
    const userId = info.lastInsertRowid;

    // 自动发放新客立减券
    const welcomeCoupon = db.prepare("SELECT * FROM coffee_coupons WHERE enabled = 1 ORDER BY min_spend ASC LIMIT 1").get();
    if (welcomeCoupon) {
      db.prepare(`
        INSERT INTO coffee_user_coupons (user_id, coupon_id, title, min_spend, discount, status, expires_at)
        VALUES (?, ?, ?, ?, ?, 'unused', ?)
      `).run(userId, welcomeCoupon.id, welcomeCoupon.title, welcomeCoupon.min_spend, welcomeCoupon.discount, addDaysBeijing(welcomeCoupon.valid_days));
      db.prepare('UPDATE coffee_coupons SET claimed_count = claimed_count + 1 WHERE id = ?').run(welcomeCoupon.id);
    }

    const user = db.prepare('SELECT * FROM coffee_users WHERE id = ?').get(userId);
    const token = signCoffeeToken({ uid: user.id, role: user.role });
    return sendJson(res, 201, { token, user: sanitizeCoffeeUser(user) });
  }

  // 5. Update Customer Profile
  if (method === 'POST' && subPath === '/api/profile') {
    const user = getEffectiveCoffeeUser(req);
    if (!user) return sendJson(res, 401, { error: '未登录' });
    const body = await readJsonBody(req);
    const nickname = String(body.nickname ?? user.nickname).trim().slice(0, 20) || user.nickname;
    const bio = String(body.bio ?? user.bio).trim().slice(0, 60);
    db.prepare('UPDATE coffee_users SET nickname = ?, bio = ? WHERE id = ?').run(nickname, bio, user.id);
    return sendJson(res, 200, { ok: true, user: sanitizeCoffeeUser(db.prepare('SELECT * FROM coffee_users WHERE id = ?').get(user.id)) });
  }

  // 6. WeChat OAuth2 (静默获取 OpenID 用于微信内 JSAPI 真支付)
  if (method === 'GET' && subPath === '/api/wechat/oauth') {
    const returnTo = String(urlObj.searchParams.get('returnTo') || (basePrefix || '/'));
    const origin = getExternalOrigin(req);
    const callbackUrl = `${origin}${basePrefix}/api/wechat/callback?returnTo=${encodeURIComponent(returnTo)}`;
    const authUrl = wxpay.buildOAuthAuthorizeUrl(callbackUrl, 'yunbian');
    if (!authUrl) {
      return sendJson(res, 400, { error: '服务器尚未配置 WX_APPID，无法跳转微信授权' });
    }
    res.writeHead(302, { Location: authUrl });
    return res.end();
  }

  if (method === 'GET' && subPath === '/api/wechat/callback') {
    const code = String(urlObj.searchParams.get('code') || '').trim();
    const returnTo = String(urlObj.searchParams.get('returnTo') || (basePrefix || '/'));
    if (!code) {
      res.writeHead(302, { Location: returnTo });
      return res.end();
    }
    try {
      const tokenData = await wxpay.exchangeOAuthCode(code);
      const openid = tokenData.openid;
      let user = db.prepare('SELECT * FROM coffee_users WHERE openid = ?').get(openid);
      if (!user) {
        const memberNo = nextCoffeeMemberNo();
        const info = db.prepare(`
          INSERT INTO coffee_users (member_no, openid, nickname, bio, role, level_name, points, total_spent)
          VALUES (?, ?, ?, '品味生活，从一杯好咖啡开始 ☕', 'member', '云端新客 Lv.1', 10, 0)
        `).run(memberNo, openid, `云边微客 ${memberNo.slice(-4)}`);
        user = db.prepare('SELECT * FROM coffee_users WHERE id = ?').get(info.lastInsertRowid);
      }
      const jwt = signCoffeeToken({ uid: user.id, role: user.role });
      const sep = returnTo.includes('?') ? '&' : '?';
      res.writeHead(302, { Location: `${returnTo}${sep}wxtoken=${encodeURIComponent(jwt)}` });
      return res.end();
    } catch (err) {
      console.error('[COFFEE-WX-OAUTH-ERROR]', err);
      const sep = returnTo.includes('?') ? '&' : '?';
      res.writeHead(302, { Location: `${returnTo}${sep}wxerr=${encodeURIComponent(err.message || 'oauth_failed')}` });
      return res.end();
    }
  }

  // 6b. 微信小程序静默登录：优先读取微信云托管免密注入的真实 x-wx-openid（一人一档完全隔离），其次 jscode2session
  if (method === 'POST' && subPath === '/api/miniprogram/login') {
    const body = await readJsonBody(req);
    // 如果当前已携带有效的咖啡员工/管理员 Token 且非强制重置，直接维持其员工/店长身份
    const existingAuthed = getAuthCoffeeUser(req);
    if (existingAuthed && existingAuthed.role === 'admin' && !body.forceCustomer) {
      return sendJson(res, 200, {
        ok: true,
        isDemo: false,
        isStaff: true,
        coffeeRole: 'admin',
        user: sanitizeCoffeeUser(existingAuthed),
      });
    }

    const cloudOpenid = getWxCloudOpenId(req);
    if (cloudOpenid) {
      const user = findOrCreateWechatCoffeeUser(cloudOpenid);
      const token = signCoffeeToken({ uid: user.id, role: user.role });
      return sendJson(res, 200, {
        ok: true,
        isDemo: false,
        isStaff: user.role === 'admin',
        coffeeRole: user.role || 'member',
        token,
        user: sanitizeCoffeeUser(user),
      });
    }

    const code = String(body.code || '').trim();
    const cfg = wxpay.getConfig();
    if (code && cfg.miniAppId && cfg.miniAppSecret) {
      try {
        const session = await wxpay.exchangeMiniProgramCode(code);
        const user = findOrCreateWechatCoffeeUser(session.openid);
        const token = signCoffeeToken({ uid: user.id, role: user.role });
        return sendJson(res, 200, {
          ok: true,
          isDemo: false,
          isStaff: user.role === 'admin',
          coffeeRole: user.role || 'member',
          token,
          user: sanitizeCoffeeUser(user),
        });
      } catch (err) {
        console.warn('[COFFEE-MINI-LOGIN-FALLBACK]', err.message);
      }
    }

    const clientKey = getMiniClientKey(req);
    if (clientKey) {
      const user = findOrCreateWechatCoffeeUser(clientKey);
      const token = signCoffeeToken({ uid: user.id, role: user.role });
      return sendJson(res, 200, {
        ok: true,
        isDemo: false,
        isStaff: user.role === 'admin',
        coffeeRole: user.role || 'member',
        token,
        user: sanitizeCoffeeUser(user),
      });
    }

    const demo = db.prepare("SELECT * FROM coffee_users WHERE phone = '13800138888'").get();
    if (!demo) return sendJson(res, 500, { error: '默认体验账号不存在' });
    const token = signCoffeeToken({ uid: demo.id, role: demo.role });
    return sendJson(res, 200, {
      ok: true,
      isDemo: true,
      isStaff: false,
      coffeeRole: 'member',
      token,
      user: sanitizeCoffeeUser(demo),
    });
  }

  // 7. Toggle Favorite
  if (method === 'POST' && subPath === '/api/favorites/toggle') {
    const user = getEffectiveCoffeeUser(req);
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const body = await readJsonBody(req);
    const productId = Number(body.productId || 0);
    if (!productId) return sendJson(res, 400, { error: '商品无效' });
    const existing = db.prepare('SELECT id FROM coffee_favorites WHERE user_id = ? AND product_id = ?').get(user.id, productId);
    if (existing) {
      db.prepare('DELETE FROM coffee_favorites WHERE id = ?').run(existing.id);
      return sendJson(res, 200, { ok: true, favorited: false });
    }
    db.prepare('INSERT OR IGNORE INTO coffee_favorites (user_id, product_id) VALUES (?, ?)').run(user.id, productId);
    return sendJson(res, 200, { ok: true, favorited: true });
  }

  // 8. Claim Coupon
  const claimMatch = subPath.match(/^\/api\/coupons\/(\d+)\/claim$/);
  if (method === 'POST' && claimMatch) {
    const couponId = Number(claimMatch[1]);
    const user = getEffectiveCoffeeUser(req);
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const coupon = db.prepare('SELECT * FROM coffee_coupons WHERE id = ? AND enabled = 1').get(couponId);
    if (!coupon) return sendJson(res, 404, { error: '优惠券不存在或已下架' });
    if (coupon.claimed_count >= coupon.total_count) return sendJson(res, 400, { error: '优惠券已被领完' });
    const dup = db.prepare("SELECT id FROM coffee_user_coupons WHERE user_id = ? AND coupon_id = ? AND status = 'unused'").get(user.id, couponId);
    if (dup) return sendJson(res, 400, { error: '您已领取过该优惠券，快去下单使用吧' });

    db.prepare(`
      INSERT INTO coffee_user_coupons (user_id, coupon_id, title, min_spend, discount, status, expires_at)
      VALUES (?, ?, ?, ?, ?, 'unused', ?)
    `).run(user.id, coupon.id, coupon.title, coupon.min_spend, coupon.discount, addDaysBeijing(coupon.valid_days));
    db.prepare('UPDATE coffee_coupons SET claimed_count = claimed_count + 1 WHERE id = ?').run(coupon.id);
    return sendJson(res, 201, { ok: true, message: `已领取「${coupon.title}」` });
  }

  // 9. Addresses CRUD
  if (method === 'POST' && subPath === '/api/addresses') {
    const user = getEffectiveCoffeeUser(req);
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    const body = await readJsonBody(req);
    const contactName = String(body.contactName || '').trim().slice(0, 20);
    const phone = String(body.phone || '').trim().slice(0, 20);
    const address = String(body.address || '').trim().slice(0, 120);
    const tag = String(body.tag || '常用').trim().slice(0, 10);
    const isDefault = body.isDefault ? 1 : 0;
    if (!contactName || !phone || !address) return sendJson(res, 400, { error: '请完整填写联系人、电话和详细地址' });
    if (isDefault) {
      db.prepare('UPDATE coffee_addresses SET is_default = 0 WHERE user_id = ?').run(user.id);
    }
    if (body.id) {
      db.prepare('UPDATE coffee_addresses SET contact_name = ?, phone = ?, address = ?, tag = ?, is_default = ? WHERE id = ? AND user_id = ?')
        .run(contactName, phone, address, tag, isDefault, Number(body.id), user.id);
    } else {
      db.prepare('INSERT INTO coffee_addresses (user_id, contact_name, phone, address, tag, is_default) VALUES (?, ?, ?, ?, ?, ?)')
        .run(user.id, contactName, phone, address, tag, isDefault);
    }
    return sendJson(res, 201, { ok: true });
  }

  const addrDel = subPath.match(/^\/api\/addresses\/(\d+)$/);
  if (method === 'DELETE' && addrDel) {
    const user = getEffectiveCoffeeUser(req);
    if (!user) return sendJson(res, 401, { error: '请先登录' });
    db.prepare('DELETE FROM coffee_addresses WHERE id = ? AND user_id = ?').run(Number(addrDel[1]), user.id);
    return sendJson(res, 200, { ok: true });
  }

  // 10. Create Coffee Order (服务端严格重新核算金额与优惠)
  if (method === 'POST' && subPath === '/api/orders') {
    const user = getEffectiveCoffeeUser(req);
    const body = await readJsonBody(req);
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) return sendJson(res, 400, { error: '购物车为空，请先选择饮品' });

    const orderType = ['dine_in', 'pickup', 'delivery'].includes(body.orderType) ? body.orderType : 'pickup';
    const tableNo = orderType === 'dine_in' ? String(body.tableNo || '').trim().toUpperCase().slice(0, 20) : '';
    const addressText = orderType === 'delivery' ? String(body.addressText || '').trim().slice(0, 160) : '';
    if (orderType === 'dine_in' && !tableNo) {
      return sendJson(res, 400, { error: '堂食点单请选择或输入桌号' });
    }
    if (orderType === 'delivery' && !addressText) {
      return sendJson(res, 400, { error: '请选择或填写配送地址' });
    }

    const remark = String(body.remark || '').trim().slice(0, 120);
    const customerName = String(body.customerName || user?.nickname || '顽铁咖友').trim().slice(0, 30);
    const customerPhone = String(body.customerPhone || user?.phone || '').trim().slice(0, 20);

    const validatedItems = [];
    let subtotal = 0;
    let totalCount = 0;

    for (const item of rawItems) {
      const prod = db.prepare('SELECT * FROM coffee_products WHERE id = ? AND is_available = 1').get(Number(item.productId || 0));
      if (!prod) return sendJson(res, 400, { error: '部分饮品已售罄或下架，请刷新菜单重试' });
      const qty = Math.max(1, Math.min(50, Math.round(Number(item.quantity || 1))));
      const optionsSchema = parseJsonSafe(prod.options_json, []);
      const selectedMap = item.selectedOptions && typeof item.selectedOptions === 'object' ? item.selectedOptions : {};

      let delta = 0;
      const specLabels = [];
      for (const group of optionsSchema) {
        const chosenLabel = selectedMap[group.key] || group.choices?.[0]?.label || '';
        const found = (group.choices || []).find((c) => c.label === chosenLabel) || group.choices?.[0];
        if (found) {
          delta += Number(found.priceDelta || 0);
          specLabels.push(found.label);
        }
      }
      const unitPrice = Number((Number(prod.price) + delta).toFixed(2));
      const lineTotal = Number((unitPrice * qty).toFixed(2));
      subtotal = Number((subtotal + lineTotal).toFixed(2));
      totalCount += qty;

      validatedItems.push({
        productId: prod.id,
        name: prod.name,
        imageUrl: prod.image_url,
        specs: specLabels.join(' / '),
        unitPrice,
        quantity: qty,
        lineTotal,
      });
    }

    const store = db.prepare('SELECT * FROM coffee_store WHERE id = 1').get();
    // 满减优惠（如消费满 50 送 10）
    let promoDiscount = 0;
    if (store.promo_threshold > 0 && store.promo_discount > 0 && subtotal >= Number(store.promo_threshold)) {
      promoDiscount = Number(store.promo_discount);
    }

    // 优惠券校验
    let userCouponId = null;
    let couponDiscount = 0;
    if (body.userCouponId && user) {
      const today = getBeijingDateStr();
      const uc = db.prepare(`
        SELECT * FROM coffee_user_coupons
        WHERE id = ? AND user_id = ? AND status = 'unused' AND expires_at >= ?
      `).get(Number(body.userCouponId), user.id, today);
      if (uc && subtotal >= Number(uc.min_spend)) {
        userCouponId = uc.id;
        couponDiscount = Number(uc.discount);
      }
    }

    const payAmount = Math.max(0.01, Number((subtotal - promoDiscount - couponDiscount).toFixed(2)));
    const orderNo = generateOrderNo();
    const pickupCode = nextPickupCode();

    const info = db.prepare(`
      INSERT INTO coffee_orders (
        order_no, pickup_code, user_id, customer_name, customer_phone,
        order_type, table_no, address_text, remark, items_json, item_count,
        subtotal, promo_discount, user_coupon_id, coupon_discount, pay_amount,
        pay_status, pay_channel, order_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 'wechat_jsapi', 'pending_pay')
    `).run(
      orderNo, pickupCode, user?.id || null, customerName, customerPhone,
      orderType, tableNo, addressText, remark, JSON.stringify(validatedItems), totalCount,
      subtotal, promoDiscount, userCouponId, couponDiscount, payAmount
    );

    const created = db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(info.lastInsertRowid);
    return sendJson(res, 201, { ok: true, order: formatOrder(created) });
  }

  // 11. Initiate WeChat Payment (正式微信支付 v3 JSAPI/H5 + 未填商户密钥自动演示模式)
  const orderPayMatch = subPath.match(/^\/api\/orders\/(\d+)\/pay$/);
  if (method === 'POST' && orderPayMatch) {
    const orderId = Number(orderPayMatch[1]);
    const order = db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(orderId);
    if (!order) return sendJson(res, 404, { error: '订单不存在' });
    if (order.pay_status === 'paid') {
      return sendJson(res, 200, { ok: true, alreadyPaid: true, order: formatOrder(order) });
    }

    const body = await readJsonBody(req);
    const channel = String(body.channel || 'wechat_jsapi');
    const store = db.prepare('SELECT * FROM coffee_store WHERE id = 1').get();
    const payStatus = wxpay.getWechatPayStatus(store.wx_pay_mode);
    const user = getEffectiveCoffeeUser(req);

    // 前台收款核销模式（顾客下单后到前台扫码付款，由吧台确认收款）
    if (channel === 'counter') {
      db.prepare("UPDATE coffee_orders SET pay_channel = 'counter' WHERE id = ?").run(orderId);
      return sendJson(res, 200, {
        ok: true,
        mode: 'counter',
        order: formatOrder(db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(orderId)),
      });
    }

    // 正式微信支付 v3 通道
    if (payStatus.effectiveMode === 'live') {
      const origin = getExternalOrigin(req);
      const notifyUrl = `${origin}${basePrefix}/api/pay/wechat/notify`;
      const amountFen = Math.max(1, Math.round(Number(order.pay_amount) * 100));
      const description = `${store.name}-${order.pickup_code}（共${order.item_count}件）`;

      try {
        if (channel === 'wechat_jsapi' || channel === 'wechat_mini') {
          const isMini = channel === 'wechat_mini';
          const openid = body.openid || user?.openid || '';
          if (!openid) {
            return sendJson(res, 200, {
              ok: false,
              mode: 'live',
              needOAuth: !isMini,
              needMiniLogin: isMini,
              oauthUrl: `${basePrefix}/api/wechat/oauth`,
              message: isMini ? '请先完成微信登录授权（配置 WX_MINI_APPSECRET）以获取 OpenID' : '微信内支付需先完成微信静默授权以获取 OpenID',
            });
          }
          const result = await wxpay.createJsapiOrder({
            outTradeNo: order.order_no,
            description,
            amountFen,
            openid,
            notifyUrl,
            attach: `orderId:${order.id}`,
            useMiniApp: isMini,
          });
          db.prepare('UPDATE coffee_orders SET pay_channel = ?, wx_prepay_id = ? WHERE id = ?')
            .run(isMini ? 'wechat_mini' : 'wechat_jsapi', result.prepayId, orderId);
          return sendJson(res, 200, {
            ok: true,
            mode: 'live',
            channel: isMini ? 'wechat_mini' : 'wechat_jsapi',
            jsapiParams: result.jsapiParams,
            orderNo: order.order_no,
          });
        }

        // 外部手机浏览器 H5 微信支付
        const h5Res = await wxpay.createH5Order({
          outTradeNo: order.order_no,
          description,
          amountFen,
          clientIp: getClientIp(req),
          notifyUrl,
          storeName: store.name,
        });
        db.prepare("UPDATE coffee_orders SET pay_channel = 'wechat_h5' WHERE id = ?").run(orderId);
        return sendJson(res, 200, {
          ok: true,
          mode: 'live',
          channel: 'wechat_h5',
          h5Url: h5Res.h5Url,
          orderNo: order.order_no,
        });
      } catch (err) {
        console.error('[COFFEE-WXPAY-CREATE-ERROR]', err);
        return sendJson(res, 502, { error: `微信下单失败：${err.message}` });
      }
    }

    // 演示/沙箱模式（微信支付商户号未配置前自动兜底，支持全流程演示）
    return sendJson(res, 200, {
      ok: true,
      mode: 'demo',
      channel: 'wechat_mock',
      orderId: order.id,
      orderNo: order.order_no,
      pickupCode: order.pickup_code,
      payAmount: Number(order.pay_amount),
      storeName: store.name,
      hint: '当前为演示支付通道（配置微信支付商户号与密钥后将自动切换为正式微信支付）',
    });
  }

  // 12. Demo Payment Confirm (演示模式一键确认微信支付)
  const demoPayMatch = subPath.match(/^\/api\/orders\/(\d+)\/demo-pay-confirm$/);
  if (method === 'POST' && demoPayMatch) {
    const orderId = Number(demoPayMatch[1]);
    const store = db.prepare('SELECT wx_pay_mode FROM coffee_store WHERE id = 1').get();
    const payStatus = wxpay.getWechatPayStatus(store.wx_pay_mode);
    if (payStatus.effectiveMode === 'live') {
      return sendJson(res, 403, { error: '当前已启用正式微信支付模式，禁止调用演示支付确认' });
    }
    const order = db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(orderId);
    if (!order) return sendJson(res, 404, { error: '订单不存在' });
    const updated = markOrderPaidIdempotent(orderId, {
      payChannel: 'wechat_mock',
      wxTransactionId: `MOCK_WX_${Date.now()}`,
    });
    return sendJson(res, 200, { ok: true, order: formatOrder(updated) });
  }

  // 13. Query Single Order Status (含正式微信支付主动查单兜底)
  const orderStatusMatch = subPath.match(/^\/api\/orders\/(\d+)\/status$/);
  if (method === 'GET' && orderStatusMatch) {
    const orderId = Number(orderStatusMatch[1]);
    let order = db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(orderId);
    if (!order) return sendJson(res, 404, { error: '订单不存在' });

    if (order.pay_status === 'unpaid' && (order.pay_channel === 'wechat_jsapi' || order.pay_channel === 'wechat_mini' || order.pay_channel === 'wechat_h5')) {
      const store = db.prepare('SELECT wx_pay_mode FROM coffee_store WHERE id = 1').get();
      if (wxpay.getWechatPayStatus(store.wx_pay_mode).effectiveMode === 'live') {
        try {
          const wxResult = await wxpay.queryOrderByOutTradeNo(order.order_no);
          if (wxResult.trade_state === 'SUCCESS') {
            order = markOrderPaidIdempotent(order.id, {
              payChannel: order.pay_channel,
              wxTransactionId: wxResult.transaction_id || '',
            });
          }
        } catch (err) {
          console.warn('[COFFEE-WXPAY-QUERY-WARN]', err.message);
        }
      }
    }

    return sendJson(res, 200, { ok: true, order: formatOrder(order) });
  }

  // 14. Customer Order List
  if (method === 'GET' && subPath === '/api/orders/mine') {
    const user = getEffectiveCoffeeUser(req);
    const rows = user
      ? db.prepare('SELECT * FROM coffee_orders WHERE user_id = ? ORDER BY id DESC LIMIT 40').all(user.id)
      : [];
    return sendJson(res, 200, { orders: rows.map(formatOrder) });
  }

  // 15. WeChat Pay v3 Async Webhook Notify (微信支付官方异步结果通知)
  if (method === 'POST' && subPath === '/api/pay/wechat/notify') {
    const rawBody = await readRawBody(req);
    try {
      const sigCheck = wxpay.verifyNotifySignature(req.headers, rawBody);
      if (!sigCheck.verified && !sigCheck.skipped) {
        console.warn('[COFFEE-WXPAY-NOTIFY-SIG-FAIL]', sigCheck.reason);
        return sendJson(res, 401, { code: 'FAIL', message: sigCheck.reason });
      }
      const payload = JSON.parse(rawBody || '{}');
      if (payload.event_type !== 'TRANSACTION.SUCCESS' || !payload.resource) {
        return sendJson(res, 200, { code: 'SUCCESS', message: '已忽略非支付成功事件' });
      }
      const tx = wxpay.decryptNotifyResource(payload.resource);
      if (tx.trade_state === 'SUCCESS' && tx.out_trade_no) {
        const order = db.prepare('SELECT * FROM coffee_orders WHERE order_no = ?').get(tx.out_trade_no);
        if (order) {
          markOrderPaidIdempotent(order.id, {
            payChannel: order.pay_channel || 'wechat_jsapi',
            wxTransactionId: tx.transaction_id || '',
          });
        }
      }
      return sendJson(res, 200, { code: 'SUCCESS', message: '成功' });
    } catch (err) {
      console.error('[COFFEE-WXPAY-NOTIFY-ERROR]', err);
      return sendJson(res, 500, { code: 'FAIL', message: err.message || '回调处理失败' });
    }
  }

  // ==================== COFFEE BARISTA & STORE ADMIN APIs ====================
  if (subPath.startsWith('/api/admin/')) {
    const admin = getAuthCoffeeUser(req);
    if (!admin || admin.role !== 'admin') {
      return sendJson(res, 403, { error: '需要 WT·顽铁 coffee 吧台主理人权限登录' });
    }

    // Admin Dashboard Full Payload
    if (method === 'GET' && subPath === '/api/admin/dashboard') {
      const store = db.prepare('SELECT * FROM coffee_store WHERE id = 1').get();
      const categories = db.prepare('SELECT * FROM coffee_categories ORDER BY sort_order ASC, id ASC').all();
      const products = db.prepare('SELECT * FROM coffee_products ORDER BY sort_order ASC, id ASC').all().map((p) => formatProduct(p, basePrefix));
      const orders = db.prepare('SELECT * FROM coffee_orders ORDER BY id DESC LIMIT 120').all().map(formatOrder);
      const coupons = db.prepare('SELECT * FROM coffee_coupons ORDER BY id DESC').all();
      const tables = db.prepare('SELECT * FROM coffee_tables ORDER BY id ASC').all();
      const members = db.prepare("SELECT * FROM coffee_users WHERE role = 'member' ORDER BY total_spent DESC, id DESC LIMIT 100")
        .all()
        .map(sanitizeCoffeeUser);

      const todayRevenue = db.prepare(`
        SELECT COALESCE(SUM(pay_amount), 0) AS total FROM coffee_orders
        WHERE pay_status = 'paid' AND substr(created_at, 1, 10) = substr(datetime('now', '+8 hours'), 1, 10)
      `).get().total;
      const monthRevenue = db.prepare(`
        SELECT COALESCE(SUM(pay_amount), 0) AS total FROM coffee_orders
        WHERE pay_status = 'paid' AND substr(created_at, 1, 7) = substr(datetime('now', '+8 hours'), 1, 7)
      `).get().total;
      const totalRevenue = db.prepare("SELECT COALESCE(SUM(pay_amount), 0) AS total FROM coffee_orders WHERE pay_status = 'paid'").get().total;
      const todayCups = db.prepare(`
        SELECT COALESCE(SUM(item_count), 0) AS c FROM coffee_orders
        WHERE pay_status = 'paid' AND substr(created_at, 1, 10) = substr(datetime('now', '+8 hours'), 1, 10)
      `).get().c;
      const todayOrdersCount = db.prepare(`
        SELECT COUNT(*) AS c FROM coffee_orders
        WHERE substr(created_at, 1, 10) = substr(datetime('now', '+8 hours'), 1, 10)
      `).get().c;

      const trend = [];
      for (let i = 6; i >= 0; i--) {
        const row = db.prepare(`
          SELECT substr(datetime('now', '+8 hours', ?), 6, 5) AS label,
                 COALESCE(SUM(CASE WHEN pay_status = 'paid' THEN pay_amount ELSE 0 END), 0) AS revenue,
                 COALESCE(SUM(CASE WHEN pay_status = 'paid' THEN item_count ELSE 0 END), 0) AS cups
          FROM coffee_orders
          WHERE substr(created_at, 1, 10) = substr(datetime('now', '+8 hours', ?), 1, 10)
        `).get(`-${i} days`, `-${i} days`);
        trend.push({ label: row.label, revenue: Number(row.revenue || 0), cups: Number(row.cups || 0) });
      }

      const topProducts = [...products].sort((a, b) => b.salesCount - a.salesCount).slice(0, 6);
      let dbSizeKb = 0;
      try { dbSizeKb = Math.round(fs.statSync(COFFEE_DB_PATH).size / 1024); } catch {}

      return sendJson(res, 200, {
        admin: sanitizeCoffeeUser(admin),
        basePrefix,
        origin: getExternalOrigin(req),
        store,
        categories,
        products,
        orders,
        coupons,
        tables,
        members,
        topProducts,
        wxPayStatus: wxpay.getWechatPayStatus(store.wx_pay_mode),
        stats: {
          todayRevenue: Number(todayRevenue || 0),
          monthRevenue: Number(monthRevenue || 0),
          totalRevenue: Number(totalRevenue || 0),
          todayCups: Number(todayCups || 0),
          todayOrdersCount: Number(todayOrdersCount || 0),
          pendingMakeCount: orders.filter((o) => o.orderStatus === 'paid').length,
          makingCount: orders.filter((o) => o.orderStatus === 'making').length,
          readyCount: orders.filter((o) => o.orderStatus === 'ready').length,
          memberCount: members.length,
          trend,
        },
        system: {
          service: 'WT·顽铁 coffee 独立点单系统 v2.0',
          dbFile: 'coffee.sqlite（与健身房物理隔离）',
          dbSizeKb,
        },
      });
    }

    // Live KDS Polling (吧台 5 秒轮询，驱动语音/铃声提醒)
    if (method === 'GET' && subPath === '/api/admin/orders/live') {
      const activeOrders = db.prepare(`
        SELECT * FROM coffee_orders
        WHERE order_status IN ('pending_pay', 'paid', 'making', 'ready')
        ORDER BY CASE order_status WHEN 'paid' THEN 0 WHEN 'making' THEN 1 WHEN 'ready' THEN 2 ELSE 3 END, id ASC
      `).all().map(formatOrder);
      const today = getBeijingDateStr();
      const latest = db.prepare('SELECT MAX(id) AS maxId FROM coffee_orders').get();
      const todayRow = db.prepare(`
        SELECT COALESCE(SUM(pay_amount), 0) AS rev, COALESCE(SUM(item_count), 0) AS cups, COUNT(*) AS orders
        FROM coffee_orders
        WHERE pay_status = 'paid' AND substr(created_at, 1, 10) = ?
      `).get(today);
      const products = db.prepare(`
        SELECT p.id, p.name, p.price, p.is_available AS isAvailable, c.name AS categoryName
        FROM coffee_products p
        LEFT JOIN coffee_categories c ON c.id = p.category_id
        ORDER BY p.sort_order ASC, p.id ASC
      `).all();
      return sendJson(res, 200, {
        latestOrderId: Number(latest?.maxId || 0),
        activeOrders,
        todayStats: {
          revenue: Number(Number(todayRow?.rev || 0).toFixed(2)),
          cups: Number(todayRow?.cups || 0),
          orders: Number(todayRow?.orders || 0),
        },
        products: products.map((p) => ({
          id: p.id,
          name: p.name,
          price: Number(p.price),
          categoryName: p.categoryName || '',
          isAvailable: Boolean(p.isAvailable),
        })),
        counts: {
          pendingPay: activeOrders.filter((o) => o.orderStatus === 'pending_pay').length,
          paid: activeOrders.filter((o) => o.orderStatus === 'paid').length,
          making: activeOrders.filter((o) => o.orderStatus === 'making').length,
          ready: activeOrders.filter((o) => o.orderStatus === 'ready').length,
        },
      });
    }

    // Update Order Status (吧台接单 / 开始制作 / 出杯待取 / 完成 / 确认前台收款)
    const orderStatusPost = subPath.match(/^\/api\/admin\/orders\/(\d+)\/status$/);
    if (method === 'POST' && orderStatusPost) {
      const id = Number(orderStatusPost[1]);
      const order = db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(id);
      if (!order) return sendJson(res, 404, { error: '订单不存在' });
      const body = await readJsonBody(req);
      const nextStatus = String(body.status || '');
      const allowed = ['paid', 'making', 'ready', 'completed', 'cancelled'];
      if (!allowed.includes(nextStatus)) return sendJson(res, 400, { error: '无效状态' });

      const nowStr = getBeijingDateTimeStr();
      // 若为未支付单且吧台点击确认收款（进入 paid 或 making），自动幂等入账
      if (order.pay_status === 'unpaid' && (nextStatus === 'paid' || nextStatus === 'making')) {
        markOrderPaidIdempotent(id, { payChannel: 'counter' });
      }

      if (nextStatus === 'ready') {
        db.prepare("UPDATE coffee_orders SET order_status = 'ready', ready_at = ? WHERE id = ?").run(nowStr, id);
      } else if (nextStatus === 'completed') {
        db.prepare("UPDATE coffee_orders SET order_status = 'completed', completed_at = ? WHERE id = ?").run(nowStr, id);
      } else {
        db.prepare('UPDATE coffee_orders SET order_status = ? WHERE id = ?').run(nextStatus, id);
      }
      return sendJson(res, 200, { ok: true, order: formatOrder(db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(id)) });
    }

    // Order Refund (真实微信支付原路退款 / 演示单直接退款)
    const orderRefundPost = subPath.match(/^\/api\/admin\/orders\/(\d+)\/refund$/);
    if (method === 'POST' && orderRefundPost) {
      const id = Number(orderRefundPost[1]);
      const order = db.prepare('SELECT * FROM coffee_orders WHERE id = ?').get(id);
      if (!order) return sendJson(res, 404, { error: '订单不存在' });
      if (order.pay_status !== 'paid') return sendJson(res, 400, { error: '仅已支付订单支持退款' });

      const body = await readJsonBody(req);
      const reason = String(body.reason || '门店协商取消退款').trim();
      const store = db.prepare('SELECT wx_pay_mode FROM coffee_store WHERE id = 1').get();
      const payStatus = wxpay.getWechatPayStatus(store.wx_pay_mode);

      if (payStatus.effectiveMode === 'live' && (order.pay_channel === 'wechat_jsapi' || order.pay_channel === 'wechat_h5')) {
        try {
          const totalFen = Math.max(1, Math.round(Number(order.pay_amount) * 100));
          await wxpay.createRefund({
            outTradeNo: order.order_no,
            outRefundNo: `RF_${order.order_no}`,
            refundFen: totalFen,
            totalFen,
            reason,
          });
        } catch (err) {
          return sendJson(res, 502, { error: `微信原路退款失败：${err.message}` });
        }
      }

      db.prepare("UPDATE coffee_orders SET pay_status = 'refunded', order_status = 'refunded' WHERE id = ?").run(id);
      if (order.user_coupon_id) {
        db.prepare("UPDATE coffee_user_coupons SET status = 'unused', used_order_id = NULL WHERE id = ?").run(order.user_coupon_id);
      }
      return sendJson(res, 200, { ok: true });
    }

    // Update Store Config & Promo & Pay Mode
    if (method === 'POST' && subPath === '/api/admin/store') {
      const body = await readJsonBody(req);
      const cur = db.prepare('SELECT * FROM coffee_store WHERE id = 1').get();
      const wxPayMode = ['auto', 'mock', 'live'].includes(body.wxPayMode) ? body.wxPayMode : cur.wx_pay_mode;
      const miniReviewMode = body.miniReviewMode !== undefined ? (body.miniReviewMode ? 1 : 0) : (cur.mini_review_mode ? 1 : 0);
      db.prepare(`
        UPDATE coffee_store SET
          name = ?, english_name = ?, slogan = ?, sub_slogan = ?, profile_quote = ?, footer_quote = ?,
          address = ?, hours = ?, phone = ?, notice = ?,
          promo_title = ?, promo_subtitle = ?, promo_threshold = ?, promo_discount = ?,
          new_banner_title = ?, new_banner_item = ?, new_banner_desc = ?, new_banner_product_id = ?,
          pickup_prefix = ?, wx_pay_mode = ?, mini_review_mode = ?, updated_at = datetime('now', '+8 hours')
        WHERE id = 1
      `).run(
        String(body.name ?? cur.name).trim().slice(0, 30) || cur.name,
        String(body.englishName ?? cur.english_name).trim().slice(0, 40),
        String(body.slogan ?? cur.slogan).trim().slice(0, 50),
        String(body.subSlogan ?? cur.sub_slogan).trim().slice(0, 50),
        String(body.profileQuote ?? cur.profile_quote).trim().slice(0, 60),
        String(body.footerQuote ?? cur.footer_quote).trim().slice(0, 40),
        String(body.address ?? cur.address).trim().slice(0, 120),
        String(body.hours ?? cur.hours).trim().slice(0, 40),
        String(body.phone ?? cur.phone).trim().slice(0, 30),
        String(body.notice ?? cur.notice).trim().slice(0, 120),
        String(body.promoTitle ?? cur.promo_title).trim().slice(0, 40),
        String(body.promoSubtitle ?? cur.promo_subtitle).trim().slice(0, 60),
        Math.max(0, Number(body.promoThreshold ?? cur.promo_threshold)),
        Math.max(0, Number(body.promoDiscount ?? cur.promo_discount)),
        String(body.newBannerTitle ?? cur.new_banner_title).trim().slice(0, 20),
        String(body.newBannerItem ?? cur.new_banner_item).trim().slice(0, 30),
        String(body.newBannerDesc ?? cur.new_banner_desc).trim().slice(0, 60),
        body.newBannerProductId ? Number(body.newBannerProductId) : cur.new_banner_product_id,
        String(body.pickupPrefix ?? cur.pickup_prefix).trim().toUpperCase().slice(0, 2) || 'A',
        wxPayMode,
        miniReviewMode
      );
      return sendJson(res, 200, { ok: true });
    }

    // Products CRUD
    if (method === 'POST' && subPath === '/api/admin/products') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 40);
      const categoryId = Number(body.categoryId || 0);
      const price = Math.max(0.01, Number(body.price || 0));
      if (!name || !categoryId) return sendJson(res, 400, { error: '请填写商品名称与所属分类' });

      const subtitle = String(body.subtitle || '').trim().slice(0, 60);
      const description = String(body.description || '').trim().slice(0, 300);
      const originalPrice = body.originalPrice ? Number(body.originalPrice) : null;
      const imageUrl = String(body.imageUrl || '/coffee/assets/item-latte.jpg').trim();
      const badge = String(body.badge || '').trim().slice(0, 12);
      const isRecommended = body.isRecommended ? 1 : 0;
      const isNew = body.isNew ? 1 : 0;
      const isAvailable = body.isAvailable === false ? 0 : 1;
      const sortOrder = Number(body.sortOrder ?? 50);
      const optionsJson = Array.isArray(body.options) ? JSON.stringify(body.options) : (body.optionsJson || DEFAULT_COFFEE_OPTIONS);

      if (body.id) {
        db.prepare(`
          UPDATE coffee_products
          SET category_id = ?, name = ?, subtitle = ?, description = ?, price = ?, original_price = ?,
              image_url = ?, badge = ?, options_json = ?, is_recommended = ?, is_new = ?, is_available = ?, sort_order = ?
          WHERE id = ?
        `).run(categoryId, name, subtitle, description, price, originalPrice, imageUrl, badge, optionsJson, isRecommended, isNew, isAvailable, sortOrder, Number(body.id));
        return sendJson(res, 200, { ok: true });
      }
      const info = db.prepare(`
        INSERT INTO coffee_products (category_id, name, subtitle, description, price, original_price, image_url, badge, options_json, is_recommended, is_new, is_available, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(categoryId, name, subtitle, description, price, originalPrice, imageUrl, badge, optionsJson, isRecommended, isNew, isAvailable, sortOrder);
      return sendJson(res, 201, { ok: true, id: info.lastInsertRowid });
    }

    const prodToggle = subPath.match(/^\/api\/admin\/products\/(\d+)\/toggle$/);
    if (method === 'POST' && prodToggle) {
      const id = Number(prodToggle[1]);
      const p = db.prepare('SELECT is_available FROM coffee_products WHERE id = ?').get(id);
      if (!p) return sendJson(res, 404, { error: '商品不存在' });
      db.prepare('UPDATE coffee_products SET is_available = ? WHERE id = ?').run(p.is_available ? 0 : 1, id);
      return sendJson(res, 200, { ok: true });
    }

    const prodDel = subPath.match(/^\/api\/admin\/products\/(\d+)$/);
    if (method === 'DELETE' && prodDel) {
      db.prepare('DELETE FROM coffee_products WHERE id = ?').run(Number(prodDel[1]));
      return sendJson(res, 200, { ok: true });
    }

    // Categories CRUD
    if (method === 'POST' && subPath === '/api/admin/categories') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 20);
      const icon = String(body.icon || 'coffee').trim().slice(0, 20);
      const sortOrder = Number(body.sortOrder ?? 10);
      if (!name) return sendJson(res, 400, { error: '请填写分类名称' });
      if (body.id) {
        db.prepare('UPDATE coffee_categories SET name = ?, icon = ?, sort_order = ? WHERE id = ?')
          .run(name, icon, sortOrder, Number(body.id));
        return sendJson(res, 200, { ok: true });
      }
      const slug = `cat_${Date.now().toString(36)}`;
      db.prepare('INSERT INTO coffee_categories (slug, name, icon, sort_order, enabled) VALUES (?, ?, ?, ?, 1)')
        .run(slug, name, icon, sortOrder);
      return sendJson(res, 201, { ok: true });
    }

    // Coupons CRUD
    if (method === 'POST' && subPath === '/api/admin/coupons') {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim().slice(0, 40);
      const subtitle = String(body.subtitle || '').trim().slice(0, 60);
      const minSpend = Math.max(0, Number(body.minSpend || 0));
      const discount = Math.max(1, Number(body.discount || 5));
      const validDays = Math.max(1, Number(body.validDays || 30));
      const totalCount = Math.max(1, Number(body.totalCount || 500));
      const enabled = body.enabled === false ? 0 : 1;
      if (!title) return sendJson(res, 400, { error: '请填写优惠券名称' });
      if (body.id) {
        db.prepare('UPDATE coffee_coupons SET title = ?, subtitle = ?, min_spend = ?, discount = ?, valid_days = ?, total_count = ?, enabled = ? WHERE id = ?')
          .run(title, subtitle, minSpend, discount, validDays, totalCount, enabled, Number(body.id));
        return sendJson(res, 200, { ok: true });
      }
      db.prepare('INSERT INTO coffee_coupons (title, subtitle, min_spend, discount, valid_days, total_count, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(title, subtitle, minSpend, discount, validDays, totalCount, enabled);
      return sendJson(res, 201, { ok: true });
    }

    const couponDel = subPath.match(/^\/api\/admin\/coupons\/(\d+)$/);
    if (method === 'DELETE' && couponDel) {
      db.prepare('DELETE FROM coffee_coupons WHERE id = ?').run(Number(couponDel[1]));
      return sendJson(res, 200, { ok: true });
    }

    // Tables CRUD
    if (method === 'POST' && subPath === '/api/admin/tables') {
      const body = await readJsonBody(req);
      const tableNo = String(body.tableNo || '').trim().toUpperCase().slice(0, 16);
      const label = String(body.label || `${tableNo} 桌`).trim().slice(0, 30);
      const area = String(body.area || '大厅窗边').trim().slice(0, 30);
      const seats = Math.max(1, Math.min(20, Number(body.seats || 2)));
      if (!tableNo) return sendJson(res, 400, { error: '请输入桌号（如 A04）' });
      if (body.id) {
        db.prepare('UPDATE coffee_tables SET table_no = ?, label = ?, area = ?, seats = ? WHERE id = ?')
          .run(tableNo, label, area, seats, Number(body.id));
        return sendJson(res, 200, { ok: true });
      }
      if (db.prepare('SELECT id FROM coffee_tables WHERE table_no = ?').get(tableNo)) {
        return sendJson(res, 409, { error: '该桌号已存在' });
      }
      db.prepare('INSERT INTO coffee_tables (table_no, label, area, seats, active) VALUES (?, ?, ?, ?, 1)')
        .run(tableNo, label, area, seats);
      return sendJson(res, 201, { ok: true });
    }

    const tableDel = subPath.match(/^\/api\/admin\/tables\/(\d+)$/);
    if (method === 'DELETE' && tableDel) {
      db.prepare('DELETE FROM coffee_tables WHERE id = ?').run(Number(tableDel[1]));
      return sendJson(res, 200, { ok: true });
    }

    // Change Coffee Admin Password
    if (method === 'POST' && subPath === '/api/admin/password') {
      const body = await readJsonBody(req);
      const oldPassword = String(body.oldPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!verifyPassword(oldPassword, admin.password_hash)) return sendJson(res, 400, { error: '原密码不正确' });
      if (newPassword.length < 6) return sendJson(res, 400, { error: '新密码至少 6 位' });
      db.prepare('UPDATE coffee_users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), admin.id);
      return sendJson(res, 200, { ok: true });
    }

    // Export Orders CSV
    if (method === 'GET' && subPath === '/api/admin/export/orders.csv') {
      const rows = db.prepare('SELECT * FROM coffee_orders ORDER BY id DESC').all();
      const header = ['订单号', '取餐号', '下单时间', '就餐方式', '桌号', '顾客', '商品明细', '杯数', '原价', '满减', '券抵扣', '实付金额', '支付状态', '支付渠道', '订单状态', '备注'];
      const lines = [header.join(',')];
      for (const r of rows) {
        const itemsText = parseJsonSafe(r.items_json, []).map((i) => `${i.name}(${i.specs})×${i.quantity}`).join(' ; ');
        lines.push([
          r.order_no, r.pickup_code, r.created_at,
          r.order_type === 'dine_in' ? '堂食' : (r.order_type === 'delivery' ? '配送' : '自提'),
          r.table_no || '-', r.customer_name, itemsText, r.item_count,
          r.subtotal, r.promo_discount, r.coupon_discount, r.pay_amount,
          r.pay_status, r.pay_channel, r.order_status, r.remark,
        ].map(csvEscape).join(','));
      }
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="yunbian-coffee-orders.csv"',
      });
      return res.end('\uFEFF' + lines.join('\r\n'));
    }

    // Download Complete Coffee JSON Backup
    if (method === 'GET' && subPath === '/api/admin/backup.json') {
      const snapshot = {
        exportedAt: new Date().toISOString(),
        service: 'yunbian-coffee',
        store: db.prepare('SELECT * FROM coffee_store').all(),
        categories: db.prepare('SELECT * FROM coffee_categories').all(),
        products: db.prepare('SELECT * FROM coffee_products').all(),
        coupons: db.prepare('SELECT * FROM coffee_coupons').all(),
        tables: db.prepare('SELECT * FROM coffee_tables').all(),
        members: db.prepare("SELECT * FROM coffee_users WHERE role = 'member'").all().map(sanitizeCoffeeUser),
        orders: db.prepare('SELECT * FROM coffee_orders').all(),
      };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="yunbian-coffee-backup.json"',
      });
      return res.end(JSON.stringify(snapshot, null, 2));
    }

    return sendJson(res, 404, { error: 'Coffee Admin API endpoint not found' });
  }

  return sendJson(res, 404, { error: 'Coffee API endpoint not found' });
}

module.exports = {
  handleCoffeeRequest,
};
