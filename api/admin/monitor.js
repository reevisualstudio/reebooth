const { sbFetch, requireAuth } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  const user = requireAuth(req, res);
  if (!user) return;

  try {
    const sessions = await sbFetch('sessions?order=started_at.desc&limit=50');
    return res.status(200).json({ ok: true, sessions, server_time: new Date().toISOString() });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
