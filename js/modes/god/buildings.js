// ============================================================
//  GOD MODE — the building models and how they change with the ages.
//
//  BuildKit owns ONE set of materials per age (shared by every building of
//  the round) and the shared geometries. A model is made of parts tagged with
//  userData.part ('wall', 'roof', 'trim', …); restyle(group, age) swaps each
//  part's material for that age's and shows the age's add-ons (userData.ageMin
//  / ageMax), which is how the village visibly evolves on AGE UP.
//
//  Materials and geometries marked userData.kit belong to the kit: a single
//  building (a termite collapse) must never dispose them. kit.dispose() frees
//  everything at the end of the round.
// ============================================================
import * as THREE from 'three';
import { makeLightCone, rand } from '../../core/utils.js';

/** Footprint radius per building, for placement (overlaps, slope, shore). */
export const FOOT = {
  hut: 1.8, totem: 0.6, house: 2.2, farm: 3.4, drum: 2.4, speaker: 0.8,
  stage: 3.4, eqtower: 0.6, monument: 3, temple: 3,
};

// the stone plinth that fills the gap under a building on a slope
const PLINTH = {
  hut: ['cyl', 1.75], totem: ['cyl', 0.45], house: ['box', 3.6, 3.2], drum: ['cyl', 2.45],
  speaker: ['box', 1.0, 1.0], stage: ['cyl', 3.45], eqtower: ['box', 1.0, 1.0],
  temple: ['box', 5.4, 5.4], monument: ['cyl', 3.05],
};

// One look per age. Stone: thatch, hide and raw wood. Bronze: copper roofs and
// polished bronze trim. Electric: dark panels with cyan light strips. Neon:
// black lacquer with magenta tubes.
const AGE_SPEC = [
  {
    wall: { color: 0xcdb892, roughness: 0.92 },
    roof: [{ color: 0xcbb08a, roughness: 0.95 }, { color: 0xb8955e, roughness: 0.95 }, { color: 0xa9875c, roughness: 0.95 }],
    hide: { color: 0xa8845a, roughness: 0.9 },
    trim: { color: 0x6b4a33, roughness: 0.85 },
    wood: { color: 0x7a5a38, roughness: 0.88 },
    stone: { color: 0x8f8a7e, roughness: 0.9 },
    accent: { color: 0xffd166, emissive: 0xaa6010, emissiveIntensity: 0.5, roughness: 0.6 },
    drum: { color: 0xb0524f, roughness: 0.7 },
    crop: { color: 0x74c94d, roughness: 0.8 },
    deck: { color: 0x5a4a3a, roughness: 0.8 },
    glow: { color: 0x39362e, emissive: 0xffb35c, emissiveIntensity: 1.2 },
    ring: { color: 0xffb35c, emissive: 0xff8c3a, emissiveIntensity: 1.2 },
  },
  {
    wall: { color: 0xd8c9a8, roughness: 0.8 },
    roof: [{ color: 0xb87333, metalness: 0.6, roughness: 0.35 }, { color: 0x9c5a2c, metalness: 0.55, roughness: 0.4 }, { color: 0x6f9a86, metalness: 0.5, roughness: 0.45 }],
    hide: { color: 0xb88a58, roughness: 0.8 },
    trim: { color: 0xc9a04a, metalness: 0.85, roughness: 0.3 },
    wood: { color: 0x6a4a2a, roughness: 0.8 },
    stone: { color: 0x9a8a6e, roughness: 0.85 },
    accent: { color: 0xffc04a, emissive: 0xc07010, emissiveIntensity: 0.7, metalness: 0.5, roughness: 0.35 },
    drum: { color: 0xc9a04a, metalness: 0.8, roughness: 0.3 },
    crop: { color: 0xd8b84a, roughness: 0.8 },
    deck: { color: 0x6a4a2a, roughness: 0.7 },
    glow: { color: 0x39362e, emissive: 0xffc070, emissiveIntensity: 1.3 },
    ring: { color: 0xffc04a, emissive: 0xffa030, emissiveIntensity: 1.3 },
  },
  {
    wall: { color: 0x3a3f52, metalness: 0.2, roughness: 0.55 },
    roof: [{ color: 0x2a3040, metalness: 0.5, roughness: 0.4 }, { color: 0x243448, metalness: 0.5, roughness: 0.4 }, { color: 0x30364a, metalness: 0.5, roughness: 0.4 }],
    hide: { color: 0x4a5064, roughness: 0.7 },
    trim: { color: 0x0a3040, emissive: 0x4dd8ff, emissiveIntensity: 1.2, roughness: 0.4 },
    wood: { color: 0x3a3530, roughness: 0.7 },
    stone: { color: 0x6a6e78, roughness: 0.75 },
    accent: { color: 0x0a2a3a, emissive: 0x4dd8ff, emissiveIntensity: 1.4, roughness: 0.3 },
    drum: { color: 0x2a3040, metalness: 0.6, roughness: 0.35 },
    crop: { color: 0x5ad8a0, roughness: 0.6 },
    deck: { color: 0x2a2e3a, roughness: 0.5 },
    glow: { color: 0x202a30, emissive: 0x9fe8ff, emissiveIntensity: 1.4 },
    ring: { color: 0x4dd8ff, emissive: 0x4dd8ff, emissiveIntensity: 1.3 },
  },
  {
    wall: { color: 0x14101f, metalness: 0.1, roughness: 0.3 },
    roof: [{ color: 0x1c1030, metalness: 0.3, roughness: 0.3 }, { color: 0x221238, metalness: 0.3, roughness: 0.3 }, { color: 0x180c28, metalness: 0.3, roughness: 0.3 }],
    hide: { color: 0x2a1840, roughness: 0.5 },
    trim: { color: 0x300a30, emissive: 0xff4df0, emissiveIntensity: 2.2, roughness: 0.3 },
    wood: { color: 0x1a1424, roughness: 0.5 },
    stone: { color: 0x2a2438, roughness: 0.35, metalness: 0.2 },
    accent: { color: 0x300a20, emissive: 0xff4d6d, emissiveIntensity: 1.8, roughness: 0.3 },
    drum: { color: 0x1c1030, metalness: 0.4, roughness: 0.25 },
    crop: { color: 0xa0ff6a, emissive: 0x2a6010, emissiveIntensity: 0.4, roughness: 0.6 },
    deck: { color: 0x1c1530, roughness: 0.3, metalness: 0.2 },
    glow: { color: 0x301030, emissive: 0xff7ae0, emissiveIntensity: 1.6 },
    ring: { color: 0x7c6cff, emissive: 0x7c6cff, emissiveIntensity: 2 },
  },
];
const GLOW_PARTS = ['glow'];

const SHARED = {
  dark: { color: 0x141220, roughness: 0.55 },
  soil: { color: 0x5d4230, roughness: 1 },
};

const place = (m, x, y, z) => { m.position.set(x, y, z); return m; };

export class BuildKit {
  constructor() {
    this.age = 1;
    this.night = 0;
    this._geo = new Map();
    this.mats = AGE_SPEC.map((spec) => {
      const set = {};
      for (const [part, def] of Object.entries(spec)) {
        set[part] = Array.isArray(def) ? def.map((d) => this._mat(d)) : this._mat(def);
      }
      return set;
    });
    this.shared = {};
    for (const [k, def] of Object.entries(SHARED)) this.shared[k] = this._mat(def);
    // the EQ tower's six cubes, one hue each (Neon only, so no age sets)
    this.eqMats = Array.from({ length: 6 }, (_, i) => this._mat({
      color: 0x141220, emissive: new THREE.Color().setHSL(0.62 + i * 0.06, 0.9, 0.5), emissiveIntensity: 1.6, roughness: 0.4,
    }));
    for (const set of this.mats) for (const p of GLOW_PARTS) set[p].userData.baseI = set[p].emissiveIntensity;
  }

  _mat(def) {
    const m = new THREE.MeshStandardMaterial(def);
    m.userData.kit = true;
    return m;
  }

  /** A shared geometry, made once per round. */
  geo(key, make) {
    let g = this._geo.get(key);
    if (!g) {
      g = make();
      g.userData.kit = true;
      this._geo.set(key, g);
    }
    return g;
  }

  mat(age, part, variant = 0) {
    if (SHARED[part]) return this.shared[part];
    const set = this.mats[Math.max(0, Math.min(3, age - 1))];
    const m = set[part] ?? this.shared.dark;
    return Array.isArray(m) ? m[variant % m.length] : m;
  }

  _part(geoKey, make, part, { cast = true, receive = false, variant = 0, ageMin = 1, ageMax = 4 } = {}) {
    const mesh = new THREE.Mesh(this.geo(geoKey, make), this.mat(this.age, part, variant));
    mesh.userData.part = part;
    mesh.userData.variant = variant;
    if (ageMin > 1) mesh.userData.ageMin = ageMin;
    if (ageMax < 4) mesh.userData.ageMax = ageMax;
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    return mesh;
  }

  /** Windows and lamps glow brighter at night (k 0..1). */
  setNight(k) {
    if (Math.abs(k - this.night) < 0.01) return;
    this.night = k;
    for (const set of this.mats) {
      for (const p of GLOW_PARTS) set[p].emissiveIntensity = set[p].userData.baseI * (1 + 1.4 * k);
    }
  }

  /**
   * Build the model of `kind` for `age`. `ground(lx, lz)` gives the ground's
   * height relative to the building's base at a LOCAL point (farms follow the
   * slope with it); ghosts pass none. Returns { group, refs }.
   */
  model(kind, age, { ground = null, ghost = false } = {}) {
    this.age = age;
    const g = new THREE.Group();
    const refs = {};
    const P = (key, make, part, o) => { const m = this._part(key, make, part, o); g.add(m); return m; };
    switch (kind) {
      case 'hut': {
        // rotated by PI/7 so a flat face (with the door) looks down +z
        P('hut.tent', () => new THREE.ConeGeometry(1.7, 2.3, 7).rotateY(Math.PI / 7).translate(0, 1.15, 0), 'hide', { receive: true });
        // a lashing band round the tent, and the poles through the smoke hole
        P('hut.band', () => new THREE.CylinderGeometry(1.0, 1.12, 0.18, 7, 1, true).rotateY(Math.PI / 7).translate(0, 0.9, 0), 'trim', { cast: false });
        P('hut.poles', () => {
          const parts = [];
          for (let i = 0; i < 3; i++) {
            const c = new THREE.CylinderGeometry(0.045, 0.05, 1.0, 5);
            c.rotateZ(0.35);
            c.rotateY((i / 3) * Math.PI * 2);
            c.translate(0, 2.4, 0);
            parts.push(c);
          }
          return mergeGeos(parts);
        }, 'wood', { cast: false });
        P('hut.door', () => new THREE.BoxGeometry(0.54, 0.72, 0.05).rotateX(-0.64).translate(0, 0.42, 1.29), 'dark', { cast: false });
        break;
      }
      case 'totem': {
        P('totem.pole', () => new THREE.CylinderGeometry(0.28, 0.34, 2.6, 8).translate(0, 1.3, 0), 'wood');
        P('totem.face', () => new THREE.BoxGeometry(0.7, 0.5, 0.42).translate(0, 2.2, 0), 'accent', { cast: false });
        P('totem.wings', () => new THREE.BoxGeometry(1.3, 0.14, 0.16).translate(0, 1.72, 0), 'trim', { cast: false });
        // Bronze and up: a gong hangs on the pole
        P('totem.gong', () => new THREE.CylinderGeometry(0.4, 0.4, 0.06, 20).rotateX(Math.PI / 2).translate(0, 1.15, 0.4),
          'trim', { cast: false, ageMin: 2 });
        break;
      }
      case 'house': {
        const variant = Math.floor(rand(3));
        P('house.box', () => new THREE.BoxGeometry(3.4, 2.4, 3).translate(0, 1.2, 0), 'wall', { receive: true });
        P('house.roof', () => new THREE.ConeGeometry(2.9, 1.7, 4).rotateY(Math.PI / 4).translate(0, 3.2, 0), 'roof', { variant });
        P('house.eave', () => new THREE.BoxGeometry(3.52, 0.16, 3.12).translate(0, 2.36, 0), 'trim', { cast: false });
        P('house.windows', () => mergeGeos([
          new THREE.BoxGeometry(0.62, 0.62, 0.08).translate(-0.95, 1.45, 1.52),
          new THREE.BoxGeometry(0.62, 0.62, 0.08).translate(0.95, 1.45, 1.52),
          new THREE.BoxGeometry(0.62, 0.62, 0.08).translate(0, 1.45, -1.52),
          new THREE.BoxGeometry(0.08, 0.62, 0.62).translate(1.72, 1.45, 0),
          new THREE.BoxGeometry(0.08, 0.62, 0.62).translate(-1.72, 1.45, 0),
        ]), 'glow', { cast: false });
        P('house.door', () => new THREE.BoxGeometry(0.72, 1.3, 0.08).translate(0, 0.65, 1.53), 'trim', { cast: false });
        // Stone and Bronze: a chimney. Electric and Neon: an antenna and a street lamp
        P('house.chimney', () => new THREE.BoxGeometry(0.42, 1.1, 0.42).translate(0.9, 3.55, -0.55), 'stone', { ageMax: 2 });
        P('house.antenna', () => mergeGeos([
          new THREE.CylinderGeometry(0.035, 0.035, 1.5, 5).translate(-0.8, 4.2, 0),
          new THREE.CylinderGeometry(0.28, 0.02, 0.1, 10).rotateX(0.5).translate(-0.8, 4.55, 0.1),
        ]), 'trim', { cast: false, ageMin: 3 });
        P('house.lampPole', () => new THREE.CylinderGeometry(0.05, 0.07, 2.6, 6).translate(2.25, 1.3, 1.95), 'dark', { cast: false, ageMin: 3 });
        P('house.lamp', () => new THREE.SphereGeometry(0.2, 10, 8).translate(2.25, 2.7, 1.95), 'glow', { cast: false, ageMin: 3 });
        break;
      }
      case 'farm': {
        const gy = ground ?? (() => 0);
        const soilGeo = new THREE.RingGeometry(0.05, 3.4, 28, 4);
        soilGeo.rotateX(-Math.PI / 2);
        conform(soilGeo, gy, 0.06);
        const soil = new THREE.Mesh(soilGeo, this.shared.soil);
        soil.userData.part = 'soil';
        soil.receiveShadow = true;
        soil.userData.own = true;          // shaped to this farm's slope
        g.add(soil);
        const crops = [];
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * Math.PI * 2, r = rand(0.8, 2.4);
          const x = Math.cos(a) * r, z = Math.sin(a) * r;
          crops.push(new THREE.ConeGeometry(0.2, 0.6, 6).translate(x, gy(x, z) + 0.32, z));
        }
        const cm = new THREE.Mesh(mergeGeos(crops), this.mat(age, 'crop'));
        cm.userData.part = 'crop';
        cm.userData.own = true;
        cm.castShadow = true;
        g.add(cm);
        // Bronze and up: a fence
        const posts = [];
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          const x = Math.cos(a) * 3.2, z = Math.sin(a) * 3.2;
          posts.push(new THREE.CylinderGeometry(0.06, 0.07, 0.8, 5).translate(x, gy(x, z) + 0.36, z));
        }
        const fence = new THREE.Mesh(mergeGeos(posts), this.mat(age, 'wood'));
        fence.userData.part = 'wood';
        fence.userData.ageMin = 2;
        fence.userData.own = true;
        fence.castShadow = true;
        g.add(fence);
        break;
      }
      case 'drum': {
        P('drum.base', () => new THREE.CylinderGeometry(2.2, 2.4, 0.3, 18).translate(0, 0.15, 0), 'wood', { receive: true });
        const three = (make) => mergeGeos([0, 1, 2].map((i) => {
          const a = (i / 3) * Math.PI * 2;
          return make().translate(Math.cos(a) * 1.3, 0, Math.sin(a) * 1.3);
        }));
        P('drum.shells', () => three(() => new THREE.CylinderGeometry(0.5, 0.42, 0.8, 12).translate(0, 0.7, 0)), 'drum');
        P('drum.heads', () => three(() => new THREE.CylinderGeometry(0.51, 0.51, 0.04, 12).translate(0, 1.11, 0)), 'hide', { cast: false });
        refs.ring = P('drum.ring', () => new THREE.TorusGeometry(2.35, 0.06, 8, 36).rotateX(Math.PI / 2).translate(0, 0.34, 0), 'ring', { cast: false });
        break;
      }
      case 'speaker': {
        P('speaker.pole', () => new THREE.CylinderGeometry(0.12, 0.16, 3.2, 8).translate(0, 1.6, 0), 'dark');
        P('speaker.box', () => new THREE.BoxGeometry(1.1, 1.4, 0.9).translate(0, 3.4, 0), 'dark');
        // woofer + tweeter: the part that pulses
        refs.ring = P('speaker.cones', () => mergeGeos([
          new THREE.CylinderGeometry(0.34, 0.34, 0.08, 16).rotateX(Math.PI / 2).translate(0, 3.2, 0.48),
          new THREE.CylinderGeometry(0.17, 0.17, 0.08, 12).rotateX(Math.PI / 2).translate(0, 3.8, 0.48),
        ]), 'ring', { cast: false });
        break;
      }
      case 'stage': {
        P('stage.deck', () => new THREE.CylinderGeometry(3, 3.4, 0.5, 22).translate(0, 0.25, 0), 'deck', { receive: true });
        refs.ring = P('stage.ring', () => new THREE.TorusGeometry(3.05, 0.08, 8, 40).rotateX(Math.PI / 2).translate(0, 0.52, 0), 'ring', { cast: false });
        P('stage.truss', () => mergeGeos([
          new THREE.CylinderGeometry(0.08, 0.08, 4.4, 6).translate(-2.7, 2.4, -1.6),
          new THREE.CylinderGeometry(0.08, 0.08, 4.4, 6).translate(2.7, 2.4, -1.6),
          new THREE.BoxGeometry(5.6, 0.16, 0.16).translate(0, 4.55, -1.6),
        ]), 'dark');
        if (!ghost) {
          refs.cones = [];
          for (const side of [-1, 1]) {
            const cone = makeLightCone(side < 0 ? 0xff4d6d : 0x4dd8ff, 0.0, 1.6, 7);
            cone.position.set(side * 1.6, 4, 0);
            cone.userData.own = true;
            cone.userData.noShadow = true;
            g.add(cone);
            refs.cones.push(cone);
          }
        }
        break;
      }
      case 'eqtower': {
        refs.eq = [];
        for (let i = 0; i < 6; i++) {
          const cube = new THREE.Mesh(this.geo(`eq.${i}`, () => new THREE.BoxGeometry(0.9 - i * 0.08, 0.7, 0.9 - i * 0.08)), this.eqMats[i]);
          cube.position.y = 0.4 + i * 0.78;
          cube.castShadow = true;
          g.add(cube);
          refs.eq.push(cube);
        }
        break;
      }
      case 'temple': {
        // three stacked stone tiers, four corner pillars in the age's trim, a
        // disc that glows in the running rite's branch colour, and a ring that
        // fills as the rite progresses
        P('temple.tiers', () => mergeGeos([5.2, 4.0, 2.8].map((w, i) => new THREE.BoxGeometry(w, 0.8, w).translate(0, 0.4 + i * 0.8, 0))),
          'stone', { receive: true });
        P('temple.pillars', () => mergeGeos([[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz]) =>
          new THREE.CylinderGeometry(0.16, 0.2, 2.0, 8).translate(sx * 2.85, 1.0, sz * 2.85))), 'trim');
        if (ghost) break;
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 0.12, 32),
          new THREE.MeshStandardMaterial({ color: 0x1c1530, emissive: 0xffd76e, emissiveIntensity: 0.6, roughness: 0.3 }));
        disc.position.y = 2.95;
        disc.castShadow = true;
        disc.userData.own = true;
        const ringMat = new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, side: THREE.DoubleSide,
          uniforms: { uProgress: { value: 0 }, uColor: { value: new THREE.Color(0xffd76e) } },
          vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
          fragmentShader: /* glsl */`
            uniform float uProgress; uniform vec3 uColor; varying vec2 vP;
            void main(){
              float a = atan(vP.x, vP.y) / 6.2831853 + 0.5;       // 0..1 round the ring
              float on = step(a, uProgress);
              gl_FragColor = vec4(mix(uColor * 0.15, uColor * 1.6, on), 0.35 + 0.6 * on);
            }`,
        });
        const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 1.9, 48), ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 2.42;
        ring.userData.noShadow = true;
        ring.userData.own = true;
        g.add(disc, ring);
        Object.assign(refs, { disc, templeRing: ring, ringMat });
        break;
      }
      case 'monument': {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3, 0.8, 8),
          new THREE.MeshStandardMaterial({ color: 0x1c1530, roughness: 0.3, metalness: 0.2 }));
        base.position.y = 0.4;
        base.castShadow = base.receiveShadow = true;
        g.add(base);
        if (ghost) {
          g.add(place(new THREE.Mesh(new THREE.OctahedronGeometry(1.7, 0)), 0, 3, 0));
          break;
        }
        const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(1.7, 0),
          new THREE.MeshStandardMaterial({ color: 0xff4d6d, emissive: 0xff4d6d, emissiveIntensity: 2.6, roughness: 0.2 }));
        crystal.position.y = 3;
        crystal.castShadow = true;
        const halo = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.08, 10, 48),
          new THREE.MeshStandardMaterial({ color: 0xffd76e, emissive: 0xffd76e, emissiveIntensity: 2.4 }));
        halo.rotation.x = Math.PI / 2;
        halo.position.y = 3;
        for (const m of [base, crystal, halo]) m.userData.own = true;
        g.add(crystal, halo);
        Object.assign(refs, { crystal, halo });
        break;
      }
    }
    this.restyle(g, age, { swap: false });
    return { group: g, refs };
  }

  /**
   * The stone plinth under a building on a slope: `depth` units from the
   * base down past the lowest ground point. Returns null when the ground is
   * flat enough to go without.
   */
  plinth(kind, depth) {
    const spec = PLINTH[kind];
    if (!spec || depth < 0.12) return null;
    const [shape, a, b] = spec;
    const geo = shape === 'cyl'
      ? this.geo('plinth.cyl', () => new THREE.CylinderGeometry(1, 1.06, 1, 16).translate(0, -0.5, 0))
      : this.geo('plinth.box', () => new THREE.BoxGeometry(1, 1, 1).translate(0, -0.5, 0));
    const m = new THREE.Mesh(geo, this.mat(this.age, 'stone'));
    m.userData.part = 'stone';
    m.userData.plinth = true;
    m.scale.set(a, depth, shape === 'cyl' ? a : b);
    m.position.y = 0.02;
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }

  /** Swap every part to `age`'s material and show that age's add-ons. */
  restyle(group, age, { swap = true } = {}) {
    group.traverse((o) => {
      if (!o.isMesh) return;
      const ud = o.userData;
      if (swap && ud.part && !ud.ghost) o.material = this.mat(age, ud.part, ud.variant ?? 0);
      if (ud.ageMin || ud.ageMax) o.visible = age >= (ud.ageMin ?? 1) && age <= (ud.ageMax ?? 4);
    });
  }

  /** Free a single building's own (not shared) resources, e.g. after a collapse. */
  disposeOwn(group) {
    group.traverse((o) => {
      if (!o.isMesh || !o.userData.own) return;
      if (!o.geometry.userData.kit) o.geometry.dispose();
      for (const m of [o.material].flat()) if (!m.userData?.kit) m.dispose();
    });
  }

  dispose() {
    for (const g of this._geo.values()) g.dispose();
    this._geo.clear();
    for (const set of this.mats) for (const m of Object.values(set).flat()) m.dispose();
    for (const m of Object.values(this.shared)) m.dispose();
    for (const m of this.eqMats) m.dispose();
  }
}

/** Lift every vertex of a flat (rotated) geometry onto the ground: y = gy(x, z) + lift. */
export function conform(geo, gy, lift = 0.05) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, gy(p.getX(i), p.getZ(i)) + lift);
  p.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Merge geometries (position, normal, optional color) into one indexed
 * geometry: one draw call for what used to be several meshes. Inputs are
 * disposed. Geometries without colour get white.
 */
export function mergeGeos(list) {
  let nv = 0, ni = 0;
  const hasColor = list.some((g) => g.attributes.color);
  for (const g of list) {
    if (!g.attributes.normal) g.computeVertexNormals();
    nv += g.attributes.position.count;
    ni += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3);
  const col = hasColor ? new Float32Array(nv * 3).fill(1) : null;
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let vo = 0, io = 0;
  for (const g of list) {
    const p = g.attributes.position, n = g.attributes.normal, c = g.attributes.color;
    for (let i = 0; i < p.count; i++) {
      pos[(vo + i) * 3] = p.getX(i); pos[(vo + i) * 3 + 1] = p.getY(i); pos[(vo + i) * 3 + 2] = p.getZ(i);
      nor[(vo + i) * 3] = n.getX(i); nor[(vo + i) * 3 + 1] = n.getY(i); nor[(vo + i) * 3 + 2] = n.getZ(i);
      if (c) { col[(vo + i) * 3] = c.getX(i); col[(vo + i) * 3 + 1] = c.getY(i); col[(vo + i) * 3 + 2] = c.getZ(i); }
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx[io++] = g.index.getX(i) + vo;
    else for (let i = 0; i < p.count; i++) idx[io++] = i + vo;
    vo += p.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  return out;
}
