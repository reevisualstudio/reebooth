// Tempel seluruh kode ini di Google Apps Script (script.google.com)
const SECRET = 'GANTI_DENGAN_KODE_RAHASIA_ANDA'; // harus sama dengan GAS_SECRET di Vercel

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return out({ ok: false, error: 'Payload kosong' });
    }

    const d = JSON.parse(e.postData.contents);
    if (d.secret !== SECRET) {
      return out({ ok: false, error: 'Kode rahasia salah' });
    }

    // 0. Tes koneksi folder dari halaman Admin
    if (d.action === 'testFolder') {
      const folder = DriveApp.getFolderById(d.folderId);
      return out({ ok: true, folderName: folder.getName(), folderUrl: folder.getUrl() });
    }

    // 1. Membuat subfolder baru untuk setiap sesi pelanggan
    if (d.action === 'createFolder') {
      const parent = DriveApp.getFolderById(d.parentFolderId);
      const folderName = d.name || ('REEBOOTH-' + new Date().toISOString());
      const newFolder = parent.createFolder(folderName);

      // Agar pelanggan bisa melihat/download via QR Code tanpa minta akses
      newFolder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

      return out({
        ok: true,
        folderId: newFolder.getId(),
        folderUrl: newFolder.getUrl()
      });
    }

    // 2. Upload file (default action: uploadFile)
    if (!d.folderId || !d.data || !d.name) {
      return out({ ok: false, error: 'folderId, name, dan data wajib diisi' });
    }

    const folder = DriveApp.getFolderById(d.folderId);
    const cleanBase64 = String(d.data).replace(/^data:[^;]+;base64,/, '');
    const mimeType = d.mimeType || 'image/jpeg';
    const blob = Utilities.newBlob(Utilities.base64Decode(cleanBase64), mimeType, d.name);
    const file = folder.createFile(blob);

    return out({
      ok: true,
      fileId: file.getId(),
      url: file.getUrl()
    });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function out(o) {
  return ContentService
    .createTextOutput(JSON.stringify(o))
    .setMimeType(ContentService.MimeType.JSON);
}
