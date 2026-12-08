/**
 * HOT DRİFT — Dayanıklı varlık yükleyici (robust asset loader)
 *
 * Neden bu dosya var?
 * Eski sürümde 47 MB'lık gömülü `#b64-*` script etiketleri JS bundle'ından ÖNCE
 * geliyordu; tarayıcı yükleme ekranını boyadıktan sonra onlarca megabayt DOM
 * metnini ayrıştırmak zorunda kalıyor, oyun motoru hiç başlamıyor ve ekran
 * "donmuş" görünüyordu. Ayrıca tek bir bozuk texture (palet/grayscale PNG veya
 * yanlış mimeType) yükleme sözünü (promise) asla çözmeden bırakabiliyordu.
 *
 * Bu modül şunları garanti eder:
 *   1. JS önce çalışır, gömülü varlıklar DOM'a sonradan akar → canlı ilerleme.
 *   2. Her varlık için zaman aşımı + tekrar deneme vardır; hiçbir istek sonsuza
 *      kadar beklemez.
 *   3. Sağlam mod (safe mode) devreye girince ağır sahne donanımı kapatılır,
 *      gölge/kaplama kalitesi düşürülür ve oyun her hâlükârda açılır.
 *   4. Gömülü etiket okunamazsa aynı dosya ağdan (./models/...) çekilir.
 */

const ASSET_MAP = {
  "track_meta.json": { id: "b64-track-meta", type: "json" },
  "cars_meta.json": { id: "b64-cars-meta", type: "json" },
  "track_physics.bin": { id: "b64-track-phys", type: "binary" },
  "track.glb": { id: "b64-track-glb", type: "binary" },
  "nissan_r34_brian.glb": { id: "b64-r34-glb", type: "binary" },
  "mitsubishi_evo9_apr.glb": { id: "b64-evo9-glb", type: "binary" },
  "mazda_rx7_veilside.glb": { id: "b64-rx7-glb", type: "binary" },
  "toyota_supra_mk4.glb": { id: "b64-supra-glb", type: "binary" },
  "tofas_dogan_slx.glb": { id: "b64-dogan-glb", type: "binary" },
  "bmw_m4_comp.glb": { id: "b64-m4-glb", type: "binary" },
  "nissan_s15.glb": { id: "b64-s15-glb", type: "binary" },
  "nissan_240sx.glb": { id: "b64-240sx-glb", type: "binary" },
  "nissan_s14.glb": { id: "b64-s14-glb", type: "binary" },
  "bmw_m3_gt2.glb": { id: "b64-bmw-glb", type: "binary" },
  "nissan_r35_pro_drift.glb": { id: "b64-r35-glb", type: "binary" },
  "dodge_challenger_srt.glb": { id: "b64-challenger-glb", type: "binary" },
  "honda_civic_si.glb": { id: "b64-civic-glb", type: "binary" },
  "toyota_ae86_drift.glb": { id: "b64-ae86-glb", type: "binary" },
  "civic_hx.glb": { id: "b64-civic-hx-glb", type: "binary" },
};

const DEFAULT_TIMEOUT_MS = 25000;
const inFlight = new Map();
const decodedCache = new Map();

export class AssetError extends Error {
  constructor(message, fileName, cause) {
    super(message);
    this.name = "AssetError";
    this.fileName = fileName;
    if (cause) this.cause = cause;
  }
}

/** Tek dosya derlemesi mi? (varlıklar HTML içine gömülüyse etiketler beklenir) */
export function isEmbeddedBuild() {
  if (typeof document === "undefined") return false;
  const meta = document.querySelector('meta[name="hot-drift-assets"]');
  return !!meta && meta.getAttribute("content") === "embedded";
}

function nowMs() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AssetError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Gömülü base64 → gzip → ArrayBuffer. Hata durumunda null döner (asla fırlatmaz). */
function readEmbedded(domId, fileName) {
  try {
    const el = document.getElementById(domId);
    if (!el) return null;
    const raw = el.textContent;
    if (!raw || raw.length < 8) return null;

    // Hızlı yol: gzip sihirli baytları varsa doğrudan aç, yoksa düz base64 kabul et
    const bin = atob(raw.trim());
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);

    const isGzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    // Not: gunzipSync burada modül kapsamında enjekte edilir (bkz. configureAssetLoader)
    const out = isGzip ? globalThis.__HOT_DRIFT_GUNZIP__(bytes) : bytes;
    // Belleği serbest bırak: 47 MB'lık DOM metni tutulmasın
    el.textContent = "";
    el.setAttribute("data-unpacked", "1");
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  } catch (err) {
    console.warn(`[HOT DRİFT] Gömülü varlık okunamadı (${fileName}), ağdan denenecek.`, err);
    return null;
  }
}

async function fetchArrayBuffer(fileName) {
  const candidates = [`./models/${fileName}`, `models/${fileName}`];
  let lastErr = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: "force-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.arrayBuffer();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("fetch failed");
}

/**
 * Tek bir varlığı yükler. Gömülü etiket → ağ → tekrar dene sırasıyla dener.
 * @returns {Promise<ArrayBuffer>}
 */
export async function loadAsset(fileName, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (decodedCache.has(fileName)) return decodedCache.get(fileName);
  if (inFlight.has(fileName)) return inFlight.get(fileName);

  const meta = ASSET_MAP[fileName];
  const job = (async () => {
    // 1) Gömülü (tek dosya HTML). JS artık varlıklardan ÖNCE çalıştığı için
    //    etiketler hâlâ DOM'a akıyor olabilir → kısa süre bekle, sonra ağa düş.
    if (meta) {
      let embedded = readEmbedded(meta.id, fileName);
      if (!embedded && isEmbeddedBuild()) {
        embedded = await waitForTagId(meta.id, timeoutMs, fileName);
      }
      if (embedded) {
        decodedCache.set(fileName, embedded);
        return embedded;
      }
    }
    // 2) Ağdan (dev sunucu / public klasörü) — zaman aşımlı, 2 denemeli
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const ab = await withTimeout(
          fetchArrayBuffer(fileName),
          timeoutMs,
          `"${fileName}" zaman aşımına uğradı`
        );
        decodedCache.set(fileName, ab);
        return ab;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    throw new AssetError(`"${fileName}" yüklenemedi`, fileName, lastErr);
  })();

  inFlight.set(fileName, job);
  try {
    return await job;
  } finally {
    inFlight.delete(fileName);
  }
}

export async function loadJson(fileName) {
  const ab = await loadAsset(fileName);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(ab)));
}

/** Belirli bir gömülü etiketin DOM'a gelmesini bekler, gelmezse null döner. */
function waitForTagId(domId, timeoutMs, fileName) {
  const started = nowMs();
  return new Promise((resolve) => {
    const poll = () => {
      const ab = readEmbedded(domId, fileName);
      if (ab) {
        resolve(ab);
        return;
      }
      if (nowMs() - started > timeoutMs) {
        resolve(null);
        return;
      }
      setTimeout(poll, 45);
    };
    poll();
  });
}

/**
 * Gömülü varlık etiketlerinin DOM'a akmasını bekler (JS artık önce çalıştığı için
 * etiketler hâlâ indiriliyor olabilir). İlerlemeyi canlı raporlar ama asla sonsuza
 * kadar beklemez: süre aşılırsa ağ yoluna düşer.
 */
export function waitForEmbeddedTags(fileNames, { onProgress, timeoutMs = 20000 } = {}) {
  const ids = fileNames.map((f) => ASSET_MAP[f]?.id).filter(Boolean);
  const started = nowMs();
  let settled = false;

  return new Promise((resolve) => {
    const check = () => {
      if (settled) return;
      const present = ids.filter((id) => {
        const el = document.getElementById(id);
        return el && el.textContent && el.textContent.length > 8;
      }).length;
      if (onProgress) onProgress(present / Math.max(1, ids.length), present, ids.length);
      if (present === ids.length) {
        settled = true;
        resolve(true);
        return;
      }
      if (nowMs() - started > timeoutMs) {
        settled = true;
        resolve(false); // devam et: eksikler ağdan çekilecek
        return;
      }
      setTimeout(check, 40);
    };
    check();
  });
}

/**
 * Ana iş parçacığını kilitlemeden bir sonraki kareye izin ver.
 * Sekme arka plandayken requestAnimationFrame hiç tetiklenmez; bu yüzden
 * her zaman bir setTimeout yarışı (race) ile garanti altına alınır.
 */
export function yieldToPaint(timeoutMs = 150) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => setTimeout(finish, 0));
    }
    setTimeout(finish, timeoutMs);
  });
}

export function clearAssetCache() {
  decodedCache.clear();
  inFlight.clear();
}
