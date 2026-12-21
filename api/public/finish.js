const { sbFetch, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  try {
    const { session_id } = await readBody(req);
    if (!session_id) return res.status(400).json({ ok: false, error: 'session_id wajib diisi' });

    const updated = await sbFetch(`sessions?id=eq.${encodeURIComponent(session_id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: {
        status: 'done',
        step: 'done',
        finished_at: new Date().toISOString(),
        last_seen: new Date().toISOString(),
      },
    });

    return res.status(200).json({
      ok: true,
      session: updated[0],
      drive_folder_url: updated[0] ? updated[0].drive_folder_url : '',
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
