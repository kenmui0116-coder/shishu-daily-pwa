#!/usr/bin/env node
/**
 * 拾書 · 每日定時同步腳本（GitHub Actions 用）
 * 從 Google Apps Script /exec 網址拉取最新《拾書_每日四書資料庫》JSON，
 * 保留本地已同步的 ./illustrations/ 水彩插畫路徑，並更新 data/issues.json。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ISSUES_PATH = path.join(ROOT, "data", "issues.json");

async function main() {
  const apiUrl = (process.env.SHISHU_SYNC_API_URL || "").trim();
  if (!apiUrl) {
    console.log("[拾書同步] 未設定 SHISHU_SYNC_API_URL Secret，本次略過遠端拉取（保留現有 data/issues.json）。");
    return;
  }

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

  console.log(`[拾書同步] 正在從 Google Apps Script 拉取最新書單...`);
  const res = await fetch(apiUrl);
  if (!res.ok) {
    throw new Error(`同步請求失敗 (HTTP ${res.status})`);
  }
  const remote = await res.json();
  if (!Array.isArray(remote) || remote.length === 0) {
    throw new Error("遠端回傳資料不是有效書單陣列");
  }

  const merged = remote.map((vol) => ({
    ...vol,
    books: (vol.books || []).map((b) => ({
      ...b,
      image:
        b.image ||
        localImgByKey.get(`${vol.vol}::${b.num}`) ||
        localImgByTitle.get(b.title) ||
        ""
    }))
  }));

  fs.mkdirSync(path.dirname(ISSUES_PATH), { recursive: true });
  fs.writeFileSync(ISSUES_PATH, JSON.stringify(merged, null, 2), "utf8");
  console.log(`[拾書同步] 完成！目前共 ${merged.length} 期書單（最新：${merged[merged.length - 1]?.vol} ${merged[merged.length - 1]?.theme}）。`);
}

main().catch((err) => {
  console.error("[拾書同步] 失敗：", err.message);
  process.exit(1);
});
