const crypto = require('crypto');
const { sb, send, requireAdmin } = require('../_lib');
const ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const gen = () => Array.from({ length: 6 }, () => ABC[crypto.randomInt(ABC.length)]).join('');
const int = (v, d, min, max) => Math.min(max, Math.max(min, parseInt(v, 10) || d));

module.exports = async (req, res) => {
  if (!requireAdmin(req, res)) return;
  try {
    if (req.method === 'GET') return send(res, 200, await sb('tokens?select=*&order=created_at.desc&limit=300'));
    const b = req.body || {};
    if (req.method === 'POST') {
      const qty = int(b.quantity, 1, 1, 50);
      const rows = Array.from({ length: qty }, () => ({
        code: gen(), label: String(b.label || '').slice(0, 60),
        max_uses: int(b.max_uses, 1, 1, 1000),
        duration_minutes: int(b.duration_minutes, 10, 1, 240),
        price: int(b.price, 0, 0, 100000000),
      }));
      return send(res, 200, await sb('tokens', { method: 'POST', body: rows }));
    }
    if (req.method === 'PATCH') return send(res, 200, await sb(`tokens?id=eq.${b.id}`, { method: 'PATCH', body: { active: !!b.active } }));
    if (req.method === 'DELETE') { await sb(`tokens?id=eq.${req.query.id}`, { method: 'DELETE' }); return send(res, 200, { ok: true }); }
    send(res, 405, { error: 'Method salah' });
  } catch (e) { send(res, 500, { error: e.message }); }
};
