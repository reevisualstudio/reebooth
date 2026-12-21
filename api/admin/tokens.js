const crypto = require('crypto');
const { sbFetch, requireAuth, readBody } = require('../_lib/supabase');

function generateCode() {
  return 'RB-' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

module.exports = async function handler(req, res) {
  const user = requireAuth(req, res);
  if (!user) return;

  try {
    if (req.method === 'GET') {
      const tokens = await sbFetch('tokens?order=created_at.desc&limit=200');
      return res.status(200).json({ ok: true, tokens });
    }

    if (req.method === 'POST') {
      const b = await readBody(req);
      const code = (b.code ? String(b.code).trim().toUpperCase() : generateCode());
      const peopleCount = Math.max(1, Number(b.people_count || 1));
      const extraMinutes = Math.max(0, Number(b.extra_minutes || 0));
      const basePrice = Math.max(0, Number(b.base_price ?? 15000));
      const extraPersonPrice = Math.max(0, Number(b.extra_person_price ?? 15000));
      const extraTimePrice = Math.max(0, Number(b.extra_time_price ?? 5000));
      const calculatedPrice =
        b.price !== undefined && b.price !== ''
          ? Math.max(0, Number(b.price))
          : basePrice + (peopleCount - 1) * extraPersonPrice + (extraMinutes > 0 ? extraTimePrice : 0);

      const created = await sbFetch('tokens', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          code,
          label: b.label ? String(b.label).trim() : null,
          tema: b.tema ? String(b.tema).trim() : 'Classic',
          people_count: peopleCount,
          extra_minutes: extraMinutes,
          base_price: basePrice,
          extra_person_price: extraPersonPrice,
          extra_time_price: extraTimePrice,
          price: calculatedPrice,
          max_uses: 1, // Token wajib 1x pakai
          duration_minutes: Math.max(1, Number(b.duration_minutes || 10)) + extraMinutes,
          active: true,
        },
      });
      return res.status(201).json({ ok: true, token: created[0] });
    }

    if (req.method === 'PATCH') {
      const b = await readBody(req);
      if (!b.id) return res.status(400).json({ ok: false, error: 'ID token wajib diisi' });
      const updateBody = {};
      if (b.label !== undefined) updateBody.label = b.label;
      if (b.tema !== undefined) updateBody.tema = b.tema;
      if (b.people_count !== undefined) updateBody.people_count = Math.max(1, Number(b.people_count));
      if (b.extra_minutes !== undefined) updateBody.extra_minutes = Math.max(0, Number(b.extra_minutes));
      if (b.base_price !== undefined) updateBody.base_price = Math.max(0, Number(b.base_price));
      if (b.extra_person_price !== undefined) updateBody.extra_person_price = Math.max(0, Number(b.extra_person_price));
      if (b.extra_time_price !== undefined) updateBody.extra_time_price = Math.max(0, Number(b.extra_time_price));
      if (b.price !== undefined) updateBody.price = Math.max(0, Number(b.price));
      if (b.duration_minutes !== undefined) updateBody.duration_minutes = Math.max(1, Number(b.duration_minutes));
      if (typeof b.active === 'boolean') updateBody.active = b.active;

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
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
