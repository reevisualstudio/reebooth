const { sbFetch, sbRpc, readBody } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  try {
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
        last_seen: now.toISOString(),
      },
    });

    return res.status(200).json({
      ok: true,
      session: created[0],
      token: tok,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
