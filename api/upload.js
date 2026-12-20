// Pelanggan -> server -> Google Drive.  POST biner (JPEG) ?id=SESSION&name=final.jpg
const { sb, getSetting, send, readRaw, driveCreateFolder, driveUpload } = require('./_lib');

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method salah' });
    const id = req.query.id;
    const name = String(req.query.name || 'foto.jpg').replace(/[^\w.\-]/g, '_').slice(0, 60);
    if (!/^[0-9a-f-]{36}$/.test(id || '')) return send(res, 400, { error: 'ID sesi salah' });

    const s = (await sb(`sessions?id=eq.${id}&select=*`))[0];
    if (!s) return send(res, 404, { error: 'Sesi tidak ada' });
    // sesi harus masih aktif (toleransi 5 menit untuk proses upload)
    if (s.status !== 'active' || new Date(s.ends_at).getTime() + 300000 < Date.now())
      return send(res, 403, { error: 'Sesi sudah berakhir' });

    const buf = await readRaw(req);
    if (!buf.length || buf.length > 4 * 1024 * 1024) return send(res, 413, { error: 'Ukuran file tidak valid (maks 4MB)' });

    let folderId = s.drive_folder_id;
    if (!folderId) {
      const root = await getSetting('drive_root_folder_id');
      if (!root) return send(res, 400, { error: 'Folder Google Drive belum diatur admin' });
      const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }).replace(/[: ]/g, (c) => (c === ' ' ? '_' : '-'));
      const f = await driveCreateFolder(`${stamp}_${s.token_code}_${id.slice(0, 4)}`, root);
      folderId = f.id;
      await sb(`sessions?id=eq.${id}`, {
        method: 'PATCH', body: { drive_folder_id: f.id, drive_folder_url: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}` },
      });
    }
    await driveUpload(buf, name, 'image/jpeg', folderId);
    await sb(`sessions?id=eq.${id}`, { method: 'PATCH', body: { files_uploaded: (s.files_uploaded || 0) + 1 } });
    send(res, 200, { ok: true });
  } catch (e) { send(res, 500, { error: e.message }); }
};
