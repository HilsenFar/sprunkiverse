// ============================================================
//  Shared math / noise / particle helpers
// ============================================================
import * as THREE from 'three';

/** Coarse-pointer device (phone/tablet) — `?touch` in the URL forces it for testing. */
export const IS_TOUCH = (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches)
  || (typeof location !== 'undefined' && new URLSearchParams(location.search).has('touch'));

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Frame-rate independent exponential smoothing. */
export const damp = (cur, target, lambda, dt) => lerp(cur, target, 1 - Math.exp(-lambda * dt));

export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
export const easeInOutQuad = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const easeOutBack = (t) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };

// ---------------- deterministic value noise ----------------

function hash2(x, y) {
  let h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return h - Math.floor(h);
}

function valueNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

/** Fractal noise in [-1, 1]. */
export function fbm(x, y, octaves = 4) {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += (valueNoise(x * freq, y * freq) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5; freq *= 2.03;
  }
  return sum / norm;
}

// ---------------- soft point sprites ----------------

// Points without a map render as hard squares. Every particle material shares
// one of these 64×64 alpha maps instead (one upload for the whole game). The
// maps are built from maths, so no canvas is needed and they survive a GL
// context loss (DataTextures re-upload from their CPU copy).
const _spriteMaps = {};

function spriteAlpha(kind, r) {
  const fall = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return 1 - t * t * (3 - 2 * t); };
  if (kind === 'ring') {                       // bubble: bright rim, faint body
    const x = Math.abs(r - 0.36) / 0.12;
    return Math.max(0, 1 - x * x) * 0.9 + fall(0, 0.4, r) * 0.12;
  }
  return fall(0.15, 0.5, r);                   // mote: flat core, soft edge
}

/** Shared soft alpha map for Points: 'dot' (dust, sparks) or 'ring' (bubbles). */
export function softSpriteMap(kind = 'dot') {
  if (_spriteMaps[kind]) return _spriteMaps[kind];
  const N = 64;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const r = Math.hypot((x + 0.5) / N - 0.5, (y + 0.5) / N - 0.5);
      const a = Math.round(clamp(spriteAlpha(kind, r), 0, 1) * 255);
      const i = (y * N + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = a;  // alphaMap reads .g
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;                  // tiny far motes sample the averaged mips
  tex.needsUpdate = true;
  return (_spriteMaps[kind] = tex);
}

// A soft sprite carries about a third of a square's light (0.35 for 'dot',
// 0.34 for 'ring'), so point sizes grow by 1/sqrt(that) to keep each mote as
// bright as the square it replaces.
const SOFT_SIZE = 1.69;

// ---------------- particle burst ----------------

export class Burst {
  /**
   * One-shot particle burst (confetti, explosions, sparkles, poofs).
   * opts: { count, colors[], size, life, speed, gravity, spread(1=sphere), up }
   */
  constructor(scene, pos, opts = {}) {
    const {
      count = 60, colors = [0xffd76e, 0xff4d6d, 0x7c6cff], size = 0.12,
      life = 1.2, speed = 5, gravity = -7, spread = 1, up = 3,
    } = opts;
    this.scene = scene;
    this.life = life;
    this.age = 0;
    this.gravity = gravity;

    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 3);
    const colAttr = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      positions[i * 3] = pos.x; positions[i * 3 + 1] = pos.y; positions[i * 3 + 2] = pos.z;
      const th = rand(Math.PI * 2), ph = Math.acos(rand(-1, 1));
      const s = speed * rand(0.3, 1);
      this.vel[i * 3] = Math.sin(ph) * Math.cos(th) * s * spread;
      this.vel[i * 3 + 1] = Math.abs(Math.cos(ph)) * s * 0.6 + rand(0, up);
      this.vel[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * s * spread;
      c.set(pick(colors));
      colAttr[i * 3] = c.r; colAttr[i * 3 + 1] = c.g; colAttr[i * 3 + 2] = c.b;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colAttr, 3));
    this.mat = new THREE.PointsMaterial({
      size: size * SOFT_SIZE, vertexColors: true, transparent: true, opacity: 1,
      depthWrite: false, blending: THREE.AdditiveBlending, alphaMap: softSpriteMap('dot'),
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  /** @returns {boolean} false when dead */
  update(dt) {
    this.age += dt;
    if (this.age >= this.life) { this.dispose(); return false; }
    const p = this.points.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      this.vel[i * 3 + 1] += this.gravity * dt;
      p.array[i * 3] += this.vel[i * 3] * dt;
      p.array[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      p.array[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
    }
    p.needsUpdate = true;
    this.mat.opacity = 1 - (this.age / this.life) ** 1.5;
    return true;
  }

  dispose() {
    this.scene.remove(this.points);
    this.points.geometry.dispose();
    this.mat.dispose();
  }
}

/** Manages a list of live bursts — call update(dt) each frame. */
export class BurstPool {
  constructor(scene) { this.scene = scene; this.list = []; }
  spawn(pos, opts) { this.list.push(new Burst(this.scene, pos, opts)); }
  update(dt) { this.list = this.list.filter((b) => b.update(dt)); }
  dispose() { this.list.forEach((b) => b.dispose()); this.list = []; }
}

// ---------------- ambient dust / bubbles field ----------------

// The drift runs in the vertex shader: `position` holds each mote's base
// point and the shader evaluates the closed form of the old per-frame JS
// integration (rise with wrap-around; x/z wobble = integral of sin/cos).
// No JS loop and no buffer upload per frame.
const DRIFT_PARS = /* glsl */`
  uniform float uTime, uRise, uWobble, uLo, uH;
  attribute float aSeed;
  attribute float aSize;
`;
const DRIFT_BEGIN = /* glsl */`
  vec3 transformed = vec3( position );
  transformed.y = uLo + mod( position.y - uLo + uRise * uTime, uH );
  transformed.x -= cos( uTime * 0.7 + aSeed ) * ( uWobble / 0.7 );
  transformed.z += sin( uTime * 0.6 + aSeed * 1.3 ) * ( uWobble / 0.6 );
`;

export class DriftField {
  /**
   * Looping particle volume (dust motes, bubbles, snow, plankton).
   * opts: { count, box:{x,y,z}, center, size, color, opacity, rise, wobble,
   *         shape:'dot'|'ring', sizeJitter (±fraction per mote, default 0.4) }
   * Scale `count` by engine.tier.particles to follow the quality setting.
   */
  constructor(scene, opts = {}) {
    const {
      count = 900, box = { x: 40, y: 16, z: 40 }, center = new THREE.Vector3(0, 8, 0),
      size = 0.06, color = 0xaab4ff, opacity = 0.35, rise = 0.15, wobble = 0.4,
      shape = 'dot', sizeJitter = 0.4,
    } = opts;
    this.box = box; this.center = center; this.rise = rise; this.wobble = wobble;
    this.time = 0;
    const n = Math.max(1, Math.round(count));
    this.seeds = new Float32Array(n);
    const sizes = new Float32Array(n);
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      positions[i * 3] = center.x + rand(-box.x / 2, box.x / 2);
      positions[i * 3 + 1] = center.y + rand(-box.y / 2, box.y / 2);
      positions[i * 3 + 2] = center.z + rand(-box.z / 2, box.z / 2);
      this.seeds[i] = rand(100);
      sizes[i] = 1 + rand(-sizeJitter, sizeJitter);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(this.seeds, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const u = this.uniforms = {
      uTime: { value: 0 }, uRise: { value: rise }, uWobble: { value: wobble },
      uLo: { value: center.y - box.y / 2 }, uH: { value: Math.max(1e-3, box.y) },
    };
    const mat = new THREE.PointsMaterial({
      size: size * SOFT_SIZE, color, transparent: true, opacity,
      depthWrite: false, blending: THREE.AdditiveBlending, alphaMap: softSpriteMap(shape),
    });
    // same source text for every field, so all of them share one program
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = DRIFT_PARS + shader.vertexShader
        .replace('#include <begin_vertex>', DRIFT_BEGIN)
        .replace('gl_PointSize = size;', 'gl_PointSize = size * aSize;');
    };
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  /** `t` is accepted for the old signature; the field keeps its own clock so a
   *  pause (update not called) resumes without a jump. */
  update(dt) {
    this.time += dt;
    const u = this.uniforms;
    u.uTime.value = this.time;
    u.uRise.value = this.rise;
    u.uWobble.value = this.wobble;
  }

  dispose() {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

// ---------------- volumetric light cone ----------------

const coneVert = /* glsl */`
  varying vec2 vUv;
  varying vec3 vViewN;
  varying vec3 vViewPos;
  varying vec3 vAxis;
  varying float vWorldY;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldY = wp.y;
    vec4 mv = viewMatrix * wp;
    vViewPos = mv.xyz;
    vViewN = normalMatrix * normal;
    vAxis = (modelViewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
    gl_Position = projectionMatrix * mv;
  }
`;
// ConeGeometry's uv.y is 1 at the apex and 0 at the open wide end.
const coneFrag = /* glsl */`
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  uniform float uApex;      // 1 = the lamp sits at the apex, 0 = at the wide end
  uniform float uFloorOn;
  uniform float uFloorY;
  varying vec2 vUv;
  varying vec3 vViewN;
  varying vec3 vViewPos;
  varying vec3 vAxis;
  varying float vWorldY;
  void main() {
    // clamped: interpolation overshoots [0,1] a hair, and pow() of a negative
    // is NaN, which the bloom would smear over the whole screen
    float d = clamp(1.0 - vUv.y, 0.0, 1.0);                  // 0 apex .. 1 wide end
    // a shaft seen through its middle is thicker than at its rim: fade the
    // silhouette by how squarely the shell faces the eye, measured across the
    // shaft (around its axis) so the fade does not depend on the cone's slope
    // or on looking down at it. facing^1.6 averages 0.71 across the width at
    // any angle, so ×1.41 keeps the overall brightness where it was before
    // the fade (the rim dims, the core gains); seen along its axis the shaft
    // has no rim and keeps the old look.
    vec3 axis = normalize(vAxis);
    vec3 eye = normalize(-vViewPos);
    vec3 across = eye - axis * dot(eye, axis);
    float side = length(across);                             // 1 side-on .. 0 along the axis
    vec3 n = normalize(vViewN);
    vec3 radial = normalize(n - axis * dot(n, axis));
    float facing = clamp(abs(dot(radial, across / max(side, 1e-4))), 0.0, 1.0);
    float edge = mix(1.0, pow(facing, 1.6) * 1.41, smoothstep(0.0, 0.25, side));
    float fromApex = pow(1.0 - d, 1.3) * smoothstep(0.0, 0.04, d);
    float fromBase = smoothstep(0.0, 0.95, d);                // the original profile
    float along = mix(fromBase, fromApex, uApex);
    float floorCut = mix(1.0, smoothstep(uFloorY, uFloorY + 0.8, vWorldY), uFloorOn);
    float flicker = 0.92 + 0.08 * sin(uTime * 2.7 + vUv.y * 9.0);
    gl_FragColor = vec4(uColor, along * edge * floorCut * uOpacity * flicker);
  }
`;

/**
 * Additive translucent cone — fake volumetric light shaft.
 * opts.source: where the light comes from. 'base' (default, the look every
 *   cone has today) = brightest at the wide end, fading toward the tip (sun
 *   shafts, flames, beacons); 'apex' = brightest at the tip, fading toward
 *   the wide end (a spotlight's beam; aimLightCone switches to it); 'auto'
 *   picks whichever end is higher in the world each frame. Upright cones
 *   placed by hand around a lamp should stay 'base' until they are aimed:
 *   their apex usually sits above the frame, so an apex-lit one would all
 *   but vanish.
 * opts.floorY: world height where the shaft softly ends (no hard floor cut).
 * Uniforms uColor / uOpacity / uTime stay writable by the modes.
 */
export function makeLightCone(color = 0xffffff, opacity = 0.16, radius = 2.6, height = 9,
  { source = 'base', floorY = null } = {}) {
  const geo = new THREE.ConeGeometry(radius, height, 24, 1, true);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uTime: { value: 0 },
      uApex: { value: 0 },
      uFloorOn: { value: floorY === null ? 0 : 1 },
      uFloorY: { value: floorY ?? 0 },
    },
    vertexShader: coneVert,
    fragmentShader: coneFrag,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 5;
  mesh.userData.coneHeight = height;
  mesh.userData.coneRadius = radius;
  mesh.userData.noAO = true;
  setLightConeSource(mesh, source);
  return mesh;
}

// elements[5] = world-space y of the cone's local +y axis (apex direction)
function autoConeSource() { this.material.uniforms.uApex.value = this.matrixWorld.elements[5] >= 0 ? 1 : 0; }

/** Change a makeLightCone() mesh's light source later: 'base' | 'apex' | 'auto'. */
export function setLightConeSource(cone, source = 'base') {
  const auto = source === 'auto';
  if (!auto) cone.material.uniforms.uApex.value = source === 'apex' ? 1 : 0;
  if (auto) cone.onBeforeRender = autoConeSource;
  else if (cone.onBeforeRender === autoConeSource) delete cone.onBeforeRender;   // back to Object3D's no-op
  return cone;
}

const _coneDir = new THREE.Vector3();
const _coneDown = new THREE.Vector3(0, -1, 0);

/**
 * Stretch and turn a makeLightCone() mesh so its apex sits at `from` and its
 * wide end lands on `to` (both in the cone's parent space), e.g. a SpotLight's
 * position and its target's position. opts.radius changes the wide end. An
 * aimed cone is lit from its apex (the lamp) unless opts.source says otherwise.
 */
export function aimLightCone(cone, from, to, { radius, source = 'apex' } = {}) {
  setLightConeSource(cone, source);
  _coneDir.subVectors(to, from);
  const len = _coneDir.length();
  if (len < 1e-4) return cone;
  _coneDir.divideScalar(len);
  const h = cone.userData.coneHeight ?? 1;
  const r = radius !== undefined && cone.userData.coneRadius ? radius / cone.userData.coneRadius : 1;
  cone.scale.set(r, len / h, r);
  cone.quaternion.setFromUnitVectors(_coneDown, _coneDir);  // apex→base is local −y
  cone.position.copy(from).addScaledVector(_coneDir, len / 2);
  return cone;
}
