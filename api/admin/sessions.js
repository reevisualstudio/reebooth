// GET ?from=ISO&to=ISO  -> riwayat + data live.   POST {id} -> akhiri sesi paksa
const { sb, send, requireAdmin } = require('../_lib');
module.exports = async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    const nowIso = new Date().toISOString();
    // sesi yang ditinggal > 10 menit setelah habis -> expired
    await sb(`sessions?status=eq.active&ends_at=lt.${new Date(Date.now() - 600000).toISOString()}`, { method: 'PATCH', body: { status: 'expired' }, prefer: 'return=minimal' });

    if (req.method === 'POST') {
      await sb(`sessions?id=eq.${(req.body || {}).id}&status=eq.active`, { method: 'PATCH', body: { status: 'expired', ends_at: nowIso, finished_at: nowIso }, prefer: 'return=minimal' });
      return send(res, 200, { ok: true });
    }
    const { from, to } = req.query;
    let q = 'sessions?select=*&order=started_at.desc&limit=1000';
    if (from) q += `&started_at=gte.${encodeURIComponent(from)}`;
    if (to) q += `&started_at=lt.${encodeURIComponent(to)}`;
    const rows = await sb(q);
    const live = await sb('sessions?status=eq.active&select=*&order=started_at.asc');
    send(res, 200, { server_now: Date.now(), rows, live });
  } catch (e) { send(res, 500, { error: e.message }); }
};
