import * as THREE from "three";

function makeSmokeTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  g.addColorStop(0.0, "rgba(248, 250, 252, 0.72)");
  g.addColorStop(0.42, "rgba(226, 232, 240, 0.42)");
  g.addColorStop(0.75, "rgba(203, 213, 225, 0.14)");
  g.addColorStop(1.0, "rgba(203, 213, 225, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  return tex;
}

function makeFlameTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
  g.addColorStop(0.3, "rgba(56, 189, 248, 0.95)");
  g.addColorStop(0.65, "rgba(249, 115, 22, 0.65)");
  g.addColorStop(1.0, "rgba(249, 115, 22, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

export class DriftVFX {
  constructor(scene) {
    this.scene = scene;

    // 1. Pooled Tire Smoke Sprites
    this.smokeTex = makeSmokeTexture();
    this.smokePool = [];
    this.smokeIdx = 0;
    this.smokeEmitAcc = 0;
    const MAX_SMOKE = 160;
    for (let i = 0; i < MAX_SMOKE; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.smokeTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      scene.add(sp);
      this.smokePool.push({
        sprite: sp,
        age: 99,
        life: 1.0,
        vx: 0,
        vy: 0,
        vz: 0,
        startScale: 0.6,
        endScale: 3.4,
        maxAlpha: 0.4,
      });
    }

    // 2. Dynamic Skid Marks Ring Buffer Mesh
    this.maxSkidQuads = 900;
    this.skidQuadCursor = 0;
    const skidPositions = new Float32Array(this.maxSkidQuads * 6 * 3);
    this.skidGeom = new THREE.BufferGeometry();
    this.skidGeom.setAttribute("position", new THREE.BufferAttribute(skidPositions, 3));
    this.skidGeom.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 5000);
    const skidMat = new THREE.MeshBasicMaterial({
      color: 0x111317,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      side: THREE.DoubleSide,
    });
    this.skidMesh = new THREE.Mesh(this.skidGeom, skidMat);
    this.skidMesh.frustumCulled = false;
    scene.add(this.skidMesh);

    this.prevTireWorld = {
      RL: null,
      RR: null,
    };

    // 3. Exhaust Flame Sprites & Sparks
    this.flameTex = makeFlameTexture();
    this.sparks = [];
    const MAX_SPARKS = 55;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.flameTex,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      scene.add(sp);
      this.sparks.push({
        sprite: sp,
        age: 99,
        life: 0.25,
        vx: 0,
        vy: 0,
        vz: 0,
        scale: 0.5,
      });
    }
    this.sparkCursor = 0;
  }

  resetSkidHistory() {
    this.prevTireWorld.RL = null;
    this.prevTireWorld.RR = null;
  }

  /**
   * CHUNK: oyuncu bir chunk'tan çıktığında eski lastik izlerini ve dumanı
   * temizler. Böylece çizilen parça sayısı sabit kalır (GPU'da birikmez),
   * uzakta kalan izler için vertex işlenmez.
   */
  clearChunkEffects({ smoke = true } = {}) {
    this.skidQuadCursor = 0;
    const attr = this.skidGeom?.attributes?.position;
    if (attr) {
      attr.array.fill(0);
      attr.needsUpdate = true;
    }
    // Duman sprite'larını geri dönüşüme al
    if (smoke && this.smokePool) {
      for (const p of this.smokePool) {
        p.age = 99;
        if (p.sprite) {
          p.sprite.visible = false;
          if (p.sprite.material) p.sprite.material.opacity = 0;
        }
      }
    }
    this.resetSkidHistory();
  }

  _spawnSmoke(x, y, z, vx, vz, intensity) {
    const p = this.smokePool[this.smokeIdx];
    this.smokeIdx = (this.smokeIdx + 1) % this.smokePool.length;
    p.age = 0;
    p.life = 0.85 + Math.random() * 0.65;
    p.vx = vx * 0.16 + (Math.random() - 0.5) * 1.4;
    p.vy = 0.75 + Math.random() * 0.9;
    p.vz = vz * 0.16 + (Math.random() - 0.5) * 1.4;
    p.startScale = 0.55 + intensity * 0.35;
    p.endScale = 2.6 + intensity * 2.4;
    p.maxAlpha = Math.min(0.52, 0.18 + intensity * 0.28);
    p.sprite.position.set(x, y + 0.16, z);
    p.sprite.scale.setScalar(p.startScale);
    p.sprite.material.opacity = p.maxAlpha;
    p.sprite.material.rotation = Math.random() * Math.PI * 2;
    p.sprite.visible = true;
  }

  _addSkidSegment(p0, p1, halfWidth = 0.16) {
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.08 || len > 3.5) return;

    const rx = (-dz / len) * halfWidth;
    const rz = (dx / len) * halfWidth;

    const attr = this.skidGeom.attributes.position;
    const arr = attr.array;
    const base = this.skidQuadCursor * 18;
    this.skidQuadCursor = (this.skidQuadCursor + 1) % this.maxSkidQuads;

    const y0 = p0.y + 0.03;
    const y1 = p1.y + 0.03;

    // Triangle 1
    arr[base + 0] = p0.x - rx; arr[base + 1] = y0; arr[base + 2] = p0.z - rz;
    arr[base + 3] = p0.x + rx; arr[base + 4] = y0; arr[base + 5] = p0.z + rz;
    arr[base + 6] = p1.x + rx; arr[base + 7] = y1; arr[base + 8] = p1.z + rz;
    // Triangle 2
    arr[base + 9]  = p0.x - rx; arr[base + 10] = y0; arr[base + 11] = p0.z - rz;
    arr[base + 12] = p1.x + rx; arr[base + 13] = y1; arr[base + 14] = p1.z + rz;
    arr[base + 15] = p1.x - rx; arr[base + 16] = y1; arr[base + 17] = p1.z - rz;

    attr.needsUpdate = true;
  }

  spawnExhaustFlame(worldPos, carDirX, carDirZ, isNitro = false) {
    const s = this.sparks[this.sparkCursor];
    this.sparkCursor = (this.sparkCursor + 1) % this.sparks.length;
    s.age = 0;
    s.life = isNitro ? 0.11 : 0.16;
    s.vx = -carDirX * (8 + Math.random() * 5);
    s.vy = (Math.random() - 0.3) * 1.2;
    s.vz = -carDirZ * (8 + Math.random() * 5);
    s.scale = isNitro ? 0.62 : 0.78;
    s.sprite.position.copy(worldPos);
    s.sprite.scale.setScalar(s.scale);
    s.sprite.material.opacity = 0.95;
    s.sprite.visible = true;
  }

  spawnWallSparks(x, y, z, count = 8) {
    for (let i = 0; i < count; i++) {
      const s = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % this.sparks.length;
      s.age = 0;
      s.life = 0.22 + Math.random() * 0.22;
      s.vx = (Math.random() - 0.5) * 11.0;
      s.vy = 1.5 + Math.random() * 5.5;
      s.vz = (Math.random() - 0.5) * 11.0;
      s.scale = 0.26 + Math.random() * 0.22;
      s.sprite.position.set(x, y, z);
      s.sprite.scale.setScalar(s.scale);
      s.sprite.material.opacity = 1.0;
      s.sprite.visible = true;
    }
  }

  update(dt, physics, carGroup, carCatalogItem, wheelMeta, handbrakeActive) {
    const sliding =
      physics.isDrifting ||
      (handbrakeActive && physics.speed > 4.5) ||
      (physics.rpm > 6500 && physics.speed > 2.0 && physics.driftAngleDeg > 8);

    // Compute world rear tire contact positions
    if (carGroup && wheelMeta) {
      const rlPivot = wheelMeta.RL?.pivot || [0.8, 0.3, -1.3];
      const rrPivot = wheelMeta.RR?.pivot || [-0.8, 0.3, -1.3];

      const rlWorld = new THREE.Vector3(rlPivot[0], 0.02, rlPivot[2]).applyMatrix4(carGroup.matrixWorld);
      const rrWorld = new THREE.Vector3(rrPivot[0], 0.02, rrPivot[2]).applyMatrix4(carGroup.matrixWorld);

      if (sliding) {
        const intensity = Math.min(1.3, physics.driftAngleDeg / 38.0 + (handbrakeActive ? 0.35 : 0));
        this.smokeEmitAcc += dt * (28 + intensity * 38);
        while (this.smokeEmitAcc >= 1.0) {
          this.smokeEmitAcc -= 1.0;
          this._spawnSmoke(rlWorld.x, rlWorld.y, rlWorld.z, physics.vx, physics.vz, intensity);
          this._spawnSmoke(rrWorld.x, rrWorld.y, rrWorld.z, physics.vx, physics.vz, intensity);
        }

        if (this.prevTireWorld.RL) {
          this._addSkidSegment(this.prevTireWorld.RL, rlWorld);
          this._addSkidSegment(this.prevTireWorld.RR, rrWorld);
        }
        this.prevTireWorld.RL = rlWorld.clone();
        this.prevTireWorld.RR = rrWorld.clone();
      } else {
        this.prevTireWorld.RL = null;
        this.prevTireWorld.RR = null;
      }

      // Exhaust backfire / nitro flames
      if ((physics.justBackfired || physics.nitroActive) && carCatalogItem?.exhausts) {
        const fwdX = Math.sin(physics.heading);
        const fwdZ = Math.cos(physics.heading);
        for (const ex of carCatalogItem.exhausts) {
          const exWorld = new THREE.Vector3(ex[0], ex[1], ex[2]).applyMatrix4(carGroup.matrixWorld);
          this.spawnExhaustFlame(exWorld, fwdX, fwdZ, physics.nitroActive);
        }
      }
    }

    // Wall collision sparks
    if (physics.lastWallHit?.hit && physics.speed > 6.5) {
      this.spawnWallSparks(
        physics.lastWallHit.contactX,
        physics.lastWallHit.contactY,
        physics.lastWallHit.contactZ,
        4
      );
    }

    // Update smoke sprites
    for (let i = 0; i < this.smokePool.length; i++) {
      const p = this.smokePool[i];
      if (!p.sprite.visible) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.sprite.visible = false;
        continue;
      }
      const t = p.age / p.life;
      p.sprite.position.x += p.vx * dt;
      p.sprite.position.y += p.vy * dt;
      p.sprite.position.z += p.vz * dt;
      p.vx *= 0.96;
      p.vz *= 0.96;
      const sc = p.startScale + (p.endScale - p.startScale) * Math.pow(t, 0.7);
      p.sprite.scale.setScalar(sc);
      p.sprite.material.opacity = p.maxAlpha * (1.0 - t) * (1.0 - t);
    }

    // Update sparks / flames
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i];
      if (!s.sprite.visible) continue;
      s.age += dt;
      if (s.age >= s.life) {
        s.sprite.visible = false;
        continue;
      }
      const t = s.age / s.life;
      s.sprite.position.x += s.vx * dt;
      s.sprite.position.y += s.vy * dt;
      s.sprite.position.z += s.vz * dt;
      s.vy -= 9.8 * dt;
      s.sprite.scale.setScalar(s.scale * (1.0 - t * 0.55));
      s.sprite.material.opacity = 1.0 - t;
    }
  }
}
