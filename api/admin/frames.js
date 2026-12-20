const { sb, send, requireAdmin } = require('../_lib');
const SB = process.env.SUPABASE_URL, KEY = process.env.SUPABASE_SERVICE_KEY;
const num = (v, d, min, max) => { v = parseFloat(v); return isNaN(v) ? d : Math.min(max, Math.max(min, v)); };

function layout(b) {
  return {
    name: String(b.name || 'Frame').slice(0, 60),
    cols: num(b.cols, 1, 1, 6), rows: num(b.rows, 1, 1, 8),
    pad_top: num(b.pad_top, 5, 0, 60), pad_side: num(b.pad_side, 5, 0, 45), pad_bottom: num(b.pad_bottom, 5, 0, 60),
    gap: num(b.gap, 2, 0, 20), shots: num(b.shots, 6, 1, 12), sort: num(b.sort, 0, 0, 999),
  };
}

module.exports = async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    if (req.method === 'GET') return send(res, 200, await sb('frames?select=*&order=sort.asc,created_at.asc'));
    const b = req.body || {};
    if (req.method === 'POST') {
      const m = /^data:image\/png;base64,(.+)$/.exec(b.image || '');
      if (!m) return send(res, 400, { error: 'Gambar frame harus PNG' });
      const buf = Buffer.from(m[1], 'base64');
      const path = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`;
      const up = await fetch(`${SB}/storage/v1/object/frames/${path}`, {
        method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'image/png' }, body: buf,
      });
      if (!up.ok) return send(res, 500, { error: 'Upload frame gagal: ' + (await up.text()) });
      const row = { ...layout(b), image_url: `${SB}/storage/v1/object/public/frames/${path}`, storage_path: path, w: num(b.w, 1200, 100, 6000), h: num(b.h, 1800, 100, 6000) };
      return send(res, 200, await sb('frames', { method: 'POST', body: row }));
    }
    if (req.method === 'PATCH') {
      const patch = { ...layout(b) };
      if (typeof b.active === 'boolean') patch.active = b.active;
      return send(res, 200, await sb(`frames?id=eq.${b.id}`, { method: 'PATCH', body: patch }));
    }
    if (req.method === 'DELETE') {
      const f = (await sb(`frames?id=eq.${req.query.id}&select=storage_path`))[0];
      if (f) await fetch(`${SB}/storage/v1/object/frames/${f.storage_path}`, { method: 'DELETE', headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
      await sb(`frames?id=eq.${req.query.id}`, { method: 'DELETE' });
      return send(res, 200, { ok: true });
    }
    send(res, 405, { error: 'Method salah' });
  } catch (e) { send(res, 500, { error: e.message }); }
};
