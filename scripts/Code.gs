const DRIVE_ROOT_FOLDER_ID = "12eHuGT9_fMv9JEouU03Fv5E2Dj3lLpen";

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function doGet(e) {
  const action = e && e.parameter && e.parameter.action ? String(e.parameter.action) : "issues";

  // 1. 列出 Google Drive 所有 06_WATERCOLOR_ILLUSTRATIONS* 子資料夾內的插畫檔案清單
  if (action === "list_images") {
    const root = DriveApp.getFolderById(DRIVE_ROOT_FOLDER_ID);
    const subFolders = root.getFolders();
    const list = [];
    while (subFolders.hasNext()) {
      const folder = subFolders.next();
      const fname = folder.getName();
      if (fname.indexOf("06_WATERCOLOR_ILLUSTRATIONS") === 0) {
        const files = folder.getFiles();
        while (files.hasNext()) {
          const f = files.next();
          const mime = f.getMimeType() || "";
          if (mime.indexOf("image/") === 0) {
            list.push({
              folder: fname,
              id: f.getId(),
              name: f.getName(),
              mimeType: mime
            });
          }
        }
      }
    }
    return jsonOut(list);
  }

  // 2. 以 Base64 回傳指定插畫檔案，供 GitHub Actions 每日自動下載至 illustrations/
  if (action === "get_image") {
    const id = e && e.parameter && e.parameter.id ? String(e.parameter.id).trim() : "";
    if (!id) return jsonOut({ error: "Missing id parameter" });
    const file = DriveApp.getFileById(id);
    const blob = file.getBlob();
    return jsonOut({
      id: file.getId(),
      name: file.getName(),
      mimeType: blob.getContentType(),
      base64: Utilities.base64Encode(blob.getBytes())
    });
  }

  // 3. 預設：回傳《拾書_每日四書資料庫》全部期數 JSON（完全相容原版 PWA）
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  const rows = sheet.getDataRange().getValues();
  if (rows.length < 2) {
    return jsonOut([]);
  }
  const issues = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[0]) continue;
    issues.push({
      vol: String(r[0]),
      date: String(r[1]),
      theme: String(r[2]),
      headline: String(r[3]),
      summary: String(r[4]),
      synthesis: r[5] ? JSON.parse(r[5]) : [],
      dailyPrompt: String(r[6] || ""),
      books: r[7] ? JSON.parse(r[7]) : []
    });
  }
  return jsonOut(issues);
}
