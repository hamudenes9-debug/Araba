import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { gunzipSync } from "fflate";
import {
  loadAsset,
  loadJson,
  waitForEmbeddedTags,
  yieldToPaint,
  isEmbeddedBuild,
} from "./assets/assetLoader.js";
import { CARS_CATALOG } from "./data/carsCatalog.js";
import { TrackCollider } from "./physics/TrackCollider.js";
import { DriftPhysics } from "./physics/DriftPhysics.js";
import { DriftVFX } from "./vfx/DriftVFX.js";
import { SoundEngine } from "./audio/SoundEngine.js";
import { Wallet, STARTER_CAR_ID } from "./game/Economy.js";
import { OnlineRace } from "./network/OnlineRace.js";
import { medalFor, shortScore, RACE } from "./network/RaceCore.js";
import { buildFallbackCarModel, proceduralWheels } from "./game/ProceduralCar.js";
import { ChunkSystem, ChunkedEffectBuffer } from "./game/ChunkSystem.js";
import { CarHeadlights, nightFactorFromSun } from "./game/Headlights.js";
import {
  findBodyMaterial,
  applyPaint,
  paintPresetsFor,
  defaultPaintFor,
  PAINT_PRESETS,
} from "./game/CarPaint.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";

// --- Dayanıklı Varlık Yükleyici (gömülü + ağ + zaman aşımı) ---
// Gömülü base64 gzip varlıkları çözmek için fflate'in gunzipSync'ini enjekte et.
globalThis.__HOT_DRIFT_GUNZIP__ = gunzipSync;

/** "./models/foo.glb" → "foo.glb" */
function assetName(pathOrName) {
  const str = String(pathOrName || "");
  const idx = str.lastIndexOf("/");
  return idx >= 0 ? str.slice(idx + 1) : str;
}

async function loadBinaryAsset(urlPath) {
  return loadAsset(assetName(urlPath));
}

async function loadJsonAsset(urlPath) {
  return loadJson(assetName(urlPath));
}

/** Kaba mobil algılama: gölge/AA/piksel oranı bütçesini buna göre ayarlıyoruz. */
function isMobileDevice() {
  try {
    const ua = String(navigator?.userAgent || "");
    const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)")?.matches;
    return /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua) || (coarse && Math.min(screen?.width || 9999, screen?.height || 9999) < 820);
  } catch {
    return false;
  }
}

// Sağlam mod: ağır grafik özelliklerini kapatır (gölge, IBL, antialias vb.).
// ?safe=1 parametresi veya bir yükleme hatası ile otomatik devreye girer.
let safeGraphicMode = false;

// --- DOM Elements ---
const canvas = document.getElementById("game-canvas");
const loadingScreen = document.getElementById("loading-screen");
const loadingBar = document.getElementById("loading-bar");
const loadingStatus = document.getElementById("loading-status");
const loadingPercentEl = document.getElementById("loading-percent");
const loadingElapsedEl = document.getElementById("loading-elapsed");
const loadingHintEl = document.getElementById("loading-hint");
const loadingHintTextEl = document.getElementById("loading-hint-text");
const btnLoadingRetry = document.getElementById("btn-loading-retry");
const btnLoadingSkip = document.getElementById("btn-loading-skip");

// --- Yükleme Ekranı Durumu ---
// Amaç: ekran ASLA "donmuş" görünmesin. Yüzde, geçen süre ve canlı durum metni
// her adımda güncellenir; 12 saniyeden sonra kullanıcıya kaçış yolları sunulur.
const bootStartTime = performance.now();
let loadingProgress = 0.08;
let loadingHintShown = false;
let bootSucceeded = false;

function setLoading(progress01, text) {
  loadingProgress = Math.max(loadingProgress, Math.min(1, progress01));
  const pct = Math.round(loadingProgress * 100);
  if (loadingBar) loadingBar.style.width = `${pct}%`;
  if (loadingPercentEl) loadingPercentEl.textContent = `%${pct}`;
  if (text && loadingStatus) loadingStatus.textContent = text;
}

function updateLoadingClock() {
  if (!loadingElapsedEl) return;
  const secs = (performance.now() - bootStartTime) / 1000;
  loadingElapsedEl.textContent = `${secs.toFixed(1)} sn`;
  if (!bootSucceeded && !loadingHintShown && secs > 12) {
    loadingHintShown = true;
    loadingHintEl?.classList.remove("hidden");
    if (loadingHintTextEl) {
      loadingHintTextEl.textContent =
        "Yükleme beklenenden uzun sürüyor. Tekrar deneyebilir ya da düşük grafikle hemen başlayabilirsin.";
    }
  }
}

function failLoading(message) {
  setLoading(1, message);
  loadingScreen?.classList.remove("fade-out");
  loadingHintShown = true;
  loadingHintEl?.classList.remove("hidden");
  if (loadingHintTextEl) loadingHintTextEl.textContent = message;
}

// Kaçış yolları EN BAŞTA bağlanır: WebGL hiç kurulamasa bile butonlar çalışır.
btnLoadingRetry?.addEventListener("click", () => reloadWithMode(false));
btnLoadingSkip?.addEventListener("click", () => reloadWithMode(true));


const mainMenuEl = document.getElementById("main-menu");
const btnChoosePc = document.getElementById("btn-choose-pc");
const btnChooseMobile = document.getElementById("btn-choose-mobile");
const menuCarNameEl = document.getElementById("menu-car-name");
const btnMenuCycleCar = document.getElementById("btn-menu-cycle-car");
const btnGarageMenu = document.getElementById("btn-garage-menu");
const menuSpawnSelect = document.getElementById("menu-spawn-select");

const btnOpenMenu = document.getElementById("btn-open-menu");
const hudCarName = document.getElementById("hud-car-name");
const btnOpenGarage = document.getElementById("btn-open-garage");
const btnCloseGarage = document.getElementById("btn-close-garage");
const garageModal = document.getElementById("garage-modal");
const garageCardsEl = document.getElementById("garage-cards");
const paintRowEl = document.getElementById("paint-picker-row");
const paintSwatchesEl = document.getElementById("paint-swatches");

const btnAssistToggle = document.getElementById("btn-assist-toggle");
const assistLabel = document.getElementById("assist-label");
const btnCamera = document.getElementById("btn-camera");
const cameraLabel = document.getElementById("camera-label");
const btnRespawn = document.getElementById("btn-respawn");
const btnMute = document.getElementById("btn-mute");
const muteLabel = document.getElementById("mute-label");
const spawnSelect = document.getElementById("spawn-select");

const driftActiveBox = document.getElementById("drift-active-box");
const driftAngleBadge = document.getElementById("drift-angle-badge");
const driftMultBadge = document.getElementById("drift-mult-badge");
const driftLivePoints = document.getElementById("drift-live-points");
const comboTimerFill = document.getElementById("combo-timer-fill");
const driftCallout = document.getElementById("drift-callout");

const hudTotalScore = document.getElementById("hud-total-score");
const hudBestCombo = document.getElementById("hud-best-combo");
const hudGear = document.getElementById("hud-gear");
const hudSpeed = document.getElementById("hud-speed");
const hudRpmText = document.getElementById("hud-rpm-text");
const rpmFgArc = document.getElementById("rpm-fg-arc");
const nitroFill = document.getElementById("nitro-fill");
const minimapCanvas = document.getElementById("minimap-canvas");
const minimapCtx = minimapCanvas.getContext("2d");

// Mağaza & ekonomi DOM
const shopModal = document.getElementById("shop-modal");
const btnOpenShop = document.getElementById("btn-open-shop");
const btnOpenShop2 = document.getElementById("btn-open-shop-2");
const btnCloseShop = document.getElementById("btn-close-shop");
const shopMoneyEl = document.getElementById("shop-money");
const shopCarsEl = document.getElementById("shop-cars");
const shopCodeInput = document.getElementById("shop-code-input");
const btnRedeemCode = document.getElementById("btn-redeem-code");
const shopCodeMsg = document.getElementById("shop-code-msg");

const btnPlayGame = document.getElementById("btn-play-game");
const menuMoneyEl = document.getElementById("menu-money");
const menuGarageCountEl = document.getElementById("menu-garage-count");
const hudMoneyEl = document.getElementById("hud-money");
const hudSessionEarnEl = document.getElementById("hud-session-earn");

// --- Three.js Scene & Renderer ---
// WebGL kurulamazsa script'in en başında çöküp yükleme ekranını sonsuza kadar
// takılı bırakmak yerine anlaşılır bir hata gösteriyoruz (ya da sağlam mod).
function createRenderer() {
  const attempts = [
    { antialias: true, powerPreference: "high-performance" },
    { antialias: false, powerPreference: "default" },
  ];
  let lastErr = null;
  for (const opts of attempts) {
    try {
      return new THREE.WebGLRenderer({ canvas, ...opts });
    } catch (err) {
      lastErr = err;
      console.warn("[HOT DRİFT] WebGL bağlamı kurulamadı, daha düşük ayarla denenecek.", err);
    }
  }
  throw lastErr || new Error("WebGL desteklenmiyor");
}

let renderer;
try {
  renderer = createRenderer();
} catch (err) {
  // WebGL yok: kullanıcıya net bir mesaj göster, ekranı canlı tut
  const statusEl = document.getElementById("loading-status");
  const hintEl = document.getElementById("loading-hint");
  const hintTextEl = document.getElementById("loading-hint-text");
  const barEl = document.getElementById("loading-bar");
  if (barEl) barEl.style.width = "100%";
  const pctEl = document.getElementById("loading-percent");
  if (pctEl) pctEl.textContent = "%100";
  if (statusEl) {
    statusEl.textContent =
      "WebGL başlatılamadı. Lütfen tarayıcıda donanım hızlandırmayı (hardware acceleration) aç ve sayfayı yenile.";
  }
  if (hintEl) hintEl.classList.remove("hidden");
  if (hintTextEl) {
    hintTextEl.textContent =
      "Tarayıcı WebGL desteklemiyor olabilir. 'Hızlı Başlat' düşük grafik modunda yeniden dener.";
  }
  // Buton dinleyicileri yukarıda bağlandı; burada sadece çıkış yolu bırakıyoruz.
  throw err;
}

// Piksel oranı: mobilde 3x ekran = 9× fragment yükü → 1.5 ile sınırla.
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileDevice() ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.shadowMap.enabled = !safeGraphicMode;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();

// Motorsport sunset/golden-hour sky dome
const skyCanvas = document.createElement("canvas");
skyCanvas.width = 4;
skyCanvas.height = 256;
const sctx = skyCanvas.getContext("2d");
const skyGrad = sctx.createLinearGradient(0, 0, 0, 256);
skyGrad.addColorStop(0.0, "#0f2756");
skyGrad.addColorStop(0.45, "#2b6cb0");
skyGrad.addColorStop(0.75, "#7dd3fc");
skyGrad.addColorStop(0.92, "#fed7aa");
skyGrad.addColorStop(1.0, "#cbd5e1");
sctx.fillStyle = skyGrad;
sctx.fillRect(0, 0, 4, 256);
const skyTex = new THREE.CanvasTexture(skyCanvas);
skyTex.colorSpace = THREE.SRGBColorSpace;
scene.background = skyTex;
scene.fog = new THREE.FogExp2(0x9ec5e8, 0.0014);

// ---------------------------------------------------------------------------
// GÜNDÜZ / GECE DÖNGÜSÜ
// Tek bir 0..1 "gün içi saat" değeri (dayPhase) her karede ilerler ve gökyüzü,
// sis, güneş/ay ışığı, UV ışık ve ekran parlaklığı bu değerden türetilir.
// 0 = gece yarısı, 0.25 = gün doğumu, 0.5 = öğlen, 0.75 = gün batımı.
// ---------------------------------------------------------------------------
const DAY_CYCLE_MS = 240_000;   // tam tur: 4 dakika (gece → gündüz → gece)
let dayPhase = 0.30;            // gün doğumundan hemen sonra başla
let dayCycleOn = true;
let dayClockText = "";

/** Anahtar kareler: [phase, skyTop, skyMid, skyBottom, fogColor, fogDensity, sunColor, sunI, hemiI, exposure] */
const SKY_KEYS = [
  { p: 0.00, top: "#050b1e", mid: "#0b1733", bot: "#101c33", fog: "#0a1424", fogD: 0.0019, sun: "#8fa8d8", sunI: 0.34, hemi: 0.30, exp: 0.72 },
  { p: 0.20, top: "#0d1a3a", mid: "#243a6b", bot: "#6b5a72", fog: "#2a3350", fogD: 0.0017, sun: "#ffb27a", sunI: 0.95, hemi: 0.50, exp: 0.88 },
  { p: 0.28, top: "#153a72", mid: "#5b8fd0", bot: "#f7c79a", fog: "#b9c8dd", fogD: 0.0014, sun: "#ffd9a8", sunI: 1.85, hemi: 0.80, exp: 1.02 },
  { p: 0.50, top: "#0f4f96", mid: "#4a9ade", bot: "#cfe8fa", fog: "#bcd8ef", fogD: 0.0012, sun: "#fff6e2", sunI: 2.45, hemi: 1.00, exp: 1.12 },
  { p: 0.70, top: "#154a86", mid: "#6a9ed0", bot: "#fbd9a8", fog: "#cfd8e4", fogD: 0.0013, sun: "#ffe2b0", sunI: 2.10, hemi: 0.90, exp: 1.08 },
  { p: 0.80, top: "#132a52", mid: "#2d4a7a", bot: "#c8794e", fog: "#5a5265", fogD: 0.0016, sun: "#ff9a5c", sunI: 1.25, hemi: 0.62, exp: 0.95 },
  { p: 0.90, top: "#0a1633", mid: "#17264a", bot: "#3b3a58", fog: "#1b2438", fogD: 0.0018, sun: "#9fb4e0", sunI: 0.50, hemi: 0.38, exp: 0.80 },
  { p: 1.00, top: "#050b1e", mid: "#0b1733", bot: "#101c33", fog: "#0a1424", fogD: 0.0019, sun: "#8fa8d8", sunI: 0.34, hemi: 0.30, exp: 0.72 },
];

const _colorCache = new Map();
function _c(hex) {
  if (!_colorCache.has(hex)) _colorCache.set(hex, new THREE.Color(hex));
  return _colorCache.get(hex);
}
const _skyTop = new THREE.Color();
const _skyMid = new THREE.Color();
const _skyBot = new THREE.Color();
const _fogCol = new THREE.Color();
const _sunCol = new THREE.Color();
const _tmpCol = new THREE.Color();

/** İki renk anahtarını phase'e göre karıştır. */
function lerpColorHex(aHex, bHex, t, out) {
  return out.copy(_c(aHex)).lerp(_c(bHex), t);
}

/** dayPhase için anahtar kareleri enterpole eder ve sahneye uygular. */
function applyDayPhase(phase) {
  const p = ((phase % 1) + 1) % 1;
  let i = 0;
  while (i < SKY_KEYS.length - 2 && p > SKY_KEYS[i + 1].p) i++;
  const a = SKY_KEYS[i];
  const b = SKY_KEYS[i + 1];
  const span = b.p - a.p || 1;
  const t = Math.max(0, Math.min(1, (p - a.p) / span));

  lerpColorHex(a.top, b.top, t, _skyTop);
  lerpColorHex(a.mid, b.mid, t, _skyMid);
  lerpColorHex(a.bot, b.bot, t, _skyBot);
  lerpColorHex(a.fog, b.fog, t, _fogCol);
  lerpColorHex(a.sun, b.sun, t, _sunCol);

  // Gökyüzü degradesini yeniden çiz (4×256 canvas → ucuz)
  const g = sctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.0, `#${_skyTop.getHexString()}`);
  g.addColorStop(0.55, `#${_skyMid.getHexString()}`);
  g.addColorStop(1.0, `#${_skyBot.getHexString()}`);
  sctx.fillStyle = g;
  sctx.fillRect(0, 0, 4, 256);
  skyTex.needsUpdate = true;

  if (scene.fog) {
    scene.fog.color.copy(_fogCol);
    scene.fog.density = a.fogD + (b.fogD - a.fogD) * t;
  }
  sunLight.color.copy(_sunCol);
  sunLight.intensity = a.sunI + (b.sunI - a.sunI) * t;
  hemiLight.intensity = a.hemi + (b.hemi - a.hemi) * t;
  const exp = a.exp + (b.exp - a.exp) * t;
  renderer.toneMappingExposure = exp;
  scene.environmentIntensity = 0.35 + 0.33 * Math.min(1, sunLight.intensity / 2.4);

  // Gece: güneşi "ay" konumuna indir (alçak açı, soğuk ışık)
  const isNight = sunLight.intensity < 0.8;
  if (isNight) _sunCol.lerp(_tmpCol.set(0x93a7d4), 0.5);
  sunLight.color.copy(_sunCol);
  sunLight.castShadow = !safeGraphicMode && sunLight.intensity > 0.6;

  dayClockText = clockLabelFor(p);
}

/** 0..1 fazı okunabilir saat etiketine çevirir (06:00, 12:00, 21:30…). */
function clockLabelFor(p) {
  const totalMin = Math.round(p * 24 * 60);
  const hh = String(Math.floor(totalMin / 60) % 24).padStart(2, "0");
  const mm = String(totalMin % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Günün bölümü: GECE / ŞAFAK / GÜNDÜZ / AKŞAM */
function daySegmentFor(p) {
  if (p < 0.22 || p >= 0.88) return "GECE";
  if (p < 0.32) return "ŞAFAK";
  if (p < 0.68) return "GÜNDÜZ";
  return "AKŞAM";
}

/** Her karede bir kez: saati ilerlet ve sahneye uygula. */
let _lastSkyApply = 0;
function updateDayCycle(dt) {
  if (!dayCycleOn) return;
  dayPhase = (dayPhase + (dt * 1000) / DAY_CYCLE_MS) % 1;
  // Gökyüzünü her karede değil ~12 Hz güncelle (gradyan yeniden çizimi ucuz)
  _lastSkyApply += dt;
  if (_lastSkyApply < 0.08) return;
  _lastSkyApply = 0;
  applyDayPhase(dayPhase);
}


// Ortam haritası (IBL) bazı zayıf GPU'larda kare kilitlenmesine yol açabilir:
// başarısız olursa sessizce atla, oyun yine de açılsın.
try {
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.68;
} catch (envErr) {
  console.warn("[HOT DRİFT] Ortam haritası oluşturulamadı, atlanıyor.", envErr);
  safeGraphicMode = true;
}

const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x334155, 0.95);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xfff4e0, 2.25);
sunLight.position.set(80, 120, -60);
sunLight.castShadow = true;
// Gölge haritası: mobilde 1024 (bellek + her karede ikinci geçiş maliyeti),
// PC'de 2048. Sağlam modda gölge zaten tamamen kapalı.
sunLight.shadow.mapSize.set(isMobileDevice() ? 1024 : 2048, isMobileDevice() ? 1024 : 2048);
sunLight.shadow.camera.near = 10;
sunLight.shadow.camera.far = 280;
const dShadow = 52;
sunLight.shadow.camera.left = -dShadow;
sunLight.shadow.camera.right = dShadow;
sunLight.shadow.camera.top = dShadow;
sunLight.shadow.camera.bottom = -dShadow;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);
scene.add(sunLight.target);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.2, 1200);
const CAMERA_MODES = [
  { name: "DRİFT KAMERA", dist: 6.4, height: 2.05, lookAhead: 2.8, driftSwing: 0.55 },
  { name: "YAKIN TAKİP", dist: 5.1, height: 1.65, lookAhead: 3.2, driftSwing: 0.35 },
  { name: "UZAK SİNEMATİK", dist: 8.6, height: 2.85, lookAhead: 2.4, driftSwing: 0.7 },
  { name: "KAPUT KAMERA", hood: true },
];
let cameraModeIdx = 0;
const camPosSmooth = new THREE.Vector3();
const camTargetSmooth = new THREE.Vector3();
let camInitialized = false;
let showcaseOrbitAngle = 0.65;

// --- Game & Menu State ---
const gltfLoader = new GLTFLoader();
const loadedCarCache = new Map();
let carsMeta = {};
let trackMeta = null;
let collider = null;
let physics = null;
let vfx = null;
let wallet = null;
let shopOpen = false;
let sessionEarned = 0;      // bu oturumda kazanılan para
let lastBankedScore = 0;    // physics.totalScore ile senkron için
let moneySaveAccum = 0;

// ---------------------------------------------------------------------------
// ONLINE YARIŞ — lobi, geri sayım, yarış (PeerJS/WebRTC, sunucu gerekmez)
// ---------------------------------------------------------------------------
let online = null;                 // OnlineRace örneği
let onlineLobbyOpen = false;       // lobi ekranı açık mı
let onlineCountdownActive = false; // geri sayım katmanı görünür mü
let onlineRaceHudShown = false;
let onlineResultsShown = false;
let onlineLastPhase = "idle";
let onlineStartScore = 0;          // yarış başında sıfırlamak için
let onlineBestSpeed = 0;
const onlineNameKey = "hot_drift_online_name_v1";

/** Kalıcı sürücü adı (yoksa rastgele üret) */
function onlinePlayerName() {
  try {
    const saved = localStorage.getItem(onlineNameKey);
    if (saved && saved.trim()) return saved.trim().slice(0, 16);
  } catch {}
  const name = "Sürücü" + Math.floor(10 + Math.random() * 89);
  try { localStorage.setItem(onlineNameKey, name); } catch {}
  return name;
}

/** Kararlı oyuncu kimliği (sekme başına 1) */
const onlinePlayerId = "p_" + Math.random().toString(36).slice(2, 9);

const onlineEl = {
  modal: document.getElementById("online-modal"),
  close: document.getElementById("btn-online-close"),
  status: document.getElementById("online-status"),
  dot: document.getElementById("online-status-dot"),
  hint: document.getElementById("online-hint"),
  roomChip: document.getElementById("online-room-chip"),
  roomCode: document.getElementById("online-room-code"),
  entry: document.getElementById("online-entry"),
  lobby: document.getElementById("online-lobby"),
  carList: document.getElementById("online-car-list"),
  carCurrent: document.getElementById("online-car-current"),
  name: document.getElementById("online-name"),
  code: document.getElementById("online-code"),
  players: document.getElementById("online-players"),
  btnHost: document.getElementById("btn-host"),
  btnQuick: document.getElementById("btn-quick"),
  btnJoin: document.getElementById("btn-join"),
  btnCancelSearch: document.getElementById("btn-online-cancel-search"),
  btnReady: document.getElementById("btn-ready"),
  btnStart: document.getElementById("btn-start-race"),
  btnLeave: document.getElementById("btn-online-leave"),
  countdown: document.getElementById("online-countdown"),
  countdownNum: document.getElementById("online-countdown-num"),
  countdownSub: document.getElementById("online-countdown-sub"),
  raceHud: document.getElementById("online-race-hud"),
  time: document.getElementById("online-time"),
  standings: document.getElementById("online-race-standings"),
  results: document.getElementById("online-results"),
  resultsList: document.getElementById("online-results-list"),
  resultsTitle: document.getElementById("online-results-title"),
  resultsClose: document.getElementById("btn-online-results-close"),
  menuBtn: document.getElementById("btn-online"),
};

// --- TAKIL modu + sohbet + saat ---
const cruiseEl = {
  menuBtn: document.getElementById("btn-cruise"),
  modal: document.getElementById("cruise-modal"),
  close: document.getElementById("btn-cruise-close"),
  status: document.getElementById("cruise-status"),
  dot: document.getElementById("cruise-status-dot"),
  hint: document.getElementById("cruise-hint"),
  roomChip: document.getElementById("cruise-room-chip"),
  roomCode: document.getElementById("cruise-room-code"),
  code: document.getElementById("cruise-code"),
  players: document.getElementById("cruise-players"),
  btnSolo: document.getElementById("btn-cruise-solo"),
  btnHost: document.getElementById("btn-cruise-host"),
  btnJoin: document.getElementById("btn-cruise-join"),
  btnLeave: document.getElementById("btn-cruise-leave"),
  chatLog: document.getElementById("chat-log"),
  chatInput: document.getElementById("chat-input"),
  btnSend: document.getElementById("btn-chat-send"),
  btnClear: document.getElementById("btn-chat-clear"),
};

// Haritanın yanındaki canlı sohbet paneli
const hudChatEl = {
  root: document.getElementById("hud-chat"),
  head: document.getElementById("hud-chat-head"),
  log: document.getElementById("hud-chat-log"),
  input: document.getElementById("hud-chat-input"),
  send: document.getElementById("btn-hud-chat-send"),
  min: document.getElementById("btn-hud-chat-min"),
  dot: document.getElementById("hud-chat-dot"),
  badge: document.getElementById("hud-chat-badge"),
  quick: document.querySelectorAll(".hud-chat-quick button"),
};
let hudChatOpen = true;         // panel varsayılan olarak açık
let hudChatUnread = 0;          // küçültülmüşken gelen yeni mesaj sayısı

const clockEl = {
  root: document.getElementById("day-clock"),
  icon: document.getElementById("day-clock-icon"),
  time: document.getElementById("day-clock-time"),
  seg: document.getElementById("day-clock-seg"),
  toggle: document.getElementById("btn-day-toggle"),
};

function ensureOnline() {
  if (online) return online;
  online = new OnlineRace({
    onChange: renderOnline,
    onCallout: (text, color) => showCallout(text, color),
    onChat: (entry) => appendChatLine(entry),
    onHorn: (id) => {
      remoteHornCount++;
      // Uzaktan korna: mesafeye göre kısılan "düt" sesi
      const entry = remoteCars.get(id);
      let volume = 0.1;
      if (entry && physics) {
        const d = Math.hypot(entry.wrapper.position.x - physics.x, entry.wrapper.position.z - physics.z);
        if (d > 220) return;              // çok uzak → duyulmaz
        volume = Math.max(0.02, 0.13 * (1 - d / 220));
      }
      sound.playRemoteHorn(volume);
      const name = online?.core?.players?.get?.(id)?.name;
      showHornBubble(entry, name);
    },
    getLocalInfo: () => ({
      id: onlinePlayerId,
      name: (onlineEl.name?.value || onlinePlayerName()).slice(0, 16),
      carId: CARS_CATALOG[currentCarIdx]?.id || null,
    }),
  });
  return online;
}

/** Lobi/yarış durumunu ekrana yazar (OnlineRace.onChange). */
function renderOnline(snap) {
  if (!snap) return;
  const { phase, players = [], countdown, timeLeftMs, ranking = [] } = snap;
  const onlineNow = phase === "online" || phase === "in-game" || snap.phase === "online";
  const connected = !!snap.role && snap.role !== "offline" && (snap.phase === "online" || snap.core?.phase);
  const inRoom = snap.role === "host" || snap.role === "client";

  // Durum çubuğu
  if (onlineEl.status) onlineEl.status.textContent = snap.statusText || "Çevrimdışı";
  if (onlineEl.hint) onlineEl.hint.textContent = snap.hint || "";
  if (onlineEl.dot) {
    const cls = snap.phase === "failed" ? "err" : inRoom ? "on" : snap.phase === "signaling" || snap.phase === "joining" ? "wait" : "";
    onlineEl.dot.className = "online-dot " + cls;
  }
  if (onlineEl.roomChip && onlineEl.roomCode) {
    const code = snap.roomCode || "";
    onlineEl.roomChip.classList.toggle("hidden", !code || !inRoom);
    onlineEl.roomCode.textContent = code || "—";
  }

  // Giriş / lobi görünürlüğü
  const showLobby = inRoom;
  onlineEl.entry?.classList.toggle("hidden", showLobby);
  onlineEl.lobby?.classList.toggle("hidden", !showLobby);
  onlineEl.btnLeave?.classList.toggle("hidden", !inRoom);
  onlineEl.btnCancelSearch?.classList.toggle("hidden", !(snap.phase === "joining"));
  if (onlineEl.btnQuick) onlineEl.btnQuick.disabled = snap.phase === "signaling" || snap.phase === "joining";

  // Oyuncu listesi
  if (onlineEl.players) {
    const rank = new Map(ranking.map((p, i) => [p.id, i + 1]));
    onlineEl.players.innerHTML = "";
    for (const p of players) {
      const li = document.createElement("li");
      if (p.id === onlinePlayerId) li.className = "me";
      const car = CARS_CATALOG.find((c) => c.id === p.carId);
      const isRace = snap.core?.phase === "racing" || phase === "racing";
      li.innerHTML =
        `<span class="pl-rank">${isRace ? (rank.get(p.id) || "-") : p.isHost ? "👑" : "•"}</span>` +
        `<span class="pl-name">${escapeHtml(p.name || "Sürücü")}</span>` +
        (car ? `<span class="pl-tag wait">${escapeHtml(car.name.split(" ")[0])}</span>` : "") +
        (p.isHost ? '<span class="pl-tag host">ODA</span>' : "") +
        (p.ready ? '<span class="pl-tag ready">HAZIR</span>' : '<span class="pl-tag wait">BEKLİYOR</span>') +
        (isRace ? `<span class="pl-score">${shortScore(p.score)}</span>` : "");
      onlineEl.players.appendChild(li);
    }
  }

  // Araç seçimi (lobide)
  const me = players.find((p) => p.id === onlinePlayerId);
  renderOnlineCars(snap, me);

  // HAZIRIM / BAŞLAT
  if (onlineEl.btnReady) {
    onlineEl.btnReady.textContent = me?.ready ? "✓ HAZIR (iptal)" : "✓ HAZIRIM";
    onlineEl.btnReady.classList.toggle("primary", !me?.ready);
    onlineEl.btnReady.disabled = snap.core?.phase === "racing" || snap.core?.phase === "countdown";
  }
  if (onlineEl.btnStart) {
    const canStart = snap.role === "host" && (snap.core?.phase === "lobby" || !snap.core?.phase) && players.length >= 1;
    onlineEl.btnStart.classList.toggle("hidden", !canStart);
  }

  // Geri sayım katmanı
  const cdPhase = snap.core?.phase;
  if (cdPhase === "countdown") {
    onlineLobbyOpen = false;
    closeOnlineModal();
    onlineCountdownActive = true;
    onlineEl.countdown?.classList.remove("hidden");
    const num = countdown ?? 3;
    if (onlineEl.countdownNum) {
      onlineEl.countdownNum.textContent = num > 0 ? String(num) : "GO!";
      onlineEl.countdownNum.classList.toggle("go", num <= 0);
      // animasyonu yeniden tetikle
      onlineEl.countdownNum.style.animation = "none";
      void onlineEl.countdownNum.offsetWidth;
      onlineEl.countdownNum.style.animation = "";
    }
    if (onlineEl.countdownSub) onlineEl.countdownSub.textContent = num > 0 ? "HAZIR OL" : "GAZLA!";
  } else if (onlineCountdownActive) {
    onlineCountdownActive = false;
    onlineEl.countdown?.classList.add("hidden");
  }

  // Yarış HUD'ı
  const racing = cdPhase === "racing";
  onlineEl.raceHud?.classList.toggle("hidden", !racing);
  onlineRaceHudShown = racing;
  if (racing) {
    if (onlineEl.time) {
      const ms = Math.max(0, timeLeftMs || 0);
      const m = Math.floor(ms / 60000);
      const sec = Math.floor((ms % 60000) / 1000);
      onlineEl.time.textContent = `${m}:${String(sec).padStart(2, "0")}`;
    }
    if (onlineEl.standings) {
      onlineEl.standings.innerHTML = "";
      ranking.slice(0, 8).forEach((p, i) => {
        const li = document.createElement("li");
        if (p.id === onlinePlayerId) li.className = "me";
        li.innerHTML = `<span class="r">${medalFor(i + 1)}</span><span class="n">${escapeHtml(p.name)}</span><span class="s">${shortScore(p.score)}</span>`;
        onlineEl.standings.appendChild(li);
      });
    }
  }

  // Sonuç ekranı
  if (cdPhase === "finished" && !onlineResultsShown) {
    onlineResultsShown = true;
    showOnlineResults(ranking);
  }
  if (cdPhase !== "finished" && onlineResultsShown) {
    onlineResultsShown = false;
    onlineEl.results?.classList.add("hidden");
  }

  onlineLastPhase = cdPhase || snap.phase;

  // TAKIL modunda ağ olayları cruise panelini de tazelemeli
  // (oyuncu katıldı/ayrıldı, oda kuruldu) — yoksa liste 1'de donup kalıyor.
  if (cruiseUiOpen && online?.cruise) renderCruise();
}

/** Lobide araç şeridi: sahip olunanlar seçilebilir, kilitliler garajı işaret eder. */
function renderOnlineCars(snap, me) {
  const list = onlineEl.carList;
  if (!list) return;
  const inRoom = snap.role === "host" || snap.role === "client";
  if (!inRoom) { list.innerHTML = ""; return; }
  const currentId = me?.carId || CARS_CATALOG[currentCarIdx]?.id || null;
  const currentCar = CARS_CATALOG.find((c) => c.id === currentId);
  if (onlineEl.carCurrent) {
    onlineEl.carCurrent.textContent = (currentCar?.name || "SEÇİLMEDİ").toUpperCase();
  }
  // Aynı listeyi her karede yeniden kurmamak için imza karşılaştırması
  const sig = `${currentId}|${CARS_CATALOG.length}|${wallet ? wallet.owned.size : 0}|${snap.core?.phase}`;
  if (list.dataset.sig === sig) return;
  list.dataset.sig = sig;
  list.innerHTML = "";
  const raceLocked = snap.core?.phase === "racing" || snap.core?.phase === "countdown";
  for (const car of CARS_CATALOG) {
    const owned = !wallet || wallet.owns(car.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "online-car-btn" + (car.id === currentId ? " on" : "") + (owned ? "" : " locked");
    btn.dataset.carId = car.id;
    btn.disabled = raceLocked || !owned;
    btn.innerHTML =
      `<span class="ocb-name">${escapeHtml(car.name.replace(/^(Nissan|Toyota|Mazda|BMW|Mitsubishi|Honda|Porsche|Subaru|Tofaş|Ford)\s+/, ""))}</span>` +
      `<span class="ocb-meta">${owned ? escapeHtml(car.stats?.power || "") : "KİLİTLİ"}</span>`;
    btn.title = owned ? car.name : `${car.name} — garajdan satın al`;
    btn.addEventListener("click", () => selectOnlineCar(car.id));
    list.appendChild(btn);
  }
}

/** Lobide araç değiştir: ağa bildir + aracı yükle (yarış başlamadıysa). */
async function selectOnlineCar(carId) {
  const o = ensureOnline();
  if (!o.isOnline) return;
  if (o.core.phase === "racing" || o.core.phase === "countdown") {
    showCallout("YARIŞ SIRASINDA ARAÇ DEĞİŞTİRİLEMEZ", "#ef4444");
    return;
  }
  const idx = CARS_CATALOG.findIndex((c) => c.id === carId);
  if (idx < 0) return;
  if (wallet && !wallet.owns(carId)) {
    showCallout("BU ARAÇ KİLİTLİ — GARAJDAN AL", "#ef4444");
    return;
  }
  o.setLocalCar(carId);
  if (idx !== currentCarIdx) {
    try { await selectCarByIndex(idx, { silent: true }); } catch {}
  }
  showCallout(`🚗 ARACIN: ${CARS_CATALOG[idx].name}`, "#22d3ee");
}

// ===========================================================================
// TAKIL MODU (CRUISE) + SOHBET
// ===========================================================================
let cruiseUiOpen = false;
let cruiseSolo = false;   // yarış yok, tek başına serbest sürüş

function openCruiseModal() {
  ensureOnline();
  cruiseUiOpen = true;
  cruiseEl.modal?.classList.remove("hidden");
  mainMenuEl?.classList.add("hidden");
  document.body.classList.remove("menu-open");
  renderCruise();
}

function closeCruiseModal() {
  cruiseUiOpen = false;
  cruiseEl.modal?.classList.add("hidden");
}

function exitCruise() {
  closeCruiseModal();
  const inRoom = online && online.isOnline;
  if (inRoom || cruiseSolo) startGameWithMode(platformMode);
  else openMainMenu();
}

/** Takıl katmanını duruma göre boyar. */
function renderCruise() {
  // HUD sohbetindeki "bağlı" noktası
  if (hudChatEl.dot) {
    const connected = !!(online && online.isOnline);
    hudChatEl.dot.classList.toggle("on", connected);
    hudChatEl.dot.title = connected ? "Sohbet bağlı" : "Tek başına";
  }
  if (!cruiseEl.status) return;
  const o = online;
  const inRoom = !!(o && o.isOnline);
  const where = inRoom ? "Buluşmadasın" : cruiseSolo ? "Tek başına takılıyorsun" : "Takılma yerine hoş geldin";

  cruiseEl.status.textContent = inRoom ? `Buluşma: ${o.roomCode}` : where;
  cruiseEl.hint.textContent = inRoom
    ? "Serbest sürüş açık — arabayla gezin, sohbet et. Yarış/geri sayım yok."
    : cruiseSolo
      ? "Pistte serbestsin. Buluşma açıp arkadaşlarını çağırabilirsin."
      : "Yarış yok, baskı yok. Arabayla gezin, sohbet et.";
  if (cruiseEl.dot) cruiseEl.dot.className = "online-dot " + (inRoom ? "on" : cruiseSolo ? "wait" : "");
  if (cruiseEl.roomChip && cruiseEl.roomCode) {
    cruiseEl.roomChip.classList.toggle("hidden", !inRoom);
    cruiseEl.roomCode.textContent = inRoom ? o.roomCode : "—";
  }
  if (cruiseEl.btnLeave) cruiseEl.btnLeave.classList.toggle("hidden", !(inRoom || cruiseSolo));
  if (cruiseEl.btnSolo) cruiseEl.btnSolo.disabled = inRoom || cruiseSolo;

  // Oyuncu listesi
  if (cruiseEl.players) {
    cruiseEl.players.innerHTML = "";
    const list = inRoom ? o.core.list : [];
    if (!list.length) {
      const li = document.createElement("li");
      li.innerHTML = '<span class="pl-rank">•</span><span class="pl-name">Henüz kimse yok</span>';
      cruiseEl.players.appendChild(li);
    } else {
      for (const p of list) {
        const li = document.createElement("li");
        if (p.id === onlinePlayerId) li.className = "me";
        const car = CARS_CATALOG.find((c) => c.id === p.carId);
        li.innerHTML =
          `<span class="pl-rank">${p.isHost ? "👑" : "•"}</span>` +
          `<span class="pl-name">${escapeHtml(p.name || "Sürücü")}</span>` +
          (car ? `<span class="pl-tag wait">${escapeHtml(car.name.split(" ")[0])}</span>` : "") +
          (p.isHost ? '<span class="pl-tag host">ODA</span>' : "");
        cruiseEl.players.appendChild(li);
      }
    }
  }
}

/** Uzak oyuncunun aracının üstünde kısa süre korna işareti gösterir. */
const hornBubbles = new Map();
function showHornBubble(entry, name) {
  if (!entry) return;
  let bubble = hornBubbles.get(entry);
  if (!bubble) {
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ color: 0xfde047, transparent: true, opacity: 0.95, depthTest: false })
    );
    sprite.scale.set(0.9, 0.9, 1);
    entry.wrapper.add(sprite);
    bubble = { sprite, until: 0 };
    hornBubbles.set(entry, bubble);
  }
  bubble.until = performance.now() + 900;
  if (name) showCallout(`📣 ${name}: DÜT DÜT!`, "#fde047");
}

/** Korna baloncuklarını söndürür. */
function updateHornBubbles() {
  const now = performance.now();
  for (const [entry, bubble] of hornBubbles) {
    if (!entry.wrapper.parent) { hornBubbles.delete(entry); continue; }
    const alive = now < bubble.until;
    bubble.sprite.visible = alive;
  }
}

/** Sohbete satır ekler (kendi mesajların mor, sistem gri). */
function appendChatLine(entry) {
  if (!cruiseEl.chatLog) return;
  const li = document.createElement("li");
  if (entry.mine) li.className = "chat-me";
  const t = new Date(entry.at || Date.now());
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  li.innerHTML =
    `<span class="chat-name">${escapeHtml(entry.mine ? "SEN" : entry.name || "Sürücü")}</span>` +
    escapeHtml(entry.text) +
    `<span class="chat-time">${hh}:${mm}</span>`;
  cruiseEl.chatLog.appendChild(li);
  // Otomatik kaydır
  cruiseEl.chatLog.scrollTop = cruiseEl.chatLog.scrollHeight;

  // HUD sohbeti (haritanın yanı) — her zaman görünür
  appendHudChatLine(entry);

  // Menüdeysen yeni mesajı kaçırma
  if (!cruiseUiOpen && !cruiseSolo) showCallout(`💬 ${entry.name || "Sürücü"}: ${String(entry.text).slice(0, 40)}`, "#a855f7");
}

// --- HUD SOHBETİ (haritanın yanında) -------------------------------------
/** Sohbet satırını hem HUD'a hem (varsa) TAKIL modalına ekler. */
function appendHudChatLine(entry) {
  if (!hudChatEl.log) return;
  const li = document.createElement("li");
  if (entry.mine) li.className = "chat-me";
  const t = new Date(entry.at || Date.now());
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  li.innerHTML =
    `<span class="chat-name">${escapeHtml(entry.mine ? "SEN" : entry.name || "Sürücü")}</span>` +
    escapeHtml(entry.text) +
    `<span class="chat-time">${hh}:${mm}</span>`;
  hudChatEl.log.appendChild(li);
  // Bellek: en fazla 60 satır tut
  while (hudChatEl.log.children.length > 60) hudChatEl.log.removeChild(hudChatEl.log.firstChild);
  hudChatEl.log.scrollTop = hudChatEl.log.scrollHeight;

  // Panel kapalıyken gelen mesajlar için rozet
  if (!hudChatOpen && !entry.mine) {
    hudChatUnread++;
    if (hudChatEl.badge) {
      hudChatEl.badge.textContent = String(hudChatUnread);
      hudChatEl.badge.classList.remove("hidden");
    }
  }
}

/** Chat panelini açar/kapatır. */
function setHudChatOpen(open, { focus = false } = {}) {
  hudChatOpen = !!open;
  hudChatEl.root?.classList.toggle("minimized", !hudChatOpen);
  if (hudChatOpen) {
    hudChatUnread = 0;
    hudChatEl.badge?.classList.add("hidden");
    if (hudChatEl.min) hudChatEl.min.textContent = "–";
    if (focus) hudChatEl.input?.focus();
  } else {
    if (hudChatEl.min) hudChatEl.min.textContent = "+";
    hudChatEl.input?.blur();
  }
}

/** HUD sohbetinden mesaj gönderir (ağ varsa yayınlar, yoksa yerel yankı). */
function sendHudChat() {
  const text = (hudChatEl.input?.value || "").trim();
  if (!text) return;
  hudChatEl.input.value = "";

  const o = online && online.isOnline ? online : null;
  if (o) {
    const ok = o.sendChat(text);
    if (!ok) appendHudChatLine({ mine: false, name: "SİSTEM", text: "Mesaj gönderilemedi." });
    return;
  }
  // Ağ yok: tek başına sohbet (npc yok, sadece kendi satırın görünür)
  appendHudChatLine({ mine: true, name: onlinePlayerName(), text, at: Date.now() });
  appendHudChatLine({ mine: false, name: "SİSTEM", text: "Tek başına takılıyorsun — TAKIL moduna girip arkadaşını çağır.", at: Date.now() });
}

function wireHudChat() {
  if (!hudChatEl.root) return;
  hudChatEl.head?.addEventListener("click", (e) => {
    if (e.target === hudChatEl.min) return;
    setHudChatOpen(!hudChatOpen);
  });
  hudChatEl.head?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setHudChatOpen(!hudChatOpen); }
  });
  hudChatEl.min?.addEventListener("click", (e) => {
    e.stopPropagation();
    setHudChatOpen(!hudChatOpen);
  });
  hudChatEl.send?.addEventListener("click", () => sendHudChat());
  hudChatEl.input?.addEventListener("keydown", (e) => {
    // Sürerken Enter ile gönder; Escape ile kapat
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); sendHudChat(); }
    if (e.key === "Escape") { e.preventDefault(); setHudChatOpen(false); }
  });
  hudChatEl.input?.addEventListener("focus", () => {
    hudChatEl.root.classList.add("typing");
    // Sohbete yazarken araç gaz vermesin: tuşları bırak
    clearInputs();
  });
  hudChatEl.input?.addEventListener("blur", () => hudChatEl.root.classList.remove("typing"));
  // Hızlı mesaj düğmeleri
  hudChatEl.quick.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (hudChatEl.input) hudChatEl.input.value = btn.dataset.quick || "";
      sendHudChat();
    });
  });
}

// T tuşu: sohbeti aç ve yazmaya odaklan
window.addEventListener("keydown", (e) => {
  const isT = e.code === "KeyT" || e.key === "t" || e.key === "T";
  if (!isT) return;
  const tag = e.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (mainMenuOpen || garageOpen || shopOpen) return;
  e.preventDefault();
  setHudChatOpen(true, { focus: true });
});

function sendChatFromInput() {
  const o = ensureOnline();
  const text = (cruiseEl.chatInput?.value || "").trim();
  if (!text) return;
  const ok = o.sendChat(text);
  if (ok && cruiseEl.chatInput) cruiseEl.chatInput.value = "";
  if (!ok) showCallout("MESAJ GÖNDERİLEMEDİ", "#ef4444");
}

function startCruiseSolo() {
  cruiseSolo = true;
  if (online) online.leave();
  closeCruiseModal();
  startGameWithMode(platformMode);
  showCallout("🅿️ TAKIL MODU — SERBEST SÜRÜŞ", "#a855f7");
  renderCruise();
}

/** Saat göstergesini her yarım saniyede bir tazele. */
function updateClockUI() {
  if (!clockEl.time) return;
  clockEl.time.textContent = dayClockText || clockLabelFor(dayPhase);
  const seg = daySegmentFor(dayPhase);
  if (clockEl.seg) clockEl.seg.textContent = seg;
  if (clockEl.icon) {
    clockEl.icon.textContent = seg === "GECE" ? "🌙" : seg === "GÜNDÜZ" ? "☀️" : seg === "ŞAFAK" ? "🌅" : "🌇";
  }
  if (clockEl.toggle) {
    clockEl.toggle.textContent = dayCycleOn ? "⏸" : "▶";
    clockEl.toggle.title = dayCycleOn ? "Gündüz/gece döngüsünü duraklat" : "Döngüyü sürdür";
  }
}

function showOnlineResults(ranking) {
  if (!onlineEl.results) return;
  onlineEl.resultsList.innerHTML = "";
  ranking.forEach((p, i) => {
    const car = CARS_CATALOG.find((c) => c.id === p.carId);
    const li = document.createElement("li");
    if (p.id === onlinePlayerId) li.className = "me";
    li.innerHTML =
      `<span class="r">${medalFor(i + 1)}</span>` +
      `<span class="n">${escapeHtml(p.name)}<br><span class="c">${car ? escapeHtml(car.name) : ""} · EN İYİ SERİ x${p.bestCombo || 0}</span></span>` +
      `<span class="s">${(p.score || 0).toLocaleString("tr-TR")}</span>`;
    onlineEl.resultsList.appendChild(li);
  });
  onlineEl.resultsTitle.textContent = ranking[0]?.id === onlinePlayerId ? "🏆 KAZANDIN!" : "SONUÇLAR";
  onlineEl.results.classList.remove("hidden");
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// --- Lobi aç/kapat ---------------------------------------------------------
function openOnlineModal() {
  ensureOnline();
  onlineLobbyOpen = true;
  onlineEl.modal?.classList.remove("hidden");
  if (onlineEl.name && !onlineEl.name.value) onlineEl.name.value = onlinePlayerName();
  if (onlineEl.code) onlineEl.code.value = "";
  mainMenuEl?.classList.add("hidden");
  document.body.classList.remove("menu-open");
  renderOnline(online.getSnapshotSafe ? online.getSnapshotSafe() : online.core.snapshot());
  onlineEl.name?.focus();
}

function closeOnlineModal() {
  onlineLobbyOpen = false;
  onlineEl.modal?.classList.add("hidden");
}

/** Lobi kapatılınca: odada kalıyorsak oyuna dön, değilsek menü */
function exitOnlineLobby() {
  closeOnlineModal();
  const inRoom = online && online.role !== "offline";
  if (inRoom) {
    startGameWithMode(platformMode);
    showCallout("🌐 ONLINE ODADASIN — YARIŞI BEKLE", "#22d3ee");
  } else {
    openMainMenu();
  }
}

// --- Butonlar --------------------------------------------------------------
onlineEl.menuBtn?.addEventListener("click", () => openOnlineModal());
onlineEl.close?.addEventListener("click", () => exitOnlineLobby());
onlineEl.btnLeave?.addEventListener("click", () => {
  online?.leave();
  closeOnlineModal();
  onlineEl.results?.classList.add("hidden");
  onlineEl.raceHud?.classList.add("hidden");
  onlineEl.countdown?.classList.add("hidden");
  openMainMenu();
});
onlineEl.resultsClose?.addEventListener("click", () => {
  onlineEl.results?.classList.add("hidden");
  openOnlineModal();
});

onlineEl.name?.addEventListener("change", () => {
  const v = (onlineEl.name.value || "").trim().slice(0, 16);
  if (v) try { localStorage.setItem(onlineNameKey, v); } catch {}
});

// --- TAKIL modu butonları ---
cruiseEl.menuBtn?.addEventListener("click", () => openCruiseModal());
cruiseEl.close?.addEventListener("click", () => exitCruise());
cruiseEl.btnSolo?.addEventListener("click", () => startCruiseSolo());
cruiseEl.btnHost?.addEventListener("click", async () => {
  const o = ensureOnline();
  cruiseEl.btnHost.disabled = true;
  try {
    await o.startCruise();
  } finally { cruiseEl.btnHost.disabled = false; }
  renderCruise();
  if (o.isOnline) {
    startGameWithMode(platformMode);
    showCallout(`🅿️ BULUŞMA ${o.roomCode} — KODU PAYLAŞ`, "#a855f7");
  }
});
cruiseEl.btnJoin?.addEventListener("click", async () => {
  const o = ensureOnline();
  const code = (cruiseEl.code?.value || "").trim().toUpperCase();
  if (code.length < 4) { showCallout("BULUŞMA KODU EN AZ 4 KARAKTER", "#ef4444"); return; }
  cruiseEl.btnJoin.disabled = true;
  try {
    const ok = await o.joinCruise(code);
    renderCruise();
    if (ok) {
      startGameWithMode(platformMode);
      showCallout(`🅿️ BULUŞMAYA KATILDIN: ${code}`, "#a855f7");
    } else {
      showCallout(o.hint || "BULUŞMAYA KATILINAMADI", "#ef4444");
    }
  } finally { cruiseEl.btnJoin.disabled = false; }
});
cruiseEl.btnLeave?.addEventListener("click", () => {
  online?.leave();
  cruiseSolo = false;
  renderCruise();
  openMainMenu();
});
cruiseEl.btnSend?.addEventListener("click", () => sendChatFromInput());
cruiseEl.chatInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); sendChatFromInput(); }
});
cruiseEl.btnClear?.addEventListener("click", () => {
  if (online) online.chat.length = 0;
  if (cruiseEl.chatLog) cruiseEl.chatLog.innerHTML = '<li class="chat-sys">Sohbet temizlendi.</li>';
});

// --- Saat / gündüz-gece ---
clockEl.toggle?.addEventListener("click", () => {
  dayCycleOn = !dayCycleOn;
  updateClockUI();
  showCallout(dayCycleOn ? "☀️ GÜNDÜZ/GECE DÖNGÜSÜ AÇIK" : "⏸ GÜNDÜZ/GECE DURAKLATILDI", "#fbbf24");
});

onlineEl.btnHost?.addEventListener("click", async () => {
  const o = ensureOnline();
  onlineEl.btnHost.disabled = true;
  try { await o.hostRoom(); } finally { onlineEl.btnHost.disabled = false; }
});

onlineEl.btnQuick?.addEventListener("click", async () => {
  const o = ensureOnline();
  onlineEl.btnQuick.disabled = true;
  startGameWithMode(platformMode); // aramada pist görünsün
  try { await o.quickMatch(); } finally { onlineEl.btnQuick.disabled = false; }
  if (o.isOnline) {
    closeOnlineModal();
    showCallout("🎲 EŞLEŞME TAMAM — ODADASIN", "#22d3ee");
  }
});

onlineEl.btnJoin?.addEventListener("click", async () => {
  const o = ensureOnline();
  const code = (onlineEl.code.value || "").trim().toUpperCase();
  if (code.length < 4) {
    showCallout("ODA KODU EN AZ 4 KARAKTER", "#ef4444");
    return;
  }
  onlineEl.btnJoin.disabled = true;
  try {
    const ok = await o.joinRoom(code);
    if (ok) {
      closeOnlineModal();
      startGameWithMode(platformMode);
      showCallout(`✅ ODAYA KATILDIN: ${code}`, "#22c55e");
    }
  } finally { onlineEl.btnJoin.disabled = false; }
});

onlineEl.btnCancelSearch?.addEventListener("click", () => {
  online?.cancelSearch();
  showCallout("ARAMA İPTAL EDİLDİ", "#94a3b8");
});

onlineEl.btnReady?.addEventListener("click", () => {
  const o = ensureOnline();
  const me = o.core.players.get(onlinePlayerId);
  const next = !me?.ready;
  o.setReady(next);
  if (next) showCallout("✓ HAZIR — ODA SAHİBİNİ BEKLE", "#22c55e");
});

onlineEl.btnStart?.addEventListener("click", () => {
  online?.forceStart();
});

const sound = new SoundEngine();

let uiClockAccum = 0;

/** Kare başına JS/çizim süresi ölçümü (telemetri — oyun mantığını etkilemez). */
const perf = {
  frames: 0,
  sum: 0,
  max: 0,
  window: [],
  sample(ms) {
    this.frames++;
    this.sum += ms;
    if (ms > this.max) this.max = ms;
    this.window.push(ms);
    if (this.window.length > 240) this.window.shift();
  },
  report() {
    const w = this.window;
    if (!w.length) return { frames: 0, avg: 0, p95: 0, max: 0, fps: 0 };
    const sorted = [...w].sort((a, b) => a - b);
    const avg = w.reduce((a, b) => a + b, 0) / w.length;
    return {
      frames: this.frames,
      avg: Number(avg.toFixed(2)),
      p95: Number(sorted[Math.floor(sorted.length * 0.95)].toFixed(2)),
      max: Number(this.max.toFixed(1)),
      fps: avg > 0 ? Number((1000 / avg).toFixed(0)) : 0,
      drawCalls: renderer.info?.render?.calls ?? 0,
      triangles: renderer.info?.render?.triangles ?? 0,
    };
  },
  reset() { this.frames = 0; this.sum = 0; this.max = 0; this.window.length = 0; },
};

/**
 * OTOMATİK KALİTE — "kasma" şikayetine karşı güvenlik ağı.
 *
 * FPS 2 saniye boyunca 40'ın altında kalırsa kalite kademeli düşer:
 *   1. kademe: piksel oranı 1'e iner (fragment yükü ~2-4× azalır)
 *   2. kademe: gölgeler kapanır (ikinci çizim geçişi tamamen biter)
 *   3. kademe: chunk yarıçapları daralır (çizilen mesh sayısı azalır)
 * FPS 55'in üzerine çıkarsa hiçbir şey geri açılmaz (titreme olmasın);
 * sayfa yenilenince tam kaliteye döner. Ayarlar menüden de görülebilir.
 */
const autoQuality = {
  level: 0,
  cooldown: 0,
  lowFrames: 0,
  highFrames: 0,
  enabled: true,
  label: "TAM KALİTE",
  step() {
    this.level++;
    if (this.level === 1) {
      renderer.setPixelRatio(1);
      this.label = "PERFORMANS (piksel 1x)";
      showCallout("⚡ KALİTE DÜŞÜRÜLDÜ: PİKSEL 1X", "#fbbf24");
    } else if (this.level === 2) {
      renderer.shadowMap.enabled = false;
      sunLight.castShadow = false;
      this.label = "PERFORMANS (gölge kapalı)";
      showCallout("⚡ KALİTE DÜŞÜRÜLDÜ: GÖLGE KAPALI", "#fbbf24");
    } else if (this.level === 3) {
      chunks.cullRadius = 110;
      chunks.lodRadius = 65;
      for (const c of chunks.chunks.values()) c.dirty = true;
      this.label = "PERFORMANS (dar görüş)";
      showCallout("⚡ KALİTE DÜŞÜRÜLDÜ: DAR GÖRÜŞ", "#fbbf24");
    } else {
      this.enabled = false; // dibi gördük
    }
    this.cooldown = 4; // kademeler arası en az 4 sn
  },
  tick(dt, frameMs) {
    if (!this.enabled || this.level >= 4) return;
    this.cooldown = Math.max(0, this.cooldown - dt);
    // Açılışta/duraklamada yanlış tetiklenmesin
    if (!loadState.assetsReady) return;
    if (frameMs > 42) this.lowFrames++;
    else if (frameMs < 20) { this.lowFrames = 0; this.highFrames++; }
    if (this.lowFrames > 45 && this.cooldown <= 0) {
      this.lowFrames = 0;
      this.step();
    }
  },
};
let trackRoot = null;
let platformMode = "pc"; // "pc" | "mobile"
let mainMenuOpen = true;
let garageOpen = false;

let currentCarIdx = 0;

let activeCarWrapper = new THREE.Group();
let activeCarBodyTilt = new THREE.Group();
activeCarWrapper.add(activeCarBodyTilt);
scene.add(activeCarWrapper);

// Contact shadow blob
const blobCanvas = document.createElement("canvas");
blobCanvas.width = 128;
blobCanvas.height = 256;
const bctx = blobCanvas.getContext("2d");
const bgrad = bctx.createRadialGradient(64, 128, 12, 64, 128, 62);
bgrad.addColorStop(0, "rgba(0,0,0,0.68)");
bgrad.addColorStop(0.7, "rgba(0,0,0,0.32)");
bgrad.addColorStop(1, "rgba(0,0,0,0)");
bctx.save();
bctx.scale(1, 1.9);
bctx.fillStyle = bgrad;
bctx.beginPath();
bctx.arc(64, 67, 58, 0, Math.PI * 2);
bctx.fill();
bctx.restore();
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(2.45, 5.15),
  new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(blobCanvas),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  })
);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.position.y = 0.03;
activeCarWrapper.add(shadowPlane);

// FARLAR: aktif aracın gövdesine bağlı (araçla birlikte döner)
const headlights = new CarHeadlights(scene);
headlights.attachTo(activeCarWrapper);
let headlightsOn = false;     // kullanıcı F ile açar/kapatır
let headlightsAuto = true;    // gece otomatik yanma (kullanıcı kapatabilir)

/**
 * ONLINE rakip araçları. Ağdan gelen konumlar (20 Hz) yumuşatılarak sahnede
 * çizilir. Model, yerel araç için yüklenmiş GLB'nin klonu (SkeletonUtils.clone
 * — GLB'lerde node hiyerarşisi/pivotlar korunur). Model henüz yüklenmemişse
 * oyuncunun kendi aracı gösterilir, arka planda doğru araç yüklenince değişir.
 */
const remoteCars = new Map();   // playerId → { wrapper, tilt, carId, target, smoothing }
const _remoteQuat = new THREE.Quaternion();
const _remoteUp = new THREE.Vector3(0, 1, 0);

/** GLB'yi sahne için klonlar (materyaller paylaşılır, geometri kopyalanmaz). */
function instanceCarModel(model) {
  const inst = cloneSkeleton(model);
  inst.traverse((obj) => {
    if (obj.isMesh) obj.castShadow = !safeGraphicMode;
  });
  return inst;
}

/** Ağdan gelen hedefe doğru yumuşatılmış rakip aracı oluşturur/günceller. */
function syncRemoteCars(states) {
  const alive = new Set();
  for (const st of states) {
    if (!st || !st.id) continue;
    alive.add(st.id);
    let entry = remoteCars.get(st.id);

    if (!entry) {
      const wrapper = new THREE.Group();
      const tilt = new THREE.Group();
      wrapper.add(tilt);
      const fallback = loadedCarCache.get(CARS_CATALOG[currentCarIdx]?.id);
      const modelId = st.car && loadedCarCache.has(st.car) ? st.car : CARS_CATALOG[currentCarIdx]?.id;
      const model = loadedCarCache.get(modelId);
      if (model) tilt.add(instanceCarModel(model));
      else if (fallback) tilt.add(instanceCarModel(fallback));
      wrapper.position.set(st.x, st.y, st.z);
      scene.add(wrapper);
      entry = {
        wrapper, tilt,
        carId: model ? modelId : null,
        modelRoot: tilt.children[0] || null,
        target: new THREE.Vector3(st.x, st.y, st.z),
        targetH: st.h || 0,
      };
      remoteCars.set(st.id, entry);
    }

    entry.target.set(st.x ?? 0, st.y ?? 0, st.z ?? 0);
    entry.targetH = st.h ?? entry.targetH;

    // Doğru araç modeli arka planda hazır olduysa değiştir
    if (st.car && st.car !== entry.carId && loadedCarCache.has(st.car)) {
      entry.carId = st.car;
      entry.tilt.clear();
      const inst = instanceCarModel(loadedCarCache.get(st.car));
      entry.tilt.add(inst);
      entry.modelRoot = inst;
      entry.bodyMat = null;
      entry.paintedHex = null;
    }

    // Rakip aracın rengi (oyuncu kendi garajında rengi değiştirdiyse)
    paintRemoteModel(entry, st.paint || null);
  }

  // Kopan oyuncuların aracını kaldır
  for (const [id, entry] of remoteCars) {
    if (alive.has(id)) continue;
    scene.remove(entry.wrapper);
    entry.tilt.clear();
    remoteCars.delete(id);
  }
}

/** Her karede: rakipleri hedefe doğru yumuşat (ağ 20 Hz, kare 60 Hz). */
function updateRemoteCars(dt) {
  for (const entry of remoteCars.values()) {
    const k = Math.min(1, dt * 12);
    entry.wrapper.position.lerp(entry.target, k);
    _remoteQuat.setFromAxisAngle(_remoteUp, entry.targetH);
    entry.wrapper.quaternion.slerp(_remoteQuat, k);
    if (entry.tilt) entry.tilt.rotation.set(0, 0, 0);
  }
}

// ---------------------------------------------------------------------------
// CHUNK SİSTEMİ — mesafe tabanlı görünürlük + LOD (kasma düzeltmesi)
// ---------------------------------------------------------------------------
const chunks = new ChunkSystem({
  size: 60,          // 60 m'lik kareler
  cullRadius: 200,   // 200 m dışı hiç çizilmez
  lodRadius: 110,    // 110 m dışı düşük detay (küçük parçalar kapalı)
  updateHz: 6,       // saniyede 6 kez konum kontrolü (kare başına değil)
});

// Lastik izi / duman tamponları da chunk sınırında temizlenir: oyuncu bir
// kareden çıkınca eski izler artık çizilmiyor, GPU'da birikmiyor.
// Temizlik arası en az 1.2 sn: uzun düzlükte saniyede 2 kare geçiliyor,
// her geçişte tüm tamponu silmek kare atlamasına yol açıyordu.
const skidBuffer = new ChunkedEffectBuffer({
  maxEntries: 900,
  minIntervalMs: 1200,
  onReset: () => {
    // Duman sprite'ları zaten ömürleriyle sönüyor; burada sadece lastik izi
    // tamponunu sıfırlıyoruz (vertex dizisi) — daha ucuz ve göze batmıyor.
    try { vfx?.clearChunkEffects({ smoke: false }); } catch {}
  },
});
chunks.onActiveChunkChange = (key) => {
  const reset = skidBuffer.sync(key, Date.now());
  if (reset) chunkStats.skips++;
  else chunkStats.skipped = skidBuffer.skipped;
};
const chunkStats = { skips: 0, assigned: 0, pinned: 0, meshes: 0, triangles: 0 };

/** Sahnedeki pist/dekor nesnelerini chunk'lara dağıtır (bir kez, boot'ta). */
function buildChunksFromTrack(trackRoot) {
  try {
    const res = chunks.buildFromScene([trackRoot], { detailSize: 6 });
    chunks.recount();
    chunkStats.assigned = res.assigned;
    chunkStats.pinned = res.pinned;
    chunkStats.meshes = chunks.stats.meshes;
    chunkStats.triangles = chunks.stats.triangles;
    // İlk LOD dağıtımını hemen uygula (menüdeyken de doğru olsun)
    chunks.update(1, physics?.x ?? 0, physics?.z ?? 0);
    return res.assigned;
  } catch (err) {
    console.warn("[HOT DRİFT] Chunk sistemi kurulamadı, tam detay devam.", err);
    return 0;
  }
}

function clearRemoteCars() {
  for (const entry of remoteCars.values()) {
    scene.remove(entry.wrapper);
    entry.tilt.clear();
  }
  remoteCars.clear();
}

let wheelRig = { steerFL: null, steerFR: null, spinFL: null, spinFR: null, spinRL: null, spinRR: null };
const carPaintMap = {};
CARS_CATALOG.forEach((c) => {
  if (c.defaultPaint) carPaintMap[c.id] = c.defaultPaint;
});
const paintTitleLabel = document.getElementById("paint-title-label");
let calloutHideTimer = 0;

const input = {
  up: false,
  down: false,
  left: false,
  right: false,
  handbrake: false,
  nitro: false,
};

function clearInputs() {
  input.up = input.down = input.left = input.right = input.handbrake = input.nitro = false;
}

// --- Platform Selection (PC vs MOBİL) ---
function applyPlatformMode(mode) {
  platformMode = mode === "mobile" ? "mobile" : "pc";
  document.body.classList.toggle("mode-mobile", platformMode === "mobile");
  document.body.classList.toggle("mode-pc", platformMode === "pc");

  if (platformMode === "mobile") {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.35));
    sunLight.castShadow = false; // Maximize 60 FPS battery/thermal smoothness on phones
    if (document.documentElement.requestFullscreen && window.innerWidth < 960) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  } else {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    sunLight.castShadow = true;
  }
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function startGameWithMode(mode) {
  sound.init();
  applyPlatformMode(mode);
  mainMenuOpen = false;
  shopOpen = false;
  garageOpen = false;
  shopModal?.classList.add("hidden");
  garageModal.classList.add("hidden");
  mainMenuEl.classList.add("hidden");
  document.body.classList.remove("menu-open");
  clearInputs();
  camInitialized = false;
  // Menüden çıkarken ilerlemeyi garantiye al (sekme kapanırsa para kaybolmasın)
  wallet?.save();
  updateMoneyUI();
  showCallout(
    mode === "mobile"
      ? "📱 MOBİL MOD AKTİF — GAZLA VE YANLA!"
      : "💻 PC MODU AKTİF — [E] İLE ARABA SEÇ!",
    mode === "mobile" ? "#00e5ff" : "#ff7a00"
  );
}

function openMainMenu() {
  mainMenuOpen = true;
  garageOpen = false;
  shopOpen = false;
  garageModal.classList.add("hidden");
  shopModal?.classList.add("hidden");
  mainMenuEl.classList.remove("hidden");
  document.body.classList.add("menu-open");
  clearInputs();
  updateMoneyUI();
}

function openShop() {
  sound.init();
  garageOpen = false;
  garageModal.classList.add("hidden");
  shopOpen = true;
  shopModal.classList.remove("hidden");
  clearInputs();
  renderShop();
  updateMoneyUI();
  shopCodeMsg.textContent = "";
  shopCodeMsg.className = "shop-code-msg";
}

function closeShop() {
  shopOpen = false;
  shopModal.classList.add("hidden");
  if (mainMenuOpen) {
    mainMenuEl.classList.remove("hidden");
    document.body.classList.add("menu-open");
    updateMoneyUI();
  }
}

/** Para göstergelerini tek yerden günceller. */
function updateMoneyUI() {
  if (!wallet) return;
  const money = wallet.money.toLocaleString("tr-TR") + " ₺";
  if (menuMoneyEl) menuMoneyEl.textContent = money;
  if (shopMoneyEl) shopMoneyEl.textContent = money;
  if (hudMoneyEl) hudMoneyEl.textContent = money;
  if (hudSessionEarnEl) {
    const sign = sessionEarned >= 0 ? "+" : "";
    hudSessionEarnEl.textContent = `${sign}${Math.round(sessionEarned).toLocaleString("tr-TR")} ₺`;
  }
  if (menuGarageCountEl) {
    menuGarageCountEl.textContent = `${wallet.owned.size}/${CARS_CATALOG.length} ARAÇ`;
  }
}

/** Para biriktirme: drift puanı → ₺ (puan kadar para). */
function bankDriftMoney(dt) {
  if (!physics || !wallet) return;
  if (physics.totalScore > lastBankedScore) {
    const gained = physics.totalScore - lastBankedScore;
    lastBankedScore = physics.totalScore;
    wallet.money += Math.round(gained);
    sessionEarned += gained;
    updateMoneyUI();
    // Diske yazmayı seyrekleştir (her karede yazmak mobilde takılma yapar)
    moneySaveAccum += gained;
    if (moneySaveAccum >= 5000) {
      moneySaveAccum = 0;
      wallet.save();
    }
  } else if (physics.totalScore < lastBankedScore) {
    // Araç değişimi / respawn sonrası puan sıfırlanabilir
    lastBankedScore = physics.totalScore;
  }
}

// --- Mağaza ---
function renderShop() {
  if (!shopCarsEl || !wallet) return;
  shopCarsEl.innerHTML = "";
  const sorted = [...CARS_CATALOG].sort((a, b) => (a.price ?? 0) - (b.price ?? 0));

  for (const car of sorted) {
    const owned = wallet.owns(car.id);
    // GLB'si henüz olmayan (Sketchfab) araçlar dürüstçe işaretlenir
    const badge = car.sketchfab
      ? '<span class="shop-badge-source">🎨 SKETCHFAB</span>'
      : "";
    const active = wallet.activeCarId === car.id;
    const price = car.price ?? 0;
    const affordable = wallet.canAfford(price);

    const card = document.createElement("div");
    card.className = `shop-car${owned ? " owned" : ""}${active ? " active" : ""}`;
    card.innerHTML = `
      <div class="shop-car-top">
        <span class="shop-tier">${car.tier || "🎨"}</span>
        ${owned ? '<span class="shop-badge-owned">✓ GARAJINDA</span>' : ""}
        ${badge}
      </div>
      <h3>${car.name}</h3>
      <div class="shop-sub">${car.subtitle || ""}</div>
      <div class="shop-specs">
        <span>⚡ ${car.stats?.power ?? "-"}</span>
        <span>🏁 ${car.stats?.topSpeedLabel ?? "-"}</span>
      </div>
      <div class="shop-price-row">
        <span class="shop-price${price === 0 ? " free" : ""}">${
          price === 0 ? "HEDİYE" : price.toLocaleString("tr-TR") + " ₺"
        }</span>
        ${
          owned
            ? active
              ? '<button class="shop-buy select" type="button" disabled>SÜRÜLÜYOR</button>'
              : '<button class="shop-buy select" type="button" data-select="1">SEÇ</button>'
            : `<button class="shop-buy${affordable ? "" : " insufficient"}" type="button" data-buy="1">${
                affordable ? "SATIN AL" : "PARA YETMİYOR"
              }</button>`
        }
      </div>
    `;

    const buyBtn = card.querySelector("[data-buy]");
    if (buyBtn) {
      buyBtn.addEventListener("click", async () => {
        const res = wallet.buy(car.id, price);
        if (!res.ok) {
          if (res.reason === "Yetersiz para") {
            const need = (res.missing || 0).toLocaleString("tr-TR");
            flashCodeMsg(`❌ ${car.name} için ${need} ₺ daha lazım. Drift atarak kazanabilirsin!`, false);
          } else {
            flashCodeMsg(`❌ ${res.reason}`, false);
          }
          return;
        }
        flashCodeMsg(`✅ ${car.name} satın alındı! İyi driftler.`, true);
        await selectCarByIndex(CARS_CATALOG.findIndex((c) => c.id === car.id));
        renderShop();
        updateMoneyUI();
      });
    }

    const selectBtn = card.querySelector("[data-select]");
    if (selectBtn) {
      selectBtn.addEventListener("click", async () => {
        wallet.selectCar(car.id);
        await selectCarByIndex(CARS_CATALOG.findIndex((c) => c.id === car.id));
        renderShop();
        updateMoneyUI();
        flashCodeMsg(`✅ ${car.name} seçildi. Piste çıkabilirsin!`, true);
      });
    }

    shopCarsEl.appendChild(card);
  }
}

let codeMsgTimer = null;
function flashCodeMsg(text, ok) {
  if (!shopCodeMsg) return;
  shopCodeMsg.textContent = text;
  shopCodeMsg.className = `shop-code-msg ${ok ? "ok" : "err"}`;
  clearTimeout(codeMsgTimer);
  codeMsgTimer = setTimeout(() => {
    shopCodeMsg.textContent = "";
    shopCodeMsg.className = "shop-code-msg";
  }, 5200);
}

function redeemShopCode() {
  if (!wallet) return;
  const raw = shopCodeInput?.value || "";
  const res = wallet.redeemCode(raw);
  if (!res.ok) {
    flashCodeMsg(`❌ ${res.reason}`, false);
    return;
  }
  flashCodeMsg(
    `🎉 ${res.money.toLocaleString("tr-TR")} ₺ hesabına eklendi! (${res.label})`,
    true
  );
  if (shopCodeInput) shopCodeInput.value = "";
  updateMoneyUI();
  renderShop();
  showCallout(`🎉 KOD KULLANILDI: +${res.money.toLocaleString("tr-TR")} ₺`, "#22c55e");
}

// --- Garage UI ---
function buildGarageUI() {
  garageCardsEl.innerHTML = "";
  CARS_CATALOG.forEach((car, idx) => {
    const owned = wallet ? wallet.owns(car.id) : true;
    const price = car.price ?? 0;
    const card = document.createElement("div");
    card.className = `car-card ${idx === currentCarIdx ? "selected" : ""}${owned ? "" : " locked"}`;
    card.style.setProperty("--card-accent", car.accent);
    card.innerHTML = `
      <div class="car-card-top">
        <span class="car-badge" style="background:${car.accent}33;border:1px solid ${car.accent}88;color:#fff">${car.badge}</span>
        <span class="car-key-num pc-only-inline"><kbd>${car.keyNum}</kbd></span>
      </div>
      ${
        owned
          ? ""
          : `<div class="car-lock" style="color:#fbbf24">🔒 ${
              price === 0 ? "HEDİYE" : price.toLocaleString("tr-TR") + " ₺"
            } — MAĞAZADAN AL</div>`
      }
      <h3>${car.name}</h3>
      <div class="car-subtitle">${car.subtitle}</div>
      <p class="car-desc">${car.description}</p>
      <div class="car-specs-mini">
        <span>⚡ ${car.stats.power}</span>
        <span>🏁 ${car.stats.topSpeedLabel}</span>
      </div>
      <div class="stat-bars">
        <div class="stat-row">
          <span>Kolay Drift</span>
          <div class="stat-bar-bg"><div class="stat-bar-fill" style="width:${car.stats.driftEase}%"></div></div>
        </div>
        <div class="stat-row">
          <span>Drift Açısı</span>
          <div class="stat-bar-bg"><div class="stat-bar-fill" style="width:${car.stats.angleScore}%"></div></div>
        </div>
        <div class="stat-row">
          <span>Hız &amp; Güç</span>
          <div class="stat-bar-bg"><div class="stat-bar-fill" style="width:${car.stats.speedScore}%"></div></div>
        </div>
      </div>
    `;
    card.addEventListener("click", () => {
      sound.init();
      selectCarByIndex(idx);
    });
    garageCardsEl.appendChild(card);
  });

  updateGarageHighlight();
}

function updateGarageHighlight() {
  const cards = garageCardsEl.querySelectorAll(".car-card");
  cards.forEach((c, i) => c.classList.toggle("selected", i === currentCarIdx));

  // RENK SEÇİCİ: artık HER araçta açık. Gövde malzemesi modelin kendisinden
  // bulunur (bkz. game/CarPaint.js); katalogdaki ad yalnızca ipucudur.
  const activeCar = CARS_CATALOG[currentCarIdx];
  const presets = paintPresetsFor(activeCar);
  paintRowEl.classList.remove("hidden");
  if (paintTitleLabel) paintTitleLabel.textContent = `🎨 ${activeCar.name} Rengi:`;

  const curHex = carPaintMap[activeCar.id] || defaultPaintFor(activeCar);
  paintSwatchesEl.innerHTML = "";

  // "Orijinal" düğmesi: modelin fabrika rengine döner
  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = `swatch-btn reset ${!curHex ? "active" : ""}`;
  resetBtn.textContent = "↺";
  resetBtn.title = "Orijinal renk";
  resetBtn.addEventListener("click", () => {
    delete carPaintMap[activeCar.id];
    paintCarModel(activeCar, null);
    updateGarageHighlight();
    showCallout("🎨 ORİJİNAL RENK", "#94a3b8");
  });
  paintSwatchesEl.appendChild(resetBtn);

  presets.forEach((sw) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `swatch-btn ${curHex && sw.hex.toLowerCase() === curHex.toLowerCase() ? "active" : ""}`;
    b.style.background = sw.hex;
    b.title = sw.name;
    b.addEventListener("click", () => {
      carPaintMap[activeCar.id] = sw.hex;
      paintCarModel(activeCar, sw.hex);
      updateGarageHighlight();
      showCallout(`🎨 ${sw.name.toUpperCase()}`, sw.hex);
    });
    paintSwatchesEl.appendChild(b);
  });

  // Canlı önizleme için serbest renk seçici (istediğin tonu seç)
  const custom = document.createElement("input");
  custom.type = "color";
  custom.className = "paint-custom";
  custom.value = curHex || "#ffffff";
  custom.title = "İstediğin rengi seç";
  custom.addEventListener("input", () => {
    carPaintMap[activeCar.id] = custom.value;
    paintCarModel(activeCar, custom.value);
  });
  custom.addEventListener("change", () => updateGarageHighlight());
  paintSwatchesEl.appendChild(custom);
}

/** Aracın yüklü modeline rengi uygular (sahnedeki aktif araba dahil). */
function paintCarModel(car, hex) {
  const model = loadedCarCache.get(car.id);
  if (!model) return;
  const body = findBodyMaterial(model, car.paintableMaterial);
  if (!body) return;
  applyPaint(model, body.name, hex);
  // Aynı araç sahnedeyse (aktif araç) değişiklik anında görünsün
  if (CARS_CATALOG[currentCarIdx]?.id === car.id) {
    model.traverse((o) => { if (o.isMesh) o.material && (o.material.needsUpdate = true); });
  }
}

/** Rengi ağ üzerinden yayınlamak için aktif aracın rengi. */
function currentPaintHex() {
  const car = CARS_CATALOG[currentCarIdx];
  if (!car) return null;
  return carPaintMap[car.id] || null;
}

/** Uzaktaki araç modeline rengi uygular (ağdan gelen carPaint). */
function paintRemoteModel(entry, hex) {
  if (!entry || !entry.modelRoot) return;
  if (entry.paintedHex === hex) return;
  entry.paintedHex = hex;
  const car = CARS_CATALOG.find((c) => c.id === entry.carId);
  if (hex) applyPaint(entry.modelRoot, entry.bodyMat || (entry.bodyMat = findBodyMaterial(entry.modelRoot, car?.paintableMaterial)?.name), hex);
  else applyPaint(entry.modelRoot, entry.bodyMat, null);
}

/** (Geriye dönük ad) Rengi doğrudan malaşmeye uygular. */
function applyPaintToModel(rootObj, matName, hexStr) {
  applyPaint(rootObj, matName, hexStr);
}

function openGarage() {
  // Ana menüden "ARABA" butonuyla da açılabilir; menü arkada bekler.
  garageOpen = true;
  shopOpen = false;
  shopModal?.classList.add("hidden");
  garageModal.classList.remove("hidden");
  clearInputs();
  updateGarageHighlight();
  return;
}

function closeGarage() {
  garageOpen = false;
  garageModal.classList.add("hidden");
  if (mainMenuOpen) {
    mainMenuEl.classList.remove("hidden");
    document.body.classList.add("menu-open");
    updateMoneyUI();
  }
}

// --- GLB Parsing from Memory (sağlam / robust) ---
// Not: Eski tarayıcılarda `createImageBitmap` yoksa veya bir texture çözümü
// takılırsa GLTFLoader'ın sözü (promise) hiç çözülmüyor ve oyun sonsuza kadar
// yükleme ekranında kalıyordu. Burada:
//   1. her parse işlemi zaman aşımına bağlı,
//   2. süre aşımında dokuları atlayan "güvenli mod" ile tekrar denenir,
//   3. ikinci deneme de olmazsa düz renkli yedek model üretilir.
const GLB_PARSE_TIMEOUT_MS = 22000;

function makeSafeTextureLoader() {
  // Kalıcı: sağlam modda ImageBitmap yerine klasik TextureLoader kullan.
  // (Palet/grayscale PNG'ler ve mimeType uyuşmazlıkları burada sorun çıkarmaz.)
  const original = gltfLoader.textureLoader;
  if (!original || original.isTextureLoader) return;
  const fallback = new THREE.TextureLoader();
  fallback.setCrossOrigin(gltfLoader.crossOrigin);
  gltfLoader.textureLoader = fallback;
}

function parseGlbOnce(ab) {
  return new Promise((resolve, reject) => {
    try {
      gltfLoader.parse(ab, "", resolve, reject);
    } catch (err) {
      reject(err);
    }
  });
}

function withGlbTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`GLB zaman aşımı: ${label} (${ms / 1000}s)`));
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/** Basit ama her zaman çalışan yedek araç gövdesi (texture/GLB sorunları için). */
/** Son çare: hiçbir şey yüklenemezse bile oyunu oynanabilir tut. */
function buildFallbackTrackScene() {
  const group = new THREE.Group();
  group.name = "FallbackTrack";
  const asphalt = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.95 });
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.8 });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(320, 48), asphalt);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  ground.receiveShadow = true;
  group.add(ground);
  for (let i = 0; i < 24; i++) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.02, 6), lineMat);
    stripe.position.set(0, 0.01, -110 + i * 9.4);
    group.add(stripe);
  }
  return group;
}

async function parseGlbBuffer(ab, label = "glb") {
  try {
    return await withGlbTimeout(parseGlbOnce(ab), GLB_PARSE_TIMEOUT_MS, label);
  } catch (firstErr) {
    console.warn(`[HOT DRİFT] ${label} ilk denemede çözülemedi, güvenli mod deneniyor.`, firstErr);
    safeGraphicMode = true;
    makeSafeTextureLoader();
    try {
      return await withGlbTimeout(parseGlbOnce(ab), GLB_PARSE_TIMEOUT_MS, `${label} (güvenli mod)`);
    } catch (secondErr) {
      console.error(`[HOT DRİFT] ${label} güvenli modda da çözülemedi.`, secondErr);
      throw secondErr;
    }
  }
}

function prepareCarModel(model) {
  model.traverse((obj) => {
    if (obj.isMesh) {
      obj.castShadow = !safeGraphicMode;
      obj.receiveShadow = true;
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          m.envMapIntensity = safeGraphicMode ? 0.75 : 1.15;
        });
      }
    }
  });
  return model;
}

/**
 * Araç modelini yükler. Hiçbir koşulda fırlatmaz: GLB bozuksa / texture
 * çözülemezse düz renkli yedek gövde ile devam eder, oyun kilitlenmez.
 */
/**
 * cars_meta.json'dan tekerlek pivotlarını üretir. GLB'si olmayan (prosedürel
 * gövdeyle çizilen) araçlarda duman/lastik izi doğru yerde çıksın diye.
 */
function wheelsMetaFor(carItem) {
  const existing = carsMeta?.[carItem.id]?.wheels;
  if (existing) return existing;
  return proceduralWheels(carItem);
}

async function loadCarModel(carItem) {
  if (loadedCarCache.has(carItem.id)) {
    return loadedCarCache.get(carItem.id);
  }
  let model;
  if (carItem.procedural) {
    // GLB'si olmayan araç: doğrudan prosedürel gövde (ağ isteği yok, anında hazır)
    model = prepareCarModel(buildFallbackCarModel(carItem));
  } else {
    try {
      const ab = await loadAsset(assetName(carItem.file));
      const gltf = await parseGlbBuffer(ab, carItem.file);
      model = prepareCarModel(gltf.scene);
    } catch (err) {
      console.error(`[HOT DRİFT] ${carItem.name} yüklenemedi, yedek gövde kullanılıyor.`, err);
      model = prepareCarModel(buildFallbackCarModel(carItem));
    }
  }
  if (carPaintMap[carItem.id]) {
    const body = findBodyMaterial(model, carItem.paintableMaterial);
    if (body) applyPaint(model, body.name, carPaintMap[carItem.id]);
  }
  loadedCarCache.set(carItem.id, model);
  return model;
}

/**
 * Aracı seçer. Sahip olunmayan araç seçilmek istendiğinde satın alma
 * yönlendirmesi yapar (oyun asla "kilitli araçla" devam etmez).
 */
async function selectCarByIndex(idx, { silent = false } = {}) {
  const nextIdx = ((idx % CARS_CATALOG.length) + CARS_CATALOG.length) % CARS_CATALOG.length;
  const nextCar = CARS_CATALOG[nextIdx];

  if (wallet && !wallet.owns(nextCar.id)) {
    if (!silent) {
      const price = (nextCar.price ?? 0).toLocaleString("tr-TR");
      showCallout(`🔒 ${nextCar.name} KİLİTLİ — MAĞAZA: ${price} ₺`, "#fbbf24");
      openShop();
    }
    return false;
  }

  currentCarIdx = nextIdx;
  const carItem = CARS_CATALOG[currentCarIdx];
  if (wallet) {
    wallet.selectCar(carItem.id);
    updateMoneyUI();
  }
  hudCarName.textContent = carItem.name;
  menuCarNameEl.textContent = carItem.name;
  updateGarageHighlight();

  if (physics) physics.setCarSpec(carItem);
  sound.setEngineType(carItem.engineType);
  if (vfx) vfx.resetSkidHistory();

  const model = await loadCarModel(carItem);
  if (CARS_CATALOG[currentCarIdx].id !== carItem.id) return;

  activeCarBodyTilt.clear();
  activeCarBodyTilt.add(model);

  wheelRig = {
    steerFL: model.getObjectByName("Steer_FL"),
    steerFR: model.getObjectByName("Steer_FR"),
    spinFL: model.getObjectByName("Spin_FL"),
    spinFR: model.getObjectByName("Spin_FR"),
    spinRL: model.getObjectByName("Spin_RL"),
    spinRR: model.getObjectByName("Spin_RR"),
  };

  if (!mainMenuOpen && !silent) {
    showCallout(`ARAÇ SEÇİLDİ: ${carItem.name.toUpperCase()}`, carItem.accent);
  }
  return true;
}

/** Menüdeki "Değiştir (E)" — yalnızca sahip olunan araçlar arasında döner. */
function cycleOwnedCar(direction = 1) {
  if (!wallet) return;
  const ownedIdx = CARS_CATALOG.map((c, i) => (wallet.owns(c.id) ? i : -1)).filter((i) => i >= 0);
  if (!ownedIdx.length) return;
  const pos = ownedIdx.indexOf(currentCarIdx);
  const nextPos = (pos + direction + ownedIdx.length) % ownedIdx.length;
  selectCarByIndex(ownedIdx[nextPos]);
}

/**
 * Ana menü açıldıktan sonra kalan araçları arka planda sırayla yükler.
 * Kullanıcı menüde/garajda takılmadan 10 aracın tamamı hazır olur; ilk turda
 * vitrin aracı zaten yüklü olduğu için oyun anında oynanabilir.
 */
async function preloadRemainingCarsSequentially() {
  if (loadState.backgroundLoaded) return;
  for (let i = 0; i < CARS_CATALOG.length; i++) {
    if (loadedCarCache.has(CARS_CATALOG[i].id) || CARS_CATALOG[i].procedural) continue;
    await yieldToPaint(60);
    try {
      await loadCarModel(CARS_CATALOG[i]);
    } catch {
      // Arka plan ön yükleme hatası: ilgili araç seçildiğinde yedek gövde devreye girer
    }
  }
  loadState.backgroundLoaded = true;
}

function showCallout(text, color = "#38bdf8") {
  driftCallout.textContent = text;
  driftCallout.style.color = color;
  driftCallout.style.opacity = "1";
  driftCallout.style.transform = "scale(1.06)";
  setTimeout(() => {
    driftCallout.style.transform = "scale(1)";
  }, 120);
  calloutHideTimer = 2.1;
}

// --- Minimap ---
let minimapBounds = { minX: -60, maxX: 400, minZ: -260, maxZ: 120 };
function initMinimapBounds(pts) {
  if (!pts || !pts.length) return;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0], z = pts[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const pad = 22;
  minimapBounds = { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
}

/** Minimap'te gösterilecek diğer oyuncular (çizimle aynı kaynak). */
function minimapPlayers() {
  const out = [];
  if (!online || !online.isOnline) return out;
  const players = online.core?.players || new Map();
  for (const [id, entry] of remoteCars) {
    const p = entry.wrapper.position;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    out.push({ id, name: players.get?.(id)?.name || "Sürücü", x: p.x, z: p.z, carId: entry.carId });
  }
  return out;
}

function drawMinimap() {
  if (!trackMeta || !physics || mainMenuOpen) return;
  const w = minimapCanvas.width;
  const h = minimapCanvas.height;
  minimapCtx.clearRect(0, 0, w, h);

  const { minX, maxX, minZ, maxZ } = minimapBounds;
  const s = Math.min((w - 20) / (maxX - minX), (h - 20) / (maxZ - minZ));
  const ox = (w - (maxX - minX) * s) * 0.5;
  const oz = (h - (maxZ - minZ) * s) * 0.5;

  const toMapX = (x) => ox + (x - minX) * s;
  const toMapY = (z) => oz + (z - minZ) * s;

  const pts = trackMeta.roadMinimapPoints;
  minimapCtx.fillStyle = "rgba(148, 163, 184, 0.55)";
  for (let i = 0; i < pts.length; i++) {
    minimapCtx.fillRect(toMapX(pts[i][0]) - 1.4, toMapY(pts[i][1]) - 1.4, 2.8, 2.8);
  }

  minimapCtx.fillStyle = "#22c55e";
  minimapCtx.beginPath();
  minimapCtx.arc(toMapX(trackMeta.spawn.x), toMapY(trackMeta.spawn.z), 3.5, 0, Math.PI * 2);
  minimapCtx.fill();

  // DİĞER OYUNCULAR: haritada birbirimizi görelim
  if (online && online.isOnline) {
    const players = online.core?.players || new Map();
    let shown = 0;
    for (const [id, entry] of remoteCars) {
      const p = entry.wrapper.position;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
      const mx = toMapX(p.x);
      const my = toMapY(p.z);
      // Harita sınırları dışındaysa gösterme
      if (mx < 2 || mx > w - 2 || my < 2 || my > h - 2) continue;
      const name = players.get?.(id)?.name || "Sürücü";
      minimapCtx.beginPath();
      minimapCtx.arc(mx, my, 3.6, 0, Math.PI * 2);
      minimapCtx.fillStyle = "#a855f7";
      minimapCtx.shadowColor = "#a855f7";
      minimapCtx.shadowBlur = 6;
      minimapCtx.fill();
      // İsim kısaltması (ilk 3 harf)
      minimapCtx.shadowBlur = 0;
      minimapCtx.font = "bold 7px system-ui, sans-serif";
      minimapCtx.fillStyle = "rgba(240,240,255,0.9)";
      minimapCtx.fillText(String(name).slice(0, 3).toUpperCase(), mx + 4.5, my + 2.5);
      shown++;
    }
    if (shown > 0) {
      minimapCtx.shadowBlur = 0;
      minimapCtx.font = "bold 8px system-ui, sans-serif";
      minimapCtx.fillStyle = "rgba(168,85,247,0.95)";
      minimapCtx.fillText(`● ${shown} OYUNCU`, 6, 12);
    }
  }

  const px = toMapX(physics.x);
  const py = toMapY(physics.z);
  const ang = Math.atan2(Math.cos(physics.heading), Math.sin(physics.heading));

  minimapCtx.save();
  minimapCtx.translate(px, py);
  minimapCtx.rotate(ang);
  minimapCtx.fillStyle = physics.isDrifting ? "#ff2a54" : "#00e5ff";
  minimapCtx.shadowColor = physics.isDrifting ? "#ff2a54" : "#00e5ff";
  minimapCtx.shadowBlur = 8;
  minimapCtx.beginPath();
  minimapCtx.moveTo(7.5, 0);
  minimapCtx.lineTo(-5.5, -4.6);
  minimapCtx.lineTo(-3.2, 0);
  minimapCtx.lineTo(-5.5, 4.6);
  minimapCtx.closePath();
  minimapCtx.fill();
  minimapCtx.restore();
}

// --- Controls (PC Keyboard + Mobile Multi-Touch & Slide Steering) ---
function setupControls() {
  // Önerilen platform + ARABA OYNA butonunun hangi modda başlatacağı
  const playModeHint = document.getElementById("play-mode-hint");
  const isTouchDevice = window.matchMedia?.("(pointer: coarse)")?.matches;
  applyPlatformMode(isTouchDevice ? "mobile" : "pc");
  const syncModeUI = () => {
    btnChoosePc.classList.toggle("recommended", platformMode === "pc");
    btnChooseMobile.classList.toggle("recommended", platformMode === "mobile");
    if (playModeHint) {
      playModeHint.textContent =
        platformMode === "mobile"
          ? "MOBİL modda başlar · dokunmatik pedallar"
          : "PC modda başlar · WASD ile yanla";
    }
  };
  syncModeUI();

  // Mod çipleri yalnızca modu seçer; oyunu başlatmaz (OYUN butonu başlatır)
  btnChoosePc.addEventListener("click", () => {
    sound.init();
    applyPlatformMode("pc");
    syncModeUI();
  });
  btnChooseMobile.addEventListener("click", () => {
    sound.init();
    applyPlatformMode("mobile");
    syncModeUI();
  });

  // ARABA → garaj (menü açık kalır, kapatınca menüye döner)
  btnGarageMenu?.addEventListener("click", () => {
    sound.init();
    openGarage();
  });

  btnMenuCycleCar.addEventListener("click", () => {
    sound.init();
    cycleOwnedCar(1);
  });

  menuSpawnSelect.addEventListener("change", () => {
    const idx = Number(menuSpawnSelect.value) || 0;
    spawnSelect.value = String(idx);
    teleportToPreset(idx, false);
  });

  btnOpenMenu.addEventListener("click", () => openMainMenu());

  // Harita yanındaki sohbet paneli + far/korna düğmeleri
  wireHudChat();

  // Mağaza & ana menü butonları
  btnOpenShop?.addEventListener("click", () => {
    sound.init();
    if (shopOpen) closeShop();
    else openShop();
  });
  btnOpenShop2?.addEventListener("click", () => openShop());
  btnCloseShop?.addEventListener("click", () => closeShop());
  btnPlayGame?.addEventListener("click", () => {
    sound.init();
    startGameWithMode(platformMode);
  });

  btnRedeemCode?.addEventListener("click", () => redeemShopCode());
  shopCodeInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      redeemShopCode();
    }
  });
  shopCodeInput?.addEventListener("input", () => {
    shopCodeInput.value = shopCodeInput.value.toUpperCase();
  });

  window.addEventListener("keydown", (ev) => {
    if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "SELECT")) {
      if (ev.code === "Escape") {
        ev.target.blur();
        closeShop();
      }
      return;
    }

    sound.init();
    const code = ev.code;

    if (shopOpen) {
      if (code === "Escape" || code === "KeyM") closeShop();
      return;
    }

    if (garageOpen) {
      if (code === "Escape" || code === "KeyE") closeGarage();
      return;
    }

    // Ana menüde: E garaj, M mağaza, Enter seçili modda başlat
    if (mainMenuOpen) {
      if (code === "KeyE" && !ev.repeat) {
        ev.preventDefault();
        openGarage();
      } else if (code === "KeyM" && !ev.repeat) {
        openShop();
      } else if (code === "Enter" && !ev.repeat) {
        startGameWithMode(platformMode);
      } else if (code === "ArrowRight" || code === "KeyD") {
        ev.preventDefault();
        cycleOwnedCar(1);
      } else if (code === "ArrowLeft" || code === "KeyA") {
        ev.preventDefault();
        cycleOwnedCar(-1);
      }
      return;
    }

    // [M] TUŞU: Mağaza
    if (code === "KeyM" && !ev.repeat) {
      ev.preventDefault();
      openShop();
      return;
    }

    // [E] TUŞU: Garajı aç / kapat
    if (code === "KeyE" && !ev.repeat) {
      ev.preventDefault();
      openGarage();
      return;
    }

    if (code === "Digit1" && !ev.repeat) { selectCarByIndex(0); return; }
    if (code === "Digit2" && !ev.repeat) { selectCarByIndex(1); return; }
    if (code === "Digit3" && !ev.repeat) { selectCarByIndex(2); return; }
    if (code === "Digit4" && !ev.repeat) { selectCarByIndex(3); return; }
    if (code === "Digit5" && !ev.repeat) { selectCarByIndex(4); return; }
    if (code === "Digit6" && !ev.repeat) { selectCarByIndex(5); return; }
    if (code === "Digit7" && !ev.repeat) { selectCarByIndex(6); return; }
    if (code === "Digit8" && !ev.repeat) { selectCarByIndex(7); return; }
    if (code === "Digit9" && !ev.repeat) { selectCarByIndex(8); return; }
    if (code === "Digit0" && !ev.repeat) { selectCarByIndex(9); return; }

    if (code === "Escape" && !ev.repeat) {
      openMainMenu();
      return;
    }

    if (code === "KeyW" || code === "ArrowUp") input.up = true;
    if (code === "KeyS" || code === "ArrowDown") input.down = true;
    if (code === "KeyA" || code === "ArrowLeft") input.left = true;
    if (code === "KeyD" || code === "ArrowRight") input.right = true;
    if (code === "Space") {
      ev.preventDefault();
      input.handbrake = true;
    }
    if (code === "ShiftLeft" || code === "ShiftRight") input.nitro = true;

    if (code === "KeyQ" && !ev.repeat) toggleDriftAssist();
    if (code === "KeyC" && !ev.repeat) cycleCameraMode();
    if (code === "KeyR" && !ev.repeat) respawnOnRoad();
    if (code === "KeyV" && !ev.repeat) toggleMute();
    // F: farlar · H: korna (basılı tutuldukça çalar)
    if (code === "KeyF" && !ev.repeat) toggleHeadlights();
    if (code === "KeyH") { ev.preventDefault(); hornStart(); }
  });

  window.addEventListener("keyup", (ev) => {
    const code = ev.code;
    if (code === "KeyW" || code === "ArrowUp") input.up = false;
    if (code === "KeyS" || code === "ArrowDown") input.down = false;
    if (code === "KeyA" || code === "ArrowLeft") input.left = false;
    if (code === "KeyD" || code === "ArrowRight") input.right = false;
    if (code === "Space") input.handbrake = false;
    if (code === "ShiftLeft" || code === "ShiftRight") input.nitro = false;
    if (code === "KeyH") hornStop();
  });
  // Pencere odağı kaybolursa korna takılı kalmasın
  window.addEventListener("blur", () => hornStop());

  // FAR düğmesi
  document.getElementById("btn-headlights")?.addEventListener("click", () => {
    sound.init();
    toggleHeadlights();
  });

  // KORNA düğmesi: basılı tut (mobil uyumlu)
  const hornBtn = document.getElementById("btn-horn");
  if (hornBtn) {
    const press = (e) => { e.preventDefault(); sound.init(); hornStart(); };
    const release = (e) => { e.preventDefault(); hornStop(); };
    hornBtn.addEventListener("pointerdown", press);
    hornBtn.addEventListener("pointerup", release);
    hornBtn.addEventListener("pointercancel", release);
    hornBtn.addEventListener("pointerleave", release);
  }

  btnOpenGarage.addEventListener("click", () => {
    sound.init();
    if (garageOpen) closeGarage();
    else openGarage();
  });
  btnCloseGarage.addEventListener("click", () => {
    sound.init();
    closeGarage();
  });
  btnAssistToggle.addEventListener("click", () => {
    sound.init();
    toggleDriftAssist();
  });
  btnCamera.addEventListener("click", () => cycleCameraMode());
  btnRespawn.addEventListener("click", () => respawnOnRoad());
  btnMute.addEventListener("click", () => {
    sound.init();
    toggleMute();
  });

  spawnSelect.addEventListener("change", () => {
    const idx = Number(spawnSelect.value) || 0;
    menuSpawnSelect.value = String(idx);
    teleportToPreset(idx, true);
    spawnSelect.blur();
  });

  // Mobile Multi-Touch Pedals & Slide-Steering Pad
  const steerPad = document.getElementById("steer-pad");
  const leftBtn = document.getElementById("touch-left-btn");
  const rightBtn = document.getElementById("touch-right-btn");
  let steerPointerId = null;

  function updateSteerFromPointer(clientX) {
    const rect = steerPad.getBoundingClientRect();
    const midX = rect.left + rect.width * 0.5;
    input.left = clientX < midX;
    input.right = clientX >= midX;
    leftBtn.classList.toggle("pressed", input.left);
    rightBtn.classList.toggle("pressed", input.right);
  }

  steerPad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    sound.init();
    steerPointerId = e.pointerId;
    steerPad.setPointerCapture?.(e.pointerId);
    updateSteerFromPointer(e.clientX);
  });
  steerPad.addEventListener("pointermove", (e) => {
    if (e.pointerId === steerPointerId) {
      updateSteerFromPointer(e.clientX);
    }
  });
  const endSteer = (e) => {
    if (e.pointerId === steerPointerId) {
      steerPointerId = null;
      input.left = false;
      input.right = false;
      leftBtn.classList.remove("pressed");
      rightBtn.classList.remove("pressed");
    }
  };
  steerPad.addEventListener("pointerup", endSteer);
  steerPad.addEventListener("pointercancel", endSteer);

  document.querySelectorAll(".touch-right .touch-btn").forEach((btn) => {
    const ctrl = btn.dataset.ctrl;
    const setVal = (v) => {
      sound.init();
      input[ctrl] = v;
      btn.classList.toggle("pressed", v);
    };
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      btn.setPointerCapture?.(e.pointerId);
      setVal(true);
    });
    btn.addEventListener("pointerup", () => setVal(false));
    btn.addEventListener("pointercancel", () => setVal(false));
  });

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

function teleportToPreset(idx, showMsg = true) {
  const preset = trackMeta?.presets?.[idx] || trackMeta?.spawn;
  if (preset && physics) {
    physics.respawn(preset);
    vfx?.resetSkidHistory();
    camInitialized = false;
    if (showMsg) showCallout(`BÖLGE: ${preset.name.toUpperCase()}`, "#22c55e");
  }
}

function toggleDriftAssist() {
  if (!physics) return;
  physics.easyDriftAssist = !physics.easyDriftAssist;
  btnAssistToggle.classList.toggle("active", physics.easyDriftAssist);
  assistLabel.textContent = physics.easyDriftAssist ? "KOLAY DRİFT: AÇIK" : "PRO DRİFT MODU";
  showCallout(
    physics.easyDriftAssist ? "KOLAY DRİFT ASİSTANI AÇILDI" : "PRO DRİFT MODU AKTİF",
    physics.easyDriftAssist ? "#22c55e" : "#f59e0b"
  );
}

function cycleCameraMode() {
  cameraModeIdx = (cameraModeIdx + 1) % CAMERA_MODES.length;
  cameraLabel.textContent = CAMERA_MODES[cameraModeIdx].name;
  showCallout(`KAMERA: ${CAMERA_MODES[cameraModeIdx].name}`, "#38bdf8");
}

function respawnOnRoad() {
  if (!physics || !collider) return;
  const pt = collider.findNearestRespawn(physics.x, physics.z, physics.heading);
  physics.respawn(pt);
  vfx?.resetSkidHistory();
  showCallout("YOLA SIFIRLANDI", "#94a3b8");
}

function toggleMute() {
  const muted = sound.toggleMute();
  muteLabel.textContent = muted ? "SES: KAPALI" : "SES: AÇIK";
}

// --- FARLAR ---------------------------------------------------------------
/** Farları açar/kapatır. Gece otomatik açık başlar. */
function toggleHeadlights() {
  headlightsOn = !headlightsOn;
  // Kullanıcı elle kapattıysa otomatik yanmayı da durdur
  headlightsAuto = headlightsOn;
  const label = document.getElementById("headlight-label");
  if (label) label.textContent = headlightsOn ? "FARLAR: AÇIK" : "FARLAR: KAPALI";
  const btn = document.getElementById("btn-headlights");
  if (btn) btn.classList.toggle("active", headlightsOn);
  showCallout(headlightsOn ? "💡 FARLAR AÇIK" : "🌙 FARLAR KAPALI", headlightsOn ? "#fde047" : "#64748b");
}

/** Her karede farları konumlandırır (sahnenin ışığına göre otomatik). */
function updateHeadlights(dt) {
  if (!headlights) return;
  const nightFactor = nightFactorFromSun(sunLight.intensity);
  // Otomatik: hava karardığında farlar kendiliğinden yanar
  if (headlightsAuto && !headlightsOn && nightFactor > 0.62) {
    headlightsOn = true;
    const label = document.getElementById("headlight-label");
    if (label) label.textContent = "FARLAR: AÇIK";
    document.getElementById("btn-headlights")?.classList.add("active");
  }
  headlights.update({ on: headlightsOn, nightFactor, dt });
}

// --- KORNA ----------------------------------------------------------------
let hornHeld = false;
let remoteHornCount = 0;   // kaç uzaktan korna duyuldu (test/telemetri)
/** Korna basılı tutuldukça çalar; ağ üzerinden diğer oyunculara yayınlanır. */
function hornStart() {
  if (hornHeld) return;
  hornHeld = true;
  sound.init();
  // Ses motoru kapalı olabilir (tarayıcı hâlâ kullanıcı hareketi bekliyor ya da
  // sekme sessiz). Korna ağdan HER DURUMDA gönderilir: karşı taraf duysun.
  sound.hornStart(0.16);
  document.getElementById("btn-horn")?.classList.add("active");
  if (online && online.isOnline) online.sendHorn();
}

function hornStop() {
  if (!hornHeld) return;
  hornHeld = false;
  sound.hornStop();
  document.getElementById("btn-horn")?.classList.remove("active");
}

// --- Camera & Car Rig ---
const _upVec = new THREE.Vector3(0, 1, 0);
const _groundNormVec = new THREE.Vector3(0, 1, 0);
const _slopeQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();

function updateCarTransformAndCamera(dt) {
  activeCarWrapper.position.set(physics.x, physics.y, physics.z);

  _groundNormVec.set(physics.groundNormal.x, physics.groundNormal.y, physics.groundNormal.z).normalize();
  _slopeQuat.setFromUnitVectors(_upVec, _groundNormVec);
  _yawQuat.setFromAxisAngle(_upVec, physics.heading);
  activeCarWrapper.quaternion.copy(_slopeQuat).multiply(_yawQuat);

  activeCarBodyTilt.rotation.set(physics.bodyPitch, 0, physics.bodyRoll);
  activeCarWrapper.updateMatrixWorld(true);

  if (wheelRig.steerFL) wheelRig.steerFL.rotation.y = physics.frontSteer;
  if (wheelRig.steerFR) wheelRig.steerFR.rotation.y = physics.frontSteer;
  if (wheelRig.spinFL) wheelRig.spinFL.rotation.x = physics.wheelSpin;
  if (wheelRig.spinFR) wheelRig.spinFR.rotation.x = physics.wheelSpin;
  if (wheelRig.spinRL) wheelRig.spinRL.rotation.x = physics.wheelSpin;
  if (wheelRig.spinRR) wheelRig.spinRR.rotation.x = physics.wheelSpin;

  if (sunLight.castShadow) {
    sunLight.position.set(physics.x + 60, physics.y + 95, physics.z - 45);
    sunLight.target.position.set(physics.x, physics.y, physics.z);
    sunLight.target.updateMatrixWorld();
  }

  // Cinematic 3D orbit camera when Main Menu OR Garage is open
  if (mainMenuOpen || garageOpen) {
    showcaseOrbitAngle += dt * 0.38;
    const camR = mainMenuOpen ? 5.8 : 5.3;
    const gx = physics.x + Math.sin(physics.heading + showcaseOrbitAngle) * camR;
    const gz = physics.z + Math.cos(physics.heading + showcaseOrbitAngle) * camR;
    const gy = physics.y + (mainMenuOpen ? 1.75 : 1.55);
    camPosSmooth.lerp(new THREE.Vector3(gx, gy, gz), Math.min(1, dt * 6));
    camTargetSmooth.lerp(new THREE.Vector3(physics.x, physics.y + 0.55, physics.z), Math.min(1, dt * 8));
    camera.position.copy(camPosSmooth);
    camera.lookAt(camTargetSmooth);
    camera.fov += (52 - camera.fov) * Math.min(1, dt * 6);
    camera.updateProjectionMatrix();
    return;
  }

  const mode = CAMERA_MODES[cameraModeIdx];
  const fwdX = Math.sin(physics.heading);
  const fwdZ = Math.cos(physics.heading);

  if (mode.hood) {
    camera.position.set(physics.x + fwdX * 0.35, physics.y + 1.18, physics.z + fwdZ * 0.35);
    camera.lookAt(physics.x + fwdX * 22, physics.y + 1.05, physics.z + fwdZ * 22);
    camera.fov = 66;
    camera.updateProjectionMatrix();
    return;
  }

  const blendAngle =
    physics.speed > 4.0
      ? physics.heading - physics.slipAngle * mode.driftSwing
      : physics.heading;
  const backX = -Math.sin(blendAngle);
  const backZ = -Math.cos(blendAngle);

  const speedPullback = Math.min(1.1, physics.speed * 0.016) + (physics.nitroActive ? 0.45 : 0);
  const desiredPos = new THREE.Vector3(
    physics.x + backX * (mode.dist + speedPullback),
    physics.y + mode.height,
    physics.z + backZ * (mode.dist + speedPullback)
  );
  const desiredTarget = new THREE.Vector3(
    physics.x + Math.sin(blendAngle) * mode.lookAhead,
    physics.y + 0.85,
    physics.z + Math.cos(blendAngle) * mode.lookAhead
  );

  if (!camInitialized) {
    camPosSmooth.copy(desiredPos);
    camTargetSmooth.copy(desiredTarget);
    camInitialized = true;
  } else {
    camPosSmooth.lerp(desiredPos, Math.min(1, dt * 8.5));
    camTargetSmooth.lerp(desiredTarget, Math.min(1, dt * 11.0));
  }

  camera.position.copy(camPosSmooth);
  camera.lookAt(camTargetSmooth);

  const targetFov = 58 + Math.min(13, physics.speed * 0.19) + (physics.nitroActive ? 5 : 0);
  if (Math.abs(camera.fov - targetFov) > 0.05) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 6.0);
    camera.updateProjectionMatrix();
  }
}

function updateHUD(dt) {
  const speedKmh = Math.round(physics.speed * 3.6);
  hudSpeed.textContent = speedKmh;
  hudGear.textContent =
    physics.speed > 1.5 &&
    physics.vx * Math.sin(physics.heading) + physics.vz * Math.cos(physics.heading) < -0.8
      ? "R"
      : String(physics.gear);
  hudRpmText.textContent = `${Math.round(physics.rpm)} RPM`;

  const rpmRatio = Math.min(1, Math.max(0, (physics.rpm - 800) / 7200));
  rpmFgArc.setAttribute("stroke-dasharray", `${(rpmRatio * 330).toFixed(1)} 465`);
  rpmFgArc.style.stroke =
    rpmRatio > 0.84 ? "#ff2a54" : physics.isDrifting ? "#fbbf24" : "#00e5ff";

  nitroFill.style.width = `${Math.round(physics.nitro * 100)}%`;

  if (!mainMenuOpen && (physics.currentDriftScore >= 15 || physics.isDrifting)) {
    driftActiveBox.classList.remove("hidden");
    driftAngleBadge.textContent = `${Math.round(physics.driftAngleDeg)}° AÇI`;
    driftMultBadge.textContent = `x${physics.multiplier}`;
    driftLivePoints.textContent = Math.round(physics.currentDriftScore).toLocaleString("tr-TR");
    const timerPct = physics.isDrifting ? 100 : Math.max(0, (physics.comboTimer / 1.45) * 100);
    comboTimerFill.style.width = `${timerPct}%`;
  } else {
    driftActiveBox.classList.add("hidden");
  }

  if (physics.bannerEvent && !mainMenuOpen) {
    showCallout(physics.bannerEvent.text, physics.bannerEvent.color);
  }

  if (calloutHideTimer > 0) {
    calloutHideTimer -= dt;
    if (calloutHideTimer <= 0) driftCallout.style.opacity = "0";
  }

  hudTotalScore.textContent = physics.totalScore.toLocaleString("tr-TR");
  hudBestCombo.textContent = physics.bestCombo.toLocaleString("tr-TR");
}

// --- Bootstrapping ---
// Hedef: yükleme ekranı ASLA takılı kalmasın.
//   • Ana menü için sadece pist + vitrindeki araç gerekir (hızlı yol).
//   • Diğer 9 araç ana menü açıldıktan sonra arka planda yüklenir.
//   • Her adım zaman aşımına ve yedek plana sahiptir.
//   • Sağlam mod: gölgeler/kaplama kalitesi düşer, oyun her hâlükârda açılır.
const ALL_CAR_FILES = CARS_CATALOG.filter((car) => !car.procedural).map((car) => assetName(car.file));
const STARTUP_CAR_FILES = ["nissan_r34_brian.glb"];
const TRACK_FILES = ["track.glb", "track_meta.json", "cars_meta.json", "track_physics.bin"];

const loadState = {
  booting: false,
  assetsReady: false,
  backgroundLoaded: false,
  safeMode: false,
};

function showLoadingHint(text) {
  loadingHintShown = true;
  loadingHintEl?.classList.remove("hidden");
  if (loadingHintTextEl) loadingHintTextEl.textContent = text;
}

async function bootApplication({ safeMode = false } = {}) {
  if (loadState.booting) return;
  loadState.booting = true;
  bootSucceeded = false;
  if (safeMode) {
    safeGraphicMode = true;
    loadState.safeMode = true;
    makeSafeTextureLoader();
  }
  loadingScreen?.classList.remove("fade-out");

  try {
    setLoading(0.1, "Yükleme ekranı hazır. Pist ve araç verileri okunuyor...");
    await yieldToPaint();

    // 1) Gömülü varlık etiketlerinin DOM'a akmasını bekle (canlı ilerleme)
    if (isEmbeddedBuild()) {
      setLoading(0.14, "3D varlıklar hazırlanıyor...");
      await waitForEmbeddedTags([...TRACK_FILES, ...STARTUP_CAR_FILES], {
        onProgress: (ratio, present, total) => {
          setLoading(0.14 + ratio * 0.2, `3D varlıklar hazırlanıyor... (${present}/${total})`);
        },
        timeoutMs: 20000,
      });
    }

    // 2) Pist verileri + fizik
    setLoading(0.36, "Cougar Circuit pist verisi çözülüyor...");
    const [trackMetaRes, carsMetaRes, physBuf] = await Promise.all([
      loadJsonAsset("track_meta.json"),
      loadJsonAsset("cars_meta.json"),
      loadBinaryAsset("track_physics.bin"),
    ]);
    trackMeta = trackMetaRes;
    carsMeta = carsMetaRes;
    initMinimapBounds(trackMeta.roadMinimapPoints);

    collider = new TrackCollider(physBuf, trackMeta);
    physics = new DriftPhysics(collider, trackMeta.spawn);
    vfx = new DriftVFX(scene);
    // 3) Pist 3D modeli
    setLoading(0.48, "Cougar Circuit 3D Drift Pisti açılıyor...");
    await yieldToPaint();
    try {
      const trackAb = await loadAsset("track.glb");
      setLoading(0.62, "Pist dokuları işleniyor...");
      await yieldToPaint();
      const trackGltf = await parseGlbBuffer(trackAb, "track.glb");
      trackGltf.scene.traverse((obj) => {
        if (obj.isMesh) {
          obj.receiveShadow = true;
          if (!safeGraphicMode && obj.geometry.attributes.position.count < 8000) {
            obj.castShadow = true;
          }
        }
      });
      scene.add(trackGltf.scene);
      trackRoot = trackGltf.scene;
      // CHUNK: pist meshlerini karelere böl (LOD + mesafe culling)
      buildChunksFromTrack(trackRoot);
    } catch (trackErr) {
      console.error("[HOT DRİFT] Pist modeli yüklenemedi, basit pist kullanılıyor.", trackErr);
      showLoadingHint("Pist modeli yüklenemedi — basit pist ile devam ediliyor.");
      scene.add(buildFallbackTrackScene());
    }

    // 4) Vitrin aracı (ana menü için gerekli tek araç) — sahip olunan araç yüklenir
    wallet = new Wallet({
      allCarIds: CARS_CATALOG.map((c) => c.id),
      freeCarIds: [STARTER_CAR_ID],
    });
    wallet.onChange(() => {
      updateMoneyUI();
      buildGarageUI();
    });
    const startIdx = Math.max(0, CARS_CATALOG.findIndex((c) => c.id === wallet.activeCarId));
    setLoading(
      0.8,
      `${CARS_CATALOG[startIdx].name} sahneye alınıyor...`
    );
    await yieldToPaint();
    buildGarageUI();
    updateMoneyUI();
    try {
      await selectCarByIndex(startIdx, { silent: true });
      if (wallet.activeCarId !== CARS_CATALOG[currentCarIdx].id) {
        wallet.selectCar(CARS_CATALOG[currentCarIdx].id);
      }
    } catch (carErr) {
      console.error("[HOT DRİFT] Vitrin aracı yüklenemedi, yedek gövde.", carErr);
      const fallback = prepareCarModel(buildFallbackCarModel(CARS_CATALOG[startIdx]));
      activeCarBodyTilt.add(fallback);
      wheelRig = {
        steerFL: fallback.getObjectByName("Steer_FL"),
        steerFR: fallback.getObjectByName("Steer_FR"),
        spinFL: fallback.getObjectByName("Spin_FL"),
        spinFR: fallback.getObjectByName("Spin_FR"),
        spinRL: fallback.getObjectByName("Spin_RL"),
        spinRR: fallback.getObjectByName("Spin_RR"),
      };
    }
    physics.respawn(trackMeta.spawn);

    camPosSmooth.set(physics.x + 4.5, physics.y + 1.75, physics.z + 3.5);
    camTargetSmooth.set(physics.x, physics.y + 0.55, physics.z);

    // 5) Kontroller + ana menü
    setLoading(0.94, "Kontroller ve ana menü hazırlanıyor...");
    await yieldToPaint();
    setupControls();

    mainMenuEl.classList.remove("hidden");
    document.body.classList.add("menu-open");
    setLoading(1, "HOT DRİFT Hazır!");
    loadState.assetsReady = true;
    bootSucceeded = true;
    setTimeout(() => loadingScreen.classList.add("fade-out"), 200);

    window.__HOT_DRIFT__ = {
      physics,
      online: () => online,
      remoteCarIds: () => [...remoteCars.keys()],
      cruise: () => ({ solo: cruiseSolo, open: cruiseUiOpen, chat: online ? online.chat.length : 0 }),
      chunkReport: () => ({
        ...chunks.report(),
        assigned: chunkStats.assigned || 0,
        pinned: chunkStats.pinned || 0,
        resets: chunkStats.skips,
        trackMeshVisible: trackRoot ? trackRoot.children.filter((c) => c.isMesh && c.visible).length : 0,
      }),
      /** HARİTA SAĞLIĞI: pistteki her noktadan pist görünür mü? (regresyon testi) */
      mapHealthAt: (points) => {
        const out = [];
        for (const [x, z] of points) {
          chunks.update(999, x, z);
          out.push({ x, z, visible: chunks.stats.visible, culled: chunks.stats.culled, activeKey: chunks.activeKey });
        }
        // gerçek konuma geri dön
        chunks.update(999, physics?.x ?? 0, physics?.z ?? 0);
        return out;
      },
      perfReport: () => perf.report(),
      qualityReport: () => ({ level: autoQuality.level, label: autoQuality.label, pixelRatio: renderer.getPixelRatio(), shadows: !!renderer.shadowMap.enabled && !!sunLight.castShadow, cullRadius: chunks.cullRadius, lodRadius: chunks.lodRadius }),
      perfReset: () => perf.reset(),
      setChunkTuning: (opts = {}) => {
        if (opts.size) chunks.size = Number(opts.size);
        if (opts.cullRadius) chunks.cullRadius = Number(opts.cullRadius);
        if (opts.lodRadius) chunks.lodRadius = Number(opts.lodRadius);
        for (const c of chunks.chunks.values()) c.dirty = true;
        return chunks.report();
      },
      startCruiseSolo,
      startCruise: (code) => ensureOnline().startCruise(code),
      joinCruise: (code) => ensureOnline().joinCruise(code),
      sendChat: (text) => ensureOnline().sendChat(text),
      getDayState: () => {
        const snap = _skyTop.clone().lerp(_skyMid, 0.5);
        return { phase: dayPhase, running: dayCycleOn, clock: dayClockText, segment: daySegmentFor(dayPhase), sunIntensity: sunLight.intensity, exposure: renderer.toneMappingExposure, skyHex: "#" + snap.getHexString() };
      },
      setDayPhase: (p) => { dayPhase = ((Number(p) || 0) % 1 + 1) % 1; applyDayPhase(dayPhase); updateClockUI(); },
      setDayCycle: (on) => { dayCycleOn = !!on; updateClockUI(); },
      remoteCarPositions: () => [...remoteCars.entries()].map(([id, e]) => ({ id, x: e.wrapper.position.x, y: e.wrapper.position.y, z: e.wrapper.position.z })),
      openOnline: openOnlineModal,
      hostRoom: (code) => ensureOnline().hostRoom(code),
      joinRoom: (code) => ensureOnline().joinRoom(code),
      quickMatch: () => ensureOnline().quickMatch(),
      wallet,
      catalog: CARS_CATALOG,
      selectCarByIndex,
      startGameWithMode,
      openMainMenu,
      openGarage,
      closeGarage,
      openShop,
      closeShop,
      redeemCode: redeemShopCode,
      getPlatformMode: () => platformMode,
      getCurrentCar: () => CARS_CATALOG[currentCarIdx],
      getLoadState: () => ({ ...loadState, loadingProgress }),
      retryBoot: () => reloadWithMode(false),
      bootSafeMode: () => reloadWithMode(true),
      // --- Test / hata ayıklama kancaları (yeni özellikler) ---
      headlights,
      sound,
      getPaintHex: () => currentPaintHex(),
      setPaint: (hex) => {
        const car = CARS_CATALOG[currentCarIdx];
        if (!car) return false;
        if (hex) carPaintMap[car.id] = hex;
        else delete carPaintMap[car.id];
        paintCarModel(car, hex || null);
        updateGarageHighlight();
        return true;
      },
      getHeadlightsOn: () => ({ on: headlightsOn, auto: headlightsAuto, nightFactor: nightFactorFromSun(sunLight.intensity) }),
      setHeadlights: (on) => { headlightsOn = !!on; headlightsAuto = !!on; return headlightsOn; },
      hornStart,
      hornStop,
      drawMinimapForTest: () => drawMinimap(),
      minimapPlayers,
      remoteHornCount: () => remoteHornCount,
      remotePaintHex: () => {
        for (const entry of remoteCars.values()) return entry.paintedHex || null;
        return null;
      },
      hudChat: () => ({ open: hudChatOpen, unread: hudChatUnread }),
    };

    startRenderLoop();
    preloadRemainingCarsSequentially();

    // Hediye/kod bağlantısıyla geldiyse mağazayı koda odaklı aç
    if (prefilledCode && shopCodeInput) {
      shopCodeInput.value = prefilledCode;
      openShop();
      shopCodeInput.focus();
      flashCodeMsg(`Kod hazır: ${prefilledCode} — KULLAN'a bas.`, true);
    }
  } catch (err) {
    console.error("HOT DRİFT init error:", err);
    // Son çare: oyunu sağlam modda yeniden başlat
    if (!safeGraphicMode) {
      showLoadingHint("Yükleme tamamlanamadı. Oyun sağlam modda yeniden başlatılıyor...");
      setTimeout(() => reloadWithMode(true), 900);
    } else {
      failLoading(`Hata: ${err?.message || err}. "Tekrar Dene" ile yeniden başlatabilirsin.`);
    }
  } finally {
    loadState.booting = false;
  }
}

function reloadWithMode(safeMode) {
  try {
    const url = new URL(window.location.href);
    if (safeMode) url.searchParams.set("safe", "1");
    else url.searchParams.delete("safe");
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}

let renderLoopStarted = false;
function startRenderLoop() {
  if (renderLoopStarted) return;
  renderLoopStarted = true;

  let lastTime = performance.now();
  let minimapTick = 0;

  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    const __f0 = performance.now();
    updateLoadingClock();
    if (!loadState.assetsReady) return; // menü açılmadan sahne çizilmez

    // Gündüz/gece döngüsü (sahne her açık olduğunda ilerler)
    updateDayCycle(dt);
    uiClockAccum += dt;
    if (uiClockAccum >= 0.4) { uiClockAccum = 0; updateClockUI(); }

    const anyOverlayPause = mainMenuOpen || garageOpen || shopOpen;

    // --- ONLINE: geri sayım / yarış / sonuç zamanlaması ---
    let raceCanDrive = true;
    // TAKIL modu: serbest sürüş. Yarış fazı hiç başlamaz, geri sayım/skor yok
    // — sadece konum yayını + sohbet. Araç her zaman sürülebilir.
    if (online && online.cruise) {
      online.update(dt, {
        pos: { x: physics.x, y: physics.y, z: physics.z, h: physics.heading, car: CARS_CATALOG[currentCarIdx]?.id, paint: currentPaintHex() },
      });
      raceCanDrive = true;
    } else if (online && online.isOnline) {
      const oCore = online.core;
      if (oCore.phase === "countdown") raceCanDrive = false;   // geri sayımda araç kilitli
      if (oCore.phase === "finished") raceCanDrive = false;
      // Yarış başlarken skoru sıfırla ve aracı piste koy
      if (onlineLastPhase !== "racing" && oCore.phase === "racing") {
        onlineStartScore = physics.totalScore;
        onlineBestSpeed = 0;
        const preset = trackMeta?.presets?.[0] || trackMeta?.spawn;
        if (preset) { physics.respawn(preset); vfx?.resetSkidHistory(); camInitialized = false; }
      }
      const kmh = Math.abs(physics.speed) * 3.6;
      if (kmh > onlineBestSpeed) onlineBestSpeed = kmh;
      online.update(dt, {
        score: Math.max(0, physics.totalScore - onlineStartScore) + Math.round(physics.currentDriftScore * physics.multiplier),
        bestCombo: physics.bestCombo,
        maxSpeed: onlineBestSpeed,
        pos: { x: physics.x, y: physics.y, z: physics.z, h: physics.heading, car: CARS_CATALOG[currentCarIdx]?.id, paint: currentPaintHex() },
      });
      if (oCore.phase === "countdown" || oCore.phase === "finished") {
        // bekleme sırasında girdileri temizle (araç kendiliğinden kaçmasın)
        clearInputs();
      }
    }

    if (!anyOverlayPause && raceCanDrive) {
      physics.update(dt, input);
    }

    const curCar = CARS_CATALOG[currentCarIdx];
    bankDriftMoney(dt);

    updateCarTransformAndCamera(dt);

    // CHUNK: sadece yakın kareleri çiz (her karede ucuz mesafe kontrolü,
    // gerçek LOD dağıtımı saniyede 6 kez)
    chunks.update(dt, physics.x, physics.z);

    // ONLINE: rakip araçları çiz (ağdan gelen konumlar yumuşatılarak)
    if (online && online.isOnline) {
      syncRemoteCars(online.remoteStates());
      updateRemoteCars(dt);
      updateHornBubbles();
    } else if (remoteCars.size) {
      clearRemoteCars();
    }

    vfx?.update(
      dt,
      physics,
      activeCarWrapper,
      curCar,
      wheelsMetaFor(curCar),
      !anyOverlayPause && input.handbrake
    );
    sound.update(
      physics,
      anyOverlayPause ? 0 : input.up ? 1 : 0,
      !anyOverlayPause && input.handbrake ? 1 : 0
    );
    updateHUD(dt);
    updateHeadlights(dt);

    minimapTick++;
    if (minimapTick % 2 === 0) drawMinimap();

    renderer.render(scene, camera);
    if (typeof perf !== "undefined") {
      const __frameMs = performance.now() - __f0;
      perf.sample(__frameMs);
      autoQuality.tick(dt, __frameMs);
    }
  }
  requestAnimationFrame(animate);
}

// Görünürlük değişince saati tazele (arka planda kalan sekme yanlış ipucu göstermesin)
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) updateLoadingClock();
});

// Sekme kapanırken/arka plana atılırken son parayı diske yaz (kayıp olmasın)
window.addEventListener("pagehide", () => wallet?.save());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) wallet?.save();
});

// URL parametreleri: ?safe=1 (sağlam mod), ?code=HOT (mağaza kodu ön dolumu)
const bootUrl = new URL(window.location.href);
if (bootUrl.searchParams.get("safe") === "1") {
  safeGraphicMode = true;
  loadState.safeMode = true;
}
/** ?code=HOT → mağazadaki kod alanını önceden doldur (paylaşılabilir hediye linki). */
const prefilledCode = (bootUrl.searchParams.get("code") || "").trim().toUpperCase().slice(0, 16);

bootApplication({ safeMode: loadState.safeMode });
