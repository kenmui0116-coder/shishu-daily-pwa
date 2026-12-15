#!/usr/bin/env node
/**
 * 拾書 · 每日全自動零憑證同步腳本（Google Sheet 書單 ＋ Google Drive 水彩插畫）
 * 每日澳門時間 08:15 由 GitHub Actions 自動執行，不需 Apps Script、不需 API Key、0 Antigravity Usage。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ISSUES_PATH = path.join(ROOT, "data", "issues.json");
const ILLUSTRATIONS_DIR = path.join(ROOT, "illustrations");

const DRIVE_ROOT_FOLDER_ID =
  process.env.SHISHU_DRIVE_FOLDER_ID || "12eHuGT9_fMv9JEouU03Fv5E2Dj3lLpen";
const SHEET_ID =
  process.env.SHISHU_SHEET_ID || "1IVi_xLR1MOXLuppsrUxKlZ-ZNZAd8XKT_bXnmqYgBM8";

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseEmbeddedFolderEntries(html) {
  const re =
    /id="entry-([A-Za-z0-9_-]+)"[\s\S]*?<div class="flip-entry-title">([^<]+)<\/div>/g;
  const entries = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    entries.push({ id: m[1], name: decodeHtmlEntities(m[2].trim()) });
  }
  return entries;
}

function normalizeVolPrefix(volStr) {
  const m = String(volStr || "").match(/(\d+)/);
  return m ? `vol${m[1].padStart(2, "0")}` : "";
}

function normalizeBookNum(numStr, idx) {
  const m = String(numStr || "").match(/(\d+)/);
  const n = m ? m[1] : String(idx + 1);
  return n.padStart(2, "0");
}

async function syncDriveIllustrations() {
  fs.mkdirSync(ILLUSTRATIONS_DIR, { recursive: true });
  let downloaded = 0;

  const rootUrl = `https://drive.google.com/embeddedfolderview?id=${DRIVE_ROOT_FOLDER_ID}#list`;
  const rootRes = await fetch(rootUrl);
  if (!rootRes.ok) {
    throw new Error(`無法讀取 Google Drive 資料夾 (HTTP ${rootRes.status})`);
  }
  const rootEntries = parseEmbeddedFolderEntries(await rootRes.text());
  const illFolders = rootEntries.filter((e) =>
    e.name.startsWith("06_WATERCOLOR_ILLUSTRATIONS")
  );
  console.log(
    `[插畫同步] 掃描到 ${illFolders.length} 個插畫資料夾：${illFolders
      .map((f) => f.name)
      .join(", ")}`
  );

  for (const folder of illFolders) {
    const subUrl = `https://drive.google.com/embeddedfolderview?id=${folder.id}#list`;
    const subRes = await fetch(subUrl);
    if (!subRes.ok) {
      console.warn(`  ! 略過 ${folder.name} (HTTP ${subRes.status})`);
      continue;
    }
    const files = parseEmbeddedFolderEntries(await subRes.text());
    for (const file of files) {
      if (!/\.(jpe?g|png|webp)$/i.test(file.name)) continue;
      const safeName = path.basename(file.name);
      const outPath = path.join(ILLUSTRATIONS_DIR, safeName);
      if (fs.existsSync(outPath)) continue;

      console.log(`[插畫同步] 下載新插畫：${folder.name}/${safeName}...`);
      const dlUrl = `https://drive.google.com/uc?export=download&id=${file.id}`;
      const dlRes = await fetch(dlUrl, { redirect: "follow" });
      if (!dlRes.ok) {
        console.warn(`  ! 下載失敗 (HTTP ${dlRes.status})：${safeName}`);
        continue;
      }
      const ctype = (dlRes.headers.get("content-type") || "").toLowerCase();
      if (!ctype.startsWith("image/") && !ctype.includes("octet-stream")) {
        console.warn(`  ! 非圖片回應 (${ctype})，略過：${safeName}`);
        continue;
      }
      const buf = Buffer.from(await dlRes.arrayBuffer());
      fs.writeFileSync(outPath, buf);
      downloaded += 1;
      console.log(`  ✓ 已儲存 illustrations/${safeName} (${(buf.length / 1024).toFixed(1)} KB)`);
    }
  }

  return downloaded;
}

function cellVal(row, idx) {
  const cell = row && row.c ? row.c[idx] : null;
  if (!cell || cell.v === null || cell.v === undefined) return "";
  return cell.f !== undefined && cell.f !== null ? String(cell.f) : String(cell.v);
}

function safeJsonParse(raw, fallback) {
  if (!raw || !String(raw).trim()) return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

async function fetchSheetIssues() {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`無法讀取 Google 試算表 (HTTP ${res.status})`);
  }
  const text = await res.text();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1) {
    throw new Error("試算表回傳格式異常（請確認已開放唯讀連結）");
  }
  const payload = JSON.parse(text.slice(start, end + 1));
  const rows = payload?.table?.rows || [];

  const issues = [];
  for (const row of rows) {
    const vol = cellVal(row, 0).trim();
    // Skip header row ("vol") or blank rows
    if (!vol || vol.toLowerCase() === "vol") continue;
    const books = safeJsonParse(cellVal(row, 7), []);
    if (!Array.isArray(books) || books.length === 0) continue;

    issues.push({
      vol,
      date: cellVal(row, 1).trim(),
      theme: cellVal(row, 2).trim(),
      headline: cellVal(row, 3).trim(),
      summary: cellVal(row, 4).trim(),
      synthesis: safeJsonParse(cellVal(row, 5), []),
      dailyPrompt: cellVal(row, 6).trim(),
      books
    });
  }
  return issues;
}

async function main() {
  // 1. 自動從 Drive 下載所有尚未同步的新水彩插畫
  const newImgCount = await syncDriveIllustrations();

  // 2. 掃描本地 illustrations/ 建立檔名索引
  const localFiles = fs.existsSync(ILLUSTRATIONS_DIR)
    ? fs.readdirSync(ILLUSTRATIONS_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    : [];

  const existingIssues = fs.existsSync(ISSUES_PATH)
    ? JSON.parse(fs.readFileSync(ISSUES_PATH, "utf8"))
    : [];

  const localImgByKey = new Map();
  const localImgByTitle = new Map();
  for (const vol of existingIssues) {
    for (const b of vol.books || []) {
      if (b.image) {
        localImgByKey.set(`${vol.vol}::${b.num}`, b.image);
        localImgByTitle.set(b.title, b.image);
      }
    }
  }

  function resolveIllustrationPath(vol, book, idx) {
    // Prefer exact existing local file if book.image already points to one
    if (book.image && book.image.trim()) {
      const base = path.basename(book.image.trim());
      if (localFiles.includes(base)) return `./illustrations/${base}`;
    }
    const cached =
      localImgByKey.get(`${vol.vol}::${book.num}`) || localImgByTitle.get(book.title);
    if (cached) return cached;

    const vPrefix = normalizeVolPrefix(vol.vol);
    const bNum = normalizeBookNum(book.num, idx);
    if (vPrefix) {
      const matched = localFiles.find((f) => {
        const low = f.toLowerCase();
        return low.startsWith(`${vPrefix}_${bNum}_`) || low.startsWith(`${vPrefix}-${bNum}-`);
      });
      if (matched) return `./illustrations/${matched}`;
    }
    return book.image ? book.image.trim() : "";
  }

  // 3. 讀取公開試算表最新書單，安全合併既有期數（依 vol 鍵保留歷史完整期數並更新/新增新期）
  console.log("[書單同步] 正在從 Google 試算表讀取最新期數...");
  const remoteIssues = await fetchSheetIssues();
  if (remoteIssues.length === 0 && existingIssues.length === 0) {
    throw new Error("試算表未讀到任何期數資料，保留現有 issues.json");
  }

  const byVol = new Map();
  for (const vol of existingIssues) {
    byVol.set(vol.vol, {
      ...vol,
      books: (vol.books || []).map((b, idx) => ({
        ...b,
        image: resolveIllustrationPath(vol, b, idx)
      }))
    });
  }

  for (const vol of remoteIssues) {
    byVol.set(vol.vol, {
      ...vol,
      books: vol.books.map((b, idx) => ({
        ...b,
        image: resolveIllustrationPath(vol, b, idx)
      }))
    });
  }

  const merged = Array.from(byVol.values()).sort((a, b) => {
    const na = Number((a.vol.match(/\d+/) || [0])[0]);
    const nb = Number((b.vol.match(/\d+/) || [0])[0]);
    return na - nb;
  });

  fs.mkdirSync(path.dirname(ISSUES_PATH), { recursive: true });
  fs.writeFileSync(ISSUES_PATH, JSON.stringify(merged, null, 2), "utf8");
  console.log(
    `[書單同步] 完成！共 ${merged.length} 期書單（最新：${merged[merged.length - 1].vol} ${merged[merged.length - 1].theme}），本次新下載 ${newImgCount} 張插畫。`
  );
}

main().catch((err) => {
  console.error("[拾書同步] 失敗：", err.message);
  process.exit(1);
});
