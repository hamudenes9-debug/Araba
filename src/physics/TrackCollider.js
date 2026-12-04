const CELL_SIZE = 6.0;

function cellKey(cx, cz) {
  return ((cx + 4096) << 13) | ((cz + 4096) & 0x1fff);
}

export class TrackCollider {
  constructor(arrayBuffer, trackMeta) {
    this.meta = trackMeta;
    const header = new Uint32Array(arrayBuffer, 0, 2);
    this.nGround = header[0];
    this.nWall = header[1];

    const groundFloats = this.nGround * 10;
    const wallFloats = this.nWall * 12;
    this.groundData = new Float32Array(arrayBuffer, 8, groundFloats);
    this.wallData = new Float32Array(arrayBuffer, 8 + groundFloats * 4, wallFloats);

    this.groundGrid = new Map();
    this.wallGrid = new Map();

    this._buildGroundGrid();
    this._buildWallGrid();
  }

  _buildGroundGrid() {
    const gd = this.groundData;
    for (let i = 0; i < this.nGround; i++) {
      const b = i * 10;
      const x0 = gd[b], z0 = gd[b + 2];
      const x1 = gd[b + 3], z1 = gd[b + 5];
      const x2 = gd[b + 6], z2 = gd[b + 8];

      const minCx = Math.floor(Math.min(x0, x1, x2) / CELL_SIZE);
      const maxCx = Math.floor(Math.max(x0, x1, x2) / CELL_SIZE);
      const minCz = Math.floor(Math.min(z0, z1, z2) / CELL_SIZE);
      const maxCz = Math.floor(Math.max(z0, z1, z2) / CELL_SIZE);

      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const k = cellKey(cx, cz);
          let list = this.groundGrid.get(k);
          if (!list) {
            list = [];
            this.groundGrid.set(k, list);
          }
          list.push(i);
        }
      }
    }
  }

  _buildWallGrid() {
    const wd = this.wallData;
    for (let i = 0; i < this.nWall; i++) {
      const b = i * 12;
      const x0 = wd[b], z0 = wd[b + 2];
      const x1 = wd[b + 3], z1 = wd[b + 5];
      const x2 = wd[b + 6], z2 = wd[b + 8];

      const minCx = Math.floor((Math.min(x0, x1, x2) - 1.1) / CELL_SIZE);
      const maxCx = Math.floor((Math.max(x0, x1, x2) + 1.1) / CELL_SIZE);
      const minCz = Math.floor((Math.min(z0, z1, z2) - 1.1) / CELL_SIZE);
      const maxCz = Math.floor((Math.max(z0, z1, z2) + 1.1) / CELL_SIZE);

      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const k = cellKey(cx, cz);
          let list = this.wallGrid.get(k);
          if (!list) {
            list = [];
            this.wallGrid.set(k, list);
          }
          list.push(i);
        }
      }
    }
  }

  /**
   * Raycast vertically at (x, z) relative to currentY (overpass/underpass aware).
   * Returns { hit, y, nx, ny, nz, surfaceType } (0=asphalt, 1=kerb, 2=offroad).
   */
  sampleGround(x, currentY, z) {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    const list = this.groundGrid.get(cellKey(cx, cz));
    if (!list) {
      return { hit: false, y: currentY, nx: 0, ny: 1, nz: 0, surfaceType: 2 };
    }

    const gd = this.groundData;
    const ceilingY = currentY + 1.85;

    let bestValidY = -Infinity;
    let bestValidIdx = -1;
    let bestValidSurf = 99;

    let fallbackClosestDiff = Infinity;
    let fallbackIdx = -1;
    let fallbackY = currentY;

    for (let j = 0; j < list.length; j++) {
      const triIdx = list[j];
      const b = triIdx * 10;

      const x0 = gd[b], y0 = gd[b + 1], z0 = gd[b + 2];
      const x1 = gd[b + 3], y1 = gd[b + 4], z1 = gd[b + 5];
      const x2 = gd[b + 6], y2 = gd[b + 7], z2 = gd[b + 8];

      // 2D barycentric in XZ plane
      const v0x = x1 - x0, v0z = z1 - z0;
      const v1x = x2 - x0, v1z = z2 - z0;
      const v2x = x - x0, v2z = z - z0;

      const den = v0x * v1z - v1x * v0z;
      if (Math.abs(den) < 1e-7) continue;
      const invDen = 1.0 / den;

      const u = (v2x * v1z - v1x * v2z) * invDen;
      if (u < -0.005 || u > 1.005) continue;
      const v = (v0x * v2z - v2x * v0z) * invDen;
      if (v < -0.005 || u + v > 1.005) continue;

      const w = 1.0 - u - v;
      const triY = w * y0 + u * y1 + v * y2;
      const surf = gd[b + 9];

      if (triY <= ceilingY) {
        // Prefer highest deck below ceilingY; if almost coplanar (<0.18m), prefer asphalt(0) over offroad(2)
        const heightDiff = triY - bestValidY;
        if (
          bestValidIdx === -1 ||
          heightDiff > 0.18 ||
          (heightDiff > -0.18 && surf < bestValidSurf)
        ) {
          bestValidY = triY;
          bestValidIdx = triIdx;
          bestValidSurf = surf;
        }
      }

      const diff = Math.abs(triY - currentY);
      if (diff < fallbackClosestDiff) {
        fallbackClosestDiff = diff;
        fallbackIdx = triIdx;
        fallbackY = triY;
      }
    }

    const chosenIdx = bestValidIdx !== -1 ? bestValidIdx : fallbackIdx;
    const chosenY = bestValidIdx !== -1 ? bestValidY : fallbackY;
    if (chosenIdx === -1) {
      return { hit: false, y: currentY, nx: 0, ny: 1, nz: 0, surfaceType: 2 };
    }

    const b = chosenIdx * 10;
    const e1x = gd[b + 3] - gd[b], e1y = gd[b + 4] - gd[b + 1], e1z = gd[b + 5] - gd[b + 2];
    const e2x = gd[b + 6] - gd[b], e2y = gd[b + 7] - gd[b + 1], e2z = gd[b + 8] - gd[b + 2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    if (ny < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    return {
      hit: true,
      y: chosenY,
      nx,
      ny,
      nz,
      surfaceType: gd[b + 9],
    };
  }

  /**
   * 3-sphere horizontal chassis collision against vertical barrier/wall triangles.
   */
  collideWalls(x, y, z, heading, radius = 0.92) {
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);

    // Three collision probes along the car body: Front (+1.32m), Mid (0), Rear (-1.32m)
    const offsets = [1.32, 0.0, -1.32];
    const probeY = y + 0.62;
    const minWallY = y + 0.22;
    const maxWallY = y + 1.45;

    let totalPushX = 0;
    let totalPushZ = 0;
    let hitNormalX = 0;
    let hitNormalZ = 0;
    let hitAny = false;
    let isRearHit = false;
    let isFrontHit = false;
    let contactX = x;
    let contactY = probeY;
    let contactZ = z;

    const wd = this.wallData;

    for (let pi = 0; pi < 3; pi++) {
      const off = offsets[pi];
      const px = x + totalPushX + sinH * off;
      const pz = z + totalPushZ + cosH * off;

      const cx = Math.floor(px / CELL_SIZE);
      const cz = Math.floor(pz / CELL_SIZE);
      const list = this.wallGrid.get(cellKey(cx, cz));
      if (!list) continue;

      for (let j = 0; j < list.length; j++) {
        const triIdx = list[j];
        const b = triIdx * 12;

        const y0 = wd[b + 1], y1 = wd[b + 4], y2 = wd[b + 7];
        const triMinY = Math.min(y0, y1, y2);
        const triMaxY = Math.max(y0, y1, y2);
        if (triMaxY < minWallY || triMinY > maxWallY) continue;

        const x0 = wd[b], z0 = wd[b + 2];
        const x1 = wd[b + 3], z1 = wd[b + 5];
        const x2 = wd[b + 6], z2 = wd[b + 8];

        // Quick XZ AABB reject
        if (
          px + radius < Math.min(x0, x1, x2) ||
          px - radius > Math.max(x0, x1, x2) ||
          pz + radius < Math.min(z0, z1, z2) ||
          pz - radius > Math.max(z0, z1, z2)
        ) {
          continue;
        }

        const cp = closestPointOnTriangle3D(
          px, probeY, pz,
          x0, y0, z0,
          x1, y1, z1,
          x2, y2, z2
        );

        const dx = px - cp.x;
        const dz = pz - cp.z;
        const dy = Math.abs(probeY - cp.y);
        if (dy > 0.85) continue;

        const distSq = dx * dx + dz * dz;
        if (distSq < radius * radius && distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const pen = radius - dist;
          const nx = dx / dist;
          const nz = dz / dist;

          totalPushX += nx * pen;
          totalPushZ += nz * pen;
          hitNormalX += nx;
          hitNormalZ += nz;
          hitAny = true;
          contactX = cp.x;
          contactY = cp.y;
          contactZ = cp.z;
          if (pi === 0) isFrontHit = true;
          if (pi === 2) isRearHit = true;
        }
      }
    }

    if (hitAny) {
      const nLen = Math.hypot(hitNormalX, hitNormalZ) || 1;
      hitNormalX /= nLen;
      hitNormalZ /= nLen;
    }

    return {
      hit: hitAny,
      pushX: totalPushX,
      pushZ: totalPushZ,
      normalX: hitNormalX,
      normalZ: hitNormalZ,
      isRearHit,
      isFrontHit,
      contactX,
      contactY,
      contactZ,
    };
  }

  /**
   * Finds nearest clean asphalt point & heading for R-key respawn.
   */
  findNearestRespawn(x, z, currentHeading) {
    const pts = this.meta.respawnPoints;
    if (!pts || pts.length < 2) {
      return this.meta.spawn;
    }
    let bestI = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const dx = pts[i][0] - x;
      const dz = pts[i][2] - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestI = i;
      }
    }
    const p = pts[bestI];
    // Estimate tangent from neighboring road point
    const nextP = pts[(bestI + 1) % pts.length];
    let heading = currentHeading;
    const tx = nextP[0] - p[0];
    const tz = nextP[2] - p[2];
    if (tx * tx + tz * tz > 0.5 && tx * tx + tz * tz < 900) {
      const tangH = Math.atan2(tx, tz);
      // Pick whichever tangent direction aligns closer to current heading
      const diff = Math.cos(tangH - currentHeading);
      heading = diff >= 0 ? tangH : tangH + Math.PI;
    }
    return { x: p[0], y: p[1] + 0.08, z: p[2], heading };
  }
}

function closestPointOnTriangle3D(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { x: ax, y: ay, z: az };

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { x: bx, y: by, z: bz };

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { x: ax + v * abx, y: ay + v * aby, z: az + v * abz };
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { x: cx, y: cy, z: cz };

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { x: ax + w * acx, y: ay + w * acy, z: az + w * acz };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return { x: bx + w * (cx - bx), y: by + w * (cy - by), z: bz + w * (cz - bz) };
  }

  const denom = 1.0 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return { x: ax + abx * v + acx * w, y: ay + aby * v + acy * w, z: az + abz * v + acz * w };
}
