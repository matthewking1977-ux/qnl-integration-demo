// API gateway concerns for the demonstration: API-key authentication, per-key rate limiting
// and JSON error bodies. In production these sit in Azure API Management (subscription keys,
// rate-limit-by-key policy); here they run inside the serverless function.

const crypto = require('crypto');

// Keys come from Vercel environment variables only (never from the browser bundle).
//  QNL_DEMO_API_KEY  public test key printed on docs.html for evaluators (may use `simulate`)
//  QNL_SITE_API_KEY  used only by this site's own server route (/api/demo/search); never sent to the browser
const KEYS = () => {
  const out = new Map();
  if (process.env.QNL_DEMO_API_KEY) out.set(process.env.QNL_DEMO_API_KEY, { name: 'demo', simulate: true, perMinute: 30 });
  if (process.env.QNL_SITE_API_KEY) out.set(process.env.QNL_SITE_API_KEY, { name: 'site', simulate: true, perMinute: 300 });
  return out;
};
const RATE_LIMIT_PER_MINUTE = 30; // published limit for the demo key
const WINDOW_MS = 60_000;

/** Constant-time comparison against every configured key. */
function findKey(given) {
  if (!given) return null;
  const g = Buffer.from(String(given));
  for (const [k, info] of KEYS()) {
    const b = Buffer.from(k);
    if (b.length === g.length && crypto.timingSafeEqual(b, g)) return info;
  }
  return null;
}

// Fixed one-minute windows, counted per serverless instance (production: API Management, shared).
const windows = new Map();
function take(bucket, limit) {
  const now = Date.now();
  let w = windows.get(bucket);
  if (!w || now - w.start >= WINDOW_MS) { w = { start: now, count: 0 }; windows.set(bucket, w); }
  w.count += 1;
  const resetSec = Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000));
  return { ok: w.count <= limit, limit, remaining: Math.max(0, limit - w.count), resetSec };
}

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store'); // keyed API: never cached by the CDN
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

const errorBody = (status, code, en, ar, extra = {}) => ({ requestId: crypto.randomUUID(), status: code, message: { en, ar }, httpStatus: status, ...extra });

/**
 * Checks the X-API-Key header and the per-key rate limit.
 * Returns { key } when the request may proceed, or null after sending 401/403/429.
 * With optional=true a missing key is allowed (returns { key: null }), used by /health.
 */
function authorise(req, res, { optional = false } = {}) {
  const raw = req.headers['x-api-key'];
  if (!raw) {
    if (optional) return { key: null };
    send(res, 401, errorBody(401, 'unauthorized', 'Missing API key. Send it in the X-API-Key header.', 'مفتاح الواجهة البرمجية مفقود. أرسله في الترويسة X-API-Key.'),
      { 'WWW-Authenticate': 'ApiKey header="X-API-Key"' });
    return null;
  }
  const key = findKey(raw);
  if (!key) {
    send(res, 403, errorBody(403, 'forbidden', 'The API key is not valid.', 'مفتاح الواجهة البرمجية غير صالح.'));
    return null;
  }
  const rl = take('key:' + key.name, key.perMinute);
  res.setHeader('X-RateLimit-Limit', String(rl.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
  res.setHeader('X-RateLimit-Reset', String(rl.resetSec));
  if (!rl.ok) {
    send(res, 429, errorBody(429, 'rate-limited', `Too many requests: the limit is ${rl.limit} a minute for this key. Try again in ${rl.resetSec} s.`,
      `عدد الطلبات كبير جدًا: الحد ${rl.limit} طلبًا في الدقيقة لهذا المفتاح. حاول مرة أخرى بعد ${rl.resetSec} ثانية.`, { retryAfterSeconds: rl.resetSec }),
      { 'Retry-After': String(rl.resetSec) });
    return null;
  }
  return { key };
}

/** Per-visitor limit for the site's own server route (the browser never holds a key). */
function limitVisitor(req, res, perMinute) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const rl = take('ip:' + ip, perMinute);
  if (!rl.ok) {
    send(res, 429, errorBody(429, 'rate-limited', `Too many requests from this browser: the limit is ${perMinute} a minute. Try again in ${rl.resetSec} s.`,
      `عدد الطلبات من هذا المتصفح كبير جدًا: الحد ${perMinute} طلبًا في الدقيقة. حاول مرة أخرى بعد ${rl.resetSec} ثانية.`, { retryAfterSeconds: rl.resetSec }),
      { 'Retry-After': String(rl.resetSec) });
    return false;
  }
  return true;
}

/** Query-string parameters as a plain object (works on Vercel and on a plain Node server). */
function queryOf(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  const u = new URL(req.url, 'http://local');
  return Object.fromEntries(u.searchParams);
}

module.exports = { authorise, limitVisitor, send, errorBody, queryOf, RATE_LIMIT_PER_MINUTE, _internals: { windows, KEYS } };
