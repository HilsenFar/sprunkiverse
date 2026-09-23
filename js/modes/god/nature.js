// ============================================================
//  GOD MODE — the island's vegetation, instanced.
//
//  TreeField  the choppable trees: ONE instanced draw for every tree and one
//             for the stumps felled trees leave (it was 2 meshes a tree, 64
//             draws plus 64 shadow draws). Gameplay keeps its tree records;
//             each record's `group` is a plain Object3D stand-in (not in the
//             scene) whose position / rotation / scale / visible the field
//             copies into the instances every frame.
//  Scenery    decoration only: pines on the highlands, palms on the beach,
//             rocks on the cliffs, grass tufts and flowers in the meadows.
//             Seeded by the island, so a reload grows the same island.
//             Counts follow the quality tier; clearAround() makes room for a
//             building.
//  Wind       every crown, frond and blade sways in the vertex shader.
// ============================================================
import * as THREE from 'three';
import { clamp, lerp, fbm } from '../../core/utils.js';
import { mergeGeos } from './buildings.js';
import { WATER_Y, coastAt } from './terrain.js';
import { groundColor } from './scenery.js';

/** The shared wind clock (seconds). */
export const WIND = { value: 0 };

/** mulberry32: a small seeded PRNG. */
export function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sway everything above y0 (object space), growing with height squared. */
function addSway(mat, y0, k, key) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uWind = WIND;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWind;')
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
        {
          #ifdef USE_INSTANCING
          vec3 ip = instanceMatrix[3].xyz;
          #else
          vec3 ip = vec3(0.0);
          #endif
          float sw = max(position.y - ${y0.toFixed(2)}, 0.0);
          float ph = uWind * 1.6 + ip.x * 0.31 + ip.z * 0.23;
          float a = sw * sw * ${k.toFixed(4)} * (0.75 + 0.25 * sin(uWind * 0.37 + ip.x * 0.05));
          transformed.x += sin(ph) * a;
          transformed.z += cos(ph * 0.83) * a * 0.6;
        }`);
  };
  mat.customProgramCacheKey = () => `god-sway-${key}`;
  return mat;
}

/** Vertex colours by a function of the (object-space) position. */
function paint(geo, fn) {
  const p = geo.attributes.position;
  const c = new Float32Array(p.count * 3);
  const col = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    fn(p.getX(i), p.getY(i), p.getZ(i), col);
    c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

/** Push every vertex out along its direction from `c` by a little noise: a lumpy blob. */
function lumpy(geo, rnd, amt) {
  const p = geo.attributes.position;
  geo.computeBoundingSphere();
  const c = geo.boundingSphere.center;
  const v = new THREE.Vector3();
  // shared vertices (the same position) must move together, or the blob tears
  const moved = new Map();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let k = moved.get(key);
    if (k === undefined) { k = 1 + (rnd() - 0.5) * amt; moved.set(key, k); }
    v.set(p.getX(i), p.getY(i), p.getZ(i)).sub(c).multiplyScalar(k).add(c);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  return smoothNormals(geo);
}

/** Smooth normals for a non-indexed polyhedron (computeVertexNormals would facet it). */
function smoothNormals(geo) {
  const p = geo.attributes.position;
  const acc = new Map();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), cb = new THREE.Vector3(), ab = new THREE.Vector3();
  const key = (i) => `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
  for (let i = 0; i + 2 < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    cb.subVectors(c, b).cross(ab.subVectors(a, b));         // area-weighted face normal
    for (let j = i; j < i + 3; j++) {
      const k = key(j);
      const v = acc.get(k);
      if (v) v.add(cb); else acc.set(k, cb.clone());
    }
  }
  const n = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const v = acc.get(key(i)).normalize();
    n[i * 3] = v.x; n[i * 3 + 1] = v.y; n[i * 3 + 2] = v.z;
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  return geo;
}

const BARK = new THREE.Color(0x6b4a33), BARK_D = new THREE.Color(0x3e2a1c);
const LEAF = new THREE.Color(0x4fa05a), LEAF_D = new THREE.Color(0x24552e), LEAF_L = new THREE.Color(0x8fd06a);
const PINE = new THREE.Color(0x2f6e48), PINE_D = new THREE.Color(0x163a28);
const PALM = new THREE.Color(0x6fb04a), PALM_T = new THREE.Color(0x9a7a50);

/** A broadleaf (the choppable kind): a trunk and a lumpy three-blob crown. */
function broadleafGeo(rnd) {
  const trunk = new THREE.CylinderGeometry(0.15, 0.26, 2.1, 7).translate(0, 1.05, 0);
  paint(trunk, (x, y, z, c) => c.copy(BARK_D).lerp(BARK, clamp(y / 2, 0, 1)));
  const blobs = [[0, 2.55, 0, 1.05], [0.55, 2.2, 0.25, 0.72], [-0.48, 2.32, -0.32, 0.7], [0.05, 3.15, -0.1, 0.62]]
    .map(([x, y, z, r]) => lumpy(new THREE.IcosahedronGeometry(r, 1), rnd, 0.22).translate(x, y, z));
  const crown = mergeGeos(blobs);
  // darker underneath and inside, sunlit on top
  paint(crown, (x, y, z, c) => c.copy(LEAF_D).lerp(LEAF, clamp((y - 1.6) / 1.2, 0, 1)).lerp(LEAF_L, clamp((y - 2.9) / 0.8, 0, 1) * 0.6));
  return mergeGeos([trunk, crown]);
}

function stumpGeo() {
  const g = new THREE.CylinderGeometry(0.2, 0.28, 0.36, 7).translate(0, 0.18, 0);
  const cut = new THREE.Color(0xc8a070);
  return paint(g, (x, y, z, c) => c.copy(y > 0.34 ? cut : BARK));
}

function pineGeo() {
  const trunk = new THREE.CylinderGeometry(0.12, 0.2, 1.4, 6).translate(0, 0.7, 0);
  paint(trunk, (x, y, z, c) => c.copy(BARK_D).lerp(BARK, y / 1.4));
  const tiers = [[1.25, 1.6, 1.4], [0.95, 1.4, 2.25], [0.62, 1.2, 3.0]].map(([r, h, y]) =>
    new THREE.ConeGeometry(r, h, 8).translate(0, y, 0));
  const crown = mergeGeos(tiers);
  paint(crown, (x, y, z, c) => {
    const rr = Math.hypot(x, z);
    c.copy(PINE_D).lerp(PINE, clamp(rr * 0.9 + (y - 0.8) * 0.2, 0, 1));
  });
  return mergeGeos([trunk, crown]);
}

function palmGeo() {
  // a leaning, curving trunk of stacked segments, and drooping fronds
  const segs = [];
  let x = 0, y = 0;
  for (let i = 0; i < 6; i++) {
    const s = new THREE.CylinderGeometry(0.13 - i * 0.008, 0.16 - i * 0.008, 0.62, 6);
    const lean = 0.08 + i * 0.05;
    s.rotateZ(-lean);
    s.translate(x + Math.sin(lean) * 0.31, y + Math.cos(lean) * 0.31, 0);
    x += Math.sin(lean) * 0.62; y += Math.cos(lean) * 0.6;
    segs.push(s);
  }
  const trunk = mergeGeos(segs);
  paint(trunk, (px, py, pz, c) => c.copy(PALM_T).multiplyScalar(0.8 + 0.25 * ((py * 3.2) % 1)));
  const fronds = [];
  for (let i = 0; i < 7; i++) {
    const f = new THREE.PlaneGeometry(0.5, 1.9, 1, 4);
    const p = f.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const v = (p.getY(k) + 0.95) / 1.9;          // 0 at the crown .. 1 at the tip
      p.setX(k, p.getX(k) * (1 - v * 0.7));
      p.setZ(k, v * v * 1.1);                        // droop (down, once rotated)
    }
    f.rotateX(Math.PI / 2 - 0.3);                    // along +z, rising a little first
    f.translate(0, 0.3, 0.95);
    f.rotateY((i / 7) * Math.PI * 2);
    f.translate(x, y + 0.05, 0);
    fronds.push(f);
  }
  const crown = mergeGeos(fronds);
  paint(crown, (px, py, pz, c) => c.copy(PALM).multiplyScalar(0.7 + 0.3 * clamp((py - y + 0.6), 0, 1)));
  return mergeGeos([trunk, crown]);
}

function rockGeo(rnd) {
  const g = lumpy(new THREE.DodecahedronGeometry(1, 0), rnd, 0.35);
  g.scale(1, 0.62, 1);
  g.translate(0, 0.25, 0);
  return paint(g, (x, y, z, c) => c.setRGB(0.42, 0.4, 0.37).multiplyScalar(0.75 + 0.35 * clamp(y + 0.3, 0, 1)));
}

function tuftGeo() {
  // five thin blades, normals straight up so the grass is lit like the ground
  const blades = [];
  for (let i = 0; i < 5; i++) {
    const b = new THREE.BufferGeometry();
    const a = (i / 5) * Math.PI * 2 + i * 0.7;
    const w = 0.07, h = 0.42 + (i % 3) * 0.12, lean = 0.12;
    const cx = Math.cos(a), cz = Math.sin(a);
    const px = -cz * w, pz = cx * w;
    b.setAttribute('position', new THREE.Float32BufferAttribute([
      px + cx * 0.05, 0, pz + cz * 0.05,
      -px + cx * 0.05, 0, -pz + cz * 0.05,
      cx * (0.05 + lean), h, cz * (0.05 + lean),
    ], 3));
    b.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    blades.push(b);
  }
  const g = mergeGeos(blades);
  return paint(g, (x, y, z, c) => c.setScalar(lerp(0.72, 1.2, clamp(y / 0.5, 0, 1))));
}

function flowerGeo() {
  const g = new THREE.OctahedronGeometry(0.12, 0).translate(0, 0.32, 0);
  const stem = new THREE.CylinderGeometry(0.015, 0.015, 0.3, 3).translate(0, 0.15, 0);
  paint(stem, (x, y, z, c) => c.setRGB(0.25, 0.5, 0.2));
  paint(g, (x, y, z, c) => c.setScalar(1));
  return mergeGeos([stem, g]);
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _e = new THREE.Euler();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

// ------------------------------------------------------------
//  The choppable trees
// ------------------------------------------------------------
export class TreeField {
  constructor(scene, count, seed) {
    const rnd = seededRandom(seed);
    this.mat = addSway(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 1.6, 0.012, 'tree');
    this.stumpMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
    this.mesh = new THREE.InstancedMesh(broadleafGeo(rnd), this.mat, Math.max(1, count));
    this.stumps = new THREE.InstancedMesh(stumpGeo(), this.stumpMat, Math.max(1, count));
    for (const m of [this.mesh, this.stumps]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;       // instances span the island
      m.count = count;
      scene.add(m);
    }
    // a little variety per tree
    const col = new THREE.Color();
    for (let i = 0; i < count; i++) {
      col.setRGB(lerp(0.85, 1.12, rnd()), lerp(0.9, 1.1, rnd()), lerp(0.85, 1.05, rnd()));
      this.mesh.setColorAt(i, col);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** Copy every tree record's stand-in transform into the instances. */
  sync(trees) {
    for (const t of trees) {
      const i = t.idx;
      const g = t.group;
      if (t.removed || !g.visible) this.mesh.setMatrixAt(i, ZERO);
      else {
        g.updateMatrix();
        this.mesh.setMatrixAt(i, g.matrix);
      }
      // a felled tree leaves a stump until the sapling starts to grow
      if (!t.removed && !t.alive && !t.growing && t.felled) {
        _s.setScalar(t.baseScale);
        _m.compose(g.position, _q.setFromEuler(_e.set(0, t.idx * 1.7, 0)), _s);
        this.stumps.setMatrixAt(i, _m);
      } else this.stumps.setMatrixAt(i, ZERO);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.stumps.instanceMatrix.needsUpdate = true;
  }

  /** A tree cleared for good (a building went up on it). */
  hide(i) {
    this.mesh.setMatrixAt(i, ZERO);
    this.stumps.setMatrixAt(i, ZERO);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.stumps.instanceMatrix.needsUpdate = true;
  }

  setTint(c) { this.mat.color.copy(c); }
}

// ------------------------------------------------------------
//  Decoration
// ------------------------------------------------------------
const TINTED = ['grass', 'pine', 'palm', 'flower'];   // decoration the drought tint reaches
// counts per quality tier (instances are generated in random order, so any
// prefix is spread evenly over the island)
const COUNTS = {
  pine:   { medium: 50, high: 90, ultra: 120 },
  palm:   { medium: 22, high: 34, ultra: 40 },
  rock:   { medium: 40, high: 60, ultra: 70 },
  grass:  { medium: 500, high: 1500, ultra: 2400 },
  flower: { medium: 50, high: 120, ultra: 180 },
};

export class Scenery {
  /**
   * @param ground (x, z) => height of the drawn surface
   * @param slope  (x, z) => steepness (rise per unit)
   * @param avoid  [{x, z, r}] keep decoration out of these discs (trees, camp)
   */
  constructor(scene, { seed, ground, slope, avoid = [], tier = 'high' }) {
    this.scene = scene;
    const rnd = seededRandom(seed ^ 0x9e3779b9);
    const coast = {};
    const clear = (x, z, r) => !avoid.some((a) => Math.hypot(a.x - x, a.z - z) < a.r + r);
    this.items = {};
    this.meshes = {};
    this.mats = [];

    // --- where each kind grows ---
    const pines = [], palms = [], rocks = [], grass = [], flowers = [];
    const far = (list, x, z, r) => list.every((p) => Math.hypot(p.x - x, p.z - z) > r);
    for (let k = 0; k < 2600 && pines.length < COUNTS.pine.ultra; k++) {
      const a = rnd() * Math.PI * 2, r = lerp(20, 60, Math.sqrt(rnd()));
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = ground(x, z), sl = slope(x, z);
      // stands of pine on the highlands and the hillsides; the meadows stay open
      const stand = fbm(x * 0.045 + 31.7, z * 0.045 - 12.9, 2);
      if (h < WATER_Y + 3 || sl > 1.1) continue;
      if (!(h > 8.5 || (stand > 0.02 && (h > 4.5 || sl > 0.35)))) continue;
      if (!clear(x, z, 1.4) || !far(pines, x, z, 2.1)) continue;
      pines.push({ x, z, y: h, s: lerp(0.8, 1.45, rnd()), rot: rnd() * 6.28 });
    }
    for (let k = 0; k < 900 && palms.length < COUNTS.palm.ultra; k++) {
      const a = rnd() * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      coastAt(ca, sa, coast);
      if (coast.cliff > 0.35) continue;
      const r = coast.shoreR - lerp(3.5, 10, rnd());
      const x = ca * r, z = sa * r;
      const h = ground(x, z);
      if (h < WATER_Y + 0.6 || !clear(x, z, 1.2) || !far(palms, x, z, 2.6)) continue;
      palms.push({ x, z, y: h, s: lerp(0.9, 1.3, rnd()), rot: rnd() * 6.28 });
    }
    for (let k = 0; k < 2000 && rocks.length < COUNTS.rock.ultra; k++) {
      const a = rnd() * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      coastAt(ca, sa, coast);
      // cliff tops and cliff feet, steep slopes, and a few boulders anywhere
      const mode = rnd();
      const r = mode < 0.45 && coast.cliff > 0.4 ? coast.shoreR - lerp(-1.5, 5, rnd()) : lerp(14, 60, Math.sqrt(rnd()));
      const x = ca * r, z = sa * r;
      const h = ground(x, z), sl = slope(x, z);
      if (mode >= 0.45 && sl < 0.55 && rnd() < 0.85) continue;
      if (h < WATER_Y - 1.2 || !clear(x, z, 1.2)) continue;
      rocks.push({ x, z, y: h - 0.2, s: lerp(0.5, 1.6, rnd() * rnd()), rot: rnd() * 6.28, tilt: (rnd() - 0.5) * 0.5 });
    }
    const gcol = new THREE.Color();
    for (let k = 0; k < 9000 && grass.length < COUNTS.grass.ultra; k++) {
      const a = rnd() * Math.PI * 2, r = lerp(3, 61, Math.sqrt(rnd()));
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = ground(x, z), sl = slope(x, z);
      if (h < WATER_Y + 1.6 || sl > 0.7) continue;
      if (Math.hypot(x - 2, z + 2) < 2.2) continue;              // not in the campfire
      // tinted like the ground under it, so the tufts blend into the meadow
      groundColor(x, z, h, 1 / Math.sqrt(1 + sl * sl), gcol);
      if (gcol.r > gcol.g * 0.95) continue;                        // sand and rock stay bare
      grass.push({ x, z, y: h - 0.03, s: lerp(0.7, 1.35, rnd()), rot: rnd() * 6.28, c: gcol.clone().multiplyScalar(1.12) });
    }
    const FLOWER = [0xff6b9a, 0xffd166, 0xffffff, 0xb48cff, 0xff8a4a].map((c) => new THREE.Color(c));
    for (let k = 0; k < 3000 && flowers.length < COUNTS.flower.ultra; k++) {
      const a = rnd() * Math.PI * 2, r = lerp(6, 56, Math.sqrt(rnd()));
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = ground(x, z), sl = slope(x, z);
      if (h < WATER_Y + 2.4 || sl > 0.5 || h > 9) continue;
      flowers.push({ x, z, y: h - 0.02, s: lerp(0.8, 1.3, rnd()), rot: rnd() * 6.28, c: FLOWER[Math.floor(rnd() * FLOWER.length)] });
    }

    // --- the meshes ---
    const std = (o) => { const m = new THREE.MeshStandardMaterial({ vertexColors: true, ...o }); this.mats.push(m); return m; };
    this._add('pine', pineGeo(), addSway(std({ roughness: 0.85 }), 1.2, 0.008, 'pine'), pines, { cast: true });
    this._add('palm', palmGeo(), addSway(std({ roughness: 0.8, side: THREE.DoubleSide }), 2.0, 0.02, 'palm'), palms, { cast: true });
    this._add('rock', rockGeo(rnd), std({ roughness: 0.95 }), rocks, { cast: true });
    this._add('grass', tuftGeo(), addSway(std({ roughness: 0.95, side: THREE.DoubleSide }), 0.0, 0.35, 'grass'), grass, { cast: false });
    this._add('flower', flowerGeo(), addSway(std({ roughness: 0.6 }), 0.0, 0.25, 'flower'), flowers, { cast: false });
    this.setTier(tier);
  }

  _add(kind, geo, mat, list, { cast }) {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
    list.forEach((it, i) => {
      _q.setFromEuler(_e.set(it.tilt ?? 0, it.rot, (it.tilt ?? 0) * 0.6));
      _m.compose(_p.set(it.x, it.y, it.z), _q, _s.setScalar(it.s));
      mesh.setMatrixAt(i, _m);
      if (it.c) mesh.setColorAt(i, it.c);
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    if (!cast) mesh.userData.noShadow = true;
    mesh.count = list.length;
    this.scene.add(mesh);
    this.items[kind] = list;
    this.meshes[kind] = mesh;
  }

  /** The tier decides how many of each kind are drawn. */
  setTier(name) {
    for (const [kind, mesh] of Object.entries(this.meshes)) {
      const n = COUNTS[kind][name] ?? COUNTS[kind].high;
      mesh.count = Math.min(n, this.items[kind].length);
    }
  }

  /** Make room for a building: hide every decoration within r of (x, z). */
  clearAround(x, z, r) {
    for (const [kind, list] of Object.entries(this.items)) {
      const pad = kind === 'grass' || kind === 'flower' ? 0.2 : kind === 'rock' ? 0.8 : 1.0;
      let hit = false;
      list.forEach((it, i) => {
        if (it.gone || Math.hypot(it.x - x, it.z - z) > r + pad * it.s) return;
        it.gone = true;
        this.meshes[kind].setMatrixAt(i, ZERO);
        hit = true;
      });
      if (hit) this.meshes[kind].instanceMatrix.needsUpdate = true;
    }
  }

  /** Drought: the green things fade toward straw. */
  setTint(c) { for (const k of TINTED) this.meshes[k].material.color.copy(c); }

  stats() {
    const o = {};
    for (const [k, m] of Object.entries(this.meshes)) o[k] = m.count;
    return o;
  }
}
