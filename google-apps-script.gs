// Tempel seluruh kode ini di Google Apps Script (script.google.com)
const SECRET = 'GANTI_DENGAN_KODE_RAHASIA_ANDA';   // harus sama dengan GAS_SECRET di Vercel

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.secret !== SECRET) return out({ ok: false, error: 'kode rahasia salah' });
    const folder = DriveApp.getFolderById(d.folderId);
    const blob = Utilities.newBlob(Utilities.base64Decode(d.data), 'image/jpeg', d.name);
    const file = folder.createFile(blob);
    return out({ ok: true, url: file.getUrl() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
