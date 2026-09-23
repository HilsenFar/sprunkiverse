// ============================================================
//  GOD MODE — the island's shape and fast height queries.
//
//  heightAt(x, z) is the analytic island the terrain mesh is built from:
//  a flat camp plateau, rolling meadows, ridged and terraced highlands,
//  a sandy beach on one side and a cliff coast on the other. Every game
//  rolls its own noise offset (setIslandSeed), which also turns the coast,
//  so no two tribes get the same island.
//
//  HeightGrid is what gameplay asks at run time: the heights of the DRAWN
//  mesh, sampled per triangle exactly as the GPU interpolates them, plus a
//  ray march that replaces a full triangle raycast. Feet, graves and the
//  build cursor therefore sit on the surface the player sees, even where the
//  mesh cuts corners off the analytic curve.
//
//  Guarantees the sim relies on (checked over 200 seeds by the tests):
//    - everything inside r <= 58 (god.js LAND_R) is dry: h >= WATER_Y + 1.6
//    - the camp (r < 8) is flat at 2.2
// ============================================================
import { fbm, lerp, clamp, rand } from '../../core/utils.js';

export const WATER_Y = -2.6;
export const ISLAND_R = 68;
/** The terrain mesh / HeightGrid: a square of TERRAIN_SIZE, TERRAIN_SEG cells a side. */
export const TERRAIN_SIZE = 176;
export const TERRAIN_SEG = 140;

const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// polynomial smooth minimum: min(a, b) with a rounded crease k units wide
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };

// The noise field is sampled at this offset. { 512, 512 } is the island every
// game had before seeds existed.
let SEED = { x: 512, z: 512 };
// the direction the cliffs face (the beach is on the far side); from the seed
let COAST_C = 1, COAST_S = 0;

// Noise troughs are clipped here, so no seed carves a lake or a bay into the
// walkable disc (measured before the floor: up to 7% of it under water).
const INLAND_MIN = WATER_Y + 2.2;
const RIDGE_H = 13;            // tallest highland ridge above the meadows
const TERRACE = 2.4;           // highland terrace step
const BEACH_SLOPE = 0.3;       // rise per unit inland from the waterline

// the shoreline wobble only depends on the angle: a table per seed
const WOB_N = 256;
const WOB = new Float32Array(WOB_N + 1);

export function setIslandSeed(seed) {
  const x = Number(seed?.x), z = Number(seed?.z);
  SEED = { x: Number.isFinite(x) ? x : 512, z: Number.isFinite(z) ? z : 512 };
  const h = Math.sin(SEED.x * 12.9898 + SEED.z * 78.233) * 43758.5453;
  const a = (h - Math.floor(h)) * Math.PI * 2;
  COAST_C = Math.cos(a);
  COAST_S = Math.sin(a);
  // sampled on the unit circle, so the wobble has no seam at +-PI
  for (let i = 0; i <= WOB_N; i++) {
    const t = (i / WOB_N) * Math.PI * 2;
    WOB[i] = clamp(fbm(Math.cos(t) * 1.6 + SEED.x * 0.001 + 7.3, Math.sin(t) * 1.6 + SEED.z * 0.001 + 2.9, 3) * 1.8, -1, 1);
  }
}
setIslandSeed(SEED);

export function islandSeed() { return { x: SEED.x, z: SEED.z }; }

export function rollIslandSeed() {
  return { x: Math.round(rand(-4000, 4000)), z: Math.round(rand(-4000, 4000)) };
}

/**
 * The coast in the direction of (x, z): `cliff` 0 = beach .. 1 = cliff, and
 * `shoreR`, the radius of the waterline there. Cliff shores sit at r 61.5-64.5
 * (the face starts at r >= 59), beaches at r 65-69 with a 0.3 ramp, so r = 58
 * stays at least 1.6 above the sea on both.
 */
export function coastAt(x, z, out = {}) {
  const d = Math.hypot(x, z) || 1;
  out.cliff = sstep(0.05, 0.55, (x * COAST_C + z * COAST_S) / d);
  let u = (Math.atan2(z, x) / (Math.PI * 2) + 1) % 1 * WOB_N;
  const i = Math.floor(u);
  u -= i;
  const wob = WOB[i] + (WOB[i + 1] - WOB[i]) * u;
  out.shoreR = lerp(67, 63, out.cliff) + wob * lerp(2, 1.5, out.cliff);
  return out;
}
const _coast = {};

/** The analytic island. Build meshes from this; query gameplay heights from a HeightGrid. */
export function heightAt(x, z) {
  const d = Math.hypot(x, z);
  const { cliff, shoreR } = coastAt(x, z, _coast);
  // out at sea the relief no longer shows: the beach ramp and the cliff foot
  // are all that is left (identical to the full formula from shoreR + 3 on)
  if (d >= shoreR + 3) {
    const beachFar = WATER_Y + (shoreR - d) * BEACH_SLOPE;
    const cliffFar = WATER_Y - 4.5 - (d - shoreR) * 0.35;
    return lerp(beachFar, cliffFar, cliff) - sstep(shoreR + 6, shoreR + 26, d) * 10;
  }
  const sx = SEED.x, sz = SEED.z;
  // domain warp: bends the ridges and the terraces into organic shapes
  const wx = x + fbm((x + sx) * 0.02 + 17.3, (z + sz) * 0.02, 2) * 12;
  const wz = z + fbm((x + sx) * 0.02, (z + sz) * 0.02 + 41.7, 2) * 12;
  const rolling = fbm((wx + sx) * 0.018, (wz + sz) * 0.018, 4) * 4;
  const rn = fbm((wx + sx) * 0.03 + 91.7, (wz + sz) * 0.03 + 13.1, 3);
  const ridge = Math.pow(1 - Math.abs(rn), 3) * RIDGE_H;
  // highlands: from r 24 out, easing off toward the coast
  const hi = sstep(24, 44, d) * (1 - 0.55 * sstep(48, 60, d));
  let h = 2.2 + rolling * sstep(8, 30, d) + ridge * hi;
  // terraces: flats you can build on, joined by steep risers
  const f = h / TERRACE, fl = Math.floor(f);
  h = lerp(h, (fl + sstep(0.3, 0.7, f - fl)) * TERRACE, 0.65 * hi);
  h = Math.max(h, INLAND_MIN);

  // the cliff side stands higher above the sea
  h += cliff * sstep(34, 56, d) * 4;
  // beach: the land runs down a gentle ramp into the shallows
  const beach = smin(h, WATER_Y + (shoreR - d) * BEACH_SLOPE, 2);
  // cliff: the land ends in a drop of 8-17 units, straight into deep water
  const face = sstep(shoreR - 2.6, shoreR + 0.4, d);
  const cliffH = lerp(h, WATER_Y - 4.5 - Math.max(0, d - shoreR) * 0.35, face);
  h = lerp(beach, cliffH, cliff);
  // the open sea floor
  h -= sstep(shoreR + 6, shoreR + 26, d) * 10;
  return h;
}

/**
 * Heights of a regular square grid centred on the origin (size x size world
 * units, seg x seg cells), triangulated like THREE.PlaneGeometry after
 * rotateX(-PI/2): cell corners a=(ix,iz) b=(ix,iz+1) c=(ix+1,iz+1)
 * d=(ix+1,iz), triangles (a,b,d) and (b,c,d). sample() is exact on those
 * triangles, so it matches the rendered mesh, not just the curve it came from.
 */
export class HeightGrid {
  /** From a flat-rotated PlaneGeometry whose position.y holds the heights. */
  static fromGeometry(geo, size, seg) {
    const g = new HeightGrid(size, seg);
    const pos = geo.attributes.position;
    const n = seg + 1;
    for (let i = 0; i < pos.count; i++) {
      // index by coordinates, not by vertex order, so a differently ordered
      // (but still regular) grid cannot scramble the lookup
      const ix = Math.round((pos.getX(i) + g.half) / g.cell);
      const iz = Math.round((pos.getZ(i) + g.half) / g.cell);
      if (ix >= 0 && ix < n && iz >= 0 && iz < n) g.h[iz * n + ix] = pos.getY(i);
    }
    g._bounds();
    return g;
  }

  /** From any height function, e.g. when the terrain mesh is not a plane grid. */
  static fromFunction(fn, size, seg) {
    const g = new HeightGrid(size, seg);
    const n = seg + 1;
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) g.h[iz * n + ix] = fn(ix * g.cell - g.half, iz * g.cell - g.half);
    }
    g._bounds();
    return g;
  }

  constructor(size, seg) {
    this.size = size;
    this.seg = seg;
    this.half = size / 2;
    this.cell = size / seg;
    this.h = new Float32Array((seg + 1) * (seg + 1));
    this.minH = 0;
    this.maxH = 0;
  }

  _bounds() {
    let lo = Infinity, hi = -Infinity;
    for (const v of this.h) { if (v < lo) lo = v; if (v > hi) hi = v; }
    this.minH = lo;
    this.maxH = hi;
  }

  /** Surface height at (x, z); outside the grid the edge value holds. */
  sample(x, z) {
    const n = this.seg + 1;
    const gx = clamp((x + this.half) / this.cell, 0, this.seg - 1e-6);
    const gz = clamp((z + this.half) / this.cell, 0, this.seg - 1e-6);
    const ix = Math.floor(gx), iz = Math.floor(gz);
    const u = gx - ix, v = gz - iz;
    const h = this.h;
    const ha = h[iz * n + ix], hb = h[(iz + 1) * n + ix];
    const hc = h[(iz + 1) * n + ix + 1], hd = h[iz * n + ix + 1];
    if (u + v <= 1) return ha + (hd - ha) * u + (hb - ha) * v;
    return hc + (hb - hc) * (1 - u) + (hd - hc) * (1 - v);
  }

  /**
   * Lowest and highest surface point under a round footprint of radius r
   * (centre, and 8 points on each of up to 2 rings), for build placement.
   */
  footprint(x, z, r, out = {}) {
    let lo = this.sample(x, z), hi = lo;
    const rings = r > 1.5 ? [r, r * 0.5] : [r];
    for (const rr of rings) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const h = this.sample(x + Math.cos(a) * rr, z + Math.sin(a) * rr);
        if (h < lo) lo = h;
        if (h > hi) hi = h;
      }
    }
    out.min = lo;
    out.max = hi;
    return out;
  }

  /**
   * First point where `ray` meets the surface, written to `out`, or null.
   * Marches a third of a cell at a time through the grid's bounding box and
   * bisects the crossing: about 0.02 ms, against 2-5 ms for a raycast over
   * the mesh's 39,200 triangles. `floorY` makes a flat floor of that height
   * (an opaque sea): the ray stops on it where the ground is lower.
   */
  raycast(ray, out, floorY = -Infinity) {
    const o = ray.origin, d = ray.direction;
    // slab test against the grid's box: only march where the surface can be
    let t0 = 0, t1 = 2000;
    const lo = [-this.half, Math.max(this.minH, floorY) - 0.01, -this.half];
    const hi = [this.half, this.maxH + 0.01, this.half];
    const oa = [o.x, o.y, o.z], da = [d.x, d.y, d.z];
    for (let k = 0; k < 3; k++) {
      if (Math.abs(da[k]) < 1e-9) {
        if (oa[k] < lo[k] || oa[k] > hi[k]) return null;
        continue;
      }
      let ta = (lo[k] - oa[k]) / da[k], tb = (hi[k] - oa[k]) / da[k];
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return null;
    }
    const step = this.cell / 3;
    const above = (t) => o.y + d.y * t - Math.max(this.sample(o.x + d.x * t, o.z + d.z * t), floorY);
    let prev = t0;
    if (above(prev) <= 0) return out.set(o.x + d.x * prev, o.y + d.y * prev, o.z + d.z * prev);
    for (let t = t0 + step; ; t += step) {
      const tt = Math.min(t, t1);
      if (above(tt) <= 0) {
        let a = prev, b = tt;
        for (let i = 0; i < 10; i++) {
          const m = (a + b) / 2;
          if (above(m) > 0) a = m; else b = m;
        }
        const x = o.x + d.x * b, z = o.z + d.z * b;
        return out.set(x, Math.max(this.sample(x, z), floorY), z);
      }
      if (tt >= t1) return null;
      prev = tt;
    }
  }
}
