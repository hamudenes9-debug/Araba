#!/usr/bin/env node
/**
 * Portalı Home reposuna (kök adres) yayınlar.
 *
 *   https://hamudenes9-debug.github.io/Home/  → portal
 *   https://hamudenes9-debug.github.io/       → portal (repo adı değişirse)
 *
 * Kullanım:
 *   node scripts/deploy_home.mjs                  # Home reposuna push
 *   node scripts/deploy_home.mjs --dry-run        # sadece hazırla, push etme
 *   node scripts/deploy_home.mjs --repo Home      # farklı repo adı
 *
 * Yaptığı iş:
 *   1. portal/ klasörünü geçici bir git deposuna kopyalar (mevcut dosyalar korunur)
 *   2. Uzak dalın geçmişini üzerine yazar (portal tek başına siteyi oluşturur)
 *   3. index.html'i /HOT_DRIFT/ altındaki oyuna bağlar
 */
import fs from "fs";
import path from "path";
import os from "os";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const repoIdx = args.indexOf("--repo");
const REPO = repoIdx >= 0 ? args[repoIdx + 1] : "Home";
const OWNER = "hamudenes9-debug";
const URL = `https://github.com/${OWNER}/${REPO}.git`;

function run(cmd, cmdArgs, cwd, silent = false) {
  const out = execFileSync(cmd, cmdArgs, {
    cwd,
    encoding: "utf8",
    stdio: silent ? "pipe" : ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return (out || "").trim();
}

// --- 1. kaynak dosyaları hazırla -------------------------------------------
const portalDir = path.join(ROOT, "portal");
const required = ["index.html", "hotdrift-hero.jpg"];
for (const f of required) {
  if (!fs.existsSync(path.join(portalDir, f))) {
    console.error(`EKSİK: portal/${f}`);
    process.exit(1);
  }
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "home-publish-"));
for (const f of fs.readdirSync(portalDir)) {
  fs.cpSync(path.join(portalDir, f), path.join(work, f), { recursive: true });
}

// Yayın lanse edilirken oyun adresi sabit kalsın
const index = fs.readFileSync(path.join(work, "index.html"), "utf8");
if (!index.includes("hamudenes9-debug.github.io/Araba/HOT_DRIFT/")) {
  console.error("UYARI: portal/index.html HOT_DRIFT adresini içermiyor.");
}

console.log(`hazırlanıyor → ${work}`);
console.log(`hedef        → ${URL}`);
console.log(`dosyalar     → ${fs.readdirSync(work).join(", ")}`);

// --- 2. push ---------------------------------------------------------------
run("git", ["init", "-q", "-b", "main"], work);
run("git", ["add", "-A"], work);
run(
  "git",
  [
    "-c", `user.name=${OWNER}`,
    "-c", `user.email=${OWNER}@users.noreply.github.com`,
    "commit", "-q", "-m",
    "Oyun portalı: HOT DRİFT + OSM GO tek adreste\n\n- Koyu tema, oyun kartları, klavye gezinmesi, mobil uyumlu\n- Oyun sayısı ve yıl otomatik hesaplanıyor",
  ],
  work
);
console.log(`commit        → ${run("git", ["rev-parse", "--short", "HEAD"], work)}`);

if (dryRun) {
  console.log("\n--dry-run: push edilmedi. Klasör:", work);
  process.exit(0);
}

run("git", ["remote", "add", "origin", URL], work);
try {
  // Uzaktaki eski içeriği korumak yerine portalı tek gerçek kaynak yap
  execFileSync("git", ["push", "-f", "origin", "main"], {
    cwd: work,
    stdio: "inherit",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
} catch (e) {
  console.error(
    "\nPUSH BAŞARISIZ. Arena'nın GitHub bağlantısının bu repoya yazma yetkisi yok olabilir.\n" +
      "Çözüm: Arena'da GitHub'ı bu repoyu kapsayacak şekilde yeniden bağla, sonra aynı komutu tekrar çalıştır."
  );
  process.exit(1);
}

console.log(`
✅ Yayınlandı.
   https://${OWNER.toLowerCase()}.github.io/${REPO}/
   https://${OWNER.toLowerCase()}.github.io/${REPO}/HOT_DRIFT/   (HOT DRİFT)

Not: Pages ilk seferde elle açılmalı:
   Settings → Pages → Source: Deploy from a branch → main / (root)
`);
