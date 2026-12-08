/**
 * HOT DRİFT — Araç farları (headlights).
 *
 * İki katman birlikte çalışır:
 *   1. GÖRSEL: ön tampona yerleştirilmiş parlak "far gözü" panelleri + yolu
 *      aydınlatan yarı saydam huzme konisi. Ucuz: 2 mesh + 1 ışık.
 *   2. IŞIK: tek bir SpotLight. Gölge üretmez (mobilde 60 FPS kalsın diye)
 *      ve yalnızca gece/akşam fazlarında otomatik açılır.
 *
 * Sahne ışığı arttıkça (gündüz) gereksiz aydınlatma yapılmaz: gündüz farlar
 * kapanır, sadece konumlandırma kalır.
 */
import * as THREE from "three";

export class CarHeadlights {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = "Headlights";
    scene.add(this.group);

    // --- Huzme (görsel hacim) ---
    const beamGeo = new THREE.ConeGeometry(1.15, 9, 16, 1, true);
    beamGeo.rotateX(-Math.PI / 2);
    beamGeo.translate(0, 0, 4.5);
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xfff4cf,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.beam = new THREE.Mesh(beamGeo, this.beamMat);
    this.beam.position.set(0, 0.62, 1.9);
    this.beam.scale.set(0.85, 0.5, 1);
    this.group.add(this.beam);

    // --- Far gözleri (iki parlak kapsül) ---
    const lampGeo = new THREE.SphereGeometry(0.115, 10, 8);
    this.lampMat = new THREE.MeshBasicMaterial({ color: 0xfff8e0, transparent: true, opacity: 0.0, fog: false });
    this.lamps = new THREE.InstancedMesh(lampGeo, this.lampMat, 2);
    this.lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.lamps);
    this._matrix = new THREE.Matrix4();
    this._lampPositions = [
      new THREE.Vector3(0.62, 0.62, 2.06),
      new THREE.Vector3(-0.62, 0.62, 2.06),
    ];
    this.setLampPositions([0.62, 0.62, 2.06], [-0.62, 0.62, 2.06]);

    // --- Gerçek ışık ---
    this.spot = new THREE.SpotLight(0xfff1cf, 0, 42, 0.52, 0.45, 1.1);
    this.spot.position.set(0, 0.72, 1.8);
    this.spot.target.position.set(0, 0.15, 16);
    this.spot.castShadow = false;
    this.group.add(this.spot);
    this.group.add(this.spot.target);

    this.on = false;
    this.nightFactor = 0;
  }

  setLampPositions(a, b) {
    const m = this._matrix;
    for (let i = 0; i < 2; i++) {
      const p = i === 0 ? a : b;
      m.makeTranslation(p[0], p[1], p[2]);
      this.lamps.setMatrixAt(i, m);
    }
    this.lamps.instanceMatrix.needsUpdate = true;
  }

  /** Gece fazına göre ışık şiddeti (farlar açık + gece → en güçlü). */
  update({ on, nightFactor, dt = 1 / 60 }) {
    this.on = !!on;
    this.nightFactor = Math.max(0, Math.min(1, nightFactor || 0));

    const targetOpacity = this.on ? 0.16 + this.nightFactor * 0.5 : 0.0;
    const targetIntensity = this.on ? 1.1 + this.nightFactor * 3.4 : 0;
    const k = Math.min(1, dt * 9);

    this.beamMat.opacity += (targetOpacity - this.beamMat.opacity) * k;
    this.lampMat.opacity += ((this.on ? 1 : 0) - this.lampMat.opacity) * k;
    this.spot.intensity += (targetIntensity - this.spot.intensity) * k;

    // Far gözleri yalnızca yanarken çizilir (boşuna çizim yok)
    this.lamps.visible = this.lampMat.opacity > 0.02;
    this.beam.visible = this.beamMat.opacity > 0.01;
  }

  /** Aracın konumuna yerleş (araç gövdesine bağlıysa gerekmez). */
  attachTo(vehicleGroup) {
    if (this.group.parent) this.group.parent.remove(this.group);
    vehicleGroup.add(this.group);
  }
}

/**
 * Gece katsayısı: gündüz 0, gece 1. Sahne ışığı/parlaklık değerinden türetilir.
 * `sunIntensity` 2.45 (öğlen) → 0.34 (gece).
 */
export function nightFactorFromSun(sunIntensity) {
  const t = (Number(sunIntensity) - 0.6) / 1.8; // 0.6 → 0, 2.4 → 1
  return Math.max(0, Math.min(1, 1 - t));
}
