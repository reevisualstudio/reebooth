const crypto = require('crypto');

const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_KEY;

async function sb(path, { method = 'GET', body, prefer } = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      Prefer: prefer || 'return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Supabase: ${t}`);
  return t ? JSON.parse(t) : [];
}

async function getSetting(key) {
  const r = await sb(`settings?key=eq.${key}&select=value`);
  return r[0] ? r[0].value : null;
}

function send(res, code, obj) {
  res.status(code).setHeader('Cache-Control', 'no-store').json(obj);
}

async function readRaw(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

// ---------- Admin auth (token bertanda tangan, berlaku 12 jam) ----------
const SECRET = process.env.ADMIN_SECRET || (process.env.ADMIN_PASSWORD || '') + '-secret';
function signAdmin() {
  const exp = String(Date.now() + 12 * 3600 * 1000);
  return exp + '.' + crypto.createHmac('sha256', SECRET).update(exp).digest('hex');
}
function isAdmin(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  const [exp, sig] = t.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const good = crypto.createHmac('sha256', SECRET).update(exp).digest('hex');
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}
function requireAdmin(req, res) {
  if (isAdmin(req)) return true;
  send(res, 401, { error: 'Belum login admin' });
  return false;
}

module.exports = { sb, getSetting, send, readRaw, signAdmin, requireAdmin };
