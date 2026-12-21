const crypto = require('crypto');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'reebooth-default-secret-change-me';
const GAS_URL = process.env.GAS_URL || '';
const GAS_SECRET = process.env.GAS_SECRET || '';

function assertEnv() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('SUPABASE_URL dan SUPABASE_SERVICE_KEY belum diisi di Environment Variables');
  }
}

async function sbFetch(path, { method = 'GET', body, headers = {} } = {}) {
  assertEnv();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.error || data.hint)) || `Supabase error ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

async function sbRpc(fn, params = {}) {
  assertEnv();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.error)) || `RPC ${fn} error ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

const _bucketReady = {};

// Pastikan bucket ada DAN publik. Penyebab umum wallpaper/frame tidak tampil:
// bucket belum dibuat, atau bucket sudah ada tetapi bersifat privat.
async function ensureBucket(bucket) {
  assertEnv();
  if (_bucketReady[bucket]) return;
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
  };
  const created = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: bucket, name: bucket, public: true }),
  });
  if (!created.ok) {
    // Kemungkinan besar sudah ada -> pastikan statusnya publik
    await fetch(`${SUPABASE_URL}/storage/v1/bucket/${bucket}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ public: true }),
    });
  }
  _bucketReady[bucket] = true;
}

async function sbStorageUpload(bucket, objectPath, buffer, contentType) {
  assertEnv();
  await ensureBucket(bucket);
  const cleanPath = objectPath.replace(/^\/+/, '');
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${cleanPath}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': contentType || 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: buffer,
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Upload storage gagal: ${errText}`);
  }
  return {
    storage_path: cleanPath,
    public_url: `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${cleanPath}`,
  };
}

async function sbStorageDelete(bucket, objectPath) {
  if (!objectPath) return;
  assertEnv();
  const cleanPath = objectPath.replace(/^\/+/, '');
  await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${cleanPath}`, {
    method: 'DELETE',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
    },
  });
}

async function callGas(payload) {
  if (!GAS_URL || !GAS_SECRET) {
    throw new Error('GAS_URL atau GAS_SECRET belum diisi di Environment Variables');
  }
  const res = await fetch(GAS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...payload, secret: GAS_SECRET }),
    redirect: 'follow',
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('Respons Google Apps Script tidak valid (pastikan deploy Web App akses Anyone)');
  }
  if (!json.ok) {
    throw new Error(json.error || 'Google Apps Script error');
  }
  return json;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, origHash] = stored.split(':');
  const hash = crypto.scryptSync(password, salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(origHash, 'hex'));
}

function signSession(payload) {
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 7; // 7 hari
  const data = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySession(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', ADMIN_SECRET).update(data).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/rb_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function requireAuth(req, res, requiredRole = null) {
  const token = getBearerToken(req);
  const user = verifySession(token);
  if (!user) {
    res.status(401).json({ ok: false, error: 'Sesi admin berakhir, silakan login ulang' });
    return null;
  }
  if (requiredRole && user.role !== requiredRole) {
    res.status(403).json({ ok: false, error: 'Akses ditolak: khusus Owner' });
    return null;
  }
  return user;
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

function extractDriveFolderId(input) {
  if (!input) return '';
  const str = String(input).trim();
  const match = str.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  const idMatch = str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idMatch) return idMatch[1];
  return str;
}

module.exports = {
  sbFetch,
  sbRpc,
  sbStorageUpload,
  ensureBucket,
  sbStorageDelete,
  callGas,
  hashPassword,
  verifyPassword,
  signSession,
  verifySession,
  requireAuth,
  readBody,
  extractDriveFolderId,
};
