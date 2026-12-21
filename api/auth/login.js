const { sbFetch, hashPassword, verifyPassword, signSession, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  try {
    const { username, password } = await readBody(req);
    const cleanUser = String(username || '').trim().toLowerCase();
    const cleanPass = String(password || '');

    if (!cleanUser || !cleanPass) {
      return res.status(400).json({ ok: false, error: 'Username dan password wajib diisi' });
    }

    // Pastikan akun default owner tersedia jika tabel app_users masih kosong
    const existing = await sbFetch(`app_users?username=eq.${encodeURIComponent(cleanUser)}&limit=1`);
    let user = existing && existing[0];

    if (!user && cleanUser === 'owner' && cleanPass === 'ahmadanshori27') {
      const inserted = await sbFetch('app_users', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          username: 'owner',
          password_hash: hashPassword('ahmadanshori27'),
          role: 'owner',
          active: true,
        },
      });
      user = inserted[0];
    }

    if (!user || !user.active) {
      return res.status(401).json({ ok: false, error: 'Username atau password salah' });
    }

    if (!verifyPassword(cleanPass, user.password_hash)) {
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
};
