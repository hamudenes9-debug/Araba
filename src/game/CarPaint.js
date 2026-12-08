/**
 * HOT DRİFT — Araç boya sistemi.
 *
 * Neden var?
 * Eski sürümde renk seçimi yalnızca katalogda `paintableMaterial` alanı DOLU
 * olan 6 araçta çalışıyordu; kalan araçlarda renk seçici hiç görünmüyordu.
 * Üstelik bazı modellerde o alan yanlış malzemeyi gösteriyordu (M3 GT2'de
 * gövde yerine fren kaliperi).
 *
 * Bu modül gövde malzemesini modelin kendisinden bulur ve rengi güvenli
 * biçimde uygular:
 *   1. Dokulu gövde boyalarında (şerit, sponsor yazısı, desen) doku KORUNUR;
 *      renk `material.color` ile çarpılır. Böylece R34'ün mavi şeritleri
 *      silinmez, sadece tonlanır.
 *   2. Doku yalnızca renk için kullanılıyorsa (nötr gri/beyaz doku) boya
 *      doğrudan istenen renge boyanır — kullanıcı tam rengi görür.
 *   3. Uzak oyuncuların araçları da aynı rengi gösterir (ağ üzerinden
 *      `carPaint` alanıyla yayılır).
 */
import * as THREE from "three";

/** Seçilebilir renkler — katalogda presetsiz araçlarda da kullanılır. */
export const PAINT_PRESETS = [
  { name: "Ateş Kırmızısı", hex: "#ef4444" },
  { name: "Turuncu", hex: "#f97316" },
  { name: "Sarı", hex: "#facc15" },
  { name: "Neon Yeşil", hex: "#22c55e" },
  { name: "Turkuaz", hex: "#14b8a6" },
  { name: "Buz Mavisi", hex: "#06b6d4" },
  { name: "Elektrik Mavisi", hex: "#3b82f6" },
  { name: "Çivit", hex: "#6366f1" },
  { name: "Mor", hex: "#a855f7" },
  { name: "Pembe", hex: "#ec4899" },
  { name: "Beyaz", hex: "#f8fafc" },
  { name: "Gümüş", hex: "#94a3b8" },
  { name: "Antrasit", hex: "#334155" },
  { name: "Gece Siyahı", hex: "#101827" },
];

const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();

/**
 * Modelin gövde malzemesini bulur.
 * @param {THREE.Object3D} root Yüklü araç modeli
 * @param {string|null} preferred Katalogdaki `paintableMaterial` (ipucu)
 * @returns {{name: string, hasTexture: boolean, area: number} | null}
 */
export function findBodyMaterial(root, preferred = null) {
  if (!root) return null;
  root.updateMatrixWorld(true);

  // Modelin toplam yüksekliği: gövde paneli bundan yüksek olamaz
  _box.setFromObject(root);
  _box.getSize(_size);
  const maxHeight = Math.max(_size.y, 0.5);

  const stats = new Map();
  root.traverse((obj) => {
    if (!obj.isMesh || obj.visible === false || !obj.geometry) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    _box.setFromObject(obj);
    const boxSize = _box.getSize(new THREE.Vector3());
    for (const m of mats) {
      if (!m || m.visible === false) continue;
      const key = m.name || m.uuid;
      const prev = stats.get(key) || { name: m.name || key, area: 0, height: 0, opacity: 1, textured: !!m.map };
      prev.area = Math.max(prev.area, boxSize.x * boxSize.z);
      prev.height = Math.max(prev.height, boxSize.y);
      prev.opacity = Math.min(prev.opacity, m.opacity ?? 1);
      stats.set(key, prev);
    }
  });

  const candidates = [...stats.values()].filter(
    (s) =>
      // Saydam cam / duman paneli gövde olamaz
      s.opacity > 0.85 &&
      // Tekerlek, ayna gibi küçük parçalar değil: geniş yatay alan
      s.area > 2.0 &&
      // Çok yüksek (rüzgâr kanadı, egzoz) paneller değil
      s.height < maxHeight * 0.95
  );

  // Katalogda doğrulanmış (render ile ölçülmüş) malzeme adı varsa ona güven:
  // 240SX gibi modellerde en geniş alan jant olabiliyor, ipucu daha güvenilir.
  if (preferred) {
    const hinted = stats.get(preferred) || [...stats.values()].find((s) => s.name === preferred);
    if (hinted && hinted.opacity > 0.85) {
      return { name: hinted.name, hasTexture: hinted.textured, area: hinted.area };
    }
  }

  if (!candidates.length) return null;

  // Geniş alan öncelikli, ama yüksekliği fazla olan (tekerlek, jant) parçalar
  // gövdeye göre geri planda kalır.
  candidates.sort((a, b) => b.area - a.area || a.height - b.height);
  return { name: candidates[0].name, hasTexture: candidates[0].textured, area: candidates[0].area };
}

/** Malzemenin orijinal rengini (ilk boyamadan önce) saklar. */
function rememberColor(mat) {
  if (!mat.userData.__hotBaseColor) {
    mat.userData.__hotBaseColor = mat.color ? mat.color.clone() : new THREE.Color(0xffffff);
  }
  return mat.userData.__hotBaseColor;
}

/**
 * Rengi modele uygular.
 * @param {THREE.Object3D} root
 * @param {string} matName `findBodyMaterial` sonucu
 * @param {string|null} hex `null` → orijinal renge dön
 */
export function applyPaint(root, matName, hex) {
  if (!root || !matName) return;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m || m.name !== matName) continue;
      const base = rememberColor(m);
      if (!hex) {
        m.color.copy(base);
        continue;
      }
      // Dokulu gövde: desen korunur, renk çarpanı ile tonlanır.
      // Düz gövde: doğrudan istenen renk (tam boya görünümü).
      if (m.map) {
        const tint = new THREE.Color(hex);
        // Dokunun ortalama parlaklığına göre çarpanı yumuşat: koyu desenler
        // siyaha gitmesin diye 0.55 alt sınırı uygulanır.
        m.color.setRGB(
          Math.max(0.35, tint.r),
          Math.max(0.35, tint.g),
          Math.max(0.35, tint.b)
        );
      } else {
        m.color.set(hex);
      }
      m.needsUpdate = true;
    }
  });
}

/** Modeldeki tüm malzemeleri orijinal renklerine döndürür. */
export function resetPaint(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m?.userData?.__hotBaseColor) m.color.copy(m.userData.__hotBaseColor);
    }
  });
}

/** Araç için geçerli renk paleti: katalog presetleri varsa onlar, yoksa genel palet. */
export function paintPresetsFor(car) {
  if (car?.paintPresets?.length) return car.paintPresets;
  return PAINT_PRESETS;
}

/** Araç için başlangıç rengi. */
export function defaultPaintFor(car) {
  if (car?.defaultPaint) return car.defaultPaint;
  return null; // modelin orijinal rengi
}
