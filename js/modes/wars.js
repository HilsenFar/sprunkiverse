// ============================================================
//  SPRUNKI WARS — a real-time strategy game that fuses the two RTS
//  reference games from G:\RTS-Projekt:
//
//   • Age of Empires II  → a DATA-DRIVEN economy and army: workers
//     gather, buildings train, counters and techs are tables. Every
//     record lives in wars/data.js ("everything that can be data, IS data").
//   • Red Alert 3        → faction war against a live AI, plus missions
//     composed from reusable rule modules (wars/rules.js, the RA3
//     "libraries"): SKIRMISH, STATIC STORM wave survival, a 3-gig campaign.
//
//  The Sprunki twist: your army are the classic characters; the enemy
//  faction THE STATIC are the same characters run through the rig's
//  'corrupt' tint. Gather ♪ BEATS, build a band, tear down their stage.
//
//  Graphics (wars/gfx.js): the units are the ORIGINAL Sprunki cutouts
//  (THE STATIC in their horror costumes) on an LED stage deck inside a
//  festival venue. Markers, bars, particles and ground decals are
//  instanced or pooled, so the draw-call count barely moves with the army.
//  Seams: _buildEnvironment() (sky, lights, floor, venue), _applyMood(horror),
//  _makeUnitRig(), _makeBuildingVisual(), _makeBar(), _fx() (every particle
//  burst), _flashUnit(), _fireProjectile() / _updateProjectiles() and
//  _buildMarkers() (rally flag, ghost, gates, projectile looks).
// ============================================================
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp, damp, rand, IS_TOUCH, makeLightCone, aimLightCone } from '../core/utils.js';
import { CHAR_BY_ID, makeCustomSpec, disposeRig } from '../characters.js';
import { loadSpriteManifest, prewarmSprites, createSpriteRig } from '../sprites3d.js';
import {
  PLAYER, ENEMY, BOUND_X, BOUND_Z, UNIT_CAP, BUILD_MIN_Z, MINE_RATE, NODE_AMOUNT, NODE_CROWD,
  FACTION, UNITS, TRAINABLE, BUILDINGS, TECHS, TECH_ORDER, BASE_MODS, DIFFICULTY, DIFF_ORDER,
  LAYOUTS, SCENARIOS, SCEN_ORDER, counterMul, unitTip, buildingTip, keyName,
} from './wars/data.js';
import { makeRules } from './wars/rules.js';
import { Minimap } from './wars/minimap.js';
import { FogOfWar } from './wars/fog.js';
import {
  UnitVisual, Markers, Sparks, Decals, Arena, makeGroundMaterial, makeOuterFloorGeometry,
  buildingGeo, buildingMats, nodeGeo,
} from './wars/gfx.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const GROUND_SIZE = 230;
// Home views, ~52 deg down, centred on your base so the Main Stage and the
// studio sit clear of the minimap and the dock (fixed-px panels, checked by
// projection at 1024x768 to 2560x1440, and on phones at 844x390, 667x375,
// 390x844 and 360x740 in either orientation). Desktop at 86 u shows a
// THUMPER ~33 px tall at 900 px.
const HOME = IS_TOUCH
  ? { target: [0, 0, 72], offset: [0, 47, 37], min: 20, max: 170 }
  : { target: [0, 0, 62], offset: [0, 69, 52], min: 26, max: 200 };
const HOME_D = Math.hypot(...HOME.offset);

// Cutout height per unit (u). The sim's radii stay the balance numbers;
// only the figures grow, so a unit reads at RTS distance.
const UNIT_H = { roadie: 2.5, thumper: 3.1, wobbler: 2.8, chorister: 2.8, diva: 3.0, boss: 6.2 };
const TILT = 0.32;              // cutouts lean back toward the RTS camera (rad)
const CORPSE_T = 0.6;           // s a fallen unit takes to go
const WRECK_T = 1.4;            // s a building takes to collapse
const DMG_POOL = 24;            // floating damage numbers alive at once
const WARS_CHARS = ['tunner', 'thump', 'wobb', 'chime', 'voxo', 'owakcx'];
const TEAM_RIM = { player: [0x35e0ff, 0.55], enemy: [0xff4d6d, 0.75] };

const TAP_PX = 8;            // a pointer that moved further is a drag, not a click or tap
const LONG_PRESS_MS = 450;   // touch: hold still this long to clear the selection
const DOUBLE_MS = 320;       // double click / tap on a unit, double press of a group key
const PICK_PX = IS_TOUCH ? 34 : 20;   // screen-space pick radius when the ray misses the figure
const ALERT_GAP = 6;         // s between two "under attack" alerts
const FORMATION = 2.4;       // spacing of a group move's arrival spots
const NODE_R = 1.6;          // a beat node's footprint for steering and placement
const HIT_FLASH = 0.12;      // s a hit keeps a bar (and a unit) white
const WAVE_BOUNTY = (n) => 30 + 10 * n;

const SIDES = [PLAYER, ENEMY];
const OUTLINE_PX = 40;         // MED: figures shorter than this on screen draw no outline strokes
const SPARK_K = 0.45;          // world size per opts.size unit of a spark at the home view

// Particle bursts, built once so a hit allocates nothing. size is a world
// size at the home view (see _fx).
const sideFx = (make) => ({ [PLAYER]: make(FACTION[PLAYER].color), [ENEMY]: make(FACTION[ENEMY].color) });
const FX = {
  hit: sideFx((c) => ({ count: 8, colors: [c, 0xffffff], speed: 3.5, life: 0.35, size: 0.9 })),
  death: sideFx((c) => ({ count: 26, colors: [c, 0xffffff], speed: 6, life: 0.9, gravity: -9, size: 1.4 })),
  bossDeath: sideFx((c) => ({ count: 80, colors: [c, 0xffffff], speed: 10, life: 0.9, gravity: -9, size: 2.4 })),
  heal: { count: 10, colors: [0x9dffce, 0xffffff], speed: 3, life: 0.6, gravity: 2, size: 0.8 },
};
// a shot colour's bursts: the DIVA shell's blast, a bolt's impact, the shell's trail
const _projFx = new Map();
function projFx(color) {
  let f = _projFx.get(color);
  if (!f) {
    f = {
      // mostly the shot's colour: a white-heavy blast summed (additive) and
      // bloomed into a white cloud over the fight
      blast: { count: 22, colors: [color, color, 0xffffff], speed: 8, life: 0.7, size: 1.2 },
      impact: { count: 5, colors: [color], speed: 3, life: 0.3, size: 0.7 },
      trail: { count: 1, colors: [color], speed: 0.6, life: 0.35, gravity: 0, up: 0, size: 0.6 },
    };
    _projFx.set(color, f);
  }
  return f;
}

const UNIT_BY_KEY = Object.fromEntries(TRAINABLE.map((k) => [UNITS[k].key, k]));
const BUILD_BY_KEY = Object.fromEntries(Object.entries(BUILDINGS).filter(([, d]) => d.key).map(([k, d]) => [d.key, k]));
const PAN_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
// a role's typical unit, so the AI can weigh armour when it counter-picks
const ROLE_KEY = { worker: 'roadie', melee: 'thumper', ranged: 'wobbler', healer: 'chorister', artillery: 'diva' };

const freshStats = () => ({ trained: 0, trainedBy: {}, lost: 0, razed: 0, mined: 0, peak: 0, kills: 0 });

export class WarsMode {
  constructor(ctx) {
    this.ctx = ctx;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 1400);
    this.camera.position.set(HOME.target[0] + HOME.offset[0], HOME.target[1] + HOME.offset[1], HOME.target[2] + HOME.offset[2]);
    this.camera.userData.baseFov = 48;

    this.entities = new THREE.Group();   // all unit + building groups (raycast target)
    this.scene.add(this.entities);
    this._corpses = [];                  // fallen units playing their 0.6 s exit
    this._wrecks = [];                   // buildings collapsing
    this._dmg = [];                      // live floating damage numbers
    this._rs = { anim: 'idle', speed: 0, beat: 0 };   // reused rig state

    this.units = [];
    this.buildings = [];
    this.nodes = [];
    this.projectiles = [];
    this.selected = new Set();
    this.selBuilding = null;             // one of your buildings, for its rally point
    this.groups = [[], [], [], [], []];  // control groups 1-5

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.keys = new Set();

    this.prefs = { scenario: 'skirmish', difficulty: 'normal' };
    this.phase = 'idle';   // idle (never dealt) | setup (card open, sim frozen) | play | over
    this.over = null;      // the winning faction once the match is decided
    this.aMove = false;    // the sticky A-MOVE chip
    this.hype = 1;
    this.pop = { [PLAYER]: 0, [ENEMY]: 0 };
    this._restore = null;  // a saved match waiting for the first enter()

    this._built = false;
    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this._ndcTmp = new THREE.Vector2();
    this._scr = new THREE.Vector3();   // _toScreen's own: it runs inside _damage, mid-sim
    this._statT = 0; this._mapT = 0; this._mapDt = 0; this._fogT = 0; this._fogDt = 0;
    this._bandT = 0; this._peakT = 0; this._reapT = 0; this._hintT = 0;
    this._clockBeat = 0;
    this._beat = 0;
    this._simFrame = 0;
    this._nextId = 1;
    this._projFree = [];
    this._fogSrc = [];
  }

  // ============================================================
  //  BUILD — static world (once)
  // ============================================================
  _build() {
    this._buildEnvironment();
    this._buildMarkers();
    this.fow = new FogOfWar({ bx: BOUND_X, bz: BOUND_Z, cell: 4 });
    this.fow.attach(this.scene, this.ground, GROUND_SIZE);
    this.groundU.uFogTex.value = this.fow.tex;
    this.groundU.uFogG.value.set(this.fow.gx, this.fow.gz);
    this.markers = new Markers(this.scene, 256);
    this.sparks = new Sparks(this.scene, 4096);
    this.decals = new Decals(this.scene, 64);
    this._buildDamageLayer();
    this._warmSprites();
    this._offQuality ??= this.ctx.engine.onQuality?.((t) => this._onTier(t));
    this._onTier(this.ctx.engine.tier);
    this._built = true;
  }

  /** The cutouts: THE STATIC's horror costumes warm at idle time (the boot
   *  already warmed every everyday frame). Until one idle frame per unit
   *  character is built, new units get the procedural stand-in. */
  _warmSprites() {
    this._manP = loadSpriteManifest().catch(() => null);
    this._manP.then((man) => {
      if (!man) return null;
      const sub = {};
      for (const id of WARS_CHARS) if (man[id]?.idle) sub[id] = man[id];
      prewarmSprites(sub, ['horrorIdle', 'horror', 'horror2']);
      return Promise.all(Object.keys(sub).map((id) => createSpriteRig(CHAR_BY_ID[id] ?? makeCustomSpec(id, id, 'beat', 0), sub[id], { keys: ['idle'] })
        .then((r) => disposeRig(r)))).then(() => true);
    }).then((ok) => { this._spritesReady = !!ok; }).catch(() => {});
  }

  /** Everything the quality tier scales: rig shadows (HIGH+; MED uses the
   *  blob shadows), particle counts, the crowd and beams, flash lights. */
  _onTier(tier) {
    if (!tier) return;
    this._tier = tier;
    const shadows = !!tier.npcShadows;
    for (const u of this.units) if (u.alive) u.rig.setShadows?.(shadows);
    this.markers?.setBlobOpacity(shadows ? 0.34 : 0.55);
    if (this.sparks) this.sparks.mult = tier.particles ?? 1;
    this.arena?.setTier(tier);
    this._stageCones(tier);
    const e = this.ctx.engine;
    const fx = tier.name !== 'medium';
    if (e.activeScene === this.scene && fx !== this._fxOn) e.setScene(this.scene, this.camera, { fx });
    this._fxOn = fx;
  }

  /** GRAPHICS seam: background, fog, lights, the floor and the venue. Must
   *  leave this.ground (a flat GROUND_SIZE square the fog overlay copies),
   *  this.sun and this.hemi behind. */
  _buildEnvironment() {
    const s = this.scene;
    const e = this.ctx.engine;
    // a night-festival sky for reflections on the metal (built here, behind
    // the loading plate: never mid-play)
    this._env = e.makeSkyEnvironment?.({
      top: 0x0b0d22, horizon: 0x4a3068, ground: 0x151020,
      sunDir: [-0.5, 0.55, 0.35], sunColor: 0xffd2a8, sunIntensity: 6, sunSize: 0.08,
    }) ?? e.envTex;
    s.environment = this._env;
    s.environmentIntensity = 0.5;
    s.background = new THREE.Color(0x0a0c1a);
    // no fog over the playfield; it only swallows the venue's far rim
    s.fog = new THREE.Fog(0x0b0e1e, 170, 540);

    // warm key from low over the left: long, readable shadows
    this.sun = new THREE.DirectionalLight(0xffe2c4, 2.0);
    this.sun.position.set(-120, 140, 80);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -135; sc.right = 135; sc.top = 135; sc.bottom = -135; sc.near = 20; sc.far = 420;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    s.add(this.sun);
    this.hemi = new THREE.HemisphereLight(0x8fa0ff, 0x2a2030, 0.75);
    s.add(this.hemi);

    // the field: an LED stage deck (flat, so every foot stands on it)
    this.groundMat = makeGroundMaterial({ bound: [BOUND_X, BOUND_Z], buildZ: BUILD_MIN_Z });
    this.groundU = this.groundMat.userData.u;
    const geo = new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, 1, 1);
    geo.rotateX(-Math.PI / 2);
    this.ground = new THREE.Mesh(geo, this.groundMat);
    this.ground.receiveShadow = true;
    s.add(this.ground);
    const outer = new THREE.Mesh(makeOuterFloorGeometry(GROUND_SIZE), this.groundMat);
    outer.receiveShadow = true;
    s.add(outer);

    this.arena = new Arena(s, { bx: BOUND_X, bz: BOUND_Z, ground: this.groundMat });
  }

  /** GRAPHICS seam: per-match mood. SPRUNKED plays in the horror phase, so
   *  the light and the air turn red. Colours only, so every deal may call it. */
  _applyMood(horror) {
    this.scene.background.set(horror ? 0x14060d : 0x0a0c1a);
    this.scene.fog.color.set(horror ? 0x1a0810 : 0x0b0e1e);
    this.hemi.color.set(horror ? 0xff9fb0 : 0x8fa0ff);
    this.hemi.groundColor.set(horror ? 0x30101a : 0x2a2030);
    this.sun.color.set(horror ? 0xffc8c8 : 0xffe2c4);
    const U = this.groundU;
    U.uDeckMid.value.set(horror ? 0x543a48 : 0x454b66);
    U.uDeckP.value.set(horror ? 0x4c3f53 : 0x385468);
    U.uDeckE.value.set(horror ? 0x5c2d42 : 0x583c52);
    U.uLineMid.value.set(horror ? 0xff2a4a : 0x7a6cff);
    U.uTeamP.value.set(horror ? 0xff9ab0 : 0x35e0ff);
    this.arena.setMood(horror);
  }

  /** The grade for this match. setScene() resets the look, so this runs
   *  after it (enter) and on every deal (a new difficulty may change it). */
  _applyLook() {
    const e = this.ctx.engine;
    const horror = !!this.diff?.horror;
    e.resetLook?.();
    const g = e.grade?.uniforms;
    if (g) {
      g.uVignette.value = horror ? 1.3 : 1.05;
      if (horror) g.uContrast.value = 1.12;
    }
    if (horror) e.setSaturationBase?.(0.9);
    this._applyMood(horror);
  }

  /** GRAPHICS seam: command rings, rally flag, building selection ring,
   *  placement ghost, storm gates and the shared unit ring / projectile looks. */
  _buildMarkers() {
    // command markers (move = cyan ring, attack = red ring)
    this.moveMark = this._ringMark(0x35e0ff);
    this.atkMark = this._ringMark(0xff4d6d);
    this._marks = [this.moveMark, this.atkMark];

    // rally flag of the selected building: a pole and a pennant
    this.rallyFlag = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 3, 6),
      new THREE.MeshBasicMaterial({ color: 0xdfe6ff }));
    pole.position.y = 1.5;
    const pennant = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.8),
      new THREE.MeshBasicMaterial({ color: FACTION[PLAYER].color, side: THREE.DoubleSide }));
    pennant.position.set(0.65, 2.6, 0);
    this.rallyFlag.add(pole, pennant);
    this.rallyFlag.visible = false;
    this.scene.add(this.rallyFlag);

    // selected-building ring (scaled to the footprint)
    this.bSel = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 48),
      new THREE.MeshBasicMaterial({ color: FACTION[PLAYER].color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    this.bSel.rotation.x = -Math.PI / 2;
    this.bSel.visible = false;
    this.scene.add(this.bSel);

    // placement ghost: the footprint plus a ground ring (green fits, red blocked)
    this.ghost = new THREE.Group();
    this.ghostBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: 0x7cffbd, transparent: true, opacity: 0.28, depthWrite: false }));
    this.ghostRing = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 48),
      new THREE.MeshBasicMaterial({ color: 0x7cffbd, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
    this.ghostRing.rotation.x = -Math.PI / 2;
    this.ghostRing.position.y = 0.15;
    this.ghost.add(this.ghostBox, this.ghostRing);
    this.ghost.visible = false;
    this.scene.add(this.ghost);

    // STATIC STORM gates: glowing arches the waves walk out of
    const gateGeo = new THREE.TorusGeometry(5, 0.45, 10, 40, Math.PI);
    const gateMat = new THREE.MeshStandardMaterial({ color: 0xff4d6d, emissive: 0xff2a4a, emissiveIntensity: 2.4, roughness: 0.4 });
    this.gateMeshes = [0, 1, 2].map(() => {
      const m = new THREE.Mesh(gateGeo, gateMat);
      m.visible = false;
      this.scene.add(m);
      return m;
    });

    // projectile looks, shared and pooled: a WOBBLER's shot is a sound-wave
    // ring, a tower's a stretched bolt, a DIVA's a glowing shell on a lob
    const wave = new THREE.TorusGeometry(0.55, 0.1, 6, 22);
    this._projGeo = { wave, bolt: new THREE.SphereGeometry(0.3, 10, 8), shell: new THREE.SphereGeometry(0.5, 12, 10) };
    for (const g of Object.values(this._projGeo)) g.userData.shared = true;
    this._projMat = new Map();
  }

  _ringMark(color) {
    const m = new THREE.Mesh(
      new THREE.TorusGeometry(1.6, 0.16, 8, 32),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 }));
    m.rotation.x = Math.PI / 2;
    m.visible = false;
    m.userData.t = 0;
    this.scene.add(m);
    return m;
  }

  _placeGates(gates) {
    this.gateMeshes.forEach((m, i) => {
      const g = gates?.[i];
      m.visible = !!g;
      if (g) m.position.set(g[0], 0, g[1]);
    });
  }

  // ============================================================
  //  MATCH SETUP — dynamic state (every deal)
  // ============================================================
  _clearMatch() {
    for (const u of this.units) if (u.alive) this._disposeEntity(u);
    for (const b of this.buildings) if (b.alive) this._disposeEntity(b);
    for (const n of this.nodes) { this.scene.remove(n.group); this._disposeObj(n.group); }
    for (const p of this.projectiles) this._freeProjectile(p);
    for (const c of this._corpses) { this.entities.remove(c.u.group); disposeRig(c.u.rig); }
    for (const w of this._wrecks) { this.entities.remove(w.b.group); this._disposeObj(w.b.group); }
    this._corpses.length = 0; this._wrecks.length = 0;
    this.units.length = 0; this.buildings.length = 0;
    this.nodes.length = 0; this.projectiles.length = 0;
    this.selected.clear();
    this.selBuilding = null;
    this.groups = [[], [], [], [], []];
    this.sparks.clear();
    this.decals.clear();
    this._clearDamage();
    this.minimap?.clear();
  }

  /**
   * Deal a match: the scenario's layout, bases, rules and AI. `empty` skips
   * the bases and starting units (a saved match brings its own).
   */
  _startMatch(prefs = this.prefs, { empty = false } = {}) {
    this._clearMatch();
    const scenKey = SCENARIOS[prefs.scenario] ? prefs.scenario : 'skirmish';
    const scen = SCENARIOS[scenKey];
    const diffKey = scen.difficulty ?? (DIFFICULTY[prefs.difficulty] ? prefs.difficulty : 'normal');
    this.scenKey = scenKey; this.scen = scen;
    this.diffKey = diffKey; this.diff = DIFFICULTY[diffKey];
    this.layout = LAYOUTS[scen.layout];

    this.beats = { [PLAYER]: scen.beats ?? 260, [ENEMY]: 260 };
    this.techs = { [PLAYER]: new Set(), [ENEMY]: new Set() };
    this.mods = {};
    this._recalcMods(PLAYER); this._recalcMods(ENEMY);
    this.hype = 1;
    this.pop = { [PLAYER]: 0, [ENEMY]: 0 };
    this.over = null;
    this.time = 0;
    this.place = null; this._ghostAt = null;
    if (this.ghost) this.ghost.visible = false;   // a match can end (or restart) mid-placement
    this.stats = { [PLAYER]: freshStats(), [ENEMY]: freshStats() };
    this.ai = { tick: 3, wave: this.diff.firstWave, techT: 150, defendT: 1, alarm: false };
    this._dryToasted = false;
    this._alertT = -Infinity;
    this.lastAlert = null;
    this._hintT = 0;

    const L = this.layout;
    for (const [x, z] of L.nodes) this._addNode(new THREE.Vector3(x, 0, z), L.nodeAmount ?? NODE_AMOUNT);
    this._placeGates(L.gates);
    this._mainOf = { [PLAYER]: null, [ENEMY]: null };
    if (!empty) {
      for (const [fac, base] of Object.entries(L.bases)) this._dealBase(fac, base);
      for (const [fac, ex] of Object.entries(L.extras ?? {})) {
        for (const [k, x, z] of ex.buildings ?? []) this._addBuilding(fac, k, new THREE.Vector3(x, 0, z));
        for (const [k, x, z] of ex.units ?? []) this._spawnUnit(fac, k, new THREE.Vector3(x, 0, z));
      }
      this._findMains();
    }
    this.rules = makeRules(this, scen);
    this.fow.setEnabled(!!this.diff.fog);
    this.fow.reset();
    this._applyLook();
  }

  _dealBase(fac, base) {
    const zc = base.z, s = Math.sign(zc);
    const main = this._addBuilding(fac, 'stage', new THREE.Vector3(0, 0, zc));
    main.rally.set(0, 0, zc - s * 12);
    if (base.studio) {
      const st = this._addBuilding(fac, 'studio', new THREE.Vector3(base.studio[0], 0, base.studio[1]));
      st.rally.set(base.studio[0], 0, zc - s * 12);
    }
    for (let i = 0; i < (base.roadies ?? 0); i++) {
      const u = this._spawnUnit(fac, 'roadie', new THREE.Vector3(rand(-8, 8), 0, zc - s * 10));
      if (u) u.gather = this._pickNode(u);
    }
    for (let i = 0; i < (base.thumpers ?? 0); i++) this._spawnUnit(fac, 'thumper', new THREE.Vector3(rand(-10, 10), 0, zc - s * 16));
  }

  _findMains() {
    for (const f of [PLAYER, ENEMY]) this._mainOf[f] = this.buildings.find((b) => b.faction === f && b.def.isMain) ?? null;
  }

  _addNode(pos, amount) {
    // GRAPHICS: a speaker stack (shared geometry and shell) with its own
    // glow (it pulses, then dies with the node) and a pillar of light that
    // marks a live node from anywhere on the field
    const g = new THREE.Group();
    g.position.copy(pos);
    const geo = nodeGeo();
    this._nodeShell ??= Object.assign(new THREE.MeshStandardMaterial({ color: 0x1a2233, roughness: 0.45, metalness: 0.5 }), { userData: { shared: true } });
    const glowMat = new THREE.MeshStandardMaterial({ color: 0x9fd8ff, emissive: 0x6fc9ff, emissiveIntensity: 1.4, roughness: 0.4 });
    const shell = new THREE.Mesh(geo.shell, this._nodeShell);
    shell.castShadow = true; shell.receiveShadow = true;
    const glow = new THREE.Mesh(geo.glow, glowMat);
    glow.userData.noShadow = true;
    const beam = makeLightCone(0x7fd0ff, 0.05, 0.75, 18, { source: 'base' });
    beam.position.y = 3.5 + 9;
    beam.userData.noShadow = true;
    g.add(shell, glow, beam);
    this.scene.add(g);
    this.nodes.push({ group: g, amount, max: amount, glowMat, beam, fade: 0, _b: rand(10) });
  }

  // ============================================================
  //  ENTITIES
  // ============================================================
  _spawnUnit(faction, key, pos) {
    const def = UNITS[key];
    if (!def || this.pop[faction] >= UNIT_CAP) return null;
    const rig = this._makeUnitRig(faction, def);
    const g = rig.group;
    g.position.set(clamp(pos.x, -BOUND_X, BOUND_X), 0, clamp(pos.z, -BOUND_Z, BOUND_Z));
    this.entities.add(g);

    const u = {
      id: this._nextId++, faction, key, def, rig, group: g, alive: true,
      hp: def.hp, maxHp: def.hp,
      vel: new THREE.Vector3(),
      moveTo: null, attackMove: false, target: null, auto: null, acqT: 0,
      gather: null, deliver: false, carry: 0, pickT: 0,
      cd: rand(0, def.cd), healCd: def.healCd ?? 0,
      heading: faction === PLAYER ? 0 : Math.PI,
      hitFlash: 0, anim: 'idle', wave: false, waveId: 0, seen: true,
    };
    g.rotation.y = u.heading;
    g.userData.owner = u;
    // under fog an enemy is hidden from its first frame, not from the next sight update
    if (faction === ENEMY && this.fow?.enabled) { u.seen = this.fow.visibleAt(g.position.x, g.position.z); g.visible = u.seen; }

    // team ring, selection ring and blob shadow are instanced (Markers)
    const h = UNIT_H[key] ?? 2.8;
    u.bar = this._makeBar(faction, def.boss ? 3.2 : 1.5);
    u.barY = h * Math.cos(TILT) + (def.boss ? 1 : 0.7);
    u.pickY = h * 0.5;
    u.markR = def.r + (def.boss ? 0.9 : 0.5);
    this.units.push(u);
    this.pop[faction]++;
    return u;
  }

  /** GRAPHICS seam: the figure for a unit. The original Sprunki cutout
   *  (THE STATIC wear the horror costumes), with the procedural rig as the
   *  stand-in until the cutout is ready. */
  _makeUnitRig(faction, def) {
    const spec = CHAR_BY_ID[def.char] ?? makeCustomSpec(def.char, def.name, 'beat', 0);
    const key = Object.keys(UNITS).find((k) => UNITS[k] === def);
    return new UnitVisual({
      spec, def, camera: this.camera, manP: this._manP,
      height: UNIT_H[key] ?? 2.8,
      horror: faction === ENEMY,
      tint: faction === ENEMY ? 'corrupt' : null,
      procTint: def.tint ?? FACTION[faction].tint,
      rim: def.boss ? [0xff2a4a, 1.1] : TEAM_RIM[faction],
      shadows: !!this._tier?.npcShadows,
      outlines: this._outlines ?? true,
      tilt: TILT,
      placeholder: !this._spritesReady,
    });
  }

  _addBuilding(faction, key, pos) {
    const def = BUILDINGS[key];
    const g = this._makeBuildingVisual(faction, key, pos);
    this.entities.add(g);
    const hp = Math.round(def.hp * (this.mods?.[faction]?.bHp ?? 1));
    const b = {
      id: this._nextId++, faction, key, def, group: g, isBuilding: true, alive: true,
      hp, maxHp: hp,
      queue: [], building: null, progress: 0, cd: 0,
      rally: new THREE.Vector3(pos.x, 0, pos.z - Math.sign(pos.z || 1) * 10), rallyNode: null,
      hitFlash: 0, seen: true, inSight: true,
    };
    g.userData.owner = b;
    if (faction === ENEMY && this.fow?.enabled) {
      b.seen = this.fow.exploredAt(pos.x, pos.z);
      b.inSight = this.fow.visibleAt(pos.x, pos.z);
      g.visible = b.seen;
    }
    b.bar = this._makeBar(faction, 3);
    b.barY = def.barY;
    this.buildings.push(b);
    return b;
  }

  /** GRAPHICS seam: a building's meshes. Two draws each (a merged shell and
   *  a merged neon), geometry and materials shared per key and faction; THE
   *  STATIC's copies are turned to face the field the other way. The Main
   *  Stage adds its lighting rig: faction-coloured beams onto the stage. */
  _makeBuildingVisual(faction, key, pos) {
    const def = BUILDINGS[key];
    const g = new THREE.Group();
    g.position.copy(pos);
    if (pos.z < 0) g.rotation.y = Math.PI;       // canonical = YOUR BAND's side
    const geo = buildingGeo(key, def);
    const mats = buildingMats(FACTION[faction].color);
    const shell = new THREE.Mesh(geo.shell, mats.shell);
    shell.castShadow = true; shell.receiveShadow = true;
    const neon = new THREE.Mesh(geo.neon, mats.neon);
    neon.userData.noShadow = true;
    g.add(shell, neon);
    g.userData.neon = neon;
    if (def.isMain) {
      g.userData.cones = geo.lamps.map(([x, y, z]) => {
        const c = makeLightCone(FACTION[faction].color, 0.03, 1, 1, { source: 'apex' });
        aimLightCone(c, new THREE.Vector3(x, y - 0.2, z), new THREE.Vector3(x * 1.3, 1.4, 1.5 + Math.abs(x) * 0.4), { radius: 1.5 });
        c.userData.noShadow = true;
        g.add(c);
        return c;
      });
      this._stageCones(this._tier, g);
    }
    return g;
  }

  /** The Main Stages' beams: all four on HIGH and up, the outer two on MED. */
  _stageCones(tier, only = null) {
    const n = tier?.name === 'medium' ? 2 : 4;
    const set = (g) => g.userData.cones?.forEach((c, i) => { c.visible = n === 4 || i === 0 || i === 3; });
    if (only) { set(only); return; }
    for (const b of this.buildings) if (b.alive && b.def.isMain) set(b.group);
  }

  /** GRAPHICS seam: a health bar. Bars are instanced (Markers); this is the
   *  entity's slot: its world width. */
  _makeBar(faction, width) {
    return { w: width, faction };
  }

  _disposeEntity(o) {
    this.entities.remove(o.group);
    o.bar = null;
    if (o.isBuilding) this._disposeObj(o.group);   // shared geometry/materials are skipped
    else disposeRig(o.rig);   // the rig's own materials; its geometry is shared
  }

  _disposeObj(root) {
    root.traverse((m) => {
      if (!m.isMesh) return;
      if (!m.geometry?.userData?.shared) m.geometry?.dispose?.();
      (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => { if (!x?.userData?.shared) x?.dispose?.(); });
    });
  }

  // ============================================================
  //  ENTER / EXIT / RESTART
  // ============================================================
  enter() {
    if (!this._built) this._build();
    const { engine } = this.ctx;
    // the pooled flash lights cost every lit fragment, so only HIGH and up
    // carry them; MED explosions light the floor with an additive decal
    this._onTier(engine.tier);
    engine.setScene(this.scene, this.camera, { fx: this._fxOn });

    let resumed = false;
    if (this._restore) { resumed = this._loadSnapshot(this._restore); this._restore = null; }
    const live = resumed || (this.phase === 'play' && !this.over);
    if (!live) { this._startMatch(this.prefs); this.phase = 'setup'; }
    else this._applyLook();   // setScene() reset the grade; this match's look goes back on

    const hud = $('hud-wars');
    hud.classList.remove('hidden');
    hud.classList.toggle('is-touch', IS_TOUCH);
    $('wars-result').classList.add('hidden');

    this._setupControls();
    this._resetCamera();
    this.minimap ??= new Minimap($('wars-minimap'), { bx: BOUND_X, bz: BOUND_Z, colors: { player: FACTION[PLAYER].css, enemy: FACTION[ENEMY].css } });
    this._bindInput();
    this._buildToolbar();
    this._buildTechs();
    this._buildChips();
    this._toggleTechs(false);
    this._showSetup(this.phase === 'setup');
    this.minimap.fit();
    this._statsUI();
    this._startAudio();
    if (resumed) this.ctx.ui.toast('Match restored. The band plays on.', 2600);
    else if (live) this.ctx.ui.toast('Back to the battle.', 1800);
  }

  exit() {
    $('hud-wars').classList.add('hidden');
    $('wars-select-box').style.display = 'none';
    this._clearDamage();
    this._cancelPlace();
    this._toggleTechs(false);
    this._unbindInput();
    if (this.controls) this.controls.enabled = false;
    this._stopAudio();
  }

  /** The same scenario and difficulty again, straight into play (the pause
   *  panel's RESTART and PLAY AGAIN). The static world stays built; never
   *  exit()+enter(), which would stop the ambience for the same session. */
  restart() {
    this._startMatch({ scenario: this.scenKey ?? this.prefs.scenario, difficulty: this.prefs.difficulty });
    this.phase = 'play';
    $('wars-result').classList.add('hidden');
    this._showSetup(false);
    this._resetCamera();
    this._buildToolbar(); this._buildTechs(); this._toggleTechs(false); this._buildChips();
    this._statsUI();
    this._matchAudio();
    this._startHints();
    this.ctx.ui.toast(this.scen.intro, 3600);
  }

  /** The setup card's START. */
  _beginMatch() {
    this.phase = 'play';
    this._showSetup(false);
    this._statsUI();
    this._matchAudio();
    this._startHints();
    this.ctx.ui.toast(this.scen.intro, 4200);
  }

  /** main.js asks before Escape pauses: an armed placement or the open
   *  UPGRADES row is closed instead. */
  onEscape() {
    if (this.place) { this._cancelPlace(); return true; }
    if (this._techsOpen) { this._toggleTechs(false); return true; }
    return false;
  }

  /** The pause card's RESTART line names what restarts. */
  get pauseHint() {
    const s = this.scen ?? SCENARIOS[this.prefs.scenario] ?? SCENARIOS.skirmish;
    const d = DIFFICULTY[this.diffKey ?? this.prefs.difficulty] ?? DIFFICULTY.normal;
    return s.campaign ? `RESTART: ${s.name} from the top.` : `RESTART: a new ${s.name} on ${d.name}.`;
  }

  // ============================================================
  //  SAVE — main.js writes serialize() on pause, quit, hide and every
  //  20 s, and hands it back to deserialize() before the first enter()
  // ============================================================
  get inProgress() { return (this.phase === 'play' && !this.over) || !!this._restore; }

  serialize() {
    return {
      v: 1,
      prefs: { ...this.prefs },
      match: this.phase === 'play' && !this.over && this._built ? this._snapshot() : null,
    };
  }

  deserialize(o) {
    if (!o || typeof o !== 'object' || o.v !== 1) return;
    const p = o.prefs ?? {};
    // a gig whose unlock was lost (cleared storage) falls back to a skirmish
    const s = SCENARIOS[p.scenario];
    if (s && !(s.campaign && s.campaign > (this._records().campaign ?? 0) + 1)) this.prefs.scenario = p.scenario;
    if (DIFFICULTY[p.difficulty]) this.prefs.difficulty = p.difficulty;
    if (o.match && typeof o.match === 'object') this._restore = o.match;
  }

  _snapshot() {
    const F = (f) => (f === PLAYER ? 0 : 1);
    const r1 = (v) => Math.round(v * 10) / 10;
    const liveB = this.buildings.filter((b) => b.alive);
    const bIdx = new Map(liveB.map((b, i) => [b, i]));
    const nIdx = new Map(this.nodes.map((n, i) => [n, i]));
    return {
      v: 1, scen: this.scenKey, diff: this.diffKey, t: r1(this.time), hype: this.hype,
      beats: [r1(this.beats[PLAYER]), r1(this.beats[ENEMY])],
      techs: [[...this.techs[PLAYER]], [...this.techs[ENEMY]]],
      nodes: this.nodes.map((n) => Math.max(0, Math.round(n.amount))),
      b: liveB.map((b) => [F(b.faction), b.key, r1(b.group.position.x), r1(b.group.position.z), Math.ceil(b.hp),
        b.queue.slice(), b.building, Math.round(b.progress * 100) / 100, r1(b.rally.x), r1(b.rally.z),
        b.rallyNode ? nIdx.get(b.rallyNode) : -1]),
      u: this.units.filter((u) => u.alive).map((u) => [F(u.faction), u.key, r1(u.group.position.x), r1(u.group.position.z),
        Math.ceil(u.hp), r1(u.carry), u.gather ? nIdx.get(u.gather) : -1,
        u.moveTo ? r1(u.moveTo.x) : null, u.moveTo ? r1(u.moveTo.z) : null, u.attackMove ? 1 : 0,
        u.wave ? 1 : 0, u.waveId | 0, u.target?.isBuilding && u.target.alive ? bIdx.get(u.target) : -1]),
      ai: { ...this.ai },
      stats: this.stats,
      rules: this.rules.map((r) => r.save?.() ?? null),
      fog: this.fow.enabled ? this.fow.saveExplored() : null,
    };
  }

  /** Rebuild a saved match. Anything malformed falls back to a fresh deal. */
  _loadSnapshot(o) {
    try {
      if (o?.v !== 1 || !SCENARIOS[o.scen] || !DIFFICULTY[o.diff]) throw new Error('unknown save');
      const scen = SCENARIOS[o.scen];
      this._startMatch({ scenario: o.scen, difficulty: scen.difficulty ?? o.diff }, { empty: true });
      if (!Array.isArray(o.nodes) || o.nodes.length !== this.nodes.length) throw new Error('layout changed');
      const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
      const fac = (i) => (i === 1 ? ENEMY : PLAYER);
      const at = (x, z) => new THREE.Vector3(clamp(num(x), -BOUND_X, BOUND_X), 0, clamp(num(z), -BOUND_Z, BOUND_Z));

      this.time = Math.max(0, num(o.t));
      this.hype = clamp(num(o.hype, 1), 1, 3);
      this.beats[PLAYER] = Math.max(0, num(o.beats?.[0])); this.beats[ENEMY] = Math.max(0, num(o.beats?.[1]));
      [PLAYER, ENEMY].forEach((f, i) => {
        for (const k of o.techs?.[i] ?? []) if (TECHS[k]) this.techs[f].add(k);
        this._recalcMods(f);
      });
      o.nodes.forEach((a, i) => { this.nodes[i].amount = clamp(num(a), 0, this.nodes[i].max); });

      const bl = [];
      for (const r of o.b ?? []) {
        const [f, key, x, z, hp, queue, building, prog, rx, rz, rn] = r;
        if (!BUILDINGS[key]) continue;
        const b = this._addBuilding(fac(f), key, at(x, z));
        b.hp = clamp(num(hp, b.maxHp), 1, b.maxHp);
        b.queue = (Array.isArray(queue) ? queue : []).filter((k) => b.def.trains.includes(k));
        b.building = b.def.trains.includes(building) ? building : null;
        b.progress = b.building ? clamp(num(prog), 0, 0.99) : 0;
        b.rally.copy(at(rx, rz));
        b.rallyNode = this.nodes[rn] ?? null;
        bl.push(b);
      }
      this._findMains();
      if (!this._mainOf[PLAYER]) throw new Error('no player stage');

      for (const r of o.u ?? []) {
        const [f, key, x, z, hp, carry, gi, mx, mz, am, wave, waveId, ti] = r;
        if (!UNITS[key]) continue;
        const u = this._spawnUnit(fac(f), key, at(x, z));
        if (!u) continue;
        u.hp = clamp(num(hp, u.maxHp), 1, u.maxHp);
        u.carry = Math.max(0, num(carry));
        u.gather = this.nodes[gi] ?? null;
        u.moveTo = mx === null || mx === undefined ? null : at(mx, mz);
        u.attackMove = !!am;
        u.wave = !!wave;
        u.waveId = waveId | 0;
        u.target = bl[ti] ?? null;
      }

      if (o.ai && typeof o.ai === 'object') for (const k of Object.keys(this.ai)) if (k in o.ai) this.ai[k] = o.ai[k];
      if (o.stats?.[PLAYER] && o.stats?.[ENEMY]) {
        for (const f of [PLAYER, ENEMY]) this.stats[f] = { ...freshStats(), ...o.stats[f], trainedBy: { ...(o.stats[f].trainedBy ?? {}) } };
      }
      (o.rules ?? []).forEach((v, i) => this.rules[i]?.load?.(v));
      if (o.fog) this.fow.loadExplored(o.fog);
      this.phase = 'play';
      return true;
    } catch (e) {
      console.warn('wars: saved match not restored', e);
      this.phase = 'idle';
      return false;
    }
  }

  // ============================================================
  //  SETUP CARD / RESULT CARD / RECORDS
  // ============================================================
  _showSetup(on) {
    $('wars-setup').classList.toggle('hidden', !on);
    $('hud-wars').classList.toggle('setup', on);
    if (on) {
      this._renderSetup();
      $('wsu-start').focus({ preventScroll: true });
    } else this.minimap?.fit();
  }

  _renderSetup() {
    const rec = this._records();
    const unlocked = (rec.campaign ?? 0) + 1;
    const scen = SCENARIOS[this.prefs.scenario] ?? SCENARIOS.skirmish;
    $('wsu-scen').innerHTML = SCEN_ORDER.map((k) => {
      const s = SCENARIOS[k];
      const locked = s.campaign && s.campaign > unlocked;
      const on = k === this.prefs.scenario;
      const title = locked ? `Win GIG ${s.campaign - 1} to unlock` : s.blurb;
      return `<button type="button" class="wsu-opt${on ? ' active' : ''}${locked ? ' locked' : ''}" data-scen="${k}"`
        + ` aria-pressed="${on}" title="${esc(title)}"${locked ? ' disabled' : ''}>${s.short}</button>`;
    }).join('');
    const fixed = scen.difficulty;
    const dk = fixed ?? this.prefs.difficulty;
    $('wsu-diff').innerHTML = DIFF_ORDER.map((k) => {
      const d = DIFFICULTY[k];
      const on = k === dk;
      return `<button type="button" class="wsu-opt${on ? ' active' : ''}${k === 'sprunked' ? ' horror' : ''}" data-diff="${k}"`
        + ` aria-pressed="${on}" title="${esc(d.blurb)}"${fixed && !on ? ' disabled' : ''}>${d.name}</button>`;
    }).join('');
    // skirmish blurbs describe the AI; wave scenarios describe the waves
    const D = DIFFICULTY[dk];
    const how = scen.ai === 'waves'
      ? `On ${D.name} the waves come ${Math.round(D.storm.size * 100)}% strong and hype up to x${D.storm.hype}.${D.fog ? ' Fog of war.' : ''}`
      : D.blurb;
    $('wsu-blurb').textContent = `${scen.blurb} ${fixed ? `This gig is played on ${D.name}.` : how}`;
    $('wsu-best').textContent = this._bestText(this.prefs.scenario, dk);
  }

  _records() {
    const r = this.ctx.store?.get('wars:records', null);
    return r && typeof r === 'object' ? r : {};
  }

  _recordText(scenKey, v) {
    return SCENARIOS[scenKey]?.record === 'waves' ? `${v} wave${v === 1 ? '' : 's'}` : fmtTime(v);
  }

  _bestText(scenKey, diffKey) {
    const v = this._records().best?.[`${scenKey}:${diffKey}`];
    if (!Number.isFinite(v)) return '';
    return `BEST ON ${DIFFICULTY[diffKey].name}: ${this._recordText(scenKey, v)}`;
  }

  /** Store the personal best (a faster win, or more waves held). */
  _saveRecord(win) {
    const key = `${this.scenKey}:${this.diffKey}`;
    const waves = this.scen.record === 'waves';
    const value = waves ? (this.rules.find((r) => r.kind === 'waves')?.cleared ?? 0) : Math.round(this.time);
    let isNew = false, best = null;
    if (!this.ctx.store) return { isNew, value, best };
    if (!waves && !win) { best = this._records().best?.[key] ?? null; return { isNew, value, best }; }
    this.ctx.store.update('wars:records', (r) => {
      const out = r && typeof r === 'object' ? { ...r } : {};
      out.best = { ...(out.best ?? {}) };
      const old = out.best[key];
      const better = !Number.isFinite(old) || (waves ? value > old : value < old);
      if (better && (win || waves) && (!waves || value > 0)) { out.best[key] = value; isNew = true; }
      best = out.best[key] ?? null;
      if (win && this.scen.campaign) out.campaign = Math.max(out.campaign ?? 0, this.scen.campaign);
      return out;
    }, {});
    return { isNew, value, best };
  }

  _win(who) {
    if (this.over) return;
    this.over = who;
    this.phase = 'over';
    this._cancelPlace();
    this._toggleTechs(false);
    const win = who === PLAYER;
    this.ctx.audio.sfx(win ? 'win' : 'lose');
    const rec = this._saveRecord(win);

    // an endless storm always ends in a loss; its title is the score's
    const endless = this.scen.record === 'waves' && !this.rules.some((r) => r.total);
    const title = $('wr-title');
    title.textContent = endless ? 'STORM OVER' : win ? 'VICTORY' : 'DEFEAT';
    title.style.color = endless ? (rec.isNew ? '#f5c451' : '#ff4d6d') : win ? '#7cffbd' : '#ff4d6d';
    $('wr-sub').textContent = this._resultLine(win);
    $('wr-table').innerHTML = this._statsTable();
    const d = DIFFICULTY[this.diffKey].name;
    $('wr-best').textContent = rec.isNew
      ? `NEW RECORD ON ${d}: ${this._recordText(this.scenKey, rec.value)}`
      : Number.isFinite(rec.best) ? `BEST ON ${d}: ${this._recordText(this.scenKey, rec.best)}` : '';
    $('wr-best').classList.toggle('new', rec.isNew);
    const next = win && this.scen.campaign ? SCEN_ORDER.find((k) => SCENARIOS[k].campaign === this.scen.campaign + 1) : null;
    const alt = $('wars-setup-open');
    alt.textContent = next ? 'NEXT GIG' : 'CHANGE SETUP';
    alt.dataset.next = next ?? '';
    $('wars-result').classList.remove('hidden');
    $('wars-restart').focus({ preventScroll: true });
    this.ctx.engine.pulse?.(1.2, 0.6);
    this._statsUI();
  }

  _resultLine(win) {
    const waves = this.rules.find((r) => r.kind === 'waves');
    if (this.scenKey === 'storm') {
      const n = waves?.cleared ?? 0;
      return `The Static broke through on wave ${waves?.launched ?? 0}. You held ${n} wave${n === 1 ? '' : 's'}.`;
    }
    if (this.scen.campaign) {
      if (!win) return 'The gig is off. Try it again.';
      if (this.scen.campaign === 3) return 'You headlined. THE STATIC is silenced on HARD.';
      return this.scen.campaign === 1 ? 'The outpost is flat. GIG 2 is unlocked.' : 'Soundcheck passed. GIG 3 is unlocked.';
    }
    return win ? 'THE STATIC is silenced. The stage is yours.' : 'Your Main Stage went dark. The Static plays on.';
  }

  _statsTable() {
    const p = this.stats[PLAYER], e = this.stats[ENEMY];
    const row = (label, a, b) => `<tr><th scope="row">${label}</th><td>${a}</td><td>${b}</td></tr>`;
    return `<table><thead><tr><th></th><th scope="col" class="p">${FACTION[PLAYER].name}</th><th scope="col" class="e">${FACTION[ENEMY].name}</th></tr></thead><tbody>`
      + row('Units trained', p.trained, e.trained)
      + row('Units lost', p.lost, e.lost)
      + row('Buildings razed', p.razed, e.razed)
      + row('♪ Beats mined', Math.round(p.mined), Math.round(e.mined))
      + row('Peak army', p.peak, e.peak)
      + `</tbody></table><p class="wr-time">${this.scen.name} · ${DIFFICULTY[this.diffKey].name} · ${fmtTime(this.time)}</p>`;
  }

  // ============================================================
  //  CAMERA
  // ============================================================
  _setupControls() {
    const c = this.controls ?? new OrbitControls(this.camera, this.ctx.engine.renderer.domElement);
    this.controls = c;
    c.enableDamping = true;
    c.dampingFactor = 0.08;
    c.minDistance = HOME.min;
    c.maxDistance = HOME.max;
    c.maxPolarAngle = 1.28;
    // RTS map: mouse left = select/box, right = command, MIDDLE-drag = orbit,
    // wheel zooms toward the pointer; touch: one finger scrolls the field,
    // two fingers pinch-zoom and turn
    c.enablePan = true;
    c.screenSpacePanning = false;
    c.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: null };
    c.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
    c.zoomToCursor = true;
    c.enabled = true;
  }

  _resetCamera() {
    const [tx, ty, tz] = HOME.target, [ox, oy, oz] = HOME.offset;
    this.controls.target.set(tx, ty, tz);
    this.camera.position.set(tx + ox, ty + oy, tz + oz);
    this.controls.update();
  }

  /** Recentre on a field point, keeping the view's angle and distance. */
  _jumpTo(x, z) {
    const t = this.controls.target;
    const nx = clamp(x, -BOUND_X, BOUND_X), nz = clamp(z, -BOUND_Z, BOUND_Z);
    this.camera.position.x += nx - t.x;
    this.camera.position.z += nz - t.z;
    t.x = nx; t.z = nz;
  }

  /** Touch pans and cursor zoom may carry the target off the field. */
  _clampCamera() {
    const t = this.controls.target;
    const cx = clamp(t.x, -BOUND_X, BOUND_X), cz = clamp(t.z, -BOUND_Z, BOUND_Z);
    if (cx === t.x && cz === t.z && t.y === 0) return;
    this.camera.position.x += cx - t.x;
    this.camera.position.y -= t.y;
    this.camera.position.z += cz - t.z;
    t.set(cx, 0, cz);
  }

  _panCamera(dt) {
    const k = this.keys;
    let fx = 0, fz = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) fz -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) fz += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) fx -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) fx += 1;
    if ((!fx && !fz) || !this.controls) return;
    // forward on XZ from camera facing
    this._tmp.set(0, 0, 0); this.camera.getWorldDirection(this._tmp); this._tmp.y = 0; this._tmp.normalize();
    this._tmp2.set(-this._tmp.z, 0, this._tmp.x);   // right
    const spd = 70 * dt * (this.controls.getDistance() / 80);
    const t = this.controls.target;
    this._jumpTo(t.x + (this._tmp.x * -fz + this._tmp2.x * fx) * spd, t.z + (this._tmp.z * -fz + this._tmp2.z * fx) * spd);
  }

  /** The camera's ground footprint (4 frustum-corner rays on y = 0), for the minimap. */
  _footprint() {
    const pts = [];
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      this.raycaster.setFromCamera(this._ndcTmp.set(x, y), this.camera);
      const r = this.raycaster.ray;
      const t = r.direction.y < -1e-3 ? Math.min(400, -r.origin.y / r.direction.y) : 400;
      pts.push([r.origin.x + r.direction.x * t, r.origin.z + r.direction.z * t]);
    }
    return pts;
  }

  // ============================================================
  //  INPUT
  // ============================================================
  _bindInput() {
    if (this._bound) return;
    this._bound = true;
    const canvas = this.ctx.engine.renderer.domElement;
    const box = $('wars-select-box');
    this._down = null; this._dragging = false; this._ptrs = new Set(); this._multi = false;
    const hideBox = () => { box.style.display = 'none'; };

    this._onDown = (e) => {
      this._ptrs.add(e.pointerId);
      if (this._ptrs.size > 1) {   // a second finger: pinch or turn, never a tap
        this._multi = true;
        this._cancelLongPress();
        this._down = null; this._dragging = false; hideBox();
        return;
      }
      this._multi = false;
      if (e.button === 1) return;   // middle → OrbitControls orbits
      this._down = {
        id: e.pointerId, x: e.clientX, y: e.clientY, button: e.button,
        touch: e.pointerType === 'touch', ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, consumed: false,
      };
      if (this._down.touch && !this.place && this.phase === 'play') this._armLongPress(this._down);
    };
    this._onMove = (e) => {
      this.pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
      const d = this._down;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      const far = Math.hypot(dx, dy) > TAP_PX;
      if (far) this._cancelLongPress();
      if (this.place || d.button !== 0 || d.touch || this.phase !== 'play') return;
      if (!this._dragging && far) this._dragging = true;
      if (this._dragging) {
        const x = Math.min(e.clientX, d.x), y = Math.min(e.clientY, d.y);
        box.style.cssText = `display:block;left:${x}px;top:${y}px;width:${Math.abs(dx)}px;height:${Math.abs(dy)}px`;
      }
    };
    this._onUp = (e) => {
      this._ptrs.delete(e.pointerId);
      this._cancelLongPress();
      const d = this._down;
      if (!d || d.id !== e.pointerId) return;
      this._down = null;
      hideBox();
      if (this._dragging) { this._dragging = false; this._boxSelect(d.x, d.y, e.clientX, e.clientY, d.shift || e.shiftKey); return; }
      if (d.consumed || this._multi || this.phase !== 'play') return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_PX) return;
      if (this.place) {
        if (d.button === 2) this._cancelPlace();
        else this._placeBuilding(e.clientX, e.clientY, d.touch);
        return;
      }
      if (d.button === 2) { this._command(e.clientX, e.clientY, { attackMove: d.ctrl || this.aMove }); return; }
      if (d.touch) { this._touchTap(e.clientX, e.clientY); return; }
      this._selectClick(e.clientX, e.clientY, d.shift || e.shiftKey);
    };
    this._onCancel = (e) => {
      this._ptrs.delete(e.pointerId);
      this._cancelLongPress();
      if (this._down?.id === e.pointerId) { this._down = null; this._dragging = false; hideBox(); }
    };
    this._onCtx = (e) => e.preventDefault();

    this._onKey = (e) => this._keyDown(e);
    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
      // a lone Alt release would otherwise hand focus to the browser's menu
      if (e.code === 'AltLeft' || e.code === 'AltRight') e.preventDefault();
    };
    // a key held through alt-tab never sees its keyup: drop them all
    this._onBlur = () => this.keys.clear();
    this._onVis = () => { if (document.hidden) this.keys.clear(); };
    this._onResize = () => this.minimap?.fit();

    canvas.addEventListener('pointerdown', this._onDown);
    canvas.addEventListener('pointermove', this._onMove);
    canvas.addEventListener('pointerup', this._onUp);
    canvas.addEventListener('pointercancel', this._onCancel);
    canvas.addEventListener('contextmenu', this._onCtx);
    addEventListener('keydown', this._onKey);
    addEventListener('keyup', this._onKeyUp);
    addEventListener('blur', this._onBlur);
    addEventListener('resize', this._onResize);
    document.addEventListener('visibilitychange', this._onVis);

    // toolbar, upgrades row, selection chips
    this._onToolClick = (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      if (e.detail) btn.blur();   // a pointer press must not leave focus for Space to re-fire it
      this.ctx.audio.sfx('click');
      if (btn.dataset.unit) this._train(btn.dataset.unit, e.shiftKey ? 5 : 1);
      else if (btn.dataset.build) this._togglePlace(btn.dataset.build);
      else if (btn.dataset.open === 'techs') this._toggleTechs();
      else if (btn.dataset.tech) this._buyTech(PLAYER, btn.dataset.tech);
      else if (btn.dataset.chip) this._chip(btn.dataset.chip);
    };
    // right-click a unit button: cancel the newest order of that unit
    this._onToolCtx = (e) => {
      e.preventDefault();
      const btn = e.target.closest('[data-unit]');
      if (btn) this._dequeue(btn.dataset.unit);
    };
    this._dock = $('wars-dock');
    this._dock.addEventListener('click', this._onToolClick);
    this._dock.addEventListener('contextmenu', this._onToolCtx);

    // setup card
    this._onSetupClick = (e) => {
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      this.ctx.audio.sfx('click');
      if (btn.id === 'wsu-start') { this._beginMatch(); return; }
      if (btn.dataset.scen && btn.dataset.scen !== this.prefs.scenario) this.prefs.scenario = btn.dataset.scen;
      else if (btn.dataset.diff && btn.dataset.diff !== this.prefs.difficulty) this.prefs.difficulty = btn.dataset.diff;
      else return;
      // re-deal so the battlefield behind the card shows what START will play
      this._startMatch(this.prefs);
      this._buildToolbar(); this._buildTechs(); this._statsUI();
      this._renderSetup();
      $('wars-setup').querySelector(`[data-scen="${btn.dataset.scen}"], [data-diff="${btn.dataset.diff}"]`)?.focus({ preventScroll: true });
    };
    $('wars-setup').addEventListener('click', this._onSetupClick);

    // result card
    $('wars-restart').onclick = () => { this.ctx.audio.sfx('click'); this.restart(); };
    $('wars-setup-open').onclick = (e) => {
      this.ctx.audio.sfx('click');
      const next = e.currentTarget.dataset.next;
      if (next && SCENARIOS[next]) this.prefs.scenario = next;
      else if (SCENARIOS[this.scenKey]) this.prefs.scenario = this.scenKey;
      this._startMatch(this.prefs);
      this.phase = 'setup';
      $('wars-result').classList.add('hidden');
      this._resetCamera();
      this._buildToolbar(); this._buildTechs(); this._statsUI();
      this._showSetup(true);
    };

    // minimap: press or drag scrolls the camera; right-click commands
    const mm = $('wars-minimap');
    this._onMapDown = (e) => {
      e.preventDefault();
      const w = this.minimap.toWorld(e.clientX, e.clientY);
      if (e.button === 2) {
        if (this.phase === 'play') this._commandAt(new THREE.Vector3(w.x, 0, w.z), { attackMove: e.ctrlKey || e.metaKey || this.aMove });
        return;
      }
      this._jumpTo(w.x, w.z);
      this._mapDrag = e.pointerId;
      // keeps a drag scrubbing when it leaves the map; throws for a pointer
      // that is already gone
      try { mm.setPointerCapture(e.pointerId); } catch { /* no capture: plain presses still jump */ }
    };
    this._onMapMove = (e) => {
      if (this._mapDrag !== e.pointerId) return;
      const w = this.minimap.toWorld(e.clientX, e.clientY);
      this._jumpTo(w.x, w.z);
    };
    this._onMapUp = (e) => { if (this._mapDrag === e.pointerId) this._mapDrag = null; };
    mm.addEventListener('pointerdown', this._onMapDown);
    mm.addEventListener('pointermove', this._onMapMove);
    mm.addEventListener('pointerup', this._onMapUp);
    mm.addEventListener('pointercancel', this._onMapUp);
    mm.addEventListener('contextmenu', this._onCtx);
  }

  _unbindInput() {
    if (!this._bound) return;
    this._bound = false;
    const canvas = this.ctx.engine.renderer.domElement;
    canvas.removeEventListener('pointerdown', this._onDown);
    canvas.removeEventListener('pointermove', this._onMove);
    canvas.removeEventListener('pointerup', this._onUp);
    canvas.removeEventListener('pointercancel', this._onCancel);
    canvas.removeEventListener('contextmenu', this._onCtx);
    removeEventListener('keydown', this._onKey);
    removeEventListener('keyup', this._onKeyUp);
    removeEventListener('blur', this._onBlur);
    removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onVis);
    this._dock.removeEventListener('click', this._onToolClick);
    this._dock.removeEventListener('contextmenu', this._onToolCtx);
    $('wars-setup').removeEventListener('click', this._onSetupClick);
    const mm = $('wars-minimap');
    mm.removeEventListener('pointerdown', this._onMapDown);
    mm.removeEventListener('pointermove', this._onMapMove);
    mm.removeEventListener('pointerup', this._onMapUp);
    mm.removeEventListener('pointercancel', this._onMapUp);
    mm.removeEventListener('contextmenu', this._onCtx);
    this._cancelLongPress();
    this._down = null; this._dragging = false; this._mapDrag = null;
    this.keys.clear();
  }

  /**
   * Hotkeys (none on WASD/arrows, which scroll): Z X C V B train, G studio,
   * T tower, U upgrades, H stop, Q army, E idle roadies, F centre on the
   * selection, Space jump to the last alert, 1-5 recall a group
   * (Ctrl or Shift + 1-5 saves it; a double press recentres).
   */
  _keyDown(e) {
    if (PAN_KEYS.has(e.code)) {
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow')) e.preventDefault();
      return;
    }
    // held Alt shows every health bar (AoE); its keyup drops it from keys
    if (e.code === 'AltLeft' || e.code === 'AltRight') { this.keys.add(e.code); e.preventDefault(); return; }
    if (e.repeat || e.altKey || this.phase !== 'play') return;
    if (e.target?.closest?.('input, select, textarea')) return;
    const mod = e.ctrlKey || e.metaKey;
    const dg = /^Digit([1-5])$/.exec(e.code);
    if (dg) {
      const i = Number(dg[1]) - 1;
      if (mod || e.shiftKey) { e.preventDefault(); this._setGroup(i); } else this._recallGroup(i);
      return;
    }
    if (mod) return;   // browser shortcuts stay the browser's
    if (UNIT_BY_KEY[e.code]) { this._train(UNIT_BY_KEY[e.code], e.shiftKey ? 5 : 1); return; }
    if (BUILD_BY_KEY[e.code]) { this._togglePlace(BUILD_BY_KEY[e.code]); return; }
    switch (e.code) {
      case 'KeyU': this._toggleTechs(); break;
      case 'KeyH': this._stop(); break;
      case 'KeyQ': this._selectArmy(); break;
      case 'KeyE': this._selectIdle(); break;
      case 'KeyF': this._focusSelection(); break;
      case 'Space': e.preventDefault(); this._jumpToAlert(); break;
      default: break;
    }
  }

  _armLongPress(d) {
    this._cancelLongPress();
    this._lpTimer = setTimeout(() => {
      this._lpTimer = 0;
      if (this._down !== d) return;
      d.consumed = true;
      if (this.selected.size || this.selBuilding) {
        this._clearSelection();
        this.ctx.ui.toast('Selection cleared.', 1200);
        this._statsUI();
      }
    }, LONG_PRESS_MS);
  }

  _cancelLongPress() {
    if (this._lpTimer) { clearTimeout(this._lpTimer); this._lpTimer = 0; }
  }

  // ---- picking helpers ----
  _ndc(cx, cy) { return this.pointer.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1); }

  /** Can the player see this entity? (fog of war hides enemy units out of sight) */
  _canSee(o) { return o.faction === PLAYER || o.seen !== false; }

  _raycastOwner(cx, cy) {
    this.raycaster.setFromCamera(this._ndc(cx, cy), this.camera);
    const hits = this.raycaster.intersectObjects(this.entities.children, true);
    for (const h of hits) {
      let o = h.object;
      while (o && !o.userData.owner) o = o.parent;
      const w = o?.userData.owner;
      if (w && w.alive && this._canSee(w)) return w;
    }
    return null;
  }

  /** Screen position of a field point at height y, or null when behind the camera. */
  _toScreen(pos, y) {
    const v = this._scr.set(pos.x, y, pos.z).project(this.camera);
    if (v.z > 1 || v.z < -1) return null;
    return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight };
  }

  /** The unit nearest the pointer within PICK_PX, preferring `prefer`'s faction.
   *  Units are small at RTS distance; a pixel-exact hit is too much to ask. */
  _pickNear(cx, cy, prefer) {
    let best = null, bd = PICK_PX * PICK_PX, pref = null, pd = bd;
    for (const u of this.units) {
      if (!u.alive || !this._canSee(u)) continue;
      const s = this._toScreen(u.group.position, u.pickY ?? 1);
      if (!s) continue;
      const d = (s.x - cx) ** 2 + (s.y - cy) ** 2;
      if (d < bd) { bd = d; best = u; }
      if (u.faction === prefer && d < pd) { pd = d; pref = u; }
    }
    return pref ?? best;
  }

  /** Exact unit hit first, then the nearest unit on screen, then a building. */
  _pickAt(cx, cy, prefer) {
    const hit = this._raycastOwner(cx, cy);
    if (hit && !hit.isBuilding) return hit;
    return this._pickNear(cx, cy, prefer) ?? hit;
  }

  _pickGround(cx, cy) {
    this.raycaster.setFromCamera(this._ndc(cx, cy), this.camera);
    const h = this.raycaster.intersectObject(this.ground, false)[0];
    return h ? h.point.clone().setY(0) : null;
  }

  _onScreen(faction, key) {
    return this.units.filter((u) => {
      if (!u.alive || u.faction !== faction || (key && u.key !== key)) return false;
      const s = this._toScreen(u.group.position, 1);
      return s && s.x >= 0 && s.x <= innerWidth && s.y >= 0 && s.y <= innerHeight;
    });
  }

  // ---- selection ----
  _select(u) {
    if (!u?.alive || u.faction !== PLAYER || u.isBuilding) return;
    this.selected.add(u);   // the selection ring is instanced (Markers)
  }

  _deselect(u) { this.selected.delete(u); }

  _clearSelection() {
    this.selected.clear();
    this.selBuilding = null;
  }

  _selectOnly(list) {
    this._clearSelection();
    for (const u of list) this._select(u);
    this._statsUI();
  }

  _selectClick(cx, cy, shift) {
    const ent = this._pickAt(cx, cy, PLAYER);
    const now = performance.now();
    if (ent && ent.faction === PLAYER && !ent.isBuilding) {
      // double click: every unit of that type on screen
      const dbl = this._lastPick?.key === ent.key && now - this._lastPick.t < DOUBLE_MS;
      this._lastPick = { key: ent.key, t: now };
      if (dbl) { if (!shift) this._clearSelection(); for (const u of this._onScreen(PLAYER, ent.key)) this._select(u); }
      else if (shift) { this.selBuilding = null; if (this.selected.has(ent)) this._deselect(ent); else this._select(ent); }
      else { this._clearSelection(); this._select(ent); }
    } else if (ent && ent.faction === PLAYER && ent.isBuilding) {
      this._clearSelection();
      this.selBuilding = ent;
    } else if (!shift) this._clearSelection();
    this._statsUI();
  }

  /**
   * Touch: a tap on your unit adds it to (or drops it from) the selection,
   * a double tap takes every unit of that type on screen, a tap on the
   * ground or an enemy commands the selection, a long press clears it.
   * With nothing selected, a tap on your STUDIO or stage selects it (rally).
   */
  _touchTap(cx, cy) {
    const ent = this._pickAt(cx, cy, this.selected.size ? ENEMY : PLAYER);
    const now = performance.now();
    if (ent && ent.faction === PLAYER && !ent.isBuilding) {
      const dbl = this._lastPick?.key === ent.key && now - this._lastPick.t < DOUBLE_MS;
      this._lastPick = { key: ent.key, t: now };
      this.selBuilding = null;
      if (dbl) { for (const u of this._onScreen(PLAYER, ent.key)) this._select(u); }
      else if (this.selected.has(ent)) this._deselect(ent);
      else this._select(ent);
      this._statsUI();
      return;
    }
    if (ent && ent.faction === PLAYER && ent.isBuilding && !this.selected.size) {
      this.selBuilding = this.selBuilding === ent ? null : ent;
      this._statsUI();
      return;
    }
    if (this.selected.size || this.selBuilding) this._command(cx, cy, { attackMove: this.aMove });
  }

  _boxSelect(x0, y0, x1, y1, add) {
    const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1), maxY = Math.max(y0, y1);
    if (!add) this._clearSelection(); else this.selBuilding = null;
    for (const u of this.units) {
      if (u.faction !== PLAYER || !u.alive) continue;
      const s = this._toScreen(u.group.position, 1.2);
      if (s && s.x >= minX && s.x <= maxX && s.y >= minY && s.y <= maxY) this._select(u);
    }
    this._statsUI();
  }

  _selectArmy() {
    const list = this.units.filter((u) => u.alive && u.faction === PLAYER && u.def.role !== 'worker');
    if (!list.length) { this.ctx.ui.toast('No army yet: train one at your STUDIO.', 1600); return; }
    this._selectOnly(list);
  }

  _idleRoadies() {
    return this.units.filter((u) => u.alive && u.faction === PLAYER && u.def.role === 'worker' && !u.gather && !u.moveTo && !u.target);
  }

  _selectIdle() {
    const list = this._idleRoadies();
    if (!list.length) { this.ctx.ui.toast('Every ROADIE is busy.', 1400); return; }
    this._selectOnly(list);
    this._focusSelection();
  }

  _stop() {
    if (!this.selected.size) return;
    for (const u of this.selected) { u.moveTo = null; u.target = null; u.auto = null; u.attackMove = false; u.wave = false; }
    this.ctx.audio.sfx('click');
  }

  _focusSelection() {
    const list = [...this.selected];
    if (!list.length && this.selBuilding) list.push(this.selBuilding);
    if (!list.length) { this._resetCamera(); return; }
    let x = 0, z = 0;
    for (const o of list) { x += o.group.position.x; z += o.group.position.z; }
    this._jumpTo(x / list.length, z / list.length);
  }

  _jumpToAlert() {
    if (this.lastAlert) this._jumpTo(this.lastAlert.x, this.lastAlert.z);
  }

  _setGroup(i) {
    const list = [...this.selected];
    this.groups[i] = list;
    this.ctx.ui.toast(list.length ? `Group ${i + 1}: ${list.length} unit${list.length === 1 ? '' : 's'}.` : `Group ${i + 1} cleared.`, 1200);
  }

  _recallGroup(i) {
    const list = this.groups[i].filter((u) => u.alive);
    this.groups[i] = list;
    if (!list.length) return;
    const now = performance.now();
    const again = this._lastGroup?.i === i && now - this._lastGroup.t < 350;
    this._lastGroup = { i, t: now };
    this._selectOnly(list);
    if (again) this._focusSelection();
  }

  _chip(id) {
    if (this.phase !== 'play') return;
    if (id === 'army') this._selectArmy();
    else if (id === 'idle') this._selectIdle();
    else if (id === 'stop') this._stop();
    else if (id === 'clear') { this._clearSelection(); this._statsUI(); }
    else if (id === 'amove') {
      this.aMove = !this.aMove;
      const el = this._dock.querySelector('[data-chip="amove"]');
      el?.setAttribute('aria-pressed', String(this.aMove));
      el?.classList.toggle('active', this.aMove);
      this.ctx.ui.toast(this.aMove ? 'A-MOVE on: moving units fight what they meet.' : 'A-MOVE off: units move without stopping to fight.', 1800);
    }
  }

  // ---- commands ----
  _command(cx, cy, { attackMove = false } = {}) {
    if (!this.selected.size) {
      if (this.selBuilding) { const p = this._pickGround(cx, cy); if (p) this._setRally(this.selBuilding, p); }
      return;
    }
    const ent = this._pickAt(cx, cy, ENEMY);
    if (ent && ent.faction === ENEMY) { this._orderAttack(ent); return; }
    if (ent && ent.faction === PLAYER && ent.isBuilding && ent.def.depot && this._orderGatherHome(ent)) return;
    const p = this._pickGround(cx, cy);
    if (p) this._commandAt(p, { attackMove });
  }

  _orderAttack(ent) {
    for (const u of this.selected) {
      u.target = ent; u.moveTo = null; u.attackMove = false; u.wave = false;
      if (u.def.role === 'worker') u.gather = null;   // roadies fight when told to, then go back to mining
    }
    this._flashMark(this.atkMark, ent.group.position);
    this.ctx.audio.sfx('click');
  }

  /** Right-click your stage with roadies: back to mining (delivering what they carry). */
  _orderGatherHome(depot) {
    let sent = false;
    for (const u of this.selected) {
      if (u.def.role !== 'worker') continue;
      u.target = null; u.moveTo = null; u.gather = this._pickNode(u);
      if (u.carry > 0) u.deliver = true;
      sent = true;
    }
    if (sent) { this._flashMark(this.moveMark, depot.group.position); this.ctx.audio.sfx('click'); }
    return sent;
  }

  /** Move (or attack-move) the selection to a field point; roadies sent onto a live node mine it. */
  _commandAt(p, { attackMove = false } = {}) {
    if (!this.selected.size) { if (this.selBuilding) this._setRally(this.selBuilding, p); return; }
    const node = this._nodeAt(p);
    const list = [...this.selected].sort((a, b) => a.group.position.distanceToSquared(p) - b.group.position.distanceToSquared(p));
    let i = 0;
    for (const u of list) {
      // acqT = 0: an attack-move re-issued mid-fight (RTS players spam it)
      // rescans at once instead of pausing the fight until the next scan
      u.target = null; u.auto = null; u.acqT = 0; u.wave = false;
      if (node && u.def.role === 'worker') { u.gather = node; u.moveTo = null; continue; }
      // a spiral of arrival spots, so a group does not fight over one point
      const r = FORMATION * 0.62 * Math.sqrt(i), a = i * 2.39996;
      i++;
      u.moveTo = this._freeSpot(new THREE.Vector3(p.x + Math.cos(a) * r, 0, p.z + Math.sin(a) * r), u.def.r);
      u.attackMove = attackMove && u.def.role !== 'worker';
      if (u.def.role === 'worker') u.gather = null;
    }
    this._flashMark(attackMove ? this.atkMark : this.moveMark, node ? node.group.position : p);
    this.ctx.audio.sfx('click');
  }

  /** Push a destination out of buildings and nodes (and into the field). */
  _freeSpot(v, r) {
    const obs = this._collectObstacles();
    for (let pass = 0; pass < 2; pass++) {
      for (const o of obs) {
        const R = o.r + r + 0.5;
        const dx = v.x - o.pos.x, dz = v.z - o.pos.z;
        const d = Math.hypot(dx, dz);
        if (d >= R) continue;
        if (d < 1e-3) { v.z += R; continue; }
        v.x = o.pos.x + (dx / d) * R; v.z = o.pos.z + (dz / d) * R;
      }
    }
    v.x = clamp(v.x, -BOUND_X, BOUND_X); v.z = clamp(v.z, -BOUND_Z, BOUND_Z);
    return v;
  }

  _setRally(b, p) {
    b.rally.set(clamp(p.x, -BOUND_X, BOUND_X), 0, clamp(p.z, -BOUND_Z, BOUND_Z));
    b.rallyNode = b.def.depot ? this._nodeAt(p) : null;
    this._flashMark(this.moveMark, b.rally);
    this.ctx.audio.sfx('click');
  }

  _flashMark(mark, pos) { mark.position.set(pos.x, 0.1, pos.z); mark.visible = true; mark.userData.t = 0.7; mark.scale.setScalar(1); }

  // ============================================================
  //  PRODUCTION / ECONOMY / TECH
  // ============================================================
  _train(key, n = 1) {
    if (this.phase !== 'play') return;
    const def = UNITS[key];
    let made = 0, why = null;
    for (let i = 0; i < n; i++) {
      const b = this._pickTrainer(PLAYER, key);
      if (!b) { why = `Build a STUDIO to train ${def.name}.`; break; }
      if (this.pop[PLAYER] + this._queued(PLAYER) >= UNIT_CAP) { why = `Army at maximum (${UNIT_CAP}).`; break; }
      if (this.beats[PLAYER] < def.cost) { why = `Need ${def.cost} ♪ for ${def.name}.`; break; }
      this.beats[PLAYER] -= def.cost;
      b.queue.push(key);
      made++;
    }
    if (!made && why) this.ctx.ui.toast(why);
    if (made) this._statsUI();
  }

  /** Cancel the newest order of a unit type and refund it (queued first,
   *  then the one in progress). */
  _dequeue(key) {
    if (this.phase !== 'play') return;
    const mine = this.buildings.filter((b) => b.alive && b.faction === PLAYER);
    let hit = mine.find((b) => b.queue.lastIndexOf(key) >= 0);
    if (hit) hit.queue.splice(hit.queue.lastIndexOf(key), 1);
    else {
      hit = mine.find((b) => b.building === key);
      if (!hit) return;
      hit.building = null; hit.progress = 0;
    }
    const cost = UNITS[key].cost;
    this.beats[PLAYER] += cost;
    this.ctx.audio.sfx('click');
    this.ctx.ui.toast(`${UNITS[key].name} cancelled: ${cost} ♪ back.`, 1400);
    this._statsUI();
  }

  _pickTrainer(faction, key) {
    let best = null, bl = Infinity;
    for (const b of this.buildings) {
      if (b.faction !== faction || !b.alive || !b.def.trains.includes(key)) continue;
      const load = b.queue.length + (b.building ? 1 : 0);
      if (load < bl) { bl = load; best = b; }
    }
    return best;
  }

  _queued(faction) {
    let n = 0;
    for (const b of this.buildings) if (b.faction === faction && b.alive) n += b.queue.length + (b.building ? 1 : 0);
    return n;
  }

  /** A faction's modifier set from its techs (data: TECHS[k].mods). */
  _recalcMods(f) {
    const m = { ...BASE_MODS };
    for (const k of this.techs[f]) {
      for (const [stat, v] of Object.entries(TECHS[k].mods ?? {})) {
        if (stat === 'carry') m.carry = Math.max(m.carry, v);
        else if (stat === 'healR') m.healR += v;
        else m[stat] *= v;
      }
    }
    this.mods[f] = m;
  }

  _buyTech(f, key) {
    const t = TECHS[key];
    if (!t || this.phase !== 'play' || this.techs[f].has(key)) return false;
    const say = f === PLAYER ? (msg) => this.ctx.ui.toast(msg) : () => {};
    if (t.needs && !this.techs[f].has(t.needs)) { say(`${t.name} needs ${TECHS[t.needs].name} first.`); return false; }
    if (this.beats[f] < t.cost) { say(`Need ${t.cost} ♪ for ${t.name}.`); return false; }
    this.beats[f] -= t.cost;
    this.techs[f].add(key);
    const oldHp = this.mods[f].bHp;
    this._recalcMods(f);
    const hpK = this.mods[f].bHp / oldHp;
    if (hpK !== 1) {
      for (const b of this.buildings) {
        if (!b.alive || b.faction !== f) continue;
        b.maxHp = Math.round(b.def.hp * this.mods[f].bHp);
        b.hp = Math.min(b.maxHp, b.hp * hpK);
      }
    }
    if (f === PLAYER) {
      this.ctx.audio.sfx('bless');
      this.ctx.ui.toast(`${t.name}: ${t.desc}`, 3000);
      this._buildTechs();
      this._statsUI();
    } else {
      this.ctx.ui.toast(`THE STATIC bought ${t.name}.`, 2200);
    }
    return true;
  }

  _togglePlace(key) {
    if (this.place === key) { this._cancelPlace(); return; }
    this._beginPlace(key);
  }

  _beginPlace(key) {
    if (this.phase !== 'play') return;
    const def = BUILDINGS[key];
    if (this.beats[PLAYER] < def.cost) { this.ctx.ui.toast(`Need ${def.cost} ♪ for ${def.name}.`); return; }
    this.place = key;
    this._ghostAt = null;
    const [w, h, d] = def.size ?? [def.r * 2, 4, def.r * 2];
    this.ghostBox.scale.set(w, h, d);
    this.ghostBox.position.y = h / 2;
    this.ghostRing.scale.setScalar(def.r + 1);
    this.ghost.visible = !IS_TOUCH;
    this.ctx.ui.toast(IS_TOUCH
      ? `Tap your half to place the ${def.name}, tap it again to build. Tap ${def.name === 'SPEAKER TOWER' ? 'TOWER' : def.name} again to cancel.`
      : `Click your half of the field to raise the ${def.name}. Right-click or Esc cancels.`, 3600);
    this._statsUI();
  }

  _cancelPlace() {
    if (!this.place) return;
    this.place = null;
    this._ghostAt = null;
    this.ghost.visible = false;
    this._statsUI();
  }

  /** Why a building cannot go at p (a sentence for the toast), or null when it fits. */
  _canPlace(key, p, faction = PLAYER) {
    const def = BUILDINGS[key];
    const side = faction === PLAYER ? 1 : -1;
    if (p.z * side < BUILD_MIN_Z) return 'Build on your own half, nearer your Main Stage.';
    if (Math.abs(p.x) > BOUND_X - 4 || Math.abs(p.z) > BOUND_Z - 4) return 'Too close to the edge of the field.';
    for (const b of this.buildings) {
      if (!b.alive) continue;
      const R = (b.def.footR ?? b.def.r) + def.r + 1;
      if ((b.group.position.x - p.x) ** 2 + (b.group.position.z - p.z) ** 2 < R * R) return 'Too close to another building.';
    }
    for (const n of this.nodes) {
      if (n.amount <= 0) continue;
      const R = NODE_R + def.r + 2.4;
      if ((n.group.position.x - p.x) ** 2 + (n.group.position.z - p.z) ** 2 < R * R) return 'Keep the beat nodes clear.';
    }
    return null;
  }

  /** The ground point under the pointer, snapped to the 2-u build grid. */
  _placeAt(cx, cy) {
    const p = this._pickGround(cx, cy);
    if (!p) return null;
    p.x = Math.round(p.x / 2) * 2;
    p.z = Math.round(p.z / 2) * 2;
    return p;
  }

  /** Mouse: one click builds. Touch: the first tap parks the ghost, a second
   *  tap on it builds (a finger has no hover to preview with). */
  _placeBuilding(cx, cy, touch) {
    const key = this.place;
    const def = BUILDINGS[key];
    let p = this._placeAt(cx, cy);
    if (!p) return;
    if (touch) {
      const armed = this._ghostAt && Math.hypot(this._ghostAt.x - p.x, this._ghostAt.z - p.z) < def.r + 1.5;
      if (!armed) {
        this._ghostAt = p;
        this.ghost.visible = true;
        const why = this._canPlace(key, p);
        if (why) this.ctx.ui.toast(why, 1800);
        return;
      }
      p = this._ghostAt;
    }
    const why = this._canPlace(key, p);
    if (why) { this.ctx.ui.toast(why, 1800); return; }
    if (this.beats[PLAYER] < def.cost) { this.ctx.ui.toast(`Need ${def.cost} ♪ for ${def.name}.`); this._cancelPlace(); return; }
    this.beats[PLAYER] -= def.cost;
    const b = this._addBuilding(PLAYER, key, p);
    this._fx(b.group.position, 2, { count: 40, colors: [0x35e0ff, 0x7cffbd], speed: 6, life: 1, size: 1.2 });
    this.decals.add('ring', b.group.position.x, b.group.position.z, { r0: 1, r1: (b.def.footR ?? b.def.r) + 5, life: 0.7, color: 0x7cffbd, k: 0.9 });
    this.ctx.audio.sfx('pop');
    this._cancelPlace();
    this._statsUI();
  }

  _updateBuilding(b, dt) {
    if (!b.alive) return;
    if (!b.building && b.queue.length) { b.building = b.queue.shift(); b.progress = 0; }
    if (b.building) {
      b.progress += dt / UNITS[b.building].build;
      if (b.progress >= 1) {
        const key = b.building;
        b.building = null; b.progress = 0;
        // out of the door facing the rally point, then walk there
        const bp = b.group.position;
        const dir = this._tmp.set(b.rally.x - bp.x, 0, b.rally.z - bp.z);
        if (dir.lengthSq() < 1e-4) dir.set(0, 0, -Math.sign(bp.z || 1));
        dir.normalize();
        const out = (b.def.footR ?? b.def.r) + 1.6;
        const spot = new THREE.Vector3(bp.x + dir.x * out + rand(-1.5, 1.5), 0, bp.z + dir.z * out + rand(-1.5, 1.5));
        const u = this._spawnUnit(b.faction, key, spot);
        if (u) {
          const st = this.stats[b.faction];
          st.trained++;
          st.trainedBy[key] = (st.trainedBy[key] ?? 0) + 1;
          this._fx(u.group.position, 1.5, { count: 20, colors: [FACTION[b.faction].color, 0xffffff], speed: 4, life: 0.7, size: 1 });
          this.decals.add('ring', u.group.position.x, u.group.position.z, { r0: 0.5, r1: 2.6, life: 0.45, color: FACTION[b.faction].color, k: 0.8 });
          if (b.faction === PLAYER) this.ctx.audio.sfx('pop');
          if (u.def.role === 'worker') u.gather = b.rallyNode?.amount > 0 ? b.rallyNode : this._pickNode(u);
          else {
            u.moveTo = this._freeSpot(b.rally.clone().add(new THREE.Vector3(rand(-3, 3), 0, rand(-2, 2))), u.def.r);
            u.attackMove = true;
          }
        }
      }
    }
    // SPEAKER TOWER and MAIN STAGE: fire at the nearest enemy in range (scan 4x/s when idle)
    const A = b.def.attack;
    if (A) {
      b.cd -= dt;
      if (b.cd <= 0) {
        const range = A.range * this.mods[b.faction].range;
        const tgt = this._nearestEnemyFrom(b.group.position, b.faction, range + b.def.r + 2);
        if (tgt && this._gap(b, tgt) <= range) {
          b.cd = A.cd;
          this._fireProjectile(b, tgt, { dmg: A.dmg, proj: A.proj, aoe: 0, role: A.role });
        } else b.cd = 0.25;
      }
    }
  }

  // ============================================================
  //  TARGETING
  // ============================================================
  /**
   * The node a roadie should mine: nearest live node, plus 12 u of "distance"
   * per roadie of its side already on it, skipping nodes at NODE_CROWD. Dry
   * nodes are never picked (they trapped every roadie before), so this
   * returns null only once the whole field is dry.
   */
  _pickNode(u) {
    const pos = u.group.position;
    let best = null, bs = Infinity, near = null, nd = Infinity;
    for (const n of this.nodes) {
      if (n.amount <= 0) continue;
      let crowd = 0;
      for (const o of this.units) if (o !== u && o.alive && o.gather === n && o.faction === u.faction) crowd++;
      const d = pos.distanceTo(n.group.position);
      if (d < nd) { nd = d; near = n; }
      if (crowd >= NODE_CROWD) continue;
      const s = d + 12 * crowd;
      if (s < bs) { bs = s; best = n; }
    }
    return best ?? near;
  }

  _nodeAt(p) {
    for (const n of this.nodes) if (n.amount > 0 && p.distanceTo(n.group.position) < 4) return n;
    return null;
  }

  _nearestDepot(faction, pos) {
    let best = null, bd = Infinity;
    for (const b of this.buildings) {
      if (b.faction !== faction || !b.alive || !b.def.depot) continue;
      const d = pos.distanceToSquared(b.group.position); if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  _nearestEnemy(u, maxDist) { return this._nearestEnemyFrom(u.group.position, u.faction, maxDist); }

  _nearestEnemyFrom(from, faction, maxDist) {
    let best = null, bd = maxDist * maxDist;
    for (const o of this.units) {
      if (o.faction === faction || !o.alive) continue;
      const d = from.distanceToSquared(o.group.position); if (d < bd) { bd = d; best = o; }
    }
    for (const b of this.buildings) {
      if (b.faction === faction || !b.alive) continue;
      const d = from.distanceToSquared(b.group.position); if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  /**
   * A combatant's automatic target: re-scanned 3-4x/s instead of every frame
   * (the full scan is O(units)); kept while it stays within aggro.
   */
  _autoTarget(u, dt) {
    u.acqT -= dt;
    const cur = u.auto;
    if (u.acqT > 0) {
      if (!cur) return null;
      if (cur.alive) {
        const lim = u.def.aggro + (cur.isBuilding ? cur.def.r : 0) + 3;
        if (u.group.position.distanceToSquared(cur.group.position) <= lim * lim) return cur;
      }
    }
    u.acqT = 0.25 + Math.random() * 0.1;
    u.auto = this._nearestEnemy(u, u.def.aggro);
    return u.auto;
  }

  _gap(a, b) { return a.group.position.distanceTo(b.group.position) - a.def.r - b.def.r; }

  /**
   * Everything units steer around: live buildings and live beat nodes.
   * Collected once per sim frame into reused records (the steering loop
   * reads it twice per unit, so no per-frame garbage).
   */
  _collectObstacles() {
    const list = this._obs ?? (this._obs = []);
    let n = 0;
    const put = (o, pos, r) => {
      const e = list[n] ?? (list[n] = { o: null, pos: null, r: 0 });
      e.o = o; e.pos = pos; e.r = r; n++;
    };
    for (const b of this.buildings) if (b.alive) put(b, b.group.position, b.def.footR ?? b.def.r);
    for (const nd of this.nodes) if (nd.amount > 0) put(nd, nd.group.position, NODE_R);
    list.length = n;
    return list;
  }

  // ============================================================
  //  COMBAT
  // ============================================================
  /** Damage with the counter table: projectiles and melee pass their role.
   *  `src` (the attacker, display only) and `quiet` (an AoE shows one total)
   *  steer the floating numbers. Returns the damage dealt. */
  _damage(target, dmg, fromFaction, fromRole = null, src = null, quiet = false) {
    if (!target.alive) return 0;
    let mul = this.mods[fromFaction].dmg * (fromFaction === ENEMY ? this.hype : 1);
    if (fromRole) mul *= counterMul(fromRole, target.key, !!target.isBuilding);
    const dealt = Math.min(target.hp, dmg * mul);
    target.hp -= dmg * mul;
    target.hitFlash = HIT_FLASH;
    if (!quiet && (this.selected.has(target) || (src && this.selected.has(src)) || (target.isBuilding && dealt >= 20))) {
      this._dmgNumber(target.group.position, target.isBuilding ? target.barY - 1 : target.barY, dealt, target.faction === PLAYER ? 'hurt' : '');
    }
    if (target.faction === PLAYER) this._maybeAlert(target);
    if (target.hp <= 0) {
      target.hp = 0;
      if (target.isBuilding) this._destroyBuilding(target, fromFaction);
      else this._killUnit(target, fromFaction);
    }
    return dealt;
  }

  /** Off-screen damage to YOUR BAND: a minimap ping, a toast and a blip,
   *  at most one every ALERT_GAP s. Space jumps to it. */
  _maybeAlert(o) {
    if (this.time - this._alertT < ALERT_GAP) return;
    const s = this._toScreen(o.group.position, 1);
    if (s && s.x >= 0 && s.x <= innerWidth && s.y >= 0 && s.y <= innerHeight) return;
    this._alertT = this.time;
    const p = o.group.position;
    this.lastAlert = { x: p.x, z: p.z };
    this.minimap?.ping(p.x, p.z);
    const how = IS_TOUCH ? 'tap the red ping on the map' : 'Space jumps there';
    this.ctx.ui.toast(o.isBuilding ? `Your ${o.def.name} is under attack! (${how})` : `Your band is under attack! (${how})`, 2400);
    this.ctx.audio.sfx('talk');
  }

  _killUnit(u, by = null) {
    u.alive = false;
    this.pop[u.faction]--;
    this.stats[u.faction].lost++;
    if (by) this.stats[by].kills++;
    for (const r of this.rules) r.unitKilled?.(u);
    // _updateBars skips the dead, so a hit flash would freeze on the corpse
    if (u.hitFlash > 0) { u.hitFlash = 0; this._flashUnit(u, 0); }
    this._fx(u.group.position, u.pickY ?? 1.2, u.def.boss ? FX.bossDeath[u.faction] : FX.death[u.faction]);
    this.decals.add('ring', u.group.position.x, u.group.position.z, { r0: 0.6, r1: u.def.boss ? 9 : 3.2, life: 0.5, color: FACTION[u.faction].color, k: 0.8 });
    // out of the sim at once; the figure plays a 0.6 s fall, then goes
    this._corpses.push({ u, t: 0 });
    this._deselect(u);
    if (u.faction === PLAYER && this.band?.[u.key]) { this.band[u.key].duck = 0.6; this._bandT = 0; }
  }

  _destroyBuilding(b, by = null) {
    b.alive = false;
    if (by) this.stats[by].razed++;
    this.ctx.audio.sfx('boomhit');
    const p = b.group.position;
    const col = FACTION[b.faction].color;
    this._fx(p, 3, { count: 90, colors: [col, 0xffd76e, 0xffffff], speed: 12, life: 1.6, up: 6, size: 2.2 });
    this.decals.add('ring', p.x, p.z, { r0: 2, r1: b.def.isMain ? 26 : 16, life: 0.9, color: 0xffd76e, k: 1 });
    this.decals.add('glow', p.x, p.z, { r0: 8, r1: b.def.isMain ? 22 : 14, life: 1.2, color: col, k: 0.6 });
    this._lightFlash(p, 5, { color: 0xffc27a, intensity: b.def.isMain ? 1400 : 800, distance: b.def.isMain ? 60 : 40, duration: 0.8 });
    if (this.selBuilding === b) this.selBuilding = null;
    // the Main Stage's sign flickers out on its own copy of the neon
    if (b.def.isMain && b.group.userData.neon) {
      const m = b.group.userData.neon.material.clone();
      m.userData = {};                 // clone() copied `shared`: this copy is ours to free
      b.group.userData.neon.material = m;
      b.group.userData.flicker = m;
    }
    this._wrecks.push({ b, t: 0, tilt: (Math.random() < 0.5 ? -1 : 1) * 0.3, bursts: 1 });
    // the queue dies with it: refund nothing (the AoE rule), but the enemy AI
    // notices a lost studio on its next tick and rebuilds (NORMAL and up)
  }

  /** Fallen units tip over and sink (0.6 s), wrecked buildings collapse
   *  into the deck (1.4 s) with staggered blasts, then both are freed. */
  _updateRemains(dt) {
    const C = this._corpses;
    for (let i = C.length - 1; i >= 0; i--) {
      const c = C[i];
      c.t += dt;
      if (c.t >= CORPSE_T) { this.entities.remove(c.u.group); disposeRig(c.u.rig); C.splice(i, 1); continue; }
      c.u.rig.die?.(c.t / CORPSE_T);
    }
    const W = this._wrecks;
    for (let i = W.length - 1; i >= 0; i--) {
      const w = W[i], g = w.b.group;
      w.t += dt;
      if (w.t >= WRECK_T) { this.entities.remove(g); this._disposeObj(g); W.splice(i, 1); continue; }
      const k = w.t / WRECK_T, e = k * k;
      g.position.y = -3.2 * e;
      g.rotation.z = w.tilt * e;
      if (w.bursts < 3 && w.t >= w.bursts * 0.45) {
        w.bursts++;
        const p = g.position;
        this._fx(this._tmp.set(p.x + rand(-2.5, 2.5), 0, p.z + rand(-2.5, 2.5)), rand(2, 5), { count: 40, colors: [FACTION[w.b.faction].color, 0xffd76e, 0xffffff], speed: 9, life: 1.1, up: 4, size: 1.8 });
        this.decals.add('glow', p.x, p.z, { r0: 5, r1: 10, life: 0.6, color: 0xffb060, k: 0.45 });
      }
      const f = g.userData.flicker;
      if (f) f.emissiveIntensity = Math.random() < 0.35 + 0.5 * k ? 0.05 : 2.4 * (1 - k);
      for (const c of g.userData.cones ?? []) c.material.uniforms.uOpacity.value = 0.03 * (1 - k) * (Math.random() < 0.3 ? 0.2 : 1);
    }
  }

  /** A pooled light flash (HIGH and up, and only near the view) plus an
   *  additive floor glow that stands in for it everywhere. */
  _lightFlash(pos, y, opts) {
    const e = this.ctx.engine;
    if (this._fxOn && e.flash) {
      const s = this._toScreen(pos, y);
      if (s && s.x > -200 && s.x < innerWidth + 200 && s.y > -200 && s.y < innerHeight + 200) {
        e.flash(this._tmp2.set(pos.x, y, pos.z), opts);
      }
    }
  }

  /** GRAPHICS seam: every particle burst goes through here (pos + y offset).
   *  A spark is SPARK_K × opts.size world units at the home view. Measured
   *  at 1600x900 around the field centre: a hit (0.9) ~7 px, a death (1.4)
   *  ~11 px, a DIVA blast (1.2) ~9 px, a wrecked building (2.2) ~20 px;
   *  the soft dot's visible core is ~60% of that. Past the home distance it
   *  grows with the camera, so a burst keeps its size on screen out to 2.2x. */
  _fx(pos, y, opts) {
    const d = this.controls ? this.controls.getDistance() : HOME_D;
    this.sparks.spawn(this._tmp.set(pos.x, y, pos.z), opts, SPARK_K * clamp(d / HOME_D, 0.8, 2.2));
  }

  /** GRAPHICS seam: a unit's hit flash, k = 1 at the hit fading to 0. */
  _flashUnit(u, k) {
    u.rig?.flash?.(k);
  }

  _projMatFor(color) {
    let m = this._projMat.get(color);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 3.2 });
      m.userData.shared = true;
      this._projMat.set(color, m);
    }
    return m;
  }

  /** GRAPHICS seam: a homing shot from a unit or tower (pooled meshes, no
   *  per-shot allocation). WOBBLER: a sound-wave ring that widens on its
   *  way; towers and stages: a stretched bolt; DIVA: a shell lobbed on an
   *  arc, with a red ring on the ground under its target the whole flight. */
  _fireProjectile(src, target, spec) {
    const kind = spec.aoe > 0 ? 'shell' : spec.role === 'ranged' ? 'wave' : 'bolt';
    const mesh = this._projFree.pop() ?? new THREE.Mesh(this._projGeo.bolt, this._projMatFor(spec.proj));
    mesh.geometry = this._projGeo[kind];
    mesh.material = this._projMatFor(spec.proj);
    mesh.scale.set(1, 1, kind === 'bolt' ? 3.2 : 1);
    mesh.rotation.set(0, 0, 0);
    const sp = src.group.position;
    mesh.position.set(sp.x, src.isBuilding ? (src.def.muzzleY ?? 3) : (src.pickY ?? 1.4) + 0.2, sp.z);
    mesh.visible = true;
    mesh.userData.noShadow = true;
    this.scene.add(mesh);
    const tp = target.group.position;
    const d0 = Math.hypot(tp.x - sp.x, tp.z - sp.z);
    const p = {
      mesh, target, faction: src.faction, dmg: spec.dmg, aoe: spec.aoe ?? 0, role: spec.role, src,
      speed: kind === 'shell' ? 34 : 46, color: spec.proj, kind,
      y0: mesh.position.y, went: 0, arc: kind === 'shell' ? Math.min(9, 2 + d0 * 0.28) : 0, tele: null,
    };
    if (kind === 'shell') p.tele = this.decals.hold('ring', tp.x, tp.z, { r0: spec.aoe + 0.6, color: 0xff3050, k: 0.5 });
    this.projectiles.push(p);
    if (kind === 'shell' && src.faction === PLAYER) this.ctx.audio.sfx('meteor', { gain: 0.5 });
  }

  _freeProjectile(p) {
    this.scene.remove(p.mesh);
    this._projFree.push(p.mesh);
    if (p.tele) { p.tele.dead = true; p.tele = null; }
  }

  _updateProjectiles(dt) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      const alive = p.target.alive;
      const dest = alive ? p.target.group.position : p.mesh.position;
      const lob = p.kind === 'shell';
      // a shell homes on the ground plane and rides its arc on top; the
      // others fly straight at the target's middle
      this._tmp.copy(dest).setY(lob ? p.mesh.position.y : (p.target.pickY ?? 1.4)).sub(p.mesh.position);
      const dist = this._tmp.length();
      if (!alive || dist < 1.2) {
        if (alive) {
          if (p.aoe > 0) {
            const c = p.target.group.position;
            // the target takes the full shell; the splash around it 60% at
            // the centre down to 30% at the rim, so a blob still hurts but
            // one volley no longer deletes a whole squad
            let total = 0;
            for (let li = 0; li < 2; li++) {
              const list = li ? this.buildings : this.units;
              for (const o of list) {
                if (o.faction === p.faction || !o.alive) continue;
                const reach = p.aoe + o.def.r, d = o.group.position.distanceTo(c);
                if (d > reach) continue;
                total += this._damage(o, o === p.target ? p.dmg : p.dmg * (0.6 - 0.3 * (d / reach)), p.faction, p.role, p.src, true);
              }
            }
            this._dmgNumber(c, 2.6, total, p.faction === ENEMY ? 'hurt big' : 'big');
            this._fx(c, 1, projFx(p.color).blast);
            this.decals.add('ring', c.x, c.z, { r0: 0.8, r1: p.aoe + 3, life: 0.45, color: p.color, k: 0.7 });
            this.decals.add('glow', c.x, c.z, { r0: p.aoe, r1: p.aoe + 2, life: 0.4, color: 0xff9a70, k: 0.28 });
          } else {
            this._damage(p.target, p.dmg, p.faction, p.role, p.src);
            this._fx(p.mesh.position, p.mesh.position.y, projFx(p.color).impact);
          }
        }
        this._freeProjectile(p);
        this.projectiles.splice(i, 1);
        continue;
      }
      const step = Math.min(1, (p.speed * dt) / dist);
      this._tmp.multiplyScalar(step);
      p.mesh.position.add(this._tmp);
      p.went += dist * step;
      const s = p.went / (p.went + Math.max(0, dist - dist * step));   // flight progress 0 → 1
      if (lob) {
        p.mesh.position.y = p.y0 + (1.4 - p.y0) * s + p.arc * 4 * s * (1 - s);
        if (p.tele && alive) {
          p.tele.x = dest.x; p.tele.z = dest.z;
          p.tele.k = 0.3 + 0.4 * s + 0.12 * Math.sin(this.time * 18);
        }
        if (this._tier?.name !== 'medium') this._fx(p.mesh.position, p.mesh.position.y, projFx(p.color).trail);
      } else {
        p.mesh.lookAt(dest.x, p.target.pickY ?? 1.4, dest.z);
        if (p.kind === 'wave') p.mesh.scale.setScalar(0.45 + 1.1 * s);
      }
      // an enemy shot flying through the fog stays hidden like its shooter
      if (p.faction === ENEMY && this.fow.enabled) {
        p.mesh.visible = this.fow.visibleAt(p.mesh.position.x, p.mesh.position.z);
      }
    }
  }

  // ============================================================
  //  UNIT SIM
  // ============================================================
  _updateUnit(u, dt) {
    if (!u.alive) return;
    const def = u.def, mods = this.mods[u.faction];
    const pos = u.group.position;
    let moveTarget = null, anim = 'idle', exempt = null;
    u.cd -= dt;
    if (u.target && !u.target.alive) u.target = null;   // never hold a dead reference

    if (def.role === 'healer') {
      // ---- healer: mends the most hurt ally in reach, walks toward hurt
      // allies nearby, and on an attack order shadows the troops sent there
      u.healCd -= dt;
      const healR = def.healR + mods.healR;
      let patient = null, worst = 0, near = null, nd = (healR * 2) ** 2;
      for (const o of this.units) {
        if (o.faction !== u.faction || !o.alive || o === u) continue;
        const miss = o.maxHp - o.hp;
        if (miss <= 0.5) continue;
        const d2 = pos.distanceToSquared(o.group.position);
        if (d2 <= healR * healR && miss > worst) { worst = miss; patient = o; }
        if (d2 < nd) { nd = d2; near = o; }
      }
      if (patient && u.healCd <= 0) {
        patient.hp = Math.min(patient.maxHp, patient.hp + def.heal * mods.heal);
        u.healCd = def.healCd;
        this._fx(patient.group.position, patient.pickY ?? 1.6, FX.heal);
        if (this.selected.has(patient) || this.selected.has(u)) this._dmgNumber(patient.group.position, patient.barY, def.heal * mods.heal, 'heal');
        anim = 'sing';
      }
      if (u.moveTo) {
        moveTarget = u.moveTo;
        if (pos.distanceTo(u.moveTo) < 1.6) u.moveTo = null;
      } else if (u.target) {
        let buddy = null, bd = Infinity;
        for (const o of this.units) {
          if (o.faction !== u.faction || !o.alive || o === u || o.def.role === 'healer') continue;
          if (o.target !== u.target && o.auto !== u.target) continue;
          const d2 = pos.distanceToSquared(o.group.position);
          if (d2 < bd) { bd = d2; buddy = o; }
        }
        if (!buddy) u.target = null;
        else if (Math.sqrt(bd) > healR * 0.7) moveTarget = buddy.group.position;
      } else if (patient && pos.distanceTo(patient.group.position) > healR * 0.8) moveTarget = patient.group.position;
      else if (!patient && near) moveTarget = near.group.position;
    } else if (def.role === 'worker' && !u.target) {
      // ---- worker: mine → carry → deliver; a dry node sends the load home
      if (u.gather && u.gather.amount <= 0) { u.gather = null; if (u.carry > 0) u.deliver = true; }
      if (!u.gather && !u.moveTo) {
        u.pickT -= dt;
        if (u.pickT <= 0) { u.pickT = 1; u.gather = this._pickNode(u); }
      }
      const cap = mods.carry;
      if (u.moveTo) {
        moveTarget = u.moveTo;
        if (pos.distanceTo(u.moveTo) < 1.6) u.moveTo = null;
      } else if (u.carry > 0 && (u.carry >= cap || u.deliver || !u.gather)) {
        const depot = this._nearestDepot(u.faction, pos);
        if (depot) {
          moveTarget = depot.group.position; exempt = depot;
          if (this._gap(u, depot) < 1.6) {
            this.beats[u.faction] += u.carry;
            this.stats[u.faction].mined += u.carry;
            u.carry = 0; u.deliver = false;
            if (u.faction === PLAYER) this.ctx.audio.sfx('pickup', { gain: 0.4 });
          }
        }
      } else if (u.gather) {
        const np = u.gather.group.position;
        exempt = u.gather;
        if (pos.distanceTo(np) > 3) moveTarget = np;
        else {
          anim = 'work';
          const take = Math.min(MINE_RATE * dt, cap - u.carry, u.gather.amount);
          u.carry += take; u.gather.amount -= take;
        }
      } else if (u.faction === PLAYER && !this._dryToasted && this.nodes.every((n) => n.amount <= 0)) {
        this._dryToasted = true;
        this.ctx.ui.toast('Every beat node is dry.', 2600);
      }
    } else {
      // ---- combatants (and roadies given an attack order). A plain move
      // ignores enemies until it arrives (so units can retreat); an
      // attack-move, the production rally and AI waves fight on the way.
      let tgt = u.target;
      if (!tgt && def.aggro > 0 && (!u.moveTo || u.attackMove)) tgt = this._autoTarget(u, dt);
      if (tgt) {
        if (tgt.isBuilding) exempt = tgt;
        const range = def.range * (def.role === 'ranged' || def.role === 'artillery' ? mods.range : 1);
        if (this._gap(u, tgt) <= range) {
          this._faceTo(u, tgt.group.position, dt);
          if (u.cd <= 0) {
            u.cd = def.cd;
            if (def.proj) this._fireProjectile(u, tgt, { dmg: def.dmg, proj: def.proj, aoe: def.aoe ?? 0, role: def.role });
            else {
              this._damage(tgt, def.dmg, u.faction, def.role, u);
              if (tgt.alive || tgt.isBuilding) this._fx(tgt.group.position, tgt.pickY ?? 1.4, FX.hit[u.faction]);
            }
          }
          anim = 'work';
        } else moveTarget = tgt.group.position;
      } else if (u.moveTo) {
        moveTarget = u.moveTo;
        if (pos.distanceTo(u.moveTo) < 1.8) { u.moveTo = null; u.attackMove = false; }
      }
    }

    this._steer(u, moveTarget, exempt, dt);

    const spd = Math.hypot(u.vel.x, u.vel.z);
    if (spd > 0.4) { this._faceTo(u, this._tmp.copy(pos).add(u.vel), dt); if (anim === 'idle') anim = 'walk'; }
    u.anim = anim;
    const rs = this._rs;
    rs.anim = anim; rs.speed = spd; rs.beat = this._beat;
    u.rig.update(dt, rs);
  }

  /**
   * Seek + separation + obstacle avoidance: within 2 u of a building or a
   * live node a unit is pushed out along the normal and, when heading into
   * it, slides along the tangent, so columns flow around bases instead of
   * walking through them. The obstacle it is working on (its target
   * building, the depot it delivers to, the node it mines) is exempt.
   */
  _steer(u, moveTarget, exempt, dt) {
    const def = u.def, speed = def.speed * this.mods[u.faction].speed;
    const pos = u.group.position;
    const desired = this._tmp2.set(0, 0, 0);
    if (moveTarget) {
      desired.set(moveTarget.x - pos.x, 0, moveTarget.z - pos.z);
      const d = desired.length();
      if (d > 0.001) desired.multiplyScalar(speed / d);
    }
    const sx = desired.x, sz = desired.z, moving = moveTarget !== null;

    // separation from neighbours: only the 3x3 grid cells around the unit
    // (a cell is wider than any separation radius), not the whole army
    let sepx = 0, sepz = 0;
    const G = this._grid ?? this._buildGrid(), us = this.units;
    const gx = clamp(Math.floor((pos.x + BOUND_X) / G.cell), 0, G.w - 1);
    const gz = clamp(Math.floor((pos.z + BOUND_Z) / G.cell), 0, G.h - 1);
    for (let cz = Math.max(0, gz - 1); cz <= Math.min(G.h - 1, gz + 1); cz++) {
      for (let cx = Math.max(0, gx - 1); cx <= Math.min(G.w - 1, gx + 1); cx++) {
        for (let j = G.head[cz * G.w + cx]; j >= 0; j = G.next[j]) {
          const o = us[j];
          if (o === u || !o?.alive) continue;
          const dx = pos.x - o.group.position.x;
          const dz = pos.z - o.group.position.z;
          const rr = def.r + o.def.r + 0.35;
          if (dx > rr || dx < -rr || dz > rr || dz < -rr) continue;
          const dd = dx * dx + dz * dz;
          if (dd < rr * rr && dd > 0.0001) { const inv = 1 / Math.sqrt(dd); sepx += dx * inv; sepz += dz * inv; }
        }
      }
    }
    desired.x += sepx * speed * 0.5;
    desired.z += sepz * speed * 0.5;

    // obstacles
    const obs = this._obs ?? this._collectObstacles();
    for (const ob of obs) {
      if (ob.o === exempt) continue;
      const dx = pos.x - ob.pos.x, dz = pos.z - ob.pos.z;
      const lim = ob.r + def.r + 0.4 + 2;
      const d2 = dx * dx + dz * dz;
      if (d2 >= lim * lim || d2 < 1e-6) continue;
      const d = Math.sqrt(d2), nx = dx / d, nz = dz / d, k = (lim - d) / 2;
      desired.x += nx * k * speed; desired.z += nz * k * speed;
      if (moving && sx * nx + sz * nz < 0) {
        const tx = -nz, tz = nx, s = sx * tx + sz * tz >= 0 ? 1 : -1;
        desired.x += tx * s * 0.6 * speed; desired.z += tz * s * 0.6 * speed;
      }
    }

    u.vel.x = damp(u.vel.x, desired.x, 10, dt);
    u.vel.z = damp(u.vel.z, desired.z, 10, dt);
    pos.x = clamp(pos.x + u.vel.x * dt, -BOUND_X, BOUND_X);
    pos.z = clamp(pos.z + u.vel.z * dt, -BOUND_Z, BOUND_Z);

    // never inside a footprint (the exempt one allows the unit's own radius only)
    for (const ob of obs) {
      const R = ob.r + def.r + (ob.o === exempt ? 0 : 0.4);
      const dx = pos.x - ob.pos.x, dz = pos.z - ob.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= R * R) continue;
      const d = Math.sqrt(d2) || 1e-3;
      pos.x = ob.pos.x + (dx / d) * R;
      pos.z = ob.pos.z + (dz / d) * R;
    }
  }

  /** The separation grid: 4-u cells over the field, rebuilt once per sim
   *  frame as linked lists in two typed arrays (no garbage). */
  _buildGrid() {
    const G = this._grid ?? (this._grid = { cell: 4, w: 0, h: 0, head: null, next: new Int32Array(256) });
    const w = Math.ceil((2 * BOUND_X) / G.cell) + 1, h = Math.ceil((2 * BOUND_Z) / G.cell) + 1;
    if (!G.head || G.w !== w || G.h !== h) { G.head = new Int32Array(w * h); G.w = w; G.h = h; }
    G.head.fill(-1);
    const us = this.units, n = us.length;
    if (G.next.length < n) G.next = new Int32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const u = us[i];
      if (!u.alive) continue;
      const cx = clamp(Math.floor((u.group.position.x + BOUND_X) / G.cell), 0, w - 1);
      const cz = clamp(Math.floor((u.group.position.z + BOUND_Z) / G.cell), 0, h - 1);
      const c = cz * w + cx;
      G.next[i] = G.head[c];
      G.head[c] = i;
    }
    return G;
  }

  _faceTo(u, worldPos, dt) {
    const a = Math.atan2(worldPos.x - u.group.position.x, worldPos.z - u.group.position.z);
    let diff = a - u.heading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    u.heading += diff * Math.min(1, dt * 12);
    u.group.rotation.y = u.heading;
  }

  // ============================================================
  //  ENEMY AI — SKIRMISH: mines, trains, counter-picks, rebuilds,
  //  defends, buys upgrades and sends RA3-style waves. Every curve comes
  //  from the chosen difficulty and is capped.
  // ============================================================
  _enemyAI(dt) {
    const D = this.diff;
    this.hype = D.hype(this.time);
    const main = this._mainOf[ENEMY];
    if (!main || !main.alive) return;
    // AI economy assist (a standard RTS-AI bonus so THE STATIC keeps pressure)
    this.beats[ENEMY] += D.assist(this.time) * dt;
    this.ai.tick -= dt;
    if (this.ai.tick <= 0) { this.ai.tick = D.aiTick ?? 2.2; this._aiEconomy(); }
    this._aiDefend(dt);
    this._aiWaves(dt);
  }

  _aiEconomy() {
    const D = this.diff;
    let workers = 0;
    for (const u of this.units) if (u.alive && u.faction === ENEMY && u.def.role === 'worker') workers++;
    for (const b of this.buildings) {
      if (!b.alive || b.faction !== ENEMY) continue;
      for (const k of b.queue) if (k === 'roadie') workers++;
      if (b.building === 'roadie') workers++;
    }
    // at most two orders per building: beats sunk in a long queue could not
    // pay for a rebuild, a tower or an upgrade
    const free = (st) => st && st.queue.length + (st.building ? 1 : 0) < 2;
    if (this.pop[ENEMY] + this._queued(ENEMY) < UNIT_CAP) {
      if (workers < D.workers && this.beats[ENEMY] >= UNITS.roadie.cost) {
        const st = this._pickTrainer(ENEMY, 'roadie');
        if (free(st)) { this.beats[ENEMY] -= UNITS.roadie.cost; st.queue.push('roadie'); }
      } else {
        const key = D.counter ? this._counterPick() : this._roll([['thumper', 0.42], ['wobbler', 0.28], ['diva', 0.16], ['chorister', 0.14]]);
        const st = this._pickTrainer(ENEMY, key);
        if (free(st) && this.beats[ENEMY] >= UNITS[key].cost) { this.beats[ENEMY] -= UNITS[key].cost; st.queue.push(key); }
      }
    }
    // idle enemy workers go back to mining
    for (const u of this.units) {
      if (u.alive && u.faction === ENEMY && u.def.role === 'worker' && !u.gather && !u.moveTo && !u.target) u.gather = this._pickNode(u);
    }
    if (D.rebuild) this._aiRebuild();
    if (D.techs) this._aiTechs();
  }

  /** Weighted pick from [[key, weight], ...]. */
  _roll(pairs) {
    let sum = 0;
    for (const [, w] of pairs) sum += w;
    let r = Math.random() * sum;
    for (const [k, w] of pairs) { r -= w; if (r <= 0) return k; }
    return pairs[pairs.length - 1][0];
  }

  /**
   * HARD+: weigh each unit by how hard it hits the player's current army
   * (the COUNTERS table) against how hard that army hits it. Towers raise
   * the value of DIVAs (x2 vs buildings).
   */
  _counterPick() {
    const n = { melee: 0, ranged: 0, healer: 0, artillery: 0 };
    let total = 0, towers = 0;
    for (const u of this.units) if (u.alive && u.faction === PLAYER && n[u.def.role] !== undefined) { n[u.def.role]++; total++; }
    for (const b of this.buildings) if (b.alive && b.faction === PLAYER && b.key === 'tower') towers++;
    const base = [['thumper', 0.42], ['wobbler', 0.28], ['diva', 0.16], ['chorister', 0.14]];
    if (!total && !towers) return this._roll(base);
    const pairs = base.map(([k, w]) => {
      const role = UNITS[k].role;
      let edge = 0, risk = 0;
      for (const r of Object.keys(n)) {
        if (!n[r]) continue;
        const share = n[r] / total;
        edge += share * counterMul(role, ROLE_KEY[r], false);
        risk += share * counterMul(r, k, false);
      }
      if (!total) { edge = 1; risk = 1; }
      edge += towers * 0.15 * (counterMul(role, null, true) - 1);
      return [k, Math.max(w * 0.25, w * (edge / Math.max(0.5, risk)) ** 2)];
    });
    return this._roll(pairs);
  }

  /** NORMAL+: a lost STUDIO is rebuilt near home once 150 ♪ are banked,
   *  and a rich AI adds studios up to the difficulty's count. */
  _aiRebuild() {
    let studios = 0;
    for (const b of this.buildings) if (b.alive && b.faction === ENEMY && b.key === 'studio') studios++;
    const def = BUILDINGS.studio;
    const need = studios === 0 ? def.cost : studios < (this.diff.studios ?? 1) ? def.cost + 250 : Infinity;
    if (this.beats[ENEMY] < need) return;
    const home = this.layout.bases[ENEMY]?.studio ?? [22, -66];
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(home[0] + rand(-10, 10), 0, home[1] + rand(-4, 12));
      if (this._canPlace('studio', p, ENEMY)) continue;
      this.beats[ENEMY] -= def.cost;
      this._addBuilding(ENEMY, 'studio', p);
      return;
    }
  }

  /** HARD+: one upgrade every ~150 s once it can spare the beats. */
  _aiTechs() {
    this.ai.techT -= this.diff.aiTick ?? 2.2;
    if (this.ai.techT > 0) return;
    this.ai.techT = 150;
    for (const k of ['cases', 'armour', 'reverb', 'harmony']) {
      if (!this.techs[ENEMY].has(k) && this.beats[ENEMY] >= TECHS[k].cost + 150) { this._buyTech(ENEMY, k); return; }
    }
  }

  /** Units near the Static stage turn on intruders; HARD+ also raises a tower. */
  _aiDefend(dt) {
    this.ai.defendT -= dt;
    if (this.ai.defendT > 0) return;
    this.ai.defendT = 1;
    if (!this.diff.defend) return;
    const home = this._mainOf[ENEMY].group.position;
    let intruder = null, bd = 30 * 30;
    for (const u of this.units) {
      if (!u.alive || u.faction !== PLAYER) continue;
      const d2 = home.distanceToSquared(u.group.position);
      if (d2 < bd) { bd = d2; intruder = u; }
    }
    if (!intruder) {
      // the threat is gone: guards stop chasing and walk back home
      if (this.ai.alarm) {
        for (const u of this.units) {
          if (!u.alive || !u.guard) continue;
          u.guard = false;
          u.target = null;
          u.moveTo = this._freeSpot(new THREE.Vector3(home.x + rand(-10, 10), 0, home.z + rand(8, 16)), u.def.r);
          u.attackMove = true;
        }
      }
      this.ai.alarm = false;
      return;
    }
    for (const u of this.units) {
      if (u.alive && u.faction === ENEMY && u.def.role !== 'worker' && !u.wave && !u.target) { u.target = intruder; u.guard = true; }
    }
    if (this.diff.towers && !this.ai.alarm) this._aiTower(intruder);
    this.ai.alarm = true;
  }

  _aiTower(intruder) {
    const def = BUILDINGS.tower;
    if (this.beats[ENEMY] < def.cost + 60) return;
    if (this.buildings.filter((b) => b.alive && b.faction === ENEMY && b.key === 'tower').length >= 3) return;
    const home = this._mainOf[ENEMY].group.position;
    const dir = this._tmp.copy(intruder.group.position).sub(home).setY(0).normalize();
    for (let i = 0; i < 6; i++) {
      const a = rand(-0.6, 0.6);
      const p = new THREE.Vector3(
        home.x + (dir.x * Math.cos(a) - dir.z * Math.sin(a)) * rand(12, 18), 0,
        home.z + (dir.x * Math.sin(a) + dir.z * Math.cos(a)) * rand(12, 18));
      if (this._canPlace('tower', p, ENEMY)) continue;
      this.beats[ENEMY] -= def.cost;
      this._addBuilding(ENEMY, 'tower', p);
      return;
    }
  }

  _aiWaves(dt) {
    this.ai.wave -= dt;
    if (this.ai.wave > 0) return;
    const target = this._mainOf[PLAYER];
    const idle = this.units.filter((u) => u.alive && u.faction === ENEMY && u.def.role !== 'worker' && !u.target && !u.wave);
    if (idle.length < this.diff.waveMin || !target?.alive) { this.ai.wave = 6; return; }   // not enough yet: look again soon
    this.ai.wave = this.diff.waveEvery(this.time);
    // EASY and NORMAL send only part of the army; the rest stays home
    const strike = idle.slice(0, Math.max(this.diff.waveMin, Math.floor(this.diff.waveCap(this.time))));
    let x = 0, z = 0;
    for (const u of strike) {
      u.moveTo = this._freeSpot(target.group.position.clone(), u.def.r);
      u.attackMove = true; u.wave = true;
      x += u.group.position.x; z += u.group.position.z;
    }
    this.minimap?.ping(x / strike.length, z / strike.length);
    this.ctx.ui.toast(`THE STATIC is marching on your stage: ${strike.length} units!`, 2600);
  }

  // ---- STATIC STORM (rule surviveWaves calls these) ----
  /** Spawn wave n from the layout's gates; returns how many units came out. */
  _launchWave(n, o) {
    const gates = this.layout.gates ?? [[0, -88]];
    const S = this.diff.storm;
    const count = Math.max(1, Math.round((o.base + o.grow * (n - 1)) * S.size));
    this.hype = Math.min(S.hype, 1 + 0.04 * (n - 1));
    const pool = [['thumper', 1]];
    if (n >= 2) pool.push(['wobbler', 0.8]);
    if (n >= 4) pool.push(['diva', 0.45]);
    if (n >= 6) pool.push(['chorister', 0.35]);
    const target = this._mainOf[PLAYER];
    let spawned = 0;
    const send = (u) => {
      u.waveId = n; u.wave = true;
      if (target?.alive) { u.moveTo = this._freeSpot(target.group.position.clone(), u.def.r); u.attackMove = true; }
      this.stats[ENEMY].trained++;
      spawned++;
    };
    for (let i = 0; i < count; i++) {
      const [gx, gz] = gates[i % gates.length];
      const u = this._spawnUnit(ENEMY, this._roll(pool), new THREE.Vector3(gx + rand(-4, 4), 0, gz + rand(-3, 3)));
      if (!u) break;
      send(u);
    }
    let boss = false;
    if (o.bossEvery && n % o.bossEvery === 0) {
      const [gx, gz] = gates[Math.floor(gates.length / 2)];
      const b = this._spawnUnit(ENEMY, 'boss', new THREE.Vector3(gx, 0, gz));
      if (b) { send(b); boss = true; }
    }
    for (const [gx, gz] of gates) this.minimap?.ping(gx, gz);
    this.ctx.audio.sfx('thunder', { gain: 0.6 });
    this.ctx.ui.toast(boss ? `WAVE ${n}: a HORROR BOSS walks out of the Static!` : `WAVE ${n}: ${spawned} units pour out of the Static!`, 2800);
    return spawned;
  }

  _waveCleared(n) {
    const bounty = WAVE_BOUNTY(n);
    this.beats[PLAYER] += bounty;
    this.ctx.audio.sfx('pickup');
    this.ctx.ui.toast(`WAVE ${n} CLEARED: +${bounty} ♪`, 2200);
    this._statsUI();
  }

  // ---- campaign objectives (rule objectives calls these) ----
  _objectiveDone(i, steps) {
    const done = steps[i - 1], next = steps[i];
    this.ctx.audio.sfx('bless', { gain: 0.7 });
    this.ctx.ui.toast(next ? `DONE: ${done.text}. NEXT: ${next.text}.` : `DONE: ${done.text}.`, 3600);
    if (next?.hint) this._hintT = 4;
  }

  /** [razed, total] of the Static buildings a layout starts with (GIG 1). */
  _enemyBuildingsProgress() {
    const total = this.layout.extras?.[ENEMY]?.buildings?.length ?? 0;
    let alive = 0;
    for (const b of this.buildings) if (b.alive && b.faction === ENEMY) alive++;
    return [Math.max(0, total - alive), total];
  }

  /** The first objective's hint, a few seconds after the intro toast. */
  _startHints() {
    this._hintT = this.rules.some((r) => r.kind === 'objectives') ? 5 : 0;
  }

  _hintTick(dt) {
    if (this._hintT <= 0) return;
    this._hintT -= dt;
    if (this._hintT > 0) return;
    const step = this.rules.find((r) => r.kind === 'objectives')?.step;
    if (step?.hint) this.ctx.ui.toast(step.hint, 5200);
  }

  // ============================================================
  //  AUDIO. Default: today's war-drum ambience, unchanged. Under
  //  ?sound=next only (the owner signs off on music changes by ear):
  //  the battle becomes a song — one loop per unit type whose level
  //  follows how many of them YOUR BAND fields, a death ducks its loop,
  //  and SPRUNKED (or any match past 8:00) drags the mix into phase III.
  // ============================================================
  _startAudio() {
    this._stopAudio();
    const a = this.ctx.audio;
    if (a.soundNext) {
      this.ambient = [a.playLoopRaw?.('boom', 0.07)].filter(Boolean);
      this.band = {};
      for (const key of TRAINABLE) {
        const h = a.playLoopRaw?.(UNITS[key].char, 0.0001);
        if (h) this.band[key] = { h, duck: 0 };
      }
      this._bandT = 0;
    } else {
      this.ambient = [a.playLoopRaw?.('thump', 0.09), a.playLoopRaw?.('boom', 0.07)].filter(Boolean);
      this.band = null;
    }
    this._syncHorror();
  }

  _stopAudio() {
    for (const h of this.ambient ?? []) h?.stop?.(0.4);
    this.ambient = [];
    for (const b of Object.values(this.band ?? {})) b.h?.stop?.(0.4);
    this.band = null;
    this._releaseHorror();
  }

  /** A new match: the band starts from silence and the phase follows the difficulty. */
  _matchAudio() {
    for (const b of Object.values(this.band ?? {})) { b.duck = 0; b.h.setGain?.(0.0001, 0.3); }
    this._bandT = 0;
    this._releaseHorror();
    this._syncHorror();
  }

  _updateBand(dt) {
    if (!this.band) return;
    for (const b of Object.values(this.band)) b.duck = Math.max(0, b.duck - dt);
    this._bandT -= dt;
    if (this._bandT > 0) return;
    this._bandT = 0.5;
    const count = {};
    for (const u of this.units) if (u.alive && u.faction === PLAYER) count[u.key] = (count[u.key] ?? 0) + 1;
    for (const [key, b] of Object.entries(this.band)) {
      const c = count[key] ?? 0;
      let g = c ? Math.min(0.35, 0.06 + 0.03 * c) : 0.0001;
      if (b.duck > 0) g *= 0.45;
      b.h.setGain?.(g, 0.4);
    }
    this._syncHorror();
  }

  _syncHorror() {
    const a = this.ctx.audio;
    if (!a.soundNext || !this.band) return;
    const want = this.phase === 'play' && (!!this.diff?.horror || this.time >= 480);
    if (want && !this._phaseHeld) {
      this._prevPhase = a.phase ?? 1;
      a.setPhase?.(3);
      this._phaseHeld = true;
    } else if (!want && this._phaseHeld) this._releaseHorror();
  }

  _releaseHorror() {
    if (!this._phaseHeld) return;
    this._phaseHeld = false;
    this.ctx.audio.setPhase?.(this._prevPhase ?? 1);
  }

  // ============================================================
  //  HUD
  // ============================================================
  _buildToolbar() {
    const bar = $('wars-toolbar');
    const sep = '<div class="gt-sep" aria-hidden="true"></div>';
    const unitBtn = (key) => {
      const d = UNITS[key];
      return `<button type="button" class="gt gt-unit" data-unit="${key}" title="${esc(unitTip(key))}" aria-label="Train ${d.name}, ${d.cost} beats">`
        + `<img src="assets/sprunki/${d.char}.svg" alt="" draggable="false"><i>${key === 'chorister' ? 'CHORIST' : d.name}</i>`
        + `<i class="cost">${d.cost}♪</i><b class="gt-q" hidden></b><kbd class="gt-key" aria-hidden="true">${keyName(d.key)}</kbd></button>`;
    };
    const buildBtn = (key, icon, label) => {
      const d = BUILDINGS[key];
      return `<button type="button" class="gt" data-build="${key}" title="${esc(buildingTip(key))}" aria-label="Build ${d.name}, ${d.cost} beats">`
        + `<svg class="gi" aria-hidden="true"><use href="icons.svg#${icon}"></use></svg><i>${label}</i><i class="cost">${d.cost}♪</i>`
        + `<kbd class="gt-key" aria-hidden="true">${keyName(d.key)}</kbd></button>`;
    };
    bar.innerHTML = unitBtn('roadie') + sep
      + ['thumper', 'wobbler', 'chorister', 'diva'].map(unitBtn).join('') + sep
      + buildBtn('studio', 'gi-build', 'STUDIO') + buildBtn('tower', 'gi-speaker', 'TOWER') + sep
      + '<button type="button" class="gt advance" data-open="techs" aria-expanded="false" aria-controls="wars-techs" title="Upgrades (key U)">'
      + '<svg class="gi" aria-hidden="true"><use href="icons.svg#gi-bolt"></use></svg><i>UPGRADES</i><i class="cost" data-techs-ready></i>'
      + '<kbd class="gt-key" aria-hidden="true">U</kbd></button>';
    this._ui = { units: {}, builds: {}, techBtn: bar.querySelector('[data-open="techs"]'), techs: {} };
    for (const el of bar.querySelectorAll('[data-unit]')) this._ui.units[el.dataset.unit] = { el, q: el.querySelector('.gt-q') };
    for (const el of bar.querySelectorAll('[data-build]')) this._ui.builds[el.dataset.build] = el;
    this._ui.techReady = this._ui.techBtn.querySelector('[data-techs-ready]');
    this._ui.techBtn.classList.toggle('active', !!this._techsOpen);
    this._ui.techBtn.setAttribute('aria-expanded', String(!!this._techsOpen));
    this._uiTechs();
  }

  _buildTechs() {
    const row = $('wars-techs');
    const own = this.techs?.[PLAYER] ?? new Set();
    row.innerHTML = TECH_ORDER.map((k) => {
      const t = TECHS[k];
      const have = own.has(k);
      const tip = `${t.name} (${t.cost} ♪): ${t.desc}${t.needs ? ` Needs ${TECHS[t.needs].name}.` : ''}`;
      return `<button type="button" class="gt${have ? ' done' : ''}" data-tech="${k}" title="${esc(tip)}"${have ? ' disabled' : ''}>`
        + `<svg class="gi" aria-hidden="true"><use href="icons.svg#${have ? 'gi-check' : t.icon}"></use></svg>`
        + `<i>${t.short}</i><i class="cost">${have ? 'OWNED' : `${t.cost}♪`}</i></button>`;
    }).join('');
    if (this._ui) this._uiTechs();
  }

  _uiTechs() {
    this._ui.techs = {};
    for (const el of $('wars-techs').querySelectorAll('[data-tech]')) this._ui.techs[el.dataset.tech] = el;
  }

  _toggleTechs(open = !this._techsOpen) {
    this._techsOpen = !!open;
    $('wars-techs').classList.toggle('hidden', !this._techsOpen);
    const btn = this._ui?.techBtn;
    if (btn) { btn.classList.toggle('active', this._techsOpen); btn.setAttribute('aria-expanded', String(this._techsOpen)); }
  }

  _buildChips() {
    const chip = (id, label, title, on = null) =>
      `<button type="button" class="wchip${on ? ' active' : ''}" data-chip="${id}" title="${esc(title)}"`
      + `${on === null ? '' : ` aria-pressed="${on}"`}>${label}</button>`;
    $('wars-chips').innerHTML =
      chip('army', 'ARMY', 'Select your whole army (key Q)')
      + chip('idle', 'IDLE <b data-idle>0</b>', 'Select idle ROADIES (key E)')
      + chip('amove', 'A-MOVE', 'Attack-move: moving units fight what they meet (desktop: Ctrl + right-click)', this.aMove)
      + chip('stop', 'STOP', 'Stop the selection (key H)')
      + chip('clear', 'CLEAR', IS_TOUCH ? 'Clear the selection (or long-press the field)' : 'Clear the selection');
    this._idleEl = $('wars-chips').querySelector('[data-idle]');
  }

  /** The HUD numbers and every button's state (4 Hz, and after each order). */
  _statsUI() {
    const set = (id, v) => { const el = $(id); const s = String(v); if (el && el.textContent !== s) el.textContent = s; };
    const pop = this.pop[PLAYER] ?? 0;
    const beats = this.beats?.[PLAYER] ?? 0;
    set('ws-beats', Math.floor(beats));
    set('ws-pop', `${pop}/${UNIT_CAP}`);
    set('ws-sel', this.selBuilding ? this.selBuilding.def.name : this.selected.size ? `${this.selected.size} sel` : '—');
    set('ws-enemy', this.pop[ENEMY] ?? 0);
    set('ws-diff', this.diff?.name ?? '');
    const hype = this.hype > 1.005;
    $('ws-hype-chip')?.classList.toggle('hidden', !hype);
    if (hype) set('ws-hype', `HYPE ×${this.hype.toFixed(2)}`);
    const line = this.rules?.map((r) => r.hud?.()).find(Boolean) ?? '';
    $('ws-rule-chip')?.classList.toggle('hidden', !line);
    if (line) set('ws-rule', line);

    if (!this._ui) return;
    const queued = this._queued(PLAYER);
    const full = pop + queued >= UNIT_CAP;
    for (const [key, ui] of Object.entries(this._ui.units)) {
      let q = 0, prog = 0;
      for (const b of this.buildings) {
        if (b.faction !== PLAYER || !b.alive) continue;
        for (const k of b.queue) if (k === key) q++;
        if (b.building === key) { q++; prog = Math.max(prog, b.progress); }
      }
      ui.el.classList.toggle('poor', beats < UNITS[key].cost || full);
      ui.el.classList.toggle('locked', !this._pickTrainer(PLAYER, key));
      ui.el.classList.toggle('busy', q > 0);
      ui.q.hidden = q === 0;
      if (q && ui.q.textContent !== String(q)) ui.q.textContent = q;
      ui.el.style.setProperty('--p', prog.toFixed(3));
    }
    for (const [key, el] of Object.entries(this._ui.builds)) {
      el.classList.toggle('poor', beats < BUILDINGS[key].cost);
      el.classList.toggle('active', this.place === key);
      el.setAttribute('aria-pressed', String(this.place === key));
    }
    let ready = 0;
    const own = this.techs?.[PLAYER];
    for (const [key, el] of Object.entries(this._ui.techs)) {
      const t = TECHS[key];
      if (own?.has(key)) continue;
      const ok = beats >= t.cost && (!t.needs || own?.has(t.needs));
      if (ok) ready++;
      el.classList.toggle('poor', !ok);
    }
    const r = ready ? `${ready} READY` : '';
    if (this._ui.techReady.textContent !== r) this._ui.techReady.textContent = r;
    if (this._idleEl) {
      const n = this._idleRoadies().length;
      if (this._idleEl.textContent !== String(n)) this._idleEl.textContent = n;
      this._idleEl.parentElement.classList.toggle('alert', n > 0);
    }
  }

  _updateMinimap(dt) {
    this._mapDt += dt;
    this._mapT -= dt;
    if (this._mapT > 0 || !this.minimap || this.phase === 'setup') return;
    this._mapT = 0.125;
    const fog = this.fow.enabled;
    const nodes = this.nodes.map((n) => ({ x: n.group.position.x, z: n.group.position.z, frac: n.amount / n.max }));
    const buildings = [];
    for (const b of this.buildings) {
      if (!b.alive || (b.faction === ENEMY && !b.seen)) continue;
      buildings.push({ x: b.group.position.x, z: b.group.position.z, r: b.def.r, enemy: b.faction === ENEMY, main: !!b.def.isMain });
    }
    const units = [];
    for (const u of this.units) {
      if (!u.alive || !this._canSee(u)) continue;
      units.push({ x: u.group.position.x, z: u.group.position.z, enemy: u.faction === ENEMY, sel: this.selected.has(u), big: !!u.def.boss });
    }
    this.minimap.draw({
      dt: this._mapDt, nodes, buildings, units,
      footprint: this._footprint(), fog: fog ? this.fow : null, gates: this.layout?.gates ?? null,
    });
    this._mapDt = 0;
  }

  // ============================================================
  //  MAIN UPDATE
  // ============================================================
  update(dt) {
    if (!this._built) return;

    // the rigs bob on the beat the player hears (the ambience's clock);
    // before the audio has started, a stand-in 112 BPM clock
    this._clockBeat += dt * (112 / 60);
    const heard = this.ctx.audio?.heardBeatPos ?? 0;
    this._beat = heard > 0 ? heard : this._clockBeat;

    // camera pan (WASD / arrows) — RTS scroll across the field
    this._panCamera(dt);

    if (this.phase === 'play' && !this.over) {
      this.time += dt;
      this._collectObstacles();
      this._buildGrid();
      for (const b of this.buildings) this._updateBuilding(b, dt);
      // Units act in turn inside a frame, and whoever acts first lands the
      // first blows: in mirror fights the side dealt first won ~80%. Walking
      // the list forwards and backwards on alternate frames cancels that out.
      const us = this.units;
      if ((this._simFrame = (this._simFrame + 1) & 1)) for (let i = 0; i < us.length; i++) this._updateUnit(us[i], dt);
      else for (let i = us.length - 1; i >= 0; i--) this._updateUnit(us[i], dt);
      this._updateProjectiles(dt);
      if (this.scen.ai === 'skirmish') this._enemyAI(dt);
      for (const r of this.rules) r.tick?.(dt);
      this._reap(dt);
      this._updateBand(dt);
      this._hintTick(dt);
      for (const r of this.rules) {
        const w = r.check?.();
        if (w) { this._win(w); break; }
      }
    } else {
      // idle animation only
      const rs = this._rs;
      rs.anim = 'idle'; rs.speed = 0; rs.beat = this._beat;
      for (const u of this.units) if (u.alive) u.rig.update(dt, rs);
    }

    this._updateRemains(dt);
    this._updateFog(dt);
    if (this.controls) { this.controls.update(); this._clampCamera(); }
    this._updateOutlines();
    this._updateBars(dt);
    this._updateNodes(dt);
    this._updateMarks(dt);
    this._updateGhost();
    this._updateStage(dt);

    this.sparks.update(dt, this.ctx.engine.renderer, this.camera);
    this.decals.update(dt);
    this._updateDamage(dt);
    this._updateMinimap(dt);

    this._statT += dt;
    if (this._statT > 0.25) { this._statT = 0; this._statsUI(); }
  }

  /** Drop dead entries twice a second, and track each side's peak army. */
  _reap(dt) {
    this._reapT += dt;
    if (this._reapT < 0.5) return;
    this._reapT = 0;
    this.units = this.units.filter((u) => u.alive);
    this.buildings = this.buildings.filter((b) => b.alive);
    for (const f of [PLAYER, ENEMY]) this.stats[f].peak = Math.max(this.stats[f].peak, this.pop[f]);
  }

  /** Fog of war: sight from YOUR BAND ~5x/s; enemy units outside it hide,
   *  enemy buildings stay once explored. */
  _updateFog(dt) {
    if (!this.fow.enabled) return;
    this._fogDt += dt;
    this._fogT -= dt;
    if (this._fogT > 0) return;
    this._fogT = 0.2;
    const src = this._fogSrc;
    let n = 0;
    const put = (x, z, r) => {
      const s = src[n] ?? (src[n] = { x: 0, z: 0, r: 0 });
      s.x = x; s.z = z; s.r = r; n++;
    };
    for (const u of this.units) if (u.alive && u.faction === PLAYER) put(u.group.position.x, u.group.position.z, Math.max(12, u.def.aggro + 4));
    for (const b of this.buildings) if (b.alive && b.faction === PLAYER) put(b.group.position.x, b.group.position.z, b.def.sight ?? b.def.r + 14);
    src.length = n;
    this.fow.update(src, this._fogDt);
    this._fogDt = 0;
    for (const u of this.units) {
      if (!u.alive || u.faction !== ENEMY) continue;
      u.seen = this.fow.visibleAt(u.group.position.x, u.group.position.z);
      u.group.visible = u.seen;
    }
    for (const b of this.buildings) {
      if (!b.alive || b.faction !== ENEMY) continue;
      // explored cells never go dark again, so a building once found stays on the map
      b.inSight = this.fow.visibleAt(b.group.position.x, b.group.position.z);
      b.seen = this.fow.exploredAt(b.group.position.x, b.group.position.z);
      b.group.visible = b.seen;
    }
  }

  /** MED: a figure under OUTLINE_PX tall on screen drops its outline
   *  strokes (half its triangles, one draw each); zooming in brings them
   *  back. HIGH and up always draw them. */
  _updateOutlines() {
    let on = true;
    if (this._tier?.name === 'medium' && this.controls) {
      // a THUMPER's upright height on screen at the view's distance (CSS px)
      const px = (UNIT_H.thumper * innerHeight * 0.5 * this.camera.projectionMatrix.elements[5]) / this.controls.getDistance();
      on = px >= OUTLINE_PX + (this._outlines === false ? 4 : 0);   // a little hysteresis
    }
    if (on === this._outlines) return;
    this._outlines = on;
    for (const u of this.units) u.rig.setOutlines?.(on);
  }

  /** Every marker in one instanced pass: blob shadows (units, buildings,
   *  nodes), team rings, selection rings and the health bars. Every
   *  entity's hit flash decays here too. Bars (AoE-style) show when hurt,
   *  selected or while Alt is held, and always on the Main Stages; they keep
   *  a steady size on screen at any zoom. */
  _updateBars(dt) {
    const M = this.markers;
    M.begin(this.camera);
    const fog = this.fow.enabled;
    const alt = this.keys.has('AltLeft') || this.keys.has('AltRight');
    const cam = this.camera.position;
    const pulse = 1 + Math.sin(performance.now() * 0.008) * 0.06;
    for (const u of this.units) {
      if (!u.alive) continue;
      if (u.hitFlash > 0) {
        u.hitFlash = Math.max(0, u.hitFlash - dt);
        this._flashUnit(u, u.hitFlash / HIT_FLASH);
      }
      if (!u.group.visible) continue;          // hidden by the fog of war
      const p = u.group.position;
      M.blob(p.x, p.z, u.def.r * 1.5 + 0.7);
      M.ring(p.x, p.z, u.markR, FACTION[u.faction].color);
      const sel = this.selected.has(u);
      if (sel) M.select(p.x, p.z, (u.markR + 0.3) * pulse);
      if (u.hp < u.maxHp - 0.01 || sel || alt) {
        // over the head, which leans back away from the camera (TILT)
        const dx = cam.x - p.x, dz = cam.z - p.z, dl = Math.hypot(dx, dz) || 1;
        const back = (u.barY - 0.5) * Math.sin(TILT);
        const bx = p.x - (dx / dl) * back, bz = p.z - (dz / dl) * back;
        const k = clamp(Math.hypot(cam.x - bx, cam.y - u.barY, cam.z - bz) / 80, 0.8, 2.2);
        M.bar(bx, u.barY, bz, u.bar?.w ?? 1.5, u.hp / u.maxHp, u.hitFlash > 0 ? 0xffffff : FACTION[u.faction].color, k);
      }
    }
    for (const b of this.buildings) {
      if (!b.alive) continue;
      if (b.hitFlash > 0) b.hitFlash = Math.max(0, b.hitFlash - dt);
      if (!b.group.visible) continue;
      const p = b.group.position;
      M.blob(p.x, p.z, (b.def.footR ?? b.def.r) + 2.4);
      if (fog && b.faction === ENEMY && !b.inSight) continue;   // an explored ruin shows no live bar
      if (b.def.isMain || b.hp < b.maxHp - 0.01 || b === this.selBuilding || alt) {
        const k = clamp(Math.hypot(cam.x - p.x, cam.y - b.barY, cam.z - p.z) / 80, 0.8, 2.2);
        M.bar(p.x, b.barY, p.z, b.bar?.w ?? 3, b.hp / b.maxHp, b.hitFlash > 0 ? 0xffffff : FACTION[b.faction].color, k);
      }
    }
    for (const n of this.nodes) if (n.group.visible) M.blob(n.group.position.x, n.group.position.z, 3.1 * (1 - n.fade));
    M.end();
  }

  /** Node glow and light pillar pulse; a node that runs dry sinks away
   *  over a second, its pillar fading with it. */
  _updateNodes(dt) {
    for (const n of this.nodes) {
      n._b += dt;
      if (n.amount > 0) {
        const pulse = Math.sin(n._b * 2);
        n.glowMat.emissiveIntensity = 1.25 + pulse * 0.35;
        // the pillar dims as the node is mined out
        n.beam.material.uniforms.uOpacity.value = (0.025 + 0.035 * (n.amount / n.max)) * (1 + 0.25 * pulse);
        continue;
      }
      if (!n.group.visible) continue;
      n.fade = Math.min(1, n.fade + dt);
      const s = 1 - n.fade;
      n.group.scale.set(1, Math.max(0.01, s), 1);
      n.glowMat.emissiveIntensity = 0.2 * s;
      n.beam.material.uniforms.uOpacity.value = 0.025 * s;
      if (n.fade >= 1) n.group.visible = false;
    }
  }

  /** Floor light pools under the living Main Stages, the deck's beat chase,
   *  the build zone while placing, the venue's follow-spots and crowd. */
  _updateStage(dt) {
    const U = this.groundU;
    U.uBeat.value = this._beat;
    U.uBuild.value = damp(U.uBuild.value, this.place ? 1 : 0, 8, dt);
    U.uFogOn.value = this.fow.enabled ? 1 : 0;
    for (let i = 0; i < SIDES.length; i++) {
      const m = this._mainOf?.[SIDES[i]];
      const v = U.uMains.value[i];
      if (m?.group) v.set(m.group.position.x, m.group.position.z, 15, damp(v.w, m.alive ? 1.5 : 0, 3, dt));
      else v.w = damp(v.w, 0, 3, dt);
    }
    this.arena.update(dt, this._beat);
  }

  // ---- floating damage numbers (a pool of DOM spans over the canvas) ----
  _buildDamageLayer() {
    const layer = $('wars-dmg');
    this._dmgLayer = layer;
    this._dmgPool = [];
    if (!layer) return;
    layer.textContent = '';
    for (let i = 0; i < DMG_POOL; i++) {
      const el = document.createElement('span');
      el.style.opacity = '0';
      layer.appendChild(el);
      this._dmgPool.push({ el, t: 1, life: 0.8, x: 0, y: 0, z: 0, on: false });
    }
  }

  /** Shown for hits by or on selected units, DIVA blast totals and building
   *  hits of 20 or more; the oldest number gives way when all 24 are up. */
  _dmgNumber(pos, y, amount, cls) {
    if (!this._dmgPool?.length || amount < 0.5) return;
    let d = this._dmgPool.find((o) => !o.on);
    if (!d) d = this._dmgPool.reduce((a, o) => (o.t > a.t ? o : a));
    d.on = true; d.t = 0;
    d.x = pos.x + rand(-0.5, 0.5); d.y = y; d.z = pos.z;
    d.el.className = cls;
    d.el.textContent = (cls === 'heal' ? '+' : '') + Math.round(amount);
  }

  _updateDamage(dt) {
    const pool = this._dmgPool;
    if (!pool?.length) return;
    let r = null;
    for (const d of pool) {
      if (!d.on) continue;
      d.t += dt;
      if (d.t >= d.life) { d.on = false; d.el.style.opacity = '0'; continue; }
      const s = this._toScreen(this._tmp2.set(d.x, 0, d.z), d.y + d.t * 1.6);
      if (!s) { d.el.style.opacity = '0'; continue; }
      r ??= this._dmgLayer.getBoundingClientRect();
      const k = d.t / d.life;
      d.el.style.transform = `translate(${(s.x - r.left).toFixed(1)}px, ${(s.y - r.top).toFixed(1)}px) translate(-50%, -100%) scale(${(1.25 - 0.25 * Math.min(1, k * 4)).toFixed(3)})`;
      d.el.style.opacity = String(k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3);
    }
  }

  _clearDamage() {
    for (const d of this._dmgPool ?? []) { d.on = false; d.el.style.opacity = '0'; }
  }

  _updateMarks(dt) {
    for (const m of this._marks) {
      if (!m.visible) continue;
      m.userData.t -= dt;
      m.scale.multiplyScalar(1 + dt * 1.4);
      m.material.opacity = clamp(m.userData.t, 0, 1);
      if (m.userData.t <= 0) m.visible = false;
    }
    const sb = this.selBuilding?.alive ? this.selBuilding : null;
    this.bSel.visible = !!sb;
    this.rallyFlag.visible = !!sb && sb.def.trains.length > 0;
    if (sb) {
      this.bSel.position.set(sb.group.position.x, 0.15, sb.group.position.z);
      this.bSel.scale.setScalar((sb.def.footR ?? sb.def.r) + 1.2);
      this.rallyFlag.position.set(sb.rally.x, 0, sb.rally.z);
    }
  }

  /** The placement ghost follows the mouse (desktop) or sits where the
   *  finger tapped (touch), green when the spot is buildable. */
  _updateGhost() {
    if (!this.place) return;
    let p = this._ghostAt;
    if (!p && !IS_TOUCH) {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const h = this.raycaster.intersectObject(this.ground, false)[0];
      if (h) p = this._tmp.set(Math.round(h.point.x / 2) * 2, 0, Math.round(h.point.z / 2) * 2);
    }
    if (!p) { this.ghost.visible = false; return; }
    this.ghost.visible = true;
    this.ghost.position.set(p.x, 0, p.z);
    const ok = !this._canPlace(this.place, p) && this.beats[PLAYER] >= BUILDINGS[this.place].cost;
    const col = ok ? 0x7cffbd : 0xff4d6d;
    this.ghostBox.material.color.setHex(col);
    this.ghostRing.material.color.setHex(col);
  }
}
