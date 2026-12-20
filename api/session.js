// GET  ?id=...            -> status & sisa waktu
// POST {id, step, frame_name}  -> heartbeat (dipanggil tiap ~10 detik)
// POST {id, action:'finish'}   -> tandai selesai
const { sb, send } = require('./_lib');

module.exports = async (req, res) => {
  try {
    const id = req.method === 'GET' ? req.query.id : (req.body || {}).id;
    if (!/^[0-9a-f-]{36}$/.test(id || '')) return send(res, 400, { error: 'ID sesi salah' });
    let s = (await sb(`sessions?id=eq.${id}&select=*`))[0];
    if (!s) return send(res, 404, { error: 'Sesi tidak ada' });

    if (req.method === 'POST' && s.status === 'active') {
      const b = req.body, patch = { last_seen: new Date().toISOString() };
      if (b.step) patch.step = String(b.step).slice(0, 20);
      if (b.frame_name) patch.frame_name = String(b.frame_name).slice(0, 80);
      if (b.action === 'finish') { patch.status = 'done'; patch.step = 'done'; patch.finished_at = patch.last_seen; }
      if (new Date(s.ends_at).getTime() + 300000 < Date.now() && b.action !== 'finish') { patch.status = 'expired'; }
      s = (await sb(`sessions?id=eq.${id}`, { method: 'PATCH', body: patch }))[0];
    }
    send(res, 200, { status: s.status, ends_at: s.ends_at, server_now: Date.now() });
  } catch (e) { send(res, 500, { error: e.message }); }
};
