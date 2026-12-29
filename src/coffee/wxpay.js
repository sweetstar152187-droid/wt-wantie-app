const crypto = require('node:crypto');
const fs = require('node:fs');

const WX_API_BASE = 'https://api.mch.weixin.qq.com';

function normalizePem(raw) {
  if (!raw) return '';
  return String(raw).replace(/\\n/g, '\n').trim();
}

function readPemFromEnv(textEnv, pathEnv) {
  const inline = normalizePem(process.env[textEnv]);
  if (inline) return inline;
  const filePath = String(process.env[pathEnv] || '').trim();
  if (filePath && fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, 'utf8').trim();
  }
  return '';
}

function getConfig() {
  return {
    appId: String(process.env.WX_APPID || '').trim(),
    appSecret: String(process.env.WX_APPSECRET || '').trim(),
    miniAppId: String(process.env.WX_MINI_APPID || 'wx81b27cf06a001fff').trim(),
    miniAppSecret: String(process.env.WX_MINI_APPSECRET || '').trim(),
    mchId: String(process.env.WX_MCHID || '').trim(),
    serialNo: String(process.env.WX_SERIAL_NO || '').trim(),
    privateKey: readPemFromEnv('WX_PRIVATE_KEY', 'WX_PRIVATE_KEY_PATH'),
    apiV3Key: String(process.env.WX_APIV3_KEY || '').trim(),
    platformPublicKey: readPemFromEnv('WX_PLATFORM_PUBLIC_KEY', 'WX_PLATFORM_PUBLIC_KEY_PATH'),
    platformPublicKeyId: String(process.env.WX_PLATFORM_PUBLIC_KEY_ID || '').trim(),
    notifyUrl: String(process.env.WX_NOTIFY_URL || '').trim(),
  };
}

function getWechatPayStatus(storeMode = 'auto') {
  const cfg = getConfig();
  const hasAppId = Boolean(cfg.appId || cfg.miniAppId);
  const checks = [
    { key: 'WX_MINI_APPID', label: '微信小程序 AppID（已默认绑定 WT顽铁coffee）', ready: Boolean(cfg.miniAppId), required: true },
    { key: 'WX_MINI_APPSECRET', label: '微信小程序 AppSecret（wx.login 换 OpenID）', ready: Boolean(cfg.miniAppSecret), required: false },
    { key: 'WX_APPID', label: '公众号/服务号 AppID（仅 H5 微信内支付需填）', ready: Boolean(cfg.appId), required: false },
    { key: 'WX_APPSECRET', label: '公众号 AppSecret（仅 H5 网页授权需填）', ready: Boolean(cfg.appSecret), required: false },
    { key: 'WX_MCHID', label: '微信支付商户号 (MchID)', ready: Boolean(cfg.mchId), required: true },
    { key: 'WX_SERIAL_NO', label: '商户 API 证书序列号', ready: Boolean(cfg.serialNo), required: true },
    { key: 'WX_PRIVATE_KEY', label: '商户 API 私钥 (apiclient_key.pem)', ready: Boolean(cfg.privateKey), required: true },
    { key: 'WX_APIV3_KEY', label: 'APIv3 密钥（32位，回调解密必需）', ready: cfg.apiV3Key.length === 32, required: true },
    { key: 'WX_PLATFORM_PUBLIC_KEY', label: '微信支付公钥/平台证书（回调验签）', ready: Boolean(cfg.platformPublicKey), required: false },
    { key: 'WX_NOTIFY_URL', label: '支付回调 HTTPS 域名（不填则自动推导）', ready: Boolean(cfg.notifyUrl), required: false },
  ];
  const coreReady = checks.filter((c) => c.required).every((c) => c.ready);
  const canLive = Boolean(hasAppId && cfg.mchId && cfg.serialNo && cfg.privateKey && cfg.apiV3Key.length === 32);
  let effectiveMode = 'demo';
  if (storeMode === 'live' && canLive) {
    effectiveMode = 'live';
  } else if (storeMode === 'auto' && canLive) {
    effectiveMode = 'live';
  }

  return {
    storeMode,
    effectiveMode,
    coreReady,
    canLive,
    hasOAuth: Boolean(cfg.appId && cfg.appSecret),
    hasMiniLogin: Boolean(cfg.miniAppId && cfg.miniAppSecret),
    mchIdMasked: cfg.mchId ? `${cfg.mchId.slice(0, 3)}****${cfg.mchId.slice(-3)}` : '',
    appIdMasked: (cfg.miniAppId || cfg.appId) ? `${(cfg.miniAppId || cfg.appId).slice(0, 4)}****${(cfg.miniAppId || cfg.appId).slice(-4)}` : '',
    checks,
  };
}

function randomNonce(len = 24) {
  return crypto.randomBytes(len).toString('hex').slice(0, len);
}

function rsaSha256Sign(message, privateKeyPem) {
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(message, 'utf8');
  signer.end();
  return signer.sign(privateKeyPem, 'base64');
}

function buildAuthorization(method, urlPath, bodyStr, cfg) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonceStr = randomNonce(24);
  const message = `${method.toUpperCase()}\n${urlPath}\n${timestamp}\n${nonceStr}\n${bodyStr}\n`;
  const signature = rsaSha256Sign(message, cfg.privateKey);
  return `WECHATPAY2-SHA256-RSA2048 mchid="${cfg.mchId}",nonce_str="${nonceStr}",signature="${signature}",timestamp="${timestamp}",serial_no="${cfg.serialNo}"`;
}

async function wxRequest(method, urlPath, payload = null) {
  const cfg = getConfig();
  if (!cfg.mchId || !cfg.serialNo || !cfg.privateKey) {
    throw new Error('微信支付商户凭证尚未配置完整');
  }
  const bodyStr = payload ? JSON.stringify(payload) : '';
  const headers = {
    Accept: 'application/json',
    Authorization: buildAuthorization(method, urlPath, bodyStr, cfg),
    'User-Agent': 'YunbianCoffee-WeChatPayV3/1.0',
  };
  if (payload) {
    headers['Content-Type'] = 'application/json';
  }
  if (cfg.platformPublicKeyId) {
    headers['Wechatpay-Serial'] = cfg.platformPublicKeyId;
  }

  const resp = await fetch(`${WX_API_BASE}${urlPath}`, {
    method,
    headers,
    body: payload ? bodyStr : undefined,
  });
  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!resp.ok) {
    const errMsg = json?.message || json?.code || `微信支付接口返回 HTTP ${resp.status}`;
    const err = new Error(errMsg);
    err.status = resp.status;
    err.wxError = json;
    throw err;
  }
  return json;
}

function buildJsapiPayParams(prepayId, cfg, overrideAppId = '') {
  const appId = overrideAppId || cfg.appId || cfg.miniAppId;
  const timeStamp = String(Math.floor(Date.now() / 1000));
  const nonceStr = randomNonce(24);
  const pkg = `prepay_id=${prepayId}`;
  const message = `${appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`;
  const paySign = rsaSha256Sign(message, cfg.privateKey);
  return {
    appId,
    timeStamp,
    nonceStr,
    package: pkg,
    signType: 'RSA',
    paySign,
  };
}

/**
 * 微信内 JSAPI / 原生微信小程序统一下单
 */
async function createJsapiOrder({ outTradeNo, description, amountFen, openid, notifyUrl, attach = '', useMiniApp = false }) {
  const cfg = getConfig();
  const appId = useMiniApp ? (cfg.miniAppId || cfg.appId) : (cfg.appId || cfg.miniAppId);
  const payload = {
    appid: appId,
    mchid: cfg.mchId,
    description: String(description || 'WT·顽铁 coffee 饮品订单').slice(0, 120),
    out_trade_no: outTradeNo,
    notify_url: cfg.notifyUrl || notifyUrl,
    attach: String(attach || '').slice(0, 120),
    amount: {
      total: Math.max(1, Math.round(amountFen)),
      currency: 'CNY',
    },
    payer: {
      openid,
    },
  };
  const res = await wxRequest('POST', '/v3/pay/transactions/jsapi', payload);
  if (!res.prepay_id) {
    throw new Error('微信支付未返回 prepay_id');
  }
  return {
    prepayId: res.prepay_id,
    jsapiParams: buildJsapiPayParams(res.prepay_id, cfg, appId),
  };
}

/**
 * 微信小程序 wx.login() code 换取 openid (jscode2session)
 */
async function exchangeMiniProgramCode(jsCode) {
  const cfg = getConfig();
  if (!cfg.miniAppId || !cfg.miniAppSecret) {
    throw new Error('未配置 WX_MINI_APPID 或 WX_MINI_APPSECRET');
  }
  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(cfg.miniAppId)}&secret=${encodeURIComponent(cfg.miniAppSecret)}&js_code=${encodeURIComponent(jsCode)}&grant_type=authorization_code`;
  const resp = await fetch(url);
  const data = await resp.json();
  if (!data.openid) {
    throw new Error(data.errmsg || '获取小程序 OpenID 失败');
  }
  return data;
}

/**
 * 外部手机浏览器 H5 统一下单（非微信浏览器降级）
 */
async function createH5Order({ outTradeNo, description, amountFen, clientIp, notifyUrl, storeName = 'WT·顽铁 coffee' }) {
  const cfg = getConfig();
  const payload = {
    appid: cfg.appId,
    mchid: cfg.mchId,
    description: String(description || 'WT·顽铁 coffee 饮品订单').slice(0, 120),
    out_trade_no: outTradeNo,
    notify_url: cfg.notifyUrl || notifyUrl,
    amount: {
      total: Math.max(1, Math.round(amountFen)),
      currency: 'CNY',
    },
    scene_info: {
      payer_client_ip: clientIp || '127.0.0.1',
      h5_info: {
        type: 'Wap',
        app_name: storeName,
      },
    },
  };
  const res = await wxRequest('POST', '/v3/pay/transactions/h5', payload);
  return {
    h5Url: res.h5_url || '',
  };
}

/**
 * 主动向微信支付查单
 */
async function queryOrderByOutTradeNo(outTradeNo) {
  const cfg = getConfig();
  const path = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(cfg.mchId)}`;
  return wxRequest('GET', path, null);
}

/**
 * 微信支付原路退款
 */
async function createRefund({ outTradeNo, outRefundNo, refundFen, totalFen, reason = '门店后台取消退款' }) {
  const payload = {
    out_trade_no: outTradeNo,
    out_refund_no: outRefundNo,
    reason: String(reason).slice(0, 80),
    amount: {
      refund: Math.max(1, Math.round(refundFen)),
      total: Math.max(1, Math.round(totalFen)),
      currency: 'CNY',
    },
  };
  return wxRequest('POST', '/v3/refund/domestic/refunds', payload);
}

/**
 * 校验微信支付 v3 回调签名
 */
function verifyNotifySignature(headers, rawBody) {
  const cfg = getConfig();
  if (!cfg.platformPublicKey) {
    return { verified: false, skipped: true, reason: '未配置 WX_PLATFORM_PUBLIC_KEY' };
  }
  const timestamp = headers['wechatpay-timestamp'];
  const nonce = headers['wechatpay-nonce'];
  const signature = headers['wechatpay-signature'];
  if (!timestamp || !nonce || !signature) {
    return { verified: false, skipped: false, reason: '缺少微信回调签名头' };
  }
  const message = `${timestamp}\n${nonce}\n${rawBody}\n`;
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(message, 'utf8');
  verifier.end();
  const ok = verifier.verify(cfg.platformPublicKey, signature, 'base64');
  return { verified: ok, skipped: false, reason: ok ? '' : '回调签名验签未通过' };
}

/**
 * 解密微信支付 v3 回调密文 (AEAD_AES_256_GCM)
 */
function decryptNotifyResource(resource) {
  const cfg = getConfig();
  if (!cfg.apiV3Key || cfg.apiV3Key.length !== 32) {
    throw new Error('WX_APIV3_KEY 未配置或长度不是 32 位');
  }
  const { ciphertext, nonce, associated_data: aad } = resource || {};
  if (!ciphertext || !nonce) {
    throw new Error('回调密文字段不完整');
  }
  const cipherBuf = Buffer.from(ciphertext, 'base64');
  const authTag = cipherBuf.subarray(cipherBuf.length - 16);
  const encrypted = cipherBuf.subarray(0, cipherBuf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(cfg.apiV3Key, 'utf8'), Buffer.from(nonce, 'utf8'));
  if (aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

/**
 * 微信公众号静默授权 URL（微信内打开自动拿 OpenID，无需弹窗确认）
 */
function buildOAuthAuthorizeUrl(redirectUri, state = 'yunbian') {
  const cfg = getConfig();
  if (!cfg.appId) return null;
  const params = new URLSearchParams({
    appid: cfg.appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'snsapi_base',
    state,
  });
  return `https://open.weixin.qq.com/connect/oauth2/authorize?${params.toString()}#wechat_redirect`;
}

/**
 * 用微信 OAuth2 code 换取 openid
 */
async function exchangeOAuthCode(code) {
  const cfg = getConfig();
  if (!cfg.appId || !cfg.appSecret) {
    throw new Error('未配置 WX_APPID 或 WX_APPSECRET');
  }
  const url = `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${encodeURIComponent(cfg.appId)}&secret=${encodeURIComponent(cfg.appSecret)}&code=${encodeURIComponent(code)}&grant_type=authorization_code`;
  const resp = await fetch(url);
  const data = await resp.json();
  if (!data.openid) {
    throw new Error(data.errmsg || '获取微信 OpenID 失败');
  }
  return data;
}

module.exports = {
  getConfig,
  getWechatPayStatus,
  createJsapiOrder,
  createH5Order,
  queryOrderByOutTradeNo,
  createRefund,
  verifyNotifySignature,
  decryptNotifyResource,
  buildOAuthAuthorizeUrl,
  exchangeOAuthCode,
  exchangeMiniProgramCode,
};
