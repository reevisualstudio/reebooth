// Pelanggan memasukkan token -> membuat sesi baru
const { sb, getSetting, send } = require('./_lib');

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method salah' });
    const code = String((req.body || {}).token || '').trim().toUpperCase();
    if (!code) return send(res, 400, { error: 'Masukkan nomor token' });

    const rows = await sb(`tokens?code=eq.${encodeURIComponent(code)}&select=*`);
    const t = rows[0];
    if (!t) return send(res, 404, { error: 'Token tidak ditemukan' });
    if (!t.active) return send(res, 403, { error: 'Token dinonaktifkan' });
    if (t.used_count >= t.max_uses) return send(res, 403, { error: 'Token sudah habis dipakai' });

    // klaim 1 pemakaian (aman dari dobel pakai)
    const upd = await sb(`tokens?id=eq.${t.id}&used_count=eq.${t.used_count}`, {
      method: 'PATCH',
      body: { used_count: t.used_count + 1 },
    });
    if (!upd.length) return send(res, 409, { error: 'Coba lagi sebentar' });

    const now = Date.now();
    const ends = new Date(now + t.duration_minutes * 60000).toISOString();
    const s = (await sb('sessions', {
      method: 'POST',
      body: {
        token_id: t.id, token_code: t.code, token_label: t.label,
        started_at: new Date(now).toISOString(), ends_at: ends,
        price: t.price, step: 'frame',
      },
    }))[0];

    send(res, 200, {
      session_id: s.id, ends_at: s.ends_at, server_now: Date.now(),
      studio: (await getSetting('studio_name')) || 'Photobooth',
    });
  } catch (e) { send(res, 500, { error: e.message }); }
};
