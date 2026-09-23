// ============================================================
//  SEA-SPRUNKIES — a living aquarium. You watch. That's it.
//  Sunlit water with caustics and god rays, a kelp forest, coral,
//  a flocking school of Sprunkis and baby fish, bubble columns, a
//  day/night cycle with a bioluminescent night, and a life of its
//  own: feeding time, eggs that hatch, a jam circle now and then.
//  The only thing you can do is look around (drag, pinch, wheel or
//  the right stick); the camera drifts back on its own.
// ============================================================
import * as THREE from 'three';
import { clamp, lerp, rand, damp, DriftField } from '../core/utils.js';
import { CHARACTERS, CHARACTERS_EXTRA, CHAR_BY_ID, createSeaSprunki, disposeRig } from '../characters.js';
import { loadSpriteManifest, createSpriteRig } from '../sprites3d.js';
import { SURF_Y, makeCausticTexture, Caustics, WaterDome, WaterSurface, LightShafts, GlassOverlay } from './aquarium/water.js';
import { buildSeabed, sandSpot } from './aquarium/seabed.js';
import { Bubbles } from './aquarium/bubbles.js';
import { stepSprunkis, BabySchool, TANK } from './aquarium/school.js';
import { Food, Eggs } from './aquarium/life.js';

const SCHOOL = 14;               // the curated school
const MAX_FISH = SCHOOL + 6;     // hatchlings on top
const SINGERS = new Set(['drift', 'voxo']);         // MR. TREE and WENDA: the ambience is theirs
const JAMMERS = ['chime', 'mara'];                  // SKY and PINKI carry the jam's two layers
const ROSTER = [...CHARACTERS, ...CHARACTERS_EXTRA];

// 240 s day: day 110 · dusk 15 · night 100 · dawn 15
const CYCLE = 240;
const smooth01 = (x) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
const smooth = (a, b, x) => smooth01((x - a) / (b - a));
function nightAt(c) {
  c = ((c % CYCLE) + CYCLE) % CYCLE;
  if (c < 110) return 0;
  if (c < 125) return smooth01((c - 110) / 15);
  if (c < 225) return 1;
  return 1 - smooth01((c - 225) / 15);
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// the look at noon and at midnight; update() blends between them
const LOOK = {
  day: {
    deep: 0x0f4a70, fog: 0x2e92bc, surf: 0x8fe4f7, sky: 0xeefaff, sunGlint: 0xfff3d6,
    // the water has already eaten most of the red: the light is cyan
    sun: 0xa6e8ff, sunI: 1.75, hemiSky: 0x7fd0ee, hemiGnd: 0x184a5e, hemi: 0.9,
    fill: 0xbfe8ff, fillI: 0.5, env: 0.5, fogD: 0.0125, caus: 0.6, rays: 0.12,
    chest: 30, plank: 0x9fd8ff, plankOp: 0.22, plankSize: 0.05, tube: 0, kelp: 0.1, fish: 0,
    bubble: 0xcff3ff, rim: 0x9fe8ff, rimK: 0.45, bloom: 0,
  },
  night: {
    deep: 0x010409, fog: 0x031527, surf: 0x0a2640, sky: 0x1d2f52, sunGlint: 0x8fa8ff,
    sun: 0x8fa8ff, sunI: 0.16, hemiSky: 0x21406e, hemiGnd: 0x02070e, hemi: 0.2,
    fill: 0x7f9fff, fillI: 0.2, env: 0.08, fogD: 0.017, caus: 0.35, rays: 0.012,
    chest: 70, plank: 0x5affd8, plankOp: 0.85, plankSize: 0.09, tube: 3, kelp: 0, fish: 0.5,
    bubble: 0x7fffe8, rim: 0x5affd8, rimK: 0.7, bloom: 0.12,
  },
};
const COLOR_KEYS = ['deep', 'fog', 'surf', 'sky', 'sunGlint', 'sun', 'hemiSky', 'hemiGnd', 'fill', 'plank', 'bubble', 'rim'];

const SUN_DIR = new THREE.Vector3(0.25, 1, 0.2).normalize();

const _camPos = new THREE.Vector3(), _look = new THREE.Vector3(), _close = new THREE.Vector3();
const _tmp = new THREE.Vector3(), _mouth = new THREE.Vector3(), _hatch = new THREE.Vector3();

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class AquariumMode {
  constructor(ctx) {
    this.ctx = ctx;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.1, 400);
    this.fish = [];
    this._preds = [];
    this._built = false;
    this._visits = 0;
    this._gen = 0;
    this.clock = 0;
    this.camAngle = 0;
    this.yawOff = 0; this.hOff = 0; this.rOff = 0;
    this._lastInput = -1e9;
    this._pts = new Map();
    this._pinch = null;
    this.jam = null;
    this.shot = null;
    this._sight = { a: this.camera.position, b: new THREE.Vector3(), f: null };
  }

  get pauseHint() { return 'RESTART: morning light, a fresh school, the first view.'; }

  // ---------------- build ----------------

  _build() {
    const { engine } = this.ctx;
    const s = this.scene;

    // the look tables become colours once (THREE.Color converts sRGB hex to linear)
    this._look = {};
    for (const k of ['day', 'night']) {
      const src = LOOK[k], dst = (this._look[k] = { ...src });
      for (const c of COLOR_KEYS) dst[c] = new THREE.Color(src[c]);
    }

    s.fog = new THREE.FogExp2(LOOK.day.fog, LOOK.day.fogD);
    s.background = s.fog.color;           // the dome paints over it; this is the fallback
    // blue reflections instead of the studio's lit room
    s.environment = engine.makeSkyEnvironment({
      top: 0x9fe3f7, horizon: 0x2a86b0, ground: 0x0a3050,
      sunDir: SUN_DIR, sunColor: 0xfff4dc, sunIntensity: 4, sunSize: 0.25, sharpness: 0.5,
    });
    s.environmentIntensity = LOOK.day.env;

    this.hemi = new THREE.HemisphereLight(LOOK.day.hemiSky, LOOK.day.hemiGnd, LOOK.day.hemi);
    s.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(LOOK.day.sun, LOOK.day.sunI);
    sun.position.copy(SUN_DIR).multiplyScalar(45);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);            // authored at HIGH; the engine scales it per tier
    const sc = sun.shadow.camera;
    sc.left = -40; sc.right = 40; sc.top = 40; sc.bottom = -40; sc.near = 5; sc.far = 100;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    s.add(sun, sun.target);
    // a soft key from the viewer's side, so the cutouts' faces read under a top light
    this.fill = new THREE.DirectionalLight(LOOK.day.fill, LOOK.day.fillI);
    s.add(this.fill, this.fill.target);
    // the jam circle's warm glow (always present, dark until a jam: no recompile)
    this.jamLight = new THREE.PointLight(0xff9ad8, 0, 18, 1.6);
    s.add(this.jamLight);

    const caus = this.caustics = new Caustics(makeCausticTexture());
    caus.setSun(SUN_DIR);
    this.dome = new WaterDome(s);
    this.dome.uniforms.uFog.value = s.fog.color;
    this.surface = new WaterSurface(s, caus.tex, s.fog);
    this.surface.uniforms.uSunDir.value.copy(SUN_DIR);
    this.rays = new LightShafts(s, { max: 9 });
    this.rays.setSun(SUN_DIR);
    this.glass = new GlassOverlay(s);

    this.seabed = buildSeabed(s, caus);
    this.chestLight = this.seabed.chestLight;

    this.bubbles = new Bubbles(s, s.fog, { max: 220 });
    this.bubbles.uniforms.uLight.value.copy(SUN_DIR);
    const [chestVent, ...stones] = this.seabed.emitters;
    this.bubbleSources = this.seabed.emitters;
    for (const p of stones) this.bubbles.addEmitter(p, 2.6, [0.05, 0.11]);
    this.bubbles.addEmitter(chestVent, 0.5, [0.08, 0.16]);

    // marine snow sinks; the fine bubbles rise (built at the ULTRA count,
    // trimmed per tier with the draw range)
    this.plankton = new DriftField(s, {
      count: 1050, box: { x: 100, y: 36, z: 70 }, center: new THREE.Vector3(0, 2, 0),
      size: 0.05, color: LOOK.day.plank, opacity: LOOK.day.plankOp, rise: -0.12, wobble: 0.6,
    });
    this.micro = new DriftField(s, {
      count: 360, box: { x: 80, y: 34, z: 56 }, center: new THREE.Vector3(0, 2, 0),
      size: 0.11, color: 0xcff3ff, opacity: 0.3, rise: 1.6, wobble: 0.7, shape: 'ring',
    });

    this.baby = new BabySchool(s, { max: 160 });
    this.food = new Food(s, { count: 80 });
    this.eggs = new Eggs(s);

    this._built = true;
  }

  // ---------------- lifecycle ----------------

  enter() {
    if (!this._built) this._build();
    const { engine, audio } = this.ctx;
    engine.setScene(this.scene, this.camera);
    engine.grade.uniforms.uVignette.value = 1.1;
    document.getElementById('hud-aqua').classList.remove('hidden');
    this.ambient = audio.playLoopRaw('drift', 0.18);
    this.voxo = audio.playLoopRaw('voxo', 0.06);
    this._unQuality = engine.onQuality((t) => this._applyTier(t));
    this._applyTier(engine.tier);
    this._bindInput();
    // the first visit opens at mid-morning; later ones anywhere in the day
    this._reset(this._visits++ === 0 ? 20 : rand(CYCLE));
  }

  exit() {
    const { engine } = this.ctx;
    document.getElementById('hud-aqua').classList.add('hidden');
    this._say('');
    this.ambient?.stop();
    this.voxo?.stop();
    this.ambient = this.voxo = null;
    this._endJam(0.4);
    this._unbindInput();
    this._unQuality?.();
    this._unQuality = null;
    this._gen++;
    this._clearSchool();
    this.eggs.clear();
    this.food.clear();
    this.bubbles.clear();
    engine.bloomExtra = 0;
  }

  /** Pause panel RESTART: morning light, a fresh school, the first view.
   *  Flakes, eggs and hatchlings go; there is nothing else to reset. */
  restart() {
    this._reset(20);
  }

  _reset(cycleAt) {
    this._gen++;
    this._endJam(0.6);
    this._clearSchool();
    this.eggs.clear();
    this.food.clear();
    this.bubbles.clear();
    this.clock = 0;
    this.cycle = cycleAt;
    this.camAngle = 0;
    this.yawOff = this.hOff = this.rOff = 0;
    this._lastInput = -1e9;
    this.shot = null;
    this._bubbleT = rand(1.5, 5);
    this._feedT = rand(25, 45);        // the first events come sooner, so a short visit sees some life
    this._jamT = rand(50, 80);
    this._shotT = rand(18, 30);
    this._layT = rand(40, 90);
    this._say('');

    // curated: the two singers and the jam's two voices always swim; the
    // rest is dealt from the whole cast without repeats
    const must = [...SINGERS, ...JAMMERS];
    const deck = shuffled(ROSTER.filter((c) => !must.includes(c.id)));
    const specs = [...must.map((id) => CHAR_BY_ID[id]), ...deck.slice(0, SCHOOL - must.length)];
    for (const spec of specs) {
      this._spawn(spec, _tmp.set(rand(-TANK.x, TANK.x) * 0.7, rand(-TANK.y, TANK.y) * 0.6, rand(-TANK.z, TANK.z) * 0.7), rand(1, 1.4));
    }
    this.baby.scatter();
    this.eggs.lay(sandSpot(rand), deck[SCHOOL] ?? ROSTER[0], rand(70, 130));
    this.eggs.lay(sandSpot(rand), deck[SCHOOL + 1] ?? ROSTER[1], rand(150, 240));
    this._applyCycle(nightAt(this.cycle));
  }

  // ---------------- the school ----------------

  _spawn(spec, pos, scale, { hatchling = false } = {}) {
    const rig = createSeaSprunki({ ...spec, id: `sea-${spec.id}` }, { scale });
    rig.group.rotation.order = 'YXZ';
    rig.group.position.copy(pos);
    const dir = new THREE.Vector3(rand(-1, 1), rand(-0.2, 0.2), rand(-1, 1)).normalize();
    const f = {
      rig, spec, id: spec.id, scale, grow: hatchling ? 0 : 1,
      dir, speed: rand(2, 3.5), baseSpeed: rand(2.2, 4.2), seed: rand(100),
      yaw: Math.atan2(dir.x, dir.z), turn: 0, lastBeat: -1, jamSlot: 0,
      sings: SINGERS.has(spec.id),
    };
    if (hatchling) rig.group.scale.setScalar(scale * 0.45);
    this._shadowFlags(rig);
    this.scene.add(rig.group);
    this.fish.push(f);
    this._upgrade(f);
    return f;
  }

  _shadowFlags(rig) {
    rig.group.traverse((o) => { if (o.isMesh && !o.userData.noShadow) o.castShadow = true; });
  }

  // swap the placeholder for the original cutout as soon as it is built
  _upgrade(f) {
    const gen = this._gen;
    loadSpriteManifest().then((man) => {
      const files = man?.[f.id];
      if (!files?.idle || gen !== this._gen) return null;
      return createSpriteRig({ id: f.id }, files, { keys: ['idle', 'anim', 'anim2'] }).then((rig) => {
        if (gen !== this._gen || !this.fish.includes(f)) { disposeRig(rig); return; }
        const old = f.rig;
        rig.group.rotation.order = 'YXZ';
        rig.group.position.copy(old.group.position);
        rig.group.rotation.copy(old.group.rotation);
        rig.group.scale.copy(old.group.scale);
        rig.cameraRef = this.camera;
        const L = this._cur;
        if (L) rig.setRim(L.rim, L.rimK);
        this._shadowFlags(rig);
        this.scene.add(rig.group);
        old.group.removeFromParent();
        disposeRig(old);
        f.rig = rig;
      });
    }).catch(() => {});
  }

  _clearSchool() {
    for (const f of this.fish) {
      f.rig.group.removeFromParent();
      disposeRig(f.rig);
    }
    this.fish.length = 0;
    this.shot = null;
  }

  // ---------------- quality ----------------

  _applyTier(tier) {
    const lvl = tier.name === 'medium' ? 0 : tier.name === 'ultra' ? 2 : 1;
    this.bubbles.setCap([80, 160, 220][lvl]);
    this.baby.setCount([50, 120, 160][lvl]);
    this.baby.mesh.castShadow = !!tier.npcShadows;
    this.rays.setCount([4, 7, 9][lvl]);
    this.plankton.points.geometry.setDrawRange(0, Math.round(700 * tier.particles));
    this.micro.points.geometry.setDrawRange(0, Math.round(240 * tier.particles));
    this.caustics.setRGB(lvl > 0);
    this.glass.mesh.visible = lvl > 0;          // a full-screen blend: not on phones
  }

  // ---------------- input: look around, nothing else ----------------

  _bindInput() {
    const span = () => {
      const [a, b] = [...this._pts.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    this._onDown = (e) => {
      if (e.target?.id !== 'stage') return;
      this._pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this._pts.size === 2) this._pinch = { span: span(), r: this.rOff };
      this._touch();
    };
    this._onMove = (e) => {
      const pt = this._pts.get(e.pointerId);
      if (!pt) return;
      const dx = e.clientX - pt.x, dy = e.clientY - pt.y;
      pt.x = e.clientX; pt.y = e.clientY;
      if (this._pinch && this._pts.size >= 2) {
        const sp = span();
        if (sp > 20) this.rOff = clamp(this._pinch.r + (this._pinch.span / sp - 1) * 30, -12, 16);
      } else if (this._pts.size === 1) {
        this.yawOff -= dx * 0.005;
        this.hOff = clamp(this.hOff + dy * 0.03, -8, 11);
      }
      this._touch();
    };
    this._onUp = (e) => {
      this._pts.delete(e.pointerId);
      if (this._pts.size < 2) this._pinch = null;
    };
    this._onWheel = (e) => {
      if (e.target?.id !== 'stage') return;
      this.rOff = clamp(this.rOff + e.deltaY * 0.02, -12, 16);
      this._touch();
    };
    this._onBlur = () => { this._pts.clear(); this._pinch = null; };
    addEventListener('pointerdown', this._onDown);
    addEventListener('pointermove', this._onMove);
    addEventListener('pointerup', this._onUp);
    addEventListener('pointercancel', this._onUp);
    addEventListener('wheel', this._onWheel, { passive: true });
    addEventListener('blur', this._onBlur);
  }

  _unbindInput() {
    if (!this._onDown) return;
    removeEventListener('pointerdown', this._onDown);
    removeEventListener('pointermove', this._onMove);
    removeEventListener('pointerup', this._onUp);
    removeEventListener('pointercancel', this._onUp);
    removeEventListener('wheel', this._onWheel);
    removeEventListener('blur', this._onBlur);
    this._onDown = null;
    this._onBlur();
  }

  _touch() {
    this._lastInput = this.clock;
    if (this.shot) this.shot.t = Math.max(this.shot.t, this.shot.dur - 1.2);   // let the close-up go
  }

  // ---------------- the event line ----------------

  _say(text, secs = 6) {
    const el = document.getElementById('aqua-event');
    if (!el) return;
    clearTimeout(this._sayT);
    if (!text) { el.classList.remove('show'); return; }
    el.textContent = text;
    el.classList.add('show');
    this._sayT = setTimeout(() => el.classList.remove('show'), secs * 1000);
  }

  // ---------------- life events ----------------

  _startJam() {
    const pool = this.fish.filter((f) => f.grow >= 1);
    if (pool.length < 4) return;
    const members = [];
    for (const id of JAMMERS) {
      const f = pool.find((x) => x.id === id && !members.includes(x));
      if (f) members.push(f);
    }
    for (const f of shuffled(pool)) {
      if (members.length >= 4) break;
      if (!members.includes(f)) members.push(f);
    }
    members.forEach((f, i) => { f.jamSlot = i; });
    const center = new THREE.Vector3(rand(-10, 10), rand(-3, 4), rand(-7, 7));
    const audio = this.ctx.audio;
    const bells = audio.playLoopRaw('chime', 0.0001);
    this.jam = { center, members: new Set(members), t: 0, dur: 18, bells, voice: null, fades: [] };
    this._fadeIn(bells, 0.1, 2);
    this.jamLight.position.copy(center);
    const names = members.map((f) => f.spec.name).join(', ');
    this._say(`A jam circle: ${names}`, 7);
    // the camera drifts over to watch
    if (this._canShoot()) this.shot = { center, t: 0, dur: 9, dist: 16, lift: 3 };
  }

  // playLoopRaw holds a new handle at 0.0001 from 30 ms ahead, and the
  // handle's setGain ramps from the node's current value, which is still the
  // GainNode default 1.0 until that start event has played. A setGain in the
  // same tick would open the layer at full level and fade it DOWN, so the
  // slow fade-in waits (in audio time) until the start event is behind us.
  _fadeIn(h, v, ramp) {
    const ac = this.ctx.audio.ctx;
    if (h && ac && this.jam) this.jam.fades.push({ h, v, ramp, at: ac.currentTime + 0.06 });
  }

  _endJam(fade = 2.5) {
    const j = this.jam;
    if (!j) return;
    j.bells?.stop(fade);
    j.voice?.stop(fade);
    this.jam = null;
  }

  _startFeeding() {
    this.food.start(rand(-10, 10), rand(-6, 6));
    this._say('Feeding time', 5);
  }

  _hatch(egg) {
    if (this.fish.length >= MAX_FISH) return;
    _hatch.copy(egg.mesh.position);
    _hatch.y += 0.6;
    const f = this._spawn(egg.spec, _hatch, rand(0.95, 1.2), { hatchling: true });
    f.dir.set(rand(-0.3, 0.3), 1, rand(-0.3, 0.3)).normalize();
    this.bubbles.emit(_hatch, 10, 0.05, 0.12, 0.5);
    this.ctx.audio.sfx('pop');
    this._say(`An egg hatched: welcome, little ${egg.spec.name}`, 6);
    if (this._canShoot()) this.shot = { f, t: 0, dur: 7, dist: 7, lift: 1 };
  }

  _idle() { return this.clock - this._lastInput > 6; }

  // an automatic close-up: only while nobody is looking around, one at a time
  _canShoot() { return this._idle() && !this.shot; }

  // ---------------- per frame ----------------

  update(dt) {
    if (!this._built) return;
    const { engine, audio } = this.ctx;
    this.clock += dt;
    const t = this.clock;
    this.cycle += dt;
    const night = nightAt(this.cycle);
    this._applyCycle(night);

    // the right stick (or the left) looks around too
    const pad = this.ctx.pad;
    if (pad?.connected) {
      const ax = pad.axis(2) || pad.axis(0), ay = pad.axis(3) || pad.axis(1);
      if (ax || ay) {
        this.yawOff -= ax * dt * 1.4;
        this.hOff = clamp(this.hOff + ay * dt * 8, -8, 11);
        this._touch();
      }
    }
    this._updateCamera(dt, t);

    // ---- events ----
    this._feedT -= dt;
    if (this._feedT <= 0) { this._feedT = rand(60, 120); this._startFeeding(); }
    if (this.jam) {
      const j = this.jam;
      j.t += dt;
      if (!j.voiceIn && j.t >= 4) {
        j.voiceIn = true;
        j.voice = audio.playLoopRaw('mara', 0.0001);
        this._fadeIn(j.voice, 0.08, 2);
      }
      if (j.fades.length && audio.ctx) {
        const now = audio.ctx.currentTime;
        for (let i = j.fades.length - 1; i >= 0; i--) {
          const f = j.fades[i];
          if (now < f.at) continue;
          f.h.setGain(f.v, f.ramp);
          j.fades.splice(i, 1);
        }
      }
      this.jamLight.intensity = damp(this.jamLight.intensity, 40 * (1 - smooth(j.dur - 2.5, j.dur, j.t)), 2, dt);
      if (j.t >= j.dur) this._endJam(2.5);
    } else {
      this.jamLight.intensity = damp(this.jamLight.intensity, 0, 2, dt);
      this._jamT -= dt;
      if (this._jamT <= 0) { this._jamT = rand(80, 140); this._startJam(); }
    }
    this._shotT -= dt;
    if (this._shotT <= 0) {
      this._shotT = rand(40, 60);
      if (this._canShoot() && this.fish.length) {
        const f = this.fish[Math.floor(rand(this.fish.length))];
        this.shot = { f, t: 0, dur: 6, dist: 8, lift: 0.8 };
        this._say(f.spec.name, 4);
      }
    }
    for (const egg of this.eggs.update(dt, t, night)) this._hatch(egg);
    this._layT -= dt;
    if (this._layT <= 0) {
      this._layT = rand(40, 90);
      if (this.eggs.list.length < 2 && this.fish.length + this.eggs.list.length < MAX_FISH) {
        this.eggs.lay(sandSpot(rand), ROSTER[Math.floor(rand(ROSTER.length))], rand(120, 240));
      }
    }

    // ---- swimmers ----
    const beat = audio.heardBeatPos;
    const jam = this.jam;
    stepSprunkis(this.fish, dt, {
      t, beat, camPos: this.camera.position, jam, food: this.food,
      sightLine: this.shot && this.shot.t > 0.5 ? this._sight : null,
      onEat: (i) => { this.food.eat(i); },
      onBeat: (f) => this._puff(f, jam?.members.has(f) ? 0.3 : 0.55),
    });
    const preds = this._preds;
    preds.length = this.fish.length;
    for (let i = 0; i < this.fish.length; i++) preds[i] = this.fish[i].rig.group.position;
    this.baby.update(dt, t, preds, this.food, (i) => this.food.eat(i));
    if (jam && Math.floor(beat) !== this._jamBeat) {
      this._jamBeat = Math.floor(beat);
      engine.pulse(0.12);
    }

    // ---- water ----
    this.food.update(dt, t);
    this.bubbles.update(dt);
    this.plankton.update(dt);
    this.micro.update(dt);
    this.seabed.uniforms.uT.value = t;
    this.caustics.uniforms.uCausT.value = t;
    this.surface.update(t, this.camera);
    this.dome.update(this.camera);
    this.rays.update(t);
    this.glass.update(this.camAngle + this.yawOff, this.camera.aspect);

    // the bubble blip now has a source you can see
    this._bubbleT -= dt;
    if (this._bubbleT <= 0) {
      this._bubbleT = rand(1.5, 5);
      audio.sfx('bubble');
      const src = this.bubbleSources[Math.floor(rand(this.bubbleSources.length))];
      this.bubbles.emit(src, 6, 0.12, 0.2, 0.2);
    }
  }

  _puff(f, p) {
    if (Math.random() > p) return;
    const g = f.rig.group;
    const h = (f.rig.isSprite ? 2.3 * 0.62 : 0.9) * g.scale.y;
    _mouth.copy(g.position);
    _mouth.y += h;
    _tmp.subVectors(this.camera.position, g.position).setY(0).normalize();
    _mouth.addScaledVector(_tmp, 0.35 * g.scale.x);
    this.bubbles.emit(_mouth, 1 + (Math.random() < 0.4 ? 1 : 0), 0.04, 0.08, 0.08);
  }

  _updateCamera(dt, t) {
    if (this._idle()) {
      this.yawOff = damp(wrapAngle(this.yawOff), 0, 0.8, dt);
      this.hOff = damp(this.hOff, 0, 0.8, dt);
      this.rOff = damp(this.rOff, 0, 0.8, dt);
    }
    this.camAngle += dt * 0.045;
    const ang = this.camAngle + this.yawOff;
    const r = clamp(38 + Math.sin(t * 0.11) * 8 + this.rOff, 28, 56);
    _camPos.set(Math.sin(ang) * r, clamp(Math.sin(t * 0.07) * 6 + 2 + this.hOff, -7, 14), Math.cos(ang) * r);
    _look.set(0, Math.sin(t * 0.05) * 3, 0);

    // the close-up: glide in on one Sprunki (or the jam), then back out
    const s = this.shot;
    if (s) {
      if (s.f && !this.fish.includes(s.f)) this.shot = null;
      else {
        s.t += dt;
        const w = smooth(0, 1.8, s.t) * (1 - smooth(s.dur - 1.8, s.dur, s.t));
        if (s.f) {
          const g = s.f.rig.group;
          _close.copy(g.position);
          _close.y += s.f.rig.isSprite ? 1.15 * g.scale.y : 0;
        } else {
          _close.copy(s.center);
        }
        this._sight.b.copy(_close);
        this._sight.f = s.f ?? null;
        _look.lerp(_close, w);
        _tmp.subVectors(_camPos, _close).setY(0);
        if (_tmp.lengthSq() < 1e-4) _tmp.set(0, 0, 1);
        _tmp.normalize();
        _close.addScaledVector(_tmp, s.dist);
        _close.y = clamp(_close.y + s.lift, -10, SURF_Y - 3);
        _camPos.lerp(_close, w);
        if (s.t >= s.dur) this.shot = null;
      }
    }
    this.camera.position.copy(_camPos);
    this.camera.lookAt(_look);
    this.fill.position.copy(_camPos).add(_tmp.set(0, 8, 0));
  }

  _applyCycle(n) {
    const D = this._look.day, N = this._look.night;
    const L = (this._cur ??= { ...D, ...Object.fromEntries(COLOR_KEYS.map((k) => [k, new THREE.Color()])) });
    for (const k of COLOR_KEYS) L[k].lerpColors(D[k], N[k], n);
    for (const k in LOOK.day) if (!COLOR_KEYS.includes(k)) L[k] = lerp(D[k], N[k], n);

    const s = this.scene;
    s.fog.color.copy(L.fog);
    s.fog.density = L.fogD;
    s.environmentIntensity = L.env;
    this.dome.uniforms.uDeep.value.copy(L.deep);
    this.dome.uniforms.uSurf.value.copy(L.surf);
    const su = this.surface.uniforms;
    su.uSurf.value.copy(L.surf);
    su.uSky.value.copy(L.sky);
    su.uSun.value.copy(L.sunGlint).multiplyScalar(lerp(1.6, 0.5, n));
    this.hemi.color.copy(L.hemiSky);
    this.hemi.groundColor.copy(L.hemiGnd);
    this.hemi.intensity = L.hemi;
    this.sun.color.copy(L.sun);
    this.sun.intensity = L.sunI;
    this.fill.color.copy(L.fill);
    this.fill.intensity = L.fillI;
    this.chestLight.intensity = L.chest;
    this.caustics.uniforms.uCausK.value = L.caus;
    this.rays.uniforms.uK.value = L.rays;
    this.seabed.uniforms.uTubeGlow.value = L.tube;
    this.seabed.uniforms.uKelpGlow.value = L.kelp;
    this.baby.uniforms.uFishGlow.value = L.fish;
    this.bubbles.uniforms.uColor.value.copy(L.bubble);
    this.glass.uniforms.uK.value = lerp(1, 0.25, n);
    const pm = this.plankton.points.material;
    pm.color.copy(L.plank);
    pm.opacity = L.plankOp;
    pm.size = L.plankSize * 1.69;          // DriftField's soft-sprite size factor
    for (const f of this.fish) if (f.rig.isSprite) f.rig.setRim(L.rim, L.rimK);
    this.ctx.engine.bloomExtra = L.bloom;
  }
}
