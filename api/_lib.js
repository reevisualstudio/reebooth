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

// ---------- Google Drive ----------
let gCache = null;
async function gToken() {
  if (gCache && gCache.exp > Date.now()) return gCache.t;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID || '',
      client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN || '',
      grant_type: 'refresh_token',
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('Google login gagal: ' + (j.error_description || j.error || 'cek GOOGLE_* di Vercel'));
  gCache = { t: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 };
  return gCache.t;
}

async function driveCreateFolder(name, parent) {
  const r = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,webViewLink&supportsAllDrives=true', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (await gToken()), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Drive folder: ' + JSON.stringify(j.error || j));
  return j;
}

async function driveUpload(buf, name, mime, parent) {
  const boundary = 'pb' + crypto.randomBytes(8).toString('hex');
  const meta = JSON.stringify({ name, parents: [parent] });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
    buf,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id&supportsAllDrives=true', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (await gToken()), 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Drive upload: ' + JSON.stringify(j.error || j));
  return j;
}

module.exports = { sb, getSetting, send, readRaw, signAdmin, requireAdmin, driveCreateFolder, driveUpload };
