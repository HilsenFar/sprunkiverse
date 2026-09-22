// ============================================================
//  MENU STAGE — the live backdrop behind the mode cards
//  A slice of the cast on a dark satin floor under three aimed
//  light cones. Hovering or focusing a card previews that mode's
//  mood. Not one of the five modes: main.js drives it only while
//  the menu is up, and it owns no input beyond pointer parallax.
// ============================================================
import * as THREE from 'three';
import { IS_TOUCH, damp, rand } from '../core/utils.js';
import { CHAR_BY_ID, JASON_SPEC, createSprunki } from '../characters.js';
import { loadSpriteManifest, createSpriteRig } from '../sprites3d.js';

// Left to right; JASON stands in the middle. Phones get the short line: the
// cards cover most of their screen, so every extra figure is paid for unseen.
const LINEUP = IS_TOUCH
  ? ['thump', 'chime', null, 'nova', 'echo']
  : ['wobb', 'thump', 'chime', null, 'nova', 'voxo', 'echo'];
const ARC_R = 6;          // the row bows toward the camera like a stage apron
const ARC_STEP = 1.6;     // spacing along the arc

const BPM = 112;          // the classic session tempo; previews dance to it silently
const IDLE_NOD = 45;      // s without input before a member flickers to its horror costume
const NOD_LEN = 0.3;

// One look per card. Everything eases toward the active look (damped, so a
// fast sweep across the cards never stacks transitions).
const LOOKS = {
  // the title: the three signal colours of the design system
  menu:  { fog: 0x0a0812, fogD: 0.045, sky: 0x2b2146, ground: 0x07060c, hemi: 0.5, key: 0xffeedd, keyI: 1.0,
           beams: [0xb44dff, 0xf5c451, 0x19e0ff], beamI: 1.0, bubbles: 0 },
  // warm daylight
  world: { fog: 0x1b2638, fogD: 0.032, sky: 0x8fb8ff, ground: 0x2a2014, hemi: 1.1, key: 0xffd49a, keyI: 1.5,
           beams: [0xffc873, 0xfff1d6, 0xffb35c], beamI: 0.65, bubbles: 0 },
  // gold rays from above
  god:   { fog: 0x170f05, fogD: 0.04, sky: 0x5a4020, ground: 0x0a0704, hemi: 0.6, key: 0xffe2a0, keyI: 1.0,
           beams: [0xf5c451, 0xffe08a, 0xf5c451], beamI: 1.45, bubbles: 0 },
  // teal water, bubbles
  aqua:  { fog: 0x03242a, fogD: 0.06, sky: 0x1e8a96, ground: 0x02090c, hemi: 0.8, key: 0x9ff4ff, keyI: 0.7,
           beams: [0x00e6c8, 0x5bd0f0, 0x00e6c8], beamI: 0.9, bubbles: 1 },
  // plum stage spots
  mixer: { fog: 0x100618, fogD: 0.045, sky: 0x3a1a5a, ground: 0x07040c, hemi: 0.5, key: 0xf3e0ff, keyI: 0.9,
           beams: [0xb44dff, 0xff2bd6, 0xb44dff], beamI: 1.3, bubbles: 0 },
  // your band (cyan) against THE STATIC (red)
  wars:  { fog: 0x0c0a10, fogD: 0.045, sky: 0x2a1c2e, ground: 0x07060a, hemi: 0.45, key: 0xffe6e0, keyI: 0.8,
           beams: [0xff2b4e, 0xe8ecf2, 0x19e0ff], beamI: 1.3, bubbles: 0 },
};

// Aimed light cones: a lamp above and behind the row, a spot on the floor in
// front of it. The visible cone is a cheap additive shell; the SpotLight does
// the actual lighting.
const LAMPS = [
  { from: [-5.2, 8.2, -3.0], to: [-2.6, 0, 1.2] },
  { from: [0, 9.2, -4.2], to: [0, 0, 0.9] },
  { from: [5.2, 8.2, -3.0], to: [2.6, 0, 1.2] },
];
const LAMP_I = 95;        // candela at beamI 1
const KEY_I = 260;

const BEAM_VS = /* glsl */`
  varying float vAlong;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vAlong = uv.y;                                  // 1 at the lamp, 0 on the floor
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;
// Every term is clamped and no pow() sees a negative base: interpolation puts
// vAlong a hair below 0 on the floor ring, and one NaN pixel in the scene
// buffer is enough for the bloom blur to smear it into a black screen.
const BEAM_FS = /* glsl */`
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlong;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec3 n = vN * inversesqrt(max(dot(vN, vN), 1e-8));
    vec3 v = vV * inversesqrt(max(dot(vV, vV), 1e-8));
    float ndv = clamp(abs(dot(n, v)), 0.0, 1.0);
    float edge = ndv * ndv;                         // soft silhouette
    float a = clamp(vAlong, 0.0, 1.0);
    float fall = a * sqrt(a);                       // dense at the lamp
    gl_FragColor = vec4(uColor, clamp(uOpacity * edge * fall, 0.0, 1.0));
  }
`;

export class MenuStage {
  constructor(ctx) {
    this.ctx = ctx;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.1, 80);
    this.active = false;
    this.figures = [];
    this._built = false;
    this._look = LOOKS.menu;
    this._previewing = false;
    this._t = 0;
    this._idle = 0;
    this._nod = null;             // { fig, t } while a member shows its horror costume
    this._brown = 1;              // lamp dimmer during the nod
    this._px = 0; this._py = 0;   // pointer, -1..1
    this._cx = 0; this._cy = 0;   // eased parallax
    this._onMove = (e) => {
      this._px = (e.clientX / innerWidth) * 2 - 1;
      this._py = (e.clientY / innerHeight) * 2 - 1;
      this._idle = 0;
    };
    this._onInput = () => { this._idle = 0; };
  }

  /** Builds the set and starts loading the cast. Idempotent; safe during boot. */
  prepare() {
    if (this._built) return;
    this._built = true;
    const s = this.scene;
    const L = this._look;
    s.environment = this.ctx.engine.envTex;
    s.environmentIntensity = 0.25;
    s.background = new THREE.Color(L.fog);
    s.fog = new THREE.FogExp2(L.fog, L.fogD);

    this.hemi = new THREE.HemisphereLight(L.sky, L.ground, L.hemi);
    s.add(this.hemi);

    // key light from the audience. Phones render the menu without shadows.
    this.key = new THREE.SpotLight(L.key, KEY_I * L.keyI, 40, 0.62, 0.75, 1.8);
    this.key.position.set(0, 9, 11);
    this.key.target.position.set(0, 0.8, 0.6);
    if (!IS_TOUCH) {
      this.key.castShadow = true;
      this.key.shadow.mapSize.set(1024, 1024);
      this.key.shadow.bias = -0.0004;
      this.key.shadow.camera.near = 4;
      this.key.shadow.camera.far = 30;
    }
    s.add(this.key, this.key.target);

    // dark satin floor: the lamps pool on it, the IBL gives it a soft sheen
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(18, 64),
      new THREE.MeshStandardMaterial({ color: 0x100c18, roughness: 0.35, metalness: 0.25 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);

    // a faint lit line marks the apron just in front of the row. The row is an
    // arc around (0, 0, ARC_R); the ring shares that centre, a little tighter.
    // Flat on the floor, ring angle θ lands at (cos θ, 0, -sin θ), so the row's
    // arc angle a maps to θ = π/2 - a.
    const apron = new THREE.Mesh(
      new THREE.RingGeometry(ARC_R - 0.95, ARC_R - 0.87, 96, 1, Math.PI / 2 - 0.95, 1.9),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0xb44dff).multiplyScalar(1.6), transparent: true, opacity: 0.35 }));
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(0, 0.01, ARC_R);
    s.add(apron);
    this.apron = apron;

    this.lamps = LAMPS.map((d, i) => this._makeLamp(d, L.beams[i]));
    this._makeBubbles();

    this._loadCast();
  }

  _makeLamp({ from, to }, color) {
    const s = this.scene;
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const light = new THREE.SpotLight(color, LAMP_I, 30, 0.3, 0.55, 1.6);
    light.position.copy(a);
    light.target.position.copy(b);
    s.add(light, light.target);

    const len = a.distanceTo(b);
    const geo = new THREE.ConeGeometry(Math.tan(0.3) * len * 0.9, len, 28, 1, true);
    geo.translate(0, -len / 2, 0);   // apex at the lamp
    const mat = new THREE.ShaderMaterial({
      vertexShader: BEAM_VS,
      fragmentShader: BEAM_FS,
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 0.16 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const cone = new THREE.Mesh(geo, mat);
    cone.position.copy(a);
    cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), b.clone().sub(a).normalize());
    cone.renderOrder = 2;
    s.add(cone);
    return { light, cone, color: light.color, beam: mat.uniforms.uColor.value };
  }

  _makeBubbles() {
    const n = IS_TOUCH ? 36 : 70;
    const pos = new Float32Array(n * 3);
    this._bubbleV = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = rand(-6, 6);
      pos[i * 3 + 1] = rand(0, 7);
      pos[i * 3 + 2] = rand(-2, 5);
      this._bubbleV[i] = rand(0.4, 1.1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.bubbles = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0xbffcff, size: 0.07, transparent: true, opacity: 0,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.bubbles.visible = false;
    this.scene.add(this.bubbles);
  }

  /** Slot k (0-based) on the arc, JASON's slot slightly forward. */
  _slot(k) {
    const off = k - (LINEUP.length - 1) / 2;
    const a = (off * ARC_STEP) / ARC_R;
    return new THREE.Vector3(Math.sin(a) * ARC_R, 0, (1 - Math.cos(a)) * ARC_R + (off === 0 ? 0.45 : 0));
  }

  async _loadCast() {
    // JASON first: he is procedural, so he is there the moment the menu opens
    this._place(createSprunki({ ...JASON_SPEC }, { scale: 1.05 }), LINEUP.indexOf(null), false);

    let files = {};
    try { files = await loadSpriteManifest(); } catch { /* procedural cast */ }
    // one member also loads its horror costumes up front, for the idle nod
    // (built lazily they could miss its 0.3 s)
    const ids = LINEUP.filter(Boolean);
    const haunted = ids[Math.floor(Math.random() * ids.length)];
    // the performing pair only where a pointer can hover a card to see it
    const everyday = IS_TOUCH ? ['idle'] : ['idle', 'anim', 'anim2'];
    // one at a time: each costume is parsed and extruded on the main thread,
    // so the cast walks on over a few frames instead of stalling one
    for (const [k, id] of LINEUP.entries()) {
      if (!id) continue;
      const spec = CHAR_BY_ID[id];
      const f = files?.[id];
      const keys = id === haunted ? [...everyday, 'horrorIdle', 'horror', 'horror2'] : everyday;
      let rig;
      try {
        rig = f?.idle ? await createSpriteRig(spec, f, { keys }) : createSprunki(spec);
      } catch {
        rig = createSprunki(spec);
      }
      this._place(rig, k, rig.isSprite && id === haunted && !!f?.horror);
    }
  }

  _place(rig, k, haunted) {
    const g = rig.group;
    g.position.copy(this._slot(k));
    if (rig.isSprite) rig.cameraRef = this.camera;   // cutouts turn to the camera themselves
    else g.lookAt(0, 0, 14);
    // the key light's shadows (desktop only); strokes and glow shells opt out
    // with userData.noShadow, and frames that attach later copy the idle's flag
    if (!IS_TOUCH) g.traverse((o) => { if (o.isMesh && !o.userData.noShadow) o.castShadow = true; });
    g.scale.setScalar(0.001);
    this.scene.add(g);
    this.figures.push({ rig, k, haunted, grow: 0, phase: Math.random() });
  }

  /** Card hover / focus: that mode's look, or the title look for null. */
  preview(name) {
    this._look = LOOKS[name] ?? LOOKS.menu;
    this._previewing = !!LOOKS[name] && name !== 'menu';
    this._idle = 0;
  }

  enter() {
    this.prepare();
    this.active = true;
    const { engine } = this.ctx;
    // no flashes on the menu: the engine's pooled flash lights stay out of it
    engine.setScene(this.scene, this.camera, { fx: false });
    engine.bloomExtra = 0;
    const g = engine.grade.uniforms;
    g.uVignette.value = 1.15;
    g.uLift.value = 0;
    g.uContrast.value = 1.05;
    this._still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this._idle = 0;
    this.preview(null);
    addEventListener('pointermove', this._onMove);
    addEventListener('pointerdown', this._onInput);
    addEventListener('keydown', this._onInput);
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    removeEventListener('pointermove', this._onMove);
    removeEventListener('pointerdown', this._onInput);
    removeEventListener('keydown', this._onInput);
    this._endNod();
    this.ctx.engine.releaseShadowMaps(this.scene);   // back on the next menu frame
  }

  _endNod() {
    if (!this._nod) return;
    this._nod.fig.rig.setPhaseLook?.(1);
    this._nod = null;
    this._brown = 1;
  }

  update(dt) {
    if (!this.active) return;
    this._t += dt;
    const t = this._t;
    const L = this._look;
    const k = 1 - Math.exp(-5 * dt);   // ~0.6 s to settle on a new look

    // ---- look ----
    this.scene.fog.color.lerp(_c.set(L.fog), k);
    this.scene.background.copy(this.scene.fog.color);
    this.scene.fog.density = damp(this.scene.fog.density, L.fogD, 5, dt);
    this.hemi.color.lerp(_c.set(L.sky), k);
    this.hemi.groundColor.lerp(_c.set(L.ground), k);
    this.hemi.intensity = damp(this.hemi.intensity, L.hemi, 5, dt);
    this.key.color.lerp(_c.set(L.key), k);
    this.key.intensity = damp(this.key.intensity, KEY_I * L.keyI, 5, dt);
    for (let i = 0; i < this.lamps.length; i++) {
      const lamp = this.lamps[i];
      lamp.color.lerp(_c.set(L.beams[i]), k);
      lamp.beam.copy(lamp.color);
      const breathe = this._still ? 1 : 0.9 + 0.1 * Math.sin(t * 0.7 + i * 2.1);
      lamp.light.intensity = damp(lamp.light.intensity, LAMP_I * L.beamI * this._brown, 5, dt);
      lamp.cone.material.uniforms.uOpacity.value = 0.16 * breathe * (lamp.light.intensity / LAMP_I);
    }
    this.apron.material.color.copy(this.lamps[0].color).multiplyScalar(1.6);

    // ---- bubbles (SEA-SPRUNKIES preview) ----
    const bm = this.bubbles.material;
    bm.opacity = damp(bm.opacity, L.bubbles * 0.8, 4, dt);
    this.bubbles.visible = bm.opacity > 0.01;
    if (this.bubbles.visible) {
      const p = this.bubbles.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        let y = p.getY(i) + this._bubbleV[i] * dt;
        if (y > 7) y = 0;
        p.setY(i, y);
        p.setX(i, p.getX(i) + Math.sin(t * 2 + i) * 0.002);
      }
      p.needsUpdate = true;
    }

    // ---- cast ----
    const beat = t * (BPM / 60);
    for (const f of this.figures) {
      f.grow = Math.min(1, f.grow + dt * 2.2);
      const s = f.grow < 1 ? 1 - Math.pow(1 - f.grow, 3) : 1;
      f.rig.group.scale.setScalar(Math.max(0.001, s));
      f.rig.update(dt, this._previewing
        ? { anim: 'dance', beat: beat + f.phase * 0.5, energy: 0.6 }
        : { anim: 'idle' });
    }

    // ---- the idle nod: something is wrong with one of them ----
    if (this._nod) {
      this._nod.t -= dt;
      if (this._nod.t <= 0) this._endNod();
    } else if (!this._still) {
      this._idle += dt;
      if (this._idle > IDLE_NOD) {
        this._idle = 0;
        const fig = this.figures.find((f) => f.haunted);
        if (fig) {
          fig.rig.setPhaseLook(3);
          this._nod = { fig, t: NOD_LEN };
          this._brown = 0.25;
          for (const lamp of this.lamps) lamp.light.intensity *= 0.25;   // a brownout, not a fade
        }
      }
    }

    // ---- camera: a slow dolly plus pointer parallax ----
    // It aims below the row's middle, which puts the cast in the upper-middle
    // of the frame: the band between the logo and a bottom row of cards.
    const still = this._still;
    this._cx = damp(this._cx, still ? 0 : this._px, 2.5, dt);
    this._cy = damp(this._cy, still ? 0 : this._py, 2.5, dt);
    const dolly = still ? 0 : Math.sin((t / 24) * Math.PI * 2) * 0.6;
    this.camera.position.set(dolly + this._cx * 0.3, 2.0 - this._cy * 0.15, 12.5);
    this.camera.lookAt(dolly * 0.4, 0.55, 1);
  }
}

const _c = new THREE.Color();
