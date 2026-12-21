const { requireAuth } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', 'rb_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return res.status(200).json({ ok: true });
  }
  const user = requireAuth(req, res);
  if (!user) return;
  return res.status(200).json({ ok: true, user: { id: user.id, username: user.username, role: user.role } });
};
