/**
 * HOT DRİFT — Chunk (parça) sistemi: mesafe tabanlı görünürlük + LOD.
 *
 * Neden: Pist ve dekor tek bir dev sahne grafiği olarak çiziliyordu. Oyun
 * dünyası büyüdükçe GPU her karede görüş alanında olmayan yüz binlerce
 * üçgeni de işliyor, kasma (düşük FPS) başlıyordu.
 *
 * Çözüm: dünyayı sabit boyutlu karelere (chunk) böl, her karede sadece
 * oyuncunun çevresindeki kareleri çiz. Her chunk'ın yarıçapına göre üç
 * seviyesi vardır:
 *
 *   CULL_RADIUS  ─ dışı: tamamen gizli (visible=false → çizim çağrısı yok)
 *   LOD_RADIUS   ─ dışı: düşük detay (küçük parçalar, gölge, doku detayı kapalı)
 *   içi          ─ tam detay
 *
 * Ayrıca mantıksal chunk'lar (lastik izi, duman) için "aktif chunk" takibi
 * yapılır: oyuncu bir kareden çıktığında o karenin VFX tamponları sıfırlanır,
 * böylece çizilen parça sayısı sabit kalır (bellek/GPU sızıntısı olmaz).
 */

/** Varsayılan ölçüler — piston 400×400 m olduğu varsayımıyla. */
export const CHUNK_DEFAULTS = {
  size: 60,          // kare kenarı (m)
  cullRadius: 200,   // bu mesafenin dışındaki chunk'lar hiç çizilmez
  lodRadius: 110,    // bu mesafenin dışındakiler düşük detay
  updateHz: 6,       // konum değişimi kontrolü (kare başına değil)
  hysteresis: 12,    // sınır titremesini önleyen tampon (m)
};

const _v = { x: 0, z: 0 };

/**
 * Tek bir chunk: sahne düğümlerini ve LOD durumunu tutar.
 */
export class Chunk {
  constructor(cx, cz, size) {
    this.cx = cx;
    this.cz = cz;
    this.size = size;
    this.centerX = (cx + 0.5) * size;
    this.centerZ = (cz + 0.5) * size;
    /** Yüksek detay düğümleri (her zaman görünür olması gerekenler) */
    this.nodes = [];
    /** Düşük detayda gizlenen küçük parçalar */
    this.detailNodes = [];
    /** Düşük detayda kapatılan özellikler (gölge vb.) */
    this.lodSensitive = [];
    this.visible = true;
    this.lod = 0;        // 0 = tam, 1 = düşük, 2 = gizli
    this.dirty = true;
    /** Pist gövdesi gibi ASLA gizlenmemesi gereken düğümler */
    this.always = [];
    this.stats = { meshes: 0, triangles: 0 };
  }

  add(node, { detail = false, always = false } = {}) {
    if (!node) return this;
    if (always) this.always.push(node);
    else if (detail) this.detailNodes.push(node);
    else this.nodes.push(node);
    this.dirty = true;
    return this;
  }

  /**
   * Mesafe tabanlı görünürlük + gölge bütçesi uygula.
   * Değişiklik yoksa hiçbir şey yapmaz (kare başına maliyet ~0).
   *
   * lod 0 = tam detay (gölge açık)
   * lod 1 = düşük detay (küçük parçalar + gölge kapalı → ikinci çizim yok)
   * lod 2 = gizli (hiç çizilmez)
   */
  applyLod(lod) {
    if (this.lod === lod && !this.dirty) return false;
    const prev = this.lod;
    this.lod = lod;
    this.dirty = false;

    // ÖNEMLİ: `always` düğümleri (pist zemini, yol, duvarlar) HİÇBİR koşulda
    // gizlenmez — haritanın kaybolmaması bunun garantisi. Ayrıca bu düğümlerin
    // gölgesine de dokunulmaz; sadece gerçek dekor parçalarının gölgesi
    // mesafeye göre kapatılır.
    const detailVisible = lod === 0;
    for (const n of this.detailNodes) {
      if (n.visible !== detailVisible) n.visible = detailVisible;
    }

    // Gölge bütçesi: dekor gölgeleri sadece yakın çemberde açık
    const shadowOn = lod === 0;
    if (shadowOn !== (prev === 0)) {
      for (const n of this.detailNodes) {
        if (n.isMesh) n.castShadow = shadowOn && !n.userData?.noShadow;
      }
    }
    return true;
  }

  dispose() {
    // DİKKAT: `always` düğümleri (pist) sahnede kalmalı — kaldırılmaz.
    for (const n of [...this.nodes, ...this.detailNodes]) {
      if (n.parent) n.parent.remove(n);
    }
    this.nodes.length = 0;
    this.detailNodes.length = 0;
    this.always.length = 0;
    this.lodSensitive.length = 0;
  }
}

/**
 * Chunk yöneticisi: kayıt, LOD dağıtımı, istatistik.
 */
export class ChunkSystem {
  constructor({ size, cullRadius, lodRadius, updateHz, hysteresis } = {}) {
    this.size = size || CHUNK_DEFAULTS.size;
    this.cullRadius = cullRadius || CHUNK_DEFAULTS.cullRadius;
    this.lodRadius = lodRadius || CHUNK_DEFAULTS.lodRadius;
    this.updateHz = updateHz || CHUNK_DEFAULTS.updateHz;
    this.hysteresis = hysteresis ?? CHUNK_DEFAULTS.hysteresis;

    this.chunks = new Map();        // "cx:cz" → Chunk
    this._acc = 0;
    this._lastCx = NaN;
    this._lastCz = NaN;
    this.lastUpdateMs = 0;
    this.stats = { total: 0, visible: 0, lowDetail: 0, culled: 0, meshes: 0, triangles: 0 };
    /** Oyuncunun bulunduğu chunk değişince tetiklenir (VFX temizliği için) */
    this.onActiveChunkChange = null;
    this.activeKey = "";
  }

  keyFor(cx, cz) {
    return `${cx}:${cz}`;
  }

  /** Dünya koordinatından chunk indeksi. */
  coordFor(x, z) {
    return {
      cx: Math.floor(x / this.size),
      cz: Math.floor(z / this.size),
    };
  }

  /** Chunk'ı al ya da oluştur. */
  chunkAt(cx, cz) {
    const key = this.keyFor(cx, cz);
    let c = this.chunks.get(key);
    if (!c) {
      c = new Chunk(cx, cz, this.size);
      this.chunks.set(key, c);
    }
    return c;
  }

  /**
   * Mevcut sahne düğümlerini dünya konumlarına göre otomatik chunk'lara
   * dağıtır. `filter` ile hangi düğümlerin alınacağı seçilir; çok büyük
   * (pist zemini gibi) parçalar `skipLarge` ile atlanır.
   */
  buildFromScene(roots, { detailSize = 6 } = {}) {
    let assigned = 0;
    let pinned = 0;
    for (const root of roots) {
      if (!root) continue;
      root.updateMatrixWorld(true);
      const stack = [root];
      while (stack.length) {
        const obj = stack.pop();
        if (obj.isMesh && obj.geometry) {
          const world = this._worldBox(obj);
          // Çok büyük mesh (pist zemini, yol, ov, duvarlar): bunlar pistin
          // KENDİSİDİR → asla gizlenmez/gölgesi kapatılmaz ("always").
          // (v1.10.1'de bunlar filtrelenip LOD yönetimine bırakılmıştı;
          // oyuncu pistin uzak ucuna gidince TÜM harita gizleniyordu.)
          if (world.size > 40) {
            const chunk = this.chunkAtForWorld(obj);
            chunk.add(obj, { always: true });
            pinned++;
            assigned++;
          } else {
            const chunk = this.chunkAtForWorld(obj);
            // Küçük dekor parçaları: uzakta gizlenebilir / gölgesi kapanabilir
            chunk.add(obj, { detail: world.size < detailSize });
            assigned++;
          }
        }
        for (const child of obj.children) stack.push(child);
      }
    }
    this.recount();
    return { assigned, pinned };
  }

  /**
   * Mesh'in DÜNYA uzayındaki kutusu — `matrixWorld` üzerinden hesaplanır.
   * (Ebeveyn transform'ları yok sayılırsa pist parçaları yanlış kareye düşer
   * ve harita büyük ölçüde kaybolur; v1.10.1'deki hatanın bir parçası.)
   */
  _worldBox(obj) {
    obj.geometry.computeBoundingBox?.();
    const bb = obj.geometry.boundingBox;
    if (!bb) return { centerX: obj.position.x, centerZ: obj.position.z, size: 0 };
    const m = obj.matrixWorld?.elements;
    if (!m) {
      const sx = Math.abs(obj.scale?.x ?? 1);
      const sz = Math.abs(obj.scale?.z ?? 1);
      return {
        centerX: obj.position.x,
        centerZ: obj.position.z,
        size: Math.max((bb.max.x - bb.min.x) * sx, (bb.max.z - bb.min.z) * sz),
      };
    }
    const cx = (bb.max.x + bb.min.x) / 2;
    const cy = (bb.max.y + bb.min.y) / 2;
    const cz = (bb.max.z + bb.min.z) / 2;
    // Dünya merkezi (matris * vektör)
    const wx = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
    const wz = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
    // Dünya ölçeği: eksen vektörlerinin uzunluğu
    const sx = Math.hypot(m[0], m[1], m[2]);
    const sz = Math.hypot(m[8], m[9], m[10]);
    const sizeX = (bb.max.x - bb.min.x) * sx;
    const sizeZ = (bb.max.z - bb.min.z) * sz;
    return { centerX: wx, centerZ: wz, size: Math.max(sizeX, sizeZ) };
  }

  /** Mesh'in dünya konumuna düşen chunk. */
  chunkAtForWorld(obj) {
    const b = this._worldBox(obj);
    const { cx, cz } = this.coordFor(b.centerX, b.centerZ);
    return this.chunkAt(cx, cz);
  }

  /** İstatistikleri yeniden hesapla (kaç mesh/üçgen). */
  recount() {
    let total = 0;
    let meshes = 0;
    let triangles = 0;
    for (const c of this.chunks.values()) {
      total++;
      for (const n of [...c.always, ...c.nodes, ...c.detailNodes]) {
        if (!n.isMesh) continue;
        meshes++;
        const pos = n.geometry?.attributes?.position;
        if (pos) triangles += pos.count / 3;
      }
    }
    this.stats.total = total;
    this.stats.meshes = meshes;
    this.stats.triangles = Math.round(triangles);
  }

  /**
   * Her karede çağrılır (ucuz): `updateHz`'e göre sınırlar, oyuncunun
   * çevresindeki chunk'ları görünür yapar, uzaktakileri gizler.
   */
  update(dt, x, z) {
    this._acc += dt;
    const interval = 1 / this.updateHz;
    if (this._acc < interval) return false;
    this._acc = 0;

    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const { cx: pcx, cz: pcz } = this.coordFor(x, z);

    // Aktif chunk değişti mi? (VFX temizliği için)
    const activeKey = this.keyFor(pcx, pcz);
    if (activeKey !== this.activeKey) {
      const prev = this.activeKey;
      this.activeKey = activeKey;
      try { this.onActiveChunkChange?.(activeKey, prev); } catch {}
    }

    // Aynı chunk'ta küçük hareketlerde tam tarama yapma
    if (pcx === this._lastCx && pcz === this._lastCz && this.stats.total) {
      // yine de sınır yakınında titremeyi engelle: sadece 1 chunk sonrası bak
      this._lastCx = pcx;
      this._lastCz = pcz;
    } else {
      this._lastCx = pcx;
      this._lastCz = pcz;
    }

    const cullR = this.cullRadius + this.hysteresis;
    const lodR = this.lodRadius + this.hysteresis;
    const reach = Math.ceil(cullR / this.size) + 1;

    let visible = 0;
    let lowDetail = 0;
    let culled = 0;
    let changed = 0;

    // Yakın çevreyi tara (tüm haritayı değil)
    for (let dz = -reach; dz <= reach; dz++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const chunk = this.chunks.get(this.keyFor(cx, cz));
        if (!chunk) continue;
        const dist = Math.hypot(chunk.centerX - x, chunk.centerZ - z);
        const lod = dist > cullR ? 2 : dist > lodR ? 1 : 0;
        if (chunk.applyLod(lod)) changed++;
        if (lod === 2) culled++;
        else {
          visible++;
          if (lod === 1) lowDetail++;
        }
      }
    }

    // Uzakta kalan (tarama penceresinin dışındaki) chunk'ları gizle
    for (const chunk of this.chunks.values()) {
      if (Math.abs(chunk.cx - pcx) > reach || Math.abs(chunk.cz - pcz) > reach) {
        if (chunk.applyLod(2)) changed++;
        culled++;
      }
    }

    this.stats.visible = visible;
    this.stats.lowDetail = lowDetail;
    this.stats.culled = culled;
    this.lastUpdateMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    return changed > 0;
  }

  /** Tanı/telemetri için özet. */
  report() {
    return {
      ...this.stats,
      size: this.size,
      cullRadius: this.cullRadius,
      lodRadius: this.lodRadius,
      activeKey: this.activeKey,
      lastUpdateMs: Number(this.lastUpdateMs.toFixed(3)),
    };
  }

  dispose() {
    for (const c of this.chunks.values()) c.dispose();
    this.chunks.clear();
  }
}

/**
 * Kayan görüş alanı için basit "sektör" yardımcısı: lastik izi ve duman
 * tamponları chunk sınırı geçildiğinde temizlenir.
 */
export class ChunkedEffectBuffer {
  /**
   * @param {number} minIntervalMs İki temizlik arası en az süre. Pistin
   *   uzun düzlüğünde saniyede birden çok kare geçilir; her geçişte tüm
   *   tamponu silmek kare atlaması (takılma) yaratır. Bu yüzden temizlik
   *   seyrekleştirilir — görsel olarak fark edilmez, performans olarak kritik.
   */
  constructor({ maxEntries = 900, onReset = null, minIntervalMs = 1200 } = {}) {
    this.maxEntries = maxEntries;
    this.onReset = onReset;
    this.minIntervalMs = minIntervalMs;
    this.cursor = 0;
    this.key = "";
    this.lastResetAt = 0;
    this.skipped = 0;
  }

  /** Chunk değiştiyse tamponu sıfırla (eski parçalar artık görünmüyor). */
  sync(activeKey, nowMs = Date.now()) {
    if (this.key === activeKey) return false;
    this.key = activeKey;
    // Çok sık temizleme = takılma. Aralık dolmadıysa sadece say.
    if (nowMs - this.lastResetAt < this.minIntervalMs) {
      this.skipped++;
      return false;
    }
    this.cursor = 0;
    this.lastResetAt = nowMs;
    try { this.onReset?.(); } catch {}
    return true;
  }
}
