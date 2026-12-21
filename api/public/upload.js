const { sbFetch, sbRpc, callGas, extractDriveFolderId, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  try {
    const b = await readBody(req);
    if (!b.session_id || !b.data || !b.filename) {
      return res.status(400).json({ ok: false, error: 'session_id, filename, dan data wajib diisi' });
    }

    const rows = await sbFetch(`sessions?id=eq.${encodeURIComponent(b.session_id)}&limit=1`);
    const sess = rows && rows[0];
    if (!sess) return res.status(404).json({ ok: false, error: 'Sesi tidak ditemukan' });

    let folderId = sess.drive_folder_id;
    let folderUrl = sess.drive_folder_url;

    // Jika folder belum dibuat saat step sebelumnya, buat sekarang
    if (!folderId) {
      const settingsRows = await sbFetch("settings?key=eq.drive_root_folder_id&limit=1");
      const rootId = extractDriveFolderId(
        (settingsRows && settingsRows[0] && settingsRows[0].value) || process.env.DRIVE_ROOT_FOLDER_ID || ''
      );
      if (!rootId) {
        return res.status(400).json({ ok: false, error: 'Folder Google Drive belum diatur di Admin -> Pengaturan Penyimpanan' });
      }
      const custName = String(sess.customer_name || sess.token_label || 'Pelanggan').trim();
      const driveRes = await callGas({
        action: 'createFolder',
        parentFolderId: rootId,
        name: `${custName} - ${sess.token_code || 'REEBOOTH'}`,
      });
      folderId = driveRes.folderId;
      folderUrl = driveRes.folderUrl;
      await sbFetch(`sessions?id=eq.${encodeURIComponent(sess.id)}`, {
        method: 'PATCH',
        body: { drive_folder_id: folderId, drive_folder_url: folderUrl },
      });
    }

    const uploadRes = await callGas({
      action: 'uploadFile',
      folderId,
      name: b.filename,
      mimeType: b.mime_type || 'image/jpeg',
      data: b.data,
    });

    const filesCount = await sbRpc('increment_session_files', { p_session_id: sess.id });

    return res.status(200).json({
      ok: true,
      file_url: uploadRes.url,
      drive_folder_url: folderUrl,
      files_uploaded: filesCount,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
