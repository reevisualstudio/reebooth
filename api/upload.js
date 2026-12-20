// Pelanggan klik upload -> server -> Google Apps Script -> folder Google Drive Anda
const { sb, getSetting, send, readRaw } = require('./_lib');

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method salah' });
    const id = req.query.id;
    if (!/^[0-9a-f-]{36}$/.test(id || '')) return send(res, 400, { error: 'ID sesi salah' });

    const s = (await sb(`sessions?id=eq.${id}&select=*`))[0];
    if (!s) return send(res, 404, { error: 'Sesi tidak ada' });
    // sesi harus aktif (toleransi 5 menit setelah waktu habis)
    if (s.status !== 'active' || new Date(s.ends_at).getTime() + 300000 < Date.now())
      return send(res, 403, { error: 'Sesi sudah berakhir' });

    const buf = await readRaw(req);
    if (!buf.length || buf.length > 4 * 1024 * 1024) return send(res, 413, { error: 'Ukuran file tidak valid (maks 4MB)' });

    const folderId = await getSetting('drive_root_folder_id');
    if (!folderId) return send(res, 400, { error: 'Folder Google Drive belum diatur admin' });
    if (!process.env.GAS_URL || !process.env.GAS_SECRET) return send(res, 500, { error: 'GAS_URL / GAS_SECRET belum diisi di Vercel' });

    const stamp = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Jakarta' }).replace(' ', '_').replace(/:/g, '-').slice(0, 16);
    const name = `${stamp}_${s.token_code}.jpg`;

    const r = await fetch(process.env.GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret: process.env.GAS_SECRET, folderId, name, data: buf.toString('base64') }),
    });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch (e) { return send(res, 502, { error: 'Apps Script tidak merespons benar. Pastikan akses deploy = Anyone.' }); }
    if (!j.ok) return send(res, 502, { error: 'Drive: ' + j.error });

    await sb(`sessions?id=eq.${id}`, { method: 'PATCH', body: { drive_folder_url: j.url, files_uploaded: (s.files_uploaded || 0) + 1 } });
    send(res, 200, { ok: true });
  } catch (e) { send(res, 500, { error: e.message }); }
};
