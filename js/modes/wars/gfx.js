// ============================================================
//  SPRUNKI WARS — graphics toolkit (the graphics pass).
//
//  Everything here is instanced or pooled, so an army of 120 costs the
//  same handful of draw calls as an army of 2, and combat never
//  allocates a GPU object:
//   • UnitVisual        the original Sprunki cutout for a unit (sprites3d),
//                       with the procedural rig as the stand-in until it loads
//   • Markers           blob shadows, team rings, selection rings, health bars
//   • Sparks            one GPU particle ring buffer for every burst
//   • Decals            additive ground rings and glows (shockwaves, DIVA
//                       telegraphs, the floor flash of an explosion)
//   • makeGroundMaterial  the LED stage-deck floor
//   • Arena             speaker stacks, truss towers, sweeping follow-spots
//                       and the crowd around the field
//   • buildingGeo / nodeGeo  merged building and beat-node meshes
// ============================================================
import * as THREE from 'three';
import { clamp, rand, softSpriteMap, makeLightCone, aimLightCone } from '../../core/utils.js';
import { createSprunki, disposeRig } from '../../characters.js';
import { createSpriteRig } from '../../sprites3d.js';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const SOFT_SIZE = 1.69;   // soft round motes carry ~1/3 of a square's light (see utils.js)

// ------------------------------------------------------------
//  Geometry merge (no BufferGeometryUtils: it is not precached)
// ------------------------------------------------------------
/**
 * Bake parts into ONE non-indexed geometry (position + normal, plus aGlow
 * when opts.glow). parts: [{ geo, pos:[x,y,z], rot:[x,y,z], scale, glow }].
 * The part geometries are consumed. The result is flagged shared.
 */
export function mergeParts(parts, { glow = false } = {}) {
  const pos = [], nor = [], glw = [];
  let n = 0;
  for (const part of parts) {
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    part.geo.dispose();
    _e.set(...(part.rot ?? [0, 0, 0]));
    const sc = part.scale ?? 1;
    _m.compose(_p.fromArray(part.pos ?? [0, 0, 0]), _q.setFromEuler(_e),
      typeof sc === 'number' ? _s.setScalar(sc) : _s.fromArray(sc));
    g.applyMatrix4(_m);
    pos.push(g.attributes.position.array);
    nor.push(g.attributes.normal.array);
    glw.push([g.attributes.position.count, part.glow ?? 0]);
    n += g.attributes.position.count;
    g.dispose();
  }
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3);
  let o = 0;
  for (let i = 0; i < pos.length; i++) { P.set(pos[i], o); N.set(nor[i], o); o += pos[i].length; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  if (glow) {
    const G = new Float32Array(n);
    let k = 0;
    for (const [cnt, v] of glw) { G.fill(v, k, k + cnt); k += cnt; }
    out.setAttribute('aGlow', new THREE.BufferAttribute(G, 1));
  }
  out.computeBoundingSphere();
  out.userData.shared = true;
  return out;
}

const box = (w, h, d, pos, rot) => ({ geo: new THREE.BoxGeometry(w, h, d), pos, rot });
const disc = (r, seg, pos, rot) => ({ geo: new THREE.CircleGeometry(r, seg), pos, rot });

// ------------------------------------------------------------
//  Buildings and beat nodes: one shell + one neon mesh each
// ------------------------------------------------------------
// Canonical orientation = YOUR BAND's side (the field centre is -z);
// THE STATIC's buildings are the same meshes turned half a circle.
const _bgeo = new Map();

/** Merged { shell, neon, lamps } for a building key (cached, shared). */
export function buildingGeo(key, def) {
  if (_bgeo.has(key)) return _bgeo.get(key);
  let out;
  if (def.isMain) {
    const r = def.r;
    const shell = [
      { geo: new THREE.CylinderGeometry(r + 1, r + 1.6, 1.4, 32), pos: [0, 0.7, 0] },
      box(11, 6, 1.8, [0, 4, -(r - 1)]),
      box(2.4, 4, 2.4, [-(r - 0.5), 2.7, 0]), box(2.4, 4, 2.4, [r - 0.5, 2.7, 0]),
      box(2, 1.6, 2, [-(r - 0.5), 5.5, 0]), box(2, 1.6, 2, [r - 0.5, 5.5, 0]),
      // lighting truss over the stage: two posts and a top beam
      box(0.4, 9.2, 0.4, [-6.4, 5.9, -3.2]), box(0.4, 9.2, 0.4, [6.4, 5.9, -3.2]),
      box(13.2, 0.5, 0.5, [0, 10.5, -3.2]),
    ];
    const neon = [
      box(8, 1.2, 0.3, [0, 6.2, -(r - 1.8)]),            // the sign, facing your base
      box(8, 1.2, 0.3, [0, 6.2, -(r - 0.2)]),            // and its back, facing the field
      { geo: new THREE.TorusGeometry(r + 1.32, 0.1, 6, 64), pos: [0, 1.42, 0], rot: [Math.PI / 2, 0, 0] },
      disc(0.9, 20, [-(r - 0.5), 3.4, 1.21]), disc(0.9, 20, [r - 0.5, 3.4, 1.21]),
      disc(0.5, 16, [-(r - 0.5), 1.5, 1.21]), disc(0.5, 16, [r - 0.5, 1.5, 1.21]),
      disc(0.55, 16, [-(r - 0.5), 5.5, 1.01]), disc(0.55, 16, [r - 0.5, 5.5, 1.01]),
      box(12.4, 0.12, 0.12, [0, 10.18, -2.92]),          // LED strip under the beam
    ];
    const lamps = [-4.6, -1.7, 1.7, 4.6].map((x) => [x, 9.95, -3.2]);
    for (const [x, y, z] of lamps) neon.push(box(0.7, 0.55, 0.7, [x, y, z]));
    out = { shell: mergeParts(shell), neon: mergeParts(neon), lamps };
  } else if (key === 'tower') {
    // SPEAKER TOWER: a foot, three stacked cabinets with a glowing cone on
    // every face (a speaker from any camera angle) and a beacon
    const shell = [{ geo: new THREE.CylinderGeometry(1.9, 2.1, 0.8, 16), pos: [0, 0.4, 0] }];
    const neon = [{ geo: new THREE.SphereGeometry(0.45, 12, 10), pos: [0, 7.5, 0] }];
    for (let i = 0; i < 3; i++) {
      const w = 2.4 - i * 0.3, y = 1.7 + i * 1.9;
      shell.push(box(w, 1.8, w, [0, y, 0]));
      for (let f = 0; f < 4; f++) {
        const a = (f * Math.PI) / 2;
        neon.push(disc(0.55 - i * 0.06, 16, [Math.sin(a) * (w / 2 + 0.01), y, Math.cos(a) * (w / 2 + 0.01)], [0, a, 0]));
      }
      neon.push(box(w + 0.08, 0.1, w + 0.08, [0, y + 0.92, 0]));
    }
    shell.push({ geo: new THREE.CylinderGeometry(0.08, 0.08, 1.2, 6), pos: [0, 6.9, 0] });
    out = { shell: mergeParts(shell), neon: mergeParts(neon), lamps: [] };
  } else {
    // STUDIO: the door faces the field centre (units walk out toward the rally)
    const shell = [
      box(6, 4, 6, [0, 2, 0]),
      box(6.5, 0.4, 6.5, [0, 4.2, 0]),
      { geo: new THREE.CylinderGeometry(0.08, 0.08, 3, 6), pos: [0, 5.5, 0] },
      box(1.6, 1, 1.6, [1.6, 4.9, 1.4]),                 // rooftop AC unit
    ];
    const neon = [
      { geo: new THREE.PlaneGeometry(2.2, 3), pos: [0, 1.6, -3.01], rot: [0, Math.PI, 0] },
      { geo: new THREE.SphereGeometry(0.4, 10, 8), pos: [0, 7, 0] },
      box(6.6, 0.12, 0.12, [0, 4.44, 3.25]), box(6.6, 0.12, 0.12, [0, 4.44, -3.25]),
      box(0.12, 0.12, 6.6, [3.25, 4.44, 0]), box(0.12, 0.12, 6.6, [-3.25, 4.44, 0]),
      box(0.06, 0.3, 4, [3.02, 3, 0]), box(0.06, 0.3, 4, [-3.02, 3, 0]),
      box(4, 0.3, 0.06, [0, 3, 3.02]),
    ];
    out = { shell: mergeParts(shell), neon: mergeParts(neon), lamps: [] };
  }
  _bgeo.set(key, out);
  return out;
}

let _ngeo = null;
/** A beat node: three stacked speaker boxes (shell) and their glowing cones. */
export function nodeGeo() {
  if (_ngeo) return _ngeo;
  const shell = [], glow = [];
  for (let i = 0; i < 3; i++) {
    const w = 2.2 - i * 0.3, y = 0.6 + i * 1.15;
    shell.push(box(w, 1.1, w, [0, y, 0]));
    glow.push(disc(0.6 - i * 0.08, 18, [0, y, w / 2 + 0.01]));
    glow.push(disc(0.6 - i * 0.08, 18, [0, y, -w / 2 - 0.01], [0, Math.PI, 0]));
  }
  glow.push(disc(0.45, 18, [0, 3.44, 0], [-Math.PI / 2, 0, 0]));   // a top light, read from above
  _ngeo = { shell: mergeParts(shell), glow: mergeParts(glow) };
  return _ngeo;
}

const _bmats = new Map();
/** Shared shell + neon materials per faction colour (never disposed). */
export function buildingMats(color) {
  let m = _bmats.get(color);
  if (!m) {
    const shell = new THREE.MeshStandardMaterial({ color: 0x2c3144, roughness: 0.42, metalness: 0.55 });
    const neon = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.35, roughness: 0.4 });
    shell.userData.shared = true; neon.userData.shared = true;
    m = { shell, neon };
    _bmats.set(color, m);
  }
  return m;
}

// ------------------------------------------------------------
//  UnitVisual — a unit's figure
// ------------------------------------------------------------
/**
 * The unit's container group (the sim owns its position and heading) with
 * the ORIGINAL Sprunki cutout inside. THE STATIC wear the original horror
 * costumes. The procedural rig stands in until the cutout has loaded (or
 * for good if it can't). opts:
 *   spec, def, camera, manP (Promise of the sprite manifest), height (u),
 *   horror, tint (cutout tint), procTint (stand-in tint), rim [color, k],
 *   shadows, tilt (rad the cutout leans back toward the camera), placeholder
 * API as the rigs: group, update(dt, state), dispose(); plus flash(k),
 * setShadows(on), setOutlines(on), die(k), sprite. opts.outlines (default
 * true) is the stroke state to start with.
 */
export class UnitVisual {
  constructor(o) {
    this.o = o;
    this.group = new THREE.Group();
    this.rig = null;
    this.sprite = false;
    this.dead = false;
    this.mats = null;
    this._shadows = !!o.shadows;
    this._outlines = o.outlines ?? true;
    this._side = Math.random() < 0.5 ? -1 : 1;
    this._st = { anim: 'sing', beat: 0, speed: 0 };
    if (o.placeholder) this._proc();
    const p = o.manP;
    if (!p) { if (!this.rig) this._proc(); return; }
    p.then((man) => {
      if (this.dead) return null;
      const files = man?.[o.spec.id];
      if (!files?.idle) { if (!this.rig) this._proc(); return null; }
      const keys = o.horror ? ['idle', 'horrorIdle', 'horror', 'horror2'] : ['idle', 'anim', 'anim2'];
      return createSpriteRig(o.spec, files, { keys }).then((r) => this._adopt(r));
    }).catch(() => { if (!this.dead && !this.rig) this._proc(); });
  }

  _proc() {
    const r = createSprunki(this.o.spec, { scale: this.o.height / 1.8 });
    if (this.o.procTint) r.setTint(this.o.procTint);
    this._set(r, false);
  }

  _adopt(r) {
    if (this.dead) { disposeRig(r); return; }
    const o = this.o;
    r.group.scale.setScalar(o.height / (r.height || 2.3));
    r.group.rotation.order = 'YXZ';
    r.faceCamera = false;           // the billboard is done here, in world space
    r.cameraRef = o.camera;
    if (o.tint) r.setTint(o.tint);
    if (o.rim) r.setRim(o.rim[0], o.rim[1]);
    if (o.horror) r.setPhaseLook(3);
    this._set(r, true);
  }

  _set(r, sprite) {
    if (this.rig) { this.group.remove(this.rig.group); disposeRig(this.rig); }
    this.rig = r;
    this.sprite = sprite;
    this.mats = r.mats;
    this.group.add(r.group);
    this.setShadows(this._shadows);
    this.setOutlines(this._outlines);
  }

  /** The cutout's outline strokes on or off. They are half its triangles
   *  and one draw of their own; MED drops them on figures too small to show
   *  them. sprites3d keeps one stroke material per rig at mats[1] (fill,
   *  stroke, glow, then cards), shared by every costume frame, including
   *  the ones it attaches later. */
  setOutlines(on) {
    this._outlines = on;
    const m = this.sprite ? this.rig?.mats?.[1] : null;
    if (m) m.visible = on;
  }

  /** Real shadows only where the tier affords them; strokes and cards never cast. */
  setShadows(on) {
    this._shadows = on;
    this.group.traverse((m) => { if (m.isMesh) m.castShadow = on && !m.userData.noShadow; });
  }

  update(dt, state) {
    const r = this.rig;
    if (!r) return;
    if (!this.sprite) { r.update(dt, state); return; }
    let st = state;
    // a fighter "performs" its attack: the anim pair flips on the beat
    if (state.anim === 'work' && this.o.def.role !== 'worker') {
      st = this._st; st.beat = state.beat; st.speed = state.speed ?? 0;
    }
    r.update(dt, st);
    // y-billboard toward the camera (whatever the heading), leaning back a
    // little so a figure seen from RTS height is not foreshortened to a sliver
    const g = this.group, cp = this.o.camera.position;
    r.group.rotation.y = Math.atan2(cp.x - g.position.x, cp.z - g.position.z) - g.rotation.y;
    r.group.rotation.x = -this.o.tilt;
  }

  /** Hit flash, k = 1 at the hit fading to 0. */
  flash(k) {
    const r = this.rig;
    if (!r) return;
    if (this.sprite) {
      const s = 1 + 2.2 * k;
      r.mats[0]?.color?.setScalar(s);
      r.mats[2]?.color?.setScalar(s);
      r.setRim(null, (this.o.rim?.[1] ?? 0.35) + 1.4 * k);
    } else r.mats?.body?.emissive?.setScalar(0.9 * k);
  }

  /** Death, k 0 → 1 over its 0.6 s: tip over, sink and shrink. */
  die(k) {
    const e = 1 - (1 - k) ** 2;
    this.group.position.y = -0.8 * e;
    this.group.scale.setScalar(1 - 0.5 * e);
    if (this.rig) this.rig.group.rotation.z = (Math.PI / 2) * e * this._side;
  }

  dispose() {
    this.dead = true;
    if (this.rig) { disposeRig(this.rig); this.rig = null; }
  }
}

// ------------------------------------------------------------
//  Markers — instanced blob shadows, team rings, selection rings, bars
// ------------------------------------------------------------
export class Markers {
  constructor(scene, cap = 256) {
    this.cap = cap;
    const flat = (g) => g.rotateX(-Math.PI / 2);
    const inst = (geo, mat, order, color) => {
      const m = new THREE.InstancedMesh(geo, mat, cap);
      if (color) m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      m.renderOrder = order;
      m.userData.noShadow = true;
      m.userData.noAO = true;
      scene.add(m);
      return m;
    };
    const decal = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
    this.blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, opacity: 0.5, alphaMap: softSpriteMap('dot'), ...decal });
    this.blobs = inst(flat(new THREE.PlaneGeometry(2, 2)), this.blobMat, 0, false);
    this.rings = inst(flat(new THREE.RingGeometry(0.8, 1, 40)),
      new THREE.MeshBasicMaterial({ color: 0xffffff, opacity: 0.8, ...decal }), 1, true);
    this.sel = inst(flat(new THREE.RingGeometry(0.84, 1, 48)),
      new THREE.MeshBasicMaterial({ color: 0xf2feff, opacity: 0.95, ...decal }), 1, false);
    this.barBg = inst(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0x0a0c16, transparent: true, opacity: 0.85, depthTest: false, depthWrite: false, fog: false }), 20, false);
    const fg = new THREE.PlaneGeometry(1, 1);
    fg.translate(0.5, 0, 0);                           // pivot at the left edge
    this.barFill = inst(fg,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: false, depthWrite: false, fog: false }), 21, true);
    this.n = { blobs: 0, rings: 0, sel: 0, bars: 0 };
    this._q = new THREE.Quaternion();
    this._right = new THREE.Vector3();
  }

  begin(camera) {
    this.n.blobs = this.n.rings = this.n.sel = this.n.bars = 0;
    this._q.copy(camera.quaternion);
    this._right.set(1, 0, 0).applyQuaternion(this._q);
  }

  blob(x, z, r) {
    const i = this.n.blobs;
    if (i >= this.cap) return;
    this.blobs.setMatrixAt(i, _m.makeScale(r, 1, r).setPosition(x, 0.04, z));
    this.n.blobs++;
  }

  ring(x, z, r, color) {
    const i = this.n.rings;
    if (i >= this.cap) return;
    this.rings.setMatrixAt(i, _m.makeScale(r, 1, r).setPosition(x, 0.07, z));
    this.rings.setColorAt(i, _c.set(color));
    this.n.rings++;
  }

  select(x, z, r) {
    const i = this.n.sel;
    if (i >= this.cap) return;
    this.sel.setMatrixAt(i, _m.makeScale(r, 1, r).setPosition(x, 0.09, z));
    this.n.sel++;
  }

  /** A camera-facing bar of world width w (times k), `frac` full. */
  bar(x, y, z, w, frac, color, k) {
    const i = this.n.bars;
    if (i >= this.cap) return;
    const h = w * 0.13 + 0.07;
    _m.compose(_p.set(x, y, z), this._q, _s.set((w + 0.1) * k, h * k, 1));
    this.barBg.setMatrixAt(i, _m);
    const fw = w * k;
    _p.addScaledVector(this._right, -fw / 2);
    _m.compose(_p, this._q, _s.set(Math.max(0.001, fw * clamp(frac, 0, 1)), (w * 0.13 - 0.01) * k, 1));
    this.barFill.setMatrixAt(i, _m);
    this.barFill.setColorAt(i, _c.set(color));
    this.n.bars++;
  }

  end() {
    const set = (m, n) => {
      m.count = n;
      if (!n) return;
      m.instanceMatrix.clearUpdateRanges();
      m.instanceMatrix.addUpdateRange(0, n * 16);
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) {
        m.instanceColor.clearUpdateRanges();
        m.instanceColor.addUpdateRange(0, n * 3);
        m.instanceColor.needsUpdate = true;
      }
    };
    set(this.blobs, this.n.blobs);
    set(this.rings, this.n.rings);
    set(this.sel, this.n.sel);
    set(this.barBg, this.n.bars);
    set(this.barFill, this.n.bars);
  }

  setBlobOpacity(a) { this.blobMat.opacity = a; }
}

// ------------------------------------------------------------
//  Sparks — every particle burst in one GPU ring buffer
// ------------------------------------------------------------
const SPARK_VS = /* glsl */`
uniform float uTime;
uniform float uScale;
attribute vec3 aVel;
attribute vec4 aData;      // spawn time, life, size, gravity
attribute vec3 aCol;
varying vec3 vCol;
varying float vA;
void main() {
  float t = uTime - aData.x;
  if ( t < 0.0 || t >= aData.y ) {
    gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
    gl_PointSize = 0.0;
    vCol = vec3( 0.0 );
    vA = 0.0;
    return;
  }
  vec3 p = position + aVel * t;
  p.y += 0.5 * aData.w * t * t;
  vec4 mv = modelViewMatrix * vec4( p, 1.0 );
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aData.z * uScale / max( -mv.z, 0.1 );
  vA = 1.0 - pow( t / aData.y, 1.5 );
  vCol = aCol;
}`;
const SPARK_FS = /* glsl */`
uniform sampler2D uMap;
varying vec3 vCol;
varying float vA;
void main() {
  float a = texture2D( uMap, gl_PointCoord ).g * vA;
  if ( a < 0.003 ) discard;
  gl_FragColor = vec4( vCol, a );
}`;

/**
 * spawn(pos, opts, sizeScale) takes the Burst options ({ count, colors, size,
 * life, speed, gravity, spread, up }); size × sizeScale is a world size like
 * Burst's (pass the camera to update() so it is one). The motion is evaluated in the vertex shader, so a burst costs one partial
 * buffer upload and no draw call of its own. `mult` scales every count
 * (engine.tier.particles).
 */
export class Sparks {
  constructor(scene, cap = 4096) {
    this.cap = cap;
    this.time = 0;
    this.head = 0;
    this.mult = 1;
    this._dirtyStart = 0;
    this._dirtyN = 0;
    this._v2 = new THREE.Vector2();
    const g = new THREE.BufferGeometry();
    const mk = (n) => {
      const a = new THREE.BufferAttribute(new Float32Array(cap * n), n);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.aPos = mk(3); this.aVel = mk(3); this.aData = mk(4); this.aCol = mk(3);
    g.setAttribute('position', this.aPos);
    g.setAttribute('aVel', this.aVel);
    g.setAttribute('aData', this.aData);
    g.setAttribute('aCol', this.aCol);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    this._attrs = [[this.aPos, 3], [this.aVel, 3], [this.aData, 4], [this.aCol, 3]];
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uScale: { value: 400 }, uMap: { value: softSpriteMap('dot') } },
      vertexShader: SPARK_VS,
      fragmentShader: SPARK_FS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    this.points.userData.noShadow = true;
    this.points.userData.noAO = true;
    scene.add(this.points);
  }

  spawn(pos, opts = {}, sizeScale = 1) {
    const {
      count = 20, colors = [0xffd76e], size = 1, life = 0.8, speed = 5,
      gravity = -7, spread = 1, up = 3,
    } = opts;
    const n = Math.min(this.cap, Math.max(1, Math.round(count * this.mult)));
    if (this._dirtyN === 0) this._dirtyStart = this.head;
    const P = this.aPos.array, V = this.aVel.array, D = this.aData.array, C = this.aCol.array;
    for (let k = 0; k < n; k++) {
      const i = this.head;
      this.head = (this.head + 1) % this.cap;
      this._dirtyN++;
      const th = rand(Math.PI * 2), ph = Math.acos(rand(-1, 1));
      const sp = speed * rand(0.3, 1);
      P[i * 3] = pos.x; P[i * 3 + 1] = pos.y; P[i * 3 + 2] = pos.z;
      V[i * 3] = Math.sin(ph) * Math.cos(th) * sp * spread;
      V[i * 3 + 1] = Math.abs(Math.cos(ph)) * sp * 0.6 + rand(0, up);
      V[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * sp * spread;
      D[i * 4] = this.time; D[i * 4 + 1] = life * rand(0.8, 1.15);
      D[i * 4 + 2] = size * sizeScale * SOFT_SIZE * rand(0.7, 1.3); D[i * 4 + 3] = gravity;
      _c.set(colors[(Math.random() * colors.length) | 0]);
      C[i * 3] = _c.r; C[i * 3 + 1] = _c.g; C[i * 3 + 2] = _c.b;
    }
  }

  /** camera: the view's projection makes a spark's size a true world size
   *  (buffer px per unit at depth 1 = half the buffer height / tan(fov/2)). */
  update(dt, renderer, camera) {
    this.time += dt;
    const u = this.mat.uniforms;
    u.uTime.value = this.time;
    if (renderer?.getDrawingBufferSize) {
      u.uScale.value = renderer.getDrawingBufferSize(this._v2).y * 0.5 * (camera?.projectionMatrix.elements[5] ?? 1);
    }
    const n = Math.min(this._dirtyN, this.cap);
    if (!n) return;
    const s = this._dirtyStart, a = Math.min(n, this.cap - s), b = n - a;
    for (const [attr, w] of this._attrs) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(s * w, a * w);
      if (b > 0) attr.addUpdateRange(0, b * w);
      attr.needsUpdate = true;
    }
    this._dirtyN = 0;
  }

  /** Every live particle out (a new deal). */
  clear() {
    this.aData.array.fill(0);
    this.head = 0;
    this._dirtyStart = 0;
    this._dirtyN = this.cap;
  }
}

// ------------------------------------------------------------
//  Decals — additive ground rings and glows, instanced
// ------------------------------------------------------------
/**
 * add(kind 'ring' | 'glow', x, z, { r0, r1, life, color, k, y }) fires a
 * one-shot decal that grows r0 → r1 and fades. hold(kind, x, z, opts)
 * returns a record the caller moves itself (x, z, r0, k) until it sets
 * record.dead = true (the DIVA telegraph).
 */
export class Decals {
  constructor(scene, cap = 64) {
    this.cap = cap;
    const geo = new THREE.PlaneGeometry(2, 2);
    geo.rotateX(-Math.PI / 2);
    const mk = (kind) => {
      const m = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({
        color: 0xffffff, alphaMap: softSpriteMap(kind), transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending, fog: false,
      }), cap);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      m.renderOrder = 3;
      m.userData.noShadow = true;
      m.userData.noAO = true;
      scene.add(m);
      return m;
    };
    this.meshes = { ring: mk('ring'), glow: mk('dot') };
    this.list = [];
    this._free = [];
  }

  add(kind, x, z, { r0 = 1, r1 = 4, life = 0.6, color = 0xffffff, k = 1, y = 0.1 } = {}) {
    if (this.list.length >= this.cap * 2) {
      // evict the oldest timed decal; a held one (a DIVA telegraph) still
      // belongs to its shell, which moves it and ends it
      const L = this.list;
      for (let i = 0; i < L.length; i++) {
        if (!L[i].manual) { this._release(L.splice(i, 1)[0]); break; }
      }
    }
    const d = this._free.pop() ?? { col: new THREE.Color() };
    Object.assign(d, { kind, x, y, z, r0, r1, life, k, t: 0, manual: false, dead: false });
    d.col.set(color);
    this.list.push(d);
    return d;
  }

  hold(kind, x, z, opts = {}) {
    const d = this.add(kind, x, z, { ...opts, life: Infinity });
    d.manual = true;
    return d;
  }

  _release(d) { d.dead = true; this._free.push(d); }

  update(dt) {
    const n = { ring: 0, glow: 0 };
    const L = this.list;
    let w = 0;
    for (let i = 0; i < L.length; i++) {
      const d = L[i];
      d.t += dt;
      if (d.dead || d.t >= d.life) { this._release(d); continue; }
      L[w++] = d;
      const mesh = this.meshes[d.kind];
      const j = n[d.kind];
      if (j >= this.cap) continue;
      let r = d.r0, inten = d.k;
      if (!d.manual) {
        const u = d.t / d.life;
        r = d.r0 + (d.r1 - d.r0) * (1 - (1 - u) ** 3);
        inten = d.k * (1 - u) ** (d.kind === 'ring' ? 1.5 : 2);
      }
      mesh.setMatrixAt(j, _m.makeScale(r, 1, r).setPosition(d.x, d.y, d.z));
      mesh.setColorAt(j, _c.copy(d.col).multiplyScalar(inten));
      n[d.kind] = j + 1;
    }
    L.length = w;
    for (const kind of ['ring', 'glow']) {
      const m = this.meshes[kind];
      m.count = n[kind];
      if (n[kind]) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; }
    }
  }

  clear() {
    for (const d of this.list) this._release(d);
    this.list.length = 0;
    this.meshes.ring.count = this.meshes.glow.count = 0;
  }
}

// ------------------------------------------------------------
//  The floor: an LED stage deck
// ------------------------------------------------------------
const GROUND_PARS_V = /* glsl */`
varying vec3 vGW;`;
const GROUND_PARS_F = /* glsl */`
varying vec3 vGW;
uniform float uBeat;
uniform float uBuild;
uniform float uBuildZ;
uniform vec2 uBound;
uniform vec3 uDeckMid;
uniform vec3 uDeckP;
uniform vec3 uDeckE;
uniform vec3 uLineMid;
uniform vec3 uTeamP;
uniform vec3 uTeamE;
uniform vec4 uMains[2];
uniform vec3 uMainCol[2];
uniform vec4 uSpots[4];
uniform vec3 uSpotCol[4];
uniform sampler2D uFogTex;
uniform float uFogOn;
uniform vec2 uFogG;
float wLine( float d, float w ) {
  float aa = max( fwidth( d ), 1e-4 );
  return 1.0 - smoothstep( w, w + aa * 1.5, d );
}`;
const GROUND_COLOR = /* glsl */`
  vec2 gp = vGW.xz;
  float inF = ( 1.0 - smoothstep( uBound.x, uBound.x + 1.5, abs( gp.x ) ) )
            * ( 1.0 - smoothstep( uBound.y, uBound.y + 1.5, abs( gp.y ) ) );
  float sP = smoothstep( 14.0, 52.0, gp.y );
  float sE = smoothstep( 14.0, 52.0, -gp.y );
  vec3 deck = mix( mix( uDeckMid, uDeckP, sP ), uDeckE, sE );
  float ph = fract( sin( dot( floor( gp * 0.25 ), vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  deck *= 0.84 + 0.32 * ph;
  // 4-u deck panels with dark grooves (faded out where they would shimmer)
  vec2 pf = abs( fract( gp * 0.25 ) - 0.5 ) * 4.0;
  float gd = 2.0 - max( pf.x, pf.y );
  float gaa = max( fwidth( gd ), 1e-4 );
  float groove = ( 1.0 - smoothstep( 0.035, 0.035 + gaa * 1.5, gd ) ) * ( 1.0 - smoothstep( 0.06, 0.35, gaa ) );
  deck *= 1.0 - 0.5 * groove;
  deck = mix( deck * 0.4, deck, inF );
  diffuseColor.rgb *= deck;`;
const GROUND_EMISSIVE = /* glsl */`
  // LED lines every 16 u in the side's colour, a light chase running
  // from both ends toward the centre line on the beat
  vec2 lf = abs( fract( gp / 16.0 ) - 0.5 ) * 16.0;
  float ld = 8.0 - max( lf.x, lf.y );
  float laa = max( fwidth( ld ), 1e-4 );
  float line = ( 1.0 - smoothstep( 0.05, 0.05 + laa * 1.5, ld ) ) * ( 1.0 - smoothstep( 0.25, 1.0, laa ) );
  float chase = pow( 0.5 + 0.5 * cos( ( abs( gp.y ) / 16.0 + uBeat * 0.5 ) * 6.2831853 ), 8.0 );
  vec3 team = mix( mix( uLineMid, uTeamP, sP ), uTeamE, sE );
  // under the fog of war the deck's own lights go dark too
  float fogA = uFogOn * texture2D( uFogTex, vec2( ( gp.x + uFogG.x ) / ( 2.0 * uFogG.x ), ( uFogG.y - gp.y ) / ( 2.0 * uFogG.y ) ) ).r;
  float fogK = 1.0 - clamp( fogA * 1.2, 0.0, 1.0 );
  vec3 deckEm = team * line * inF * ( 0.022 + 0.15 * chase );
  // the centre line and the field's LED edge
  float cl = wLine( abs( gp.y ), 0.14 ) * step( abs( gp.x ), uBound.x );
  float ex = abs( abs( gp.x ) - uBound.x - 0.6 ) , ez = abs( abs( gp.y ) - uBound.y - 0.6 );
  float edge = wLine( ex, 0.12 ) * step( abs( gp.y ), uBound.y + 0.7 ) + wLine( ez, 0.12 ) * step( abs( gp.x ), uBound.x + 0.7 );
  deckEm += uLineMid * ( cl * 0.3 + edge * 0.45 );
  // where you may build (lit while a building is being placed)
  float bzone = step( uBuildZ, gp.y ) * inF;
  float bline = wLine( abs( gp.y - uBuildZ ), 0.1 ) * step( abs( gp.x ), uBound.x );
  totalEmissiveRadiance += vec3( 0.3, 1.0, 0.62 ) * ( uBuild * bzone * ( 0.03 + 0.1 * groove ) + bline * ( 0.05 + 0.6 * uBuild ) );
  // light pools: each Main Stage and the sweeping follow-spots light the deck
  vec3 pool = vec3( 0.0 );
  for ( int i = 0; i < 2; i ++ ) {
    vec2 d = ( gp - uMains[ i ].xy ) / uMains[ i ].z;
    pool += uMainCol[ i ] * ( uMains[ i ].w * exp( -dot( d, d ) ) );
  }
  for ( int i = 0; i < 4; i ++ ) {
    vec2 d = ( gp - uSpots[ i ].xy ) / uSpots[ i ].z;
    pool += uSpotCol[ i ] * ( uSpots[ i ].w * exp( -2.0 * dot( d, d ) ) );
  }
  totalEmissiveRadiance += ( deckEm + diffuseColor.rgb * pool ) * fogK;`;

/**
 * The battlefield floor: a stage deck of 4-u panels whose tint shifts from
 * YOUR BAND's teal to THE STATIC's plum, glowing LED lines every 16 u with
 * a beat chase, light pools under the Main Stages and the follow-spots,
 * and the build zone lit while placing. Returns the material; its uniforms
 * are material.userData.u (uBeat, uBuild, uMains, uMainCol, uSpots, ...).
 */
export function makeGroundMaterial({ bound, buildZ }) {
  const U = {
    uBeat: { value: 0 },
    uBuild: { value: 0 },
    uBuildZ: { value: buildZ },
    uBound: { value: new THREE.Vector2(bound[0], bound[1]) },
    uDeckMid: { value: new THREE.Color(0x454b66) },
    uDeckP: { value: new THREE.Color(0x385468) },
    uDeckE: { value: new THREE.Color(0x583c52) },
    uLineMid: { value: new THREE.Color(0x7a6cff) },
    uTeamP: { value: new THREE.Color(0x35e0ff) },
    uTeamE: { value: new THREE.Color(0xff4d6d) },
    uMains: { value: [new THREE.Vector4(0, 0, 14, 0), new THREE.Vector4(0, 0, 14, 0)] },
    uMainCol: { value: [new THREE.Color(0x35e0ff), new THREE.Color(0xff4d6d)] },
    uSpots: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 10, 0)) },
    uSpotCol: { value: [0, 1, 2, 3].map(() => new THREE.Color(0xffffff)) },
    uFogTex: { value: null },            // wars sets the fog-of-war grid here
    uFogOn: { value: 0 },
    uFogG: { value: new THREE.Vector2(bound[0], bound[1]) },
  };
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.74, metalness: 0.22 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${GROUND_PARS_V}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  vGW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_PARS_F}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${GROUND_COLOR}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${GROUND_EMISSIVE}`);
  };
  mat.customProgramCacheKey = () => 'wars-ground-1';
  mat.userData.u = U;
  return mat;
}

/** The venue floor around the field: a big square with the field cut out. */
export function makeOuterFloorGeometry(inner, outer = 1000) {
  const S = outer / 2, h = inner / 2;
  const V = THREE.Vector2;
  const shape = new THREE.Shape([new V(-S, -S), new V(S, -S), new V(S, S), new V(-S, S)]);
  shape.holes.push(new THREE.Path([new V(-h, -h), new V(-h, h), new V(h, h), new V(h, -h)]));
  const g = new THREE.ShapeGeometry(shape);
  g.rotateX(-Math.PI / 2);
  return g;
}

// ------------------------------------------------------------
//  Arena — the venue around the field
// ------------------------------------------------------------
const CROWD_PARS_V = /* glsl */`
uniform float uBeat;
uniform float uHop;
attribute float aGlow;
varying float vGlow;`;
const CROWD_BEGIN = /* glsl */`
  vGlow = aGlow;
#ifdef USE_INSTANCING
  float cph = fract( sin( dot( instanceMatrix[ 3 ].xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  float hop = pow( abs( sin( ( uBeat + cph * 0.3 ) * 3.14159265 ) ), 3.0 ) * ( 0.2 + 0.35 * cph );
  transformed.y += hop * uHop;
  transformed.x += aGlow * sin( ( uBeat + cph ) * 3.14159265 ) * 0.25 * uHop;
#endif`;
const CROWD_PARS_F = /* glsl */`
varying float vGlow;`;

const SPOT_COLORS = [0xfff1d6, 0xff5ad8, 0x35e0ff, 0xffc94d];
const SPOT_HORROR = [0xffd0d8, 0xff2a4a, 0xb0183a, 0xff6a3a];

/**
 * Speaker stacks and a crowd round the field, four truss towers in the
 * corners whose follow-spots sweep the deck (cones + the floor's light
 * pools). update(dt, beat) animates; setTier(tier) scales crowd and beams;
 * setMood(horror) recolours.
 */
export class Arena {
  constructor(scene, { bx, bz, ground }) {
    this.scene = scene;
    this.U = ground.userData.u;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.t = rand(100);
    this.beams = 4;
    this.horror = false;

    const shellMat = new THREE.MeshStandardMaterial({ color: 0x24283a, roughness: 0.5, metalness: 0.5 });
    this.ledMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this._mats = [shellMat, this.ledMat];

    // speaker stacks on a rectangle just outside the field, facing in
    const R = { x: bx + 16, z: bz + 16 };
    const spots = [];
    for (let z = -R.z + 6; z <= R.z - 6; z += 19) { spots.push([-R.x, z]); spots.push([R.x, z]); }
    for (let x = -R.x + 12; x <= R.x - 12; x += 19) { spots.push([x, -R.z]); spots.push([x, R.z]); }
    const stackShell = mergeParts([
      box(3.2, 1, 3, [0, 0.5, 0]),
      box(2.8, 2.4, 2.6, [0, 2.2, 0]),
      box(2.4, 2, 2.3, [0, 4.4, 0]),
      box(3.4, 0.9, 1.6, [0, 5.9, 0.3]),
    ]);
    const stackLed = mergeParts([
      disc(0.95, 18, [0, 2.2, 1.31]),
      disc(0.35, 12, [0.85, 3.1, 1.31]), disc(0.35, 12, [-0.85, 3.1, 1.31]),
      disc(0.8, 18, [0, 4.4, 1.16]),
      box(3.3, 0.14, 0.06, [0, 5.62, 1.12]),
    ]);
    const n = spots.length;
    this.stacks = new THREE.InstancedMesh(stackShell, shellMat, n);
    this.leds = new THREE.InstancedMesh(stackLed, this.ledMat, n);
    this.leds.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this._ledSide = [];
    spots.forEach(([x, z], i) => {
      _m.compose(_p.set(x, 0, z), _q.setFromAxisAngle(_s.set(0, 1, 0), Math.atan2(-x, -z)), _s.set(1, 1, 1));
      this.stacks.setMatrixAt(i, _m);
      this.leds.setMatrixAt(i, _m);
      this._ledSide.push(Math.abs(z) > R.z - 1 ? Math.sign(z) : 0);
    });
    this.stacks.castShadow = true;
    this.stacks.receiveShadow = true;
    this.leds.userData.noShadow = true;
    this.group.add(this.stacks, this.leds);

    // four truss towers in the corners, a lamp head on each
    const H = 20;
    const truss = [];
    for (const [px, pz] of [[-0.8, -0.8], [0.8, -0.8], [-0.8, 0.8], [0.8, 0.8]]) truss.push(box(0.22, H, 0.22, [px, H / 2, pz]));
    for (let y = 1.5; y < H; y += 2.4) {
      truss.push(box(1.8, 0.12, 0.12, [0, y, 0.8]), box(1.8, 0.12, 0.12, [0, y, -0.8]));
      truss.push(box(0.12, 0.12, 1.8, [0.8, y + 1.2, 0]), box(0.12, 0.12, 1.8, [-0.8, y + 1.2, 0]));
    }
    truss.push(box(2.6, 0.4, 2.6, [0, H + 0.2, 0]));
    const corners = [[-(bx + 12), -(bz + 12)], [bx + 12, -(bz + 12)], [-(bx + 12), bz + 12], [bx + 12, bz + 12]];
    this.towers = new THREE.InstancedMesh(mergeParts(truss), shellMat, 4);
    this.lampGeo = mergeParts([box(1.1, 0.8, 1.1, [0, 0, 0])]);
    this.lamps = new THREE.InstancedMesh(this.lampGeo, this.ledMat, 4);
    this.lamps.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(12), 3);
    this.lampPos = corners.map(([x, z], i) => {
      _m.makeTranslation(x, 0, z);
      this.towers.setMatrixAt(i, _m);
      this.lamps.setMatrixAt(i, _m.makeTranslation(x, H - 0.2, z));
      return new THREE.Vector3(x, H - 0.6, z);
    });
    this.towers.castShadow = true;
    this.lamps.userData.noShadow = true;
    this.group.add(this.towers, this.lamps);

    // follow-spot beams: apex-lit cones re-aimed every frame
    this.cones = this.lampPos.map((_, i) => {
      const c = makeLightCone(SPOT_COLORS[i], 0.028, 1, 1, { source: 'apex' });
      c.userData.noShadow = true;
      this.group.add(c);
      return c;
    });
    this._spot = this.lampPos.map(() => new THREE.Vector3());

    // the crowd: dark fans in two rows behind the stacks, glowsticks up,
    // hopping on the beat (vertex shader: no per-frame CPU work)
    const fan = mergeParts([
      { geo: new THREE.CylinderGeometry(0.4, 0.55, 1.5, 5, 1, true), pos: [0, 0.75, 0] },
      { geo: new THREE.SphereGeometry(0.38, 6, 4), pos: [0, 1.85, 0] },
      { geo: new THREE.BoxGeometry(0.12, 0.85, 0.12), pos: [0.42, 2.45, 0], rot: [0, 0, -0.35], glow: 1 },
    ], { glow: true });
    const pts = [];
    const along = (x0, z0, x1, z1, off) => {
      const len = Math.hypot(x1 - x0, z1 - z0), steps = Math.floor(len / 2.3);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        pts.push([x0 + (x1 - x0) * t + rand(-0.6, 0.6), z0 + (z1 - z0) * t + rand(-0.6, 0.6), off]);
      }
    };
    for (const off of [5.5, 8.5]) {
      const X = R.x + off, Z = R.z + off;
      along(-X, -Z, X, -Z, off); along(-X, Z, X, Z, off);
      along(-X, -Z + 3, -X, Z - 3, off); along(X, -Z + 3, X, Z - 3, off);
    }
    for (let i = pts.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [pts[i], pts[j]] = [pts[j], pts[i]]; }
    this.crowdMax = pts.length;
    this.crowdU = { uBeat: { value: 0 }, uHop: { value: 1 } };
    const crowdMat = new THREE.MeshStandardMaterial({ color: 0x1b1828, roughness: 0.9, metalness: 0 });
    crowdMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.crowdU);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\n${CROWD_PARS_V}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${CROWD_BEGIN}`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${CROWD_PARS_F}`)
        // the instance colour is the glowstick's light, never the body's
        .replace('#include <color_fragment>', '')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  #ifdef USE_COLOR
  totalEmissiveRadiance += vColor.rgb * vGlow * 3.0;
  #endif`);
    };
    crowdMat.customProgramCacheKey = () => 'wars-crowd-1';
    this._mats.push(crowdMat);
    this.crowd = new THREE.InstancedMesh(fan, crowdMat, pts.length);
    this.crowd.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(pts.length * 3), 3);
    this._crowdPts = pts;
    pts.forEach(([x, z], i) => {
      _m.compose(_p.set(x, 0, z), _q.setFromAxisAngle(_s.set(0, 1, 0), Math.atan2(-x, -z) + rand(-0.3, 0.3)), _s.setScalar(rand(0.85, 1.1)));
      this.crowd.setMatrixAt(i, _m);
    });
    this.crowd.userData.noShadow = true;
    this.crowd.userData.noAO = true;
    this.group.add(this.crowd);
    this.setMood(false);
  }

  setMood(horror) {
    this.horror = horror;
    const teamP = horror ? 0xff6a8a : 0x35e0ff, teamE = 0xff4d6d;
    const mid = horror ? [0xff2a4a, 0xb0183a] : [0xb46cff, 0xffc94d];
    for (let i = 0; i < this._ledSide.length; i++) {
      const s = this._ledSide[i];
      this.leds.setColorAt(i, _c.set(s > 0 ? teamP : s < 0 ? teamE : mid[i % 2]));
    }
    this.leds.instanceColor.needsUpdate = true;
    const cols = horror ? SPOT_HORROR : SPOT_COLORS;
    this.cones.forEach((c, i) => c.material.uniforms.uColor.value.set(cols[i]));
    for (let i = 0; i < 4; i++) {
      this.lamps.setColorAt(i, _c.set(cols[i]).multiplyScalar(0.9));
      this.U.uSpotCol.value[i].set(cols[i]);
    }
    this.lamps.instanceColor.needsUpdate = true;
    const sticks = horror ? [0xff2a4a, 0xff6a3a, 0xb0183a] : [0x35e0ff, 0xff5ad8, 0x7cffbd, 0xffc94d, 0xb46cff];
    for (let i = 0; i < this.crowdMax; i++) this.crowd.setColorAt(i, _c.set(sticks[i % sticks.length]));
    this.crowd.instanceColor.needsUpdate = true;
  }

  /** MED: a smaller crowd and two beams; HIGH and up: all of it. */
  setTier(tier) {
    const med = tier?.name === 'medium';
    this.crowd.count = med ? Math.round(this.crowdMax * 0.45) : this.crowdMax;
    this.beams = med ? 2 : 4;
    this.cones.forEach((c, i) => { c.visible = i < this.beams; });
  }

  update(dt, beat) {
    this.t += dt;
    const t = this.t;
    const pulse = (1 - (((beat % 1) + 1) % 1)) ** 3;
    this.ledMat.color.setScalar(1.25 + 1.1 * pulse);
    this.crowdU.uBeat.value = beat;
    for (let i = 0; i < 4; i++) {
      const on = i < this.beams;
      const sp = this._spot[i];
      // slow Lissajous sweeps across the whole field
      sp.set(Math.sin(t * (0.07 + i * 0.013) + i * 1.9) * 70, 0, Math.cos(t * (0.052 + i * 0.011) + i * 2.6) * 72);
      const u = this.U.uSpots.value[i];
      u.set(sp.x, sp.z, 9.5, on ? 1.35 : 0);
      if (on) aimLightCone(this.cones[i], this.lampPos[i], sp, { radius: 5 });
    }
  }
}
