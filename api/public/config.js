const { sbFetch } = require('../_lib/supabase');

module.exports = async function handler(req, res) {
  try {
    const [settingsRows, frames] = await Promise.all([
      sbFetch('settings?select=key,value'),
      sbFetch('frames?active=eq.true&order=sort.asc,created_at.desc'),
    ]);
    const settings = {};
    for (const r of settingsRows || []) settings[r.key] = r.value;

    return res.status(200).json({
      ok: true,
      studio_name: settings.studio_name || 'REEBOOTH',
      wallpaper_url: settings.wallpaper_url || '',
      countdown_seconds: Number(settings.countdown_seconds || 3),
      frames: frames || [],
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
