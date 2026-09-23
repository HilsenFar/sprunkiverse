// ============================================================
//  GOD MODE — guide a Sprunki civilization through the ages.
//  Universim-style autonomous villagers (gather, chop, vibe),
//  AoE2-style age progression with requirements, and the
//  Sprunki twist: every age adds an instrument to the island's
//  song. The Groove Temple turns faith into research, island
//  events keep every game different, and the win is raising the
//  Neon Monument.
//
//  Module map (js/modes/god/):
//    terrain.js   seeded island + HeightGrid (fast height / ray queries)
//    research.js  the temple's rites, `mods` and the research sheet
//    events.js    the weighted island events
//    hud.js       toolbar, stat chips, event banner, meter, victory card
//    voice.js     Jason's voice lines
//    scenery.js   terrain surface, the depth-aware sea, the sky, the day
//    nature.js    instanced trees (+ stumps), pines, palms, rocks, grass
//    buildings.js the building models, one material set per age, plinths
//
//  GRAPHICS SEAMS (the look lives in these, gameplay never reaches in):
//    _buildEnvironment() sky, lights, fog, envs, terrain + HeightGrid, sea
//    _buildNature()  _makeBush()  _buildCampfire()  _addGrave()  _scorch()
//    _addBuilding() via BuildKit; _restyleBuildings() on AGE UP; cables
//    _applyAtmosphere(dt) day/night + age sky + event looks (storm/drought/eclipse)
//    _updateCursor() the aim ring and the per-building ghost
// ============================================================
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  clamp, lerp, damp, rand, pick, BurstPool, makeLightCone, IS_TOUCH, easeInOutQuad, softSpriteMap,
} from '../core/utils.js';
import { createSprunki, STUDIO_CAST, CHAR_BY_ID, disposeRig } from '../characters.js';
import { loadSpriteManifest, createSpriteRig } from '../sprites3d.js';
import {
  WATER_Y, ISLAND_R, heightAt, setIslandSeed, rollIslandSeed, coastAt,
} from './god/terrain.js';
import {
  BRANCHES, RESEARCH_BY_ID, freshMods, freshResearch, modsFor, hasTier3, lockReason, ResearchPanel,
} from './god/research.js';
import { EVENT_BY_ID, EVENT_COOLDOWN, drawEvent } from './god/events.js';
import { GodHud } from './god/hud.js';
import { JasonVoice } from './god/voice.js';
import { BuildKit, FOOT, conform, mergeGeos } from './god/buildings.js';
import { buildTerrain, buildWater, buildSky, skyState, DAY_LEN, ENV_DEFS } from './god/scenery.js';
import { TreeField, Scenery, WIND } from './god/nature.js';

const TICK = 1.6;                 // seconds per sim tick
const RIG_SCALE = 0.92;
const SAVE_VERSION = 2;           // 2: the island got a new shape (older saves start fresh)
const MAX_SLOPE = 0.45;           // a building's footprint may rise this much per unit

// ------------------------------------------------------------
//  Tools: blessings, wrath and buildings — with costs.
// ------------------------------------------------------------
const TOOLS = {
  select:    { icon: '👁', label: 'LOOK', group: 'look' },
  harvest:   { icon: '🌾', label: 'HARVEST', kind: 'bless', group: 'bless', faith: 20 },
  music:     { icon: '🎵', label: 'MUSIC', kind: 'bless', group: 'bless', faith: 25 },
  anthem:    { icon: '🛡', label: 'ANTHEM', kind: 'bless', group: 'bless', faith: 20 },
  lightning: { icon: '⚡', label: 'BOLT', kind: 'wrath', group: 'wrath', faith: 15 },
  plague:    { icon: '☠', label: 'PLAGUE', kind: 'wrath', group: 'wrath', faith: 30 },
  meteor:    { icon: '☄', label: 'METEOR', kind: 'wrath', group: 'wrath', faith: 50 },
  hut:       { icon: '⛺', label: 'HUT', kind: 'build', group: 'build', wood: 10 },
  totem:     { icon: '🗿', label: 'TOTEM', kind: 'build', group: 'build', wood: 8 },
  house:     { icon: '🏠', label: 'HOUSE', kind: 'build', group: 'build', wood: 20, faith: 10 },
  farm:      { icon: '🌱', label: 'FARM', kind: 'build', group: 'build', wood: 15 },
  drum:      { icon: '🥁', label: 'DRUMS', kind: 'build', group: 'build', wood: 20, faith: 15 },
  speaker:   { icon: '🔊', label: 'SPEAKER', kind: 'build', group: 'build', wood: 25, faith: 20 },
  stage:     { icon: '🎪', label: 'STAGE', kind: 'build', group: 'build', wood: 40, faith: 30 },
  eqtower:   { icon: '📶', label: 'EQ TOWER', kind: 'build', group: 'build', wood: 30, faith: 40 },
  temple:    { icon: '🛕', label: 'TEMPLE', kind: 'build', group: 'build', wood: 40 },
  monument:  { icon: '💎', label: 'MONUMENT', kind: 'build', group: 'build', wood: 80, faith: 100 },
};

// The ring the cursor shows IS the kill radius: the preview and the damage
// checks read the same numbers (the ring used to show 2.6 for a 3.2 kill).
const LETHAL = { lightning: 3.2, meteor: 6.5, plague: 8 };
const FORK_R = 8;                 // FORKED BOLT: how far a bolt jumps to a tree
const FORK_LETHAL = 1.6;          // a fork only kills right at the tree

// Gathering spots: slots for vibe keepers (so they spread out instead of
// piling on the nearest totem), the faith multiplier for keepers dancing in
// a slot, the radius that lifts joy, and the slot ring's radius range.
const SPOT = {
  campfire: { cap: 8, mult: 1, r: 5, ring: [2.2, 3.5] },
  totem:    { cap: 6, mult: 1, r: 5, ring: [2.2, 3.5] },
  drum:     { cap: 8, mult: 1.5, r: 6, ring: [2.8, 3.8], music: true },
  speaker:  { cap: 8, mult: 2, r: 9, ring: [2.4, 4.0], music: true },
  stage:    { cap: 12, mult: 3, r: 8, ring: [3.8, 5.0], music: true },
  temple:   { cap: 10, mult: 1, r: 7, ring: [3.6, 4.8] },
};
const CLAIM_R = 30;               // a keeper prefers the least crowded spot this close
const WANDER_R = 40;              // overflow keepers wander inside this radius
const LAND_R = 58;                // nobody walks further out (min shoreline 62.8)
const TEMPLE_R = 7;               // keepers this close speed up the research

// Population: housing raises the cap, and this hard limit keeps a phone
// smooth (each villager is a cutout with its own draws).
const POP_MAX_LOW = 24, POP_MAX_HIGH = 48;
const BLOB_MAX = 64;

// ------------------------------------------------------------
//  The four ages — each unlocks tools and adds a music layer.
// ------------------------------------------------------------
const AGES = [
  {
    num: 'Ⅰ', name: 'STONE GROOVE',
    tools: ['select', 'harvest', 'lightning', 'hut', 'totem'],
    ambient: [['thump', 0.12]],
    advance: {
      food: 30, wood: 20, faith: 25,
      // the free starting hut counts, so it takes a SECOND hut: housing is
      // the lever for the population cap, and this is where it is learned
      needs: { hut: 2, totem: 1 },
      hint: 'Build a 2nd hut + 1 totem',
    },
  },
  {
    num: 'Ⅱ', name: 'BRONZE BEAT',
    tools: ['select', 'harvest', 'music', 'anthem', 'lightning', 'plague', 'hut', 'totem', 'house', 'farm', 'drum', 'temple'],
    ambient: [['thump', 0.12], ['boom', 0.1]],
    advance: {
      food: 60, wood: 50, faith: 60,
      needs: { farm: 1, drum: 1 },
      hint: 'Build 1 farm + 1 drum circle',
    },
  },
  {
    num: 'Ⅲ', name: 'ELECTRIC',
    tools: ['select', 'harvest', 'music', 'anthem', 'lightning', 'plague', 'meteor', 'hut', 'house', 'farm', 'drum', 'speaker', 'temple'],
    ambient: [['thump', 0.12], ['boom', 0.1], ['chime', 0.09]],
    advance: {
      food: 100, wood: 90, faith: 120,
      needs: { speaker: 1, house: 2 },
      hint: 'Build 1 speaker + 2 houses',
    },
  },
  {
    num: 'Ⅳ', name: 'NEON',
    tools: ['select', 'harvest', 'music', 'anthem', 'lightning', 'plague', 'meteor', 'house', 'farm', 'drum', 'speaker', 'stage', 'eqtower', 'temple', 'monument'],
    ambient: [['thump', 0.12], ['boom', 0.1], ['chime', 0.09], ['nova', 0.08], ['voxo', 0.08]],
    advance: null,
  },
];

// ?sound=next only: the island's song is played by the tribe's own vibe
// keepers, in Incredibox order, one slot per instrument the age allows.
// Where no keeper of a slot's category exists, today's loop for that slot
// plays. Default = the fixed AGES[].ambient loops, unchanged.
const SONG_SLOTS = [
  ['beat'],
  ['beat', 'effect'],
  ['beat', 'effect', 'melody'],
  ['beat', 'effect', 'melody', 'voice', 'melody'],
];

// event looks, blended in _applyAtmosphere
const STORM_FOG = new THREE.Color(0x0c1022);
const ECLIPSE_FOG = new THREE.Color(0x05030a);
const DROUGHT_TINT = new THREE.Color(1.0, 0.82, 0.6);
const WHITE = new THREE.Color(1, 1, 1);
const ATMO_KEYS = ['storm', 'drought', 'eclipse'];
const EQ_BANDS = new Float32Array(6);   // scratch: EQ tower cubes foot to top, bass/mid/high
const _tint = new THREE.Color();

// ------------------------------------------------------------
//  Mastery — performers ripen at their craft (AoE2 upgrade lines).
//  Stick with one job and a villager climbs gatherer → journeyman →
//  maestro: quicker, and at the top a small aura bonus. XP is stored
//  PER job, so a benched veteran is still a maestro when re-hired.
//  The XP thresholds and the aura live in `mods` (MASTER CLASS).
// ------------------------------------------------------------
const MASTERY = {
  tiers: [
    { name: 'gatherer',   workMul: 1.0 },
    { name: 'journeyman', workMul: 1.3 },
    { name: 'maestro',    workMul: 1.6 },
  ],
  // a Sprunki's category quietly ripens one kind of work 50% faster
  affinity: { beat: 'labor', effect: 'labor', melody: 'groove', voice: 'groove' },
  jobClass: { wood: 'labor', food: 'labor', vibe: 'groove' },
};
const VIBE_XP = 0.35;             // per joyful tick: a vibe maestro in ~1.5 min, like the work lines
const tierOf = (v, mods) => {
  const x = v.xp?.[v.job] ?? 0;
  let t = 0;
  for (let i = 0; i < mods.xpTiers.length; i++) if (x >= mods.xpTiers[i]) t = i;
  return t;
};

const dist2D = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

export class GodMode {
  constructor(ctx) {
    this.ctx = ctx;
    this.camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 800);
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.lethal = LETHAL;
    this._gen = 0;                 // bumps on restart: late async work from an old round bails
    this._pending = null;          // a saved tribe, restored by the next _build
    this.voice = new JasonVoice(ctx.audio, (dur) => this._duck(dur));
    this._resetState();
  }

  /** Everything a fresh tribe starts with. Shared by the constructor and
   *  restart(), so the two cannot drift apart. The lists that only ever get
   *  pushed to (farms, graves, scorches…) live here too, and so do the fields
   *  the game sets later on (monument, eqTowers, the saturation flags). */
  _resetState() {
    this.scene = new THREE.Scene();
    this.camera.position.set(0, 55, 78);
    this.bursts = new BurstPool(this.scene);
    this.seed = rollIslandSeed();
    setIslandSeed(this.seed);
    this.hgrid = null;
    this.tool = 'select';
    this.age = 1;
    this.won = false;
    this.faith = 40;
    this.food = 12;
    this.wood = 15;
    this.villagers = [];
    this.farms = [];
    this.houseList = [];       // anything that raises the population cap
    this.spots = [];           // gathering spots (campfire, totems, drums, speakers, stages, temple)
    this.buildings = [];       // every building, for saves and collapse
    this.trees = [];
    this.berries = [];
    this.meteors = [];
    this.plagues = [];
    this.scorches = [];
    this.graves = [];
    this.pickups = [];         // star shards and lost records a villager can walk over
    this.stars = [];           // STARFALL crater shards (passive faith)
    this._later = [];          // [{ t, fn }] short timers that die with the round
    this.built = {};           // building counts per tool id
    this.monument = null;
    this.temple = null;
    this.eqTowers = 0;
    this._woodSat = false;
    this._foodSat = false;
    this._foodRecs = [];       // cached food spots (farms + bushes) for the gatherers
    this._eatRecs = [];        // the same plus the campfire pot
    this._advT = 0;
    this._tick = 0;
    this._spawned = 0;
    this.musicBless = 0;
    this.musicHandles = null;
    this._blessLoops = false;
    this.ambientHandles = [];
    this._song = [];
    this._fading = [];
    this._duckT = 0;
    this.mods = freshMods();
    this.research = freshResearch();
    this._stallToastT = -1e9;
    this.fear = 0;
    this.love = 0;
    this._fearPhase = 1;
    this.event = null;
    this._evT = rand(90, 120);
    this._evLast = null;
    this._evCool = {};
    this._evOnce = new Set();
    this.atmo = { storm: 0, drought: 0, eclipse: 0 };     // targets set by events
    this._atmoK = { storm: 0, drought: 0, eclipse: 0 };   // eased values
    this._festival = false;
    this._eclipse = null;
    this._playT = 0;
    this._enterT = 0;
    this.stats = { deaths: 0, born: 0, faithSpent: 0, winT: null };
    this._statsDirty = true;
    this._statsT = 0;
    this._tbKey = '';
    this._marker = null;
    this._aimDirty = true;
    this._aimPoint = null;
    this._camTween = null;
    this._mats = null;
    this.blobs = null;
    this.dayT = 0.1;           // time of day 0..1 (0 = sunrise): a new tribe wakes in the morning
    this.kit = null;           // BuildKit: the building models and the ages' materials
    this.treeField = null;
    this.scenery = null;
    this._ghosts = {};         // one build ghost per building kind, made on first use
    this._ghostShown = null;
    this._ghostAt = null;
    this._nextRot = rand(Math.PI * 2);   // the next building's facing (the ghost shows it)
    this._eqList = [];
    this._cables = null;
    this._cablesDirty = false;
    this._sky = {};
    this._envs = null;
    this._envKey = null;
    this._nightK = 0;
    this._built = false;
  }

  /** The round is alive (built, or waiting in a save): the menu shows IN PROGRESS. */
  get inProgress() { return this._built || !!this._pending; }

  toast(msg, dur) { this.ctx.ui.toast(msg, dur); }

  // ============================================================
  //  BUILD — island, props, starting camp
  // ============================================================

  _build() {
    const save = this._pending;
    this._pending = null;
    if (save) {
      this.seed = { x: Number(save.seed?.x) || 512, z: Number(save.seed?.z) || 512 };
      setIslandSeed(this.seed);
    }
    this._mats = this._makeSharedMats();
    this.kit = new BuildKit();
    this._buildEnvironment();
    this._buildCursor();
    this._buildBlobs();
    if (save) {
      try {
        this._restore(save);
      } catch (err) {
        // a save from an older or damaged build: a fresh island beats a broken one
        console.warn('[god] saved tribe could not be restored; starting a new one', err);
        this._disposeRound();
        this._resetState();
        this._build();
        return;
      }
    } else {
      this._startTribe();
    }
    this._refreshFoodSpots();
    this._applyAtmosphere(0, true);
    this._built = true;
  }

  /** A fresh game: nature, the fire, one hut and six Sprunkis. */
  _startTribe() {
    this._buildNature();
    this._buildCampfire(new THREE.Vector3(2, 0, -2));
    this._addBuilding('hut', new THREE.Vector3(7, 0, 3), { free: true });
    for (let i = 0; i < 6; i++) this._spawnVillager({ quiet: true });
  }

  /** Materials every copy of a prop shares; disposed with the round. */
  _makeSharedMats() {
    return {
      bush: new THREE.MeshStandardMaterial({ color: 0x2e7a3e, roughness: 0.9 }),
      berry: new THREE.MeshStandardMaterial({ color: 0xd8385a, emissive: 0x701020, emissiveIntensity: 0.4 }),
      grave: new THREE.MeshStandardMaterial({ color: 0x8a8f9a, roughness: 0.9 }),
      scorch: new THREE.MeshBasicMaterial({
        color: 0x14100c, transparent: true, opacity: 0.8, depthWrite: false, alphaMap: softSpriteMap('dot'),
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }),
      ghost: new THREE.MeshBasicMaterial({ color: 0x7cff9d, transparent: true, opacity: 0.36, depthWrite: false }),
      ghostRing: new THREE.MeshBasicMaterial({ color: 0x7cff9d, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide }),
    };
  }

  // GRAPHICS SEAM: sky, sun/moon, hemisphere light, fog, the sky envs, the
  // terrain (+ HeightGrid) and the sea. The look of each moment is set in
  // _applyAtmosphere.
  _buildEnvironment() {
    const s = this.scene;
    const tierName = this.ctx.engine.tier?.name ?? 'high';
    s.background = new THREE.Color(0x0d1024);
    s.fog = new THREE.FogExp2(0x141a38, 0.0075);
    // the sky's reflections: baked now (never mid-play); MED keeps two
    this._envs = this._buildEnvs(tierName);
    this._envKey = null;
    s.environment = this._envs?.day ?? this.ctx.engine.envTex;
    s.environmentIntensity = 0.45;

    this.sky = buildSky(tierName);
    s.add(this.sky.mesh);

    // one directional light: the sun by day, the moon by night (it fades out at
    // the horizon, so the swap is never seen and no second light is needed)
    this.sun = new THREE.DirectionalLight(0xffc79a, 2.2);
    this.sun.position.set(-40, 55, -70);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -90; sc.right = 90; sc.top = 90; sc.bottom = -90; sc.near = 1; sc.far = 320;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;
    s.add(this.sun);
    this.hemi = new THREE.HemisphereLight(0x8899ff, 0x2a1e30, 0.5);
    s.add(this.hemi);

    this._buildTerrain();
    this._buildWater(tierName);
  }

  /** The PMREM sky environments of the day (cached by the engine across rounds). */
  _buildEnvs(tierName) {
    const e = this.ctx.engine;
    if (!e.makeSkyEnvironment) return null;
    const keys = tierName === 'medium' ? ['day', 'night'] : ['day', 'dusk', 'night'];
    const envs = {};
    for (const k of keys) envs[k] = e.makeSkyEnvironment(ENV_DEFS[k]);
    return envs;
  }

  // GRAPHICS SEAM: the terrain mesh. Gameplay heights come from this.hgrid,
  // built from the same geometry (see scenery.js buildTerrain).
  _buildTerrain() {
    const { mesh, hgrid } = buildTerrain();
    this.terrain = mesh;
    this.hgrid = hgrid;
    this.scene.add(mesh);
  }

  // GRAPHICS SEAM: the sea (opaque, depth-aware; see scenery.js buildWater).
  _buildWater(tierName) {
    this.water = buildWater(this.hgrid, tierName);
    this.scene.add(this.water.mesh);
  }

  /** Height of the DRAWN surface (the mesh), which is what feet stand on. */
  _groundY(x, z) { return this.hgrid ? this.hgrid.sample(x, z) : heightAt(x, z); }

  /** Steepness of the drawn surface at (x, z): rise per unit. */
  _slopeAt(x, z) {
    const g = (a, b) => this._groundY(a, b);
    return Math.hypot(g(x + 1, z) - g(x - 1, z), g(x, z + 1) - g(x, z - 1)) / 2;
  }

  _buildCursor() {
    const s = this.scene;
    // aoe cursor ring (radius 1, scaled to the tool's LETHAL radius); the
    // build ghosts are made per building kind on first use (_ghostFor)
    this.cursorRing = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.04, 8, 48),
      new THREE.MeshBasicMaterial({ color: 0xffd76e, transparent: true, opacity: 0.8 }));
    this.cursorRing.rotation.x = Math.PI / 2;
    this.cursorRing.visible = false;
    this.cursorRing.userData.noShadow = true;
    s.add(this.cursorRing);
  }

  /** The translucent ghost of a building kind: its real model, a footprint
   *  ring and (on a slope) its plinth. Built once per kind, then reused. */
  _ghostFor(kind) {
    let gh = this._ghosts[kind];
    if (gh) return gh;
    const { group } = this.kit.model(kind, this.age, { ghost: true });
    group.traverse((o) => {
      if (!o.isMesh) return;
      if (!o.material.userData?.kit) o.material.dispose();
      o.material = this._mats.ghost;
      o.userData.ghost = true;
      o.castShadow = o.receiveShadow = false;
      o.userData.noShadow = true;
      o.renderOrder = 3;
    });
    const foot = FOOT[kind] ?? 2;
    const ring = new THREE.Mesh(new THREE.RingGeometry(foot - 0.14, foot, 48).rotateX(-Math.PI / 2), this._mats.ghostRing);
    ring.userData.noShadow = true;
    ring.userData.ghost = true;
    ring.renderOrder = 3;
    const plinth = this.kit.plinth(kind, 1);
    if (plinth) {
      plinth.material = this._mats.ghost;
      plinth.userData.ghost = true;
      plinth.castShadow = plinth.receiveShadow = false;
      plinth.userData.noShadow = true;
      group.add(plinth);
    }
    group.add(ring);
    group.visible = false;
    this.scene.add(group);
    gh = this._ghosts[kind] = { group, ring, plinth };
    return gh;
  }

  // Villager contact shadows for tiers without NPC shadows (MED): one
  // instanced draw for the whole tribe instead of a shadow pass per cutout.
  _buildBlobs() {
    const geo = new THREE.PlaneGeometry(1.5, 1.5);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x000000, transparent: true, opacity: 0.42, depthWrite: false,
      alphaMap: softSpriteMap('dot'), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const blobs = new THREE.InstancedMesh(geo, mat, BLOB_MAX);
    blobs.count = 0;
    blobs.frustumCulled = false;
    blobs.userData.noShadow = true;
    blobs.userData.noAO = true;
    blobs.renderOrder = -1;
    this.scene.add(blobs);
    this.blobs = blobs;
  }

  // GRAPHICS SEAM: trees, berry bushes and the island's decoration.
  // `trees` / `berries` restore a save.
  _buildNature(trees = null, berries = null) {
    const list = trees ?? [];
    if (!trees) {
      // 32 choppable trees in the meadows and the hills: dry, not too steep
      for (let k = 0; k < 400 && list.length < 32; k++) {
        const a = rand(Math.PI * 2), r = rand(16, 52);
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        if (this._groundY(x, z) < WATER_Y + 2.2 || this._slopeAt(x, z) > 0.5) continue;
        if (list.some((t) => Math.hypot(t.x - x, t.z - z) < 2.6)) continue;
        list.push({ x, z, s: rand(0.8, 1.3), alive: true, respawn: 0 });
      }
    }
    const seedInt = (Math.imul(Math.round(this.seed.x), 73856093) ^ Math.imul(Math.round(this.seed.z), 19349663)) >>> 0;
    this.treeField = new TreeField(this.scene, list.length, seedInt);
    for (const t of list) this._addTree(t);
    this.treeField.sync(this.trees);
    this.scenery = new Scenery(this.scene, {
      seed: seedInt,
      ground: (x, z) => this._groundY(x, z),
      slope: (x, z) => this._slopeAt(x, z),
      avoid: [
        ...list.map((t) => ({ x: t.x, z: t.z, r: 1.3 })),
        { x: 2, z: -2, r: 5 },          // the camp
        { x: 7, z: 3, r: 2.6 },         // the first hut
      ],
      tier: this.ctx.engine.tier?.name ?? 'high',
    });
    const bushes = berries ?? [[-8, 6], [12, -9], [-4, -12]].map(([x, z]) => ({ x, z }));
    for (const b of bushes) this._addBerryBush(new THREE.Vector3(b.x, 0, b.z), { quiet: true });
  }

  /** A choppable tree. Its `group` is a stand-in Object3D (not in the scene):
   *  the TreeField draws every tree in one instanced call from these. */
  _addTree({ x, z, s, alive = true, respawn = 0 }) {
    const g = new THREE.Object3D();
    g.position.set(x, this._groundY(x, z), z);
    g.scale.setScalar(s);
    g.rotation.y = rand(Math.PI * 2);
    g.visible = alive;
    this.trees.push({
      group: g, pos: g.position, alive, respawn, baseScale: s, claim: null, growing: false,
      idx: this.trees.length, felled: !alive, removed: false,
    });
  }

  // GRAPHICS SEAM: one berry bush (two draws: the leaves and the berries).
  _makeBush() {
    const g = new THREE.Group();
    const leaves = [], berries = [];
    for (let i = 0; i < 3; i++) {
      leaves.push(new THREE.SphereGeometry(rand(0.5, 0.8), 10, 8).translate(rand(-0.7, 0.7), 0.4, rand(-0.7, 0.7)));
    }
    for (let i = 0; i < 7; i++) {
      berries.push(new THREE.SphereGeometry(0.09, 6, 6).translate(rand(-1, 1), rand(0.3, 0.9), rand(-1, 1)));
    }
    const bush = new THREE.Mesh(mergeGeos(leaves), this._mats.bush);
    bush.castShadow = bush.receiveShadow = true;
    g.add(bush, new THREE.Mesh(mergeGeos(berries), this._mats.berry));
    return g;
  }

  /** A berry bush (the stone-age pantry). temp = an event's bush, not saved. */
  _addBerryBush(p, { temp = false, quiet = false } = {}) {
    const g = this._makeBush();
    g.position.set(p.x, this._groundY(p.x, p.z), p.z);
    this.scene.add(g);
    const rec = { pos: g.position, group: g, temp };
    this.berries.push(rec);
    if (!quiet) {
      this._burst(g.position.clone().add(new THREE.Vector3(0, 1, 0)),
        { count: 30, colors: [0xd8385a, 0xb6ff8e, 0xffffff], speed: 2.5, gravity: -3 });
    }
    this._refreshFoodSpots();
    return rec;
  }

  _removeBerryBush(rec) {
    const i = this.berries.indexOf(rec);
    if (i < 0) return;
    this.berries.splice(i, 1);
    this._refreshFoodSpots();
    const scene = this.scene, g = rec.group;
    this.ctx.engine.addTween((t) => g.scale.setScalar(Math.max(0.01, 1 - t)), 0.8, {
      onDone: () => {
        scene.remove(g);
        g.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });   // materials are shared
      },
    });
  }

  /** The food spots the gatherers and the hungry walk to, rebuilt when a farm
   *  or a bush comes or goes (they were three fresh arrays per villager per frame). */
  _refreshFoodSpots() {
    this._foodRecs = [
      ...this.farms.map((f) => ({ pos: f.pos, farm: true })),
      ...this.berries.map((b) => ({ pos: b.pos, farm: false })),
    ];
    this._eatRecs = this.campfire ? [...this._foodRecs, { pos: this.campfire.pos, farm: false }] : this._foodRecs;
  }

  // GRAPHICS SEAM: the campfire (logs and a stone ring: one draw each).
  _buildCampfire(p) {
    const g = new THREE.Group();
    const logMat = new THREE.MeshStandardMaterial({ color: 0x5a4028, roughness: 0.9 });
    const logs = [];
    for (let i = 0; i < 4; i++) {
      logs.push(new THREE.CylinderGeometry(0.09, 0.09, 1.2, 6)
        .rotateZ(Math.PI / 2.6).rotateY((i / 4) * Math.PI).translate(0, 0.22, 0));
    }
    const logMesh = new THREE.Mesh(mergeGeos(logs), logMat);
    logMesh.castShadow = true;
    const stones = [];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      stones.push(new THREE.DodecahedronGeometry(rand(0.16, 0.22), 0).scale(1, 0.7, 1)
        .translate(Math.cos(a) * 0.8, 0.08, Math.sin(a) * 0.8));
    }
    const stoneMesh = new THREE.Mesh(mergeGeos(stones),
      new THREE.MeshStandardMaterial({ color: 0x77736c, roughness: 0.95 }));
    stoneMesh.castShadow = stoneMesh.receiveShadow = true;
    g.add(logMesh, stoneMesh);
    const flame = makeLightCone(0xff8c3a, 0.5, 0.42, 1.3);
    flame.rotation.x = Math.PI;      // point up
    flame.position.y = 0.95;
    g.add(flame);
    this.fireFlame = flame;
    this.fireLight = new THREE.PointLight(0xff9040, 30, 14, 2);
    this.fireLight.position.y = 1.2;
    g.add(this.fireLight);
    g.position.set(p.x, this._groundY(p.x, p.z), p.z);
    this.scene.add(g);
    this.campfire = { pos: g.position };
    this._addSpot('campfire', g.position, g);
    this._refreshFoodSpots();
  }

  _addSpot(kind, pos, group, extra = {}) {
    const def = SPOT[kind];
    const spot = {
      kind, pos: pos.clone(), group, cap: def.cap, mult: def.mult, r: def.r, ring: def.ring,
      music: !!def.music, slots: new Array(def.cap).fill(null), used: 0, phase: rand(Math.PI * 2),
      ringMesh: null, cones: [], ...extra,
    };
    this.spots.push(spot);
    return spot;
  }

  // ============================================================
  //  BUILDINGS
  // ============================================================

  // GRAPHICS SEAM: every building's model comes from the BuildKit (in the
  // current age's look). On a slope it stands on the highest point of its
  // footprint, over a stone plinth that reaches below the lowest.
  _addBuilding(kind, p, { free = false, quiet = free, rotY = null } = {}) {
    const foot = FOOT[kind] ?? 2;
    const fp = this.hgrid.footprint(p.x, p.z, foot * 0.9);
    const y = kind === 'farm' ? this._groundY(p.x, p.z) : fp.max;
    const rot = rotY ?? rand(Math.PI * 2);
    const cos = Math.cos(rot), sin = Math.sin(rot);
    // the ground under a LOCAL point, relative to the base (farms follow it)
    const ground = (lx, lz) => this._groundY(p.x + lx * cos + lz * sin, p.z - lx * sin + lz * cos) - y;
    const { group: g, refs } = this.kit.model(kind, this.age, { ground });
    g.position.set(p.x, y, p.z);
    g.rotation.y = rot;
    const plinth = kind === 'farm' ? null : this.kit.plinth(kind, y - fp.min + 0.35);
    if (plinth) g.add(plinth);
    const rec = { kind, group: g, pos: g.position.clone(), free };
    // make room: decoration inside the footprint goes, and so do live trees
    this._clearFootprint(p.x, p.z, foot, { quiet });

    switch (kind) {
      case 'hut':
        this.houseList.push({ group: g, pos: rec.pos, cap: 2, rec });
        break;
      case 'house':
        this.houseList.push({ group: g, pos: rec.pos, cap: 3, rec });
        break;
      case 'totem':
        this._addSpot('totem', rec.pos, g);
        break;
      case 'farm':
        this.farms.push({ group: g, pos: rec.pos });
        break;
      case 'drum':
        this._addSpot('drum', rec.pos, g, { ringMesh: refs.ring });
        break;
      case 'speaker':
        // the cones pulse like the drum ring
        this._addSpot('speaker', rec.pos, g, { ringMesh: refs.ring });
        break;
      case 'stage':
        this._addSpot('stage', rec.pos, g, { ringMesh: refs.ring, cones: refs.cones });
        break;
      case 'eqtower':
        this.eqTowers = (this.eqTowers ?? 0) + 1;
        this._eqList.push({ rec, cubes: refs.eq });
        break;
      case 'temple':
        this.temple = { group: g, pos: rec.pos, disc: refs.disc, ring: refs.templeRing, ringMat: refs.ringMat };
        this._addSpot('temple', rec.pos, g);
        break;
      case 'monument':
        this.monument = { group: g, crystal: refs.crystal, halo: refs.halo };
        break;
    }
    this.scene.add(g);
    this.buildings.push(rec);
    this.built[kind] = (this.built[kind] ?? 0) + 1;
    if (kind === 'farm') this._refreshFoodSpots();
    if (kind === 'hut' || kind === 'house' || kind === 'speaker') this._cablesDirty = true;
    if (!quiet) {
      this.ctx.audio.sfx('pop');
      this._burst(g.position.clone().add(new THREE.Vector3(0, 1, 0)),
        { count: 40, colors: [0xffffff, 0xb6ff8e], speed: 3 });
    }
    if (kind === 'monument' && !this.won) this._win();
    this._statsDirty = true;
    return g;
  }

  /**
   * Can `kind` stand at p? { ok, why, base, low }: base = the height it would
   * stand at, low = the lowest ground under it. Rejects the shore, water,
   * slopes over MAX_SLOPE, the campfire, other buildings and berry bushes.
   */
  _placeCheck(kind, p) {
    const foot = FOOT[kind] ?? 2;
    const fp = this.hgrid.footprint(p.x, p.z, foot, this._fp ??= {});
    const res = this._placeRes ??= {};
    res.ok = false;
    res.why = '';
    res.base = kind === 'farm' ? this._groundY(p.x, p.z) : fp.max;
    res.low = fp.min;
    if (Math.hypot(p.x, p.z) + foot > LAND_R + 1) res.why = 'Too close to the shore';
    else if (fp.min < WATER_Y + 1.2) res.why = 'Not on dry land';
    else if ((fp.max - fp.min) / (2 * Math.max(foot, 1)) > MAX_SLOPE) res.why = 'Too steep here';
    else if (this.campfire && dist2D(this.campfire.pos, p) < foot + 2.2) res.why = 'Too close to the campfire';
    else {
      const b = this.buildings.find((o) => dist2D(o.pos, p) < (FOOT[o.kind] ?? 2) + foot + 0.3);
      if (b) res.why = `Too close to the ${TOOLS[b.kind]?.label.toLowerCase() ?? b.kind}`;
      else if (this.berries.some((o) => dist2D(o.pos, p) < foot + 1.1)) res.why = 'A berry bush is in the way';
      else res.ok = true;
    }
    return res;
  }

  /** Clear a building's footprint: decoration is hidden, live choppable trees
   *  are felled for good (+2 wood each). */
  _clearFootprint(x, z, foot, { quiet = false } = {}) {
    this.scenery?.clearAround(x, z, foot + 0.3);
    let n = 0;
    for (let i = this.trees.length - 1; i >= 0; i--) {
      const t = this.trees[i];
      if (Math.hypot(t.pos.x - x, t.pos.z - z) > foot + 0.6) continue;
      if (t.alive) n++;
      t.alive = false;
      t.removed = true;
      t.claim = null;
      this.treeField?.hide(t.idx);
      this.trees.splice(i, 1);
      this._burst(t.pos.clone().add(new THREE.Vector3(0, 1.5, 0)),
        { count: 16, colors: [0x6b4a33, 0x3f9152], speed: 3, gravity: -6, life: 0.8 });
    }
    // (a restored or a free building clears quietly, and pays nothing)
    if (n && !quiet) {
      this.wood += 2 * n;
      this.toast(`Cleared ${n} tree${n > 1 ? 's' : ''} for the site: +${2 * n}🪵`);
      this._statsDirty = true;
    }
  }

  /** AGE UP: the village changes its look one building after another, from
   *  the camp outward, each with a little pop, so the new age visibly spreads. */
  _restyleBuildings() {
    const age = this.age;
    const c = this.campfire.pos;
    const list = [...this.buildings].sort((a, b) => dist2D(a.pos, c) - dist2D(b.pos, c));
    list.forEach((b, i) => this._after(0.3 + i * 0.06, () => {
      if (!this.buildings.includes(b)) return;
      this.kit.restyle(b.group, age);
      const g = b.group;
      this.ctx.engine.addTween((k) => g.scale.set(1, 1 + Math.sin(k * Math.PI) * 0.14, 1), 0.35, {
        onDone: () => g.scale.set(1, 1, 1),
      });
      this._burst(g.position.clone().add(new THREE.Vector3(0, 2, 0)),
        { count: 18, colors: [0xffd76e, 0xffffff, 0x7c6cff], speed: 2.5, gravity: -2, life: 0.8 });
    }));
    for (const gh of Object.values(this._ghosts)) this.kit.restyle(gh.group, age);
    this._after(0.4 + list.length * 0.06, () => { this._cablesDirty = true; });
  }

  /** Electric and Neon: sagging power cables from every hut and house to the
   *  nearest speaker. All of them are one merged mesh, rebuilt on change. */
  _rebuildCables() {
    this._cablesDirty = false;
    if (this._cables) {
      this._cables.removeFromParent();
      this._cables.geometry.dispose();
      this._cables = null;
    }
    if (this.age < 3) return;
    const speakers = this.buildings.filter((b) => b.kind === 'speaker');
    if (!speakers.length) return;
    const tubes = [];
    for (const h of this.houseList) {
      const hb = h.rec;
      if (!hb) continue;
      let best = null, bd = 45;
      for (const s of speakers) {
        const d = dist2D(s.pos, hb.pos);
        if (d < bd) { bd = d; best = s; }
      }
      if (!best) continue;
      hb.group.updateMatrixWorld();
      best.group.updateMatrixWorld();
      const a = hb.group.localToWorld(hb.kind === 'hut' ? new THREE.Vector3(0, 2.35, 0) : new THREE.Vector3(-0.8, 3.5, 0));
      const b = best.group.localToWorld(new THREE.Vector3(0, 4.15, 0));
      const len = a.distanceTo(b);
      const mid = a.clone().lerp(b, 0.5);
      mid.y -= 0.3 + len * 0.06;
      const curve = new THREE.CatmullRomCurve3([a, mid, b]);
      tubes.push(new THREE.TubeGeometry(curve, Math.max(6, Math.round(len / 1.5)), 0.035, 4, false));
    }
    if (!tubes.length) return;
    const mesh = new THREE.Mesh(mergeGeos(tubes), this.kit.shared.dark);
    mesh.userData.noShadow = true;
    this.scene.add(mesh);
    this._cables = mesh;
  }

  /** TERMITES: a hut or house falls. The population cap drops with it. */
  _collapse(house) {
    const i = this.houseList.indexOf(house);
    if (i < 0) return;
    this.houseList.splice(i, 1);
    const rec = house.rec;
    this.buildings = this.buildings.filter((b) => b !== rec);
    if (rec) this.built[rec.kind] = Math.max(0, (this.built[rec.kind] ?? 1) - 1);
    this._cablesDirty = true;
    const g = house.group, scene = this.scene, y0 = g.position.y, kit = this.kit;
    this.ctx.audio.sfx('boomhit', { gain: 0.5 });
    this._burst(g.position.clone().add(new THREE.Vector3(0, 1.2, 0)),
      { count: 50, colors: [0x6b4a33, 0x3a3530, 0xd8c9a8], speed: 4, gravity: -6, life: 1.2 });
    this.ctx.engine.addTween((t) => {
      g.position.y = y0 - t * 2.6;
      g.rotation.z = t * 0.25;
    }, 1.2, {
      onDone: () => {
        scene.remove(g);
        kit.disposeOwn(g);           // the age materials and shared shapes stay
      },
    });
    this.toast(`🪲 Termites brought the ${rec?.kind ?? 'house'} down. The population cap drops.`);
    this._statsDirty = true;
  }

  // ============================================================
  //  VILLAGERS — spawn, jobs, death
  // ============================================================

  _spawnVillager({ spec = null, at = null, quiet = false } = {}) {
    spec ??= STUDIO_CAST[Math.floor(rand(STUDIO_CAST.length))];
    this._spawned++;
    const rig = createSprunki(spec, { scale: RIG_SCALE });
    this._applyRigShadows(rig);
    let x, z;
    if (at) { x = at.x; z = at.z; } else {
      const base = this.houseList[0]?.pos ?? this.campfire.pos;
      const a = rand(Math.PI * 2);
      x = base.x + Math.cos(a) * 3;
      z = base.z + Math.sin(a) * 3;
    }
    const r = Math.hypot(x, z);
    if (r > LAND_R) { x *= LAND_R / r; z *= LAND_R / r; }
    rig.group.position.set(x, this._groundY(x, z), z);
    this.scene.add(rig.group);
    const v = {
      spec, rig,
      hunger: rand(0.1, 0.4), joy: rand(0.5, 0.8), health: 1,
      sick: false, panic: 0, dead: false,
      job: 'vibe', workT: 0, carrying: false, jobTarget: null,
      xp: { wood: 0, food: 0, vibe: 0 }, tier: 0, shield: false, _immuneT: 0,
      target: rig.group.position.clone(), waitT: rand(1, 3),
      strike: false, wanderer: false, _slot: null, _atSpot: false, _claimT: 0, _fetch: null, _cower: 0,
    };
    this.villagers.push(v);
    if (!quiet) {
      this._burst(rig.group.position.clone().add(new THREE.Vector3(0, 1, 0)),
        { count: 26, colors: [0xffffff, spec.color], speed: 2.5, gravity: -3 });
      this.ctx.audio.sfx('pop');
    }
    if (this._eclipse) this._refreshLook(v);
    this._upgradeRig(v);
    this._statsDirty = true;
    return v;
  }

  /** Swap the procedural stand-in for the original 2D cutout once it loads.
   *  A restart (new _gen) or a death while loading throws the cutout away. */
  _upgradeRig(v) {
    const gen = this._gen;
    const rig = v.rig;
    loadSpriteManifest().then((man) => {
      const files = man?.[v.spec.id];
      if (!files?.idle || v.dead || gen !== this._gen) return null;
      return createSpriteRig(v.spec, files, { keys: ['idle', 'anim', 'anim2'] }).then((srig) => {
        if (gen !== this._gen || v.dead || v.rig !== rig) { disposeRig(srig); return; }
        srig.group.scale.setScalar(RIG_SCALE);
        srig.group.position.copy(rig.group.position);
        srig.group.rotation.copy(rig.group.rotation);
        srig.cameraRef = this.camera;
        this._applyRigShadows(srig);
        this.scene.add(srig.group);
        if (v._halo) srig.group.add(v._halo);    // the Anthem halo rides along
        this.scene.remove(rig.group);
        disposeRig(rig);                          // its own materials; the geometry is shared
        v.rig = srig;
        this._refreshLook(v);
      });
    }).catch(() => {});
  }

  /** Real shadows from villagers only where the tier affords them (HIGH and
   *  up); MED draws the instanced blob shadows instead. Strokes, glows and
   *  cards never cast (userData.noShadow). */
  _applyRigShadows(rig) {
    const on = !!this.ctx.engine.tier?.npcShadows;
    rig.group.traverse((o) => { if (o.isMesh) o.castShadow = on && !o.userData.noShadow; });
  }

  _onTier() {
    // the scenery follows the tier: decoration counts, wave and cloud detail
    const name = this.ctx.engine.tier?.name ?? 'high';
    this.scenery?.setTier(name);
    this.water?.setTier(name);
    this.sky?.setTier(name);
    for (const v of this.villagers) if (!v.dead) this._applyRigShadows(v.rig);
    if (this._eclipse?.rig) this._applyRigShadows(this._eclipse.rig);
    this._statsDirty = true;       // the population limit follows the tier
  }

  /** Housing cap, the device's hard limit, and the one that applies. */
  _popCap() {
    const housing = 4 + this.houseList.reduce((s, h) => s + h.cap, 0);
    const max = (IS_TOUCH || this.ctx.engine.quality === 'medium') ? POP_MAX_LOW : POP_MAX_HIGH;
    return { housing, max, cap: Math.min(housing, max) };
  }

  _alive() { return this.villagers.filter((v) => !v.dead); }

  _avgJoy() {
    let s = 0, n = 0;
    for (const v of this.villagers) if (!v.dead) { s += v.joy; n++; }
    return n ? s / n : 0;
  }

  _villagerNear(p, r) {
    for (const v of this.villagers) if (!v.dead && dist2D(v.rig.group.position, p) < r) return true;
    return false;
  }

  _kill(v, cause) {
    if (v.dead) return;
    v.dead = true;
    this._releaseSlot(v);
    this._releaseClaim(v);
    this._setShieldMesh(v, false);
    if (v._fetch) { v._fetch.fetcher = null; v._fetch = null; }
    this.stats.deaths++;
    if (v.wanderer && cause !== 'starvation') {
      // the dark choice the WANDERER event offers
      this._addFaith(15, true);
      this.toast(`${v.spec.name} never reached the shore. A dark offering: +15✦`);
    } else {
      this.toast(`${v.spec.name} has perished (${cause})`);
    }
    const rig = v.rig;
    // the tween's onDone can land after a restart replaced the scene: it
    // works on the scene of its own round and leaves the new one alone
    const scene = this.scene;
    this.ctx.engine.addTween((t) => {
      rig.group.rotation.z = t * Math.PI / 2;
      rig.group.scale.setScalar(RIG_SCALE * (1 - t * 0.6));
    }, 1.4, {
      onDone: () => {
        scene.remove(rig.group);
        disposeRig(rig);
        if (scene !== this.scene) return;
        this.villagers = this.villagers.filter((x) => x !== v);
        const p = rig.group.position;
        this._addGrave(p.x, p.z, rand(Math.PI * 2));
      },
    });
    this._statsDirty = true;
  }

  // GRAPHICS SEAM: a grave. The last 30 stay (and are saved).
  _addGrave(x, z, rotY) {
    this._graveGeo ??= {
      slab: new THREE.BoxGeometry(0.5, 0.8, 0.16),
      top: new THREE.CylinderGeometry(0.25, 0.25, 0.16, 12, 1, false, 0, Math.PI),
    };
    const grave = new THREE.Group();
    const slab = new THREE.Mesh(this._graveGeo.slab, this._mats.grave);
    slab.position.y = 0.4;
    const top = new THREE.Mesh(this._graveGeo.top, this._mats.grave);
    top.rotation.z = Math.PI / 2;
    top.rotation.y = Math.PI / 2;
    top.position.y = 0.8;
    slab.castShadow = top.castShadow = true;
    grave.add(slab, top);
    grave.position.set(x, this._groundY(x, z), z);
    grave.rotation.y = rotY;
    this.scene.add(grave);
    this.graves.push(grave);
    if (this.graves.length > 30) this.graves.shift().removeFromParent();   // shared geometry stays
  }

  /** Grant work-XP; a matching Sprunki category ripens the craft faster. */
  _gainXp(v, job, amt = 1) {
    if (!v.xp) return;
    const aff = MASTERY.affinity[v.spec.cat] === MASTERY.jobClass[job] ? 1.5 : 1;
    v.xp[job] = (v.xp[job] ?? 0) + amt * aff;
    const t = tierOf(v, this.mods);
    if (t !== v.tier) { v.tier = t; this._refreshLook(v); this._statsDirty = true; }
  }

  /** Sick beats striking beats the eclipse beats maestro-gold beats normal. */
  _refreshLook(v) {
    const rig = v.rig;
    rig.setTint(v.sick ? 'sick' : v.strike ? 'muted' : this._eclipse ? 'corrupt' : (v.tier === 2 ? 'gold' : 'normal'));
    // BLACK's eclipse brings out the horror costumes (built lazily on demand)
    rig.setPhaseLook?.(this._eclipse ? 3 : 1);
  }

  _shieldBurst(v) {
    this._burst(v.rig.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)),
      { count: 40, colors: [0xffd76e, 0xffffff, 0x7cff9d], speed: 4, gravity: -2 });
    this.toast(`🛡 The Anthem shields ${v.spec.name}!`);
    this.ctx.audio.sfx('bless');
  }

  /** Change a villager's job AND keep the cached mastery tier + look in sync. */
  _setJob(v, job) {
    if (v.job === job) return;
    this._releaseClaim(v);
    if (job !== 'vibe') this._releaseSlot(v);
    v.job = job; v.jobTarget = null; v.workT = 0;
    v.tier = tierOf(v, this.mods);
    this._refreshLook(v);
  }

  /** GRUMBLE: a striking villager sulks by the fire — no work, no faith. */
  _setStrike(v, on) {
    if (v.dead || v.strike === on) return;
    v.strike = on;
    if (on) {
      this._setJob(v, 'vibe');
      this._releaseSlot(v);
      v._sulk = rand(Math.PI * 2);
    }
    this._refreshLook(v);
  }

  /** A gold halo marks a villager the Anthem is protecting, right now. */
  _setShieldMesh(v, on) {
    if (on && !v._halo) {
      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(0.85, 0.06, 8, 24),
        new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.85 }));
      halo.rotation.x = Math.PI / 2;
      halo.position.y = 1.95;
      halo.userData.noShadow = true;
      v.rig.group.add(halo);
      v._halo = halo;
    } else if (!on && v._halo) {
      v._halo.parent?.remove(v._halo);
      v._halo.geometry.dispose();
      v._halo.material.dispose();
      v._halo = null;
    }
  }

  /** True if divine harm is blocked by an Anthem shield or its fading echo. */
  _blockHarm(v, panic = 4) {
    if (v._immuneT > 0) return true;              // the anthem still rings
    if (v.shield) {
      v.shield = false;
      v._immuneT = 2;                             // brief grace so they flee the danger
      v.panic = Math.max(v.panic, panic);
      this._setShieldMesh(v, false);
      this._shieldBurst(v);
      return true;
    }
    return false;
  }

  /** Everyone within r of p panics for `secs` and runs AWAY from p. */
  _panicAround(p, r, secs, joyHit = 0) {
    for (const v of this.villagers) {
      if (v.dead) continue;
      if (dist2D(v.rig.group.position, p) >= r) continue;
      v.panic = Math.max(v.panic, secs);
      v._fleeFrom = { x: p.x, z: p.z };
      v._fleeDir = null;
      if (joyHit) v.joy = clamp(v.joy - joyHit, 0, 1);
    }
  }

  /** Universim-style: the colony assigns its own workers — mastery-aware. */
  _assignJobs() {
    const alive = this.villagers.filter((v) => !v.dead && v.panic <= 0 && !v.strike && !v.wanderer);
    if (!alive.length) return;
    // hysteresis: stand down when stocked, only re-hire once clearly below
    if (this.wood >= 120) this._woodSat = true;
    else if (this.wood < 90) this._woodSat = false;
    if (this.food >= 150) this._foodSat = true;
    else if (this.food < 110) this._foodSat = false;
    const want = {
      wood: this._woodSat ? 0 : Math.ceil(alive.length * 0.3),
      food: this._foodSat ? 0 : Math.ceil(alive.length * 0.35),
    };
    const xpAt = (v, job) => v.xp?.[job] ?? 0;
    const setJob = (v, job) => this._setJob(v, job);
    // demote the LEAST-practised first, so hard-won maestros keep their line
    for (const job of ['wood', 'food']) {
      const crew = alive.filter((v) => v.job === job);
      if (crew.length > want[job]) {
        crew.sort((a, b) => xpAt(a, job) - xpAt(b, job));
        for (let i = 0; i < crew.length - want[job]; i++) setJob(crew[i], 'vibe');
      }
    }
    // re-hire veterans first: whoever already has the most XP on this line
    for (const job of ['wood', 'food']) {
      let have = alive.filter((v) => v.job === job).length;
      if (have >= want[job]) continue;
      const pool = alive.filter((v) => v.job === 'vibe').sort((a, b) => xpAt(b, job) - xpAt(a, job));
      for (const v of pool) {
        if (have >= want[job]) break;
        setJob(v, job); have++;
      }
    }
  }

  /** Nearest tree nobody else is chopping. Crewmates used to pile onto one
   *  tree and lose their progress whenever one of them felled it; only when
   *  no free tree stands within 40 units is a claimed one shared. */
  _nearestTree(p, v) {
    let free = null, fd = Infinity, any = null, ad = Infinity;
    for (const t of this.trees) {
      if (!t.alive) continue;
      const d = dist2D(p, t.pos);
      if (d < ad) { ad = d; any = t; }
      const c = t.claim;
      if (c && c !== v && !c.dead && c.job === 'wood' && c.jobTarget === t) continue;
      if (d < fd) { fd = d; free = t; }
    }
    return free && fd <= 40 ? free : any;
  }

  _releaseClaim(v) {
    if (v.jobTarget?.claim === v) v.jobTarget.claim = null;
  }

  /** Fell a tree: by a lumberjack (v), or by a bolt (v = null, +3 wood). */
  _fellTree(tree, v) {
    tree.alive = false;
    tree.felled = true;              // a stump stays until the sapling grows
    tree.claim = null;
    tree.respawn = rand(this.mods.regrow[0], this.mods.regrow[1]);
    if (v) {
      this.wood += this.mods.woodPer + (v.tier === 2 ? this.mods.aura : 0);
      this._gainXp(v, 'wood');
    } else {
      this.wood += 3;
    }
    const grp = tree.group;
    this.ctx.engine.addTween((tt) => { grp.rotation.z = tt * 1.35; }, 0.8, {
      onDone: () => { grp.visible = false; },
    });
    this._burst(tree.pos.clone().add(new THREE.Vector3(0, 1.5, 0)),
      { count: 20, colors: [0x6b4a33, 0x3f9152], speed: 3, gravity: -6, life: 0.9 });
    this._statsDirty = true;
  }

  _nearestRec(p, recs) {
    let best = null, bd = Infinity;
    for (const r of recs) {
      const d = dist2D(p, r.pos);
      if (d < bd) { bd = d; best = r; }
    }
    return best;
  }

  // ---- gathering spots: slots for vibe keepers ----

  /** Claim a free slot at the least crowded spot nearby (then the nearest
   *  spot with room anywhere). False when every spot is full: the keeper
   *  wanders instead, which spreads life across the island. */
  _claimSlot(v) {
    const pos = v.rig.group.position;
    let best = null, bs = Infinity, near = null, nd = Infinity;
    for (const s of this.spots) {
      if (s.used >= s.cap) continue;
      const d = dist2D(pos, s.pos);
      if (d < nd) { nd = d; near = s; }
      if (d > CLAIM_R) continue;
      const score = s.used / s.cap + d / (CLAIM_R * 4);
      if (score < bs) { bs = score; best = s; }
    }
    const spot = best ?? near;
    if (!spot) return false;
    const i = spot.slots.indexOf(null);
    spot.slots[i] = v;
    spot.used++;
    const a = spot.phase + (i / spot.cap) * Math.PI * 2;
    const r = rand(spot.ring[0], spot.ring[1]);
    let x = spot.pos.x + Math.cos(a) * r, z = spot.pos.z + Math.sin(a) * r;
    // a spot near the build limit has ring slots past the walkable rim; the
    // rim clamp would leave its keeper walking in place there for good
    const lim = LAND_R - 0.6, d = Math.hypot(x, z);
    if (d > lim) { x *= lim / d; z *= lim / d; }
    if (this._groundY(x, z) < WATER_Y + 0.8) {
      // still wet (a cove): take the ring point on the inland side instead
      const sd = Math.hypot(spot.pos.x, spot.pos.z) || 1;
      x = spot.pos.x - (spot.pos.x / sd) * r;
      z = spot.pos.z - (spot.pos.z / sd) * r;
    }
    v._slot = { spot, i, x, z };
    return true;
  }

  _releaseSlot(v) {
    const s = v._slot;
    if (!s) return;
    if (s.spot.slots[s.i] === v) { s.spot.slots[s.i] = null; s.spot.used--; }
    v._slot = null;
    v._atSpot = false;
  }

  // ============================================================
  //  AGES
  // ============================================================

  get ageDef() { return AGES[this.age - 1]; }

  _canAdvance() {
    const a = this.ageDef.advance;
    if (!a) return { ok: false, why: 'Final age' };
    for (const [k, n] of Object.entries(a.needs)) {
      if ((this.built[k] ?? 0) < n) return { ok: false, why: a.hint };
    }
    if (this.food < a.food || this.wood < a.wood || this.faith < a.faith) {
      return { ok: false, why: `Needs ${a.food}🌾 ${a.wood}🪵 ${a.faith}✦` };
    }
    return { ok: true };
  }

  _advanceAge() {
    const chk = this._canAdvance();
    if (!chk.ok) {
      this.toast(`Cannot advance: ${chk.why}`);
      this.ctx.audio.sfx('lose', { gain: 0.4 });
      return;
    }
    const a = this.ageDef.advance;
    this.food -= a.food; this.wood -= a.wood; this.faith -= a.faith;
    this.stats.faithSpent += a.faith;
    this.age++;
    const def = this.ageDef;
    this.ctx.audio.sfx('win');
    this.ctx.engine.pulse(1.2, 0.3);
    this.toast(`✨ AGE ${def.num} — THE ${def.name} AGE ✨`, 5000);
    this._burst(this.campfire.pos.clone().add(new THREE.Vector3(0, 3, 0)),
      { count: 140, colors: [0xffd76e, 0xff4d6d, 0x7c6cff, 0x4dd8ff], speed: 8, life: 1.8 });
    for (const v of this.villagers) if (!v.dead) v.joy = clamp(v.joy + 0.25, 0, 1);
    if (!this.ageDef.tools.includes(this.tool)) this.tool = 'select';
    this._advT = performance.now();
    this._setAmbient();
    this._restyleBuildings();
    this._statsDirty = true;
    this._flushStats(true);
  }

  _win() {
    this.won = true;
    this.stats.winT = Math.round(this._playT);
    this.faith += 100;
    this.ctx.audio.sfx('win');
    this.ctx.engine.pulse(1.6, 0.5);
    this.toast('💎 THE NEON MONUMENT RISES — SPRUNKI CIVILIZATION COMPLETE! 💎', 8000);
    const p = this.monument.group.position;
    for (let i = 0; i < 4; i++) {
      this._burst(p.clone().add(new THREE.Vector3(rand(-3, 3), 3 + i, rand(-3, 3))),
        { count: 90, colors: [0xffd76e, 0xff4d6d, 0x7c6cff, 0x4dd8ff, 0xffffff], speed: 9, life: 2 });
    }
    this.musicBless = 18;
    this._winMusic();
    // the summary card lands after the fanfare
    this._after(4, () => this._showVictory());
  }

  _showVictory() {
    if (!this.hud) return;
    const t = this.stats.winT ?? Math.round(this._playT);
    const alive = this._alive();
    this.hud.showVictory([
      ['Time', `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`],
      ['Maestros', String(alive.filter((v) => v.tier === 2).length)],
      ['Population', String(alive.length)],
      ['Born', String(this.stats.born)],
      ['Lost', String(this.stats.deaths)],
      ['Faith spent', String(Math.round(this.stats.faithSpent))],
      ['Rites learned', `${this.research.done.size} / 12`],
    ]);
  }

  // ============================================================
  //  MUSIC
  // ============================================================

  get _next() { return !!this.ctx.audio.soundNext; }

  _loop(id, gain) {
    const h = this.ctx.audio.playLoopRaw(id, gain);
    if (h) h.base = gain;
    return h;
  }

  /** Fade a loop out and stop it once silent (never a hard cut). */
  _fadeOut(h) {
    if (!h) return;
    h.setGain?.(0.0001, 1.5);
    this._fading.push({ h, t: 1.6 });
  }

  _stopAllMusic() {
    for (const h of this.ambientHandles) h?.stop();
    this.ambientHandles = [];
    this.musicHandles?.forEach((h) => h?.stop());
    this.musicHandles = null;
    for (const s of this._song) s?.h?.stop();
    this._song = [];
    for (const f of this._fading) f.h.stop(0.1);
    this._fading = [];
    this._blessLoops = false;
  }

  _winMusic() {
    if (this._next) { this._applyMix(0.4); return; }
    this._blessLoops = false;
    this.musicHandles?.forEach((h) => h?.stop());
    this.musicHandles = [
      this._loop('thump', 0.35),
      this._loop('nova', 0.3),
      this._loop('voxo', 0.28),
    ];
    this._applyMix(0.05);
  }

  /** The island's song grows with every age. */
  _setAmbient() {
    if (this._next) { this._updateSong(); return; }
    for (const h of this.ambientHandles) h?.stop();
    this.ambientHandles = this.ageDef.ambient.map(([id, gain]) => this._loop(id, gain));
    this._applyMix(0.05);
  }

  /** ?sound=next: the tribe's own Sprunkis play the island's song. Each slot
   *  takes the most practised vibe keeper of its category (a maestro is
   *  heard; smite them and their instrument falls silent), falling back to
   *  today's loop for that slot. Changed slots crossfade. */
  _updateSong() {
    const audio = this.ctx.audio;
    const cats = SONG_SLOTS[this.age - 1];
    const defaults = this.ageDef.ambient;
    const used = new Set();
    const want = cats.map((cat, i) => {
      let best = null;
      for (const v of this.villagers) {
        if (v.dead || v.job !== 'vibe' || v.strike || v.wanderer || v.spec.cat !== cat) continue;
        if (used.has(v.spec.id) || !audio.hasSound?.(v.spec.id)) continue;
        if (!best || (v.xp.vibe ?? 0) > (best.xp.vibe ?? 0)) best = v;
      }
      let id = best?.spec.id;
      if (!id) id = [defaults[i]?.[0], ...defaults.map(([d]) => d)].find((d) => d && !used.has(d));
      used.add(id);
      return { id, gain: defaults[i]?.[1] ?? 0.08, holder: best };
    });
    for (let i = 0; i < Math.max(this._song.length, want.length); i++) {
      const cur = this._song[i], w = want[i];
      if (cur && w && cur.id === w.id) { cur.holder = w.holder; continue; }
      if (cur) this._fadeOut(cur.h);
      this._song[i] = w?.id ? { ...w, h: this._loop(w.id, w.gain) } : null;
    }
    this._song.length = want.length;
    this._applyMix(0.4);
    const portraits = this.ctx.ui.portraits;
    this.hud?.setSong(this._song.filter(Boolean).map((s) => ({
      id: s.id, name: s.holder?.spec.name ?? CHAR_BY_ID[s.id]?.name ?? s.id, src: portraits?.get?.(s.id) ?? '',
    })));
  }

  /** One place sets every loop's level: its base gain, x3 during a party or
   *  after the win (?sound=next only, instead of stacking duplicate loops),
   *  x0.3 while Jason speaks. */
  _applyMix(ramp = 0.3) {
    const duck = this._duckT > 0 ? 0.3 : 1;
    const boost = this._next && (this.musicBless > 0 || this.won) ? 3 : 1;
    // only a CHANGE of level touches a loop: a fresh loop keeps its own
    // 0.4 s fade-in, and without a duck or a boost nothing here runs at all
    const set = (h, k) => {
      if (h?.base === undefined || (h.k ?? 1) === k) return;
      h.k = k;
      h.setGain?.(h.base * k, ramp);
    };
    for (const h of this.ambientHandles) set(h, duck);
    for (const h of this.musicHandles ?? []) set(h, duck);
    for (const s of this._song) set(s?.h, duck * boost);
  }

  _duck(dur) {
    this._duckT = dur + 0.15;
    this._applyMix(0.25);
  }

  /** A party: the tribe dances at the gathering spots. The MUSIC blessing
   *  brings today's blessing loops; an event's party (FESTIVAL) plays the
   *  island's own song by default and only adds loops under ?sound=next. */
  _startParty(dur, { event = false } = {}) {
    this.musicBless = Math.max(this.musicBless, dur);
    if (this._next) { this._applyMix(0.4); return; }
    if (event) return;
    this.musicHandles?.forEach((h) => h?.stop());
    this.musicHandles = [
      this._loop('thump', 0.4),
      this._loop('chime', 0.35),
      this._loop('nova', 0.3),
    ];
    this._blessLoops = true;       // the expiry hands the music back
    this._applyMix(0.05);
  }

  /** ?sound=next: fear darkens the island's music (phase II at a fearful
   *  net, III when terror rules or during BLACK's eclipse), with ±4 of
   *  hysteresis so it does not flicker. Default: the phase is never touched. */
  _applyMusicPhase() {
    if (!this._next) return;
    const net = this.fear - this.love;
    const cur = this._fearPhase;
    let p;
    if (this.fear > (cur === 3 ? 41 : 49)) p = 3;
    else if (net > (cur >= 2 ? 4 : 12)) p = 2;
    else p = 1;
    this._fearPhase = p;
    const want = Math.max(p, this._eclipse ? 3 : 1);
    if (want !== this._phaseSet) {
      this._phaseSet = want;
      this.ctx.audio.setPhase(want);
    }
  }

  // ============================================================
  //  RESEARCH (the Groove Temple)
  // ============================================================

  _templeSpeed() {
    if (!this.temple) return 1;
    let n = 0;
    for (const v of this.villagers) {
      if (v.dead || v.job !== 'vibe' || v.strike || v.wanderer) continue;
      if (dist2D(v.rig.group.position, this.temple.pos) < TEMPLE_R) n++;
    }
    return 1 + 0.08 * Math.min(10, n);
  }

  _researchTick() {
    const r = this.research;
    if (!r.active || !this.temple) return;
    const node = RESEARCH_BY_ID[r.active];
    const paid = r.paid[node.id] ?? 0;
    const rate = node.cost / node.time * TICK * this._templeSpeed();
    const pay = Math.max(0, Math.min(this.faith, rate, node.cost - paid));
    // the faith cap now only limits banking: the temple spends what comes in
    const stalled = pay < rate * 0.25 && paid + pay < node.cost;
    if (stalled && !r.stalled && this._playT - this._stallToastT > 20) {
      this._stallToastT = this._playT;
      this.toast('The temple falls silent: the rite needs faith.');
    }
    r.stalled = stalled;
    if (pay > 0) {
      this.faith -= pay;
      r.paid[node.id] = paid + pay;
      this.stats.faithSpent += pay;
    }
    if ((r.paid[node.id] ?? 0) >= node.cost - 1e-6) this._completeResearch(node);
  }

  _completeResearch(node) {
    const r = this.research;
    r.done.add(node.id);
    delete r.paid[node.id];
    if (r.active === node.id) r.active = null;
    r.stalled = false;
    this.mods = modsFor(r.done);
    // new XP thresholds re-rank everyone at once
    for (const v of this.villagers) {
      if (v.dead) continue;
      const t = tierOf(v, this.mods);
      if (t !== v.tier) { v.tier = t; this._refreshLook(v); }
    }
    this.ctx.audio.sfx('win');
    this.ctx.engine.pulse(1.1, 0.25);
    this.toast(`🛕 ${node.label}: ${node.desc}`, 5000);
    if (this.temple) {
      this._burst(this.temple.pos.clone().add(new THREE.Vector3(0, 3.2, 0)),
        { count: 90, colors: [BRANCHES.find((b) => b.id === node.br)?.color ?? 0xffd76e, 0xffffff], speed: 6, life: 1.6 });
    }
    this._statsDirty = true;
  }

  /** LOST RECORD: jump the running rite ahead by a share of its cost. */
  _boostResearch(frac) {
    const r = this.research;
    const node = r.active && RESEARCH_BY_ID[r.active];
    if (!node) return;
    r.paid[node.id] = Math.min(node.cost, (r.paid[node.id] ?? 0) + node.cost * frac);
    this._statsDirty = true;
  }

  _pickResearch(id) {
    const r = this.research, node = RESEARCH_BY_ID[id];
    if (!node) return;
    if (r.done.has(id)) { this.toast(`${node.label} is already learned`); return; }
    if (r.active === id) {
      r.active = null;
      r.stalled = false;
      this.toast(`${node.label} paused. Its progress is kept.`);
    } else {
      const why = lockReason(node, { age: this.age, temple: !!this.temple, done: r.done });
      if (why) { this.toast(`${node.label}: ${why}`); this.ctx.audio.sfx('lose', { gain: 0.4 }); return; }
      r.active = id;
      r.stalled = false;
      this.toast(`🛕 The temple begins ${node.label}`);
    }
    this.ctx.audio.sfx('click');
    this._statsDirty = true;
    this._refreshPanel();
  }

  _toggleResearch(force) {
    if (!this.panel) return;
    const open = force ?? !this.panel.open;
    if (open && !this.temple) {
      this.toast('Build the 🛕 TEMPLE (Age Ⅱ) to research rites');
      return;
    }
    if (open) { this.panel.show(this._panelState()); return; }
    // hand focus back to the button that opened the sheet
    const had = this.panel.el.contains(document.activeElement);
    this.panel.hide();
    if (had) document.querySelector('#god-toolbar [data-action="research"]')?.focus({ preventScroll: true });
  }

  _panelState() {
    return {
      age: this.age, temple: !!this.temple, research: this.research,
      faith: this.faith, speed: this._templeSpeed(),
    };
  }

  _refreshPanel() {
    if (this.panel?.open) this.panel.refresh(this._panelState());
  }

  // ============================================================
  //  EVENTS
  // ============================================================

  _eventTick() {
    const e = this.event;
    if (e) {
      e.def.tick?.(this, e, TICK);
      if (e.done || e.t <= 0) this._endEvent();
      return;
    }
    this._evT -= TICK;
    if (this._evT > 0) return;
    this._evT = rand(70, 130);
    const def = drawEvent(this, { last: this._evLast, cooldown: this._evCool, onceDone: this._evOnce });
    if (def) this._startEvent(def);
  }

  _startEvent(def) {
    const e = { def, t: def.dur, done: false };
    this.event = e;
    def.start(this, e);
    if (e.done) { this._endEvent(); return; }
    this.toast(`${def.icon} ${def.name}`, 3200);
    this._statsDirty = true;
  }

  _endEvent({ silent = false } = {}) {
    const e = this.event;
    if (!e) return;
    this.event = null;
    if (!silent) {
      try { e.def.end(this, e); } catch (err) { console.warn('[god] event end', e.def.id, err); }
    }
    this._evLast = e.def.id;
    this._evCool[e.def.id] = this._playT + EVENT_COOLDOWN;
    if (e.def.once) this._evOnce.add(e.def.id);
    this._statsDirty = true;
  }

  /** A random land point (null if none found): inside the island, on dry
   *  ground, clear of buildings / villagers / other chosen points. */
  _landPoint(rMin, rMax, { around = null, clearOf = 0, awayFromVillagers = 0, avoid = [] } = {}) {
    const cx = around?.x ?? 0, cz = around?.z ?? 0;
    for (let k = 0; k < 48; k++) {
      const a = rand(Math.PI * 2), r = rand(rMin, rMax);
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      if (Math.hypot(x, z) > LAND_R - 2) continue;
      const y = this._groundY(x, z);
      if (y < WATER_Y + 1.2) continue;
      const p = { x, z };
      if (clearOf && this.buildings.some((b) => dist2D(b.pos, p) < clearOf)) continue;
      if (clearOf && avoid.some((q) => dist2D(q, p) < clearOf * 2)) continue;
      if (awayFromVillagers && this._villagerNear(p, awayFromVillagers)) continue;
      return new THREE.Vector3(x, y, z);
    }
    return null;
  }

  /** WANDERER: a Sprunki lands by canoe on the shore and walks in. */
  _spawnWanderer() {
    // they land on the beach side (a canoe does not climb a cliff)
    let a = 0, x = 0, z = 0, ok = false;
    const coast = {};
    for (let k = 0; k < 32 && !ok; k++) {
      a = rand(Math.PI * 2);
      x = Math.cos(a) * (LAND_R - 1);
      z = Math.sin(a) * (LAND_R - 1);
      ok = this._groundY(x, z) > WATER_Y + 0.8 && (k > 24 || coastAt(x, z, coast).cliff < 0.3);
    }
    if (!ok) return null;
    const v = this._spawnVillager({ spec: pick(STUDIO_CAST), at: { x, z }, quiet: true });
    v.wanderer = true;
    v.joy = 0.72;
    // the canoe they came in, drifting and sinking away
    const canoe = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 1.9, 4, 10),
      new THREE.MeshStandardMaterial({ color: 0x7a4e2c, roughness: 0.8 }));
    canoe.scale.set(1, 0.42, 1);
    canoe.rotation.set(Math.PI / 2, 0, 0);
    const holder = new THREE.Group();
    holder.add(canoe);
    const shore = coastAt(x, z, coast).shoreR + 2.5;
    holder.position.set(Math.cos(a) * shore, WATER_Y + 0.12, Math.sin(a) * shore);
    holder.rotation.y = Math.atan2(Math.cos(a), Math.sin(a));
    this.scene.add(holder);
    const scene = this.scene;
    this.ctx.engine.addTween((t) => { holder.position.y = WATER_Y + 0.12 - Math.max(0, t - 0.6) * 2; }, 30, {
      onDone: () => { scene.remove(holder); canoe.geometry.dispose(); canoe.material.dispose(); },
    });
    this._burst(new THREE.Vector3(x, this._groundY(x, z) + 0.8, z),
      { count: 30, colors: [0x9fd8ff, 0xffffff], speed: 2.4, gravity: -4 });
    this.toast(`🛶 ${v.spec.name} paddles ashore. Welcome them, or smite them for +15✦`, 4200);
    return v;
  }

  /** A wanderer arrives: they join with a head start in their natural craft. */
  _welcome(v) {
    if (v.dead || !v.wanderer) return;
    v.wanderer = false;
    const cls = MASTERY.affinity[v.spec.cat];
    const job = cls === 'groove' ? 'vibe' : v.spec.cat === 'beat' ? 'wood' : 'food';
    v.xp[job] = Math.max(v.xp[job] ?? 0, 10);
    v.job = null;                          // force the tier refresh in _setJob
    this._setJob(v, job);
    const rank = MASTERY.tiers[v.tier]?.name ?? '';
    const jobName = { wood: 'lumberjack', food: 'gatherer', vibe: 'vibe keeper' }[job];
    this.toast(`${v.spec.name} joins the tribe: a ${rank} ${jobName}!`);
    this._burst(v.rig.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)),
      { count: 40, colors: [0xffd76e, v.spec.color, 0xffffff], speed: 3, gravity: -2 });
    this.ctx.audio.sfx('pop');
    this._statsDirty = true;
  }

  /** BLACK'S ECLIPSE on / off: BLACK on the totem nearest the camp, the
   *  island goes dark and the villagers show their horror costumes. Under
   *  ?sound=next the music drops to the horror phase as well. */
  _setEclipse(on) {
    if (on && !this._eclipse) {
      const totems = this.spots.filter((s) => s.kind === 'totem');
      const at = this._nearestRec(this.campfire.pos, totems);
      const base = at?.pos ?? this.campfire.pos;
      const top = at ? 2.5 : 0;
      const spec = CHAR_BY_ID.echo;
      const ecl = { rig: null, pos: new THREE.Vector3(base.x, this._groundY(base.x, base.z) + top, base.z + (at ? 0 : 2.5)) };
      this._eclipse = ecl;
      const place = (rig, scale) => {
        rig.group.scale.setScalar(scale);
        rig.group.position.copy(ecl.pos);
        this._applyRigShadows(rig);
        this.scene.add(rig.group);
        ecl.rig = rig;
      };
      place(createSprunki(spec, { scale: 1 }), 1.25);
      ecl.rig.setTint?.('corrupt');
      const gen = this._gen;
      loadSpriteManifest().then((man) => {
        const files = man?.[spec.id];
        if (!files?.idle || this._eclipse !== ecl || gen !== this._gen) return null;
        return createSpriteRig(spec, files, { keys: ['idle', 'anim'] }).then((srig) => {
          if (this._eclipse !== ecl || gen !== this._gen) { disposeRig(srig); return; }
          const old = ecl.rig;
          srig.cameraRef = this.camera;
          place(srig, 1.25);
          srig.setPhaseLook(3);
          this.scene.remove(old.group);
          disposeRig(old);
        });
      }).catch(() => {});
      this.atmo.eclipse = 1;
      this._burst(ecl.pos.clone().add(new THREE.Vector3(0, 1, 0)),
        { count: 70, colors: [0x000000, 0x6a5aa8, 0xffffff], speed: 4, gravity: -1, life: 1.6 });
      this.ctx.audio.sfx('phasedown');
    } else if (!on && this._eclipse) {
      const ecl = this._eclipse;
      this._eclipse = null;
      if (ecl.rig) {
        this._burst(ecl.rig.group.position.clone().add(new THREE.Vector3(0, 1, 0)),
          { count: 60, colors: [0x6a5aa8, 0xffffff], speed: 4, gravity: -2 });
        this.scene.remove(ecl.rig.group);
        disposeRig(ecl.rig);
      }
      this.atmo.eclipse = 0;
      this.ctx.audio.sfx('phaseup');
    }
    for (const v of this.villagers) if (!v.dead) this._refreshLook(v);
    this._applyMusicPhase();
  }

  // ---- pickups: star shards and lost records ----

  _spawnPickup(p, { kind = 'shard', value = 0, onPick = null, life = 90 } = {}) {
    let mesh;
    if (kind === 'record') {
      mesh = new THREE.Group();
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.05, 28),
        new THREE.MeshStandardMaterial({ color: 0x111116, roughness: 0.25, metalness: 0.3 }));
      const label = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.06, 20),
        new THREE.MeshStandardMaterial({ color: 0xffd76e, emissive: 0xffb35c, emissiveIntensity: 1.8 }));
      mesh.add(disc, label);
      mesh.rotation.x = 0.5;
    } else {
      mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0),
        new THREE.MeshStandardMaterial({ color: 0x9fe8ff, emissive: 0x4dd8ff, emissiveIntensity: 2.2, roughness: 0.2 }));
    }
    mesh.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    const pos = new THREE.Vector3(p.x, this._groundY(p.x, p.z), p.z);
    mesh.position.copy(pos).add(new THREE.Vector3(0, 0.9, 0));
    this.scene.add(mesh);
    const pk = { kind, pos, mesh, value, onPick, life, fetcher: null, gone: false, t: rand(10) };
    this.pickups.push(pk);
    return pk;
  }

  _removePickup(pk) {
    if (pk.gone) return;
    pk.gone = true;
    this.pickups = this.pickups.filter((x) => x !== pk);
    if (pk.fetcher?._fetch === pk) pk.fetcher._fetch = null;
    pk.mesh.removeFromParent();
    pk.mesh.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  }

  _collectPickup(pk, v) {
    if (pk.gone) return;
    this.ctx.audio.sfx('pickup');
    this._burst(pk.mesh.position.clone(), { count: 36, colors: [0x9fe8ff, 0xffd76e, 0xffffff], speed: 3, gravity: -2 });
    if (pk.onPick) pk.onPick(v);
    else {
      this._addFaith(pk.value, true);
      this.toast(`${v.spec.name} found a Star Shard: +${pk.value}✦`);
    }
    this._removePickup(pk);
    this._statsDirty = true;
  }

  /** Send the nearest free vibe keeper to fetch each unclaimed pickup. */
  _assignFetchers() {
    for (const pk of this.pickups) {
      const f = pk.fetcher;
      if (f && !f.dead && f._fetch === pk && f.job === 'vibe' && !f.strike && f.panic <= 0) continue;
      if (f?._fetch === pk) f._fetch = null;    // hired away, striking or scared off
      pk.fetcher = null;
      let best = null, bd = 45;
      for (const v of this.villagers) {
        if (v.dead || v.job !== 'vibe' || v.strike || v.wanderer || v.panic > 0 || v._fetch) continue;
        const d = dist2D(v.rig.group.position, pk.pos);
        if (d < bd) { bd = d; best = v; }
      }
      if (best) { best._fetch = pk; pk.fetcher = best; }
    }
  }

  // ============================================================
  //  UI — dynamic toolbar & stats
  // ============================================================

  _cost(id) {
    const t = TOOLS[id];
    return { wood: id === 'monument' ? this.mods.monumentWood : (t.wood ?? 0), faith: t.faith ?? 0 };
  }

  /** Why a tool cannot be used at all right now (not affordability). */
  _lockWhy(id) {
    if (id === 'temple' && this.temple) return 'The temple already stands';
    if (id === 'monument') {
      if (this.built.monument) return 'The monument already stands';
      if (!hasTier3(this.research)) return 'Needs a tier-Ⅲ rite from the Groove Temple';
    }
    return null;
  }

  _toolbarSpec() {
    const tools = this.ageDef.tools.map((id) => {
      const t = TOOLS[id];
      const c = this._cost(id);
      const costText = [c.wood ? `${c.wood}🪵` : '', c.faith ? `${c.faith}✦` : ''].filter(Boolean).join(' ');
      const why = this._lockWhy(id);
      const aria = `${t.label}${c.wood ? `, ${c.wood} wood` : ''}${c.faith ? `, ${c.faith} faith` : ''}${why ? `. ${why}` : ''}`;
      return { id, icon: t.icon, label: t.label, kind: t.kind, group: t.group, costText, aria, locked: !!why };
    });
    const actions = [];
    if (this.temple) {
      actions.push({ id: 'research', icon: '📜', label: 'RITES', aria: 'Groove Temple research (T)' });
    }
    actions.push({ id: 'home', icon: '⌂', label: 'HOME', aria: 'Centre the camera on the camp (H)' });
    const adv = this.ageDef.advance;
    if (adv) {
      const next = AGES[this.age];
      const ready = this._canAdvance().ok;
      actions.push({
        id: 'advance', icon: '⏫', label: `AGE ${next.num}`, sub: ready ? 'READY' : '', cls: 'advance' + (ready ? ' ready' : ''),
        aria: `Advance to the ${next.name} age: ${adv.food} food, ${adv.wood} wood, ${adv.faith} faith. ${adv.hint}${ready ? '. Ready' : ''}`,
      });
    }
    return { tools, armed: this.tool, actions };
  }

  _buildToolbar() {
    if (!this.hud) return;
    const spec = this._toolbarSpec();
    this._tbKey = JSON.stringify(spec);
    this.hud.buildToolbar(spec);
  }

  /** What the next age still needs, as a checklist (or the win goal in Ⅳ). */
  _nextSpec() {
    const a = this.ageDef.advance;
    if (a) {
      const items = Object.entries(a.needs).map(([k, n]) => {
        const have = Math.min(n, this.built[k] ?? 0);
        return { text: `${TOOLS[k].icon}${have}/${n}`, ok: have >= n };
      });
      items.push({ text: `🌾${Math.floor(Math.min(this.food, a.food))}/${a.food}`, ok: this.food >= a.food });
      items.push({ text: `🪵${Math.floor(Math.min(this.wood, a.wood))}/${a.wood}`, ok: this.wood >= a.wood });
      items.push({ text: `✦${Math.floor(Math.min(this.faith, a.faith))}/${a.faith}`, ok: this.faith >= a.faith });
      return { label: `⏫${AGES[this.age].num}`, items };
    }
    if (this.won) return { label: '💎', items: [{ text: 'COMPLETE', ok: true }] };
    const c = this._cost('monument');
    return {
      label: '💎',
      items: [
        { text: '🛕 tier-Ⅲ rite', ok: hasTier3(this.research) },
        { text: `🪵${Math.floor(Math.min(this.wood, c.wood))}/${c.wood}`, ok: this.wood >= c.wood },
        { text: `✦${Math.floor(Math.min(this.faith, c.faith))}/${c.faith}`, ok: this.faith >= c.faith },
      ],
    };
  }

  /** HUD writes, batched: at most every 0.25 s, or at once when forced. They
   *  used to run on every felled tree and every food cycle. */
  _flushStats(force = false) {
    if (!this.hud || (!force && !this._statsDirty)) return;
    this._statsDirty = false;
    const alive = this._alive();
    const cap = this._popCap();
    const def = this.ageDef;
    this.hud.setStats({
      ageLabel: `${def.num} ${def.name}`,
      pop: alive.length, cap: cap.cap, housing: cap.housing, max: cap.max,
      maestros: alive.filter((v) => v.tier === 2).length,
      food: this.food, wood: this.wood, joy: this._avgJoy(), faith: this.faith, faithCap: this.mods.faithCap,
      next: this._nextSpec(),
    });
    this.hud.setMeter(this.fear, this.love);
    const e = this.event;
    this.hud.setEvent(e ? { icon: e.def.icon, name: e.def.name, hint: e.def.hint, p: e.t / e.def.dur } : null);
    const key = JSON.stringify(this._toolbarSpec());
    if (key !== this._tbKey) this._buildToolbar();
    else this.hud.checkFit();
    // the running rite's % is written in place: a rebuild would drop focus
    const r = this.research;
    const a = r.active && RESEARCH_BY_ID[r.active];
    this.hud.setActionSub('research', a ? `${Math.round(Math.min(1, (r.paid[a.id] ?? 0) / a.cost) * 100)}%` : '');
    this._refreshPanel();
  }

  // ============================================================
  //  ENTER / EXIT
  // ============================================================

  enter() {
    if (!this._built) this._build();
    const { engine } = this.ctx;
    engine.setScene(this.scene, this.camera, { fx: true });
    engine.grade.uniforms.uVignette.value = 1.0;
    const root = document.getElementById('hud-god');
    root.classList.remove('hidden');

    this.hud ??= new GodHud(root, {
      onTool: (id, e) => this._onTool(id, e),
      onAction: (id) => this._onAction(id),
    });
    this.panel ??= new ResearchPanel(root, {
      onPick: (id) => this._pickResearch(id),
      onClose: () => this._toggleResearch(false),
    });

    this.controls = this.controls ?? new OrbitControls(this.camera, engine.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 18;
    this.controls.maxDistance = 130;
    this.controls.maxPolarAngle = 1.38;
    // pan along the ground (right-drag, two fingers); the target is kept on
    // the island in update()
    this.controls.enablePan = true;
    this.controls.screenSpacePanning = false;
    this.controls.enabled = true;
    this._onCam = () => { this._aimDirty = true; };
    this.controls.addEventListener('change', this._onCam);

    this._unQuality = engine.onQuality(() => this._onTier());
    this._onTier();

    this._phaseSet = 1;
    this._setAmbient();
    if (this.won) this._winMusic();
    this._applyMusicPhase();

    const canvas = engine.renderer.domElement;
    this._pDown = null;
    this._pointers = new Set();
    this._multi = false;
    this._lastTap = null;
    this._onPointerDown = (e) => {
      this._pointers.add(e.pointerId);
      // a second finger means pinch or pan: no tool fires from this gesture
      if (this._pointers.size > 1) { this._multi = true; this._pDown = null; return; }
      if (e.button !== 0) { this._pDown = null; return; }
      this._pDown = { x: e.clientX, y: e.clientY };
    };
    this._onPointerUp = (e) => {
      this._pointers.delete(e.pointerId);
      if (this._multi) {
        if (!this._pointers.size) this._multi = false;
        this._pDown = null;
        return;
      }
      if (e.button !== 0 || !this._pDown) { this._pDown = null; return; }
      const moved = Math.hypot(e.clientX - this._pDown.x, e.clientY - this._pDown.y);
      this._pDown = null;
      if (moved < 6) this._tap(e);
    };
    this._onPointerCancel = (e) => {
      this._pointers.delete(e.pointerId);
      if (!this._pointers.size) this._multi = false;
      this._pDown = null;
    };
    this._onPointerMove = (e) => {
      this._setPointer(e);
      this._aimDirty = true;
    };
    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerCancel);
    canvas.addEventListener('pointermove', this._onPointerMove);

    this._onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      // not under the pause card, and not while a slider or field has the keys
      const pp = document.getElementById('pause-panel');
      if (pp && !pp.classList.contains('hidden')) return;
      if (e.target?.closest?.('input, select, textarea')) return;
      const k = e.key?.toLowerCase();
      if (k === 't') this._toggleResearch();
      else if (k === 'h') this._focusCamera(0, 0);
    };
    addEventListener('keydown', this._onKey);

    // always re-enter unarmed
    this.tool = 'select';
    this._marker = null;
    this._buildToolbar();
    this._flushStats(true);
    this.toast(this.age === 1 && !this.stats.born && this._playT < 5
      ? 'A small tribe gathers around a fire. Guide them through the ages.'
      : 'They believe in you. Do not disappoint them. Or do.');
    this.voice.load();
    this.voice.hello();
    this._enterT = this._playT;
  }

  exit() {
    document.getElementById('hud-god').classList.add('hidden');
    this.panel?.hide();
    this.hud?.hideVictory();
    this.hud?.closeFlyout();
    const canvas = this.ctx.engine.renderer.domElement;
    canvas.removeEventListener('pointerdown', this._onPointerDown);
    canvas.removeEventListener('pointerup', this._onPointerUp);
    canvas.removeEventListener('pointercancel', this._onPointerCancel);
    canvas.removeEventListener('pointermove', this._onPointerMove);
    removeEventListener('keydown', this._onKey);
    this.controls.removeEventListener('change', this._onCam);
    this.controls.enabled = false;
    this._unQuality?.();
    this._unQuality = null;
    this._camTween?.cancel();
    this._camTween = null;
    this._stopAllMusic();
    this.musicBless = 0;
    this._duckT = 0;
    // the World and the Studio must never inherit a phase set here
    if (this._phaseSet > 1) this.ctx.audio.setPhase(1);
    this._phaseSet = 1;
  }

  /** Pause panel RESTART (and the victory card's NEW TRIBE): a new tribe on a
   *  new island in the Stone Groove age. Every dynamic list hangs off the
   *  scene, so the scene itself is torn down and rebuilt: that is the one
   *  reset that cannot forget a list. The camera, controls and input
   *  bindings are this instance's and survive. */
  restart() {
    this._stopAllMusic();
    if (this._phaseSet > 1) this.ctx.audio.setPhase(1);
    this._phaseSet = 1;
    this.panel?.hide();
    this.hud?.hideVictory();
    this._camTween?.cancel();
    this._camTween = null;
    this._disposeRound();
    this._pending = null;
    this._resetState();
    this._build();
    this.controls.target.set(0, 2, 0);
    this.ctx.engine.setScene(this.scene, this.camera, { fx: true });
    this._setAmbient();
    this._buildToolbar();
    this._flushStats(true);
  }

  /** Free the round: villagers first (their rigs share geometry across
   *  modes), then everything else in the scene except shared geometry and
   *  the engine's pooled lights. */
  _disposeRound() {
    this._gen++;
    this.ctx.engine.clearFx?.();
    if (this.event) this._endEvent({ silent: true });
    for (const v of this.villagers) {
      v.dead = true;                 // late sprite upgrades and tweens see a dead round
      this._setShieldMesh(v, false);
      v.rig.group.removeFromParent();
      disposeRig(v.rig);
    }
    if (this._eclipse?.rig) { this._eclipse.rig.group.removeFromParent(); disposeRig(this._eclipse.rig); }
    this._eclipse = null;
    this.bursts.dispose();
    this.scene.traverse((o) => {
      if (o.name === 'engine-fx') return;
      if (o.isLight) o.dispose?.();   // the sun's shadow map, otherwise +1 texture per restart
      if (o.isInstancedMesh) o.dispose();   // the instance buffers
      if (o.geometry && !o.geometry.userData?.shared) o.geometry.dispose();
      const m = o.material;
      if (Array.isArray(m)) m.forEach((x) => x.dispose?.()); else m?.dispose?.();
    });
    this.scene.clear();
    // what the traversal cannot reach: the sea's depth texture, the other
    // ages' materials, shared materials no mesh held (the sky envs stay
    // cached in the engine for the next round)
    this.water?.dispose();
    this.kit?.dispose();
    for (const m of Object.values(this._mats ?? {})) m.dispose();
    this._graveGeo = null;
  }

  onEscape() {
    if (this.panel?.open) { this._toggleResearch(false); return true; }
    if (this.hud?.victoryOpen) { this.hud.hideVictory(); return true; }
    if (this.hud?.closeFlyout()) return true;
    if (this._marker) { this._marker = null; return true; }
    if (this.tool !== 'select') { this._arm('select'); return true; }
    return false;
  }

  // ============================================================
  //  SAVE — the tribe survives a reload
  // ============================================================

  serialize() {
    if (!this._built) return this._pending;
    const r2 = (x) => Math.round(x * 100) / 100;
    const r = this.research;
    // a running event is not saved (it simply ends), so a once-per-game one
    // that is under way already counts as spent, or a reload would replay it
    const once = new Set(this._evOnce);
    if (this.event?.def.once) once.add(this.event.def.id);
    return {
      v: SAVE_VERSION,
      seed: this.seed,
      age: this.age, won: this.won,
      faith: r2(this.faith), food: r2(this.food), wood: r2(this.wood),
      playT: Math.round(this._playT),
      day: r2(this.dayT),
      stats: { ...this.stats, faithSpent: Math.round(this.stats.faithSpent) },
      fear: r2(this.fear), love: r2(this.love),
      buildings: this.buildings.map((b) => [b.kind, r2(b.pos.x), r2(b.pos.z), r2(b.group.rotation.y), b.free ? 1 : 0]),
      trees: this.trees.map((t) => [r2(t.pos.x), r2(t.pos.z), r2(t.baseScale), (t.alive || t.growing) ? 1 : 0, r2(Math.max(0, t.respawn))]),
      berries: this.berries.filter((b) => !b.temp).map((b) => [r2(b.pos.x), r2(b.pos.z)]),
      graves: this.graves.map((g) => [r2(g.position.x), r2(g.position.z), r2(g.rotation.y)]),
      villagers: this.villagers.filter((v) => !v.dead).map((v) => ({
        id: v.spec.id, x: r2(v.rig.group.position.x), z: r2(v.rig.group.position.z),
        hunger: r2(v.hunger), joy: r2(v.joy), health: r2(v.health), sick: v.sick,
        job: v.job, xp: { wood: r2(v.xp.wood), food: r2(v.xp.food), vibe: r2(v.xp.vibe) }, shield: v.shield,
      })),
      research: {
        active: r.active,
        paid: Object.fromEntries(Object.entries(r.paid).map(([k, x]) => [k, r2(x)])),
        done: [...r.done],
      },
      ev: { t: r2(this._evT), last: this._evLast, cool: this._evCool, once: [...once] },
    };
  }

  /** Called once, before the first enter(): keep the save for _build. */
  deserialize(o) {
    if (o && typeof o === 'object' && o.v === SAVE_VERSION && Array.isArray(o.villagers)) this._pending = o;
  }

  _restore(o) {
    const num = (x, lo, hi, d) => (Number.isFinite(Number(x)) ? clamp(Number(x), lo, hi) : d);
    const arr = (x) => (Array.isArray(x) ? x : []);
    this.age = Math.round(num(o.age, 1, 4, 1));
    this.won = !!o.won;
    this.faith = num(o.faith, 0, 1e6, 40);
    this.food = num(o.food, 0, 1e6, 12);
    this.wood = num(o.wood, 0, 1e6, 15);
    this._playT = num(o.playT, 0, 1e8, 0);
    this.dayT = num(o.day, 0, 1, 0.1);
    const st = o.stats ?? {};
    this.stats = {
      deaths: num(st.deaths, 0, 1e6, 0), born: num(st.born, 0, 1e6, 0),
      faithSpent: num(st.faithSpent, 0, 1e9, 0), winT: st.winT == null ? null : num(st.winT, 0, 1e8, null),
    };
    this.fear = num(o.fear, 0, 100, 0);
    this.love = num(o.love, 0, 100, 0);

    const rs = o.research ?? {};
    const done = new Set(arr(rs.done).filter((id) => RESEARCH_BY_ID[id]));
    this.research = freshResearch();
    this.research.done = done;
    for (const [id, x] of Object.entries(rs.paid ?? {})) {
      if (RESEARCH_BY_ID[id] && !done.has(id)) this.research.paid[id] = num(x, 0, RESEARCH_BY_ID[id].cost, 0);
    }
    if (RESEARCH_BY_ID[rs.active] && !done.has(rs.active)) this.research.active = rs.active;
    this.mods = modsFor(done);

    const trees = arr(o.trees).filter((t) => Array.isArray(t) && t.length >= 5).map(([x, z, s, alive, respawn]) => ({
      x: num(x, -ISLAND_R, ISLAND_R, 0), z: num(z, -ISLAND_R, ISLAND_R, 0), s: num(s, 0.5, 2, 1),
      alive: !!alive, respawn: num(respawn, 0, 60, 0),
    }));
    const berries = Array.isArray(o.berries)
      ? o.berries.filter((b) => Array.isArray(b)).map(([x, z]) => ({ x: num(x, -ISLAND_R, ISLAND_R, 0), z: num(z, -ISLAND_R, ISLAND_R, 0) }))
      : null;
    this._buildNature(trees.length ? trees : null, berries);
    this._buildCampfire(new THREE.Vector3(2, 0, -2));

    for (const b of arr(o.buildings)) {
      if (!Array.isArray(b)) continue;
      const [kind, x, z, rot, free] = b;
      if (TOOLS[kind]?.kind !== 'build') continue;
      if ((kind === 'monument' || kind === 'temple') && this.built[kind]) continue;
      this._addBuilding(kind, { x: num(x, -ISLAND_R, ISLAND_R, 0), z: num(z, -ISLAND_R, ISLAND_R, 0) },
        { free: !!free, quiet: true, rotY: num(rot, -10, 10, 0) });
    }
    if (!this.houseList.length) this._addBuilding('hut', new THREE.Vector3(7, 0, 3), { free: true });

    for (const g of arr(o.graves).slice(-30)) {
      if (Array.isArray(g)) this._addGrave(num(g[0], -ISLAND_R, ISLAND_R, 0), num(g[1], -ISLAND_R, ISLAND_R, 0), num(g[2], -10, 10, 0));
    }

    const cast = new Set(STUDIO_CAST.map((c) => c.id));
    for (const s of arr(o.villagers).slice(0, POP_MAX_HIGH)) {
      if (!s || !cast.has(s.id)) continue;
      const v = this._spawnVillager({
        spec: CHAR_BY_ID[s.id], at: { x: num(s.x, -LAND_R, LAND_R, 0), z: num(s.z, -LAND_R, LAND_R, 0) }, quiet: true,
      });
      v.hunger = num(s.hunger, 0, 1, 0.3);
      v.joy = num(s.joy, 0, 1, 0.6);
      v.health = num(s.health, 0.05, 1, 1);
      v.sick = !!s.sick;
      v.xp = { wood: num(s.xp?.wood, 0, 1e6, 0), food: num(s.xp?.food, 0, 1e6, 0), vibe: num(s.xp?.vibe, 0, 1e6, 0) };
      v.job = ['wood', 'food', 'vibe'].includes(s.job) ? s.job : 'vibe';
      v.tier = tierOf(v, this.mods);
      if (s.shield) { v.shield = true; this._setShieldMesh(v, true); }
      this._refreshLook(v);
    }

    const ev = o.ev ?? {};
    this._evT = num(ev.t, 20, 200, rand(40, 80));
    this._evLast = EVENT_BY_ID[ev.last] ? ev.last : null;
    this._evCool = {};
    for (const [id, t] of Object.entries(ev.cool ?? {})) if (EVENT_BY_ID[id]) this._evCool[id] = num(t, 0, 1e8, 0);
    this._evOnce = new Set(arr(ev.once).filter((id) => EVENT_BY_ID[id]));
  }

  // ============================================================
  //  INTERACTION
  // ============================================================

  _setPointer(e) {
    this.pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  }

  /** Where the pointer's ray meets the island or the sea's surface (a ray
   *  march, not a mesh raycast). The sea is opaque: a click on the water
   *  lands where the player sees it, not on the sea floor behind it. */
  _groundPoint() {
    if (!this.hgrid) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.hgrid.raycast(this.raycaster.ray, new THREE.Vector3(), WATER_Y);
  }

  _addFaith(x, overCap = false) {
    if (!(x > 0)) return;
    const cap = this.mods.faithCap;
    if (overCap) this.faith += x;
    else if (this.faith < cap) this.faith = Math.min(this.faith + x, cap);
  }

  _pay(t, id) {
    const c = this._cost(id);
    const missing = [];
    if (c.wood && this.wood < c.wood) missing.push(`${c.wood}🪵`);
    if (c.faith && this.faith < c.faith) missing.push(`${c.faith}✦`);
    if (missing.length) {
      this.toast(`Not enough resources (${missing.join(' ')})`);
      this.ctx.audio.sfx('lose', { gain: 0.4 });
      return false;
    }
    this.wood -= c.wood;
    this.faith -= c.faith;
    this.stats.faithSpent += c.faith;
    this._statsDirty = true;
    return true;
  }

  /** The villager under the pointer, picked in SCREEN space: the nearest
   *  whose feet-to-head line passes within 28 px (touch) / 18 px (mouse).
   *  A 1.4-unit world radius was ~6 px at the default zoom on a phone. */
  _pickVillager() {
    const px = (this.pointer.x + 1) / 2 * innerWidth, py = (1 - this.pointer.y) / 2 * innerHeight;
    const lim = IS_TOUCH ? 28 : 18;
    let best = null, bd = lim;
    const toScreen = (vec) => {
      vec.project(this.camera);
      return vec.z < 1 ? [(vec.x + 1) / 2 * innerWidth, (1 - vec.y) / 2 * innerHeight] : null;
    };
    for (const v of this.villagers) {
      if (v.dead) continue;
      const p = v.rig.group.position;
      const a = toScreen(_v.set(p.x, p.y + 0.15, p.z));
      const b = toScreen(_v2.set(p.x, p.y + 1.9, p.z));
      if (!a || !b) continue;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy || 1;
      const t = clamp(((px - a[0]) * dx + (py - a[1]) * dy) / len2, 0, 1);
      const d = Math.hypot(px - (a[0] + dx * t), py - (a[1] + dy * t));
      if (d < bd) { bd = d; best = v; }
    }
    return best;
  }

  _arm(id) {
    this.tool = id;
    this._marker = null;
    this._aimDirty = true;
    this._ghostAt = null;
    this._buildToolbar();
  }

  _onTool(id, e) {
    // the toolbar is rebuilt on age-advance; swallow the second click of a
    // double-click on AGE UP so it can't arm (or re-advance) whatever lands there
    if (performance.now() - (this._advT ?? 0) < 400) return;
    const t = TOOLS[id];
    if (!t) return;
    const why = this._lockWhy(id);
    if (why) { this.toast(why); this.ctx.audio.sfx('lose', { gain: 0.4 }); return; }
    // blessings without a target cast at once instead of arming
    if (id === 'harvest' || id === 'music') {
      this._castBlessing(id);
      if (this.tool !== 'select') this._arm('select');
      return;
    }
    const next = this.tool === id && id !== 'select' ? 'select' : id;   // tap the armed tool again to disarm
    this._arm(next);
    this.ctx.audio.sfx('click');
    if (IS_TOUCH && next !== 'select' && (t.kind === 'wrath' || t.kind === 'build')) {
      this.toast(t.kind === 'wrath' ? 'Tap the island to aim, tap again to strike' : 'Tap the island to place, tap again to build');
    } else if (next === 'anthem') this.toast('Tap a villager to shield them');
  }

  _onAction(id) {
    if (performance.now() - (this._advT ?? 0) < 400) return;
    switch (id) {
      case 'advance': this._advanceAge(); break;
      case 'research': this._toggleResearch(); break;
      case 'home': this._focusCamera(0, 0); break;
      case 'continue': this.hud.hideVictory(); break;
      case 'newtribe':
        this.hud.hideVictory();
        this.ctx.engine.completeTweens();
        this.restart();
        break;
    }
  }

  /** Ease the orbit target (and the camera with it) to a ground point. */
  _focusCamera(x, z) {
    const r = Math.hypot(x, z);
    if (r > 50) { x *= 50 / r; z *= 50 / r; }
    const tg = this.controls.target;
    const from = tg.clone();
    const to = new THREE.Vector3(x, 2, z);
    this._camTween?.cancel();
    let last = from.clone();
    this._camTween = this.ctx.engine.addTween((k) => {
      const now = _v.lerpVectors(from, to, k);
      this.camera.position.add(_v2.subVectors(now, last));
      tg.copy(now);
      last.copy(now);
      this._aimDirty = true;
    }, 0.6, { ease: easeInOutQuad, onDone: () => { this._camTween = null; } });
  }

  _tap(e) {
    this._setPointer(e);
    // double-tap / double-click with LOOK flies the camera there
    const now = performance.now();
    const lt = this._lastTap;
    this._lastTap = { t: now, x: e.clientX, y: e.clientY };
    if (this.tool === 'select' && lt && now - lt.t < 350 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 24) {
      this._lastTap = null;
      const gp = this._groundPoint();
      if (gp) this._focusCamera(gp.x, gp.z);
      return;
    }
    this.hud?.closeFlyout();
    this._groundClick(e);
  }

  _groundClick(e) {
    const tool = this.tool;
    const t = TOOLS[tool];

    if (tool === 'select') {
      const gp = this._groundPoint();
      // TERMITES: a tap on the smouldering house pays to save it
      const ev = this.event;
      if (gp && ev?.def.id === 'termites' && ev.house && !ev.saved && dist2D(gp, ev.house.pos) < 4) {
        if (this.wood < 10) { this.toast('Saving the house takes 10🪵'); this.ctx.audio.sfx('lose', { gain: 0.4 }); return; }
        this.wood -= 10;
        ev.saved = true;
        ev.done = true;
        this.ctx.audio.sfx('bless');
        this._burst(ev.house.pos.clone().add(new THREE.Vector3(0, 2, 0)), { count: 50, colors: [0xb6ff8e, 0xffffff], speed: 3 });
        this.toast('Saved! The termites are gone.');
        this._statsDirty = true;
        return;
      }
      const best = this._pickVillager();
      if (best) {
        const jobName = best.wanderer ? 'wanderer' : best.strike ? 'striker'
          : ({ wood: 'lumberjack', food: 'gatherer', vibe: 'vibe keeper' }[best.job] ?? best.job);
        const rank = MASTERY.tiers[best.tier]?.name ?? '';
        this.toast(
          `${best.spec.name} — ${rank} ${jobName} · joy ${Math.round(best.joy * 100)}%` +
          `${best.shield ? ' · 🛡' : ''}${best.sick ? ' · SICK' : ''}`);
        return;
      }
      if (gp && this.temple && dist2D(gp, this.temple.pos) < 4) this._toggleResearch(true);
      return;
    }

    if (tool === 'anthem') {
      const v = this._pickVillager();
      if (!v) { this.toast('Aim the Anthem at a villager'); return; }
      if (v.shield) { this.toast(`${v.spec.name} is already shielded`); return; }
      if (!this._pay(t, tool)) return;
      const list = this.mods.anthemR > 0
        ? this.villagers.filter((x) => !x.dead && !x.shield && dist2D(x.rig.group.position, v.rig.group.position) < this.mods.anthemR)
        : [v];
      for (const x of list) {
        x.shield = true;
        this._setShieldMesh(x, true);
        this._burst(x.rig.group.position.clone().add(new THREE.Vector3(0, 1.2, 0)),
          { count: 44, colors: [0xffd76e, 0xffffff], speed: 3.5, gravity: -1.5 });
      }
      this.ctx.audio.sfx('bless');
      this.toast(list.length > 1 ? `🛡 The Choir shields ${list.length} villagers` : `🛡 ${v.spec.name} is protected by the Anthem`);
      this._love(6);
      this.voice.say('bless', 0.6);
      return;
    }

    const gp = this._groundPoint();
    if (!gp) return;
    const p = gp;
    // touch: wrath and building take two taps — the first shows the ring or
    // ghost where it will land, a second one close by within 3 s confirms
    if (IS_TOUCH && (t?.kind === 'wrath' || t?.kind === 'build')) {
      const m = this._marker;
      const now = performance.now();
      if (!m || m.tool !== tool || now - m.t > 3000 || dist2D(m.p, p) > 2.5) {
        this._marker = { tool, p: p.clone(), t: now };
        // a site that cannot take the building says why at once (the ghost is red)
        const pc = t.kind === 'build' ? this._placeCheck(tool, p) : null;
        if (pc && !pc.ok) this.toast(`Cannot build here: ${pc.why}`, 1800);
        else this.toast(t.kind === 'wrath' ? 'Tap again to strike' : 'Tap again to build', 1600);
        return;
      }
      p.copy(m.p);
      this._marker = null;
    }
    switch (tool) {
      case 'lightning': {
        if (!this._pay(t, tool)) return;
        this._smite(p);
        break;
      }
      case 'meteor': {
        if (!this._pay(t, tool)) return;
        this._launchMeteor(p);
        this._fear(18);
        this.voice.say('smite', 0.6);
        break;
      }
      case 'plague': {
        if (!this._pay(t, tool)) return;
        this._castPlague(p);
        this._fear(10);
        this.voice.say('smite', 0.6);
        break;
      }
      default: {
        if (t?.kind !== 'build') return;
        const why = this._lockWhy(tool);
        if (why) { this.toast(why); return; }
        const pc = this._placeCheck(tool, p);
        if (!pc.ok) { this.toast(`Cannot build here: ${pc.why}`); return; }
        if (!this._pay(t, tool)) return;
        this._addBuilding(tool, p, { rotY: this._nextRot });
        this._nextRot = rand(Math.PI * 2);
        this._ghostAt = null;          // the next ghost re-checks its site
        if (tool === 'temple') this.toast('🛕 The Groove Temple stands. Open its rites with 📜 or T.', 4200);
        // one-shot: back to LOOK after a build, unless Shift keeps it armed
        if (!e?.shiftKey) this._arm('select');
        break;
      }
    }
  }

  _castBlessing(id) {
    const t = TOOLS[id];
    if (id === 'harvest') {
      if (!this.farms.length && !this.berries.length) { this.toast('Nothing to bless yet'); return; }
      if (!this._pay(t, id)) return;
      this.ctx.audio.sfx('bless');
      for (const r of this._foodRecs) {
        this.food += r.farm ? this.mods.harvestFarm : 3;
        this._burst(r.pos.clone().add(new THREE.Vector3(0, 1.5, 0)),
          { count: 50, colors: [0xffd76e, 0xb6ff8e, 0xfff3c4], speed: 3, gravity: -2 });
      }
      for (const v of this.villagers) v.joy = clamp(v.joy + 0.1, 0, 1);
      this.toast('The harvest overflows!');
      if (this.event?.def.id === 'drought') { this._endEvent(); this.toast('The harvest breaks the drought!'); }
    } else {
      if (!this._pay(t, id)) return;
      this.ctx.audio.sfx('bless');
      this._startParty(this.mods.musicDur);
      this.toast('BLESSING OF MUSIC — the island dances!');
    }
    this._love(8);
    this.voice.say('bless', 0.6);
    this._statsDirty = true;
  }

  _fear(x) { this.fear = clamp(this.fear + x, 0, 100); }
  _love(x) { this.love = clamp(this.love + x, 0, 100); }

  // ============================================================
  //  DIVINE INTERVENTIONS
  // ============================================================

  /** The player's BOLT: the strike, the forks (FORKED BOLT), the fear. */
  _smite(p) {
    const kills = this._strikeLightning(p);
    this._fear(5 + 12 * kills);
    for (const tree of this._forkTargets(p)) {
      this._after(0.12 + rand(0.1), () => {
        if (!tree.alive) return;
        const k = this._strikeLightning(tree.pos.clone(), { fork: true });
        this._fear(12 * k);
      });
    }
    this.voice.say('smite', 0.6);
  }

  _forkTargets(p) {
    const n = this.mods.fork;
    if (!n) return [];
    return this.trees
      .filter((t) => t.alive && dist2D(t.pos, p) > 1.8 && dist2D(t.pos, p) < FORK_R)
      .sort((a, b) => dist2D(a.pos, p) - dist2D(b.pos, p))
      .slice(0, n);
  }

  /** A lightning strike. natural = a storm's bolt (free, never lethal);
   *  fork = a FORKED BOLT branch (lethal only right at the tree). Trees at
   *  the point burn down for +3 wood. Returns how many villagers died. */
  _strikeLightning(p, { natural = false, fork = false } = {}) {
    const { audio, engine } = this.ctx;
    audio.sfx('zap');
    if (!fork) setTimeout(() => audio.sfx('thunder'), 220);
    const pts = [];
    let x = p.x, z = p.z;
    const top = 60;
    const gy = Math.max(this._groundY(p.x, p.z), WATER_Y);     // over the sea: the surface
    for (let i = 0; i <= 8; i++) {
      const y = top - (top - gy) * (i / 8);
      pts.push(new THREE.Vector3(x, y, z));
      x += rand(-2.2, 2.2) * (i < 7 ? 1 : 0);
      z += rand(-2.2, 2.2) * (i < 7 ? 1 : 0);
    }
    const bolt = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0xeef4ff, transparent: true, opacity: 1 }));
    this.scene.add(bolt);
    // a pooled light: a new PointLight here recompiled every lit material
    engine.flash(_v.set(p.x, gy + 6, p.z), { color: 0xbfd4ff, intensity: fork ? 500 : 800, distance: 60, decay: 1.6, duration: 0.5 });
    engine.pulse(fork ? 0.8 : 1.4);
    const scene = this.scene;
    engine.addTween((t) => { bolt.material.opacity = 1 - t; }, 0.5, {
      onDone: () => { scene.remove(bolt); bolt.geometry.dispose(); bolt.material.dispose(); },
    });
    this._scorch(p, fork ? 1.4 : 2.2);
    this._burst(new THREE.Vector3(p.x, gy + 0.5, p.z),
      { count: fork ? 30 : 60, colors: [0xffffff, 0xbfd4ff, 0xffd76e], speed: 7 });
    for (const tree of this.trees) {
      if (tree.alive && dist2D(tree.pos, p) < 1.8) this._fellTree(tree, null);
    }
    // BLACK'S ECLIPSE: a bolt on BLACK banishes them
    const ecl = this._eclipse;
    if (!natural && ecl?.rig && dist2D(ecl.rig.group.position, p) < LETHAL.lightning + 0.6) {
      this._addFaith(50, true);
      this.toast('⚡ BLACK is banished! +50✦', 3600);
      if (this.event?.def.id === 'eclipse') this._endEvent();
    }
    const lethal = natural ? 0 : fork ? FORK_LETHAL : LETHAL.lightning;
    let kills = 0;
    for (const v of this.villagers) {
      if (v.dead) continue;
      const d = dist2D(v.rig.group.position, p);
      if (d < lethal) {
        if (!this._blockHarm(v, 4)) { v.health = 0; this._kill(v, 'smitten'); kills++; }
      } else if (d < 14) {
        v.panic = Math.max(v.panic, 4);
        v._fleeFrom = { x: p.x, z: p.z };
        v._fleeDir = null;
        v.joy = clamp(v.joy - 0.25, 0, 1);
      }
    }
    this._statsDirty = true;
    return kills;
  }

  _launchMeteor(p, { omen = false } = {}) {
    this.ctx.audio.sfx('meteor');
    const start = p.clone().add(new THREE.Vector3(rand(-30, 30), 75, rand(-30, 30)));
    const rock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(1.6, 0),
      new THREE.MeshStandardMaterial({
        color: 0x3a2a20, emissive: 0xff5a1e, emissiveIntensity: 2.5, roughness: 0.7,
      }));
    rock.position.copy(start);
    this.scene.add(rock);
    // a pooled light that follows the rock (released when the rock leaves the scene)
    const glow = this.ctx.engine.glow(rock, { color: 0xff7a2e, intensity: 300, distance: 40, decay: 1.8 });
    this.meteors.push({ mesh: rock, from: start, to: p.clone(), t: 0, dur: 1.15, glow, omen });
  }

  _impactMeteor(m) {
    const p = m.to;
    m.glow?.stop();
    this.scene.remove(m.mesh);
    m.mesh.geometry.dispose();
    m.mesh.material.dispose();
    const gy = Math.max(this._groundY(p.x, p.z), WATER_Y);
    this.ctx.audio.sfx('boomhit');
    this.ctx.engine.pulse(1.6, 0.3);
    this.ctx.engine.flash(_v.set(p.x, gy + 3, p.z), { color: 0xff8a3a, intensity: 900, distance: 50, decay: 1.6, duration: 0.6 });
    this._scorch(p, 5);
    this._burst(new THREE.Vector3(p.x, gy + 1, p.z),
      { count: 160, colors: [0xff5a1e, 0xffb02e, 0x774433, 0xffffff], speed: 11, gravity: -9, life: 1.7 });
    const ringGeo = new THREE.TorusGeometry(1, 0.35, 8, 40);
    const ring = new THREE.Mesh(ringGeo,
      new THREE.MeshBasicMaterial({ color: 0xffa054, transparent: true, opacity: 0.85 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.set(p.x, gy + 0.4, p.z);
    this.scene.add(ring);
    const scene = this.scene;
    this.ctx.engine.addTween((t) => {
      ring.scale.setScalar(1 + t * 14);
      ring.material.opacity = 0.85 * (1 - t);
    }, 0.9, { onDone: () => { scene.remove(ring); ringGeo.dispose(); ring.material.dispose(); } });
    let kills = 0;
    for (const v of this.villagers) {
      if (v.dead) continue;
      const d = dist2D(v.rig.group.position, p);
      if (d < LETHAL.meteor) {
        if (!this._blockHarm(v, 5)) { v.health = 0; this._kill(v, 'meteor'); kills++; }
      } else if (d < 20) {
        v.panic = Math.max(v.panic, 5);
        v._fleeFrom = { x: p.x, z: p.z };
        v._fleeDir = null;
        v.joy = clamp(v.joy - 0.35, 0, 1);
      }
    }
    if (m.omen) {
      // METEOR OMEN: every crater leaves a shard for the tribe to fetch
      this._spawnPickup(p, { kind: 'shard', value: 20 });
    } else {
      this._fear(4 * kills);
      if (this.mods.starfall) this._addStar(p);
    }
    this._statsDirty = true;
  }

  /** STARFALL: a crater shard that hums +2 faith per tick for 90 s. */
  _addStar(p) {
    const mesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.7, 0),
      new THREE.MeshStandardMaterial({ color: 0xe8d8ff, emissive: 0xc9a0ff, emissiveIntensity: 2.4, roughness: 0.2 }));
    mesh.position.set(p.x, this._groundY(p.x, p.z) + 1.1, p.z);
    mesh.castShadow = true;
    this.scene.add(mesh);
    this.stars.push({ mesh, life: 90 });
  }

  _castPlague(p) {
    this.ctx.audio.sfx('plague');
    const geo = new THREE.BufferGeometry();
    const N = Math.max(60, Math.round(240 * this.ctx.engine.tier.particles));
    const positions = new Float32Array(N * 3);
    const gy = this._groundY(p.x, p.z);
    for (let i = 0; i < N; i++) {
      const a = rand(Math.PI * 2), r = Math.sqrt(Math.random()) * LETHAL.plague;
      positions[i * 3] = p.x + Math.cos(a) * r;
      positions[i * 3 + 1] = gy + rand(0.3, 3.5);
      positions[i * 3 + 2] = p.z + Math.sin(a) * r;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const cloud = new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0x6dbb2e, size: 0.5, transparent: true, opacity: 0.5,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.scene.add(cloud);
    this.plagues.push({ cloud, pos: p.clone(), r: LETHAL.plague, life: 12 });
    this.toast('A sickness spreads…');
  }

  // GRAPHICS SEAM: a scorch mark that lies on the ground, bumps and all.
  _scorch(p, r) {
    const geo = new THREE.PlaneGeometry(r * 2.3, r * 2.3, 10, 10);
    geo.rotateX(-Math.PI / 2);
    const y = this._groundY(p.x, p.z);
    if (y < WATER_Y) { geo.dispose(); return; }            // the sea keeps no scorch
    conform(geo, (x, z) => this._groundY(p.x + x, p.z + z) - y, 0.07);
    const m = new THREE.Mesh(geo, this._mats.scorch);
    m.position.set(p.x, y, p.z);
    m.userData.noShadow = true;
    m.renderOrder = -1;
    this.scene.add(m);
    this.scorches.push(m);
    if (this.scorches.length > 14) {
      const old = this.scorches.shift();
      this.scene.remove(old);
      old.geometry.dispose();          // the material is shared
    }
  }

  /** Particle burst sized to the quality tier (MED: half the particles). */
  _burst(pos, opts) {
    const k = this.ctx.engine.tier?.particles ?? 1;
    this.bursts.spawn(pos, { ...opts, count: Math.max(4, Math.round((opts.count ?? 60) * k)) });
  }

  /** A timer that belongs to this round (a restart drops it). */
  _after(sec, fn) { this._later.push({ t: sec, fn }); }

  // ============================================================
  //  SIM
  // ============================================================

  _simTick() {
    const m = this.mods;
    const { cap } = this._popCap();
    let joySum = 0, alive = 0;

    this._assignJobs();
    const musicSpots = this.spots.filter((s) => s.music);

    for (const v of this.villagers) {
      if (v.dead) continue;
      v.hunger = clamp(v.hunger + 0.018 * m.hunger, 0, 1);
      if (v.sick) {
        v.health -= m.sickDmg;
        v.joy = clamp(v.joy - 0.04, 0, 1);
        if (Math.random() < m.cure) { v.sick = false; this._refreshLook(v); }
      }
      if (v.hunger >= 1) v.health -= 0.05;
      if (v.health <= 0) { this._kill(v, v.sick ? 'plague' : 'starvation'); continue; }
      if (!v.sick) v.health = clamp(v.health + 0.02, 0, 1);
      alive++;
      // joy: music blessing lifts everyone; vibe keepers generate their own;
      // music buildings lift whoever is near them
      let dj = (this.musicBless > 0 ? 0.06 : -m.joyDecay)
        + (v.job === 'vibe' && !v.strike ? 0.02 : 0)
        - (v.hunger > 0.8 ? 0.03 : 0)
        + (this.love > 50 ? 0.01 : 0);
      for (const s of musicSpots) {
        if (dist2D(v.rig.group.position, s.pos) < s.r) { dj += 0.01; break; }
      }
      v.joy = clamp(v.joy + dj, 0, 1);
      joySum += v.joy;
      if (v.strike || v.wanderer) continue;
      if (v.joy > 0.6) {
        // XP no longer stops at the faith cap, and ripens like the work lines
        if (v.job === 'vibe') this._gainXp(v, 'vibe', VIBE_XP);
        // every joyful villager tithes; a maestro vibe keeper tithes extra,
        // and keepers dancing in a music building's slot multiply it
        const bonus = (v.job === 'vibe' && v.tier === 2) ? m.aura : 0;
        const mult = (v.job === 'vibe' && v._atSpot && v._slot) ? v._slot.spot.mult : 1;
        this._addFaith((1 + bonus) * mult);
      } else if (this.fear > 50) {
        // terror has its own liturgy: the unhappy pray out of fear
        this._addFaith(0.5);
      }
    }
    // EQ towers hum pure faith — passive income stops at the cap
    this._addFaith(this.eqTowers ?? 0);
    // STARFALL shards
    for (let i = this.stars.length - 1; i >= 0; i--) {
      const s = this.stars[i];
      this._addFaith(2);
      s.life -= TICK;
      if (s.life <= 0) {
        s.mesh.removeFromParent();
        s.mesh.geometry.dispose();
        s.mesh.material.dispose();
        this.stars.splice(i, 1);
      }
    }

    this._researchTick();

    const birth = this._festival ? 0.9 : 0.45;
    if (alive > 0 && alive < cap && this.food > alive * 0.4 && (joySum / alive) > 0.55 && Math.random() < birth) {
      const nv = this._spawnVillager();
      this.stats.born++;
      this.toast(`${nv.spec.name} was born! ⬤ ${alive + 1}`);
    }

    this._eventTick();
    this._assignFetchers();
    if (this._next) this._updateSong();
    this._applyMusicPhase();
    // the greeting waits for the sound to wake (autostart, a first tap)
    if (this._playT - (this._enterT ?? 0) < 15) this.voice.hello();
    this._statsDirty = true;
  }

  // ============================================================
  //  PER-FRAME
  // ============================================================

  update(dt) {
    if (!this._built) return;
    const t = this.ctx.engine.time;
    this._playT += dt;
    this.dayT = (this.dayT + dt / DAY_LEN) % 1;
    this.sky.uniforms.uTime.value = t;
    this.water.uniforms.uTime.value = t;
    WIND.value = t;
    this.controls.update();
    // keep the pan on the island: the target stays over land at y = 2, and
    // the camera moves with it so the view does not swing
    const tg = this.controls.target;
    const tr = Math.hypot(tg.x, tg.z);
    if (tr > 50 || Math.abs(tg.y - 2) > 1e-3) {
      const k = tr > 50 ? 50 / tr : 1;
      const nx = tg.x * k, nz = tg.z * k;
      this.camera.position.x += nx - tg.x;
      this.camera.position.y += 2 - tg.y;
      this.camera.position.z += nz - tg.z;
      tg.set(nx, 2, nz);
    }

    for (let i = this._later.length - 1; i >= 0; i--) {
      const l = this._later[i];
      l.t -= dt;
      if (l.t <= 0) { this._later.splice(i, 1); l.fn(); }
    }

    this._tick += dt;
    if (this._tick > TICK) { this._tick = 0; this._simTick(); }

    this.fear = Math.max(0, this.fear - 0.2 * dt);
    this.love = Math.max(0, this.love - 0.15 * dt);

    if (this.event) {
      this.event.t -= dt;
      this.event.def.frame?.(this, this.event, dt);
    }

    this._applyAtmosphere(dt);

    // campfire flicker (the fire burns brighter after dark)
    if (this.fireLight) {
      this.fireLight.intensity = (24 + Math.sin(t * 9) * 5 + Math.sin(t * 23) * 3) * (1 + 0.9 * this._nightK);
      this.fireFlame.material.uniforms.uTime.value = t;
      this.fireFlame.scale.y = 1 + Math.sin(t * 7) * 0.12;
    }

    if (this.musicBless > 0) {
      this.musicBless -= dt;
      if (this.musicBless <= 0) {
        // after the victory, the victory mix comes back (it used to be
        // replaced by the blessing loops for good); a festival never
        // swapped any loops, so it has nothing to hand back
        if (this._next) this._applyMix(0.8);
        else if (this._blessLoops) {
          this._blessLoops = false;
          if (this.won) this._winMusic();
          else {
            this.musicHandles?.forEach((h) => h?.stop());
            this.musicHandles = null;
          }
        }
      }
    }
    if (this._duckT > 0) {
      this._duckT -= dt;
      if (this._duckT <= 0) this._applyMix(0.4);
    }
    for (let i = this._fading.length - 1; i >= 0; i--) {
      const f = this._fading[i];
      f.t -= dt;
      if (f.t <= 0) { f.h.stop(0.1); this._fading.splice(i, 1); }
    }

    this._updateCursor();

    // trees: respawn cycle — a regrowing sapling only becomes choppable once
    // fully grown, so camping lumberjacks can't mow it the moment it appears
    for (const tree of this.trees) {
      if (tree.alive || tree.growing) continue;
      tree.respawn -= dt;
      if (tree.respawn <= 0) {
        tree.growing = true;
        tree.felled = false;
        tree.group.visible = true;
        tree.group.rotation.z = 0;
        const target = tree.baseScale;
        tree.group.scale.setScalar(0.01);
        this.ctx.engine.addTween((tt) => tree.group.scale.setScalar(Math.max(0.01, target * tt)), 1.6, {
          onDone: () => { tree.growing = false; tree.alive = true; },
        });
      }
    }

    this.treeField.sync(this.trees);
    if (this._cablesDirty) this._rebuildCables();

    // meteors
    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const m = this.meteors[i];
      m.t += dt;
      const kk = Math.min(1, m.t / m.dur);
      m.mesh.position.lerpVectors(m.from, m.to, kk * kk);
      m.mesh.rotation.x += dt * 7; m.mesh.rotation.y += dt * 5;
      if (Math.random() < 0.7) {
        this._burst(m.mesh.position, { count: 3, colors: [0xff7a2e, 0xffb02e], speed: 1, gravity: 1, life: 0.5, size: 0.2 });
      }
      if (kk >= 1) { this.meteors.splice(i, 1); this._impactMeteor(m); }
    }

    // plague clouds
    for (let i = this.plagues.length - 1; i >= 0; i--) {
      const pl = this.plagues[i];
      pl.life -= dt;
      pl.cloud.material.opacity = 0.5 * clamp(pl.life / 3, 0, 1);
      pl.cloud.rotation.y += dt * 0.3;
      if (pl.life <= 0) {
        this.scene.remove(pl.cloud);
        pl.cloud.geometry.dispose();
        pl.cloud.material.dispose();
        this.plagues.splice(i, 1);
        continue;
      }
      for (const v of this.villagers) {
        if (v.dead || v.sick) continue;
        if (dist2D(v.rig.group.position, pl.pos) < pl.r) {
          if (!this._blockHarm(v, 3)) { v.sick = true; this._refreshLook(v); }
        }
      }
    }

    // villagers
    const beat = this.ctx.audio.beatPos;
    for (const v of this.villagers) {
      if (v.dead) continue;
      this._updateVillager(v, dt, beat);
    }
    this._updateBlobs();

    // pickups: spin, expire, and anyone walking over one collects it
    // backwards by index: a pickup removes itself (a new filtered array), and
    // the ones before it keep their indices
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const pk = this.pickups[i];
      if (!pk || pk.gone) continue;
      pk.t += dt;
      pk.life -= dt;
      pk.mesh.rotation.y += dt * 1.6;
      pk.mesh.position.y = pk.pos.y + 0.9 + Math.sin(pk.t * 2.4) * 0.15;
      if (pk.life <= 0) { this._removePickup(pk); continue; }
      for (const v of this.villagers) {
        if (!v.dead && !v.wanderer && dist2D(v.rig.group.position, pk.pos) < 1.3) { this._collectPickup(pk, v); break; }
      }
    }
    for (const s of this.stars) {
      s.mesh.rotation.y += dt * 0.9;
      s.mesh.material.emissiveIntensity = 1.8 + Math.sin(t * 3 + s.life) * 0.6;
    }

    // stage / drum / speaker FX
    const on = this.musicBless > 0 || this.won;
    for (const st of this.spots) {
      if (st.ringMesh) st.ringMesh.material.emissiveIntensity = on ? 2 + Math.sin(t * 6) * 1.5 : 1.2;
      for (const cone of st.cones) {
        cone.material.uniforms.uOpacity.value = on ? 0.2 : 0;
        cone.material.uniforms.uTime.value = t;
        cone.rotation.z = Math.sin(t * 1.3 + st.pos.x) * 0.4;
      }
    }
    // EQ towers dance to the mix: bass at the foot, highs at the top
    if (this._eqList.length) {
      const en = this.ctx.audio.getEnergy();
      const bands = EQ_BANDS;
      bands[0] = bands[1] = en.bass; bands[2] = bands[3] = en.mid; bands[4] = bands[5] = en.high;
      for (const { cubes } of this._eqList) {
        for (let i = 0; i < cubes.length; i++) {
          cubes[i].scale.y = damp(cubes[i].scale.y, 0.55 + (bands[i] ?? 0) * 1.8, 14, dt);
        }
      }
      const eqMats = this.kit.eqMats;
      for (let i = 0; i < eqMats.length; i++) eqMats[i].emissiveIntensity = 1.1 + (bands[i] ?? 0) * 2.4;
    }
    if (this.monument) {
      this.monument.crystal.rotation.y += dt * 0.8;
      this.monument.halo.rotation.z += dt * 0.4;
      this.monument.crystal.position.y = 3 + Math.sin(t * 1.4) * 0.2;
    }
    if (this.temple) {
      const r = this.research;
      const a = r.active && RESEARCH_BY_ID[r.active];
      this.temple.ringMat.uniforms.uProgress.value = a ? Math.min(1, (r.paid[a.id] ?? 0) / a.cost) : 0;
      const col = a ? BRANCHES.find((b) => b.id === a.br).color : 0xffd76e;
      this.temple.ringMat.uniforms.uColor.value.set(col);
      this.temple.disc.material.emissive.set(col);
      this.temple.disc.material.emissiveIntensity = a && !r.stalled ? 1.6 + Math.sin(t * 3) * 0.5 : 0.5;
      if (a && !r.stalled) this.temple.disc.rotation.y += dt * 1.2;
    }
    if (this._eclipse?.rig) {
      this._eclipse.rig.update(dt, { anim: 'idle', beat, energy: 0.4, speed: 0 });
    }
    if (this.musicBless > 0) this.ctx.engine.pulse(this.ctx.audio.getEnergy().bass * 0.25, 0.1);

    this.bursts.update(dt);

    this._statsT -= dt;
    if (this._statsT <= 0) { this._statsT = 0.25; this._flushStats(); }
  }

  // GRAPHICS SEAM: the time of day, the age's sky and the events' looks.
  // skyState() gives the moment's light; storms, droughts and the eclipse
  // are eased in on top. snap = set everything at once (a fresh build).
  _applyAtmosphere(dt, snap = false) {
    for (const key of ATMO_KEYS) {
      this._atmoK[key] = snap ? (this.atmo[key] ? 1 : 0) : damp(this._atmoK[key], this.atmo[key] ? 1 : 0, 1.4, dt);
    }
    const { storm, drought, eclipse } = this._atmoK;
    const st = skyState(this.dayT, this.age, this._sky);
    const scene = this.scene;
    const fog = scene.fog;
    fog.color.copy(st.hor).lerp(STORM_FOG, storm * 0.8).lerp(ECLIPSE_FOG, eclipse);
    fog.density = st.fog + 0.0045 * storm + 0.004 * eclipse;
    scene.background.copy(fog.color);

    const u = this.sky.uniforms;
    u.uTop.value.copy(st.top).lerp(STORM_FOG, storm * 0.7).lerp(ECLIPSE_FOG, eclipse);
    u.uHor.value.copy(fog.color);
    u.uSunDir.value.copy(st.sunDir);
    u.uMoonDir.value.copy(st.moonDir);
    u.uSunCol.value.copy(st.light);
    u.uSunK.value = st.sunK * (1 - 0.8 * storm) * (1 - eclipse);
    u.uNight.value = Math.max(st.night, eclipse * 0.8) * (1 - 0.6 * storm);
    u.uAurora.value = st.aurora * (1 - storm);
    u.uCloud.value = 1 + storm * 0.8;
    u.uDim.value = Math.max(0.35 * storm, 0.85 * eclipse);

    // the one light: the sun by day, the moon by night
    this.sun.position.copy(st.lightDir).multiplyScalar(110);
    this.sun.color.copy(st.light);
    this.sun.intensity = st.lightI * (1 - 0.45 * storm) * (1 - 0.8 * eclipse);
    this.hemi.color.copy(st.hemiSky);
    this.hemi.groundColor.copy(st.hemiGnd);
    this.hemi.intensity = st.hemiI * (1 - 0.3 * storm) * (1 - 0.6 * eclipse);
    // the sky's reflections dim with it, or an eclipse leaves the grass glowing
    scene.environmentIntensity = st.env * (1 - 0.3 * storm) * (1 - 0.75 * eclipse);
    const envs = this._envs;
    if (envs) {
      const key = envs.dusk ? st.envKey : (st.elev > 0.02 ? 'day' : 'night');
      if (key !== this._envKey && envs[key]) { scene.environment = envs[key]; this._envKey = key; }
    }

    // after dark (and in the eclipse) windows, lamps and the fire burn brighter
    this._nightK = Math.max(st.night, st.dusk * 0.45, eclipse);
    this.kit.setNight(this._nightK);

    // drought bleaches everything green
    _tint.copy(WHITE).lerp(DROUGHT_TINT, 0.6 * drought);
    this.terrain.material.color.copy(_tint);
    this.treeField?.setTint(_tint);
    this.scenery?.setTint(_tint);
  }

  _updateCursor() {
    const tool = this.tool;
    const t = TOOLS[tool];
    const aoe = LETHAL[tool];
    const isBuild = t?.kind === 'build';
    let gp = null;
    if (aoe || isBuild) {
      if (this._marker?.tool === tool) gp = this._marker.p;
      else if (!IS_TOUCH) {
        // only re-march when the pointer or the camera moved (god-10)
        if (this._aimDirty) { this._aimPoint = this._groundPoint(); this._aimDirty = false; }
        gp = this._aimPoint;
      }
    }
    this.cursorRing.visible = !!(gp && aoe);
    if (gp && aoe) {
      // over the sea the ring floats on the water, not on the sea floor
      this.cursorRing.position.set(gp.x, Math.max(gp.y, WATER_Y) + 0.15, gp.z);
      this.cursorRing.scale.setScalar(aoe);
      this.cursorRing.material.color.set(tool === 'plague' ? 0x6dbb2e : tool === 'meteor' ? 0xff7a2e : 0xbfd4ff);
      this.cursorRing.material.opacity = this._marker ? 0.6 + Math.sin(this.ctx.engine.time * 10) * 0.3 : 0.8;
    }
    const gh = gp && isBuild ? this._ghostFor(tool) : null;
    if (this._ghostShown && this._ghostShown !== gh) this._ghostShown.group.visible = false;
    this._ghostShown = gh;
    if (!gh) { this._ghostAt = null; return; }
    gh.group.visible = true;
    gh.group.rotation.y = this._nextRot;
    // the placement check only reruns when the aim point moved
    if (this._ghostAt !== gp || this._ghostTool !== tool) {
      this._ghostAt = gp;
      this._ghostTool = tool;
      const pc = this._placeCheck(tool, gp);
      this._ghostOk = pc.ok;
      gh.group.position.set(gp.x, Math.max(pc.base, WATER_Y), gp.z);
      gh.ring.position.y = 0.06;
      if (gh.plinth) gh.plinth.scale.y = Math.max(0.05, pc.base - pc.low + 0.35);
    }
    const c = this._cost(tool);
    const ok = this._ghostOk && this.wood >= c.wood && this.faith >= c.faith && !this._lockWhy(tool);
    const col = ok ? 0x7cff9d : 0xff5a5a;
    this._mats.ghost.color.set(col);
    this._mats.ghostRing.color.set(col);
    this._mats.ghostRing.opacity = this._marker ? 0.55 + Math.sin(this.ctx.engine.time * 10) * 0.3 : 0.75;
  }

  _updateBlobs() {
    const b = this.blobs;
    if (!b) return;
    const show = !this.ctx.engine.tier?.npcShadows;
    b.visible = show;
    if (!show) return;
    let n = 0;
    _q.identity();
    for (const v of this.villagers) {
      if (v.dead || n >= BLOB_MAX) continue;
      const p = v.rig.group.position;
      _s.setScalar(1 - v._cower * 0.1);
      _m4.compose(_v.set(p.x, this._groundY(p.x, p.z) + 0.04, p.z), _q, _s);
      b.setMatrixAt(n++, _m4);
    }
    b.count = n;
    b.instanceMatrix.needsUpdate = true;
  }

  _updateVillager(v, dt, beat) {
    const pos = v.rig.group.position;
    const m = this.mods;
    let anim = 'idle';
    // fear > 50: the tribe cowers — slower on its feet and at work
    const cowering = this.fear > 50 && v.panic <= 0;
    v._cower = damp(v._cower, cowering ? 1 : 0, 3, dt);
    const pace = 1 - 0.3 * v._cower;
    const workK = MASTERY.tiers[v.tier].workMul * m.work * (1 - 0.15 * v._cower);

    if (v._immuneT > 0) v._immuneT -= dt;
    if (v._halo) { v._halo.rotation.z += dt * 2.2; v._halo.position.y = 1.95 + Math.sin(this.ctx.engine.time * 3) * 0.08; }
    v._atSpot = false;

    if (v.panic > 0) {
      v.panic -= dt;
      anim = 'panic';
      // run AWAY from what scared them, a little off the straight line
      if (!v._fleeDir || Math.random() < 0.02) {
        const a = v._fleeFrom
          ? Math.atan2(pos.z - v._fleeFrom.z, pos.x - v._fleeFrom.x) + rand(-0.6, 0.6)
          : rand(Math.PI * 2);
        v._fleeDir = (v._fleeDir ?? new THREE.Vector3()).set(Math.cos(a), 0, Math.sin(a));
      }
      const ox = pos.x, oz = pos.z;
      pos.addScaledVector(v._fleeDir, 6 * dt);
      // the sea is not an escape: step back and turn toward the island's heart
      if (this._groundY(pos.x, pos.z) < WATER_Y + 0.8 || Math.hypot(pos.x, pos.z) > LAND_R) {
        pos.x = ox; pos.z = oz;
        const d = Math.hypot(ox, oz) || 1;
        v._fleeDir.set(-ox / d, 0, -oz / d);
      }
      v.rig.group.rotation.y = Math.atan2(v._fleeDir.x, v._fleeDir.z);
      if (v.panic <= 0) v._fleeFrom = null;
    } else if (v.wanderer) {
      // walking in from the canoe
      if (dist2D(pos, this.campfire.pos) > 9) { this._walkTo(v, this.campfire.pos, 2.6, dt); anim = 'walk'; }
      else this._welcome(v);
    } else if (v.strike) {
      // on strike: sulk by the fire
      const sx = this.campfire.pos.x + Math.cos(v._sulk) * 6.5, sz = this.campfire.pos.z + Math.sin(v._sulk) * 6.5;
      if (Math.hypot(sx - pos.x, sz - pos.z) > 0.8) { this._walkTo(v, { x: sx, z: sz }, 1.6, dt); anim = 'walk'; }
    } else if (this.musicBless > 0 && v.hunger < 0.85) {
      // everybody parties at the nearest gathering spot
      const nearest = this._nearestRec(pos, this.spots);
      if (nearest && dist2D(pos, nearest.pos) > 6) { this._walkTo(v, nearest.pos, 4 * pace, dt); anim = 'walk'; }
      else anim = 'dance';
      // ENCORE: workers keep half their pace while they party
      if (m.partyWork > 0 && (v.job === 'wood' || v.job === 'food')) {
        v._partyT = (v._partyT ?? 0) + dt * m.partyWork * workK;
        const cycle = v.job === 'wood' ? 3.5 : 4;
        if (v._partyT > cycle) {
          v._partyT = 0;
          if (v.job === 'wood') this.wood += m.woodPer;
          else this.food += 2;
          this._gainXp(v, v.job);
          this._statsDirty = true;
        }
      }
    } else if (v.hunger > 0.62 && this.food >= 1) {
      // eat at the nearest food spot (farm, berries or the campfire pot)
      const spot = this._nearestRec(pos, this._eatRecs);
      if (spot && dist2D(pos, spot.pos) > 2.4) { this._walkTo(v, spot.pos, 3 * pace, dt); anim = 'walk'; }
      else {
        anim = 'work';
        v._eatT = (v._eatT ?? 0) + dt;
        if (v._eatT > 1.6) { v._eatT = 0; this.food -= 1; v.hunger = clamp(v.hunger - 0.55, 0, 1); this._statsDirty = true; }
      }
    } else if (v.job === 'wood') {
      // lumberjack: claim a tree nobody else is chopping, chop it down
      if (!v.jobTarget || !v.jobTarget.alive) {
        this._releaseClaim(v);
        v.jobTarget = this._nearestTree(pos, v);
        if (v.jobTarget && (!v.jobTarget.claim || v.jobTarget.claim.dead || v.jobTarget.claim.jobTarget !== v.jobTarget)) {
          v.jobTarget.claim = v;
        }
        v.workT = 0;
      }
      const tree = v.jobTarget;
      if (!tree) { this._setJob(v, 'vibe'); }
      else if (dist2D(pos, tree.pos) > 2.2) { this._walkTo(v, tree.pos, 2.8 * pace, dt); anim = 'walk'; }
      else {
        anim = 'work';
        v.workT += dt;
        tree.group.rotation.z = Math.sin(v.workT * 14) * 0.02;   // chop shake
        if (v.workT > 3.5 / workK) {
          v.workT = 0;
          v.jobTarget = null;
          this._fellTree(tree, v);
        }
      }
    } else if (v.job === 'food') {
      // gatherer: work the nearest farm or berry bush
      const spot = this._nearestRec(pos, this._foodRecs);
      if (!spot) { this._setJob(v, 'vibe'); }
      else if (dist2D(pos, spot.pos) > 2.4) { this._walkTo(v, spot.pos, 2.8 * pace, dt); anim = 'walk'; }
      else {
        anim = 'work';
        v.workT += dt;
        if (v.workT > 4 / workK) {
          v.workT = 0;
          const base = spot.farm ? m.farmYield : 2;
          this.food += Math.max(1, base - (this.atmo.drought ? 1 : 0)) + (v.tier === 2 ? m.aura : 0);
          this._gainXp(v, 'food');
          this._burst(spot.pos.clone().add(new THREE.Vector3(0, 1, 0)),
            { count: 10, colors: [0xffd76e, 0xb6ff8e], speed: 1.6, gravity: -3, life: 0.7 });
          this._statsDirty = true;
        }
      }
    } else if (v._fetch && !v._fetch.gone) {
      // a vibe keeper sent to fetch a shard or a record
      this._walkTo(v, v._fetch.pos, 3.2 * pace, dt);
      anim = 'walk';
    } else {
      // vibe keeper: dance in a slot at a gathering spot, or wander if all are full
      v._fetch = null;
      v._claimT -= dt;
      if (!v._slot && v._claimT <= 0) { v._claimT = 1.5; this._claimSlot(v); }
      const s = v._slot;
      if (s) {
        const d = Math.hypot(s.x - pos.x, s.z - pos.z);
        if (d > 0.5) { this._walkTo(v, s, (d > 12 ? 3 : 2.2) * pace, dt); anim = 'walk'; }
        else {
          anim = 'dance';
          v._atSpot = true;
          v.rig.group.rotation.y = Math.atan2(s.spot.pos.x - pos.x, s.spot.pos.z - pos.z);
        }
      } else {
        v.waitT -= dt;
        const d = Math.hypot(v.target.x - pos.x, v.target.z - pos.z);
        if (d > 1.2) { this._walkTo(v, v.target, (v.sick ? 1.2 : 2.4) * pace, dt); anim = 'walk'; }
        else if (v.waitT <= 0) {
          const a = rand(Math.PI * 2), r = rand(4, 26);
          let tx = pos.x + Math.cos(a) * r, tz = pos.z + Math.sin(a) * r;
          const tr = Math.hypot(tx, tz);
          if (tr > WANDER_R) { tx *= WANDER_R / tr; tz *= WANDER_R / tr; }
          if (this._groundY(tx, tz) > WATER_Y + 1.2) v.target.set(tx, 0, tz);
          v.waitT = rand(2, 6);
        }
      }
    }

    // nobody leaves the island: a radial bound inside the shoreline
    const r = Math.hypot(pos.x, pos.z);
    if (r > LAND_R) { pos.x *= LAND_R / r; pos.z *= LAND_R / r; }
    pos.y = damp(pos.y, this._groundY(pos.x, pos.z), 12, dt);
    v.rig.update(dt, { anim, beat, energy: 0.7, speed: 2.5 });
    // cowering: a lower stance
    if (v._cower > 0.01) v.rig.group.scale.set(RIG_SCALE, RIG_SCALE * (1 - 0.14 * v._cower), RIG_SCALE);
    else if (v.rig.group.scale.y !== RIG_SCALE) v.rig.group.scale.setScalar(RIG_SCALE);
  }

  _walkTo(v, target, speed, dt) {
    const pos = v.rig.group.position;
    const dx = target.x - pos.x, dz = target.z - pos.z;
    const d = Math.hypot(dx, dz) || 1;
    const step = Math.min(d, speed * dt);
    pos.x += (dx / d) * step;
    pos.z += (dz / d) * step;
    v.rig.group.rotation.y = Math.atan2(dx, dz);
  }
}
