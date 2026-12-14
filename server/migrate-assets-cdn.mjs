import fs from "node:fs";
import path from "node:path";
import { query, pool } from "./db.js";
import { putR2Photo, r2Configured } from "./r2.js";

if (!r2Configured) {
  console.error("R2 belum dikonfigurasi.");
  process.exit(1);
}

// 1. Migrate remaining DB profile_photos into R2
const { rows: profiles } = await query(
  "SELECT owner, id, mime, content FROM lapakserbada.profile_photos WHERE object_key IS NULL AND content IS NOT NULL",
);
for (const row of profiles) {
  const key = `lapakserbada/avatars/${row.id}.webp`;
  await putR2Photo(key, row.mime || "image/webp", row.content);
  await query(
    "UPDATE lapakserbada.profile_photos SET object_key=$2, content=NULL WHERE owner=$1",
    [row.owner, key],
  );
}
console.log(`Migrated ${profiles.length} profile_photos to R2.`);

// 2. Sync static dist assets (assets/, icons/, payments/) into R2 cdn/ prefix
const distDir = process.argv[2] || "/opt/lapakserbada/dist";
const mimeTypes = {
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

let uploaded = 0;
for (const sub of ["assets", "icons", "payments", "fonts"]) {
  const full = path.join(distDir, sub);
  if (!fs.existsSync(full)) continue;
  for (const entry of fs.readdirSync(full)) {
    const filePath = path.join(full, entry);
    if (!fs.statSync(filePath).isFile()) continue;
    const ext = path.extname(entry).toLowerCase();
    const mime = mimeTypes[ext] || "application/octet-stream";
    const key = `cdn/${sub}/${entry}`;
    await putR2Photo(key, mime, fs.readFileSync(filePath));
    uploaded++;
  }
}
console.log(`Synced ${uploaded} static assets/icons/payments to R2 cdn/ prefix.`);
await pool.end();
