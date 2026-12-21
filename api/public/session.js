const { sbFetch, callGas, extractDriveFolderId, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  try {
    const b = await readBody(req);
    if (!b.session_id) return res.status(400).json({ ok: false, error: 'session_id wajib diisi' });

    const rows = await sbFetch(`sessions?id=eq.${encodeURIComponent(b.session_id)}&limit=1`);
    const sess = rows && rows[0];
    if (!sess) return res.status(404).json({ ok: false, error: 'Sesi tidak ditemukan' });

    const updateBody = { last_seen: new Date().toISOString() };

    if (b.customer_name !== undefined) updateBody.customer_name = String(b.customer_name).trim();
    if (b.customer_whatsapp !== undefined) updateBody.customer_whatsapp = String(b.customer_whatsapp).trim();
    if (b.frame_id !== undefined) updateBody.frame_id = b.frame_id;
    if (b.frame_name !== undefined) updateBody.frame_name = b.frame_name;
    if (b.tema !== undefined) updateBody.tema = b.tema;
    if (b.step !== undefined) updateBody.step = b.step;

    // Ketika pelanggan klik "Mulai Foto", catat waktu mulai foto untuk Live Monitor
    if (b.start_photo === true && !sess.photo_started_at) {
      updateBody.photo_started_at = new Date().toISOString();
      updateBody.step = 'shooting';
    }

    // Buat folder Google Drive jika belum ada dan nama pelanggan sudah diisi
    if (!sess.drive_folder_id && (b.customer_name || sess.customer_name)) {
      const settingsRows = await sbFetch("settings?key=eq.drive_root_folder_id&limit=1");
      const rootId = extractDriveFolderId(
        (settingsRows && settingsRows[0] && settingsRows[0].value) || process.env.DRIVE_ROOT_FOLDER_ID || ''
      );
      if (rootId) {
        const custName = String(b.customer_name || sess.customer_name || sess.token_label || 'Pelanggan').trim();
        const folderName = `${custName} - ${sess.token_code || 'REEBOOTH'}`;
        try {
          const driveRes = await callGas({ action: 'createFolder', parentFolderId: rootId, name: folderName });
          updateBody.drive_folder_id = driveRes.folderId;
          updateBody.drive_folder_url = driveRes.folderUrl;
        } catch (driveErr) {
          // Jangan gagalkan alur jika GAS belum dikonfigurasi, catat saja
          console.error('GAS createFolder error:', driveErr.message);
        }
      }
    }

    const updated = await sbFetch(`sessions?id=eq.${encodeURIComponent(b.session_id)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: updateBody,
    });

    return res.status(200).json({ ok: true, session: updated[0] });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
