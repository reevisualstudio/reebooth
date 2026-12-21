const crypto = require('crypto');
const { sbFetch, sbRpc, sbStorageUpload, callGas, extractDriveFolderId, requireAuth, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  const user = requireAuth(req, res);
  if (!user) return;

  try {
    if (req.method === 'GET') {
      const rows = await sbFetch('settings?select=key,value,updated_at');
      const settings = {};
      for (const r of rows || []) settings[r.key] = r.value;

      let storage = { used_bytes: 0, file_count: 0, quota_bytes: 1073741824, percent: 0 };
      try {
        const usage = await sbRpc('get_storage_usage');
        if (usage) {
          const pct = usage.quota_bytes > 0 ? Math.min(100, (usage.used_bytes / usage.quota_bytes) * 100) : 0;
          storage = { ...usage, percent: Number(pct.toFixed(2)) };
        }
      } catch {
        // Fallback jika RPC belum dijalankan
      }

      return res.status(200).json({ ok: true, settings, storage });
    }

    if (req.method === 'POST') {
      const b = await readBody(req);

      // Test koneksi folder Google Drive
      if (b.action === 'test_drive') {
        const folderId = extractDriveFolderId(b.drive_url || process.env.DRIVE_ROOT_FOLDER_ID || '');
        if (!folderId) return res.status(400).json({ ok: false, error: 'Link atau ID Folder Google Drive kosong' });
        const result = await callGas({ action: 'testFolder', folderId });
        return res.status(200).json({ ok: true, folderName: result.folderName, folderUrl: result.folderUrl });
      }

      // Upload wallpaper baru ke Supabase Storage
      if (b.action === 'upload_wallpaper') {
        const match = String(b.image_data || '').match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (!match) return res.status(400).json({ ok: false, error: 'Format gambar wallpaper tidak valid' });
        const ext = match[1].includes('png') ? 'png' : 'jpg';
        const buffer = Buffer.from(match[2], 'base64');
        const path = `wallpapers/bg_${Date.now()}_${crypto.randomBytes(2).toString('hex')}.${ext}`;
        const uploaded = await sbStorageUpload('frames', path, buffer, match[1]);

        await sbFetch('settings?on_conflict=key', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: { key: 'wallpaper_url', value: uploaded.public_url, updated_at: new Date().toISOString() },
        });
        return res.status(200).json({ ok: true, wallpaper_url: uploaded.public_url });
      }

      // Simpan pengaturan umum & link Google Drive
      const updates = [];
      const now = new Date().toISOString();
      if (b.drive_root_folder_url !== undefined) {
        const urlStr = String(b.drive_root_folder_url).trim();
        const folderId = extractDriveFolderId(urlStr);
        updates.push({ key: 'drive_root_folder_url', value: urlStr, updated_at: now });
        updates.push({ key: 'drive_root_folder_id', value: folderId, updated_at: now });
      }
      if (b.wallpaper_url !== undefined) {
        updates.push({ key: 'wallpaper_url', value: String(b.wallpaper_url).trim(), updated_at: now });
      }
      if (b.studio_name !== undefined) {
        updates.push({ key: 'studio_name', value: String(b.studio_name).trim(), updated_at: now });
      }
      if (b.countdown_seconds !== undefined) {
        updates.push({ key: 'countdown_seconds', value: String(b.countdown_seconds), updated_at: now });
      }

      if (updates.length > 0) {
        await sbFetch('settings?on_conflict=key', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: updates,
        });
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
