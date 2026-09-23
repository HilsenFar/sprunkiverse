// ============================================================
//  SEA-SPRUNKIES — the swimmers. The Sprunkis flock as boids
//  (alignment, neighbour cohesion, separation, soft walls, a
//  turn-rate limit), and two shoals of instanced "baby sprunki"
//  fish school around them and scatter when a big one passes.
// ============================================================
import * as THREE from 'three';
import { clamp, lerp, rand, damp } from '../../core/utils.js';

export const TANK = { x: 23, y: 12, z: 15 };      // swim-volume half extents

const R_NEI = 7, R_SEP = 2.5;
const W_ALI = 0.5, W_COH = 0.25, W_SEP = 1.2, W_WALL = 1.5;
const MAX_TURN = 1.2;                              // rad/s
const AXES = ['x', 'y', 'z'];

const _acc = new THREE.Vector3(), _ali = new THREE.Vector3(), _coh = new THREE.Vector3();
const _sep = new THREE.Vector3(), _tmp = new THREE.Vector3(), _dir = new THREE.Vector3();
const _want = new THREE.Vector3(), _perp = new THREE.Vector3();

const wrap = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

/**
 * Steer every Sprunki one step. `env`:
 *   t        engine time
 *   beat     heard beat position (the singers and jammers move on it)
 *   camPos   the camera (fish give the lens a wide berth)
 *   jam      { center, members:Set, t } or null
 *   food     Food or null (fish within 15 u rise to the flakes)
 *   onEat(i) a flake was eaten
 *   onBeat(f) a singer hit a new beat (mouth puffs)
 *   sightLine { a, b, f } during a close-up: fish stay off the segment a-b
 *            (lens to star; f is the star)
 */
export function stepSprunkis(fish, dt, env) {
  const { t, beat, camPos, jam, food } = env;
  for (const f of fish) {
    const p = f.rig.group.position;
    _dir.copy(f.dir);
    _acc.set(0, 0, 0);
    _ali.set(0, 0, 0); _coh.set(0, 0, 0); _sep.set(0, 0, 0);
    let cnt = 0;
    for (const o of fish) {
      if (o === f) continue;
      const op = o.rig.group.position;
      const d = p.distanceTo(op);
      if (d > R_NEI) continue;
      _ali.add(o.dir);
      _coh.add(op);
      cnt++;
      if (d < R_SEP && d > 1e-3) _sep.addScaledVector(_tmp.subVectors(p, op), (R_SEP - d) / (d * R_SEP));
    }
    const jamming = jam && jam.members.has(f);
    if (jamming) {
      // the jam circle: each member holds a slot on a slowly turning ring
      const a = jam.t * 0.45 + f.jamSlot * (Math.PI * 2 / jam.members.size);
      _want.set(jam.center.x + Math.cos(a) * 5, jam.center.y + Math.sin(t * 1.3 + f.seed) * 0.6, jam.center.z + Math.sin(a) * 5);
      _tmp.subVectors(_want, p);
      const d = _tmp.length();
      _acc.addScaledVector(_tmp.normalize(), 2.2);
      _acc.addScaledVector(_sep, W_SEP);
      f.speed = damp(f.speed, clamp(d * 0.9, 1.4, 4.2), 2, dt);
    } else {
      if (cnt) {
        _acc.addScaledVector(_ali.normalize(), W_ALI);
        _coh.divideScalar(cnt).sub(p);
        const cl = _coh.length();
        if (cl > 1e-3) _acc.addScaledVector(_coh, W_COH / Math.max(cl, 2));
      }
      _acc.addScaledVector(_sep, W_SEP);
      // gentle wander so the school never locks into one heading
      _acc.x += Math.sin(t * 0.21 + f.seed) * 0.25;
      _acc.y += Math.cos(t * 0.17 + f.seed * 1.7) * 0.12;
      _acc.z += Math.cos(t * 0.23 + f.seed * 0.7) * 0.25;
      // feeding time: rise toward the nearest flake
      if (food?.active) {
        const i = food.nearest(p, 15);
        if (i >= 0) {
          _tmp.set(food.x[i] - p.x, food.y[i] - p.y, food.z[i] - p.z);
          const d = _tmp.length();
          if (d < 0.9 + f.scale * 0.5) env.onEat?.(i, f);
          else _acc.addScaledVector(_tmp.divideScalar(d), 1.4);
        }
      }
      const noise = 0.85 + 0.3 * Math.sin(t * 0.2 + f.seed * 3.1);
      f.speed = damp(f.speed, f.baseSpeed * noise, 1.5, dt);
    }
    // soft walls at 80% of the tank
    for (const k of AXES) {
      const lim = TANK[k] * 0.8, over = Math.abs(p[k]) - lim;
      if (over > 0) _acc[k] -= Math.sign(p[k]) * W_WALL * Math.min(2, over / (TANK[k] * 0.2) + 0.3);
    }
    // the lens: a wide berth
    _tmp.subVectors(p, camPos);
    const dc = _tmp.length();
    if (dc < 8) _acc.addScaledVector(_tmp.divideScalar(Math.max(dc, 0.01)), (8 - dc) * 0.6);
    // during a close-up, keep the line between the lens and the star clear
    const sl = env.sightLine;
    if (sl && sl.f !== f) {
      _tmp.subVectors(sl.b, sl.a);
      const len2 = _tmp.lengthSq();
      const k = len2 > 1e-6 ? clamp(_perp.subVectors(p, sl.a).dot(_tmp) / len2, 0, 1) : 0;
      _perp.copy(sl.a).addScaledVector(_tmp, k);
      _tmp.subVectors(p, _perp);
      const d = _tmp.length();
      if (d < 3 && k > 0.05 && k < 0.95) _acc.addScaledVector(_tmp.divideScalar(Math.max(d, 0.01)), (3 - d) * 1.2);
    }

    // turn toward the wish, at most MAX_TURN rad/s
    _want.copy(_dir).addScaledVector(_acc, 0.8);
    if (_want.lengthSq() < 1e-6) _want.copy(_dir);
    _want.normalize();
    _want.y = clamp(_want.y, -0.45, 0.45);
    _want.normalize();
    const cos = clamp(_dir.dot(_want), -1, 1);
    const ang = Math.acos(cos);
    const maxA = MAX_TURN * dt * (jamming ? 1.6 : 1);
    if (ang > maxA) {
      _perp.copy(_want).addScaledVector(_dir, -cos);
      if (_perp.lengthSq() < 1e-8) _perp.set(-_dir.z, 0, _dir.x);
      _perp.normalize();
      _dir.multiplyScalar(Math.cos(maxA)).addScaledVector(_perp, Math.sin(maxA)).normalize();
    } else {
      _dir.copy(_want);
    }
    f.dir.copy(_dir);
    p.addScaledVector(_dir, f.speed * dt);

    // heading, pitch and a bank into turns (YXZ: pitch about the fish's own
    // side axis, never a roll when it swims along x)
    const g = f.rig.group;
    const yaw = Math.atan2(_dir.x, _dir.z);
    const turn = dt > 0 ? wrap(yaw - f.yaw) / dt : 0;
    f.yaw = yaw;
    f.turn = damp(f.turn, turn, 4, dt);
    const sprite = !!f.rig.isSprite;
    g.rotation.y = yaw;
    // (paper cutouts read best nearly upright: they only lean a little)
    g.rotation.x = clamp(-_dir.y, -0.5, 0.5) * (sprite ? 0.3 : 1);
    g.rotation.z = clamp(-f.turn * 0.6, -0.35, 0.35) * (sprite ? 0.4 : 1);

    // growing hatchlings
    if (f.grow < 1) {
      f.grow = Math.min(1, f.grow + dt / 90);
      g.scale.setScalar(f.scale * lerp(0.45, 1, f.grow));
    }

    if (sprite) {
      if (jamming) f.rig.update(dt, { anim: 'dance', beat });
      else if (f.sings) f.rig.update(dt, { anim: 'sing', beat });
      else f.rig.update(dt, { anim: 'idle' });
    } else {
      f.rig.update(dt, f.speed * 0.5);
    }
    if (f.sings || jamming) {
      const b = Math.floor(beat);
      if (b !== f.lastBeat) { f.lastBeat = b; env.onBeat?.(f); }
    }
  }
}

// ---------------- baby sprunki fish (instanced) ----------------

const FISH_VERT_PARS = /* glsl */`
attribute float aBody;
attribute float aPhase;
attribute vec3 aTint;
varying vec3 vTint;
varying float vBody;
`;
const FISH_BEGIN = /* glsl */`
#include <begin_vertex>
transformed.x += sin(aPhase - position.z * 4.0) * 0.09 * smoothstep(0.1, -0.45, position.z) * aBody;
vTint = mix(vec3(1.0), aTint, aBody);
vBody = aBody;
`;

/** A 1-unit fish along +z: flattened lathe body, tail fin, two big Sprunki
 *  eyes. Vertex colours carry the eyes; aBody marks what takes the tint. */
function fishGeometry() {
  const parts = [];
  const pts = [];
  for (let i = 0; i <= 8; i++) {
    const y = -0.5 + i / 8;
    const r = 0.19 * Math.pow(Math.sin(Math.PI * (i / 8)), 0.75) + (i === 0 || i === 8 ? 0 : 0.01);
    pts.push(new THREE.Vector2(r, y));
  }
  const body = new THREE.LatheGeometry(pts, 7);
  body.rotateX(Math.PI / 2);          // lathe axis y → fish axis z (nose +z)
  body.scale(0.62, 1, 1);
  parts.push({ g: body, color: [1, 1, 1], body: 1 });
  const tail = new THREE.BufferGeometry();
  tail.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, -0.42, 0, 0.24, -0.74, 0, -0.24, -0.74,
    0, 0, -0.42, 0, -0.24, -0.74, 0, 0.24, -0.74,
  ], 3));
  tail.computeVertexNormals();
  parts.push({ g: tail, color: [1, 1, 1], body: 1 });
  for (const sx of [-1, 1]) {
    const eye = new THREE.OctahedronGeometry(0.075, 1);
    eye.translate(sx * 0.1, 0.05, 0.24);
    parts.push({ g: eye, color: [1, 1, 1], body: 0 });
    const pupil = new THREE.OctahedronGeometry(0.04, 0);
    pupil.translate(sx * 0.155, 0.055, 0.27);
    parts.push({ g: pupil, color: [0.03, 0.03, 0.05], body: 0 });
  }
  const pos = [], nrm = [], col = [], bod = [];
  for (const { g, color, body: b } of parts) {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.attributes.position, n = ng.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nrm.push(n.getX(i), n.getY(i), n.getZ(i));
      col.push(...color);
      bod.push(b);
    }
    if (ng !== g) ng.dispose();
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aBody', new THREE.Float32BufferAttribute(bod, 1));
  return geo;
}

// two shoals: warm (OREN, MR. SUN, PINKI, RADDY) and cool (SKY, OWAKCX, DURPLE, FUN BOT)
const SHOAL_COLORS = [
  [0xff7a1a, 0xffd94d, 0xe86aa0, 0xff5a5f],
  [0x69b7e8, 0xb7e84d, 0xa77be0, 0x4dffd8],
];
const GRID = { x0: -32, y0: -16, z0: -22, cell: 6, nx: 11, ny: 6, nz: 8 };

export class BabySchool {
  constructor(scene, { max = 160 } = {}) {
    this.max = max;
    this.n = max;
    const geo = fishGeometry();
    this.phase = new Float32Array(max);
    const tint = new Float32Array(max * 3);
    this.x = new Float32Array(max); this.y = new Float32Array(max); this.z = new Float32Array(max);
    this.vx = new Float32Array(max); this.vy = new Float32Array(max); this.vz = new Float32Array(max);
    this.size = new Float32Array(max);
    this.shoal = new Uint8Array(max);
    this.freq = new Float32Array(max);
    const c = new THREE.Color();
    for (let i = 0; i < max; i++) {
      const s = this.shoal[i] = i & 1;
      const pal = SHOAL_COLORS[s];
      c.set(pal[(i >> 1) % pal.length]).offsetHSL(rand(-0.02, 0.02), 0, rand(-0.04, 0.06));
      c.toArray(tint, i * 3);
      this.size[i] = rand(0.5, 0.78);
      this.phase[i] = rand(Math.PI * 2);
    }
    geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
    this.phaseAttr = new THREE.InstancedBufferAttribute(this.phase, 1);
    this.phaseAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPhase', this.phaseAttr);

    this.uniforms = { uFishGlow: { value: 0 } };
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.15 });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uFishGlow = this.uniforms.uFishGlow;
      sh.vertexShader = FISH_VERT_PARS + sh.vertexShader.replace('#include <begin_vertex>', FISH_BEGIN);
      sh.fragmentShader = 'uniform float uFishGlow;\nvarying vec3 vTint;\nvarying float vBody;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vTint;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vTint * vBody * uFishGlow;');
    };
    mat.customProgramCacheKey = () => 'aqua-babyfish';
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.userData.noAO = true;
    scene.add(this.mesh);

    const cells = GRID.nx * GRID.ny * GRID.nz;
    this.head = new Int32Array(cells);
    this.next = new Int32Array(max);
    this.scatter();
  }

  setCount(n) {
    this.n = Math.max(8, Math.min(this.max, Math.round(n)));
    this.mesh.count = this.n;
  }

  scatter() {
    for (let i = 0; i < this.max; i++) {
      const s = this.shoal[i];
      this.x[i] = (s ? 10 : -10) + rand(-5, 5);
      this.y[i] = rand(-6, 4);
      this.z[i] = rand(-6, 6);
      const a = rand(Math.PI * 2);
      this.vx[i] = Math.cos(a) * 3; this.vy[i] = 0; this.vz[i] = Math.sin(a) * 3;
    }
  }

  _cell(x, y, z) {
    const ix = clamp(Math.floor((x - GRID.x0) / GRID.cell), 0, GRID.nx - 1);
    const iy = clamp(Math.floor((y - GRID.y0) / GRID.cell), 0, GRID.ny - 1);
    const iz = clamp(Math.floor((z - GRID.z0) / GRID.cell), 0, GRID.nz - 1);
    return (iz * GRID.ny + iy) * GRID.nx + ix;
  }

  /**
   * predators: array of Vector3 (the Sprunkis). food: Food or null.
   * onEat(i) when a fish reaches a flake.
   */
  update(dt, t, predators, food, onEat) {
    const n = this.n;
    const { x, y, z, vx, vy, vz } = this;
    this.head.fill(-1);
    for (let i = 0; i < n; i++) {
      const c = this._cell(x[i], y[i], z[i]);
      this.next[i] = this.head[c];
      this.head[c] = i;
    }
    // each shoal follows its own slow wandering centre
    const ax = [Math.sin(t * 0.05) * 13, Math.sin(t * 0.043 + 2) * 12];
    const ay = [Math.sin(t * 0.07) * 4 - 2, Math.cos(t * 0.061) * 4];
    const az = [Math.cos(t * 0.04) * 8, Math.sin(t * 0.037 + 1) * 8];
    const feeding = food?.active;
    for (let i = 0; i < n; i++) {
      const px = x[i], py = y[i], pz = z[i], s = this.shoal[i];
      let sx = 0, sy = 0, sz = 0, alx = 0, aly = 0, alz = 0, cx = 0, cy = 0, cz = 0, cnt = 0;
      const gx = clamp(Math.floor((px - GRID.x0) / GRID.cell), 0, GRID.nx - 1);
      const gy = clamp(Math.floor((py - GRID.y0) / GRID.cell), 0, GRID.ny - 1);
      const gz = clamp(Math.floor((pz - GRID.z0) / GRID.cell), 0, GRID.nz - 1);
      let seen = 0;
      for (let dz = -1; dz <= 1 && seen < 10; dz++) {
        const kz = gz + dz; if (kz < 0 || kz >= GRID.nz) continue;
        for (let dy = -1; dy <= 1 && seen < 10; dy++) {
          const ky = gy + dy; if (ky < 0 || ky >= GRID.ny) continue;
          for (let dx = -1; dx <= 1 && seen < 10; dx++) {
            const kx = gx + dx; if (kx < 0 || kx >= GRID.nx) continue;
            for (let j = this.head[(kz * GRID.ny + ky) * GRID.nx + kx]; j >= 0 && seen < 10; j = this.next[j]) {
              if (j === i) continue;
              const ex = px - x[j], ey = py - y[j], ez = pz - z[j];
              const d2 = ex * ex + ey * ey + ez * ez;
              if (d2 > 16) continue;
              seen++;
              if (d2 < 0.7 && d2 > 1e-6) { const k = (0.7 - d2) / d2; sx += ex * k; sy += ey * k; sz += ez * k; }
              if (this.shoal[j] === s) { alx += vx[j]; aly += vy[j]; alz += vz[j]; cx += x[j]; cy += y[j]; cz += z[j]; cnt++; }
            }
          }
        }
      }
      let fx = sx * 2.2, fy = sy * 2.2, fz = sz * 2.2;
      if (cnt) {
        fx += (alx / cnt - vx[i]) * 0.9 + (cx / cnt - px) * 0.5;
        fy += (aly / cnt - vy[i]) * 0.9 + (cy / cnt - py) * 0.5;
        fz += (alz / cnt - vz[i]) * 0.9 + (cz / cnt - pz) * 0.5;
      }
      // the shoal's home drifts; a weak pull keeps it a shoal
      fx += (ax[s] - px) * 0.05; fy += (ay[s] - py) * 0.05; fz += (az[s] - pz) * 0.05;
      // flee: any Sprunki within 4.5 u splits the ball
      let fleeing = false;
      for (const q of predators) {
        const ex = px - q.x, ey = py - q.y, ez = pz - q.z;
        const d2 = ex * ex + ey * ey + ez * ez;
        if (d2 < 20 && d2 > 1e-4) {
          const d = Math.sqrt(d2), k = (4.5 - d) * 6 / d;
          fx += ex * k; fy += ey * k * 0.5; fz += ez * k;
          fleeing = true;
        }
      }
      if (feeding && !fleeing) {
        const f = food.nearest(_tmp.set(px, py, pz), 12);
        if (f >= 0) {
          const ex = food.x[f] - px, ey = food.y[f] - py, ez = food.z[f] - pz;
          const d = Math.hypot(ex, ey, ez);
          if (d < 0.4) onEat?.(f);
          else { fx += ex / d * 5; fy += ey / d * 5; fz += ez / d * 5; }
        }
      }
      // walls
      if (px > 26) fx -= (px - 26) * 4; else if (px < -26) fx -= (px + 26) * 4;
      if (pz > 17) fz -= (pz - 17) * 4; else if (pz < -17) fz -= (pz + 17) * 4;
      if (py > 12) fy -= (py - 12) * 4; else if (py < -11) fy -= (py + 11) * 4;

      let nvx = vx[i] + fx * dt, nvy = vy[i] + fy * dt, nvz = vz[i] + fz * dt;
      const sp = Math.hypot(nvx, nvy, nvz) || 1;
      const want = fleeing ? 8 : 3.4;
      const lo = fleeing ? 5 : 2.2;
      const k = clamp(sp, lo, want) / sp;
      nvx *= k; nvy *= k * 0.8; nvz *= k;
      vx[i] = nvx; vy[i] = nvy; vz[i] = nvz;
      x[i] = px + nvx * dt; y[i] = py + nvy * dt; z[i] = pz + nvz * dt;
      this.freq[i] = damp(this.freq[i] || 9, fleeing ? 22 : 9, 6, dt);
      this.phase[i] += dt * this.freq[i];
    }
    this._write();
  }

  _write() {
    const a = this.mesh.instanceMatrix.array;
    const { x, y, z, vx, vy, vz } = this;
    for (let i = 0; i < this.n; i++) {
      const s = this.size[i];
      let fx = vx[i], fy = vy[i], fz = vz[i];
      const l = Math.hypot(fx, fy, fz) || 1;
      fx /= l; fy /= l; fz /= l;
      // right = up × forward, up' = forward × right
      let rx = fz, rz = -fx;
      const rl = Math.hypot(rx, rz) || 1;
      rx /= rl; rz /= rl;
      const ux = fy * rz, uy = fz * rx - fx * rz, uz = -fy * rx;
      const o = i * 16;
      a[o] = rx * s; a[o + 1] = 0; a[o + 2] = rz * s; a[o + 3] = 0;
      a[o + 4] = ux * s; a[o + 5] = uy * s; a[o + 6] = uz * s; a[o + 7] = 0;
      a[o + 8] = fx * s; a[o + 9] = fy * s; a[o + 10] = fz * s; a[o + 11] = 0;
      a[o + 12] = x[i]; a[o + 13] = y[i]; a[o + 14] = z[i]; a[o + 15] = 1;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.phaseAttr.needsUpdate = true;
  }
}
