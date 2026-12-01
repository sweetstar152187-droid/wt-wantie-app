const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

function loadSecret() {
  if (process.env.APP_SECRET && process.env.APP_SECRET.length >= 16) {
    return process.env.APP_SECRET;
  }
  const secretPath = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(secretPath)) {
    return fs.readFileSync(secretPath, 'utf8').trim();
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, generated, { mode: 0o600 });
  return generated;
}

const APP_SECRET = loadSecret();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, key] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function b64urlEncode(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function signToken(payload, ttlSec = 60 * 60 * 24 * 30) {
  const header = b64urlEncode({ alg: 'HS256', typ: 'JWT' });
  const body = b64urlEncode({
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSec,
  });
  const sig = crypto
    .createHmac('sha256', APP_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', APP_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function generateDynamicPass(memberNo, nowMs = Date.now()) {
  const windowSec = 60;
  const slot = Math.floor(nowMs / (windowSec * 1000));
  const remainingSec = windowSec - (Math.floor(nowMs / 1000) % windowSec);
  const digest = crypto
    .createHmac('sha256', APP_SECRET)
    .update(`pass:${memberNo}:${slot}`)
    .digest();
  const num1 = String((digest.readUInt16BE(0) % 9000) + 1000);
  const num2 = String((digest.readUInt16BE(2) % 9000) + 1000);
  return {
    code: `WT-${num1}-${num2}`,
    remainingSec,
    slot,
  };
}

function verifyDynamicPass(memberNo, inputCode) {
  const clean = String(inputCode || '').trim().toUpperCase();
  const now = Date.now();
  // Allow current and previous 60s window for scan grace period
  for (const offset of [0, -60000]) {
    if (generateDynamicPass(memberNo, now + offset).code === clean) {
      return true;
    }
  }
  return false;
}

module.exports = {
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  generateDynamicPass,
  verifyDynamicPass,
};
