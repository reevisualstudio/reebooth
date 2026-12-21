const { sbFetch, requireAuth, readBody } = require('../_lib/supabase');

function calcGrowth(current, previous) {
  if (previous === 0) return current > 0 ? 100 : 0;
  return Number((((current - previous) / previous) * 100).toFixed(1));
}

module.exports = async function handler(req, res) {
  const user = requireAuth(req, res);
  if (!user) return;

  try {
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

      // Ambil sesi 2 tahun terakhir untuk kalkulasi akurat
      const sessions = await sbFetch(
        `sessions?started_at=gte.${encodeURIComponent(startOfPrevYear.toISOString())}&order=started_at.desc`
      );
      const expenses = await sbFetch('expenses?order=expense_date.desc,created_at.desc&limit=500');

      let revDay = 0, revPrevDay = 0;
      let revWeek = 0, revPrevWeek = 0;
      let revMonth = 0, revPrevMonth = 0;
      let revYear = 0, revPrevYear = 0;

      for (const s of sessions || []) {
        const dt = new Date(s.started_at);
        const p = Number(s.price || 0);
        if (dt >= startOfDay) revDay += p;
        else if (dt >= startOfPrevDay) revPrevDay += p;

        if (dt >= startOfWeek) revWeek += p;
        else if (dt >= startOfPrevWeek) revPrevWeek += p;

        if (dt >= startOfMonth) revMonth += p;
        else if (dt >= startOfPrevMonth) revPrevMonth += p;

        if (dt >= startOfYear) revYear += p;
        else if (dt >= startOfPrevYear) revPrevYear += p;
      }

      // Filter riwayat transaksi sesuai role: operator hanya boleh lihat hari ini
      const visibleSessions = user.role === 'owner'
        ? sessions
        : (sessions || []).filter((s) => new Date(s.started_at) >= startOfDay);

      // Kalkulasi pengeluaran bulan ini & bersih bulanan
      const selectedMonth = req.query.month || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const monthlyExpenses = (expenses || []).filter((e) => String(e.expense_date || '').startsWith(selectedMonth));
      const totalMonthlyExpense = monthlyExpenses.reduce((acc, e) => acc + Number(e.price || 0), 0);

      const monthlyRevenue = (sessions || [])
        .filter((s) => String(s.started_at || '').startsWith(selectedMonth))
        .reduce((acc, s) => acc + Number(s.price || 0), 0);

      const summary = {
        day: { total: revDay, growth: calcGrowth(revDay, revPrevDay) },
      };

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
      if (!b.item_name || b.price === undefined) {
        return res.status(400).json({ ok: false, error: 'Nama barang dan harga wajib diisi' });
      }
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
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
