/**
 * HOT DRİFT — Prosedürel araç gövdeleri.
 *
 * GLB'si olmayan araçlar (ör. Sketchfab'dan eklenen Aventador / 911) için
 * çalışma zamanında üretilen gövdeler. Amaç: oyunun hiçbir araçta "kutu araba"
 * göstermemesi, tekerlek riginin (Steer_/Spin_) her zaman hazır olması ve
 * duman/lastik izinin doğru pivotlardan çıkması.
 */
import * as THREE from "three";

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
  const wheelX = carItem?.fallbackShape ? 0.94 : 0.86;
  const wheelZ = carItem?.fallbackShape ? 1.42 : 1.36;
  makeWheel("FL", wheelX, wheelZ, true);
  makeWheel("FR", -wheelX, wheelZ, true);
  makeWheel("RL", wheelX, -wheelZ, false);
  makeWheel("RR", -wheelX, -wheelZ, false);
  return group;
}

/**
 * Prosedürel süper spor / coupe gövdesi.
 * GLB'si olmayan araçlar için "kutu araba" yerine tanınabilir bir siluet üretir:
 *   • super → Aventador: alçak, köşeli, orta motorlu kama
 *   • coupe → 911: yuvarlak hatlı, arkaya eğimli fastback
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

/** Prosedürel gövdenin tekerlek pivotları (cars_meta.json yoksa kullanılır). */
export function proceduralWheels(carItem) {
  const x = carItem?.fallbackShape ? 0.94 : 0.86;
  const z = carItem?.fallbackShape ? 1.42 : 1.36;
  const mk = (sx, sz) => ({ pivot: [sx * x, 0.3, sz * z], radius: 0.33 });
  return { FL: mk(1, 1), FR: mk(-1, 1), RL: mk(1, -1), RR: mk(-1, -1) };
}
