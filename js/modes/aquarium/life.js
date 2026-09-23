// ============================================================
//  SEA-SPRUNKIES — things that happen by themselves: feeding time
//  (golden flakes drift down from the surface) and egg clutches that
//  hatch into new little Sprunkis. The jam circle lives in the mode.
// ============================================================
import * as THREE from 'three';
import { rand, softSpriteMap } from '../../core/utils.js';
import { SURF_Y } from './water.js';
import { groundY } from './seabed.js';

const GONE = -1000;

export class Food {
  constructor(scene, { count = 60 } = {}) {
    this.n = count;
    this.x = new Float32Array(count); this.y = new Float32Array(count).fill(GONE); this.z = new Float32Array(count);
    this.vy = new Float32Array(count);
    this.floorT = new Float32Array(count);      // seconds left once a flake lies on the sand
    this.alive = new Uint8Array(count);
    this.left = 0;
    this.active = false;
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(count * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.PointsMaterial({
      color: 0xffc94d, size: 0.3, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, alphaMap: softSpriteMap('dot'),
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 7;
    scene.add(this.points);
    this._sync();
  }

  /** Sprinkle a handful at the surface above (cx, cz). */
  start(cx, cz) {
    for (let i = 0; i < this.n; i++) {
      const a = rand(Math.PI * 2), r = Math.sqrt(rand(1)) * 6;
      this.x[i] = cx + Math.cos(a) * r;
      this.z[i] = cz + Math.sin(a) * r;
      this.y[i] = SURF_Y - rand(0.3, 2.5);
      this.vy[i] = rand(0.6, 1.0);
      this.floorT[i] = 0;
      this.alive[i] = 1;
    }
    this.left = this.n;
    this.active = true;
    this.mat.opacity = 0.95;
  }

  /** Index of the nearest flake within maxD of p, or -1. */
  nearest(p, maxD) {
    let best = -1, bd = maxD * maxD;
    for (let i = 0; i < this.n; i++) {
      if (!this.alive[i]) continue;
      const dx = this.x[i] - p.x, dy = this.y[i] - p.y, dz = this.z[i] - p.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  eat(i) {
    if (!this.alive[i]) return false;
    this.alive[i] = 0;
    this.y[i] = GONE;
    this.left--;
    return true;
  }

  clear() {
    this.alive.fill(0);
    this.y.fill(GONE);
    this.left = 0;
    this.active = false;
    this.mat.opacity = 0;
    this._sync();
  }

  update(dt, t) {
    if (!this.active) return;
    for (let i = 0; i < this.n; i++) {
      if (!this.alive[i]) continue;
      if (this.floorT[i] > 0) {
        this.floorT[i] -= dt;
        if (this.floorT[i] <= 0) this.eat(i);   // dissolves into the sand
        continue;
      }
      this.y[i] -= this.vy[i] * dt;
      this.x[i] += Math.sin(t * 1.3 + i) * 0.35 * dt;      // flutter
      this.z[i] += Math.cos(t * 1.1 + i * 1.7) * 0.35 * dt;
      const g = groundY(this.x[i], this.z[i]) + 0.1;
      if (this.y[i] <= g) { this.y[i] = g; this.floorT[i] = rand(6, 12); }
    }
    if (this.left <= 0) { this.active = false; this.mat.opacity = 0; }
    this._sync();
  }

  _sync() {
    for (let i = 0; i < this.n; i++) {
      this.pos[i * 3] = this.x[i]; this.pos[i * 3 + 1] = this.y[i]; this.pos[i * 3 + 2] = this.z[i];
    }
    this.points.geometry.attributes.position.needsUpdate = true;
  }
}

// ---------------- eggs ----------------

function clutchGeometry() {
  const parts = [[0, 0.2, 0, 0.26], [0.34, 0.16, 0.12, 0.22], [-0.16, 0.15, 0.3, 0.2]];
  const pos = [], nrm = [];
  for (const [x, y, z, r] of parts) {
    const g = new THREE.SphereGeometry(r, 12, 9).toNonIndexed();
    g.scale(1, 1.25, 1);
    g.translate(x, y, z);
    g.computeVertexNormals();
    pos.push(...g.attributes.position.array);
    nrm.push(...g.attributes.normal.array);
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  return geo;
}

/** Glowing egg clutches on the sand, each tinted like the Sprunki inside. */
export class Eggs {
  constructor(scene) {
    this.scene = scene;
    this.geo = clutchGeometry();
    this.list = [];
  }

  lay(pos, spec, hatchIn) {
    const c = new THREE.Color(spec.color);
    const pale = c.clone().lerp(new THREE.Color(0xffffff), 0.55);
    const mat = new THREE.MeshStandardMaterial({
      color: pale, emissive: c, emissiveIntensity: 0.35, roughness: 0.25,
      transparent: true, opacity: 0.92,
    });
    const mesh = new THREE.Mesh(this.geo, mat);
    mesh.position.copy(pos);
    mesh.rotation.y = rand(Math.PI * 2);
    mesh.castShadow = true;
    this.scene.add(mesh);
    const egg = { mesh, mat, spec, t: hatchIn, total: hatchIn, seed: rand(10) };
    this.list.push(egg);
    return egg;
  }

  /** Returns the eggs that hatched this frame (already removed). */
  update(dt, t, night) {
    const hatched = [];
    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i];
      e.t -= dt;
      const soon = Math.max(0, 1 - e.t / 6);             // the last 6 s: it shivers
      e.mat.emissiveIntensity = 0.3 + 0.25 * Math.sin(t * 2.6 + e.seed) + soon * 1.2 + night * 0.6;
      e.mesh.rotation.z = Math.sin(t * 30 + e.seed) * 0.05 * soon;
      e.mesh.scale.setScalar(1 + Math.sin(t * 2.6 + e.seed) * 0.03 + soon * 0.08);
      if (e.t <= 0) {
        this._remove(i);
        hatched.push(e);
      }
    }
    return hatched;
  }

  _remove(i) {
    const e = this.list[i];
    e.mesh.removeFromParent();
    e.mat.dispose();
    this.list.splice(i, 1);
  }

  clear() {
    for (let i = this.list.length - 1; i >= 0; i--) this._remove(i);
  }
}
