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
  const user = requireAuth(req, res, route === 'users' ? 'owner' : null);
  if (!user) return;

  try {
    if (route === 'monitor') {
      const sessions = await sbFetch('sessions?order=started_at.desc&limit=50');
      return res.status(200).json({ ok: true, sessions, server_time: new Date().toISOString() });
    }

    if (route === 'prints') {
      const [sessions, addons] = await Promise.all([
        sbFetch('sessions?status=eq.done&order=finished_at.desc&limit=100'),
        getAddonPrices(),
      ]);
      return res.status(200).json({ ok: true, sessions, print_price: addons.print_price });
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

    if (route === 'finance') {
      if (req.method === 'GET') {
        const now = new Date();
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const startOfPrevDay = new Date(startOfDay.getTime() - 86400000);
        const startOfWeek = new Date(startOfDay);
        startOfWeek.setDate(startOfDay.getDate() - startOfDay.getDay());
        const startOfPrevWeek = new Date(startOfWeek.getTime() - 7 * 86400000);
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        const startOfPrevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const startOfYear = new Date(now.getFullYear(), 0, 1);
        const startOfPrevYear = new Date(now.getFullYear() - 1, 0, 1);

        const sessions = await sbFetch(`sessions?started_at=gte.${encodeURIComponent(startOfPrevYear.toISOString())}&order=started_at.desc`);
        const expenses = await sbFetch('expenses?order=expense_date.desc,created_at.desc&limit=500');

        let revDay = 0, revPrevDay = 0, revWeek = 0, revPrevWeek = 0, revMonth = 0, revPrevMonth = 0, revYear = 0, revPrevYear = 0;
        for (const s of sessions || []) {
          const dt = new Date(s.started_at);
          const p = Number(s.price || 0);
          if (dt >= startOfDay) revDay += p; else if (dt >= startOfPrevDay) revPrevDay += p;
          if (dt >= startOfWeek) revWeek += p; else if (dt >= startOfPrevWeek) revPrevWeek += p;
          if (dt >= startOfMonth) revMonth += p; else if (dt >= startOfPrevMonth) revPrevMonth += p;
          if (dt >= startOfYear) revYear += p; else if (dt >= startOfPrevYear) revPrevYear += p;
        }

        const visibleSessions = user.role === 'owner' ? sessions : (sessions || []).filter((s) => new Date(s.started_at) >= startOfDay);
        const selectedMonth = req.query.month || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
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
          monthly_report: {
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
