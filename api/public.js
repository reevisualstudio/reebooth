const { sbFetch, sbRpc, callGas, extractDriveFolderId, readBody } = require('./_lib/supabase');

module.exports = async function handler(req, res) {
  const route = String((req.query && req.query.route) || '').replace(/^\/+/, '');

  try {
    if (route === 'config') {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      const [settingsRows, frames] = await Promise.all([
        sbFetch('settings?select=key,value'),
        sbFetch('frames?active=eq.true&order=sort.asc,created_at.desc'),
      ]);
      const settings = {};
      for (const r of settingsRows || []) settings[r.key] = r.value;

      return res.status(200).json({
        ok: true,
        studio_name: settings.studio_name || 'REEBOOTH',
        wallpaper_url: settings.wallpaper_url || '',
        admin_login_bg_url: settings.admin_login_bg_url || '',
        countdown_seconds: Number(settings.countdown_seconds || 3),
        frames: frames || [],
        print_price: Number(settings.addon_print_price || 10000),
      });
    }

    if (route === 'redeem') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
      const { code } = await readBody(req);
      const cleanCode = String(code || '').trim().toUpperCase();
      if (!cleanCode) return res.status(400).json({ ok: false, error: 'Masukkan kode token terlebih dahulu' });

      const rpcRes = await sbRpc('redeem_token', { p_code: cleanCode });
      const row = Array.isArray(rpcRes) ? rpcRes[0] : rpcRes;

      if (!row || !row.ok) {
        return res.status(400).json({ ok: false, error: (row && row.error_msg) || 'Token hangus' });
      }

      const tok = row.token_row;
      const now = new Date();
      const endsAt = new Date(now.getTime() + Number(tok.duration_minutes || 10) * 60000);

      const created = await sbFetch('sessions', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          token_id: tok.id,
          token_code: tok.code,
          token_label: tok.label || null,
          tema: tok.tema || 'Classic',
          started_at: now.toISOString(),
          ends_at: endsAt.toISOString(),
          status: 'active',
          step: 'customer_info',
          price: Number(tok.price || 0),
          people_count: Number(tok.people_count || 1),
          extra_minutes: Number(tok.extra_minutes || 0),
          extra_prints: Number(tok.extra_prints || 0),
          last_seen: now.toISOString(),
        },
      });

      return res.status(200).json({ ok: true, session: created[0], token: tok });
    }

    if (route === 'session') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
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

      // Tambah cetak: harga dihitung di server, aman jika dikirim ulang
      if (b.extra_prints !== undefined && sess.status === 'active') {
        const n = Math.min(20, Math.max(0, Math.floor(Number(b.extra_prints) || 0)));
        const p = await sbFetch('settings?key=eq.addon_print_price&limit=1');
        const unit = Number((p && p[0] && p[0].value) || 10000);
        updateBody.extra_prints = n;
        updateBody.extra_print_price = unit;
        updateBody.price = Math.max(0, Number(sess.price || 0) + (n - Number(sess.extra_prints || 0)) * unit);
      }

      if (b.start_photo === true && !sess.photo_started_at) {
        updateBody.photo_started_at = new Date().toISOString();
        updateBody.step = 'shooting';
      }

      if (!sess.drive_folder_id && (b.customer_name || sess.customer_name)) {
        const settingsRows = await sbFetch('settings?key=eq.drive_root_folder_id&limit=1');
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
    }

    if (route === 'upload') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
      const b = await readBody(req);
      if (!b.session_id || !b.data || !b.filename) {
        return res.status(400).json({ ok: false, error: 'session_id, filename, dan data wajib diisi' });
      }

      const rows = await sbFetch(`sessions?id=eq.${encodeURIComponent(b.session_id)}&limit=1`);
      const sess = rows && rows[0];
      if (!sess) return res.status(404).json({ ok: false, error: 'Sesi tidak ditemukan' });

      let folderId = sess.drive_folder_id;
      let folderUrl = sess.drive_folder_url;

      if (!folderId) {
        const settingsRows = await sbFetch('settings?key=eq.drive_root_folder_id&limit=1');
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
    }

    if (route === 'finish') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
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
    }

    return res.status(404).json({ ok: false, error: 'Public route tidak ditemukan' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
