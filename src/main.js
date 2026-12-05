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
import { MultiplayerManager } from "./network/MultiplayerManager.js";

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

// Multiplayer DOM
const mpModal = document.getElementById("mp-modal");
const btnMenuMp = document.getElementById("btn-menu-mp");
const btnOpenMp = document.getElementById("btn-open-mp");
const btnCloseMp = document.getElementById("btn-close-mp");
const mpPillLabel = document.getElementById("mp-pill-label");
const mpModalStatus = document.getElementById("mp-modal-status");
const mpPlayerNameInput = document.getElementById("mp-player-name");
const mpRoomInput = document.getElementById("mp-room-input");
const btnMpQuick = document.getElementById("btn-mp-quick");
const btnMpHost = document.getElementById("btn-mp-host");
const btnMpJoin = document.getElementById("btn-mp-join");
const btnMpBots = document.getElementById("btn-mp-bots");
const btnMpLeave = document.getElementById("btn-mp-leave");
const mpHudCard = document.getElementById("mp-hud-card");
const mpHudRoom = document.getElementById("mp-hud-room");
const btnCopyRoom = document.getElementById("btn-copy-room");
const mpLeaderboardEl = document.getElementById("mp-leaderboard");
const mpRoomCodeEl = document.getElementById("mp-room-code");
const mpRoomRoleEl = document.getElementById("mp-room-role");
const mpHintEl = document.getElementById("mp-hint");
const btnMpRetry = document.getElementById("btn-mp-retry");
const btnMpSelfTest = document.getElementById("btn-mp-self-test");
const btnCopyCodeMain = document.getElementById("btn-copy-code-main");
const btnShareLink = document.getElementById("btn-share-link");
const mpDiagEl = document.getElementById("mp-diag");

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

renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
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
sunLight.shadow.mapSize.set(2048, 2048);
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
let mpManager = null;
const sound = new SoundEngine();

let platformMode = "pc"; // "pc" | "mobile"
let mainMenuOpen = true;
let garageOpen = false;
let mpModalOpen = false;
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
  mainMenuEl.classList.add("hidden");
  document.body.classList.remove("menu-open");
  clearInputs();
  camInitialized = false;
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
  mpModalOpen = false;
  garageModal.classList.add("hidden");
  mpModal.classList.add("hidden");
  mainMenuEl.classList.remove("hidden");
  document.body.classList.add("menu-open");
  clearInputs();
}

function openMpModal() {
  garageOpen = false;
  garageModal.classList.add("hidden");
  mpModalOpen = true;
  mpModal.classList.remove("hidden");
  if (mpManager && !mpPlayerNameInput.value) {
    mpPlayerNameInput.value = mpManager.playerName;
  }
  clearInputs();
}

function closeMpModal() {
  mpModalOpen = false;
  mpModal.classList.add("hidden");
}

/**
 * Multiplayer durum çizimi.
 * ODA KODU her zaman gösterilir (kurulum sürerken bile) ve tek tıkla kopyalanır;
 * "yerel mod" ile "gerçek online" ayrımı renk + etiketle netleştirilir.
 */
function handleMpStatusUpdate(info) {
  if (mpModalStatus) {
    mpModalStatus.textContent = info.statusText;
    mpModalStatus.classList.toggle("local", info.phase === "local");
    mpModalStatus.classList.toggle("live", info.phase === "hosting" || info.phase === "joined");
    mpModalStatus.classList.toggle("err", info.phase === "failed");
  }

  if (mpRoomCodeEl) {
    mpRoomCodeEl.textContent = info.roomCode || "—";
  }
  if (mpRoomRoleEl) {
    const role = info.isHost ? "SEN HOST'SUN" : info.roomCode ? "MİSAFİR" : "ROL SEÇİLMEDİ";
    const relay = info.relayOnline ? "🌍 ONLINE" : info.roomCode ? "📴 YEREL" : "";
    mpRoomRoleEl.textContent = [role, relay].filter(Boolean).join(" • ");
  }
  if (mpHintEl) {
    mpHintEl.textContent = info.hint || "";
  }
  if (btnMpRetry) {
    const show = Boolean(info.roomCode) && (info.phase === "local" || info.phase === "failed");
    btnMpRetry.classList.toggle("hidden", !show);
  }
  const activeAny = info.connected || info.botsEnabled || info.playerCount > 1;
  btnOpenMp?.classList.toggle("online", activeAny);
  if (mpPillLabel) {
    mpPillLabel.textContent = info.roomCode
      ? `🌐 ODA: ${info.roomCode} (${info.playerCount})`
      : info.botsEnabled
      ? `🤖 TANDEM (${info.playerCount})`
      : "🌐 MULTIPLAYER";
  }
  if (btnMpBots) {
    btnMpBots.textContent = info.botsEnabled ? "BOT RAKİPLERİ KAPAT" : "BOT RAKİPLERİ AÇ";
  }
  if (mpHudCard) {
    mpHudCard.classList.toggle("hidden", !activeAny);
  }
  if (mpHudRoom) {
    mpHudRoom.textContent = info.roomCode ? `🌐 ODA: ${info.roomCode}` : "🤖 TANDEM DRİFT";
  }
  if (btnCopyRoom) {
    btnCopyRoom.style.display = info.roomCode ? "inline-block" : "none";
  }
}

/**
 * Bağlantı testi: "oda neden bulunamıyor?" sorusunu kullanıcıya ölçümle yanıtlar.
 * WebRTC desteği, sinyal sunucusuna erişim, ICE/TURN listesi ve HTTPS durumunu
 * tek tek dener. Hiçbir şeyi kalıcı değiştirmez.
 */
async function runMpSelfTest() {
  if (!mpDiagEl) return;
  mpDiagEl.classList.remove("hidden");
  mpDiagEl.textContent = "Test ediliyor...";
  const lines = [];
  const mark = (ok, text) => lines.push(`${ok ? '<span class="ok">✅</span>' : '<span class="bad">❌</span>'} ${text}`);
  const warn = (text) => lines.push(`<span class="ok">⚠️</span> ${text}`);

  // 1) Güvenli bağlam (WebRTC için şart)
  const secure = window.isSecureContext || location.protocol === "https:" || location.hostname === "localhost";
  mark(secure, secure ? "Güvenli bağlam (HTTPS/file) — WebRTC kullanılabilir" : "HTTPS yok — tarayıcı WebRTC'yi engeller (dosyayı https üzerinden aç)");

  // 2) WebRTC API
  const rtc = typeof window.RTCPeerConnection === "function";
  mark(rtc, rtc ? "WebRTC (RTCPeerConnection) destekleniyor" : "WebRTC desteklenmiyor — bu tarayıcıda online oda çalışmaz");

  // 3) ICE / TURN yapılandırması
  const ice = mpManager?.iceServers?.iceServers || [];
  const hasTurn = ice.some((s) => JSON.stringify(s.urls).includes("turn:"));
  const hasStun = ice.some((s) => JSON.stringify(s.urls).includes("stun:"));
  mark(hasStun, hasStun ? "STUN sunucuları yapılandırıldı" : "STUN yok");
  mark(hasTurn, hasTurn ? "TURN rölesi yapılandırıldı (SIM/NAT arkası için kritik)" : "TURN yok — mobil/ev ağlarında bağlantı kurulamaz");

  // 4) Sinyal sunucusuna erişim (PeerJS bulut)
  let relayOk = false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    await fetch("https://0.peerjs.com/", { mode: "no-cors", signal: ctrl.signal, cache: "no-store" });
    clearTimeout(t);
    relayOk = true;
  } catch (err) {
    relayOk = false;
  }
  mark(relayOk, relayOk ? "Sinyal sunucusu (0.peerjs.com) erişilebilir" : "Sinyal sunucusuna ulaşılamadı — oda kodu paylaşılamaz (güvenlik duvarı/VPN?)");

  // 5) Aktif oda durumu
  const st = mpManager?.getStatus?.() || {};
  mark(Boolean(st.phase === "hosting" || st.phase === "joined"), `Oda durumu: ${st.statusText || "kapalı"}`);
  if (st.roomCode) lines.push(`<span class="ok">🔑</span> Oda kodu: <strong>${st.roomCode}</strong>`);

  // 6) Aynı tarayıcıda sekmeler arası kanal
  const bcOk = typeof BroadcastChannel !== "undefined";
  mark(bcOk, bcOk ? "Sekmeler arası kanal (BroadcastChannel) hazır" : "BroadcastChannel yok — yerel sekme testi çalışmaz");

  // 7) Botlar her zaman çalışır
  lines.push('<span class="ok">🤖</span> AI tandem botları her durumda çalışır.');

  const verdict = relayOk && rtc && secure && hasTurn
    ? "SONUÇ: Online oda kullanılabilir. Kodu arkadaşına gönder."
    : "SONUÇ: Online oda şu an sınırlı. Aynı ağdaysanız çalışabilir; değilseniz yerel mod/botlar devrede.";
  mpDiagEl.innerHTML = `${lines.join("\n")}\n\n<strong>${verdict}</strong>`;
}

// --- Garage UI ---
function buildGarageUI() {
  garageCardsEl.innerHTML = "";
  CARS_CATALOG.forEach((car, idx) => {
    const card = document.createElement("div");
    card.className = `car-card ${idx === currentCarIdx ? "selected" : ""}`;
    card.style.setProperty("--card-accent", car.accent);
    card.innerHTML = `
      <div class="car-card-top">
        <span class="car-badge" style="background:${car.accent}33;border:1px solid ${car.accent}88;color:#fff">${car.badge}</span>
        <span class="car-key-num pc-only-inline"><kbd>${car.keyNum}</kbd></span>
      </div>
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

  const activeCar = CARS_CATALOG[currentCarIdx];
  if (activeCar.paintPresets && activeCar.paintableMaterial) {
    paintRowEl.classList.remove("hidden");
    if (paintTitleLabel) {
      paintTitleLabel.textContent = `🎨 ${activeCar.name} Rengi:`;
    }
    const curHex = carPaintMap[activeCar.id] || activeCar.defaultPaint;
    paintSwatchesEl.innerHTML = "";
    activeCar.paintPresets.forEach((sw) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `swatch-btn ${sw.hex.toLowerCase() === curHex.toLowerCase() ? "active" : ""}`;
      b.style.background = sw.hex;
      b.title = sw.name;
      b.addEventListener("click", () => {
        carPaintMap[activeCar.id] = sw.hex;
        applyPaintToModel(loadedCarCache.get(activeCar.id), activeCar.paintableMaterial, sw.hex);
        updateGarageHighlight();
      });
      paintSwatchesEl.appendChild(b);
    });
  } else {
    paintRowEl.classList.add("hidden");
  }
}

function applyPaintToModel(rootObj, matName, hexStr) {
  if (!rootObj || !matName) return;
  rootObj.traverse((o) => {
    if (o.isMesh && o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        if (m.name === matName) m.color.set(hexStr);
      });
    }
  });
}

function openGarage() {
  if (mainMenuOpen) return;
  garageOpen = true;
  garageModal.classList.remove("hidden");
  clearInputs();
  updateGarageHighlight();
}

function closeGarage() {
  garageOpen = false;
  garageModal.classList.add("hidden");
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
function buildFallbackCarModel(carItem) {
  const group = new THREE.Group();
  group.name = "FallbackCarRoot";
  const bodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(carItem?.defaultPaint || "#e2e8f0"),
    metalness: 0.45,
    roughness: 0.38,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x0b1220,
    metalness: 0.6,
    roughness: 0.2,
  });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.62, 4.35), bodyMat);
  body.position.y = 0.62;
  body.castShadow = body.receiveShadow = true;
  group.add(body);

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.52, 2.1), glassMat);
  cabin.position.set(0, 1.12, -0.15);
  cabin.castShadow = true;
  group.add(cabin);

  const makeWheel = (name, x, z, isFront) => {
    const steer = new THREE.Group();
    steer.name = `Steer_${name}`;
    steer.position.set(x, 0.33, z);
    const spin = new THREE.Group();
    spin.name = `Spin_${name}`;
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 18), wheelMat);
    tyre.rotation.z = Math.PI / 2;
    tyre.castShadow = true;
    spin.add(tyre);
    steer.add(spin);
    group.add(steer);
    return isFront;
  };
  makeWheel("FL", 0.86, 1.36, true);
  makeWheel("FR", -0.86, 1.36, true);
  makeWheel("RL", 0.86, -1.36, false);
  makeWheel("RR", -0.86, -1.36, false);
  return group;
}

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
async function loadCarModel(carItem) {
  if (loadedCarCache.has(carItem.id)) {
    return loadedCarCache.get(carItem.id);
  }
  let model;
  try {
    const ab = await loadAsset(assetName(carItem.file));
    const gltf = await parseGlbBuffer(ab, carItem.file);
    model = prepareCarModel(gltf.scene);
  } catch (err) {
    console.error(`[HOT DRİFT] ${carItem.name} yüklenemedi, yedek gövde kullanılıyor.`, err);
    model = prepareCarModel(buildFallbackCarModel(carItem));
  }
  if (carItem.paintableMaterial && carPaintMap[carItem.id]) {
    applyPaintToModel(model, carItem.paintableMaterial, carPaintMap[carItem.id]);
  }
  loadedCarCache.set(carItem.id, model);
  return model;
}

async function selectCarByIndex(idx) {
  currentCarIdx = ((idx % CARS_CATALOG.length) + CARS_CATALOG.length) % CARS_CATALOG.length;
  const carItem = CARS_CATALOG[currentCarIdx];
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

  if (!mainMenuOpen) {
    showCallout(`ARAÇ SEÇİLDİ: ${carItem.name.toUpperCase()}`, carItem.accent);
  }
}

/**
 * Ana menü açıldıktan sonra kalan araçları arka planda sırayla yükler.
 * Kullanıcı menüde/garajda takılmadan 10 aracın tamamı hazır olur; ilk turda
 * vitrin aracı zaten yüklü olduğu için oyun anında oynanabilir.
 */
async function preloadRemainingCarsSequentially() {
  if (loadState.backgroundLoaded) return;
  for (let i = 0; i < CARS_CATALOG.length; i++) {
    if (loadedCarCache.has(CARS_CATALOG[i].id)) continue;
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

  // Draw online players & Tandem bots on minimap
  if (mpManager) {
    for (const r of mpManager.remotes.values()) {
      minimapCtx.fillStyle = r.isBot ? "#fbbf24" : "#a855f7";
      minimapCtx.beginPath();
      minimapCtx.arc(toMapX(r.curX), toMapY(r.curZ), 3.8, 0, Math.PI * 2);
      minimapCtx.fill();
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
  // Highlight recommended card based on device pointer capability
  const isTouchDevice = window.matchMedia?.("(pointer: coarse)")?.matches;
  if (isTouchDevice) {
    btnChooseMobile.classList.add("recommended");
  } else {
    btnChoosePc.classList.add("recommended");
  }

  btnChoosePc.addEventListener("click", () => startGameWithMode("pc"));
  btnChooseMobile.addEventListener("click", () => startGameWithMode("mobile"));

  btnMenuCycleCar.addEventListener("click", () => {
    sound.init();
    selectCarByIndex(currentCarIdx + 1);
  });

  menuSpawnSelect.addEventListener("change", () => {
    const idx = Number(menuSpawnSelect.value) || 0;
    spawnSelect.value = String(idx);
    teleportToPreset(idx, false);
  });

  btnOpenMenu.addEventListener("click", () => openMainMenu());

  // Multiplayer UI buttons
  btnMenuMp?.addEventListener("click", () => {
    sound.init();
    openMpModal();
  });
  btnOpenMp?.addEventListener("click", () => {
    sound.init();
    if (mpModalOpen) closeMpModal();
    else openMpModal();
  });
  btnCloseMp?.addEventListener("click", () => closeMpModal());

  btnMpQuick?.addEventListener("click", () => {
    mpManager?.quickJoinPublic(mpPlayerNameInput.value);
    if (mainMenuOpen) startGameWithMode(platformMode);
    closeMpModal();
  });
  btnMpHost?.addEventListener("click", () => {
    mpManager?.hostRoom(mpPlayerNameInput.value);
    if (mainMenuOpen) startGameWithMode(platformMode);
    closeMpModal();
  });
  btnMpJoin?.addEventListener("click", () => {
    if (!mpRoomInput.value.trim()) {
      mpRoomInput.focus();
      return;
    }
    mpManager?.joinRoom(mpRoomInput.value, mpPlayerNameInput.value);
    if (mainMenuOpen) startGameWithMode(platformMode);
    closeMpModal();
  });
  btnMpBots?.addEventListener("click", () => {
    if (mpManager) mpManager.setBotsEnabled(!mpManager.botsEnabled);
    if (mainMenuOpen) startGameWithMode(platformMode);
    closeMpModal();
  });
  btnMpLeave?.addEventListener("click", () => {
    mpManager?.disconnect();
    mpManager?.setBotsEnabled(false);
  });
  const copyRoomCode = async () => {
    const code = mpManager?.roomCode;
    if (!code) {
      showCallout("ÖNCE ODA KUR YA DA KODLA KATIL", "#fbbf24");
      return;
    }
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        copied = true;
      }
    } catch {}
    if (!copied) {
      // Pano izni yoksa (bazı iframe/itch.io durumları) manuel kopyalama
      const ta = document.createElement("textarea");
      ta.value = code;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { copied = document.execCommand("copy"); } catch {}
      document.body.removeChild(ta);
    }
    showCallout(
      copied ? `📋 ODA KODU KOPYALANDI: ${code}` : `ODA KODU: ${code}`,
      "#00e5ff"
    );
  };
  btnCopyRoom?.addEventListener("click", copyRoomCode);
  btnCopyCodeMain?.addEventListener("click", copyRoomCode);

  btnShareLink?.addEventListener("click", async () => {
    const code = mpManager?.roomCode;
    if (!code) {
      showCallout("ÖNCE ODA KUR — SONRA DAVET LİNKİ PAYLAŞ", "#fbbf24");
      return;
    }
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("room", code);
      url.searchParams.delete("safe");
      const link = url.toString();
      if (navigator.share) {
        await navigator.share({ title: "HOT DRİFT", text: `Oda kodum: ${code}`, url: link });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
        showCallout("🔗 DAVET LİNKİ KOPYALANDI", "#00e5ff");
        return;
      }
      window.prompt("Davet linkini kopyala:", link);
    } catch {
      showCallout("LİNK PAYLAŞILAMADI — KODU KOPYALA", "#fbbf24");
    }
  });

  btnMpRetry?.addEventListener("click", () => {
    sound.init();
    const ok = mpManager?.retry();
    showCallout(ok ? "🔄 ODA TEKRAR DENENİYOR..." : "ÖNCE ODA KUR YA DA KODLA KATIL", "#fbbf24");
  });

  btnMpSelfTest?.addEventListener("click", () => runMpSelfTest());

  window.addEventListener("keydown", (ev) => {
    if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "SELECT")) {
      if (ev.code === "Escape") {
        ev.target.blur();
        closeMpModal();
      }
      return;
    }

    sound.init();
    const code = ev.code;

    if (mpModalOpen) {
      if (code === "Escape" || code === "KeyP") closeMpModal();
      return;
    }

    // On Main Menu: E cycles preview car, P opens Multiplayer, Enter starts PC mode
    if (mainMenuOpen) {
      if (code === "KeyE" && !ev.repeat) {
        ev.preventDefault();
        selectCarByIndex(currentCarIdx + 1);
      } else if (code === "KeyP" && !ev.repeat) {
        openMpModal();
      } else if (code === "Enter" && !ev.repeat) {
        startGameWithMode("pc");
      }
      return;
    }

    // [P] KEY: Open Multiplayer Lobby!
    if (code === "KeyP" && !ev.repeat) {
      ev.preventDefault();
      openMpModal();
      return;
    }

    // [E] KEY: Open Car Selection Garage OR cycle cars while open!
    if (code === "KeyE" && !ev.repeat) {
      ev.preventDefault();
      if (!garageOpen) {
        openGarage();
      } else {
        selectCarByIndex(currentCarIdx + 1);
      }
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

    if (garageOpen) {
      if (code === "ArrowRight" || code === "KeyD") { selectCarByIndex(currentCarIdx + 1); return; }
      if (code === "ArrowLeft" || code === "KeyA") { selectCarByIndex(currentCarIdx - 1); return; }
      if (code === "Enter" || code === "Escape") { closeGarage(); return; }
      if (code === "KeyW" || code === "ArrowUp") {
        closeGarage();
        input.up = true;
        return;
      }
      return;
    }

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
    if (code === "KeyM" && !ev.repeat) toggleMute();
  });

  window.addEventListener("keyup", (ev) => {
    const code = ev.code;
    if (code === "KeyW" || code === "ArrowUp") input.up = false;
    if (code === "KeyS" || code === "ArrowDown") input.down = false;
    if (code === "KeyA" || code === "ArrowLeft") input.left = false;
    if (code === "KeyD" || code === "ArrowRight") input.right = false;
    if (code === "Space") input.handbrake = false;
    if (code === "ShiftLeft" || code === "ShiftRight") input.nitro = false;
  });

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
const ALL_CAR_FILES = CARS_CATALOG.map((car) => assetName(car.file));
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
    mpManager = new MultiplayerManager({
      scene,
      collider,
      trackMeta,
      loadCarModelById: loadCarModel,
      onStatusChange: handleMpStatusUpdate,
      onCallout: showCallout,
    });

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
    } catch (trackErr) {
      console.error("[HOT DRİFT] Pist modeli yüklenemedi, basit pist kullanılıyor.", trackErr);
      showLoadingHint("Pist modeli yüklenemedi — basit pist ile devam ediliyor.");
      scene.add(buildFallbackTrackScene());
    }

    // 4) Vitrin aracı (ana menü için gerekli tek araç)
    setLoading(0.8, "Nissan Skyline GT-R R34 sahneye alınıyor...");
    await yieldToPaint();
    buildGarageUI();
    try {
      await selectCarByIndex(0);
    } catch (carErr) {
      console.error("[HOT DRİFT] Vitrin aracı yüklenemedi, yedek gövde.", carErr);
      const fallback = prepareCarModel(buildFallbackCarModel(CARS_CATALOG[0]));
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
      mpManager,
      selectCarByIndex,
      startGameWithMode,
      openMainMenu,
      openGarage,
      closeGarage,
      openMpModal,
      closeMpModal,
      getPlatformMode: () => platformMode,
      getCurrentCar: () => CARS_CATALOG[currentCarIdx],
      getLoadState: () => ({ ...loadState, loadingProgress }),
      retryBoot: () => reloadWithMode(false),
      bootSafeMode: () => reloadWithMode(true),
    };

    startRenderLoop();
    preloadRemainingCarsSequentially();

    // Davet bağlantısıyla geldiyse: kodu doldur, lobiyi aç, tek dokunuşla katıl
    if (inviteRoomCode && mpRoomInput) {
      mpRoomInput.value = inviteRoomCode;
      openMpModal();
      if (mpModalStatus) mpModalStatus.textContent = `Davet: ${inviteRoomCode} odasına katılmak için KATIL'a bas.`;
      if (mpHintEl) mpHintEl.textContent = "Davet bağlantısıyla geldin. KATIL'a basarak odaya gir.";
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

    updateLoadingClock();
    if (!loadState.assetsReady) return; // menü açılmadan sahne çizilmez

    const anyOverlayPause = mainMenuOpen || garageOpen || mpModalOpen;
    if (!anyOverlayPause) {
      physics.update(dt, input);
    }

    const curCar = CARS_CATALOG[currentCarIdx];
    mpManager?.update(dt, physics, curCar, carPaintMap[curCar.id] || "");

    updateCarTransformAndCamera(dt);

    vfx?.update(
      dt,
      physics,
      activeCarWrapper,
      curCar,
      carsMeta[curCar.id]?.wheels,
      !anyOverlayPause && input.handbrake
    );
    sound.update(
      physics,
      anyOverlayPause ? 0 : input.up ? 1 : 0,
      !anyOverlayPause && input.handbrake ? 1 : 0
    );
    updateHUD(dt);

    minimapTick++;
    if (minimapTick % 2 === 0) drawMinimap();
    if (minimapTick % 12 === 0 && mpLeaderboardEl && !mpHudCard.classList.contains("hidden")) {
      const rows = mpManager.getLeaderboard(physics).slice(0, 6);
      mpLeaderboardEl.innerHTML = rows
        .map(
          (r, idx) =>
            `<div class="mp-lb-row ${r.isMe ? "me" : ""}">
              <span>#${idx + 1} ${r.drifting ? "🔥 " : ""}${r.name}</span>
              <strong>${r.score.toLocaleString("tr-TR")}</strong>
            </div>`
        )
        .join("");
    }

    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);
}

// Görünürlük değişince saati tazele (arka planda kalan sekme yanlış ipucu göstermesin)
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) updateLoadingClock();
});

// URL parametreleri: ?safe=1 (sağlam mod), ?room=KOD (davet bağlantısı)
const bootUrl = new URL(window.location.href);
if (bootUrl.searchParams.get("safe") === "1") {
  safeGraphicMode = true;
  loadState.safeMode = true;
}
/**
 * Davet bağlantısı: oyun açılınca odaya otomatik katılmayı DENER.
 * Sadece kod doldurulur, kullanıcı onaylar — böylece yanlış odaya zorla sokmaz.
 */
const inviteRoomCode = (bootUrl.searchParams.get("room") || "")
  .trim()
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, "")
  .slice(0, 8);

bootApplication({ safeMode: loadState.safeMode });
