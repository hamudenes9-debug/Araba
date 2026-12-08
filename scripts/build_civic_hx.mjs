#!/usr/bin/env node
/**
 * Honda Civic EK Coupe (civic_hx) üretimi.
 *
 * Kaynak: assets_src/sketchfab/civic_honda_2004.glb
 *         (kullanıcının GitHub'a yüklediği "civic_honda_2004 (1).glb")
 *
 * `public/` depoda tutulmadığı için model her derlemede buradan üretilir:
 *   node scripts/build_civic_hx.mjs
 *
 * `prepare-assets` zincirine bağlıdır (bkz. package.json).
 */
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "assets_src", "sketchfab", "civic_honda_2004.glb");
const OUT = path.join(ROOT, "public", "models", "civic_hx.glb");

if (fs.existsSync(OUT) && !process.argv.includes("--force")) {
  const srcT = fs.statSync(SRC).mtimeMs;
  const outT = fs.statSync(OUT).mtimeMs;
  if (outT > srcT) {
    console.log("civic_hx.glb güncel — atlandı (--force ile yeniden üret).");
    process.exit(0);
  }
}

/**
 * Ham model depoda tutulmuyor (21 MB). Kaynak önceliği:
 *   1. assets_src/sketchfab/civic_honda_2004.glb (elle koyduysan)
 *   2. `git show 9cc0f9e:"civic_honda_2004 (1).glb"` — kullanıcının repoya
 *      yüklediği commit (upstream'de mevcut, ekstra indirme gerekmez)
 */
function ensureSource() {
  if (fs.existsSync(SRC)) return true;
  const names = ["civic_honda_2004 (1).glb", "civic_honda_2004.glb"];
  const commits = ["9cc0f9e", "origin/main"];
  fs.mkdirSync(path.dirname(SRC), { recursive: true });
  for (const commit of commits) {
    for (const nm of names) {
      try {
        const buf = execFileSync("git", ["show", `${commit}:${nm}`], {
          cwd: ROOT,
          maxBuffer: 64 * 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"],
        });
        if (buf && buf.length > 1_000_000) {
          fs.writeFileSync(SRC, buf);
          console.log(`Kaynak model repodan alındı: ${commit}:${nm} → ${path.relative(ROOT, SRC)}`);
          return true;
        }
      } catch {
        // sonraki adayı dene
      }
    }
  }
  return false;
}

if (!ensureSource()) {
  console.error(
    `Kaynak model bulunamadı. Şunlardan birini yap:\n` +
    `  • ${path.relative(ROOT, SRC)} dosyasını koy\n` +
    `  • git fetch origin  (model 9cc0f9e commit'inde)`
  );
  process.exit(1);
}

console.log("Honda Civic EK Coupe işleniyor…");
execFileSync(
  process.execPath,
  [
    path.join(ROOT, "scripts", "import_car_glb.mjs"),
    SRC,
    "civic_hx",
    "--size", "4.42",
    "--tris", "160000",
  ],
  { stdio: "inherit", cwd: ROOT }
);
