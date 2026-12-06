#!/usr/bin/env node
/**
 * HOT DRİFT — video için prosedürel ses (motor + lastik cızırtısı + rüzgâr).
 *
 * Oyunun ses motoru Web Audio'ya bağlı olduğu için headless çalışmıyor; burada
 * aynı hissi veren bir motor sesi (rpm → harmonik osilatörler + düşük geçiren
 * filtre) ve drift cızırtısı (filtrelenmiş gürültü) PCM olarak sentezlenip WAV
 * yazılıyor. Girdi: render_video.mjs'in ürettiği frames_meta.json.
 *
 * Kullanım: node scripts/render_audio.mjs [--meta out/frames_meta.json] [--out out/drift_audio.wav]
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const META = path.resolve(ROOT, arg("meta", "out/frames_meta.json"));
const OUT = path.resolve(ROOT, arg("out", "out/drift_audio.wav"));
const SR = 44100;

if (!fs.existsSync(META)) {
  console.error(`Kare metadatası yok: ${META}\nÖnce: node scripts/render_video.mjs --meta-only`);
  process.exit(1);
}
const meta = JSON.parse(fs.readFileSync(META, "utf8"));
const fps = meta.fps;
const duration = meta.frames.length / fps;
const total = Math.ceil(duration * SR) + SR; // 1 sn kuyruk
const L = new Float32Array(total);
const R = new Float32Array(total);

// ---------------------------------------------------------------------------
// Yardımcılar
// ---------------------------------------------------------------------------
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** Basit tek kutuplu alçak geçiren */
function lowpass(sig, cutoffHz, sr = SR) {
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sr;
  const a = dt / (rc + dt);
  let prev = 0;
  for (let i = 0; i < sig.length; i++) {
    prev += a * (sig[i] - prev);
    sig[i] = prev;
  }
  return sig;
}

/** Deterministik gürültü (Math.random tekrarlanabilirlik için LCG) */
let seed = 1234567;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

const frameAt = (t) => {
  const idx = clamp(Math.round(t * fps), 0, meta.frames.length - 1);
  return meta.frames[idx];
};

// ---------------------------------------------------------------------------
// 1) Motor sesi — rpm'e göre harmonik osilatörler
// ---------------------------------------------------------------------------
const engine = new Float32Array(total);
const blip = new Float32Array(total); // gaz kesme / vites atma "pat" sesi
let phase1 = 0, phase2 = 0, phase3 = 0, phase4 = 0;

for (let i = 0; i < total; i++) {
  const t = i / SR;
  const f = frameAt(t);
  // 4 silindirli sıralı motor: ateşleme frekansı rpm/30 (rpm/60*2)
  const fire = (f.rpm / 60) * 2;
  const base = clamp(fire * 0.5, 28, 210); // gövde uğultusu
  const d1 = (2 * Math.PI * base) / SR;
  const d2 = (2 * Math.PI * base * 2) / SR;
  const d3 = (2 * Math.PI * base * 3.02) / SR;
  const d4 = (2 * Math.PI * base * 5.01) / SR;
  phase1 += d1; phase2 += d2; phase3 += d3; phase4 += d4;
  const load = clamp(f.kmh / 120, 0.25, 1);
  const amp = 0.18 + 0.2 * load;
  engine[i] =
    Math.sin(phase1) * 0.5 +
    Math.sin(phase2) * 0.28 +
    Math.sin(phase3) * 0.16 +
    Math.sin(phase4) * 0.08;
  engine[i] *= amp;
  // hafif doyum (boru karakteri)
  engine[i] = Math.tanh(engine[i] * 2.2) * 0.7;

  // devir yükselirken ek "patlama" vurgusu
  const fPrev = frameAt(t - 1 / fps);
  if (f.rpm - fPrev.rpm > 900) blip[i] = (rnd() * 2 - 1) * 0.25;
}
lowpass(engine, 1800);
lowpass(blip, 5200);
for (let i = 0; i < total; i++) L[i] += engine[i] * 0.55 + blip[i] * 0.35;

// ---------------------------------------------------------------------------
// 2) Drift cızırtısı — bant geçiren gürültü + hafif modülasyon
// ---------------------------------------------------------------------------
const screech = new Float32Array(total);
let bp1 = 0, bp2 = 0;
for (let i = 0; i < total; i++) {
  const t = i / SR;
  const f = frameAt(t);
  const drift = f.drifting ? clamp(f.drift / 45, 0, 1) : 0;
  const surf = f.surface === 2 ? 0.45 : 1; // toprakta daha boğuk
  const drive = drift * surf;
  const w = rnd() * 2 - 1;
  // 2 kutup bant geçiren (yaklaşık): yüksek geçiren + alçak geçiren
  bp1 += 0.28 * (w - bp1);
  bp2 += 0.03 * (bp1 - bp2);
  const band = bp1 - bp2;
  // lastik cızırtısı formantı ~1.3 kHz civarı modülasyon
  const mod = 0.65 + 0.35 * Math.sin(2 * Math.PI * 7.5 * t);
  screech[i] = band * drive * mod * 1.5;
}
lowpass(screech, 4200);
for (let i = 0; i < total; i++) {
  // cızırtı hafifçe sağa yaslanır (stereo genişlik)
  L[i] += screech[i] * 0.5;
  R[i] += screech[i] * 0.62;
}

// ---------------------------------------------------------------------------
// 3) Rüzgâr (hıza bağlı) + nitro vınlaması
// ---------------------------------------------------------------------------
let windL = 0, windR = 0;
for (let i = 0; i < total; i++) {
  const t = i / SR;
  const f = frameAt(t);
  const kmh = f.kmh;
  const w = rnd() * 2 - 1;
  windL += 0.004 * (w - windL);
  windR += 0.0035 * (rnd() * 2 - 1 - windR);
  const gain = clamp((kmh - 35) / 160, 0, 1) * 0.22;
  L[i] += windL * gain;
  R[i] += windR * gain;
  if (f.nitro) {
    const ph = 2 * Math.PI * 320 * t;
    L[i] += Math.sin(ph) * 0.05;
    R[i] += Math.sin(ph * 1.01) * 0.05;
  }
}

// ---------------------------------------------------------------------------
// 4) Başlık vurgusu (intro boom) + outro fade
// ---------------------------------------------------------------------------
for (let i = 0; i < total; i++) {
  const t = i / SR;
  if (t < 1.2) {
    const env = Math.exp(-t * 3.2) * 0.55;
    const ph = 2 * Math.PI * 58 * t;
    const hit = Math.sin(ph) * env + Math.sin(ph * 1.5) * env * 0.4;
    L[i] += hit;
    R[i] += hit;
  }
}
const fadeOut = 1.1;
for (let i = 0; i < total; i++) {
  const t = i / SR;
  let g = 1;
  if (t < 0.35) g = t / 0.35; // yumuşak giriş
  const tail = duration - fadeOut + 0.4;
  if (t > tail) g *= clamp(1 - (t - tail) / fadeOut, 0, 1);
  L[i] *= g;
  R[i] *= g;
}

// ---------------------------------------------------------------------------
// 5) Normalize + yumuşak limiter + WAV
// ---------------------------------------------------------------------------
let peak = 0;
for (let i = 0; i < total; i++) {
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const norm = peak > 0 ? 0.86 / peak : 1;
const pcm = Buffer.alloc(44 + total * 4);
pcm.write("RIFF", 0);
pcm.writeUInt32LE(36 + total * 4, 4);
pcm.write("WAVE", 8);
pcm.write("fmt ", 12);
pcm.writeUInt32LE(16, 16);
pcm.writeUInt16LE(1, 20);
pcm.writeUInt16LE(2, 22);
pcm.writeUInt32LE(SR, 24);
pcm.writeUInt32LE(SR * 4, 28);
pcm.writeUInt16LE(4, 32);
pcm.writeUInt16LE(16, 34);
pcm.write("data", 36);
pcm.writeUInt32LE(total * 4, 40);
for (let i = 0; i < total; i++) {
  const l = Math.tanh(L[i] * norm * 1.15) * 0.92;
  const r = Math.tanh(R[i] * norm * 1.15) * 0.92;
  pcm.writeInt16LE(Math.round(clamp(l, -1, 1) * 32767), 44 + i * 4);
  pcm.writeInt16LE(Math.round(clamp(r, -1, 1) * 32767), 46 + i * 4);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, pcm);
console.log(`Ses yazıldı → ${path.relative(ROOT, OUT)} (${duration.toFixed(1)} sn, ${(pcm.length / 1e6).toFixed(1)} MB)`);
