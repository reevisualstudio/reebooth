// Daftar frame aktif untuk pelanggan
const { sb, send } = require('./_lib');
module.exports = async (req, res) => {
  try {
    const f = await sb('frames?active=eq.true&select=*&order=sort.asc,created_at.asc');
    send(res, 200, f);
  } catch (e) { send(res, 500, { error: e.message }); }
};
