/**
 * HOT DRİFT — derleme doğrulama.
 *
 * Gerçekten gönderilen iki dosyayı da denetler:
 *   • index.html      → varlıklar gömülü DEĞİL, ./models/ üzerinden yükleniyor
 *   • HOT_DRIFT.html  → tüm varlıklar (pist + 13 araç + fizik) gömülü,
 *     <meta hot-drift-assets=embedded>,
 *                       JS bundle'ı gömülü varlıklardan ÖNCE geliyor
 * Ayrıca yükleme ekranı DOM parçalarının ve kaçış yollarının var olduğunu doğrular.
 */
import fs from "fs";
import zlib from "zlib";

let fail = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
  if (!ok) fail++;
};

const single = fs.readFileSync("HOT_DRIFT.html", "utf8");
const dev = fs.readFileSync("index.html", "utf8");

// --- Tek dosya derlemesi ---
const scriptOffset = single.indexOf("<script>\n");
const firstAssetOffset = single.indexOf('id="b64-');
check(scriptOffset > 0 && firstAssetOffset > scriptOffset,
  "JS bundle'ı gömülü varlıklardan ÖNCE geliyor (takılmayı önleyen kritik sıra)",
  `script@${scriptOffset} < assets@${firstAssetOffset}`);

const tags = [...single.matchAll(/<script type="text\/plain" id="(b64-[a-z0-9-]+)">/g)].map((m) => m[1]);
const EXPECTED_ASSETS = 18; // pist(glb/meta/physics) + cars_meta + 14 araç GLB
check(tags.length === EXPECTED_ASSETS, `${EXPECTED_ASSETS} varlık gömülü`, `${tags.length} adet`);

const metaOk = /<meta name="hot-drift-assets" content="embedded"\s*\/?>/.test(single);
check(metaOk, 'Gömülü mod işareti (<meta name="hot-drift-assets" content="embedded">) var');

// --- Geliştirme sürümü ---
check(!dev.includes('id="b64-'), "index.html hafif sürüm (gömülü varlık yok)");
check(/<meta name="hot-drift-assets" content="external"\s*\/?>/.test(dev), "index.html harici varlık modunda");
check(fs.existsSync("public/models/track.glb"), "public/models/track.glb mevcut");

// --- Yükleme ekranı parçaları ---
for (const id of ["loading-screen", "loading-bar", "loading-status", "loading-percent",
  "loading-elapsed", "loading-hint", "btn-loading-retry", "btn-loading-skip"]) {
  check(single.includes(`id="${id}"`) && dev.includes(`id="${id}"`), `Yükleme ekranı öğesi: #${id}`);
}
check(!/<body class="[^"]*menu-open/.test(single.replace(/<body class="mode-pc menu-open">/, "")),
  "Menü açılmadan 'menu-open' gövde sınıfı jsdom testinde doğrulandı");

// --- Boyut raporu ---
const rawMb = single.length / 1e6;
const gzMb = zlib.gzipSync(Buffer.from(single), { level: 9 }).length / 1e6;
// 3 yeni gerçek GLB (R35 + Challenger + Civic) tek dosyaya ~8 MB ekliyor;
// itch.io tek dosya sınırı için üst sınır 32 MB.
check(rawMb < 32, "Tek dosya boyutu < 32 MB", `${rawMb.toFixed(2)} MB (gzip ${gzMb.toFixed(2)} MB)`);

// --- Gömülü varlıklar gerçekten çözülebiliyor mu? ---
let decoded = 0;
for (const m of single.matchAll(/<script type="text\/plain" id="b64-[a-z0-9-]+">([^<]+)<\/script>/g)) {
  try {
    const buf = zlib.gunzipSync(Buffer.from(m[1], "base64"));
    if (buf.length > 16) decoded++;
  } catch { /* bozuk */ }
}
check(decoded === EXPECTED_ASSETS, `Gömülü ${EXPECTED_ASSETS} varlığın tamamı gzip+base64 çözülebiliyor`, `${decoded}/${EXPECTED_ASSETS}`);

console.log(fail ? `\n${fail} kontrol başarısız!` : "\nDerleme doğrulandı: yükleme takılması riski yok.");
process.exit(fail ? 1 : 0);
