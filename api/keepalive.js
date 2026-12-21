const { sbFetch } = require('./_lib/supabase');

module.exports = async function handler(req, res) {
  try {
    const now = new Date().toISOString();
    await sbFetch('settings?on_conflict=key', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: { key: 'last_keepalive', value: now, updated_at: now },
    });
    res.status(200).json({ ok: true, pinged_at: now, message: 'Supabase keep-alive berhasil' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
};
