/**
 * HOT DRİFT — Prosedürel araç gövdeleri.
 *
 * GLB'si olmayan araçlar (Sketchfab'dan eklenen M2 Widebody, AE-86, R35 PRO)
 * için çalışma zamanında üretilen gövdeler. Amaç: oyunun hiçbir araçta
 * "kutu araba" göstermemesi, tekerlek riginin (Steer_/Spin_) her zaman hazır
 * olması ve duman/lastik izinin doğru pivotlardan çıkması.
 */
import * as THREE from "three";

/**
 * Prosedürel gövdenin tekerlek pivotları (cars_meta.json yoksa kullanılır).
 * Geniş gövdelerde tekerlekler biraz daha dışarıda ve uzun dingil mesafesinde.
 */
const WHEEL_LAYOUT = {
  widebody: { x: 1.02, z: 1.46 },
  drift: { x: 0.98, z: 1.42 },
  retro: { x: 0.84, z: 1.28 },
  super: { x: 0.94, z: 1.42 },
  coupe: { x: 0.94, z: 1.42 },
};

export function buildFallbackCarModel(carItem) {
  const group = new THREE.Group();
  group.name = "FallbackCarRoot";
  const baseColor = carItem?.defaultPaint || carItem?.accent || "#e2e8f0";
  const bodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(baseColor),
    metalness: carItem?.fallbackShape ? 0.72 : 0.45,
    roughness: carItem?.fallbackShape ? 0.24 : 0.38,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x0b1220,
    metalness: 0.6,
    roughness: 0.2,
  });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9 });

  if (carItem?.fallbackShape) {
    // GLB'si olmayan araçlar (ör. Sketchfab modelleri): siluete uygun prosedürel gövde
    addSupercarBody(group, carItem.fallbackShape, bodyMat, glassMat);
  } else {
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.62, 4.35), bodyMat);
    body.position.y = 0.62;
    body.castShadow = body.receiveShadow = true;
    group.add(body);

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.52, 2.1), glassMat);
    cabin.position.set(0, 1.12, -0.15);
    cabin.castShadow = true;
    group.add(cabin);
  }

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
  const layout = WHEEL_LAYOUT[carItem?.fallbackShape] || { x: 0.86, z: 1.36 };
  const wheelX = layout.x;
  const wheelZ = layout.z;
  makeWheel("FL", wheelX, wheelZ, true);
  makeWheel("FR", -wheelX, wheelZ, true);
  makeWheel("RL", wheelX, -wheelZ, false);
  makeWheel("RR", -wheelX, -wheelZ, false);
  return group;
}

/**
 * Prosedürel araç gövdesi.
 * GLB'si olmayan araçlar için "kutu araba" yerine tanınabilir bir siluet üretir:
 *   • drifting / drift  → BMW M2 Widebody: geniş çamurluk, büyük kanat
 *   • retro             → AE-86: ince, köşeli, hafif hatchback
 *   • widebody          → R35 PRO: kaslı GT-R, dev kanat
 *   • super / coupe     → eski şekiller (yedek uyumluluk)
 * Tekerlek pivotları (Steer_/Spin_) dışarıda eklenir, bu yüzden burada yok.
 */
function addSupercarBody(group, shape, bodyMat, glassMat) {
  const isSuper = shape === "super";
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0x0b1220,
    metalness: 0.55,
    roughness: 0.42,
  });
  const lightMat = new THREE.MeshStandardMaterial({
    color: isSuper ? 0xfff3c4 : 0xffffff,
    emissive: isSuper ? 0xffd166 : 0xdbeafe,
    emissiveIntensity: 0.6,
    roughness: 0.35,
  });
  const tailMat = new THREE.MeshStandardMaterial({
    color: 0xff2a54,
    emissive: 0xff2a54,
    emissiveIntensity: 0.85,
    roughness: 0.4,
  });

  const addMesh = (geo, mat, x, y, z, rotX = 0) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.x = rotX;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  if (isSuper) {
    // Uzun, alçak kama gövde + ön splitter + arka difüzör
    addMesh(new THREE.BoxGeometry(1.98, 0.34, 4.42), bodyMat, 0, 0.5, 0);
    addMesh(new THREE.BoxGeometry(1.9, 0.22, 1.5), bodyMat, 0, 0.72, 1.25, 0.06); // kaput eğimi
    addMesh(new THREE.BoxGeometry(1.78, 0.4, 1.5), glassMat, 0, 0.92, -0.15); // kabin camı
    addMesh(new THREE.BoxGeometry(1.84, 0.16, 1.2), bodyMat, 0, 0.86, -1.0); // motor kapağı
    addMesh(new THREE.BoxGeometry(1.96, 0.1, 0.5), accentMat, 0, 0.36, 2.16); // ön splitter
    addMesh(new THREE.BoxGeometry(1.7, 0.12, 0.55), accentMat, 0, 0.62, -2.12); // difüzör
    addMesh(new THREE.BoxGeometry(1.7, 0.06, 0.35), accentMat, 0, 1.06, -1.98); // arka kanat
    addMesh(new THREE.BoxGeometry(0.1, 0.24, 0.14), accentMat, 0.82, 0.85, -1.95);
    addMesh(new THREE.BoxGeometry(0.1, 0.24, 0.14), accentMat, -0.82, 0.85, -1.95);
    // Farlar (Y biçimli LED hissi) + stop lambaları
    addMesh(new THREE.BoxGeometry(0.44, 0.12, 0.1), lightMat, 0.62, 0.72, 2.2);
    addMesh(new THREE.BoxGeometry(0.44, 0.12, 0.1), lightMat, -0.62, 0.72, 2.2);
    addMesh(new THREE.BoxGeometry(0.52, 0.1, 0.08), tailMat, 0.6, 0.74, -2.22);
    addMesh(new THREE.BoxGeometry(0.52, 0.1, 0.08), tailMat, -0.6, 0.74, -2.22);
  } else if (shape === "drift" || shape === "widebody") {
    // BMW M2 Widebody / R35 PRO: kaslı gövde + geniş çamurluk + büyük kanat
    const isWide = shape === "widebody";
    addMesh(new THREE.BoxGeometry(isWide ? 2.0 : 1.92, 0.5, isWide ? 4.42 : 4.3), bodyMat, 0, 0.6, 0);
    addMesh(new THREE.BoxGeometry(1.68, 0.34, 1.3), bodyMat, 0, 0.86, 1.28, 0.1); // ön kaput
    addMesh(new THREE.BoxGeometry(isWide ? 1.56 : 1.5, 0.46, 1.85), glassMat, 0, 1.02, -0.2); // kabin
    addMesh(new THREE.BoxGeometry(1.6, 0.2, 1.1), bodyMat, 0, 0.96, -1.22, -0.12); // arka cam
    // Geniş çamurluklar (widebody hissi)
    addMesh(new THREE.BoxGeometry(isWide ? 2.18 : 2.1, 0.3, isWide ? 1.1 : 1.0), bodyMat, 0, 0.6, 1.4);
    addMesh(new THREE.BoxGeometry(isWide ? 2.2 : 2.12, 0.32, isWide ? 1.2 : 1.1), bodyMat, 0, 0.6, -1.4);
    // Ön splitter + difüzör
    addMesh(new THREE.BoxGeometry(1.98, 0.09, 0.4), accentMat, 0, 0.36, isWide ? 2.22 : 2.14);
    addMesh(new THREE.BoxGeometry(1.8, 0.12, 0.46), accentMat, 0, 0.6, isWide ? -2.22 : -2.14);
    // Büyük yarış kanadı (R35'te daha geniş)
    addMesh(new THREE.BoxGeometry(isWide ? 1.92 : 1.74, 0.07, 0.4), accentMat, 0, isWide ? 1.24 : 1.18, -1.96);
    addMesh(new THREE.BoxGeometry(0.09, 0.3, 0.16), accentMat, 0.78, isWide ? 1.08 : 1.02, -1.96);
    addMesh(new THREE.BoxGeometry(0.09, 0.3, 0.16), accentMat, -0.78, isWide ? 1.08 : 1.02, -1.96);
    // Farlar + stop bandı
    addMesh(new THREE.BoxGeometry(0.46, 0.13, 0.1), lightMat, 0.58, 0.74, isWide ? 2.16 : 2.08);
    addMesh(new THREE.BoxGeometry(0.46, 0.13, 0.1), lightMat, -0.58, 0.74, isWide ? 2.16 : 2.08);
    addMesh(new THREE.BoxGeometry(1.45, 0.1, 0.08), tailMat, 0, 0.8, -(isWide ? 2.18 : 2.1));
  } else if (shape === "retro") {
    // AE-86: ince, köşeli, hafif hatchback (pop-up farlar + ince stoplar)
    addMesh(new THREE.BoxGeometry(1.66, 0.42, 3.95), bodyMat, 0, 0.56, 0);
    addMesh(new THREE.BoxGeometry(1.58, 0.26, 1.35), bodyMat, 0, 0.8, 1.12, 0.03); // ön kaput
    addMesh(new THREE.BoxGeometry(1.44, 0.4, 1.6), glassMat, 0, 0.94, -0.1); // kabin
    addMesh(new THREE.BoxGeometry(1.5, 0.16, 1.0), bodyMat, 0, 0.84, -1.25, -0.08); // hatch
    addMesh(new THREE.BoxGeometry(1.72, 0.18, 0.8), bodyMat, 0, 0.58, 1.3); // ön çamurluk
    addMesh(new THREE.BoxGeometry(1.74, 0.2, 0.9), bodyMat, 0, 0.58, -1.3); // arka çamurluk
    addMesh(new THREE.BoxGeometry(1.66, 0.07, 0.26), accentMat, 0, 0.36, 1.82); // ön lip
    addMesh(new THREE.BoxGeometry(0.8, 0.07, 0.24), accentMat, 0, 0.78, -1.9); // küçük kanat
    // Pop-up farlar ve ince stop bandı
    addMesh(new THREE.BoxGeometry(0.4, 0.08, 0.34), lightMat, 0.5, 0.72, 1.76);
    addMesh(new THREE.BoxGeometry(0.4, 0.08, 0.34), lightMat, -0.5, 0.72, 1.76);
    addMesh(new THREE.BoxGeometry(1.4, 0.09, 0.07), tailMat, 0, 0.7, -1.96);
  } else {
    // 911: yuvarlak hatlı ön, geniş çamurluklar, arkaya akan tavan
    addMesh(new THREE.BoxGeometry(1.9, 0.46, 3.35), bodyMat, 0, 0.58, -0.1);
    addMesh(new THREE.BoxGeometry(1.72, 0.3, 1.35), bodyMat, 0, 0.84, 1.35, 0.14); // ön kaput
    addMesh(new THREE.BoxGeometry(1.52, 0.44, 1.9), glassMat, 0, 1.02, -0.25); // cam kabin
    addMesh(new THREE.BoxGeometry(1.6, 0.22, 1.05), bodyMat, 0, 0.94, -1.25, -0.16); // fastback
    addMesh(new THREE.BoxGeometry(1.96, 0.24, 0.9), bodyMat, 0, 0.62, 1.5); // ön çamurluk
    addMesh(new THREE.BoxGeometry(1.98, 0.26, 1.0), bodyMat, 0, 0.62, -1.35); // arka çamurluk
    addMesh(new THREE.BoxGeometry(1.7, 0.08, 0.3), accentMat, 0, 0.4, 1.92); // ön lip
    addMesh(new THREE.BoxGeometry(0.9, 0.1, 0.28), accentMat, 0, 0.8, -1.92); // arka kanat
    // Yuvarlak farlar + ince stop bandı (911 imzası)
    addMesh(new THREE.CylinderGeometry(0.17, 0.17, 0.1, 16), lightMat, 0.6, 0.76, 1.86, Math.PI / 2);
    addMesh(new THREE.CylinderGeometry(0.17, 0.17, 0.1, 16), lightMat, -0.6, 0.76, 1.86, Math.PI / 2);
    addMesh(new THREE.BoxGeometry(1.5, 0.08, 0.08), tailMat, 0, 0.8, -1.86);
  }
}

export function proceduralWheels(carItem) {
  const layout = WHEEL_LAYOUT[carItem?.fallbackShape] || { x: 0.86, z: 1.36 };
  const mk = (sx, sz) => ({ pivot: [sx * layout.x, 0.3, sz * layout.z], radius: 0.33 });
  return { FL: mk(1, 1), FR: mk(-1, 1), RL: mk(1, -1), RR: mk(-1, -1) };
}
