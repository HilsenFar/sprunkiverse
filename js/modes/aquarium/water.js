// ============================================================
//  SEA-SPRUNKIES — the water itself: caustics, the water column
//  behind everything, the underside of the surface, god rays and
//  the aquarium glass. Everything here is procedural and built once.
// ============================================================
import * as THREE from 'three';

export const SURF_Y = 20;        // the water surface (seen from below)
export const FLOOR_Y = -14;      // mean sand level

// ---------------- caustics ----------------

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * A tileable caustic network: the F2-F1 edges of a wrapped Worley field,
 * sharpened into thin bright lines. Seeded, so the sea looks the same every
 * visit. About 10 ms for 256².
 */
export function makeCausticTexture(N = 256, P = 24, seed = 7) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const px = new Float32Array(P), py = new Float32Array(P);
  for (let i = 0; i < P; i++) { px[i] = rnd(); py[i] = rnd(); }
  const vals = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = (y + 0.5) / N;
    for (let x = 0; x < N; x++) {
      const u = (x + 0.5) / N;
      let f1 = 9, f2 = 9;
      for (let i = 0; i < P; i++) {
        let dx = Math.abs(u - px[i]); if (dx > 0.5) dx = 1 - dx;
        let dy = Math.abs(v - py[i]); if (dy > 0.5) dy = 1 - dy;
        const d = dx * dx + dy * dy;
        if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
      }
      const e = Math.sqrt(f2) - Math.sqrt(f1);
      vals[y * N + x] = Math.pow(1 - smooth(0, 0.075, e), 2.2);
    }
  }
  const data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    const b = Math.round(vals[i] * 255);
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  // the shader multiplies light by (c / mean): measure the mean of the
  // min() of two independent samples, which is what the shader takes
  let sum = 0;
  const M = 20000;
  for (let i = 0; i < M; i++) {
    sum += Math.min(vals[(rnd() * N * N) | 0], vals[(rnd() * N * N) | 0]);
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  tex.userData.mean = Math.max(0.02, sum / M);
  return tex;
}

const CAUS_VERT_PARS = /* glsl */`
varying vec3 vCausWP;
`;
const CAUS_VERT = /* glsl */`
#include <project_vertex>
{
  vec4 cwp = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    cwp = instanceMatrix * cwp;
  #endif
  vCausWP = (modelMatrix * cwp).xyz;
}
`;
const CAUS_FRAG_PARS = /* glsl */`
uniform sampler2D uCaus;
uniform float uCausT, uCausK, uCausGain;
uniform vec2 uCausDir;
varying vec3 vCausWP;
vec3 causScale() {
  vec2 cp = vCausWP.xz - vCausWP.y * uCausDir;
  vec2 ca = cp * 0.085 + uCausT * vec2(0.021, 0.013);
  vec2 cb = cp * 0.113 - uCausT * vec2(0.017, 0.026);
  #ifdef CAUS_RGB
    vec2 o = vec2(0.0035, 0.0);
    vec3 c = min(
      vec3(texture2D(uCaus, ca + o).r, texture2D(uCaus, ca).r, texture2D(uCaus, ca - o).r),
      vec3(texture2D(uCaus, cb + o).r, texture2D(uCaus, cb).r, texture2D(uCaus, cb - o).r));
  #else
    vec3 c = vec3(min(texture2D(uCaus, ca).r, texture2D(uCaus, cb).r));
  #endif
  return max(vec3(0.0), 1.0 + uCausK * (c * uCausGain - 1.0));
}
`;
// Caustics are the sun's own light, focused: they scale the sun's colour
// inside three's directional-light loop, after its shadow. The sun is the
// only shadow-casting directional light and three sorts shadow casters
// first, so it is always index 0. Its shadow, faces turned away from it and
// every other light (the camera fill, the chest and jam point lights) get
// none, and the average brightness of a sunlit surface stays what it was.
const DIR_NEEDLE = 'getDirectionalLightInfo( directionalLight, directLight );';
const CAUS_SUN_ONLY = THREE.ShaderChunk.lights_fragment_begin.includes(DIR_NEEDLE);
const CAUS_BEGIN = 'vec3 causSun = causScale();\n' + THREE.ShaderChunk.lights_fragment_begin.replace(
  DIR_NEEDLE, DIR_NEEDLE + '\n\t\tif ( UNROLLED_LOOP_INDEX == 0 ) directLight.color *= causSun;');
// (if a future three renames that line: scale all direct diffuse light instead)
const CAUS_END = '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= causScale();\n';

/**
 * Shared caustic uniforms plus a material patcher. `apply(mat, key)` chains
 * onto any onBeforeCompile the material already has; `key` names that hook
 * for the program cache (materials with the same key must build the same
 * shader). setRGB() switches the chromatic three-sample version (HIGH+).
 */
export class Caustics {
  constructor(tex) {
    this.tex = tex;
    this.uniforms = {
      uCaus: { value: tex },
      uCausT: { value: 0 },
      uCausK: { value: 0.55 },
      uCausGain: { value: 1 / tex.userData.mean },
      uCausDir: { value: new THREE.Vector2(0.25, 0.2) },
    };
    this.mats = new Set();
    this.rgb = false;
  }

  apply(mat, key) {
    const prev = mat.onBeforeCompile;
    const hasPrev = prev && prev !== THREE.Material.prototype.onBeforeCompile;
    mat.onBeforeCompile = (sh, r) => {
      if (hasPrev) prev.call(mat, sh, r);
      Object.assign(sh.uniforms, this.uniforms);
      sh.vertexShader = CAUS_VERT_PARS + sh.vertexShader.replace('#include <project_vertex>', CAUS_VERT);
      sh.fragmentShader = CAUS_FRAG_PARS + (CAUS_SUN_ONLY
        ? sh.fragmentShader.replace('#include <lights_fragment_begin>', CAUS_BEGIN)
        : sh.fragmentShader.replace('#include <lights_fragment_end>', CAUS_END));
    };
    mat.customProgramCacheKey = () => `aqua-caus-${key}`;
    mat.defines ??= {};
    if (this.rgb) mat.defines.CAUS_RGB = '';
    this.mats.add(mat);
    return mat;
  }

  setRGB(on) {
    if (this.rgb === on) return;
    this.rgb = on;
    for (const m of this.mats) {
      if (on) m.defines.CAUS_RGB = ''; else delete m.defines.CAUS_RGB;
      m.needsUpdate = true;
    }
  }

  /** sunDir: direction TOWARD the sun (normalised); caustics follow its slant. */
  setSun(sunDir) {
    this.uniforms.uCausDir.value.set(sunDir.x / Math.max(0.2, sunDir.y), sunDir.z / Math.max(0.2, sunDir.y));
  }
}

// ---------------- the water column (background dome) ----------------

const DOME_VS = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;            // on the far plane, always behind everything
}
`;
const DOME_FS = /* glsl */`
uniform vec3 uDeep, uFog, uSurf;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 col = mix(uDeep, uFog, smoothstep(-0.75, -0.02, d.y));
  col = mix(col, uSurf, smoothstep(0.03, 0.8, d.y));
  gl_FragColor = vec4(col, 1.0);
}
`;

/** Water all around: deep blue below, the fog tone at the horizon (so fogged
 *  things melt into it), brighter toward the surface. Follows the camera. */
export class WaterDome {
  constructor(scene) {
    this.uniforms = {
      uDeep: { value: new THREE.Color() },
      uFog: { value: new THREE.Color() },
      uSurf: { value: new THREE.Color() },
    };
    this.mesh = new THREE.Mesh(
      new THREE.SphereGeometry(300, 32, 16),
      new THREE.ShaderMaterial({
        uniforms: this.uniforms, vertexShader: DOME_VS, fragmentShader: DOME_FS,
        side: THREE.BackSide, depthWrite: false, fog: false,
      }));
    this.mesh.renderOrder = -10;
    this.mesh.frustumCulled = false;
    this.mesh.userData.noShadow = true;
    scene.add(this.mesh);
  }
  update(camera) { this.mesh.position.copy(camera.position); }
}

// ---------------- the underside of the surface ----------------

const SURF_VS = /* glsl */`
varying vec3 vWP;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWP = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const SURF_FS = /* glsl */`
uniform sampler2D uCaus;
uniform vec3 uSurf, uSky, uSun, uSunDir, uFog;
uniform float uT, uFogD;
varying vec3 vWP;
void main() {
  vec3 v = vWP - cameraPosition;
  float dist = length(v);
  v /= dist;
  vec2 p = vWP.xz;
  float r1 = texture2D(uCaus, p * 0.021 + uT * vec2(0.010, 0.007)).r;
  float r2 = texture2D(uCaus, p * 0.033 - uT * vec2(0.008, 0.012)).r;
  float rip = max(r1, r2) * 0.75 + min(r1, r2) * 0.5;
  // outside Snell's window the surface mirrors the water below (total
  // internal reflection); inside it the sky shows through
  vec3 tir = uSurf * (0.55 + 0.5 * rip);
  vec3 sky = uSky * (1.1 + 1.6 * rip);
  float win = smoothstep(0.62, 0.70, v.y);
  vec3 col = mix(tir, sky, win);
  float sd = max(dot(v, uSunDir), 0.0);
  col += uSun * (pow(sd, 20.0) * (0.4 + 2.2 * rip) + pow(sd, 3.0) * 0.12);
  float f = 1.0 - exp(-uFogD * uFogD * dist * dist);
  gl_FragColor = vec4(mix(col, uFog, f), 1.0);
}
`;

export class WaterSurface {
  constructor(scene, causTex, fog) {
    this.uniforms = {
      uCaus: { value: causTex },
      uSurf: { value: new THREE.Color() },
      uSky: { value: new THREE.Color() },
      uSun: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(0.25, 1, 0.2).normalize() },
      uFog: { value: fog.color },            // shared with scene.fog: one source of truth
      uFogD: { value: fog.density },
      uT: { value: 0 },
    };
    this.fog = fog;
    const geo = new THREE.PlaneGeometry(800, 800, 1, 1);
    geo.rotateX(Math.PI / 2);                // faces down: we only ever see it from below
    this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: SURF_VS, fragmentShader: SURF_FS,
      side: THREE.FrontSide, fog: false,
    }));
    this.mesh.position.y = SURF_Y;
    this.mesh.frustumCulled = false;
    this.mesh.userData.noShadow = true;
    scene.add(this.mesh);
  }
  update(t, camera) {
    this.uniforms.uT.value = t;
    this.uniforms.uFogD.value = this.fog.density;
    this.mesh.position.x = camera.position.x;
    this.mesh.position.z = camera.position.z;
  }
}

// ---------------- god rays ----------------

const RAY_VS = /* glsl */`
attribute vec3 aTop;
attribute vec4 aShaft;          // width, length, seed, strength
uniform float uT;
uniform vec3 uAxis;             // unit, pointing down along the light
varying vec2 vUv;
varying float vFade;
varying float vSeed;
void main() {
  vec3 top = aTop + vec3(sin(uT * 0.1 + aShaft.z) * 1.5, 0.0, cos(uT * 0.08 + aShaft.z * 1.3));
  vec3 c = top + uAxis * (1.0 - position.y) * aShaft.y;
  vec3 toCam = normalize(cameraPosition - c);
  vec3 side = normalize(cross(uAxis, toCam));
  float w = aShaft.x * mix(1.35, 0.8, position.y);     // light spreads as it sinks
  vec3 wp = c + side * position.x * w;
  float dist = length(cameraPosition - wp);
  vUv = vec2(position.x + 0.5, position.y);
  vFade = aShaft.w * exp(-dist * 0.012) * smoothstep(4.0, 16.0, dist);
  vSeed = aShaft.z;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;
const RAY_FS = /* glsl */`
uniform vec3 uColor;
uniform float uT, uK;
varying vec2 vUv;
varying float vFade;
varying float vSeed;
void main() {
  float x = vUv.x - 0.5;
  float a = exp(-x * x * 10.0);
  a *= smoothstep(0.0, 0.45, vUv.y) * smoothstep(1.0, 0.93, vUv.y);
  a *= 0.55 + 0.45 * sin(vUv.x * 11.0 + uT * 0.35 + vSeed) * sin(vUv.y * 3.0 - uT * 0.2 + vSeed * 1.7);
  gl_FragColor = vec4(uColor * (a * vFade * uK), 1.0);
}
`;

/**
 * Soft god-ray sheets from the surface: one instanced draw, each sheet an
 * axial billboard around the (slanted) light direction, faded by distance
 * in the shader (the scene fog does not reach ShaderMaterials) and kept
 * away from the lens.
 */
export class LightShafts {
  constructor(scene, { max = 9, radius = 26 } = {}) {
    const base = new THREE.PlaneGeometry(1, 1, 1, 6);
    base.translate(0, 0.5, 0);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.attributes.position);
    const top = new Float32Array(max * 3), shaft = new Float32Array(max * 4);
    for (let i = 0; i < max; i++) {
      // golden-angle spiral: spread, never clumped, never on the camera ring
      const a = i * 2.39996 + 0.7, r = radius * Math.sqrt((i + 0.5) / max);
      top[i * 3] = Math.cos(a) * r;
      top[i * 3 + 1] = SURF_Y + 0.5;
      top[i * 3 + 2] = Math.sin(a) * r * 0.75;
      shaft[i * 4] = 3 + ((i * 7) % 6);              // width 3-8
      shaft[i * 4 + 1] = 38;
      shaft[i * 4 + 2] = i * 1.618;
      shaft[i * 4 + 3] = 0.75 + ((i * 5) % 4) * 0.12;
    }
    geo.setAttribute('aTop', new THREE.InstancedBufferAttribute(top, 3));
    geo.setAttribute('aShaft', new THREE.InstancedBufferAttribute(shaft, 4));
    geo.instanceCount = max;
    this.max = max;
    this.uniforms = {
      uT: { value: 0 }, uK: { value: 0.11 },
      uAxis: { value: new THREE.Vector3(-0.2, -1, -0.16).normalize() },
      uColor: { value: new THREE.Color(0xbfeaff) },
    };
    this.mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: RAY_VS, fragmentShader: RAY_FS,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, fog: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.userData.noShadow = true;
    scene.add(this.mesh);
  }
  setCount(n) { this.mesh.geometry.instanceCount = Math.min(this.max, n); }
  /** sunDir points toward the sun; the rays fall the other way. */
  setSun(sunDir) { this.uniforms.uAxis.value.copy(sunDir).negate().normalize(); }
  update(t) { this.uniforms.uT.value = t; }
}

// ---------------- the aquarium glass ----------------

const GLASS_VS = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;
const GLASS_FS = /* glsl */`
uniform float uAng, uAspect, uK;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec2 c = vUv - 0.5;
  c.x *= uAspect;
  // thick glass: the edges go darker
  float edge = smoothstep(0.42, 0.95, length(c));
  // a faint diagonal reflection that slides as the camera orbits
  float s = vUv.x * 0.8 * uAspect + vUv.y + uAng * 0.22;
  float k1 = fract(s * 0.45) - 0.5, k2 = fract(s * 0.45 + 0.17) - 0.5;
  float streak = exp(-k1 * k1 * 160.0) * 0.6 + exp(-k2 * k2 * 900.0) * 0.4;
  // smudges nobody wiped off
  vec2 q = vec2(vUv.x * uAspect, vUv.y);
  float sm = smoothstep(0.62, 0.9, vnoise(q * 3.1 + 11.0)) * vnoise(q * 40.0);
  // premultiplied: the edge only darkens (it must never glow in a dark
  // tank); the streak and smudges catch light, scaled by uK with daylight
  vec3 add = vec3(0.55, 0.7, 0.75) * (streak * 0.035 + sm * 0.015) * uK;
  gl_FragColor = vec4(add, edge * 0.2);
}
`;

/** One full-screen quad drawn last: darker glass edges, a reflection streak
 *  and a few smudges. HIGH and ULTRA only (a full-screen blend on phones).
 *  No refraction wobble: that needs the rendered frame as a texture, i.e. a
 *  post pass in the engine. */
export class GlassOverlay {
  constructor(scene) {
    this.uniforms = { uAng: { value: 0 }, uAspect: { value: 1 }, uK: { value: 1 } };
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: GLASS_VS, fragmentShader: GLASS_FS,
      transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false, fog: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
    this.mesh.userData.noShadow = true;
    scene.add(this.mesh);
  }
  update(camAngle, aspect) {
    this.uniforms.uAng.value = camAngle;
    this.uniforms.uAspect.value = aspect;
  }
}
