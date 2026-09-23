// ============================================================
//  SPRUNKI WORLD — the island's look
//
//  Built once by WorldMode._build and animated through a handful of
//  shared uniforms (U, owned by world.js):
//    sky        gradient authored in sRGB, sun disc + haze, moon,
//               stars and drifting clouds; below the horizon it is
//               the fog colour, so the far sea melts into it
//    ground     GroundMask: a baked path network (R = bare dirt) and
//               no-grass floors (G), rasterised in plain JS; the
//               terrain, the grass and the prop scatter all read it
//    heights    the terrain's own vertex heights as a half-float
//               texture: grass roots and water depth
//    grass      GPU-instanced wind-blown tufts that wrap around the
//               player in the vertex shader (no per-frame CPU work);
//               count and radius follow engine.tier
//    water      depth-tinted shallows, shore foam, sun/moon glints,
//               fades into the fog at the horizon
//    plaza      world-space cobbles, mortar, inlay rings that glow on
//               the bass after dusk, and a stone kerb
//    foliage    clustered lumpy canopies + bushes in ONE instanced
//               mesh (per-instance colour, wind, backlight)
//    props      flowers, lanterns, fence, boat, the island sign
//    statue     the gold JASON statue for the Village Legend
//
//  Every onBeforeCompile material names its own program cache key:
//  three keys patched programs by the callback's source text, and two
//  closures with the same text would otherwise share one program.
// ============================================================
import * as THREE from 'three';
import { clamp, lerp, rand, fbm } from '../../core/utils.js';
import { createSprunki, JASON_SPEC, disposeRig } from '../../characters.js';

export const EXTENT = 440;                 // the terrain square (m); the baked maps cover it
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------------- shared GLSL ----------------

// Hashes without sin() (stable in mediump-ish drivers), value noise, and the
// ground palette the terrain AND the grass use, so blades melt into the
// ground they stand on and sparse grass still reads as a lawn.
export const NOISE_GLSL = /* glsl */`
  float wHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  vec2 wHash2(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), u.x),
               mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  // lush #4a8a38 ↔ olive #86913f in large drifts, macro light/dark patches
  vec3 grassColor(vec2 wp) {
    float dry = smoothstep(0.38, 0.78, vnoise(wp * 0.035) * 0.7 + vnoise(wp * 0.11 + 7.0) * 0.3);
    vec3 c = mix(vec3(0.058, 0.25, 0.034), vec3(0.238, 0.283, 0.049), dry * 0.65);
    return c * mix(0.78, 1.18, vnoise(wp * 0.08 + 31.0));
  }
`;

// Derivative bump (three's perturbNormalArb): h in metres.
const BUMP_GLSL = /* glsl */`
  vec3 wBump(vec3 surfPos, vec3 n, float h) {
    vec3 sx = dFdx(surfPos), sy = dFdy(surfPos);
    vec3 r1 = cross(sy, n), r2 = cross(n, sx);
    float det = dot(sx, r1);
    vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
    return normalize(abs(det) * n - grad);
  }
`;

/** Sample a baked [-EXTENT/2, EXTENT/2]² map from world xz (the height map
 *  is vertex-aligned, hence its own scale/offset). */
const HUV_GLSL = /* glsl */`
  vec2 heightUv(vec2 wp) { return (wp / ${EXTENT.toFixed(1)} + 0.5) * uHScale + uHOff; }
  vec2 maskUv(vec2 wp) { return wp / ${EXTENT.toFixed(1)} + 0.5; }
`;

function patch(mat, key, fn) {
  mat.onBeforeCompile = fn;
  mat.customProgramCacheKey = () => key;
  return mat;
}

// ---------------- geometry helpers ----------------

/** Concatenate geometries (indexed or not) into one non-indexed position+normal geometry. */
export function mergeGeos(list) {
  const parts = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array, o * 3);
    nrm.set(g.attributes.normal.array, o * 3);
    o += g.attributes.position.count;
  }
  for (const g of new Set([...list, ...parts])) g.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  return out;
}

/** Weld identical positions into an indexed geometry (smooth normals, fewer vertices). */
function weld(geo) {
  const p = geo.attributes.position;
  const map = new Map(), verts = [], index = [];
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(4)},${p.getY(i).toFixed(4)},${p.getZ(i).toFixed(4)}`;
    let k = map.get(key);
    if (k === undefined) { k = verts.length / 3; map.set(key, k); verts.push(p.getX(i), p.getY(i), p.getZ(i)); }
    index.push(k);
  }
  geo.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  out.setIndex(index);
  return out;
}

// ---------------- ground mask ----------------

/**
 * A baked top-down map of the island, 1024² over EXTENT m (0.43 m a texel).
 * R = bare dirt (paths, the field), G = no grass (house floors, the pier).
 * Shapes are rasterised in plain JS (no canvas: identical on every browser,
 * works headless), each with a soft edge.
 */
export class GroundMask {
  constructor(size = 1024) {
    this.size = size;
    this.px = EXTENT / size;
    this.data = new Uint8Array(size * size * 2);
    this.tex = null;
  }

  _stamp(minX, maxX, minZ, maxZ, ch, dist, halfW, soft) {
    const S = this.size, px = this.px, H = EXTENT / 2;
    const i0 = clamp(Math.floor((minX + H) / px), 0, S - 1), i1 = clamp(Math.ceil((maxX + H) / px), 0, S - 1);
    const j0 = clamp(Math.floor((minZ + H) / px), 0, S - 1), j1 = clamp(Math.ceil((maxZ + H) / px), 0, S - 1);
    for (let j = j0; j <= j1; j++) {
      const z = (j + 0.5) * px - H;
      for (let i = i0; i <= i1; i++) {
        const d = dist((i + 0.5) * px - H, z);
        if (d >= halfW + soft) continue;
        const v = d <= halfW ? 255 : Math.round(255 * (1 - sstep(halfW, halfW + soft, d)));
        const k = (j * S + i) * 2 + ch;
        if (v > this.data[k]) this.data[k] = v;
      }
    }
  }

  segment(ax, az, bx, bz, halfW, soft = 1, ch = 0) {
    const r = halfW + soft, dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1e-6;
    this._stamp(Math.min(ax, bx) - r, Math.max(ax, bx) + r, Math.min(az, bz) - r, Math.max(az, bz) + r, ch, (x, z) => {
      const t = clamp(((x - ax) * dx + (z - az) * dz) / L2, 0, 1);
      return Math.hypot(x - ax - dx * t, z - az - dz * t);
    }, halfW, soft);
  }

  polyline(pts, halfW, soft = 1, ch = 0) {
    for (let i = 1; i < pts.length; i++) this.segment(pts[i - 1].x, pts[i - 1].z, pts[i].x, pts[i].z, halfW, soft, ch);
  }

  /** An oriented box (rot = the object's rotation.y, as the houses use). */
  box(x, z, hx, hz, rot, soft = 0.5, ch = 1) {
    const c = Math.cos(rot), s = Math.sin(rot), r = Math.hypot(hx, hz) + soft;
    this._stamp(x - r, x + r, z - r, z + r, ch, (px, pz) => {
      const dx = px - x, dz = pz - z;
      const lx = Math.abs(c * dx - s * dz) - hx, lz = Math.abs(s * dx + c * dz) - hz;
      return Math.hypot(Math.max(lx, 0), Math.max(lz, 0));
    }, 0, soft);
  }

  circle(x, z, r, soft = 0.5, ch = 1) {
    this._stamp(x - r - soft, x + r + soft, z - r - soft, z + r + soft, ch, (px, pz) => Math.hypot(px - x, pz - z), r, soft);
  }

  /** 0..1 at a world point (nearest texel). */
  at(x, z, ch = 0) {
    const S = this.size, H = EXTENT / 2;
    const i = Math.floor((x + H) / this.px), j = Math.floor((z + H) / this.px);
    if (i < 0 || j < 0 || i >= S || j >= S) return 0;
    return this.data[(j * S + i) * 2 + ch] / 255;
  }

  /** Either channel set anywhere within r of (x, z) (a 5-point probe). */
  busy(x, z, r = 0, lim = 0.05) {
    const probe = (px, pz) => this.at(px, pz, 0) > lim || this.at(px, pz, 1) > lim;
    return probe(x, z) || (r > 0 && (probe(x + r, z) || probe(x - r, z) || probe(x, z + r) || probe(x, z - r)));
  }

  texture() {
    if (this.tex) { this.tex.needsUpdate = true; return this.tex; }
    const t = new THREE.DataTexture(this.data, this.size, this.size, THREE.RGFormat, THREE.UnsignedByteType);
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    this.tex = t;
    return t;
  }
}

/** Sample a quadratic curve from a to b (control c) every ~step m into [{x, z}]. */
export function curvePoints(ax, az, cx, cz, bx, bz, step = 2) {
  const len = Math.hypot(cx - ax, cz - az) + Math.hypot(bx - cx, bz - cz);
  const n = Math.max(2, Math.ceil(len / step));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push({ x: u * u * ax + 2 * u * t * cx + t * t * bx, z: u * u * az + 2 * u * t * cz + t * t * bz });
  }
  return out;
}

// ---------------- heights ----------------

/** The terrain mesh's own vertex heights as a half-float texture (seg+1)². */
export function heightTexture(geo, seg) {
  const n = seg + 1, pos = geo.attributes.position;
  const data = new Uint16Array(n * n);
  for (let i = 0; i < n * n; i++) data[i] = THREE.DataUtils.toHalfFloat(pos.getY(i));
  const t = new THREE.DataTexture(data, n, n, THREE.RedFormat, THREE.HalfFloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  // vertex ix sits at ix/seg of the square; texel ix's centre at (ix+0.5)/n
  t.userData.scale = seg / n;
  t.userData.offset = 0.5 / n;
  return t;
}

// ---------------- sky ----------------

// Palette (linear). Authored in sRGB and converted, so after ACES the day
// horizon shows as a clear pale blue instead of the old near-white grey,
// and stays under the bloom threshold.
const ZEN_D = [0.03, 0.16, 0.62], HOR_D = [0.30, 0.48, 0.76];
const ZEN_N = [0.0025, 0.005, 0.02], HOR_N = [0.02, 0.03, 0.075];
const DUSK_H = [0.95, 0.40, 0.12], DUSK_Z = [0.10, 0.08, 0.30];
const v3 = (a) => `vec3(${a.map((x) => x.toFixed(4)).join(', ')})`;

export function makeSky(U) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: U.uSunDir, uMoonDir: U.uMoonDir, uFog: U.uFog,
      uSkyDay: U.uSkyDay, uDusk: U.uDusk, uTime: U.uTime,
    },
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uSunDir, uMoonDir, uFog;
      uniform float uSkyDay, uDusk, uTime;
      varying vec3 vDir;
      ${NOISE_GLSL}
      float cloudFbm(vec2 p) {
        float s = 0.0, a = 0.5;
        for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.07 + vec2(17.3, 9.1); a *= 0.5; }
        return s / 0.9375;
      }
      void main() {
        vec3 dir = normalize(vDir);
        float y = dir.y;
        vec3 zen = mix(${v3(ZEN_N)}, ${v3(ZEN_D)}, uSkyDay);
        vec3 hor = mix(${v3(HOR_N)}, ${v3(HOR_D)}, uSkyDay);
        vec3 sunFlat = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-4);
        float toSun = max(dot(normalize(vec3(dir.x, 0.0, dir.z) + 1e-4), sunFlat), 0.0);
        hor = mix(hor, ${v3(DUSK_H)}, (0.3 + 0.7 * toSun * toSun) * uDusk);
        zen = mix(zen, ${v3(DUSK_Z)}, uDusk * 0.8);
        vec3 col = mix(hor, zen, 1.0 - exp(-max(y, 0.0) * 7.0));

        // sun: a disc that blooms, and forward-scatter haze around it
        float sd = max(dot(dir, uSunDir), 0.0);
        vec3 sunCol = mix(vec3(1.0, 0.42, 0.12), vec3(1.0, 0.93, 0.80), clamp(uSunDir.y * 3.0, 0.0, 1.0));
        float up = smoothstep(-0.06, 0.02, uSunDir.y);
        float lit = max(uSkyDay, uDusk);
        col += sunCol * (pow(sd, 12.0) * 0.18 + pow(sd, 90.0) * 0.5) * up * lit;
        vec3 over = sunCol * smoothstep(0.99975, 0.9999, sd) * 30.0 * up;

        // moon, its halo, and the stars
        float md = max(dot(dir, uMoonDir), 0.0);
        float night = 1.0 - uSkyDay;
        col += vec3(0.55, 0.65, 1.0) * pow(md, 40.0) * 0.06 * night;
        over += vec3(0.9, 0.94, 1.0) * smoothstep(0.99955, 0.9997, md) * 2.4 * night * smoothstep(-0.02, 0.05, uMoonDir.y);
        vec2 sp = dir.xz / (abs(y) + 0.35) * 260.0;
        float st = step(0.9965, wHash(floor(sp)));
        float tw = 0.55 + 0.45 * sin(uTime * 2.0 + wHash(floor(sp) + 7.0) * 40.0);
        over += vec3(0.9, 0.95, 1.0) * st * tw * night * night * smoothstep(0.05, 0.3, y) * 1.4;

        // clouds on a flat layer, drifting; lit from the sun's side, dark at night
        vec2 uv = dir.xz / max(y, 0.06) * 0.35 + uTime * vec2(0.004, 0.002);
        float f = cloudFbm(uv);
        float cov = smoothstep(0.46, 0.74, f) * smoothstep(0.02, 0.22, y);
        vec3 cShade = mix(vec3(0.03, 0.035, 0.06), vec3(0.50, 0.54, 0.64), uSkyDay);
        cShade = mix(cShade, vec3(0.45, 0.26, 0.30), uDusk * 0.6);
        vec3 cloud = mix(cShade, sunCol * (0.85 + 0.6 * uSkyDay), pow(sd * 0.5 + 0.5, 3.0) * lit * 0.65);
        cloud *= mix(1.0, 0.7, smoothstep(0.6, 0.9, f));
        col = mix(col + over, cloud, cov * 0.92);

        // below the horizon: the fog colour, where the far sea fades into it
        col = mix(uFog, col, smoothstep(-0.04, 0.03, y));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 32, 20), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  return sky;
}

/** The sky's gradient (no sun, no clouds) toward a direction, in linear RGB:
 *  the CPU twin of the shader, used for the fog and the water's reflection. */
export function skyAt(out, dx, dy, dz, sun, day, dusk) {
  const fl = Math.hypot(dx, dz) || 1, sl = Math.hypot(sun.x, sun.z) || 1;
  const toSun = Math.max((dx * sun.x + dz * sun.z) / (fl * sl), 0);
  const w = (0.3 + 0.7 * toSun * toSun) * dusk;
  const t = 1 - Math.exp(-Math.max(dy, 0) * 7);
  // three times a frame: plain scalars, no scratch array or closure
  return out.setRGB(
    skyCh(0, day, dusk, w, t), skyCh(1, day, dusk, w, t), skyCh(2, day, dusk, w, t),
    THREE.LinearSRGBColorSpace);
}
function skyCh(k, day, dusk, w, t) {
  const zen = lerp(lerp(ZEN_N[k], ZEN_D[k], day), DUSK_Z[k], dusk * 0.8);
  const hor = lerp(lerp(HOR_N[k], HOR_D[k], day), DUSK_H[k], w);
  return lerp(hor, zen, t);
}

// ---------------- terrain ----------------

/**
 * Terrain shading on top of per-vertex sand/rock weights (vertex colour r/g):
 * the shared grass palette, micro mottling, slope rock, the path network and
 * a worn ring round the plaza, plus a small derivative bump.
 */
export function terrainMaterial(U) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  return patch(mat, 'world-terrain', (sh) => {
    Object.assign(sh.uniforms, { uMask: U.uMask, uLo: U.uLo, uWaterY: U.uWaterY });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTW; varying vec3 vTN;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vTW = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTN = normalize(mat3(modelMatrix) * objectNormal);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uMask;
        uniform float uLo, uWaterY;
        varying vec3 vTW; varying vec3 vTN;
        ${NOISE_GLSL}
        ${BUMP_GLSL}
        vec2 maskUv(vec2 wp) { return wp / ${EXTENT.toFixed(1)} + 0.5; }
        float tPath;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 wp = vTW.xz;
        vec3 c = grassColor(wp);
        vec3 sand = vec3(0.56, 0.44, 0.23) * mix(0.88, 1.06, vnoise(wp * 0.5));
        vec3 rock = vec3(0.20, 0.19, 0.18) * mix(0.72, 1.2, vnoise(wp * 0.35 + 3.0));
        float slope = smoothstep(0.86, 0.66, normalize(vTN).y);
        c = mix(c, sand, vColor.r);
        c = mix(c, rock, max(vColor.g, slope * (1.0 - vColor.r)));
        vec2 mk = texture2D(uMask, maskUv(wp)).rg;
        float ragged = (vnoise(wp * 1.3) - 0.5) * 0.4;
        tPath = smoothstep(0.3, 0.62, mk.r + ragged);
        float worn = smoothstep(17.8, 15.4, length(wp)) * (0.4 + 0.45 * vnoise(wp * 0.7));
        vec3 dirt = vec3(0.26, 0.18, 0.10) * mix(0.72, 1.12, vnoise(wp * 2.3));
        c = mix(c, dirt, max(tPath, worn) * (1.0 - vColor.r));
        if (uLo < 0.5) c *= mix(0.9, 1.07, vnoise(wp * 0.9));
        c *= mix(0.42, 1.0, smoothstep(uWaterY - 1.2, uWaterY + 0.5, vTW.y));   // wet sand, the sea floor
        diffuseColor.rgb = c;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (uLo < 0.5) {
          float bh = vnoise(vTW.xz * 1.7) * 0.05 + vnoise(vTW.xz * 4.3) * 0.02 - tPath * 0.03;
          normal = wBump(-vViewPosition, normal, bh * (1.0 - smoothstep(25.0, 60.0, length(vViewPosition))));
        }`);
  });
}

// ---------------- grass ----------------

const GRASS_TIERS = {
  medium: { count: 9000, r: 15 },
  high: { count: 30000, r: 26 },
  ultra: { count: 50000, r: 34 },
};
const GRASS_MAX = 50000;

/**
 * Tufts of three blades on one InstancedBufferGeometry. Each instance owns a
 * fixed point of a square tile (2R wide) that repeats across the island; the
 * vertex shader places the copy nearest the focus point, so the lawn follows
 * the player with no CPU work and every blade stays put in the world. Blades
 * fade to nothing at R, which hides the wrap. Height, paths and floors come
 * from the baked maps. One draw call, no shadow casting.
 */
export class Grass {
  constructor(scene, U, { waterY, stage }) {
    // one blade: two segments and a tip (x = side −1..1, y = height 0..1, z = blade index)
    const pos = [], nrm = [], idx = [];
    for (let b = 0; b < 3; b++) {
      const o = pos.length / 3;
      pos.push(-1, 0, b, 1, 0, b, -0.7, 0.45, b, 0.7, 0.45, b, 0, 1, b);
      for (let k = 0; k < 5; k++) nrm.push(0, 1, 0);
      idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2, o + 2, o + 3, o + 4);
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setIndex(idx);
    // R2 low-discrepancy points: any prefix of the list covers the tile evenly,
    // so a lower tier just draws fewer instances
    const off = new Float32Array(GRASS_MAX * 2), rnd = new Float32Array(GRASS_MAX * 2);
    const a1 = 0.7548776662466927, a2 = 0.5698402909980532;
    for (let i = 0; i < GRASS_MAX; i++) {
      off[i * 2] = (0.5 + a1 * (i + 1) + rand(-0.15, 0.15) / Math.sqrt(GRASS_MAX)) % 1;
      off[i * 2 + 1] = (0.5 + a2 * (i + 1) + rand(-0.15, 0.15) / Math.sqrt(GRASS_MAX)) % 1;
      rnd[i * 2] = Math.random();
      rnd[i * 2 + 1] = Math.random();
    }
    geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(off, 2));
    geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(rnd, 2));
    geo.instanceCount = GRASS_TIERS.high.count;

    this.u = {
      uCenter: { value: new THREE.Vector2() },
      uPlayer: { value: new THREE.Vector3(0, -99, 0) },
      uTile: { value: 52 },
      uR: { value: 26 },
      uWindDir: { value: new THREE.Vector2(0.8, 0.6) },
    };
    const G = this.u;
    const mat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.85, metalness: 0 });
    patch(mat, 'world-grass', (sh) => {
      Object.assign(sh.uniforms, G, {
        uTime: U.uTime, uHeight: U.uHeight, uMask: U.uMask, uHScale: U.uHScale, uHOff: U.uHOff,
      });
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
          attribute vec2 aOffset;
          attribute vec2 aRand;
          uniform vec2 uCenter, uWindDir;
          uniform vec3 uPlayer;
          uniform float uTile, uR, uTime;
          uniform sampler2D uHeight, uMask;
          uniform float uHScale, uHOff;
          varying vec3 vGrass;
          ${NOISE_GLSL}
          ${HUV_GLSL}`)
        .replace('#include <begin_vertex>', `
          vec2 gLocal = (fract(aOffset - uCenter / uTile) - 0.5) * uTile;
          vec2 gw = uCenter + gLocal;
          float gh = texture2D(uHeight, heightUv(gw)).r;
          vec2 gm = texture2D(uMask, maskUv(gw)).rg;
          float dens = 1.0 - smoothstep(0.12, 0.45, max(gm.r, gm.g));
          dens *= smoothstep(${(waterY + 1.5).toFixed(2)}, ${(waterY + 2.4).toFixed(2)}, gh) * (1.0 - smoothstep(8.3, 9.6, gh));
          dens *= smoothstep(15.7, 16.9, length(gw));
          dens *= smoothstep(5.9, 6.9, length(gw - vec2(${stage.x.toFixed(2)}, ${stage.z.toFixed(2)})));
          float bi = position.z;
          float gr = fract(aRand.y * (bi + 1.0) * 7.31);
          float fade = smoothstep(uR, uR * 0.72, length(gLocal));
          float hgt = mix(0.3, 0.72, aRand.y * 0.45 + gr * 0.55) * dens * fade * (0.65 + 0.7 * vnoise(gw * 0.13));
          float ang = aRand.x * 6.2831 + bi * 2.09;
          vec2 bdir = vec2(cos(ang), sin(ang));
          float oa = bi * 2.4 + aRand.y * 6.2831;
          vec2 base = gw + vec2(cos(oa), sin(oa)) * 0.14 * step(0.5, bi);
          float gt = position.y;
          // a slow rolling gust field over a quick flutter
          float gust = vnoise(base * 0.05 + uTime * vec2(0.32, 0.21));
          float flutter = sin(uTime * 2.3 + base.x * 0.7 + base.y * 0.5 + bi * 1.7) * 0.5 + 0.5;
          vec2 bend = uWindDir * ((gust * 0.8 + flutter * 0.18) * 0.55 * gt * gt);
          // JASON parts the grass where he walks
          vec2 away = base - uPlayer.xz;
          float pd = length(away);
          float push = (1.0 - smoothstep(0.25, 1.15, pd)) * step(abs(uPlayer.y - gh), 1.4);
          bend += away / max(pd, 1e-3) * push * 0.8 * gt;
          float wk = 0.045 * clamp(hgt * 5.0, 0.0, 1.0) * position.x;
          vec3 transformed = vec3(
            base.x + bdir.x * wk + bend.x * hgt,
            gh + gt * hgt * (1.0 - push * 0.5),
            base.y + bdir.y * wk + bend.y * hgt);
          vGrass = grassColor(gw) * mix(0.42, 1.05, gt) + vec3(0.025, 0.022, 0.0) * gt * gt;
        `);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vGrass;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( vGrass, opacity );')
        // lit like the ground under it, on both faces
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize( vNormal );');
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.mesh.userData.noShadow = true;
    this.mesh.userData.noAO = true;
    scene.add(this.mesh);
  }

  setTier(tier) {
    const t = GRASS_TIERS[tier?.name] ?? GRASS_TIERS.high;
    this.mesh.geometry.instanceCount = t.count;
    this.u.uR.value = t.r;
    this.u.uTile.value = t.r * 2;
    this.radius = t.r;
  }

  /** The lawn centres a little ahead of the player, where the camera looks. */
  update(px, py, pz, fx, fz) {
    const k = this.radius * 0.38;
    this.u.uCenter.value.set(px + fx * k, pz + fz * k);
    this.u.uPlayer.value.set(px, py, pz);
  }
}

// ---------------- water ----------------

export function makeWater(U, waterY) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: U.uTime, uHeight: U.uHeight, uHScale: U.uHScale, uHOff: U.uHOff,
      uKeyDir: U.uKeyDir, uKeyCol: U.uKeyCol, uLight: U.uLight,
      uZen: U.uZen, uHor: U.uHor, uFog: U.uFog, uFogD: U.uFogD,
    },
    transparent: true,
    fog: false,
    vertexShader: /* glsl */`
      uniform float uTime;
      varying vec3 vWorld;
      void main() {
        vec3 p = position;
        vec4 w0 = modelMatrix * vec4(p, 1.0);
        p.y += sin(w0.x * 0.08 + uTime * 1.1) * 0.22 + cos(w0.z * 0.07 + uTime * 0.8) * 0.22;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime, uLight, uFogD, uHScale, uHOff;
      uniform vec3 uKeyDir, uKeyCol, uZen, uHor, uFog;
      uniform sampler2D uHeight;
      varying vec3 vWorld;
      ${NOISE_GLSL}
      ${HUV_GLSL}
      // slope of one travelling ripple
      vec2 ripple(vec2 p, vec2 d, float f, float s, float a) {
        return d * (a * f * cos(dot(d, p) * f + uTime * s));
      }
      void main() {
        vec2 p = vWorld.xz;
        float t = uTime;
        float dist = length(cameraPosition - vWorld);
        // the swell's own slope, then small ripples and a noise breakup
        vec2 g = vec2(cos(p.x * 0.08 + t * 1.1) * 0.0176, -sin(p.y * 0.07 + t * 0.8) * 0.0154);
        g += ripple(p, vec2(0.8, 0.6), 1.1, 1.6, 0.035);
        g += ripple(p, vec2(-0.55, 0.83), 1.7, 2.1, 0.024);
        g += ripple(p, vec2(0.28, -0.96), 2.6, 2.9, 0.014);
        g += ripple(p, vec2(-0.93, -0.36), 3.7, 3.4, 0.009);
        float e = 0.35;
        vec2 q = p * 0.45 + t * vec2(0.07, 0.03);
        float n0 = vnoise(q);
        g += (vec2(vnoise(q + vec2(e, 0.0)), vnoise(q + vec2(0.0, e))) - n0) * 0.18;
        g *= 1.0 - smoothstep(50.0, 260.0, dist);
        vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
        vec3 V = normalize(cameraPosition - vWorld);
        float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
        vec3 R = reflect(-V, N);
        vec3 sky = mix(uHor, uZen, 1.0 - exp(-max(R.y, 0.0) * 7.0));

        float th = texture2D(uHeight, heightUv(p)).r;
        float depth = max(${waterY.toFixed(2)} - th, 0.0);
        vec3 shallow = vec3(0.03, 0.30, 0.31), deep = vec3(0.006, 0.045, 0.09);
        vec3 body = mix(shallow, deep, smoothstep(0.15, 4.0, depth)) * uLight;
        vec3 col = mix(body, sky * 0.85, fres);
        vec3 H = normalize(uKeyDir + V);
        col += uKeyCol * pow(max(dot(N, H), 0.0), 200.0) * 3.0;

        // foam where the sea meets the sand, breathing in and out
        float foam = smoothstep(0.45, 0.0, depth) * (0.55 + 0.45 * sin(t * 1.5 + depth * 14.0 + vnoise(p * 0.5) * 6.0));
        foam *= smoothstep(0.3, 0.6, vnoise(p * 1.8 + t * 0.25) * 0.6 + foam * 0.45);
        col = mix(col, vec3(0.85, 0.92, 0.95) * max(uLight, 0.08), foam * 0.8);

        float alpha = mix(0.55, 1.0, smoothstep(0.0, 2.0, depth));
        alpha = max(max(alpha, foam * 0.9), fres);
        // the same fog as the land, and a full fade into the horizon far out
        float fogF = 1.0 - exp(-pow(uFogD * dist, 2.0));
        float far = max(fogF, smoothstep(160.0, 430.0, dist));
        col = mix(col, uFog, far);
        gl_FragColor = vec4(col, mix(alpha, 1.0, far));
      }
    `,
  });
  const geo = new THREE.PlaneGeometry(900, 900, 48, 48);
  geo.rotateX(-Math.PI / 2);
  const water = new THREE.Mesh(geo, mat);
  water.position.y = waterY;
  water.userData.noAO = true;
  return water;
}

// ---------------- plaza ----------------

/**
 * Warm cobbles (world-space Voronoi, 0.55 m), mortar, a bevel from the edge
 * mask, two dark inlay rings and a centre star that glow in the stage's
 * magenta on the bass after dusk (U.uInlay = night × bass).
 */
export function makePlaza(U, radius, y) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0 });
  patch(mat, 'world-plaza', (sh) => {
    Object.assign(sh.uniforms, { uInlay: U.uInlay, uLo: U.uLo });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vPW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvPW = (modelMatrix * vec4(transformed, 1.0)).xz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uInlay, uLo;
        varying vec2 vPW;
        ${NOISE_GLSL}
        ${BUMP_GLSL}
        float pStone, pHash, pStripe;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 q = vPW / 0.46;
        vec2 ip = floor(q), fp = fract(q);
        float d1 = 8.0, d2 = 8.0;
        vec2 cid = vec2(0.0);
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 gg = vec2(float(i), float(j));
            vec2 rr = gg + wHash2(ip + gg) * 0.8 + 0.1 - fp;
            float dd = dot(rr, rr);
            if (dd < d1) { d2 = d1; d1 = dd; cid = ip + gg; } else if (dd < d2) { d2 = dd; }
          }
        }
        float edge = sqrt(d2) - sqrt(d1);
        float aa = fwidth(edge);
        pStone = smoothstep(0.04, 0.1 + aa, edge);
        pHash = wHash(cid + 3.7);
        // warm stones #a8927a / #8c7864 / #b89a78 (linear)
        vec3 sc = pHash < 0.33 ? vec3(0.39, 0.29, 0.19) : pHash < 0.66 ? vec3(0.26, 0.19, 0.13) : vec3(0.48, 0.33, 0.19);
        sc *= mix(0.82, 1.05, vnoise(vPW * 3.0)) * mix(0.85, 1.05, wHash(cid));
        vec3 pc = mix(vec3(0.045, 0.034, 0.026), sc, pStone);
        // inlay rings and the centre star, dark purple stone
        float r = length(vPW);
        float ar = fwidth(r) + 0.01;
        float ring = smoothstep(6.0 - ar, 6.0 + ar, r) - smoothstep(6.3 - ar, 6.3 + ar, r)
                   + smoothstep(14.3 - ar, 14.3 + ar, r) - smoothstep(14.8 - ar, 14.8 + ar, r);
        float an = atan(vPW.y, vPW.x);
        float starR = mix(0.55, 1.6, pow(abs(cos(an * 4.0)), 6.0));
        float star = 1.0 - smoothstep(starR - ar, starR + ar, r);
        float inlay = clamp(ring + star, 0.0, 1.0);
        pc = mix(pc, vec3(0.044, 0.024, 0.091) * mix(0.85, 1.1, vnoise(vPW * 5.0)), inlay);
        pStripe = (1.0 - smoothstep(0.0, 0.05 + ar, abs(r - 6.15))) + (1.0 - smoothstep(0.0, 0.07 + ar, abs(r - 14.55)))
                + star * (1.0 - smoothstep(0.0, 0.25, r)) + star * 0.35;
        pStone = max(pStone, inlay);
        diffuseColor.rgb = pc;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(1.0, mix(0.55, 0.8, pHash), pStone);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (uLo < 0.5) normal = wBump(-vViewPosition, normal, pStone * 0.018 * (1.0 - smoothstep(12.0, 30.0, length(vViewPosition))));`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(1.0, 0.07, 0.16) * pStripe * uInlay;`);
  });
  const plaza = new THREE.Mesh(new THREE.CircleGeometry(radius, 72), mat);
  plaza.rotation.x = -Math.PI / 2;
  plaza.position.y = y;
  plaza.receiveShadow = true;
  // a low bevelled stone kerb round the rim (flush enough to walk over)
  const prof = [[radius - 0.25, 0], [radius - 0.05, 0.045], [radius + 0.4, 0.045], [radius + 0.62, -0.12]]
    .map(([r, h]) => new THREE.Vector2(r, h));
  const kerb = new THREE.Mesh(
    new THREE.LatheGeometry(prof, 96),
    new THREE.MeshStandardMaterial({ color: 0x8f8373, roughness: 0.85 }));
  kerb.position.y = y;
  kerb.receiveShadow = true;
  return { plaza, kerb };
}

// ---------------- foliage ----------------

/** A lumpy cluster of four blobs with soft stylised normals (indexed, 168 vertices). */
export function canopyGeometry() {
  const blobs = [[0, 0, 0, 1], [0.7, 0.3, 0.2, 0.75], [-0.6, 0.25, -0.3, 0.7], [0.1, 0.7, -0.5, 0.6]];
  const parts = blobs.map(([x, y, z, r]) => new THREE.IcosahedronGeometry(r, 1).translate(x, y, z));
  const geo = weld(mergeGeos(parts));
  const pos = geo.attributes.position;
  const C = new THREE.Vector3(0.05, 0.25, -0.1), v = new THREE.Vector3(), d = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    d.copy(v).sub(C).normalize();
    v.addScaledVector(d, fbm(v.x * 1.9 + v.z * 0.7, v.y * 1.9 - v.z * 1.1, 2) * 0.14);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const nr = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    d.copy(v).sub(C).normalize().multiplyScalar(0.65);
    v.fromBufferAttribute(nr, i).multiplyScalar(0.35).add(d).normalize();
    nr.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeBoundingSphere();
  return geo;
}

/** Instance-coloured foliage that sways, with light through it against the sun. */
export function foliageMaterial(U) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0 });
  return patch(mat, 'world-foliage', (sh) => {
    Object.assign(sh.uniforms, { uTime: U.uTime, uSunView: U.uSunView, uKeyCol: U.uKeyCol });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float wph = instanceMatrix[3].x * 0.13 + instanceMatrix[3].z * 0.17;
          float wsw = sin(uTime * 1.1 + wph) + 0.35 * sin(uTime * 2.9 + wph * 1.7);
          transformed.xz += vec2(wsw, wsw * 0.6) * 0.045 * max(position.y + 0.6, 0.0);
        #endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunView, uKeyCol;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float back = pow(max(dot(-normalize(vViewPosition), uSunView), 0.0), 4.0);
        totalEmissiveRadiance += diffuseColor.rgb * uKeyCol * back * 0.3;`);
  });
}

// ---------------- flowers ----------------

export function flowerGeometry() {
  const stem = new THREE.BoxGeometry(0.022, 0.44, 0.022).translate(0, 0.22, 0);
  const head = new THREE.IcosahedronGeometry(0.075, 0).scale(1, 0.55, 1).translate(0, 0.46, 0);
  const geo = mergeGeos([stem, head]);
  geo.computeBoundingSphere();
  return geo;
}

export function flowerMaterial(U) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0 });
  return patch(mat, 'world-flower', (sh) => {
    sh.uniforms.uTime = U.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          transformed.xz += vec2(0.7, 0.5) * sin(uTime * 1.8 + instanceMatrix[3].x * 0.9 + instanceMatrix[3].z * 0.6) * 0.05 * position.y;
        #endif`)
      .replace('#include <color_vertex>', `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          if (position.y < 0.41) vColor = vec3(0.06, 0.2, 0.035);
        #endif`);
  });
}

// ---------------- the island sign ----------------

/** "JASON'S ISLAND" on a plank sign; the text redraws once the UI font arrives. */
export function makeSign() {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x6b4a33, roughness: 0.85 });
  const posts = new THREE.Mesh(mergeGeos([          // behind the board, clear of the lettering
    new THREE.BoxGeometry(0.14, 2.3, 0.14).translate(-1.05, 1.15, -0.13),
    new THREE.BoxGeometry(0.14, 2.3, 0.14).translate(1.05, 1.15, -0.13),
  ]), wood);
  posts.castShadow = true;
  const cv = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  let map = null;
  if (cv) {
    cv.width = 512; cv.height = 160;
    map = new THREE.CanvasTexture(cv);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    const draw = () => {
      const c = cv.getContext('2d');
      if (!c) return;
      const gr = c.createLinearGradient(0, 0, 0, 160);
      gr.addColorStop(0, '#a0703f'); gr.addColorStop(1, '#7d5530');
      c.fillStyle = gr; c.fillRect(0, 0, 512, 160);
      c.fillStyle = 'rgba(60,35,18,0.35)';
      for (let k = 1; k < 4; k++) c.fillRect(0, k * 40 - 1, 512, 2);          // plank seams
      c.strokeStyle = '#3d2614'; c.lineWidth = 10; c.strokeRect(5, 5, 502, 150);
      let px = 64;
      do { c.font = `bold ${px}px "Chakra Petch", "Segoe UI", system-ui, sans-serif`; px -= 2; }
      while (px > 30 && c.measureText("JASON'S ISLAND").width > 452);
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.lineWidth = 8; c.strokeStyle = '#2a1a0c'; c.strokeText("JASON'S ISLAND", 256, 84);
      c.fillStyle = '#ffd76e'; c.fillText("JASON'S ISLAND", 256, 84);
      map.needsUpdate = true;
    };
    draw();
    document.fonts?.load?.('bold 64px "Chakra Petch"').then(draw, () => {});
  }
  const boardMat = new THREE.MeshStandardMaterial({ color: map ? 0xffffff : 0x8a5d34, map, roughness: 0.8 });
  const board = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.78, 0.1), [wood, wood, wood, wood, boardMat, boardMat]);
  board.position.y = 1.85;
  board.castShadow = true;
  g.add(posts, board);
  return g;
}

// ---------------- the boat ----------------

/** A little rowboat: a tapered hull with a painted band (vertex colours). */
export function makeBoat() {
  const geo = new THREE.BoxGeometry(1.3, 0.55, 3.4, 2, 4, 8);
  const p = geo.attributes.position, nr = geo.attributes.normal;
  const col = new Float32Array(p.count * 3);
  const hull = new THREE.Color(0xf2ece0), band = new THREE.Color(0xff4d6d), deck = new THREE.Color(0x6b4a33);
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i);
    const z = p.getZ(i);
    const c = nr.getY(i) > 0.5 ? deck : y > 0.05 ? band : hull;   // the top face is the deck
    const t = z / 1.7;
    x *= 1 - Math.pow(Math.max(t, 0), 2) * 0.88;         // pointed bow at +z
    x *= y < 0 ? 0.62 : 1;                                // narrower keel
    y += Math.pow(Math.abs(t), 3) * 0.12;                 // sheer: the ends lift
    p.setXYZ(i, x, y, z);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const boat = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }));
  boat.castShadow = true;
  return boat;
}

// ---------------- the Village Legend statue ----------------

/**
 * JASON in gold on a stone pedestal. The rig is posed once and baked into a
 * single mesh (one draw call; a statue does not need limbs), then its
 * materials are freed. Rises out of the plaza the moment he becomes legend.
 */
export class LegendStatue {
  constructor(scene, x, y, z, faceTo) {
    this.group = new THREE.Group();
    this.group.position.set(x, y, z);
    this.group.rotation.y = Math.atan2(faceTo.x - x, faceTo.z - z);
    this.baseY = y;
    const rig = createSprunki({ ...JASON_SPEC }, { scale: 1.9 });
    rig.update?.(0.016, { anim: 'idle', speed: 0, beat: 0, energy: 0 });
    rig.group.updateMatrixWorld(true);
    const parts = [];
    rig.group.traverseVisible((o) => {
      if (o.isMesh && o.geometry?.attributes?.position) parts.push(o.geometry.clone().applyMatrix4(o.matrixWorld));
    });
    disposeRig(rig);
    const figGeo = mergeGeos(parts);
    figGeo.computeBoundingSphere();
    this.goldMat = new THREE.MeshStandardMaterial({
      color: 0xffc21a, metalness: 0.85, roughness: 0.3, emissive: 0x553d00, emissiveIntensity: 0.25,
    });
    this.figure = new THREE.Mesh(figGeo, this.goldMat);
    this.figure.position.y = 1.0;
    this.figure.castShadow = true;
    const stone = new THREE.MeshStandardMaterial({ color: 0xa89a86, roughness: 0.8 });
    this.pedestal = new THREE.Mesh(mergeGeos([
      new THREE.CylinderGeometry(1.1, 1.4, 0.85, 28).translate(0, 0.425, 0),
      new THREE.CylinderGeometry(1.22, 1.22, 0.15, 28).translate(0, 0.925, 0),
    ]), stone);
    this.pedestal.castShadow = this.pedestal.receiveShadow = true;
    this.group.add(this.pedestal, this.figure);
    this.group.visible = false;
    this._rise = 0;
    scene.add(this.group);
  }

  show(on, { rise = false } = {}) {
    this.group.visible = on;
    this._rise = on && rise ? 1 : 0;
    this.group.position.y = this.baseY - this._rise * 3.4;
  }

  update(dt, t, night) {
    if (!this.group.visible) return;
    if (this._rise > 0) {
      this._rise = Math.max(0, this._rise - dt / 3.2);
      const e = this._rise * this._rise * (3 - 2 * this._rise);
      this.group.position.y = this.baseY - e * 3.4 + (this._rise > 0 ? Math.sin(t * 40) * 0.015 : 0);
    }
    this.figure.position.y = 1.0 + Math.sin(t * 0.9) * 0.04;
    this.goldMat.emissiveIntensity = 0.25 + night * 1.1;
  }
}
