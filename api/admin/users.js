const { sbFetch, hashPassword, requireAuth, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  const user = requireAuth(req, res, 'owner');
  if (!user) return;

  try {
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
      const safeRole = role === 'owner' ? 'owner' : 'operator';
      const created = await sbFetch('app_users', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          username: cleanUser,
          password_hash: hashPassword(String(password)),
          role: safeRole,
          active: true,
        },
      });
      const u = created[0];
      return res.status(201).json({ ok: true, user: { id: u.id, username: u.username, role: u.role, active: u.active } });
    }

    if (req.method === 'PATCH') {
      const { id, active, password } = await readBody(req);
      if (!id) return res.status(400).json({ ok: false, error: 'ID user wajib diisi' });
      const updateBody = {};
      if (typeof active === 'boolean') updateBody.active = active;
      if (password && String(password).length >= 4) updateBody.password_hash = hashPassword(String(password));
      await sbFetch(`app_users?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: updateBody,
      });
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'DELETE') {
      const id = req.query.id || (await readBody(req)).id;
      if (!id) return res.status(400).json({ ok: false, error: 'ID user wajib diisi' });
      await sbFetch(`app_users?id=eq.${encodeURIComponent(id)}&username=neq.owner`, { method: 'DELETE' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
