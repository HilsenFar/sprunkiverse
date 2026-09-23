// ============================================================
//  GOD MODE — the island's surface, the sea, the sky and the day.
//
//  buildTerrain()  the island mesh: slope/height coloured (sand, meadow,
//                  moss, rock strata), a fragment noise that breaks up the
//                  vertex colours, underwater triangles dropped
//  buildWater()    an opaque PBR sea that knows the depth under every pixel
//                  (a baked depth texture): turquoise shallows, deep blue
//                  water, a foam lip and rolling foam bands on the beaches,
//                  scrolling analytic wave normals (sun glints + sky
//                  reflections come from the PBR lighting)
//  buildSky()      the sky dome: day/dusk/night gradient, sun and moon discs,
//                  drifting clouds, stars, and the Neon age's aurora
//  skyState()      the light of a moment: the time of day (0..1) and the age
//                  give the sun/moon direction, every colour and intensity
// ============================================================
import * as THREE from 'three';
import { clamp, lerp, fbm } from '../../core/utils.js';
import {
  WATER_Y, TERRAIN_SIZE, TERRAIN_SEG, heightAt, coastAt, HeightGrid,
} from './terrain.js';

const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Value noise (+ its analytic gradient) for the GPU; shared by the surfaces. */
export const NOISE_GLSL = /* glsl */`
float gHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float gNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), u.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// .x value, .yz gradient
vec3 gNoiseD(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = gHash(i), b = gHash(i + vec2(1.0, 0.0)), c = gHash(i + vec2(0.0, 1.0)), d = gHash(i + vec2(1.0, 1.0));
  return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
              du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
}
`;

// ------------------------------------------------------------
//  Terrain
// ------------------------------------------------------------
const GC = {
  grass: new THREE.Color(0x5b9a4c), dry: new THREE.Color(0x9aa65a), moss: new THREE.Color(0x5f8a48),
  rock: new THREE.Color(0x857d70), rockDark: new THREE.Color(0x5c554c), sand: new THREE.Color(0xdcc58e),
  wet: new THREE.Color(0xa08a5e), seabed: new THREE.Color(0x7c6e50),
};
const _tc = new THREE.Color();
const _cst = {};

/** The ground colour at (x, z): height h, normal.y ny. Also tints the grass tufts. */
export function groundColor(x, z, h, ny, out) {
  const { cliff } = coastAt(x, z, _cst);
  const n = fbm(x * 0.06 + 80, z * 0.06, 3) * 0.5 + 0.5;
  out.copy(GC.grass).lerp(GC.dry, clamp(n * 1.1 - 0.15, 0, 1));
  out.lerp(GC.moss, sstep(7, 13, h) * 0.75);
  // sand along the waterline: a wide strip on the beach, a thin one under cliffs
  const sandTop = WATER_Y + lerp(2.3, 0.9, cliff);
  out.lerp(GC.sand, sstep(sandTop, sandTop - 0.9, h));
  out.lerp(GC.wet, sstep(WATER_Y + 0.45, WATER_Y - 0.05, h));
  out.lerp(GC.seabed, sstep(WATER_Y - 0.5, WATER_Y - 3, h));
  // bare rock where it is steep, banded like strata
  const rockK = sstep(0.86, 0.64, ny);
  if (rockK > 0) {
    _tc.copy(GC.rock).lerp(GC.rockDark, 0.5 + 0.5 * Math.sin(h * 2.6 + n * 2.5));
    out.lerp(_tc, rockK);
  }
  return out;
}

export function buildTerrain() {
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEG, TERRAIN_SEG);
  geo.rotateX(-Math.PI / 2);
  geo.deleteAttribute('uv');
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const nor = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    groundColor(pos.getX(i), pos.getZ(i), pos.getY(i), nor.getY(i), c);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  // triangles deep under the (opaque) sea are never seen: drop them from
  // both the main and the shadow pass (about half the grid)
  const idx = geo.index.array;
  const keep = [];
  const deep = WATER_Y - 1.5;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], d = idx[t + 2];
    if (pos.getY(a) > deep || pos.getY(b) > deep || pos.getY(d) > deep) keep.push(a, b, d);
  }
  geo.setIndex(keep);
  const hgrid = HeightGrid.fromGeometry(geo, TERRAIN_SIZE, TERRAIN_SEG);

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.93 });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGW;\nvarying vec3 vGN;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vGW = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vGN = normalize(mat3(modelMatrix) * objectNormal);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGW;\nvarying vec3 vGN;\n${NOISE_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        // break up the vertex-colour blotches: a broad and a fine grain
        float gn = gNoise(vGW.xz * 0.35) * 0.6 + gNoise(vGW.xz * 1.9 + 7.0) * 0.4;
        diffuseColor.rgb *= 0.84 + 0.32 * gn;
        // cliffs and risers: rock strata and vertical streaks, per pixel (the
        // grid is too coarse to carry them in its vertex colours)
        float steep = 1.0 - smoothstep(0.6, 0.84, normalize(vGN).y);
        if (steep > 0.0) {
          float strata = 0.5 + 0.5 * sin(vGW.y * 2.8 + gNoise(vGW.xz * 0.2) * 3.0);
          float streak = gNoise(vec2((vGW.x + vGW.z) * 0.9, vGW.y * 4.0));
          vec3 rock = mix(vec3(0.16, 0.15, 0.135), vec3(0.34, 0.31, 0.27), strata * 0.55 + streak * 0.45);
          diffuseColor.rgb = mix(diffuseColor.rgb, rock * (0.85 + 0.3 * gn), steep * 0.85);
        }`);
  };
  mat.customProgramCacheKey = () => 'god-terrain-v3';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = true;           // ridges and cliffs shade the land behind them
  return { mesh, hgrid };
}

// ------------------------------------------------------------
//  Water
// ------------------------------------------------------------
const DEPTH_N = 256;
const DEPTH_MIN = -2, DEPTH_RANGE = 12;       // encoded depth: -2 (dry) .. 10 units

/** Bake the depth under the sea (from the drawn surface) into an R8 texture. */
function bakeDepth(hgrid) {
  const data = new Uint8Array(DEPTH_N * DEPTH_N);
  const half = TERRAIN_SIZE / 2;
  for (let j = 0; j < DEPTH_N; j++) {
    const z = ((j + 0.5) / DEPTH_N) * TERRAIN_SIZE - half;
    for (let i = 0; i < DEPTH_N; i++) {
      const x = ((i + 0.5) / DEPTH_N) * TERRAIN_SIZE - half;
      const dep = WATER_Y - hgrid.sample(x, z);
      data[j * DEPTH_N + i] = Math.round(clamp((dep - DEPTH_MIN) / DEPTH_RANGE, 0, 1) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, DEPTH_N, DEPTH_N, THREE.RedFormat, THREE.UnsignedByteType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export function buildWater(hgrid, tierName = 'high') {
  const uniforms = {
    uTime: { value: 0 },
    uDepthTex: { value: bakeDepth(hgrid) },
    uHalf: { value: TERRAIN_SIZE / 2 },
    uShallow: { value: new THREE.Color(0x2cc4bc) },
    uDeep: { value: new THREE.Color(0x06203a) },
    uSand: { value: new THREE.Color(0xc8b27a) },
    uFoam: { value: new THREE.Color(0xf4fbff) },
  };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.07, metalness: 0 });
  mat.defines = { WATER_Q: tierName === 'medium' ? 1 : 2 };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', /* glsl */`#include <common>
        varying vec3 vWW;
        uniform float uTime, uHalf;
        uniform sampler2D uDepthTex;
        uniform vec3 uShallow, uDeep, uSand, uFoam;
        ${NOISE_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        vec2 wp = vWW.xz;
        vec2 duv = (wp + uHalf) / (2.0 * uHalf);
        float inBox = step(0.0, duv.x) * step(duv.x, 1.0) * step(0.0, duv.y) * step(duv.y, 1.0);
        float dep = mix(10.0, texture2D(uDepthTex, clamp(duv, 0.0, 1.0)).r * ${DEPTH_RANGE.toFixed(1)} + ${DEPTH_MIN.toFixed(1)}, inBox);
        float wob = gNoise(wp * 0.45 + uTime * 0.05);
        vec3 wc = mix(uShallow, uDeep, smoothstep(0.0, 7.0, dep));
        wc = mix(uSand, wc, smoothstep(0.0, 1.1, dep));          // the sand shows through at the edge
        // foam: a broken lip at the waterline, and bands rolling in over the shallows
        float lip = 1.0 - smoothstep(0.0, 0.3 + wob * 0.2, dep);
        float band = smoothstep(0.78, 1.0, 0.5 + 0.5 * sin(dep * 6.0 - uTime * 1.6 + wob * 4.0))
                   * (1.0 - smoothstep(0.15, 1.7, dep));
        float foam = clamp(max(lip, band * 0.7), 0.0, 1.0) * smoothstep(0.2, 0.55, gNoise(wp * 2.3 - uTime * 0.25) + lip * 0.4);
        diffuseColor.rgb = mix(wc, uFoam, foam);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.75, foam);`)
      .replace('#include <normal_fragment_maps>', /* glsl */`#include <normal_fragment_maps>
        {
          // two (HIGH: three) octaves of scrolling value-noise slopes
          const mat2 R1 = mat2(0.8, -0.6, 0.6, 0.8);
          const mat2 R2 = mat2(0.6, 0.8, -0.8, 0.6);
          vec2 g = gNoiseD(wp * 0.15 + vec2(0.36, 0.12) * uTime).yz * (0.15 * 0.9);
          g += (gNoiseD(R1 * wp * 0.43 + vec2(-0.35, 0.3) * uTime).yz * R1) * (0.43 * 0.28);
          #if WATER_Q > 1
          g += (gNoiseD(R2 * wp * 1.3 + vec2(0.2, -0.55) * uTime).yz * R2) * (1.3 * 0.06);
          #endif
          g *= (1.0 - foam * 0.6) / (1.0 + length(vWW - cameraPosition) * 0.007);
          normal = normalize((viewMatrix * vec4(normalize(vec3(-g.x, 1.0, -g.y)), 0.0)).xyz);
        }`);
  };
  mat.customProgramCacheKey = () => `god-water-${mat.defines.WATER_Q}`;
  const geo = new THREE.PlaneGeometry(1600, 1600, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = WATER_Y;
  mesh.receiveShadow = true;
  mesh.userData.noShadow = true;
  return {
    mesh, uniforms,
    setTier(name) {
      const q = name === 'medium' ? 1 : 2;
      if (mat.defines.WATER_Q !== q) { mat.defines.WATER_Q = q; mat.needsUpdate = true; }
    },
    dispose() { uniforms.uDepthTex.value.dispose(); },
  };
}

// ------------------------------------------------------------
//  Sky
// ------------------------------------------------------------
export function buildSky(tierName = 'high') {
  const uniforms = {
    uTime: { value: 0 }, uDim: { value: 0 },
    uTop: { value: new THREE.Color() }, uHor: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uSunK: { value: 1 },
    uMoonDir: { value: new THREE.Vector3(0, -1, 0) }, uNight: { value: 0 },
    uAurora: { value: 0 }, uAuroraA: { value: new THREE.Color(0xff4df0) }, uAuroraB: { value: new THREE.Color(0x3fe8ff) },
    uCloud: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms,
    defines: { CLOUD_Q: tierName === 'medium' ? 1 : 2 },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uDim, uSunK, uNight, uAurora, uCloud;
      uniform vec3 uTop, uHor, uSunDir, uSunCol, uMoonDir, uAuroraA, uAuroraB;
      varying vec3 vDir;
      ${NOISE_GLSL}
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main(){
        vec3 d = normalize(vDir);
        float y = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHor, uTop, pow(y, 0.5));
        // the sun: a wide glow, a halo and a disc bright enough to bloom
        float sd = max(dot(d, uSunDir), 0.0);
        col += uSunCol * (pow(sd, 6.0) * 0.28 + pow(sd, 60.0) * 0.5) * uSunK;
        col += uSunCol * smoothstep(0.99955, 0.99975, sd) * 7.0 * uSunK;
        // the moon
        float md = max(dot(d, uMoonDir), 0.0);
        col += vec3(0.8, 0.86, 1.0) * (smoothstep(0.99935, 0.99955, md) * 2.4 + pow(md, 40.0) * 0.1) * uNight;
        // stars
        float st = step(0.9988, hash(floor(d.xz * 320.0) + floor(d.y * 320.0)));
        col += vec3(0.9) * st * (0.5 + 0.5 * sin(uTime * 2.0 + hash(d.xy * 51.0) * 30.0)) * smoothstep(0.05, 0.4, d.y) * uNight;
        // aurora (Neon age): curtains that sway over the northern sky
        if (uAurora > 0.001) {
          float cur = 0.5 + 0.5 * sin(d.x * 8.0 + uTime * 0.2 + sin(d.z * 5.0 + uTime * 0.13) * 2.0);
          float band = smoothstep(0.12, 0.35, d.y) * (1.0 - smoothstep(0.45, 0.8, d.y));
          col += mix(uAuroraA, uAuroraB, 0.5 + 0.5 * sin(d.z * 3.0 + uTime * 0.05)) * cur * cur * band * uAurora * 0.55;
        }
        // drifting clouds, lit from the sun's side
        if (d.y > 0.0 && uCloud > 0.0) {
          vec2 cp = d.xz / (d.y + 0.18) * 1.4 + vec2(uTime * 0.012, uTime * 0.005);
          float c = gNoise(cp) * 0.6 + gNoise(cp * 2.3 + 3.1) * 0.4;
          #if CLOUD_Q > 1
          c = c * 0.8 + gNoise(cp * 5.1 - 1.7) * 0.2;
          #endif
          float cl = smoothstep(0.52, 0.8, c) * smoothstep(0.02, 0.22, d.y) * uCloud;
          vec3 cc = mix(uHor * 1.08, uTop * 0.7, 0.35) + uSunCol * pow(sd, 3.0) * 0.35 * uSunK;
          col = mix(col, cc, cl * 0.8);
        }
        col *= 1.0 - uDim;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 16), mat);
  mesh.renderOrder = -10;          // first: the sea and the island draw over it
  mesh.frustumCulled = false;
  mesh.userData.noShadow = true;
  return {
    mesh, uniforms,
    setTier(name) {
      const q = name === 'medium' ? 1 : 2;
      if (mat.defines.CLOUD_Q !== q) { mat.defines.CLOUD_Q = q; mat.needsUpdate = true; }
    },
  };
}

// ------------------------------------------------------------
//  The day
// ------------------------------------------------------------
export const DAY_LEN = 240;              // seconds for a whole day and night
const DAY_FRAC = 0.7;                     // share of the cycle with the sun up

// the three moods of the day, blended by the sun's height (sRGB hex)
const PAL = {
  day:   { top: 0x3570c8, hor: 0x9dc0e4, light: 0xfff1dc, lightI: 2.7, hemiSky: 0xcfe0ff, hemiGnd: 0x5d6a3a, hemiI: 0.7, env: 0.55, fog: 0.0034 },
  dusk:  { top: 0x2a3470, hor: 0xe08a66, light: 0xffa060, lightI: 1.9, hemiSky: 0xffb090, hemiGnd: 0x3a2a40, hemiI: 0.5, env: 0.45, fog: 0.0045 },
  night: { top: 0x060a1c, hor: 0x1a2450, light: 0x9fb4ff, lightI: 0.8, hemiSky: 0x6a7aff, hemiGnd: 0x1a1428, hemiI: 0.42, env: 0.38, fog: 0.0058 },
};
const PAL_COLORS = ['top', 'hor', 'light', 'hemiSky', 'hemiGnd'];
const PAL_NUMS = ['hemiI', 'env', 'fog'];
for (const p of Object.values(PAL)) {
  for (const k of PAL_COLORS) p[k] = new THREE.Color(p[k]);
}

/** Each age tints the sky: warm stone, gold bronze, electric cyan, neon magenta (+ aurora). */
export const AGE_SKY = [
  { accent: new THREE.Color(0xffb070), k: 0.18, aurora: 0 },
  { accent: new THREE.Color(0xffc84a), k: 0.26, aurora: 0 },
  { accent: new THREE.Color(0x3fd8ff), k: 0.32, aurora: 0 },
  { accent: new THREE.Color(0xff4df0), k: 0.4, aurora: 1 },
];

/** The env maps a round bakes (in _build): their colours and a representative light. */
export const ENV_DEFS = {
  day: { top: 0x3b74c4, horizon: 0xa6c4e0, ground: 0x2a4a44, sunDir: [0.2, 0.8, -0.55], sunColor: 0xfff1dc, sunIntensity: 6 },
  dusk: { top: 0x2a3470, horizon: 0xe08a66, ground: 0x241c30, sunDir: [0.85, 0.12, -0.5], sunColor: 0xffa060, sunIntensity: 5 },
  night: { top: 0x060a1c, horizon: 0x18204a, ground: 0x0a0c18, sunDir: [-0.4, 0.6, -0.5], sunColor: 0x9fb4ff, sunIntensity: 1.5 },
};

function arcDir(theta, out) {
  // east (+x) at sunrise, high in the south-west at noon, shadows falling
  // toward the default camera
  return out.set(Math.cos(theta) * 0.85, Math.sin(theta) * 0.78 + 0.04, -0.55).normalize();
}

/**
 * The light of the moment. p = time of day 0..1 (0 = sunrise), age 1..4.
 * Writes into `s` (reused every frame).
 */
export function skyState(p, age, s) {
  const u = ((p % 1) + 1) % 1;
  const theta = u < DAY_FRAC ? (u / DAY_FRAC) * Math.PI : Math.PI + ((u - DAY_FRAC) / (1 - DAY_FRAC)) * Math.PI;
  const e = Math.sin(theta);                // + sun up, - night
  s.sunDir ??= new THREE.Vector3();
  s.moonDir ??= new THREE.Vector3();
  s.lightDir ??= new THREE.Vector3();
  for (const k of PAL_COLORS) s[k] ??= new THREE.Color();
  arcDir(theta, s.sunDir);
  arcDir(theta - Math.PI, s.moonDir);
  const day = sstep(0.06, 0.38, e), night = sstep(0.0, -0.22, e);
  const dusk = Math.max(0, 1 - day - night);
  s.day = day; s.dusk = dusk; s.night = night; s.elev = e;
  for (const k of PAL_COLORS) {
    const a = PAL.day[k], b = PAL.dusk[k], c = PAL.night[k];
    s[k].setRGB(a.r * day + b.r * dusk + c.r * night, a.g * day + b.g * dusk + c.g * night, a.b * day + b.b * dusk + c.b * night);
  }
  for (const k of PAL_NUMS) s[k] = PAL.day[k] * day + PAL.dusk[k] * dusk + PAL.night[k] * night;
  // the light: the sun by day, the moon by night; it fades out at the horizon
  // so the switch between the two is never seen
  if (e >= 0) {
    s.lightDir.copy(s.sunDir);
    s.lightI = lerp(PAL.dusk.lightI, PAL.day.lightI, day) * sstep(-0.01, 0.16, e);
  } else {
    s.lightDir.copy(s.moonDir);
    s.lightI = PAL.night.lightI * sstep(0.01, 0.2, -e);
  }
  s.sunK = sstep(-0.08, 0.05, e);
  // the age's accent colours the horizon and the fog, most at dusk and night
  const a = AGE_SKY[Math.max(0, Math.min(3, age - 1))];
  const k = a.k * (0.3 * day + dusk + 0.45 * night);
  s.hor.lerp(a.accent, k);
  s.top.lerp(_tc.copy(a.accent).multiplyScalar(0.35), k * 0.5);
  s.aurora = a.aurora * sstep(0.2, 0.9, night + dusk * 0.3);
  s.envKey = day > 0.55 ? 'day' : night > 0.55 ? 'night' : 'dusk';
  return s;
}
