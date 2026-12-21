const crypto = require('crypto');
const { sbFetch, sbStorageUpload, sbStorageDelete, requireAuth, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  const user = requireAuth(req, res);
  if (!user) return;

  try {
    if (req.method === 'GET') {
      const frames = await sbFetch('frames?order=sort.asc,created_at.desc');
      return res.status(200).json({ ok: true, frames });
    }

    if (req.method === 'POST') {
      const b = await readBody(req);
      if (!b.name || !b.image_data) {
        return res.status(400).json({ ok: false, error: 'Nama frame dan gambar wajib diisi' });
      }
      const match = String(b.image_data).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!match) {
        return res.status(400).json({ ok: false, error: 'Format gambar harus Data URL base64 (PNG/JPG)' });
      }
      const contentType = match[1];
      const ext = contentType.includes('png') ? 'png' : 'jpg';
      const buffer = Buffer.from(match[2], 'base64');
      const filename = `frame_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${ext}`;
      const uploaded = await sbStorageUpload('frames', filename, buffer, contentType);

      const created = await sbFetch('frames', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          name: String(b.name).trim(),
          tema: String(b.tema || 'Classic').trim(),
          price: Math.max(0, Number(b.price || 15000)),
          image_url: uploaded.public_url,
          storage_path: uploaded.storage_path,
          w: Number(b.w || 1200),
          h: Number(b.h || 1800),
          cols: Number(b.cols || 2), // Default 4R: 2 kolom x 3 baris = 6 slot kosong (3 kiri, 3 kanan)
          rows: Number(b.rows || 3),
          pad_top: Number(b.pad_top ?? 6),
          pad_side: Number(b.pad_side ?? 5),
          pad_bottom: Number(b.pad_bottom ?? 8),
          gap: Number(b.gap ?? 3),
          shots: Number(b.shots || 10), // Maksimal 10x jepretan
          active: true,
          sort: Number(b.sort || 0),
        },
      });
      return res.status(201).json({ ok: true, frame: created[0] });
    }

    if (req.method === 'PATCH') {
      const b = await readBody(req);
      if (!b.id) return res.status(400).json({ ok: false, error: 'ID frame wajib diisi' });
      const updateBody = {};
      if (b.name !== undefined) updateBody.name = b.name;
      if (b.tema !== undefined) updateBody.tema = b.tema;
      if (b.price !== undefined) updateBody.price = Math.max(0, Number(b.price));
      if (typeof b.active === 'boolean') updateBody.active = b.active;
      if (b.sort !== undefined) updateBody.sort = Number(b.sort);
      await sbFetch(`frames?id=eq.${encodeURIComponent(b.id)}`, { method: 'PATCH', body: updateBody });
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'DELETE') {
      const id = req.query.id || (await readBody(req)).id;
      if (!id) return res.status(400).json({ ok: false, error: 'ID frame wajib diisi' });
      const rows = await sbFetch(`frames?id=eq.${encodeURIComponent(id)}&select=storage_path`);
      if (rows && rows[0] && rows[0].storage_path) {
        await sbStorageDelete('frames', rows[0].storage_path);
      }
      await sbFetch(`frames?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
