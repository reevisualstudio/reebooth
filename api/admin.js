const crypto = require('crypto');
const {
  sbFetch,
  sbRpc,
  sbStorageUpload,
  sbStorageDelete,
  callGas,
  extractDriveFolderId,
  hashPassword,
  requireAuth,
  readBody,
} = require('./_lib/supabase');

const wibMonth = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
async function getSetting(key, def = '') {
  const r = await sbFetch(`settings?key=eq.${encodeURIComponent(key)}&limit=1`);
  return r && r[0] && r[0].value != null ? r[0].value : def;
}
async function setSetting(key, value) {
  await sbFetch('settings?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { key, value: String(value), updated_at: new Date().toISOString() } });
}

function generateCode() {
  return 'RB-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

const BASE_DURATION_MINUTES = 10;
const TIME_BLOCK_MINUTES = 5;

function clampInt(v, min, max) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

// Harga tambahan (bisa diubah dari panel Token & Harga). Default: 5 menit = 10 ribu, cetak frame = 10 ribu.
async function getAddonPrices() {
  const rows = await sbFetch('settings?key=in.(addon_time_price,addon_print_price)&select=key,value');
  const map = {};
  for (const r of rows || []) {
    if (r.value !== null && r.value !== '' && Number.isFinite(Number(r.value))) map[r.key] = Number(r.value);
  }
  return {
    time_price: map.addon_time_price ?? 10000,
    print_price: map.addon_print_price ?? 10000,
    time_minutes: TIME_BLOCK_MINUTES,
  };
}

function calcGrowth(current, previous) {
  if (previous === 0) return current > 0 ? 100 : 0;
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

module.exports = async function handler(req, res) {
  const route = String((req.query && req.query.route) || '').replace(/^\/+/, '');
  const ownerOnly = ['users', 'employees', 'worklogs', 'quota', 'frames', 'settings'].includes(route) || (route === 'themes' && req.method !== 'GET') || (route === 'finance' && req.method !== 'GET') || (route === 'manual' && req.method === 'DELETE') || (route === 'monitor' && req.method !== 'GET');
  const user = requireAuth(req, res, ownerOnly ? 'owner' : null);
  if (!user) return;

  try {
    // Profil pribadi: setiap akun hanya bisa membaca & mengubah miliknya sendiri
    if (route === 'profile') {
      const key = `profile_${user.id}`;
      const rows = await sbFetch(`settings?key=eq.${encodeURIComponent(key)}&limit=1`);
      let profile = {};
      try { profile = JSON.parse((rows && rows[0] && rows[0].value) || '{}'); } catch {}
      if (req.method === 'POST') {
        const b = await readBody(req);
        const ok = {
          photo: (v) => v === '' || (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v) && v.length < 150000),
          whatsapp: (v) => /^[0-9+ -]{0,20}$/.test(v),
          theme: (v) => v === 'light' || v === 'dark',
          lang: (v) => v === 'id' || v === 'en',
          accent: (v) => /^(#[0-9a-f]{6})?$/i.test(v),
          side: (v) => /^(#[0-9a-f]{6})?$/i.test(v),
          bg: (v) => /^(#[0-9a-f]{6})?$/i.test(v),
          color: (v) => /^(#[0-9a-f]{6})?$/i.test(v),
          bright: (v) => /^\d{1,3}$/.test(v),
          temp: (v) => /^\d{1,3}$/.test(v),
        };
        for (const k of Object.keys(ok)) {
          if (b[k] === undefined) continue;
          if (typeof b[k] !== 'string' || !ok[k](b[k])) return res.status(400).json({ ok: false, error: `Isian ${k} tidak valid` });
          profile[k] = b[k];
        }
        await sbFetch('settings?on_conflict=key', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: { key, value: JSON.stringify(profile), updated_at: new Date().toISOString() },
        });
      }
      // Hari kerja bulan ini (WIB) dari data yang diisi Owner: cocokkan nama akun, lalu nomor WhatsApp
      let work = null;
      try {
        const digits = (v) => String(v || '').replace(/\D/g, '').replace(/^62/, '0');
        const list = (await sbFetch('employees?active=eq.true')) || [];
        const emp = list.find((e) => String(e.name).trim().toLowerCase() === user.username.toLowerCase())
          || (digits(profile.whatsapp).length >= 9 && list.find((e) => digits(e.whatsapp) === digits(profile.whatsapp)));
        if (emp) {
          const month = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7);
          const [y, mo] = month.split('-').map(Number);
          const next = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
          const logs = await sbFetch(`work_logs?select=work_date,work_hours,overtime_hours&employee_id=eq.${encodeURIComponent(emp.id)}&work_date=gte.${month}-01&work_date=lt.${next}`);
          const days = new Set((logs || []).filter((l) => Number(l.work_hours) > 0 || Number(l.overtime_hours) > 0).map((l) => l.work_date)).size;
          work = { name: emp.name, whatsapp: emp.whatsapp || '', days };
        }
      } catch (e) { console.error('profile work days:', e.message); }
      return res.status(200).json({ ok: true, profile, work });
    }

    if (route === 'monitor') {
      const wibDay = new Date(`${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)}T00:00:00+07:00`);
      if (req.method === 'POST') {
        // Bersihkan layar (khusus owner): hapus permanen SEMUA sesi & antrean manual, sehingga pendapatan ikut ter-reset.
        const gone = await sbFetch('sessions?started_at=gte.1970-01-01T00:00:00Z', { method: 'DELETE', headers: { Prefer: 'return=representation' } });
        const goneManual = await sbFetch('manual_orders?created_at=gte.1970-01-01T00:00:00Z', { method: 'DELETE', headers: { Prefer: 'return=representation' } });
        return res.status(200).json({ ok: true, deleted: (gone || []).length, deleted_manual: (goneManual || []).length });
      }
      if (req.method === 'DELETE') {
        if (!req.query.id) return res.status(400).json({ ok: false, error: 'ID sesi wajib diisi' });
        await sbFetch(`sessions?id=eq.${encodeURIComponent(req.query.id)}`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
      const sessions = await sbFetch('sessions?hidden=eq.false&order=started_at.desc&limit=50');
      return res.status(200).json({ ok: true, sessions, server_time: new Date().toISOString() });
    }

    if (route === 'users') {
      if (req.method === 'GET') {
        const users = await sbFetch('app_users?select=id,username,role,active,created_at&order=created_at.asc');
        return res.status(200).json({ ok: true, users });
      }
      if (req.method === 'POST') {
        const { username, password, role } = await readBody(req);
        const cleanUser = String(username || '').trim().toLowerCase();
        if (!cleanUser || !password || password.length < 4) {
          return res.status(400).json({ ok: false, error: 'Username wajib diisi dan password minimal 4 karakter' });
        }
        const created = await sbFetch('app_users', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: {
            username: cleanUser,
            password_hash: hashPassword(String(password)),
            role: role === 'owner' ? 'owner' : 'operator',
            active: true,
          },
        });
        const u = created[0];
        return res.status(201).json({ ok: true, user: { id: u.id, username: u.username, role: u.role, active: u.active } });
      }
      if (req.method === 'DELETE') {
        const id = req.query.id || (await readBody(req)).id;
        if (!id) return res.status(400).json({ ok: false, error: 'ID user wajib diisi' });
        await sbFetch(`app_users?id=eq.${encodeURIComponent(id)}&username=neq.owner`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
      return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    if (route === 'tokens') {
      if (req.method === 'GET') {
        const tokens = await sbFetch('tokens?order=created_at.desc&limit=200');
        return res.status(200).json({ ok: true, tokens });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const code = b.code ? String(b.code).trim().toUpperCase() : generateCode();

        // Harga dihitung di server dari tema + harga tambahan, bukan dari angka kiriman browser.
        const temaName = String(b.tema || '').trim();
        if (!temaName) return res.status(400).json({ ok: false, error: 'Pilih tema terlebih dahulu' });
        const themeRows = await sbFetch(`themes?name=eq.${encodeURIComponent(temaName)}&limit=1`);
        const theme = themeRows && themeRows[0];
        if (!theme) return res.status(400).json({ ok: false, error: 'Tema belum dibuat. Tambahkan dulu di panel Tema' });

        const addons = await getAddonPrices();
        const peopleCount = clampInt(b.people_count, 1, 20);
        const timeBlocks = clampInt(b.extra_time_blocks, 0, 12);
        const extraPrints = 0; // tambah cetak sekarang dipilih pelanggan di aplikasi
        const extraMinutes = timeBlocks * TIME_BLOCK_MINUTES;
        const pricePerPerson = Number(theme.price_per_person || 0);

        const price =
          peopleCount * pricePerPerson +
          timeBlocks * addons.time_price +
          extraPrints * addons.print_price;

        const created = await sbFetch('tokens', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: {
            code,
            label: b.label ? String(b.label).trim() : null,
            tema: theme.name,
            people_count: peopleCount,
            extra_minutes: extraMinutes,
            extra_prints: extraPrints,
            base_price: pricePerPerson,
            extra_person_price: pricePerPerson,
            extra_time_price: addons.time_price,
            extra_print_price: addons.print_price,
            price,
            max_uses: 1,
            created_by: `${user.username} (${user.role === 'owner' ? 'Owner' : 'Admin'})`,
            duration_minutes: Number(theme.duration_minutes || BASE_DURATION_MINUTES) + extraMinutes,
            active: true,
          },
        });
        return res.status(201).json({ ok: true, token: created[0] });
      }
      if (req.method === 'PATCH') {
        const b = await readBody(req);
        if (!b.id) return res.status(400).json({ ok: false, error: 'ID token wajib diisi' });
        const updateBody = {};
        if (b.label !== undefined) updateBody.label = String(b.label).trim();
        if (b.price !== undefined && b.price !== '') updateBody.price = Math.max(0, Number(b.price));
        if (Object.keys(updateBody).length === 0) return res.status(400).json({ ok: false, error: 'Tidak ada data yang diubah' });
        const updated = await sbFetch(`tokens?id=eq.${encodeURIComponent(b.id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: updateBody,
        });
        return res.status(200).json({ ok: true, token: updated[0] });
      }
      if (req.method === 'DELETE') {
        const id = req.query.id || (await readBody(req)).id;
        if (!id) return res.status(400).json({ ok: false, error: 'ID token wajib diisi' });
        await sbFetch(`tokens?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
      return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    if (route === 'themes') {
      if (req.method === 'GET') {
        const themes = await sbFetch('themes?order=created_at.asc');
        const addons = await getAddonPrices();
        return res.status(200).json({ ok: true, themes, addons });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const now = new Date().toISOString();

        if (b.action === 'save_addons') {
          const timePrice = Math.max(0, Number(b.time_price));
          const printPrice = Math.max(0, Number(b.print_price));
          if (!Number.isFinite(timePrice) || !Number.isFinite(printPrice)) {
            return res.status(400).json({ ok: false, error: 'Harga tambahan harus berupa angka' });
          }
          await sbFetch('settings?on_conflict=key', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: [
              { key: 'addon_time_price', value: String(timePrice), updated_at: now },
              { key: 'addon_print_price', value: String(printPrice), updated_at: now },
            ],
          });
          return res.status(200).json({ ok: true });
        }

        const name = String(b.name || '').trim();
        const price = Number(b.price_per_person);
        if (!name) return res.status(400).json({ ok: false, error: 'Nama tema wajib diisi' });
        if (!Number.isFinite(price) || price < 0) return res.status(400).json({ ok: false, error: 'Harga per orang tidak valid' });
        try {
          const created = await sbFetch('themes', {
            method: 'POST',
            headers: { Prefer: 'return=representation' },
            body: { name, price_per_person: Math.round(price), duration_minutes: clampInt(b.duration_minutes || BASE_DURATION_MINUTES, 1, 120), active: true },
          });
          return res.status(201).json({ ok: true, theme: created[0] });
        } catch (e) {
          if (/duplicate|unique/i.test(e.message)) return res.status(400).json({ ok: false, error: 'Nama tema sudah ada' });
          throw e;
        }
      }
      if (req.method === 'PATCH') {
        const b = await readBody(req);
        if (!b.id) return res.status(400).json({ ok: false, error: 'ID tema wajib diisi' });
        const current = await sbFetch(`themes?id=eq.${encodeURIComponent(b.id)}&limit=1`);
        const old = current && current[0];
        if (!old) return res.status(404).json({ ok: false, error: 'Tema tidak ditemukan' });

        const updateBody = {};
        if (b.name !== undefined) {
          const n = String(b.name).trim();
          if (!n) return res.status(400).json({ ok: false, error: 'Nama tema tidak boleh kosong' });
          updateBody.name = n;
        }
        if (b.price_per_person !== undefined) {
          const p = Number(b.price_per_person);
          if (!Number.isFinite(p) || p < 0) return res.status(400).json({ ok: false, error: 'Harga per orang tidak valid' });
          updateBody.price_per_person = Math.round(p);
        }
        if (b.duration_minutes !== undefined) updateBody.duration_minutes = clampInt(b.duration_minutes, 1, 120);
        try {
          const updated = await sbFetch(`themes?id=eq.${encodeURIComponent(b.id)}`, {
            method: 'PATCH',
            headers: { Prefer: 'return=representation' },
            body: updateBody,
          });
          // Jika nama tema diganti, frame & token yang belum dipakai ikut diperbarui
          if (updateBody.name && updateBody.name !== old.name) {
            await sbFetch(`frames?tema=eq.${encodeURIComponent(old.name)}`, { method: 'PATCH', body: { tema: updateBody.name } });
            await sbFetch(`tokens?tema=eq.${encodeURIComponent(old.name)}&used_count=eq.0`, { method: 'PATCH', body: { tema: updateBody.name } });
          }
          return res.status(200).json({ ok: true, theme: updated[0] });
        } catch (e) {
          if (/duplicate|unique/i.test(e.message)) return res.status(400).json({ ok: false, error: 'Nama tema sudah ada' });
          throw e;
        }
      }
      if (req.method === 'DELETE') {
        const id = req.query.id || (await readBody(req)).id;
        if (!id) return res.status(400).json({ ok: false, error: 'ID tema wajib diisi' });
        await sbFetch(`themes?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
      return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    if (route === 'frames') {
      if (req.method === 'GET') {
        const frames = await sbFetch('frames?order=sort.asc,created_at.desc');
        return res.status(200).json({ ok: true, frames });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        if (!b.name || !b.image_data) return res.status(400).json({ ok: false, error: 'Nama frame dan gambar wajib diisi' });
        const match = String(b.image_data).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (!match) return res.status(400).json({ ok: false, error: 'Format gambar harus Data URL base64' });
        const ext = match[1].includes('png') ? 'png' : 'jpg';
        const buffer = Buffer.from(match[2], 'base64');
        const filename = `frame_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.${ext}`;
        const uploaded = await sbStorageUpload('frames', filename, buffer, match[1]);
        const frameTema = String(b.tema || 'Classic').trim();
        const themeRows = await sbFetch(`themes?name=eq.${encodeURIComponent(frameTema)}&limit=1`);
        const framePrice = themeRows && themeRows[0] ? Number(themeRows[0].price_per_person || 0) : 0;
        const created = await sbFetch('frames', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: {
            name: String(b.name).trim(),
            tema: frameTema,
            price: framePrice,
            image_url: uploaded.public_url,
            storage_path: uploaded.storage_path,
            w: 1200, h: 1800, cols: 2, rows: 3, pad_top: 6, pad_side: 5, pad_bottom: 8, gap: 3, shots: 10, active: true, sort: 0,
          },
        });
        return res.status(201).json({ ok: true, frame: created[0] });
      }
      if (req.method === 'DELETE') {
        const id = req.query.id || (await readBody(req)).id;
        if (!id) return res.status(400).json({ ok: false, error: 'ID frame wajib diisi' });
        const rows = await sbFetch(`frames?id=eq.${encodeURIComponent(id)}&select=storage_path`);
        if (rows && rows[0] && rows[0].storage_path) await sbStorageDelete('frames', rows[0].storage_path);
        await sbFetch(`frames?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
      return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    if (route === 'settings') {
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
        } catch {}
        return res.status(200).json({ ok: true, settings, storage });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        if (b.action === 'test_drive') {
          const folderId = extractDriveFolderId(b.drive_url || process.env.DRIVE_ROOT_FOLDER_ID || '');
          if (!folderId) return res.status(400).json({ ok: false, error: 'Link atau ID Folder Google Drive kosong' });
          const result = await callGas({ action: 'testFolder', folderId });
          return res.status(200).json({ ok: true, folderName: result.folderName, folderUrl: result.folderUrl });
        }
        if (b.action === 'upload_login_bg' || b.action === 'remove_login_bg') {
          let url = '';
          if (b.action === 'upload_login_bg') {
            const m = String(b.image_data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
            if (!m) return res.status(400).json({ ok: false, error: 'Format gambar tidak valid' });
            const buf = Buffer.from(m[2], 'base64');
            if (buf.length > 3.5 * 1024 * 1024) return res.status(413).json({ ok: false, error: 'Ukuran gambar terlalu besar (maks 3,5 MB)' });
            const ext = m[1].split('/')[1].replace('jpeg', 'jpg');
            url = (await sbStorageUpload('frames', `wallpapers/login_${Date.now()}.${ext}`, buf, m[1])).public_url;
          }
          await sbFetch('settings?on_conflict=key', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: { key: 'admin_login_bg_url', value: url, updated_at: new Date().toISOString() },
          });
          return res.status(200).json({ ok: true, admin_login_bg_url: url });
        }
        if (b.action === 'remove_wallpaper') {
          await sbFetch('settings?on_conflict=key', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: { key: 'wallpaper_url', value: '', updated_at: new Date().toISOString() },
          });
          return res.status(200).json({ ok: true });
        }
        if (b.action === 'upload_wallpaper') {
          const match = String(b.image_data || '').match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
          if (!match) return res.status(400).json({ ok: false, error: 'Format gambar wallpaper tidak valid' });
          const ext = match[1].includes('png') ? 'png' : 'jpg';
          const buffer = Buffer.from(match[2], 'base64');
          if (buffer.length > 3.5 * 1024 * 1024) {
            return res.status(413).json({ ok: false, error: 'Ukuran wallpaper terlalu besar (maks 3,5 MB setelah dikompres)' });
          }
          const path = `wallpapers/bg_${Date.now()}_${crypto.randomBytes(2).toString('hex')}.${ext}`;
          const uploaded = await sbStorageUpload('frames', path, buffer, match[1]);
          await sbFetch('settings?on_conflict=key', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: { key: 'wallpaper_url', value: uploaded.public_url, updated_at: new Date().toISOString() },
          });
          return res.status(200).json({ ok: true, wallpaper_url: uploaded.public_url });
        }
        const updates = [];
        const now = new Date().toISOString();
        if (b.drive_root_folder_url !== undefined) {
          const urlStr = String(b.drive_root_folder_url).trim();
          updates.push({ key: 'drive_root_folder_url', value: urlStr, updated_at: now });
          updates.push({ key: 'drive_root_folder_id', value: extractDriveFolderId(urlStr), updated_at: now });
        }
        if (b.wallpaper_url !== undefined) {
          updates.push({ key: 'wallpaper_url', value: String(b.wallpaper_url).trim(), updated_at: now });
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
    }

    if (route === 'employees') {
      if (req.method === 'GET') return res.status(200).json({ ok: true, employees: await sbFetch('employees?active=eq.true&order=name.asc') });
      const b = await readBody(req);
      if (req.method === 'POST') {
        const name = String(b.name || '').trim();
        if (!name) return res.status(400).json({ ok: false, error: 'Nama karyawan wajib diisi' });
        const c = await sbFetch('employees', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { name, whatsapp: String(b.whatsapp || '').trim() || null } });
        return res.status(200).json({ ok: true, employee: c[0] });
      }
      if (req.method === 'PATCH') {
        const upd = {};
        if (b.name !== undefined && String(b.name).trim()) upd.name = String(b.name).trim();
        if (b.whatsapp !== undefined) upd.whatsapp = String(b.whatsapp || '').trim() || null;
        await sbFetch(`employees?id=eq.${encodeURIComponent(b.id)}`, { method: 'PATCH', body: upd });
        return res.status(200).json({ ok: true });
      }
      if (req.method === 'DELETE') {
        await sbFetch(`employees?id=eq.${encodeURIComponent(req.query.id || b.id)}`, { method: 'PATCH', body: { active: false } });
        return res.status(200).json({ ok: true });
      }
    }

    if (route === 'worklogs') {
      if (req.method === 'GET') {
        let q = 'work_logs?select=*,employees(name)&order=work_date.desc,created_at.desc&limit=1000';
        const m = String(req.query.month || '');
        if (/^\d{4}-\d{2}$/.test(m)) {
          const [y, mo] = m.split('-').map(Number);
          const next = mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01`;
          q += `&work_date=gte.${m}-01&work_date=lt.${next}`;
        }
        if (req.query.employee_id) q += `&employee_id=eq.${encodeURIComponent(req.query.employee_id)}`;
        return res.status(200).json({ ok: true, logs: await sbFetch(q) });
      }
      const b = await readBody(req);
      if (req.method === 'POST') {
        if (!b.employee_id || !b.work_date) return res.status(400).json({ ok: false, error: 'Karyawan dan tanggal kerja wajib diisi' });
        const c = await sbFetch('work_logs', { method: 'POST', headers: { Prefer: 'return=representation' }, body: {
          employee_id: b.employee_id, work_date: b.work_date,
          work_hours: Math.max(0, Number(b.work_hours) || 0), overtime_hours: Math.max(0, Number(b.overtime_hours) || 0),
          bonus: Math.round(Math.max(0, Number(b.bonus) || 0)), note: b.note ? String(b.note).trim() : null, created_by: user.username } });
        return res.status(200).json({ ok: true, log: c[0] });
      }
      if (req.method === 'PATCH') {
        await sbFetch(`work_logs?id=eq.${encodeURIComponent(b.id)}`, { method: 'PATCH', body: {
          work_date: b.work_date, work_hours: Math.max(0, Number(b.work_hours) || 0), overtime_hours: Math.max(0, Number(b.overtime_hours) || 0),
          bonus: Math.round(Math.max(0, Number(b.bonus) || 0)), note: b.note ? String(b.note).trim() : null } });
        return res.status(200).json({ ok: true });
      }
      if (req.method === 'DELETE') {
        await sbFetch(`work_logs?id=eq.${encodeURIComponent(req.query.id || b.id)}`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
    }

    if (route === 'quota') {
      // Kuota WhatsApp dihitung dari pesan yang terkirim lewat aplikasi ini; kuncinya per bulan, jadi otomatis penuh lagi tiap bulan baru.
      if (req.method === 'POST') {
        const b = await readBody(req);
        await setSetting('wa_monthly_limit', clampInt(b.limit, 1, 1000000));
      }
      const limit = Number(await getSetting('wa_monthly_limit', '1000')) || 1000;
      const month = wibMonth();
      const sent = Number(await getSetting(`wa_sent_${month}`, '0')) || 0;
      let storage = { used_bytes: 0, quota_bytes: 1073741824, file_count: 0 };
      try { const u = await sbRpc('get_storage_usage'); if (u) storage = u; } catch {}
      return res.status(200).json({ ok: true, month, wa: { limit, sent, left: Math.max(0, limit - sent) }, storage });
    }

    if (route === 'sendwa') {
      if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
      const b = await readBody(req);
      const token = process.env.FONNTE_TOKEN || '';
      if (!token) return res.status(400).json({ ok: false, error: 'FONNTE_TOKEN belum diisi di Vercel' });
      let target = String(b.target || '').replace(/\D/g, '');
      if (target.startsWith('62')) target = '0' + target.slice(2);
      if (target.length < 9) return res.status(400).json({ ok: false, error: 'Nomor WhatsApp pelanggan tidak valid' });
      const send = async (withFile) => {
        const fd = new FormData();
        fd.append('target', target); fd.append('message', String(b.message || '')); fd.append('countryCode', '62');
        if (withFile) { fd.append('file', new Blob([Buffer.from(String(b.file_base64), 'base64')], { type: 'application/pdf' }), String(b.filename || 'slip-gaji.pdf')); fd.append('filename', String(b.filename || 'slip-gaji.pdf')); }
        const r = await fetch('https://api.fonnte.com/send', { method: 'POST', headers: { Authorization: token }, body: fd });
        return r.json().catch(() => ({}));
      };
      let j = await send(!!b.file_base64), fallback = false;
      // Paket gratis Fonnte kemungkinan tidak mendukung kirim file: kirim versi teks sebagai cadangan
      if (!j.status && b.file_base64 && b.fallback_message) { b.message = b.fallback_message; j = await send(false); fallback = j.status; }
      if (!j.status) return res.status(502).json({ ok: false, error: 'Pesan tidak terkirim (kuota Fonnte mungkin habis atau device terputus): ' + (j.reason || 'tidak ada respons') + '. Data tetap tersimpan.' });
      try { const key = `wa_sent_${wibMonth()}`; await setSetting(key, Number(await getSetting(key, '0')) + 1); } catch {}
      return res.status(200).json({ ok: true, fallback });
    }

    if (route === 'manual') {
      if (req.method === 'GET') {
        let q = 'manual_orders?order=created_at.desc&limit=100';
        const d = String((req.query && req.query.date) || '');
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
          const from = new Date(`${d}T00:00:00+07:00`);
          if (!Number.isNaN(from.getTime())) {
            const to = new Date(from.getTime() + 86400000);
            q = `manual_orders?created_at=gte.${from.toISOString()}&created_at=lt.${to.toISOString()}&order=created_at.desc&limit=1000`;
          }
        }
        return res.status(200).json({ ok: true, orders: await sbFetch(q) });
      }
      const b = await readBody(req);
      if (req.method === 'DELETE') {
        if (req.query.all === '1') {
          await sbFetch('manual_orders?created_at=gte.1970-01-01T00:00:00Z', { method: 'DELETE' });
          return res.status(200).json({ ok: true });
        }
        await sbFetch(`manual_orders?id=eq.${encodeURIComponent(req.query.id || b.id)}`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
      if (req.method === 'PATCH' && b.action === 'edit') {
        const rows = await sbFetch(`manual_orders?id=eq.${encodeURIComponent(b.id)}&limit=1`);
        const o = rows && rows[0];
        if (!o) return res.status(404).json({ ok: false, error: 'Antrean tidak ditemukan' });
        const addons = await getAddonPrices();
        const extras = Array.isArray(o.extras) ? o.extras.slice() : [];
        let add = 0, addMin = 0;
        const prints = clampInt(b.add_prints, 0, 20), blocks = clampInt(b.add_time_blocks, 0, 12);
        if (prints) { const a = prints * addons.print_price; add += a; extras.push({ label: `Tambah cetak ${prints} lembar`, amount: a }); }
        if (blocks) { const a = blocks * addons.time_price; add += a; addMin = blocks * TIME_BLOCK_MINUTES; extras.push({ label: `Tambah waktu ${addMin} menit`, amount: a }); }
        if (b.add_session_tema) {
          const th = await sbFetch(`themes?name=eq.${encodeURIComponent(String(b.add_session_tema))}&limit=1`);
          if (!th || !th[0]) return res.status(400).json({ ok: false, error: 'Tema sesi tambahan tidak ditemukan' });
          const ppl = clampInt(b.add_session_people, 1, 20), a = ppl * Number(th[0].price_per_person || 0);
          add += a; extras.push({ label: `Tambah sesi ${th[0].name} (${ppl} orang)`, amount: a });
        }
        if (!extras.length || add === 0 && !addMin && extras.length === (o.extras || []).length) return res.status(400).json({ ok: false, error: 'Tidak ada perubahan' });
        const u = await sbFetch(`manual_orders?id=eq.${encodeURIComponent(o.id)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' },
          body: { price: Number(o.price) + add, extra_minutes: Number(o.extra_minutes) + addMin, extra_prints: Number(o.extra_prints || 0) + prints, extras } });
        return res.status(200).json({ ok: true, order: u[0] });
      }
      if (req.method === 'PATCH') {
        const u = await sbFetch(`manual_orders?id=eq.${encodeURIComponent(b.id)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { paid: !!b.paid } });
        // Disimpan terpisah agar pelunasan tetap berhasil walau kolom social_consent belum dibuat
        let consentSaved;
        if (b.social_consent === 'ya' || b.social_consent === 'tidak') {
          try {
            await sbFetch(`manual_orders?id=eq.${encodeURIComponent(b.id)}`, { method: 'PATCH', body: { social_consent: b.social_consent } });
            consentSaved = true;
          } catch { consentSaved = false; }
        }
        return res.status(200).json({ ok: true, order: u[0], consent_saved: consentSaved });
      }
      if (req.method === 'POST') {
        const name = String(b.customer_name || '').trim();
        if (!name) return res.status(400).json({ ok: false, error: 'Nama pelanggan wajib diisi' });
        const th = await sbFetch(`themes?name=eq.${encodeURIComponent(String(b.tema || ''))}&limit=1`);
        const theme = th && th[0];
        if (!theme) return res.status(400).json({ ok: false, error: 'Pilih tema terlebih dahulu' });
        const addons = await getAddonPrices();
        const people = clampInt(b.people_count, 1, 20);
        const blocks = clampInt(b.extra_time_blocks, 0, 12);
        const photoMin = clampInt(theme.duration_minutes || BASE_DURATION_MINUTES, 1, 120); // durasi selalu mengikuti tema
        const extraMin = blocks * TIME_BLOCK_MINUTES;
        const price = people * Number(theme.price_per_person || 0) + blocks * addons.time_price;
        // Sesi tambahan (pelanggan 2 sesi atau lebih): tema, jumlah orang, menit sesi
        const extras = []; let sessAdd = 0;
        const list = Array.isArray(b.sessions) ? b.sessions.slice(0, 4) : [];
        for (let i = 0; i < list.length; i++) {
          const th2 = await sbFetch(`themes?name=eq.${encodeURIComponent(String(list[i].tema || ''))}&limit=1`);
          const t2 = th2 && th2[0];
          if (!t2) return res.status(400).json({ ok: false, error: `Tema sesi ${i + 2} tidak ditemukan` });
          const ppl = clampInt(list[i].people, 1, 20), dur = Number(t2.duration_minutes || BASE_DURATION_MINUTES);
          const mins = clampInt(list[i].minutes || dur, 1, 240), over = Math.max(0, Math.ceil((mins - dur) / TIME_BLOCK_MINUTES));
          const amt = ppl * Number(t2.price_per_person || 0) + over * addons.time_price;
          sessAdd += amt; extras.push({ label: `Sesi ${i + 2}: ${t2.name} (${ppl} orang, ${mins} menit)`, amount: amt });
        }
        const c = await sbFetch('manual_orders', { method: 'POST', headers: { Prefer: 'return=representation' }, body: {
          customer_name: name, customer_whatsapp: String(b.customer_whatsapp || '').trim(), tema: theme.name,
          people_count: people, photo_minutes: photoMin, extra_minutes: extraMin, price: price + sessAdd, extras,
          payment_method: b.payment_method === 'qris' ? 'qris' : 'cash', paid: !!b.paid,
          note: b.note ? String(b.note).trim() : null, token_code: null, created_by: `${user.username} (${user.role === 'owner' ? 'Owner' : 'Admin'})` } });
        return res.status(200).json({ ok: true, order: c[0] });
      }
    }

    if (route === 'finance') {
      if (req.method === 'GET') {
        const OFF = 7 * 3600000; // WIB
        const now = new Date(Date.now() + OFF); // komponen UTC = waktu WIB
        const Y = now.getUTCFullYear(), M = now.getUTCMonth(), D = now.getUTCDate();
        const startOfDay = new Date(Date.UTC(Y, M, D) - OFF);
        const startOfPrevDay = new Date(startOfDay.getTime() - 86400000);
        const startOfWeek = new Date(startOfDay.getTime() - now.getUTCDay() * 86400000);
        const startOfPrevWeek = new Date(startOfWeek.getTime() - 7 * 86400000);
        const startOfMonth = new Date(Date.UTC(Y, M, 1) - OFF);
        const startOfPrevMonth = new Date(Date.UTC(Y, M - 1, 1) - OFF);
        const startOfYear = new Date(Date.UTC(Y, 0, 1) - OFF);
        const startOfPrevYear = new Date(Date.UTC(Y - 1, 0, 1) - OFF);

        const sessions = await sbFetch(`sessions?started_at=gte.${encodeURIComponent(startOfPrevYear.toISOString())}&order=started_at.desc`);
        const expenses = user.role === 'owner' ? await sbFetch('expenses?order=expense_date.desc,created_at.desc&limit=500') : [];
        const manual = await sbFetch(`manual_orders?paid=eq.true&created_at=gte.${encodeURIComponent(startOfPrevYear.toISOString())}`);
        for (const m of manual || []) sessions.push({ id: m.id, started_at: m.created_at, price: m.price, customer_name: m.customer_name, tema: m.tema, extras: m.extras, token_code: m.token_code, manual: true });
        sessions.sort((a, b) => new Date(b.started_at) - new Date(a.started_at));
        // Filter periode (WIB): satu hari atau satu bulan. Operator hanya hari ini.
        const wib = (d) => new Date(new Date(d).getTime() + 7 * 3600000).toISOString();
        const todayWib = wib(Date.now()).slice(0, 10);
        let pFrom, pTo, pLabel;
        const qDate = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : '';
        const qRv = /^\d{4}-\d{2}$/.test(req.query.rv_month || '') ? req.query.rv_month : '';
        if (user.role === 'owner' && qRv && !qDate) {
          const [py, pm] = qRv.split('-').map(Number);
          pFrom = new Date(`${qRv}-01T00:00:00+07:00`);
          pTo = new Date(`${pm === 12 ? py + 1 : py}-${String(pm === 12 ? 1 : pm + 1).padStart(2, '0')}-01T00:00:00+07:00`);
          pLabel = `Bulan ${qRv}`;
        } else {
          const d = user.role === 'owner' && qDate ? qDate : todayWib;
          pFrom = new Date(`${d}T00:00:00+07:00`); pTo = new Date(pFrom.getTime() + 86400000); pLabel = `Tanggal ${d}`;
        }
        const periodRows = sessions.filter((x) => { const t = new Date(x.started_at); return t >= pFrom && t < pTo; });
        const period = { label: pLabel, total: periodRows.reduce((a, x) => a + Number(x.price || 0), 0), count: periodRows.length };

        let revDay = 0, revPrevDay = 0, revWeek = 0, revPrevWeek = 0, revMonth = 0, revPrevMonth = 0, revYear = 0, revPrevYear = 0;
        for (const s of sessions || []) {
          const dt = new Date(s.started_at);
          const p = Number(s.price || 0);
          if (dt >= startOfDay) revDay += p; else if (dt >= startOfPrevDay) revPrevDay += p;
          if (dt >= startOfWeek) revWeek += p; else if (dt >= startOfPrevWeek) revPrevWeek += p;
          if (dt >= startOfMonth) revMonth += p; else if (dt >= startOfPrevMonth) revPrevMonth += p;
          if (dt >= startOfYear) revYear += p; else if (dt >= startOfPrevYear) revPrevYear += p;
        }

        const visibleSessions = periodRows;

        // Peminat per tema: hari & bulan mengikuti filter (WIB). Data bulanan khusus Owner.
        const dayKey = user.role === 'owner' && qDate ? qDate : todayWib;
        const monthKey = user.role === 'owner' && qRv && !qDate ? qRv : dayKey.slice(0, 7);
        const countThemes = (len, key) => {
          const map = {};
          for (const s of sessions) {
            if (wib(s.started_at).slice(0, len) !== key) continue;
            const names = [s.tema || 'Tanpa tema'];
            for (const x of s.extras || []) {
              const m = /^(?:Sesi \d+: |Tambah sesi )(.+) \(\d+ orang/.exec(x.label || '');
              if (m) names.push(m[1]);
            }
            for (const n of names) map[n] = (map[n] || 0) + 1;
          }
          return map;
        };
        const popularity = {
          day_key: dayKey,
          month_key: monthKey,
          day: user.role !== 'owner' || !(qRv && !qDate) ? countThemes(10, dayKey) : null,
          month: user.role === 'owner' ? countThemes(7, monthKey) : null,
        };
        const selectedMonth = req.query.month || `${Y}-${String(M + 1).padStart(2, '0')}`;
        const monthlyExpenses = (expenses || []).filter((e) => String(e.expense_date || '').startsWith(selectedMonth));
        const totalMonthlyExpense = monthlyExpenses.reduce((acc, e) => acc + Number(e.price || 0), 0);
        const monthlyRevenue = (sessions || []).filter((s) => String(s.started_at || '').startsWith(selectedMonth)).reduce((acc, s) => acc + Number(s.price || 0), 0);

        const summary = { day: { total: revDay, growth: calcGrowth(revDay, revPrevDay) } };
        if (user.role === 'owner') {
          summary.week = { total: revWeek, growth: calcGrowth(revWeek, revPrevWeek) };
          summary.month = { total: revMonth, growth: calcGrowth(revMonth, revPrevMonth) };
          summary.year = { total: revYear, growth: calcGrowth(revYear, revPrevYear) };
        }

        return res.status(200).json({
          ok: true,
          role: user.role,
          summary,
          sessions: visibleSessions,
          expenses,
          period,
          popularity,
          monthly_report: user.role !== 'owner' ? null : {
            month: selectedMonth,
            revenue: monthlyRevenue,
            expense: totalMonthlyExpense,
            net_profit: monthlyRevenue - totalMonthlyExpense,
          },
        });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        if (!b.item_name || b.price === undefined) return res.status(400).json({ ok: false, error: 'Nama barang dan harga wajib diisi' });
        const created = await sbFetch('expenses', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: {
            item_name: String(b.item_name).trim(),
            unit: String(b.unit || 'pcs').trim(),
            price: Math.max(0, Number(b.price)),
            note: b.note ? String(b.note).trim() : '',
            expense_date: b.expense_date || new Date().toISOString().slice(0, 10),
            created_by: user.username,
          },
        });
        return res.status(201).json({ ok: true, expense: created[0] });
      }
      if (req.method === 'PATCH') {
        const b = await readBody(req);
        if (!b.id || !b.item_name) return res.status(400).json({ ok: false, error: 'Nama barang wajib diisi' });
        await sbFetch(`expenses?id=eq.${encodeURIComponent(b.id)}`, { method: 'PATCH', body: {
          item_name: String(b.item_name).trim(), unit: String(b.unit || 'pcs').trim(), price: Math.max(0, Number(b.price) || 0),
          note: b.note ? String(b.note).trim() : '', expense_date: b.expense_date } });
        return res.status(200).json({ ok: true });
      }
      if (req.method === 'DELETE') {
        const id = req.query.id || (await readBody(req)).id;
        if (!id) return res.status(400).json({ ok: false, error: 'ID pengeluaran wajib diisi' });
        await sbFetch(`expenses?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
        return res.status(200).json({ ok: true });
      }
      return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    return res.status(404).json({ ok: false, error: 'Admin route tidak ditemukan' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
