const { send, signAdmin } = require('../_lib');
module.exports = async (req, res) => {
  const pw = (req.body || {}).password || '';
  if (!process.env.ADMIN_PASSWORD) return send(res, 500, { error: 'ADMIN_PASSWORD belum diisi di Vercel' });
  if (pw !== process.env.ADMIN_PASSWORD) return send(res, 401, { error: 'Password salah' });
  send(res, 200, { token: signAdmin() });
};
