const { sb, send, requireAdmin } = require('../_lib');
const KEYS = ['studio_name', 'drive_root_folder_id'];
module.exports = async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    if (req.method === 'GET') {
      const rows = await sb('settings?select=*');
      const out = {}; rows.forEach((r) => (out[r.key] = r.value));
      out.google_ready = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN);
      return send(res, 200, out);
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      let folder = String(b.drive_root_folder_id || '').trim();
      const m = /folders\/([\w-]+)/.exec(folder); if (m) folder = m[1]; // boleh tempel link folder utuh
      const rows = [{ key: 'studio_name', value: String(b.studio_name || 'Photobooth').slice(0, 60) }, { key: 'drive_root_folder_id', value: folder }];
      await sb('settings?on_conflict=key', { method: 'POST', body: rows, prefer: 'resolution=merge-duplicates,return=representation' });
      return send(res, 200, { ok: true, drive_root_folder_id: folder });
    }
    send(res, 405, { error: 'Method salah' });
  } catch (e) { send(res, 500, { error: e.message }); }
};
