/**
 * HOT DRİFT — Ekonomi & İlerleme (para, araç sahipliği, kodlar)
 *
 * Tek sorumluluk: oyuncunun parasını, sahip olduğu araçları, aktif aracını ve
 * kullanılmış kodları yönetmek. Kalıcılık localStorage üzerinden yapılır;
 * depolama kapalıysa (gizli sekme, file:// kısıtı, itch.io iframe) oyun
 * çökmez — sadece o oturum için bellekte çalışır.
 */

export const SAVE_KEY = "hot_drift_save_v1";

/** Başlangıç parası (ilk araç hediye olduğu için küçük bir başlangıç sermayesi). */
export const STARTING_MONEY = 15000;

/** Başlangıçta hediye edilen araç. */
export const STARTER_CAR_ID = "dogan_slx";

/**
 * Promosyon kodları (büyük/küçük harf ve boşluk duyarsız).
 * Her kod bir kayıtta yalnızca bir kez kullanılabilir.
 */
export const PROMO_CODES = {
  HOT: { money: 10_000_000, label: "HOT — 10.000.000 ₺" },
  ALL: { money: 100_000_000, label: "ALL — 100.000.000 ₺" },
};

export function normalizeCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[\s_-]+/g, "")
    .trim();
}

function safeStorage() {
  try {
    const probe = "__hot_drift_probe__";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

export class Wallet {
  /**
   * @param {object} opts
   * @param {string[]} opts.allCarIds  Katalogdaki tüm araç kimlikleri
   * @param {string[]} opts.freeCarIds Başlangıçta sahip olunan araç(lar)
   */
  constructor({ allCarIds = [], freeCarIds = [STARTER_CAR_ID] } = {}) {
    this.allCarIds = allCarIds;
    this.storage = safeStorage();
    this.money = STARTING_MONEY;
    this.owned = new Set(freeCarIds.length ? freeCarIds : [STARTER_CAR_ID]);
    this.redeemed = new Set();
    this.activeCarId = freeCarIds[0] || STARTER_CAR_ID;
    this.listeners = new Set();
    this.persistent = Boolean(this.storage);
    this.load();
  }

  // --- Kalıcılık ----------------------------------------------------------

  load() {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(SAVE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (typeof data.money === "number" && Number.isFinite(data.money)) {
        this.money = Math.max(0, Math.round(data.money));
      }
      const valid = (id) => !this.allCarIds.length || this.allCarIds.includes(id);
      if (Array.isArray(data.owned)) {
        this.owned = new Set(data.owned.filter(valid));
      }
      // Başlangıç aracı her zaman sahipli olmalı (bozuk kayıt koruması)
      if (this.owned.size === 0) this.owned.add(STARTER_CAR_ID);
      if (Array.isArray(data.redeemed)) {
        this.redeemed = new Set(data.redeemed.map(normalizeCode));
      }
      if (data.activeCarId && this.owned.has(data.activeCarId)) {
        this.activeCarId = data.activeCarId;
      } else {
        this.activeCarId = [...this.owned][0];
      }
      if (data.paints && typeof data.paints === "object") {
        this.paints = data.paints;
      }
    } catch (err) {
      console.warn("[HOT DRİFT] Kayıt okunamadı, yeni profil başlatılıyor.", err);
    }
  }

  save() {
    if (!this.storage) return;
    try {
      this.storage.setItem(
        SAVE_KEY,
        JSON.stringify({
          version: 1,
          money: this.money,
          owned: [...this.owned],
          redeemed: [...this.redeemed],
          activeCarId: this.activeCarId,
          paints: this.paints || {},
        })
      );
    } catch {
      /* kota dolu / depolama kapalı — oyun bellekte devam eder */
    }
  }

  // --- Olaylar ------------------------------------------------------------

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(reason) {
    this.save();
    for (const fn of this.listeners) {
      try {
        fn(this.snapshot(), reason);
      } catch (err) {
        console.warn("[HOT DRİFT] Ekonomi dinleyicisi hata verdi", err);
      }
    }
  }

  snapshot() {
    return {
      money: this.money,
      owned: new Set(this.owned),
      redeemed: new Set(this.redeemed),
      activeCarId: this.activeCarId,
      persistent: this.persistent,
    };
  }

  // --- Para ---------------------------------------------------------------

  addMoney(amount) {
    const gain = Math.round(Number(amount) || 0);
    if (!Number.isFinite(gain) || gain === 0) return 0;
    this.money = Math.max(0, this.money + gain);
    this._emit(gain > 0 ? "earn" : "spend");
    return gain;
  }

  canAfford(price) {
    return this.money >= Number(price || 0);
  }

  // --- Araçlar ------------------------------------------------------------

  owns(carId) {
    return this.owned.has(carId);
  }

  /** @returns {{ok:boolean, reason?:string}} */
  buy(carId, price) {
    if (!carId) return { ok: false, reason: "Araç bulunamadı" };
    if (this.owned.has(carId)) return { ok: false, reason: "Bu araç zaten garajında" };
    const cost = Math.max(0, Math.round(Number(price) || 0));
    if (this.money < cost) {
      return { ok: false, reason: "Yetersiz para", missing: cost - this.money };
    }
    this.money -= cost;
    this.owned.add(carId);
    this.activeCarId = carId;
    this._emit("buy");
    return { ok: true, spent: cost };
  }

  selectCar(carId) {
    if (!this.owned.has(carId)) return { ok: false, reason: "Bu araç senin değil" };
    this.activeCarId = carId;
    this._emit("select");
    return { ok: true };
  }

  // --- Kodlar -------------------------------------------------------------

  /**
   * Promosyon kodunu kullanır.
   * @returns {{ok:boolean, money?:number, label?:string, reason?:string}}
   */
  redeemCode(rawCode) {
    const code = normalizeCode(rawCode);
    if (!code) return { ok: false, reason: "Kod boş" };
    const promo = PROMO_CODES[code];
    if (!promo) return { ok: false, reason: "Geçersiz kod" };
    if (this.redeemed.has(code)) {
      return { ok: false, reason: "Bu kod zaten kullanıldı" };
    }
    this.money += promo.money;
    this.redeemed.add(code);
    this._emit("redeem");
    return { ok: true, money: promo.money, label: promo.label };
  }

  reset() {
    this.money = STARTING_MONEY;
    this.owned = new Set([STARTER_CAR_ID]);
    this.redeemed = new Set();
    this.activeCarId = STARTER_CAR_ID;
    this.paints = {};
    this._emit("reset");
  }
}
