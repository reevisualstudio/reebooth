# Photobooth Studio (REEBOOTH)

- Aplikasi pelanggan: `/` (`public/index.html`)
- Aplikasi admin: `/admin` (`public/admin.html`)
- API server: folder `api/` (Vercel Functions), helper di `api/_lib/supabase.js`
- Database: Supabase (jalankan `supabase.sql` — aman dijalankan ulang)
- Foto pelanggan: Google Drive (via `google-apps-script.gs`)

Isi environment variable di Vercel sesuai `.env.example`.

## Harga token
Total = jumlah orang × harga per orang (sesuai tema) + tambah waktu (per 5 menit) + tambah cetak frame (per lembar).
Tema, harga per orang, serta harga tambahan diatur di Admin > Token & harga.
