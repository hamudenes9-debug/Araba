/**
 * Oyunu jsdom'da ayağa kaldıran ortak yardımcı (shop/boot/online testleri kullanır).
 *
 * `canvasStub()` üç.js'in WebGL bağlamını taklit eder: gerçek WebGL olmadığı
 * için renderer kurulumu geçer, oyunun arayüzü (menü, lobi, mağaza) çalışır.
 * `bundleGame()` src/main.js + three + peerjs'i IIFE olarak paketler.
 */
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { build } from "vite";

export const ROOT = process.cwd();
export const SRC = path.join(ROOT, "src");
export const TEMPLATE = path.join(SRC, "template.html");
export const CSS = path.join(SRC, "style.css");
export const MODELS = path.join(ROOT, "public", "models");

export const ASSETS = [
  ["b64-track-meta", "track_meta.json"],
  ["b64-cars-meta", "cars_meta.json"],
  ["b64-track-phys", "track_physics.bin"],
  ["b64-track-glb", "track.glb"],
  ["b64-r34-glb", "nissan_r34_brian.glb"],
  ["b64-evo9-glb", "mitsubishi_evo9_apr.glb"],
  ["b64-rx7-glb", "mazda_rx7_veilside.glb"],
  ["b64-supra-glb", "toyota_supra_mk4.glb"],
  ["b64-dogan-glb", "tofas_dogan_slx.glb"],
  ["b64-m4-glb", "bmw_m4_comp.glb"],
  ["b64-s15-glb", "nissan_s15.glb"],
  ["b64-240sx-glb", "nissan_240sx.glb"],
  ["b64-s14-glb", "nissan_s14.glb"],
  ["b64-bmw-glb", "bmw_m3_gt2.glb"],
  ["b64-r35-glb", "nissan_r35_pro_drift.glb"],
  ["b64-challenger-glb", "dodge_challenger_srt.glb"],
  ["b64-civic-glb", "honda_civic_si.glb"],
  ["b64-ae86-glb", "toyota_ae86_drift.glb"],
  ["b64-civic-hx-glb", "civic_hx.glb"],
];

/** three.js'in doğrudan okuduğu WebGL sabitleri. */
const GL_CONSTANTS = {
  VERSION: 7938,
  VENDOR: 7936,
  RENDERER: 7937,
  SHADING_LANGUAGE_VERSION: 35724,
  MAX_VERTEX_ATTRIBS: 34921,
  MAX_COMBINED_TEXTURE_IMAGE_UNITS: 35661,
  MAX_TEXTURE_IMAGE_UNITS: 34930,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 35660,
  MAX_TEXTURE_SIZE: 3379,
  MAX_CUBE_MAP_TEXTURE_SIZE: 34076,
  MAX_TEXTURE_MAX_ANISOTROPY_EXT: 34047,
  IMPLEMENTATION_COLOR_READ_FORMAT: 35739,
  IMPLEMENTATION_COLOR_READ_TYPE: 35738,
  MAX_SAMPLES: 36183,
  MAX_RENDERBUFFER_SIZE: 34930,
  MAX_VIEWPORT_DIMS: 3386,
  MAX_FRAGMENT_UNIFORM_VECTORS: 36349,
  MAX_VARYING_VECTORS: 36348,
  MAX_VERTEX_UNIFORM_VECTORS: 36347,
  SCISSOR_BOX: 3088,
  VIEWPORT: 2978,
};

export const canvasStub = (width = 1280, height = 720) => {
  const vec = () => ({ 0: 0, 1: 0, 2: 0, 3: 0, length: 4 });
  const target = {
    canvas: { width, height },
    drawingBufferWidth: width,
    drawingBufferHeight: height,
    drawingBufferColorSpace: "srgb",
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getParameter: function (p) {
      // three.js: 7938 = VERSION, 7936 = VENDOR, 35724 = SHADING_LANGUAGE_VERSION
      // three.js şu sabitleri sorgular (WebGL2 bağlamı gibi davran):
      // 7938 VERSION · 35724 SHADING_LANGUAGE_VERSION · 7936 VENDOR · 7937 RENDERER
      if (p === 7938) return "WebGL 2.0 (jsdom)";
      if (p === 7937) return "jsdom";
      if (p === 7936) return "jsdom";
      if (p === 35724) return "WebGL GLSL ES 3.00";
      if (p === 34921 || p === 35660 || p === 34076 || p === 3379) return 16384;
      if (p === 34930 || p === 35661) return 32;
      return 0;
    },
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 10 }),
    getImageData: () => ({ data: new Uint8Array(4), width: 1, height: 1 }),
    roundRect() {},
    getContextAttributes: () => ({ alpha: true, antialias: false, depth: true, stencil: true }),
    isContextLost: () => false,
    getError: () => 0,
    createProgram: () => ({}),
    createShader: () => ({}),
    createBuffer: () => ({}),
    createTexture: () => ({}),
    createFramebuffer: () => ({}),
    createRenderbuffer: () => ({}),
    createVertexArray: () => ({}),
    getProgramParameter: () => 1,
    getShaderParameter: () => 1,
    getUniformLocation: () => ({}),
    getAttribLocation: () => 0,
    getActiveUniform: () => ({ name: "u", size: 1, type: 5126 }),
    getActiveAttrib: () => ({ name: "a", size: 1, type: 5126 }),
    checkFramebufferStatus: () => 36053,
    getShaderInfoLog: () => "",
    getProgramInfoLog: () => "",
  };
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return typeof t[k] === "function" ? t[k].bind(t) : t[k];
      if (typeof k === "string" && /^[A-Z0-9_]+$/.test(k)) return GL_CONSTANTS[k] ?? 1;
      return () => {}; // her şey no-op
    },
  });
};

let bundleCache = null;   // { mock, real }
export async function bundleGame({ peerjsMock = false } = {}) {
  const cacheKey = peerjsMock ? "mock" : "real";
  if (bundleCache?.[cacheKey]) return bundleCache[cacheKey];
  const result = await build({
    configFile: false,
    logLevel: "error",
    resolve: {
      // WebGLRenderer/PMREMGenerator no-op: jsdom'da GPU yok, geri kalan Three.js gerçek
      alias: [
        { find: /^three$/, replacement: path.join(ROOT, "tests", "three-shim.mjs") },
        // peerjs → sahte sinyal sunucusu (ağ yok, aynı süreçte P2P)
        ...(peerjsMock ? [{ find: /^peerjs$/, replacement: path.join(ROOT, "tests", "peerjs-mock.mjs") }] : []),
      ],
    },
    build: {
      write: false, minify: false, target: "es2020",
      lib: { entry: path.join(SRC, "main.js"), name: "HotDriftApp", formats: ["iife"], fileName: () => "bundle.js" },
    },
  });
  const outputs = Array.isArray(result) ? result[0].output : result.output;
  const chunk = outputs.find((o) => o.type === "chunk");
  bundleCache = bundleCache || {};
  bundleCache[cacheKey] = chunk.code.replace(/<\/script/gi, "<\\/script");
  return bundleCache[cacheKey];
}

export function buildHtml(js) {
  const css = fs.readFileSync(CSS, "utf8");
  const template = fs.readFileSync(TEMPLATE, "utf8");
  const tags = ASSETS.map(([id, file]) => {
    const b64 = zlib.gzipSync(fs.readFileSync(path.join(MODELS, file)), { level: 9 }).toString("base64");
    return `<script type="text/plain" id="${id}">${b64}</script>`;
  });
  return template
    .replace("<!-- INLINE_CSS -->", () => `<style>${css}</style>`)
    .replace("<!-- INLINE_JS -->", () => `<script>${js.replace(/<\/script/gi, "<\\/script")}</script>`)
    .replace("<!-- EMBEDDED_ASSETS -->", () => tags.join("\n"));
}

