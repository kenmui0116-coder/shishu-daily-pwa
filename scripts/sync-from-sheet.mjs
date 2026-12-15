#!/usr/bin/env node
/**
 * 拾書 · 每日全自動同步腳本（文字書單＋Google Drive 水彩插畫）
 * 每日 08:15 由 GitHub Actions 自動執行，零人工介入、零 Antigravity Usage。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ISSUES_PATH = path.join(ROOT, "data", "issues.json");
const ILLUSTRATIONS_DIR = path.join(ROOT, "illustrations");

function appendQuery(baseUrl, params) {
  const sep = baseUrl.includes("?") ? "&" : "?";
  const qs = new URLSearchParams(params).toString();
  return `${baseUrl}${sep}${qs}`;
}

function normalizeVolPrefix(volStr) {
  const m = String(volStr || "").match(/(\d+)/);
  if (!m) return "";
  return `vol${m[1].padStart(2, "0")}`;
}

function normalizeBookNum(numStr, idx) {
  const m = String(numStr || "").match(/(\d+)/);
  const n = m ? m[1] : String(idx + 1);
  return n.padStart(2, "0");
}

async function syncDriveIllustrations(apiUrl) {
  fs.mkdirSync(ILLUSTRATIONS_DIR, { recursive: true });
  let downloaded = 0;

  try {
    const listUrl = appendQuery(apiUrl, { action: "list_images" });
    const res = await fetch(listUrl);
    if (!res.ok) {
      console.warn(`[插畫同步] list_images 回應 HTTP ${res.status}，略過新圖下載。`);
      return downloaded;
    }
    const items = await res.json();
    if (!Array.isArray(items)) {
      console.log("[插畫同步] Apps Script 尚未升級至 v2（未回傳圖片清單），僅同步文字書單。");
      return downloaded;
    }

    for (const item of items) {
      if (!item || !item.id || !item.name) continue;
      const safeName = path.basename(item.name);
      const targetPath = path.join(ILLUSTRATIONS_DIR, safeName);
      if (fs.existsSync(targetPath)) continue;

      console.log(`[插畫同步] 發現新插畫：${item.folder}/${safeName}，正在下載...`);
      const imgUrl = appendQuery(apiUrl, { action: "get_image", id: item.id });
      const imgRes = await fetch(imgUrl);
      if (!imgRes.ok) {
        console.warn(`  ! 下載失敗 (HTTP ${imgRes.status})：${safeName}`);
        continue;
      }
      const imgData = await imgRes.json();
      if (!imgData.base64) continue;
      fs.writeFileSync(targetPath, Buffer.from(imgData.base64, "base64"));
      downloaded += 1;
      console.log(`  ✓ 已儲存至 illustrations/${safeName}`);
    }
  } catch (err) {
    console.warn(`[插畫同步] 略過（${err.message}）`);
  }

  return downloaded;
}

async function main() {
  const apiUrl = (process.env.SHISHU_SYNC_API_URL || "").trim();
  if (!apiUrl) {
    console.log("[拾書同步] 未設定 SHISHU_SYNC_API_URL Secret，本次略過遠端拉取。");
    return;
  }

  // 1. 先從 Google Drive 同步所有尚未下載的 06_WATERCOLOR_ILLUSTRATIONS_VOLXX 插畫
  const newImgCount = await syncDriveIllustrations(apiUrl);

  // 2. 掃描本地 illustrations/ 建立檔名索引（volXX_0Y_...）
  const localFiles = fs.existsSync(ILLUSTRATIONS_DIR)
    ? fs.readdirSync(ILLUSTRATIONS_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    : [];

  const localIssues = fs.existsSync(ISSUES_PATH)
    ? JSON.parse(fs.readFileSync(ISSUES_PATH, "utf8"))
    : [];

  const localImgByKey = new Map();
  const localImgByTitle = new Map();
  for (const vol of localIssues) {
    for (const b of vol.books || []) {
      if (b.image) {
        localImgByKey.set(`${vol.vol}::${b.num}`, b.image);
        localImgByTitle.set(b.title, b.image);
      }
    }
  }

  function findIllustrationPath(vol, book, idx) {
    if (book.image && book.image.trim()) return book.image.trim();
    const cached =
      localImgByKey.get(`${vol.vol}::${book.num}`) || localImgByTitle.get(book.title);
    if (cached) return cached;

    const vPrefix = normalizeVolPrefix(vol.vol);
    const bNum = normalizeBookNum(book.num, idx);
    if (vPrefix) {
      const prefix = `${vPrefix}_${bNum}_`;
      const matched = localFiles.find(
        (f) => f.toLowerCase().startsWith(prefix) || f.toLowerCase().startsWith(`${vPrefix}-${bNum}-`)
      );
      if (matched) return `./illustrations/${matched}`;
    }
    return "";
  }

  // 3. 拉取最新書單 JSON 並自動配對 ./illustrations/ 路徑
  console.log("[拾書同步] 正在從 Google Apps Script 拉取最新書單...");
  const res = await fetch(apiUrl);
  if (!res.ok) throw new Error(`同步請求失敗 (HTTP ${res.status})`);
  const remote = await res.json();
  if (!Array.isArray(remote) || remote.length === 0) {
    throw new Error("遠端回傳資料不是有效書單陣列");
  }

  const merged = remote.map((vol) => ({
    ...vol,
    books: (vol.books || []).map((b, idx) => ({
      ...b,
      image: findIllustrationPath(vol, b, idx)
    }))
  }));

  fs.mkdirSync(path.dirname(ISSUES_PATH), { recursive: true });
  fs.writeFileSync(ISSUES_PATH, JSON.stringify(merged, null, 2), "utf8");
  console.log(
    `[拾書同步] 完成！共 ${merged.length} 期書單（最新：${merged[merged.length - 1]?.vol} ${merged[merged.length - 1]?.theme}），本次新下載 ${newImgCount} 張水彩插畫。`
  );
}

main().catch((err) => {
  console.error("[拾書同步] 失敗：", err.message);
  process.exit(1);
});
