// ============================================================
//  SEA-SPRUNKIES — bubble columns. Real little spheres with a
//  bright rim and a glint, rising from the air stones, the chest
//  and the singers' mouths; they wobble, grow as the pressure drops
//  and pop at the surface. One instanced draw.
// ============================================================
import * as THREE from 'three';
import { rand } from '../../core/utils.js';
import { SURF_Y } from './water.js';

const BUB_VS = /* glsl */`
varying vec3 vN;
varying vec3 vV;
varying float vDist;
void main() {
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  vec3 toCam = cameraPosition - wp.xyz;
  vDist = length(toCam);
  vV = toCam / vDist;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const BUB_FS = /* glsl */`
uniform vec3 uColor, uLight;
uniform float uFogD, uK;
varying vec3 vN;
varying vec3 vV;
varying float vDist;
void main() {
  vec3 n = normalize(vN), v = normalize(vV);
  float f = 1.0 - abs(dot(n, v));
  float a = 0.1 + 0.9 * pow(f, 3.0);
  float spec = pow(max(dot(reflect(-uLight, n), v), 0.0), 40.0);
  float fog = exp(-uFogD * uFogD * vDist * vDist);
  gl_FragColor = vec4((uColor * a * 0.55 + vec3(1.0) * spec * 1.6) * fog * uK, 1.0);
}
`;

export class Bubbles {
  /** max = the ULTRA budget; setCap() trims it per tier. */
  constructor(scene, fog, { max = 220 } = {}) {
    this.max = max;
    this.cap = max;
    this.fog = fog;
    this.uniforms = {
      uColor: { value: new THREE.Color(0xcff3ff) },
      uLight: { value: new THREE.Vector3(0.25, 1, 0.2).normalize() },
      uFogD: { value: fog.density },
      uK: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: BUB_VS, fragmentShader: BUB_FS,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.userData.noShadow = true;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const a = this.mesh.instanceMatrix.array;
    for (let i = 0; i < max; i++) a[i * 16 + 15] = 1;
    scene.add(this.mesh);

    this.x = new Float32Array(max); this.y = new Float32Array(max); this.z = new Float32Array(max);
    this.y0 = new Float32Array(max); this.vy = new Float32Array(max);
    this.r = new Float32Array(max); this.age = new Float32Array(max); this.seed = new Float32Array(max);
    this.pop = new Float32Array(max);        // > 0 while popping (seconds left)
    this.alive = new Uint8Array(max);
    this.live = 0;
    this._next = 0;
    this.emitters = [];                     // { pos, rate, size:[a,b], acc }
  }

  /** A steady column: `rate` bubbles per second. */
  addEmitter(pos, rate, size = [0.06, 0.12]) {
    this.emitters.push({ pos, rate, size, acc: rand(1) });
  }

  setCap(n) {
    this.cap = Math.max(8, Math.min(this.max, Math.round(n)));
    for (let i = this.cap; i < this.max; i++) this._kill(i);
  }

  /** Emit `n` bubbles at `pos` (a little spread), radius in [lo, hi]. */
  emit(pos, n = 1, lo = 0.07, hi = 0.14, spread = 0.25) {
    for (let k = 0; k < n; k++) {
      const i = this._slot();
      if (i < 0) return;
      this.alive[i] = 1;
      this.live++;
      this.x[i] = pos.x + rand(-spread, spread);
      this.y[i] = this.y0[i] = pos.y + rand(0, spread);
      this.z[i] = pos.z + rand(-spread, spread);
      this.vy[i] = rand(1.2, 2.4) + k * 0.08;
      this.r[i] = rand(lo, hi);
      this.age[i] = 0;
      this.seed[i] = rand(100);
      this.pop[i] = 0;
    }
  }

  _slot() {
    for (let k = 0; k < this.cap; k++) {
      const i = (this._next + k) % this.cap;
      if (!this.alive[i]) { this._next = (i + 1) % this.cap; return i; }
    }
    return -1;
  }

  _kill(i) {
    if (!this.alive[i]) return;
    this.alive[i] = 0;
    this.live--;
    const a = this.mesh.instanceMatrix.array, o = i * 16;
    a[o] = a[o + 5] = a[o + 10] = 0;
  }

  clear() {
    for (let i = 0; i < this.max; i++) this._kill(i);
    this.mesh.count = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  update(dt) {
    for (const e of this.emitters) {
      e.acc += dt * e.rate;
      while (e.acc >= 1) { e.acc -= 1; this.emit(e.pos, 1, e.size[0], e.size[1], 0.12); }
    }
    this.uniforms.uFogD.value = this.fog.density;
    const a = this.mesh.instanceMatrix.array;
    let top = 0;
    for (let i = 0; i < this.cap; i++) {
      if (!this.alive[i]) continue;
      let s;
      if (this.pop[i] > 0) {
        this.pop[i] -= dt;
        if (this.pop[i] <= 0) { this._kill(i); continue; }
        s = this.r[i] * (1 + (0.1 - this.pop[i]) * 6) * (this.pop[i] / 0.1);   // flash wide, then gone
      } else {
        this.age[i] += dt;
        this.vy[i] = Math.min(5, this.vy[i] + dt * 0.9);
        this.y[i] += this.vy[i] * dt;
        // Boyle: the bubble swells as it rises
        s = this.r[i] * (1 + (this.y[i] - this.y0[i]) / 55);
        if (this.y[i] > SURF_Y - 0.3) this.pop[i] = 0.1;
      }
      const t = this.age[i] * 6 + this.seed[i];
      const w = 0.12 + s * 0.6;
      const o = i * 16;
      a[o] = a[o + 5] = a[o + 10] = s;
      a[o + 5] = s * (0.9 + Math.sin(t * 1.7) * 0.06);      // a little wobble in shape too
      a[o + 12] = this.x[i] + Math.sin(t) * w;
      a[o + 13] = this.y[i];
      a[o + 14] = this.z[i] + Math.cos(t * 0.9) * w;
      top = i + 1;
    }
    this.mesh.count = top;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
