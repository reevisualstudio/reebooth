const { sbFetch, hashPassword, verifyPassword, signSession, requireAuth, readBody } = require('./_lib/supabase');

module.exports = async function handler(req, res) {
  const route = String((req.query && req.query.route) || '').replace(/^\/+/, '');

  if (route === 'login') {
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
    try {
      const { username, password } = await readBody(req);
      const cleanUser = String(username || '').trim().toLowerCase();
      const cleanPass = String(password || '');

      if (!cleanUser || !cleanPass) {
        return res.status(400).json({ ok: false, error: 'Username dan password wajib diisi' });
      }

      const existing = await sbFetch(`app_users?username=eq.${encodeURIComponent(cleanUser)}&limit=1`);
      let user = existing && existing[0];

      // Password owner awal diambil dari env OWNER_PASSWORD (fallback lama dipertahankan agar tidak terkunci).
      const seedPass = process.env.OWNER_PASSWORD || 'ahmadanshori27';
      if (!user && cleanUser === 'owner' && cleanPass === seedPass) {
        const inserted = await sbFetch('app_users', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: {
            username: 'owner',
            password_hash: hashPassword(seedPass),
            role: 'owner',
            active: true,
          },
        });
        user = inserted[0];
      }

      if (!user || !user.active || !verifyPassword(cleanPass, user.password_hash)) {
        return res.status(401).json({ ok: false, error: 'Username atau password salah' });
      }

      const token = signSession({ id: user.id, username: user.username, role: user.role });
      res.setHeader('Set-Cookie', `rb_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`);
      return res.status(200).json({
        ok: true,
        token,
        user: { id: user.id, username: user.username, role: user.role },
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  }

  if (route === 'me') {
    if (req.method === 'DELETE') {
      res.setHeader('Set-Cookie', 'rb_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return res.status(200).json({ ok: true });
    }
    const user = requireAuth(req, res);
    if (!user) return;
    return res.status(200).json({ ok: true, user: { id: user.id, username: user.username, role: user.role } });
  }

  return res.status(404).json({ ok: false, error: 'Auth route tidak ditemukan' });
};
