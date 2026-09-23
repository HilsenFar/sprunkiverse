// ============================================================
//  SPRUNKI WORLD — open world mode
//  Terrain island · day/night cycle · village · the full 20-Sprunki
//  cast with daily schedules · a chain of twelve missions ·
//  call-and-response beat battles · the evening show and the
//  Grand Concert · sound cards · THE ECHO HUNT · the dark show
//
//  Module map (js/modes/world/):
//    cast.js      who lives here, their day plans, lines, battle tiers
//    missions.js  the mission chain (data + state helpers)
//    battle.js    the beat battle (its own DOM in #battle)
//    concert.js   the evening show / Grand Concert (#show-panel)
//    collide.js   ground height + solids
//    lore.js      sound cards, echo orbs, original-recording one-shots
//
//  The environment is built by _buildSky / _buildTerrain /
//  _buildWater / _buildVillage (+ _buildHouses, _buildStage,
//  _buildPier) / _buildNature, and animated by _updateEnvironment.
//  Every solid prop registers with this.col so movement respects it.
// ============================================================
import * as THREE from 'three';
import {
  clamp, lerp, damp, rand, fbm, IS_TOUCH,
  BurstPool, DriftField, makeLightCone, aimLightCone,
} from '../core/utils.js';
import { JASON_SPEC, createSprunki, disposeRig } from '../characters.js';
import { loadSpriteManifest, createSpriteRig, prewarmSprites } from '../sprites3d.js';
import { worldCast, planFor, isNightHour, inHours, fmtHour, BATTLERS, titleFor, HOURS } from './world/cast.js';
import {
  MISSIONS, MISSION_ORDER, freshMissions, stateOf, missionFor, windowLabel, inWindow,
} from './world/missions.js';
import { BeatBattle, TIERS, hashStr } from './world/battle.js';
import { Collision } from './world/collide.js';
import { StageShow } from './world/concert.js';
import { SoundCards, EchoOrbs, OneShots } from './world/lore.js';
import {
  EXTENT, GroundMask, curvePoints, heightTexture, makeSky, skyAt, terrainMaterial, Grass,
  makeWater, makePlaza, canopyGeometry, foliageMaterial, flowerGeometry, flowerMaterial,
  makeSign, makeBoat, LegendStatue,
} from './world/scenery.js';

const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const DAY_LENGTH = 240;          // seconds per full day (one in-game hour = 10 s)
const START_T = 0.34;            // 08:09, the morning JASON arrives (and RESTART returns to)
const WATER_Y = -3;
const PLAY_RADIUS = 140;         // the island's usable disc; the sea floor falls away past ~150 m
const WADE_DEPTH = 0.4;          // JASON wades up to this far below the waterline, no further
const STEP_UP = 0.45;            // the highest ledge he walks up without jumping
const PLAYER_R = 0.45;
const NPC_R = 0.35;
const NPC_WADE = 0.15;           // villagers get their feet wet, no more
const DARK_END_DEFAULT = 2.4;    // the dark show's original last hour (dayT 0.1); ?sound=next runs it to HOURS.wake
const SPAWN_X = 0, SPAWN_Z = 6;
const PLAZA_Y = 1.28;            // the plaza disc's top (the terrain under it sits at 1.2)
const STAGE_X = 0, STAGE_Z = -20, STAGE_TOP = 1.9, STAGE_R = 5.1;
const SHOW_LEAVE_R = 9;          // walking further than this from the stage centre ends a show JASON joined
const NPC_ANIM_R = 45;           // villagers further than this from the camera walk but do not animate…
const NPC_DRAW_R = 90;           // …and further than this are not drawn at all
// The pond south of the stage (the terrain dips under the waterline there):
// its middle, and the line the pier runs along.
const POND_X = 10, POND_Z = -60;
const PIER_X = 12;
const SAVE_V = 1;
const HORROR_KEYS = ['horrorIdle', 'horror', 'horror2'];
// Where the stage lamps end up during the dark show. Deep arterial red, not
// pure red — pure red clips to a flat silhouette against the corrupted grade.
const DARK_SPOT = new THREE.Color(0x8c0d18);
// pastel washes over the cream walls, one per house
const WALL_TINTS = [0xffffff, 0xffd6cc, 0xd4f0d8, 0xd2e2ff, 0xfff0bd, 0xefd8ff];
// the stage lamps' base and bass-driven intensity (cd); the old 60 + 260
// burned the performers to white under the bloom
const SPOT_BASE = 34, SPOT_BASS = 70;

const _v = new THREE.Vector3();
const _key = new THREE.Vector3();
const _focus = new THREE.Vector3();
const _right = new THREE.Vector3();
const _upL = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);
const _rim = new THREE.Color();
// the hour's light (THREE.Color turns these sRGB hexes into linear)
const SUN_NOON = new THREE.Color(0xfff3e0), SUN_GOLD = new THREE.Color(0xffb36b), MOON_COL = new THREE.Color(0x9fb4ff);
const HEMI_DAY = new THREE.Color(0x9cc0ff), HEMI_NIGHT = new THREE.Color(0x2a3a70), HEMI_DUSK = new THREE.Color(0xffb080);
const GROUND_DAY = new THREE.Color(0x4a5a30), GROUND_NIGHT = new THREE.Color(0x10141c);
const RIM_DAY = new THREE.Color(0xcfd8ff), RIM_GOLD = new THREE.Color(0xffb36b), RIM_NIGHT = new THREE.Color(0x8fa6ff);
const _camT = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _part = new THREE.Matrix4();
const _q0 = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// ---------------- terrain height field (analytic) ----------------

function heightAt(x, z) {
  const d = Math.hypot(x, z);
  const base = fbm(x * 0.009, z * 0.009, 4) * 11 + fbm(x * 0.035 + 7.3, z * 0.035 - 2.1, 3) * 1.6 + 2.5;
  let h = lerp(1.2, base, sstep(24, 62, d));       // flat village plateau
  h -= Math.pow(sstep(118, 195, d), 1.5) * 30;     // island falloff into the sea
  return h;
}

// Walk from (x, z) toward (tx, tz) in 1 m steps until the ground is at least
// `minH` — the first dry point on that line. Used to set props on the shore.
function landFrom(x, z, tx, tz, minH) {
  const d = Math.hypot(tx - x, tz - z) || 1;
  for (let s = 0; s <= d; s += 1) {
    const px = x + ((tx - x) / d) * s, pz = z + ((tz - z) / d) * s;
    if (heightAt(px, pz) >= minH) return [px, pz];
  }
  return [tx, tz];
}

const $ = (id) => document.getElementById(id);

// ============================================================

export class WorldMode {
  constructor(ctx) {
    this.ctx = ctx;                 // { engine, audio, ui, pad, store }
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 900);
    this.cast = worldCast();
    this.specById = Object.fromEntries(this.cast.map((c) => [c.id, c]));
    this.keys = {};
    this.camYaw = 0;                // behind the player (+z), looking at the stage (-z)
    this.camPitch = 0.3;
    this.camDist = 7.5;
    this.bursts = new BurstPool(this.scene);
    this._resetProgress();
    this.activeMissionId = null;
    this.battle = null;             // { fight: BeatBattle, npc, missionId, tier }
    this.dialogueNpc = null;
    this._journalOpen = false;
    this._ambT = 0;
    this._built = false;
    this._active = false;
    // Village Legend + the night it unlocks: the dark show. THE ECHO HUNT
    // grants one such night before that.
    this.darkNight = false;
    this._showHorror = false;       // BLACK on the stage of a show JASON joined
    this._darkMix = 0;              // 0..1, eased — drives the corruption grade
    this._echoMix = 0;
    this._echoPulse = 0;            // s left of an echo's phase Ⅱ
    this._phase = 1;                // the audio phase this mode asked for
    this._timers = [];
    this._pts = new Map();          // canvas pointers (orbit / pinch)
    this._pinch = null;
    this._drag = null;
    this._lastOrbit = -99;
    this._restoredPlayer = null;
    this._welcomeBack = false;
  }

  _resetProgress() {
    this.day = 0;
    this.dayT = START_T;
    this.fame = 0;
    this.legend = false;
    this.missions = freshMissions();
    this.flags = {
      orbs: [false, false, false],
      crops: [false, false, false, false, false],
      ribbon: false,
      echoes: [false, false, false, false, false],
      cards: [],
      combos: [],              // four-way stage mixes already rewarded
      secret: false,           // the secret four found on stage
      wins: {},                // opponent -> { day: last day that paid fame, n: total wins }
      daily: { day: -1, n: 0 },
      attempts: {},            // opponent -> battles started (seeds the next phrase set)
      encoreDay: -1,
      echoNight: -99,          // the night THE ECHO HUNT unlocked the dark show for
      deliveryDay: -1,
      calib: 0,                // learned tap offset in seconds (+ = the player presses late)
    };
  }

  // ---------------- save (main.js stores this as 'mode:world') ----------------

  serialize() {
    const p = this.player?.group.position;
    return {
      v: SAVE_V,
      day: this.day,
      dayT: Math.round(this.dayT * 1e4) / 1e4,
      fame: this.fame,
      legend: this.legend,
      active: this.activeMissionId,
      missions: Object.fromEntries(MISSION_ORDER.map((k) => [k, { s: this.missions[k].state, c: this.missions[k].count }])),
      flags: this.flags,
      player: p ? [Math.round(p.x * 100) / 100, Math.round(p.z * 100) / 100] : this._restoredPlayer,
    };
  }

  /** Called once before the first enter(); every field is checked, junk falls back to a fresh island. */
  deserialize(o) {
    if (!o || typeof o !== 'object' || o.v !== SAVE_V) return;
    const num = (x, d) => (Number.isFinite(x) ? x : d);
    const int = (x, d) => Math.max(0, Math.floor(num(x, d)));
    this.day = int(o.day, 0);
    this.dayT = clamp(num(o.dayT, START_T), 0, 0.9999);
    this.fame = int(o.fame, 0);
    const STATES = ['available', 'active', 'ready', 'done'];
    for (const k of MISSION_ORDER) {
      const m = o.missions?.[k];
      if (!m) continue;
      this.missions[k].state = STATES.includes(m.s) ? m.s : 'available';
      this.missions[k].count = int(m.c, 0);
    }
    this.legend = o.legend === true || this.missions.grand.state === 'done';
    this.activeMissionId = MISSION_ORDER.includes(o.active)
      && ['active', 'ready'].includes(this.missions[o.active].state) ? o.active : null;
    const f = o.flags && typeof o.flags === 'object' ? o.flags : {};
    const bools = (a, n) => Array.from({ length: n }, (_, i) => Array.isArray(a) && a[i] === true);
    const perId = (src, fn) => {
      const out = {};
      if (src && typeof src === 'object') for (const id of Object.keys(src)) if (this.specById[id]) out[id] = fn(src[id]);
      return out;
    };
    Object.assign(this.flags, {
      orbs: bools(f.orbs, 3),
      crops: bools(f.crops, 5),
      ribbon: f.ribbon === true,
      echoes: bools(f.echoes, 5),
      cards: Array.isArray(f.cards) ? [...new Set(f.cards.filter((id) => typeof id === 'string' && this.specById[id]))] : [],
      combos: Array.isArray(f.combos) ? f.combos.filter((s) => typeof s === 'string').slice(-300) : [],
      secret: f.secret === true,
      wins: perId(f.wins, (w) => ({ day: Math.floor(num(w?.day, -1)), n: int(w?.n, 0) })),
      daily: { day: Math.floor(num(f.daily?.day, -1)), n: int(f.daily?.n, 0) },
      attempts: perId(f.attempts, (n) => int(n, 0)),
      encoreDay: Math.floor(num(f.encoreDay, -1)),
      echoNight: Math.floor(num(f.echoNight, -99)),
      deliveryDay: Math.floor(num(f.deliveryDay, -1)),
      calib: clamp(num(f.calib, 0), -0.12, 0.12),
    });
    if (Array.isArray(o.player) && o.player.length === 2 && o.player.every(Number.isFinite)) {
      this._restoredPlayer = [o.player[0], o.player[1]];
    }
    this._welcomeBack = true;
  }

  /** The menu card's IN PROGRESS chip. */
  get inProgress() {
    return this.fame > 0 || this.day > 0 || !!this.legend
      || MISSION_ORDER.some((k) => this.missions[k].state !== 'available')
      || (this.flags?.cards?.length ?? 0) > 0;
  }

  // ---------------- build ----------------

  _build() {
    const s = this.scene;
    const { engine } = this.ctx;
    this.col = new Collision(heightAt);
    // Uniforms the island's shaders share (scenery.js); _updateEnvironment
    // writes them once a frame.
    this.gfxU = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0, 1, 0.3).normalize() },   // the true sun (sky)
      uMoonDir: { value: new THREE.Vector3(0, -1, -0.3).normalize() },
      uKeyDir: { value: new THREE.Vector3(0, 1, 0) },                  // the light that casts: sun or moon
      uKeyCol: { value: new THREE.Color() },                           // its colour × intensity
      uSunView: { value: new THREE.Vector3() },                        // key light in view space (foliage)
      uSkyDay: { value: 1 },
      uDusk: { value: 0 },
      uFog: { value: new THREE.Color() },
      uFogD: { value: 0.0042 },
      uZen: { value: new THREE.Color() },
      uHor: { value: new THREE.Color() },
      uLight: { value: 1 },
      uInlay: { value: 0 },
      uMask: { value: null },
      uHeight: { value: null },
      uHScale: { value: 1 },
      uHOff: { value: 0 },
      uLo: { value: 0 },
      uWaterY: { value: WATER_Y },
    };
    this._buildEnvs();
    s.environment = this.envs.day;
    s.environmentIntensity = 0.5;
    s.fog = new THREE.FogExp2(0x9db8dd, 0.0042);

    this._buildSky(s);
    this._buildTerrain(s);
    this._buildWater(s);
    this._buildVillage(s);
    this._buildPaths(s);
    this._buildNature(s);
    this._buildProps(s);
    this._buildNPCs(s);
    this._buildPlayer(s);
    this._buildMissionProps(s);
    this._buildLore(s);
    this.grass = new Grass(s, this.gfxU, { waterY: WATER_Y, stage: { x: STAGE_X, z: STAGE_Z } });

    const tier = engine.tier;
    this.fireflies = new DriftField(s, {
      count: Math.round(160 * (tier?.particles ?? 1)), box: { x: 90, y: 6, z: 90 }, center: new THREE.Vector3(0, 4, 0),
      size: 0.14, color: 0xaaff88, opacity: 0, rise: 0.05, wobble: 1.2,
    });
    this.show = new StageShow(this);
    this.oneShots = new OneShots(this.ctx.audio);
    this._bindHud();
    this._applyProgress();
    this._applyNpcShadows();
    this._applyTier();
    engine.onQuality(() => { this._applyNpcShadows(); this._applyTier(); });
    this._upgradeNpcSprites();
    this._built = true;
  }

  /**
   * Image-based light for the three moods of the day, baked here behind the
   * LOADING plate (a cold bake mid-play stalls a frame). MED phones keep two
   * (≈6 MB each): the dusk one only on HIGH and up, built when the tier rises.
   */
  _buildEnvs() {
    const { engine } = this.ctx;
    this.envs ??= {};
    this.envs.day ??= engine.makeSkyEnvironment({
      top: 0x2f6fd8, horizon: 0xa8c8ec, ground: 0x55653f,
      sunDir: [0.35, 0.85, 0.4], sunColor: 0xfff3e0, sunIntensity: 6, sunSize: 0.08,
    });
    this.envs.night ??= engine.makeSkyEnvironment({
      top: 0x0a1433, horizon: 0x1e2c52, ground: 0x0b0d12,
      sunDir: [-0.3, 0.8, -0.35], sunColor: 0xbfd0ff, sunIntensity: 2, sunSize: 0.05,
    });
    if (engine.tier?.name !== 'medium') {
      this.envs.dusk ??= engine.makeSkyEnvironment({
        top: 0x28306a, horizon: 0xf09a5c, ground: 0x3a2c28,
        sunDir: [0.95, 0.08, 0.3], sunColor: 0xffa45a, sunIntensity: 5, sunSize: 0.08,
      });
    }
  }

  /** Everything whose budget follows the quality tier. */
  _applyTier() {
    const tier = this.ctx.engine.tier;
    // the sun's shadow box: tighter on MED (1024²) for the same texel density
    const half = { medium: 30, high: 42, ultra: 55 }[tier?.name] ?? 42;
    const sc = this.sun.shadow.camera;
    sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half;
    sc.updateProjectionMatrix();
    this._shadowHalf = half;
    this.grass?.setTier(tier);
    this.gfxU.uLo.value = tier?.name === 'medium' ? 1 : 0;
    this._buildEnvs();
  }

  /** Hot-swap the villagers to the original 2D costumes as they load. */
  async _upgradeNpcSprites() {
    try {
      this._spriteFiles = await loadSpriteManifest();
    } catch { return; }
    if (this.legend) this._prewarmHorror();
    for (const npc of this.npcs) {
      const files = this._spriteFiles?.[npc.spec.id];
      if (!files?.idle) continue;
      createSpriteRig(npc.spec, files, { keys: ['idle', 'anim', 'anim2'] })
        .then((rig) => {
          const old = npc.rig;
          rig.group.position.copy(old.group.position);
          rig.group.rotation.copy(old.group.rotation);
          rig.group.visible = old.group.visible;
          rig.cameraRef = this.camera;
          this.scene.add(rig.group);
          // geometries are the shared module-level set (never disposed); the
          // materials are per-instance and go with the old rig
          disposeRig(old);
          this.scene.remove(old.group);
          npc.rig = rig;
          this._shadowRig(rig);
          // a rig that lands mid dark show joins it at once
          this._lookNpc(npc);
        })
        .catch(() => { /* keep procedural */ });
    }
  }

  // The horror costumes build lazily on the first setPhaseLook(3); for a
  // legend (or a night the echoes unlocked) they are warmed in idle time long
  // before 22:00, so the dark show does not stall on thirty extrusions.
  _prewarmHorror() {
    if (this._horrorWarm || !this._spriteFiles) return;
    this._horrorWarm = true;
    prewarmSprites(this._spriteFiles, HORROR_KEYS);
  }

  // NPC shadows follow the quality tier (MED phones: no villager shadow
  // casters). Strokes, glows and cards never cast (userData.noShadow).
  _shadowRig(rig) {
    const on = this.ctx.engine.tier?.npcShadows !== false;
    rig.group.traverse((o) => { if (o.isMesh) o.castShadow = on && !o.userData.noShadow; });
  }

  _applyNpcShadows() {
    for (const npc of this.npcs ?? []) this._shadowRig(npc.rig);
  }

  _buildSky(s) {
    // this.sunDir: the true sun, below the horizon at night (the sky shader
    // draws the moon opposite it); the light itself switches to the moon
    this.sunDir = this.gfxU.uSunDir.value;
    this.moonDir = this.gfxU.uMoonDir.value;
    s.add(makeSky(this.gfxU));

    // One key light for the whole day: the sun, and after dusk the moon (the
    // same light, so the night keeps its shadows and no shader recompiles).
    // mapSize is the HIGH size; the engine scales it per tier.
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -42; sc.right = 42; sc.top = 42; sc.bottom = -42;
    sc.near = 10; sc.far = 260;
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.03;
    s.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0x9cc0ff, 0x4a5a30, 0.5);
    s.add(this.hemi);
  }

  _buildTerrain(s) {
    const SIZE = EXTENT, SEG = 150;
    const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    // vertex colour carries weights, not colour: r = sand, g = rock (the
    // shader paints the grass, paths and detail in world space)
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      const h = heightAt(x, z);
      pos.setY(i, h);
      colors[i * 3] = 1 - sstep(WATER_Y + 1.0, WATER_Y + 2.1, h);
      colors[i * 3 + 1] = sstep(8.4, 12, h) * 0.85;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    this.terrain = new THREE.Mesh(geo, terrainMaterial(this.gfxU));
    this.terrain.receiveShadow = true;
    s.add(this.terrain);
    // the same heights for the grass roots and the water's depth
    const ht = heightTexture(geo, SEG);
    this.gfxU.uHeight.value = ht;
    this.gfxU.uHScale.value = ht.userData.scale;
    this.gfxU.uHOff.value = ht.userData.offset;
  }

  _buildWater(s) {
    s.add(makeWater(this.gfxU, WATER_Y));
  }

  _buildVillage(s) {
    // plaza — the terrain under it sits at 1.2, the disc 8 cm higher; the
    // collision platform keeps feet on the disc instead of inside it
    // (cobbles, inlay rings and the kerb: scenery.js)
    const { plaza, kerb } = makePlaza(this.gfxU, 15, PLAZA_Y);
    s.add(plaza, kerb);
    this.col.addPlatform({ kind: 'circle', x: 0, z: 0, r: 15, top: PLAZA_Y });

    this.postMat = new THREE.MeshStandardMaterial({ color: 0x2a2a33, roughness: 0.6 });
    this.wallMat = new THREE.MeshStandardMaterial({ color: 0xd8c9a8, roughness: 0.8 });
    this.doorMat = new THREE.MeshStandardMaterial({ color: 0x4a3626, roughness: 0.7 });

    this._buildStage(s);
    this._buildHouses(s);

    // ----- lamps -----
    this.lampMat = new THREE.MeshStandardMaterial({
      color: 0x777, emissive: 0xffd9a0, emissiveIntensity: 0, roughness: 0.4,
    });
    this.lampLights = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.5;
      const x = Math.cos(a) * 16.5, z = Math.sin(a) * 16.5;
      // The ring crosses the stage (i = 4 lands 3.5 m from its centre, between
      // the steps and the performer marks). The stage is a walkable show space
      // now, so no street lamp stands on it.
      if (Math.hypot(x - STAGE_X, z - STAGE_Z) < STAGE_R + 2) continue;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 3.1, 8), this.postMat);
      post.position.set(x, 1.2 + 1.55, z);
      post.castShadow = true;
      s.add(post);
      this.col.addCircle(x, z, 0.18, 'lamp');
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), this.lampMat);
      bulb.position.set(x, 1.2 + 3.15, z);
      s.add(bulb);
      if (i % 3 === 0) {
        const pl = new THREE.PointLight(0xffc37a, 0, 20, 1.8);
        pl.position.copy(bulb.position);
        s.add(pl);
        this.lampLights.push(pl);
      }
    }

    // ----- the pond's pier (TUNNER's office) -----
    this._buildPier(s);

    // ----- POIs -----
    const P = (x, z) => new THREE.Vector3(x, this.col.groundAt(x, z), z);
    this.pois = {
      plaza: P(0, 2),
      stage: P(0, -11),               // the audience's side of the stage
      stageFront: new THREE.Vector3(0, STAGE_TOP, -16.4),
      bell: P(0, 16),
      stall1: P(-11, 8),
      stall2: P(11, 8),
      bench: P(-16, -6),
      field: P(38, 22),
      rocks: P(-34, 30),
      grove: P(30, -34),
      pier: this.pierEnd.clone(),
      shore: null,                    // below
      beach: null,
    };
    // BLACK's midnight spot: the pond's west shore, facing the water
    const [sx, sz] = landFrom(POND_X, POND_Z, POND_X - 40, POND_Z, WATER_Y + 0.35);
    this.pois.shore = P(sx, sz);
    // OWAKCX's morning laps: a loop around the pond, on dry sand
    this.lapPath = [];
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const [lx, lz] = landFrom(POND_X, POND_Z, POND_X + Math.cos(a) * 40, POND_Z + Math.sin(a) * 30, WATER_Y + 0.8);
      this.lapPath.push(P(lx + Math.cos(a) * 1.5, lz + Math.sin(a) * 1.5));
    }
    this.pois.beach = this.lapPath[0];

    // bell post
    const bell = new THREE.Group();
    bell.position.copy(this.pois.bell);
    const bpost = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 3.4, 8), this.postMat);
    bpost.position.y = 1.7; bpost.castShadow = true;
    const bcap = new THREE.Mesh(
      new THREE.SphereGeometry(0.4, 14, 10),
      new THREE.MeshStandardMaterial({ color: 0xd8b34a, metalness: 0.85, roughness: 0.3 }));
    bcap.position.y = 3.3; bcap.scale.y = 1.2; bcap.castShadow = true;
    bell.add(bpost, bcap);
    s.add(bell);
    this.col.addCircle(this.pois.bell.x, this.pois.bell.z, 0.25, 'bell');

    // market stalls
    for (const key of ['stall1', 'stall2']) {
      const p = this.pois[key];
      const st = new THREE.Group();
      st.position.copy(p).add(new THREE.Vector3(0, 0, -1.2));
      const counter = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.9, 1), this.wallMat);
      counter.position.y = 0.45; counter.castShadow = true;
      const canopy = new THREE.Mesh(
        new THREE.BoxGeometry(2.8, 0.12, 1.6),
        new THREE.MeshStandardMaterial({ color: key === 'stall1' ? 0xff8c42 : 0xc44dff, roughness: 0.7 }));
      canopy.position.y = 2.1;
      canopy.rotation.x = 0.12;
      const poles = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.1, 6), this.postMat);
      poles.position.set(-1.3, 1.05, 0.6);
      const poles2 = poles.clone(); poles2.position.x = 1.3;
      st.add(counter, canopy, poles, poles2);
      s.add(st);
      this.col.addBox(st.position.x, st.position.z, 1.25, 0.55, 0, 'stall', st.position.y + 2.2);
    }

    // bench
    const bench = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.14, 0.7), this.doorMat);
    bench.position.copy(this.pois.bench).add(new THREE.Vector3(0, 0.45, 0));
    bench.castShadow = true;
    s.add(bench);
    this.col.addBox(this.pois.bench.x, this.pois.bench.z, 1.1, 0.35, 0, 'bench');

    // crop field — instanced rows (walkable: they are crops)
    const cropGeo = new THREE.ConeGeometry(0.22, 0.7, 7);
    const cropMat = new THREE.MeshStandardMaterial({ color: 0x74c94d, roughness: 0.8 });
    const crops = new THREE.InstancedMesh(cropGeo, cropMat, 54);
    const dummy = new THREE.Object3D();
    let ci = 0;
    for (let rx = 0; rx < 9; rx++) {
      for (let rz = 0; rz < 6; rz++) {
        const x = this.pois.field.x - 6 + rx * 1.5, z = this.pois.field.z - 4 + rz * 1.6;
        dummy.position.set(x, heightAt(x, z) + 0.32, z);
        dummy.scale.setScalar(rand(0.7, 1.15));
        dummy.rotation.y = rand(Math.PI * 2);
        dummy.updateMatrix();
        crops.setMatrixAt(ci++, dummy.matrix);
      }
    }
    crops.castShadow = true;
    s.add(crops);

    // rock pile at 'rocks'
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x757a85, roughness: 0.9 });
    for (let i = 0; i < 5; i++) {
      const size = rand(0.5, 1.2);
      const r = new THREE.Mesh(new THREE.DodecahedronGeometry(size, 0), rockMat);
      const p = this.pois.rocks;
      r.position.set(p.x + rand(-2, 2), 0, p.z + rand(-2, 2));
      r.position.y = heightAt(r.position.x, r.position.z) + 0.3;
      r.castShadow = r.receiveShadow = true;
      s.add(r);
      this.col.addCircle(r.position.x, r.position.z, size * 0.8, 'rock');
    }
  }

  _buildStage(s) {
    const stage = new THREE.Group();
    stage.position.set(STAGE_X, 1.2, STAGE_Z);
    const plat = new THREE.Mesh(
      new THREE.CylinderGeometry(5, 5.5, 0.7, 28),
      new THREE.MeshPhysicalMaterial({ color: 0x1c1530, roughness: 0.35, clearcoat: 0.6 }));
    plat.position.y = 0.35;
    plat.castShadow = plat.receiveShadow = true;
    stage.add(plat);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(5.1, 0.09, 10, 48),
      new THREE.MeshStandardMaterial({ color: 0xff4d6d, emissive: 0xff4d6d, emissiveIntensity: 2.5 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.72;
    stage.add(ring);
    this.stageRing = ring;
    // the stage top is walkable; the only way up without jumping is the steps
    this.col.addPlatform({ kind: 'circle', x: STAGE_X, z: STAGE_Z, r: STAGE_R, top: STAGE_TOP });

    // three steps up the front (toward the plaza), 0.155 m each
    const stepMat = new THREE.MeshStandardMaterial({ color: 0x2a2140, roughness: 0.55 });
    const steps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), stepMat, 3);
    const d = new THREE.Object3D();
    for (let k = 0; k < 3; k++) {
      const top = PLAZA_Y + (STAGE_TOP - PLAZA_Y) * ((k + 1) / 4);
      const zc = STAGE_Z + 5.5 + 0.55 - 0.7 * k + 0.9;     // lowest step furthest out
      d.position.set(STAGE_X, (1.2 + top) / 2, zc);
      d.scale.set(2.4, top - 1.2, 0.7);
      d.updateMatrix();
      steps.setMatrixAt(k, d.matrix);
      this.col.addPlatform({ kind: 'box', x: STAGE_X, z: zc, hx: 1.2, hz: 0.35, rot: 0, top });
    }
    steps.castShadow = steps.receiveShadow = true;
    s.add(steps);

    // speakers
    for (const side of [-1, 1]) {
      const sp = new THREE.Mesh(
        new THREE.BoxGeometry(1.4, 2.6, 1.2),
        new THREE.MeshStandardMaterial({ color: 0x141220, roughness: 0.6 }));
      sp.position.set(5.6 * side, 1.3, 0.6);
      sp.castShadow = true;
      stage.add(sp);
      this.col.addBox(STAGE_X + 5.6 * side, STAGE_Z + 0.6, 0.72, 0.62, 0, 'speaker', 1.2 + 2.6);
      const conemat = new THREE.MeshStandardMaterial({ color: 0x2a2440, emissive: 0x7c6cff, emissiveIntensity: 0.6, roughness: 0.4 });
      for (const yy of [0.7, 1.9]) {
        const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.1, 20), conemat);
        cone.rotation.x = Math.PI / 2;
        cone.position.set(5.6 * side, yy, 1.22);
        stage.add(cone);
      }
    }
    // stage lights (cones + spots)
    this.stageCones = [];
    this.stageLamps = [];
    const lightCols = [0xff4d6d, 0x7c6cff, 0x4dd8ff];
    for (let i = 0; i < 3; i++) {
      const px = (i - 1) * 3.4;
      const cone = makeLightCone(lightCols[i], 0.13, 2.4, 9);
      stage.add(cone);
      this.stageCones.push(cone);
      const spot = new THREE.SpotLight(lightCols[i], 0, 26, 0.5, 0.5, 1.6);
      spot.position.set(px, 9.4, 0);
      spot.target.position.set(px * 0.5, 0.7, 2);
      spot.userData.aimX = px * 0.5;
      stage.add(spot, spot.target);
      this.stageLamps.push(spot);
      // the beam hangs from the lamp and lands where the light does
      aimLightCone(cone, spot.position, spot.target.position, { radius: 2.2 });
    }
    s.add(stage);
    this.stagePos = new THREE.Vector3(STAGE_X, 1.2, STAGE_Z);

    // Performer marks on the stage top: four for an evening show, twenty for
    // the Grand Concert (three rows, all inside the top's 5 m radius).
    this.stageMarks = [-3, -1, 1, 3].map((x) => new THREE.Vector3(STAGE_X + x, STAGE_TOP, STAGE_Z - 0.6));
    this.grandSpots = [];
    const rows = [[7, 1.1, 2.2], [7, 1.2, 0.2], [6, 1.2, -1.8]];
    for (const [n, step, dz] of rows) {
      for (let k = 0; k < n; k++) {
        this.grandSpots.push(new THREE.Vector3(STAGE_X + (k - (n - 1) / 2) * step, STAGE_TOP, STAGE_Z + dz));
      }
    }
  }

  /**
   * Two rings of houses: nine around the plaza (the stage's sector left
   * clear), five further out on the hills. One InstancedMesh per part, so
   * fourteen houses cost five draw calls. Each house sits at the LOWEST of
   * its four footprint corners on a stone plinth, so no corner floats on a
   * slope.
   */
  _buildHouses(s) {
    const specs = [];
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + 0.31;
      // leave the stage's sector clear (the stage sits at -π/2, z < 0)
      if (Math.abs(wrapAngle(ang) + Math.PI / 2) < 0.5) continue;
      specs.push({ ang, r: 27 + (i % 3) * 6, w: 4 + (i % 2), roof: i });
    }
    // the outer ring keeps off the pond (south) and the field/rocks/grove POIs
    [1.0, 1.9, 2.75, 3.4, 3.95].forEach((ang, k) => specs.push({ ang, r: 47 + (k % 2) * 3, w: 4 + (k % 2), roof: k + 2 }));

    const roofCols = [0xb0524f, 0x5a7fb5, 0x7aa06a, 0xb08a4f, 0x9a6ab5];
    this.windowMat = new THREE.MeshStandardMaterial({
      color: 0x33302a, emissive: 0xffb35c, emissiveIntensity: 0, roughness: 0.4,
    });
    const n = specs.length;
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const roofGeo = new THREE.ConeGeometry(1, 1, 4);
    roofGeo.rotateY(Math.PI / 4);
    const walls = new THREE.InstancedMesh(unit, this.wallMat, n);
    const roofs = new THREE.InstancedMesh(roofGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75 }), n);
    const doors = new THREE.InstancedMesh(unit, this.doorMat, n);
    const wins = new THREE.InstancedMesh(unit, this.windowMat, n * 2);
    const plinths = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ color: 0x8a8578, roughness: 0.95 }), n);
    // part matrix = the house's placement (_m4) × the part's own offset and size
    const put = (mesh, i, lx, ly, lz, sx, sy, sz) => {
      _part.compose(_pos.set(lx, ly, lz), _q0, _scl.set(sx, sy, sz)).premultiply(_m4);
      mesh.setMatrixAt(i, _part);
    };
    const col = new THREE.Color();
    this.houses = [];
    specs.forEach((h, i) => {
      const x = Math.cos(h.ang) * h.r, z = Math.sin(h.ang) * h.r;
      const rot = -h.ang - Math.PI / 2;           // face the plaza
      const w = h.w, d = 3.6, hgt = 2.8;
      // lowest footprint corner
      const c = Math.cos(rot), sn = Math.sin(rot);
      let y = Infinity;
      for (const [lx, lz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) {
        y = Math.min(y, heightAt(x + c * lx + sn * lz, z - sn * lx + c * lz));
      }
      _m4.makeRotationY(rot).setPosition(x, y, z);
      put(walls, i, 0, hgt / 2, 0, w, hgt, d);
      put(roofs, i, 0, hgt + 0.95, 0, Math.max(w, d) * 0.78, 1.9, Math.max(w, d) * 0.78);
      put(doors, i, 0, 0.8, d / 2 + 0.04, 0.9, 1.6, 0.12);
      put(wins, i * 2, -w * 0.28, 1.7, d / 2 + 0.04, 0.8, 0.8, 0.1);
      put(wins, i * 2 + 1, w * 0.28, 1.7, d / 2 + 0.04, 0.8, 0.8, 0.1);
      put(plinths, i, 0, -0.29, 0, w + 0.3, 0.82, d + 0.3);
      roofs.setColorAt(i, col.set(roofCols[h.roof % roofCols.length]));
      walls.setColorAt(i, col.set(WALL_TINTS[(h.roof * 7 + i) % WALL_TINTS.length]));
      this.col.addBox(x, z, w / 2 + 0.15, d / 2 + 0.15, rot, 'house', y + hgt + 1.9);
      const door = new THREE.Vector3(sn * (d / 2 + 1.1), 0, c * (d / 2 + 1.1)).add(new THREE.Vector3(x, 0, z));
      door.y = heightAt(door.x, door.z);
      this.houses.push({ x, y, z, rot, w, d, door, residents: 0 });
    });
    walls.castShadow = walls.receiveShadow = true;
    roofs.castShadow = true;
    plinths.receiveShadow = true;
    for (const m of [walls, roofs, doors, wins, plinths]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      s.add(m);
    }
    roofs.instanceColor.needsUpdate = true;
    walls.instanceColor.needsUpdate = true;
  }

  /** A plank pier from the pond's north shore out over the water. */
  _buildPier(s) {
    const top = WATER_Y + 0.75;
    const [sx, sz] = landFrom(PIER_X, POND_Z, PIER_X, POND_Z + 30, WATER_Y + 0.45);
    const z0 = sz + 1.5, z1 = POND_Z - 1;         // from the bank to past the pond's middle
    const len = z0 - z1, zc = (z0 + z1) / 2;
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a5a3c, roughness: 0.85 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.2, len), woodMat);
    deck.position.set(PIER_X, top - 0.1, zc);
    deck.castShadow = deck.receiveShadow = true;
    s.add(deck);
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12, 0.12, 2.4, 6), woodMat, 8);
    const d = new THREE.Object3D();
    for (let k = 0; k < 4; k++) {
      for (const side of [-1, 1]) {
        d.position.set(PIER_X + side * 1.1, top - 1.2, z1 + 0.5 + (k / 3) * (len - 1));
        d.updateMatrix();
        posts.setMatrixAt(k * 2 + (side > 0 ? 1 : 0), d.matrix);
      }
    }
    s.add(posts);
    this.col.addPlatform({ kind: 'box', x: PIER_X, z: zc, hx: 1.2, hz: len / 2, rot: 0, top });
    this.pierEnd = new THREE.Vector3(PIER_X, top, z1 + 1.2);
    this.pierBase = { x: PIER_X, z: z0 + 1.4 };
    this.woodMat = woodMat;
  }

  _nearHouse(x, z, r) {
    return (this.houses ?? []).some((h) => Math.hypot(h.x - x, h.z - z) < r + Math.max(h.w, h.d) / 2);
  }

  /** Inside a house's footprint grown by `pad` metres? */
  _inHouse(x, z, pad = 0) {
    for (const h of this.houses) {
      const c = Math.cos(h.rot), sn = Math.sin(h.rot), dx = x - h.x, dz = z - h.z;
      if (Math.abs(c * dx - sn * dz) < h.w / 2 + pad && Math.abs(sn * dx + c * dz) < h.d / 2 + pad) return true;
    }
    return false;
  }

  /**
   * The ground map (scenery.js GroundMask): house floors and the POIs'
   * footprints stay free of grass, the field is tilled, and a network of
   * worn dirt paths runs from the plaza's rim to every door and landmark,
   * each one curving round the houses in its way. The polylines are kept in
   * this.paths for the lanterns and the flower scatter.
   */
  _buildPaths(s) {
    const mask = this.ground = new GroundMask(1024);
    const R = this.pois;
    for (const h of this.houses) {
      mask.box(h.x, h.z, h.w / 2 + 0.3, h.d / 2 + 0.3, h.rot, 0.5, 1);
      mask.circle(h.door.x, h.door.z, 0.9, 0.9, 0);                // the doorstep is worn bare
    }
    const F = R.field;
    mask.box(F.x, F.z, 7.0, 5.0, 0, 0.7, 0);                        // tilled soil under the crops
    mask.circle(R.rocks.x, R.rocks.z, 3.2, 0.8, 1);
    mask.circle(R.bench.x, R.bench.z, 1.4, 0.6, 1);
    mask.circle(R.bell.x, R.bell.z, 0.6, 0.4, 1);

    // where the paths go: every door, the field gate, the rocks, the grove,
    // the pier, and a hiking trail up MR. SUN's peak
    let peak = [0, 0], ph = -Infinity;
    for (let x = -120; x <= 120; x += 6) {
      for (let z = -120; z <= 120; z += 6) {
        if (x * x + z * z > 115 * 115) continue;
        const h = heightAt(x, z);
        if (h > ph) { ph = h; peak = [x, z]; }
      }
    }
    const ends = this.houses.map((h) => ({ x: h.door.x, z: h.door.z, w: 0.8 }));
    ends.push({ x: F.x - 8.4, z: F.z, w: 1.05 });
    ends.push({ x: R.rocks.x + 3.5, z: R.rocks.z - 3, w: 0.9 });
    ends.push({ x: R.grove.x, z: R.grove.z, w: 1.0 });
    ends.push({ x: this.pierBase.x, z: this.pierBase.z, w: 1.05 });
    ends.push({ x: peak[0], z: peak[1], w: 0.75 });

    const blocked = (pts) => {
      for (let i = 1; i < pts.length - 1; i++) {
        const { x, z } = pts[i];
        if (this._inHouse(x, z, 1.1)) return true;
        if (Math.hypot(x - STAGE_X, z - STAGE_Z) < 7) return true;
        if (heightAt(x, z) < WATER_Y + 0.9) return true;
        if (Math.hypot(x - R.rocks.x, z - R.rocks.z) < 3) return true;
      }
      return false;
    };
    this.paths = [];
    for (const e of ends) {
      const a0 = Math.atan2(e.z, e.x);
      let found = null;
      for (const da of [0, 0.3, -0.3]) {
        const ax = Math.cos(a0 + da) * 15.3, az = Math.sin(a0 + da) * 15.3;
        const len = Math.hypot(e.x - ax, e.z - az);
        const px = -(e.z - az) / len, pz = (e.x - ax) / len;
        for (const k of [rand(-0.15, 0.15), 0.3, -0.3, 0.5, -0.5, 0.75, -0.75]) {
          const cx = (ax + e.x) / 2 + px * k * len, cz = (az + e.z) / 2 + pz * k * len;
          const pts = curvePoints(ax, az, cx, cz, e.x, e.z, 2);
          if (!blocked(pts)) { found = pts; break; }
        }
        if (found) break;
      }
      if (!found) continue;
      mask.polyline(found, e.w, 0.9, 0);
      this.paths.push(found);
    }
    this.gfxU.uMask.value = mask.texture();

    // lanterns along the longer paths (emissive heads, no lights of their own)
    const spots = [];
    for (const pts of this.paths) {
      let run = 0, next = 7, side = 1;
      for (let i = 1; i < pts.length && spots.length < 30; i++) {
        const a = pts[i - 1], b = pts[i];
        const seg = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        run += seg;
        if (run < next) continue;
        next += 13;
        side = -side;
        const x = b.x - ((b.z - a.z) / seg) * 1.9 * side, z = b.z + ((b.x - a.x) / seg) * 1.9 * side;
        if (x * x + z * z < 19 * 19 || this._inHouse(x, z, 1.2) || heightAt(x, z) < WATER_Y + 1.5) continue;
        if (spots.some((q) => Math.hypot(q.x - x, q.z - z) < 4)) continue;
        spots.push({ x, z, y: heightAt(x, z) });
      }
    }
    this.lanternMat = new THREE.MeshStandardMaterial({
      color: 0x4a3a2a, emissive: 0xffc27a, emissiveIntensity: 0, roughness: 0.5,
    });
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.07, 2.1, 6), this.postMat, spots.length);
    const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.26, 0.34, 0.26), this.lanternMat, spots.length);
    const d = new THREE.Object3D();
    spots.forEach((q, i) => {
      d.position.set(q.x, q.y + 1.05, q.z); d.rotation.set(0, rand(3), 0); d.updateMatrix();
      posts.setMatrixAt(i, d.matrix);
      d.position.y = q.y + 2.2; d.updateMatrix();
      heads.setMatrixAt(i, d.matrix);
      this.col.addCircle(q.x, q.z, 0.14, 'lantern');
    });
    posts.castShadow = true;
    heads.userData.noShadow = true;
    for (const m of [posts, heads]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); s.add(m); }
    this.lanterns = spots;
  }

  /**
   * Trees and bushes share one instanced canopy (lumpy four-blob clusters,
   * per-instance colour, wind and backlight: scenery.js): pink blossom and
   * the odd autumn tree among the greens. Flowers line the paths. Nothing
   * grows on a path, a floor or the beach.
   */
  _buildNature(s) {
    const mask = this.ground;
    const N = 110, NB = 130;
    const col = new THREE.Color();
    const trunks = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.18, 0.28, 2.2, 7),
      new THREE.MeshStandardMaterial({ color: 0x6b4a33, roughness: 0.9 }), N);
    const canopy = new THREE.InstancedMesh(canopyGeometry(), foliageMaterial(this.gfxU), N + NB);
    const dummy = new THREE.Object3D();
    this.trees = [];                // { x, z, sc } — for colliders and later passes
    for (let i = 0; i < N; i++) {
      let x, z, h, tries = 0;
      do {
        const a = rand(Math.PI * 2), r = rand(40, 145);
        x = Math.cos(a) * r; z = Math.sin(a) * r;
        h = heightAt(x, z);
        tries++;
      } while ((h < WATER_Y + 2.2 || h > 9 || this._nearHouse(x, z, 6) || mask.busy(x, z, 2.2)) && tries < 30);
      const sc = rand(0.8, 1.6);
      this.trees.push({ x, z, sc });
      this.col.addCircle(x, z, 0.28 * sc + 0.1, 'tree');
      dummy.position.set(x, h + 1.1 * sc, z);
      dummy.scale.setScalar(sc);
      dummy.rotation.set(0, rand(Math.PI * 2), 0);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      dummy.position.y = h + (2.2 + 0.55) * sc;
      dummy.scale.setScalar(sc * rand(1, 1.3));
      dummy.updateMatrix();
      canopy.setMatrixAt(i, dummy.matrix);
      const kind = i % 4 === 0 ? 'pink' : i % 9 === 1 ? 'autumn' : 'green';
      if (kind === 'pink') col.setHSL(rand(0.9, 0.95), rand(0.6, 0.78), rand(0.72, 0.8), THREE.SRGBColorSpace);
      else if (kind === 'autumn') col.setHSL(rand(0.1, 0.15), rand(0.65, 0.8), rand(0.45, 0.52), THREE.SRGBColorSpace);
      else col.setHSL(rand(0.31, 0.39), rand(0.45, 0.62), rand(0.24, 0.34), THREE.SRGBColorSpace);
      canopy.setColorAt(i, col);
    }

    // bushes: by the houses, along the paths, and out in the meadows
    const ok = (x, z) => {
      const h = heightAt(x, z);
      return h > WATER_Y + 1.9 && h < 9 && x * x + z * z > 17.5 * 17.5
        && Math.hypot(x - STAGE_X, z - STAGE_Z) > 8.5 && !mask.busy(x, z, 1.2) && !this._inHouse(x, z, 0.6)
        && Object.values(this.pois).every((p) => !p || Math.hypot(p.x - x, p.z - z) > 3);
    };
    let bi = 0;
    for (let tries = 0; bi < NB && tries < NB * 12; tries++) {
      let x, z;
      const pick = tries % 3;
      if (pick === 0) {
        const h = this.houses[Math.floor(rand(this.houses.length))];
        const c = Math.cos(h.rot), sn = Math.sin(h.rot);
        const back = rand() < 0.5;
        const lx = back ? rand(-h.w / 2, h.w / 2) : (rand() < 0.5 ? -1 : 1) * (h.w / 2 + rand(0.8, 1.4));
        const lz = back ? -(h.d / 2 + rand(0.8, 1.4)) : rand(-h.d / 2, h.d / 2);
        x = h.x + c * lx + sn * lz; z = h.z - sn * lx + c * lz;
      } else if (pick === 1 && this.paths.length) {
        const pts = this.paths[Math.floor(rand(this.paths.length))];
        const k = 1 + Math.floor(rand(pts.length - 2));
        const a = pts[k - 1], b = pts[k], seg = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const off = (rand() < 0.5 ? -1 : 1) * rand(2.6, 3.8);
        x = b.x - ((b.z - a.z) / seg) * off; z = b.z + ((b.x - a.x) / seg) * off;
      } else {
        const a = rand(Math.PI * 2), r = rand(20, 140);
        x = Math.cos(a) * r; z = Math.sin(a) * r;
      }
      if (!ok(x, z)) continue;
      const sc = rand(0.42, 0.78);
      dummy.position.set(x, heightAt(x, z) + 0.5 * sc, z);
      dummy.scale.set(sc * rand(0.9, 1.25), sc * 0.72, sc * rand(0.9, 1.25));
      dummy.rotation.set(0, rand(Math.PI * 2), 0);
      dummy.updateMatrix();
      canopy.setMatrixAt(N + bi, dummy.matrix);
      if (rand() < 0.14) col.setHSL(rand() < 0.5 ? rand(0.72, 0.8) : rand(0.9, 0.96), 0.55, rand(0.55, 0.66), THREE.SRGBColorSpace);
      else col.setHSL(rand(0.27, 0.36), rand(0.45, 0.6), rand(0.2, 0.28), THREE.SRGBColorSpace);
      canopy.setColorAt(N + bi, col);
      bi++;
    }
    canopy.count = N + bi;
    trunks.castShadow = canopy.castShadow = true;
    canopy.receiveShadow = true;
    for (const m of [trunks, canopy]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); }
    canopy.instanceColor.needsUpdate = true;
    s.add(trunks, canopy);

    // flowers: clusters along the paths, round the plaza's rim and in the meadows
    const FL = 420;
    const flowers = new THREE.InstancedMesh(flowerGeometry(), flowerMaterial(this.gfxU), FL);
    const petals = [0xff4d6d, 0xffd76e, 0x7c6cff, 0x4dd8ff, 0xffffff, 0xff8c42];
    const bloomOk = (x, z) => {
      const h = heightAt(x, z);
      return h > WATER_Y + 1.8 && h < 8.5 && x * x + z * z > 16 * 16 && mask.at(x, z, 0) < 0.15 && mask.at(x, z, 1) < 0.15
        && Math.hypot(x - STAGE_X, z - STAGE_Z) > 7;
    };
    let fi = 0;
    for (let tries = 0; fi < FL && tries < 700; tries++) {
      let cx, cz;
      const pick = tries % 5;
      if (pick < 3 && this.paths.length) {
        const pts = this.paths[Math.floor(rand(this.paths.length))];
        const k = 1 + Math.floor(rand(pts.length - 2));
        const a = pts[k - 1], b = pts[k], seg = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const off = (rand() < 0.5 ? -1 : 1) * rand(1.7, 2.6);
        cx = b.x - ((b.z - a.z) / seg) * off; cz = b.z + ((b.x - a.x) / seg) * off;
      } else if (pick === 3) {
        const a = rand(Math.PI * 2), r = rand(16.3, 18);
        cx = Math.cos(a) * r; cz = Math.sin(a) * r;
      } else {
        const a = rand(Math.PI * 2), r = rand(18, 70);
        cx = Math.cos(a) * r; cz = Math.sin(a) * r;
      }
      const tint = petals[Math.floor(rand(petals.length))];
      const n = 3 + Math.floor(rand(4));
      for (let k = 0; k < n && fi < FL; k++) {
        const x = cx + rand(-0.6, 0.6), z = cz + rand(-0.6, 0.6);
        if (!bloomOk(x, z)) continue;
        dummy.position.set(x, heightAt(x, z), z);
        dummy.rotation.set(0, rand(Math.PI * 2), 0);
        dummy.scale.setScalar(rand(0.8, 1.25));
        dummy.updateMatrix();
        flowers.setMatrixAt(fi, dummy.matrix);
        flowers.setColorAt(fi, col.set(tint));
        fi++;
      }
    }
    flowers.count = fi;
    flowers.instanceMatrix.needsUpdate = true;
    if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
    flowers.computeBoundingSphere();
    flowers.receiveShadow = true;
    flowers.userData.noShadow = true;
    s.add(flowers);

    // scattered rocks, off the paths
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x7a7f8a, roughness: 0.95 });
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, 24);
    for (let i = 0; i < 24; i++) {
      let x, z, tries = 0;
      do {
        const a = rand(Math.PI * 2), r = rand(50, 140);
        x = Math.cos(a) * r; z = Math.sin(a) * r;
      } while (mask.busy(x, z, 1.5) && ++tries < 10);
      const sc = rand(0.4, 1.4);
      dummy.position.set(x, heightAt(x, z) + 0.2, z);
      dummy.scale.setScalar(sc);
      dummy.rotation.set(rand(3), rand(3), rand(3));
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
      if (sc > 0.6) this.col.addCircle(x, z, sc * 0.75, 'rock');   // small ones are stepped over
    }
    rocks.castShadow = rocks.receiveShadow = true;
    s.add(rocks);
  }

  /** The field fence, a rowboat at the pier, the island sign, the legend statue. */
  _buildProps(s) {
    const d = new THREE.Object3D();
    // fence on the field's far (east) side with short returns: the village
    // side stays open, so the farmers walk straight in
    const F = this.pois.field;
    const fx = F.x + 7.8, zN = F.z + 5.4, zS = F.z - 5.4, xR = F.x + 4.2;
    const posts = [];
    for (let k = 0; k <= 6; k++) posts.push([fx, zS + (k / 6) * (zN - zS)]);
    for (let k = 1; k <= 2; k++) { posts.push([fx - (k / 2) * (fx - xR), zN]); posts.push([fx - (k / 2) * (fx - xR), zS]); }
    // posts 0..6 the east side (south to north), 7/9 the north return, 8/10 the south
    const rails = [];
    for (let k = 0; k < 6; k++) rails.push([posts[k], posts[k + 1]]);
    rails.push([posts[6], posts[7]], [posts[7], posts[9]], [posts[0], posts[8]], [posts[8], posts[10]]);
    const fence = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.woodMat, posts.length + rails.length * 2);
    let fi = 0;
    for (const [x, z] of posts) {
      d.position.set(x, heightAt(x, z) + 0.45, z); d.rotation.set(0, 0, 0); d.scale.set(0.12, 0.95, 0.12); d.updateMatrix();
      fence.setMatrixAt(fi++, d.matrix);
    }
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (const [[x0, z0], [x1, z1]] of rails) {
      for (const hy of [0.38, 0.74]) {
        a.set(x0, heightAt(x0, z0) + hy, z0); b.set(x1, heightAt(x1, z1) + hy, z1);
        d.position.copy(a).add(b).multiplyScalar(0.5);
        d.scale.set(0.05, 0.09, a.distanceTo(b));
        d.lookAt(b);
        d.updateMatrix();
        fence.setMatrixAt(fi++, d.matrix);
      }
    }
    fence.castShadow = fence.receiveShadow = true;
    fence.instanceMatrix.needsUpdate = true;
    fence.computeBoundingSphere();
    s.add(fence);
    this.col.addBox(fx, F.z, 0.1, (zN - zS) / 2, 0, 'fence');
    this.col.addBox((fx + xR) / 2, zN, (fx - xR) / 2, 0.1, 0, 'fence');
    this.col.addBox((fx + xR) / 2, zS, (fx - xR) / 2, 0.1, 0, 'fence');

    // TUNNER's rowboat, moored alongside the pier's far end
    this.boat = makeBoat();
    this.boat.position.set(PIER_X - 2.3, WATER_Y + 0.12, this.pierEnd.z + 3.2);
    this.boat.rotation.y = 0.08;
    s.add(this.boat);

    // the island's name, ahead of JASON where he arrives, turned to the first camera
    const sign = makeSign();
    const sx = -4.2, sz = 1.2;
    sign.position.set(sx, PLAZA_Y, sz);
    sign.rotation.y = Math.atan2(SPAWN_X - sx, SPAWN_Z + 7.5 - sz);
    sign.scale.setScalar(0.85);
    s.add(sign);
    this.col.addBox(sx, sz, 1.05, 0.12, sign.rotation.y, 'sign');

    // the Village Legend's statue (hidden until then), facing the arrivals
    const tx = -8.5, tz = 2.5;
    this.statue = new LegendStatue(s, tx, PLAZA_Y, tz, { x: SPAWN_X, z: SPAWN_Z + 2 });
    this._statueX = tx;
    this._statueCol = this.col.addCircle(tx, tz, 1.5, 'statue');
    this._statueCol.x = 1e6;          // no solid while there is no statue
  }

  /** Show (or hide) the legend statue; `rise` plays it up out of the plaza. */
  _setStatue(on, rise = false) {
    this.statue.show(on, { rise });
    this._statueCol.x = on ? this._statueX : 1e6;
  }

  _buildNPCs(s) {
    const n = this.cast.length;
    this.npcs = this.cast.map((spec, i) => {
      const rig = createSprunki(spec);
      const home = this.houses[i % this.houses.length];
      // a second resident gets the other side of the front door
      const side = home.residents++ === 0 ? 0 : 1;
      const lx = side ? 1.1 : 0;
      const c = Math.cos(home.rot), sn = Math.sin(home.rot);
      const door = home.door.clone().add(new THREE.Vector3(c * lx, 0, -sn * lx));
      door.y = this.col.groundAt(door.x, door.z);
      rig.group.position.copy(door);
      s.add(rig.group);
      return {
        spec, rig, home, door, idx: i,
        offA: (i / n) * Math.PI * 2,
        offR: 1.5 + (i % 3),
        target: door.clone(),
        wander: { t: 0, x: door.x, z: door.z },
        lap: i % 12,
        stuck: 0, side: 0, sideT: 0,
        lineIdx: 0,
        paused: false,
        present: true,
        act: 'idle',
      };
    });
    this.npcById = Object.fromEntries(this.npcs.map((n2) => [n2.spec.id, n2]));

    // BLACK's eyes by the water at night: two white dots that bloom across
    // the pond (a sprite always faces the camera, so one draw call)
    const cv = document.createElement('canvas');
    cv.width = 64; cv.height = 32;
    const g = cv.getContext('2d');
    if (g) {
      const grad = (cx) => {
        const gr = g.createRadialGradient(cx, 16, 0, cx, 16, 12);
        gr.addColorStop(0, 'rgba(255,255,255,1)');
        gr.addColorStop(0.4, 'rgba(230,238,255,0.9)');
        gr.addColorStop(1, 'rgba(200,215,255,0)');
        g.fillStyle = gr;
        g.fillRect(cx - 12, 4, 24, 24);
      };
      grad(20); grad(44);
    }
    const eyeTex = new THREE.CanvasTexture(cv);
    eyeTex.colorSpace = THREE.SRGBColorSpace;
    this.blackEyes = new THREE.Sprite(new THREE.SpriteMaterial({
      map: eyeTex, color: 0xffffff, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false,
    }));
    this.blackEyes.material.color.multiplyScalar(2.2);   // over the bloom threshold
    this.blackEyes.scale.set(0.55, 0.28, 1);
    this.blackEyes.visible = false;
    s.add(this.blackEyes);
  }

  _buildPlayer(s) {
    this.player = createSprunki({ ...JASON_SPEC }, { scale: 1.05 });
    this.player.group.traverse((o) => { if (o.isMesh && !o.userData.noShadow) o.castShadow = true; });
    s.add(this.player.group);
    this.playerVelY = 0;
    this.grounded = true;
    this._placePlayer(SPAWN_X, SPAWN_Z);

    // name tag light — subtle hero accent
    const glow = new THREE.PointLight(0xffd76e, 0.3, 4, 2);
    glow.position.y = 3.0;
    this.player.group.add(glow);
    this.playerGlow = glow;
  }

  _placePlayer(x, z) {
    const p = this.player.group.position;
    p.set(x, this.col.groundAt(x, z), z);
    this.playerVelY = 0;
    this.grounded = true;
  }

  _buildMissionProps(s) {
    // beat orbs (mission: lostbeat)
    this.orbs = [];
    const orbSpots = [[62, -14], [-52, 58], [24, 74]];
    for (const [x, z] of orbSpots) {
      const y = heightAt(x, z);
      const g = new THREE.Group();
      g.position.set(x, y, z);
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.42, 18, 14),
        new THREE.MeshStandardMaterial({ color: 0xe23b3b, emissive: 0xe23b3b, emissiveIntensity: 3 }));
      orb.position.y = 1;
      g.add(orb);
      // flipped: tip on the orb, the bright wide end 60 m up over the trees
      const beam = makeLightCone(0xff5555, 0.1, 1.6, 60);
      beam.position.y = 30.5;
      beam.rotation.x = Math.PI;
      g.add(beam);
      g.visible = false;
      s.add(g);
      this.orbs.push({ group: g, orb, taken: false });
    }

    // golden crops (mission: harvest)
    this.goldCrops = [];
    for (let i = 0; i < 5; i++) {
      const x = this.pois.field.x - 6 + rand(0, 13), z = this.pois.field.z - 4 + rand(0, 9);
      const m = new THREE.Mesh(
        new THREE.ConeGeometry(0.26, 0.85, 7),
        new THREE.MeshStandardMaterial({ color: 0xffd76e, emissive: 0xffb02e, emissiveIntensity: 1.6 }));
      m.position.set(x, heightAt(x, z) + 0.4, z);
      m.visible = false;
      s.add(m);
      this.goldCrops.push({ mesh: m, taken: false });
    }

    // delivery crystal above player's head when carrying
    this.crystal = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.28, 0),
      new THREE.MeshStandardMaterial({ color: 0x4dd8ff, emissive: 0x4dd8ff, emissiveIntensity: 2.6 }));
    this.crystal.visible = false;
    this.player.group.add(this.crystal);
    this.crystal.position.y = 2.7;

    // PINKI's ribbon (mission: ribbon), on the pond's bank east of the pier
    const [rx, rz] = landFrom(PIER_X + 8, POND_Z + 4, PIER_X + 8, POND_Z + 30, WATER_Y + 0.5);
    this.ribbon = new THREE.Mesh(
      new THREE.TorusKnotGeometry(0.2, 0.07, 48, 8, 2, 3),
      new THREE.MeshStandardMaterial({ color: 0xff6fa5, emissive: 0xff6fa5, emissiveIntensity: 1.8, roughness: 0.4 }));
    this.ribbon.position.set(rx, heightAt(rx, rz) + 0.8, rz);
    this.ribbon.visible = false;
    s.add(this.ribbon);

    // THE ECHO HUNT's five night-only orbs, out at the island's edges
    const echoSpots = [[-16, -74], [-118, 30], [96, 70], [-60, 100], [70, -100]].map(([x, z]) => {
      const [ex, ez] = landFrom(x, z, 0, 0, WATER_Y + 1.2);
      return new THREE.Vector3(ex, heightAt(ex, ez), ez);
    });
    this.echoOrbs = new EchoOrbs(s, echoSpots);

    // the marker over the tracked mission's villager
    this.marker = new THREE.Mesh(
      new THREE.ConeGeometry(0.3, 0.6, 4),
      new THREE.MeshStandardMaterial({ color: 0xffc21a, emissive: 0xffc21a, emissiveIntensity: 1.6 }));
    this.marker.rotation.x = Math.PI;
    this.marker.visible = false;
    s.add(this.marker);
  }

  /** Twenty Sound Cards at the island's landmarks. */
  _buildLore(s) {
    const P = (x, z) => new THREE.Vector3(x, this.col.groundAt(x, z), z);
    const house = (k, back = true) => {
      const h = this.houses[k % this.houses.length];
      const lz = back ? -(h.d / 2 + 1.3) : 0;
      return P(h.x + Math.sin(h.rot) * lz, h.z + Math.cos(h.rot) * lz);
    };
    // the island's highest point, for MR. SUN
    let peak = [0, 0], ph = -Infinity;
    for (let x = -130; x <= 130; x += 5) {
      for (let z = -130; z <= 130; z += 5) {
        if (x * x + z * z > 125 * 125) continue;
        const h = heightAt(x, z);
        if (h > ph) { ph = h; peak = [x, z]; }
      }
    }
    const R = this.pois;
    const spots = {
      thump: P(R.rocks.x - 3, R.rocks.z + 3),
      snapp: P(R.stall1.x, R.stall1.z - 3.2),
      tika: P(R.grove.x + 4, R.grove.z + 3),
      boom: P(R.bench.x - 2, R.bench.z + 1.4),
      wobb: P(R.stall2.x, R.stall2.z - 3.2),
      chime: P(R.bell.x + 1.6, R.bell.z + 1.4),
      nova: new THREE.Vector3(STAGE_X, STAGE_TOP, STAGE_Z - 2.6),       // up on the stage
      drift: P(R.field.x + 1, R.field.z + 1),
      voxo: P(STAGE_X, STAGE_Z - 8),                                     // behind the stage
      echo: P(R.shore.x - 1.5, R.shore.z + 3),
      funbot: P(-6, -3),
      tunner: this.pierEnd.clone(),
      owakcx: this.lapPath[6].clone(),
      jevin: house(2),
      sun: P(peak[0], peak[1]),
      simon: P(12, 11),
      vineria: P(R.grove.x - 5, R.grove.z + 4),
      gray: P(R.grove.x + 3, R.grove.z - 6),
      mara: P(-50, 55),
      lime: P(70, 10),
    };
    this.cards = new SoundCards(s, this.cast.map((c) => ({
      id: c.id, cat: c.cat, pos: spots[c.id] ?? P(0, 0), night: c.id === 'echo' || c.id === 'gray',
    })));
  }

  // Progress (from a save, a reset or a fresh island) onto the props.
  _applyProgress() {
    const f = this.flags, M = this.missions;
    this.orbs.forEach((o, i) => { o.taken = f.orbs[i]; o.group.visible = M.lostbeat.state === 'active' && !o.taken; });
    this.goldCrops.forEach((c, i) => { c.taken = f.crops[i]; c.mesh.visible = M.harvest.state === 'active' && !c.taken; });
    this.crystal.visible = M.delivery.state === 'active';
    this.ribbon.visible = M.ribbon.state === 'active' && !f.ribbon;
    this.echoOrbs.setTaken(f.echoes);
    this.cards.setTaken(f.cards);
    this.player.setTint(this.legend ? 'gold' : 'normal');
    this._setStatue(this.legend);
    this._headphoneGlow = this.cards.takenCount >= this.cards.count;
    if (this.legend) this._prewarmHorror();
    if (this._restoredPlayer) {
      const [x, z] = this._restoredPlayer;
      this._restoredPlayer = null;
      const g = this.col.groundAt(x, z);
      if (x * x + z * z <= PLAY_RADIUS * PLAY_RADIUS && g > WATER_Y - WADE_DEPTH) this._placePlayer(x, z);
    }
  }

  // ---------------- HUD ----------------

  _bindHud() {
    this._hud = {
      root: $('hud-world'),
      clock: $('day-clock'),
      fame: $('fame'),
      cards: $('cards-chip'),
      prompt: $('interact-prompt'),
      tracker: $('mission-tracker'),
      mtTitle: $('mt-title'),
      mtDesc: $('mt-desc'),
      mtProgress: $('mt-progress'),
      touch: $('touch-controls'),
      journal: $('journal'),
      bubble: $('world-bubble'),
      cardPop: $('card-pop'),
    };
    $('btn-journal').onclick = () => this._toggleJournal();
    $('jr-close').onclick = () => this._closeJournal();
    $('jr-reset').onclick = () => this._resetIsland();
    $('dlg-close').onclick = () => this._closeDialogue();
    this._clockStr = '';
    this._promptKey = '';
  }

  _refreshHud() {
    this._updateMissionUI();
    this._updateFameUI();
    this._updateCardsUI();
  }

  // ---------------- enter / exit ----------------

  enter() {
    this._active = true;
    if (!this._built) this._build();
    // a legend who left during the fanfare still gets the statue
    if (this.legend !== this.statue.group.visible) this._setStatue(this.legend);
    const { engine, audio, ui } = this.ctx;
    engine.setScene(this.scene, this.camera);
    engine.grade.uniforms.uVignette.value = 0.85;
    this._gradeDirty = false;
    this._darkMix = 0;
    this._echoMix = 0;
    this._hud.root.classList.remove('hidden');
    this._phase = 1;
    audio.setPhase(1);
    // ambience — always-running quiet loops keep the beat clock alive
    this.restartAmbience();

    this._onKeyDown = (e) => this._keyDown(e);
    this._onKeyUp = (e) => { this.keys[e.code] = false; };
    // camera orbit and pinch via pointer events — mouse AND touch; pointers
    // that start on the joystick or buttons (target ≠ canvas) are ignored
    this._onPointerDown = (e) => {
      if (e.target.id !== 'stage') return;
      this._pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this._pts.size === 1) this._drag = { id: e.pointerId };
      else if (this._pts.size === 2) {
        this._drag = null;
        this._pinch = { span: this._span(), dist: this.camDist };
      }
    };
    this._onPointerMove = (e) => {
      const pt = this._pts.get(e.pointerId);
      if (!pt) return;
      const dx = e.clientX - pt.x, dy = e.clientY - pt.y;
      pt.x = e.clientX; pt.y = e.clientY;
      if (this._pinch && this._pts.size >= 2) {
        const span = this._span();
        if (span > 20) this.camDist = clamp(this._pinch.dist * (this._pinch.span / span), 4, 15);
        this._lastOrbit = this.ctx.engine.time;
      } else if (this._drag?.id === e.pointerId) {
        this.camYaw -= dx * 0.005;
        this.camPitch = clamp(this.camPitch + dy * 0.004, 0.05, 1.25);
        this._lastOrbit = this.ctx.engine.time;
      }
    };
    this._onPointerUp = (e) => {
      this._pts.delete(e.pointerId);
      if (this._pts.size < 2) this._pinch = null;
      if (this._drag?.id === e.pointerId) this._drag = null;
    };
    this._onWheel = (e) => { this.camDist = clamp(this.camDist + e.deltaY * 0.005, 4, 15); };
    // alt-tab mid-walk: the keyup never arrives, so forget every held key
    this._onBlur = () => { this.keys = {}; this._pts.clear(); this._drag = null; this._pinch = null; };
    this._onVis = () => { if (document.hidden) this._onBlur(); };
    addEventListener('keydown', this._onKeyDown);
    addEventListener('keyup', this._onKeyUp);
    addEventListener('pointerdown', this._onPointerDown);
    addEventListener('pointermove', this._onPointerMove);
    addEventListener('pointerup', this._onPointerUp);
    addEventListener('pointercancel', this._onPointerUp);
    addEventListener('wheel', this._onWheel);
    addEventListener('blur', this._onBlur);
    document.addEventListener('visibilitychange', this._onVis);
    this._setupTouch();

    this._refreshHud();
    ui.toast(this._welcomeBack
      ? `Welcome back, JASON — day ${this.day + 1}, ${fmtHour(this.dayT * 24)}`
      : 'Welcome to the island, JASON');
    this._welcomeBack = false;
  }

  exit() {
    this._active = false;
    this._hud.root.classList.add('hidden');
    this.keys = {};
    this._drag = null;
    this._pinch = null;
    this._pts.clear();
    this._closeDialogue();
    this._closeJournal();
    this._hideCardPop();
    this._hideBubble();
    if (this.battle) this._abortBattle(true);
    // Hand the renderer and the audio engine back clean. The dark show and the
    // echoes corrupt globals (grade uniforms, the composer's phase); leaving
    // them set would follow the player into the mixer and the aquarium.
    this._echoPulse = 0;
    this.darkNight = false;
    this._endShow('exit');
    this.stopAmbience();
    this._applyHorrorLook(false, { quiet: true });
    this._phase = 1;
    this.ctx.audio.setPhase(1);
    this._blackout?.cancel();
    this._blackout = null;
    this._darkMix = 0;
    this._echoMix = 0;
    this._gradeDirty = false;
    this.ctx.engine.resetLook();
    this._timers.length = 0;
    removeEventListener('keydown', this._onKeyDown);
    removeEventListener('keyup', this._onKeyUp);
    removeEventListener('pointerdown', this._onPointerDown);
    removeEventListener('pointermove', this._onPointerMove);
    removeEventListener('pointerup', this._onPointerUp);
    removeEventListener('pointercancel', this._onPointerUp);
    removeEventListener('wheel', this._onWheel);
    removeEventListener('blur', this._onBlur);
    document.removeEventListener('visibilitychange', this._onVis);
    this._hud.touch.classList.add('hidden');
  }

  /** Pause panel RESTART: a fresh morning on the plaza. JASON returns to the
   *  spawn point and the clock rewinds; fame, missions and the legend are
   *  progress rather than a round, so they stay. The dark show, if it is on,
   *  ends on its own when update() sees the morning clock. */
  restart() {
    this._closeDialogue();
    this._closeJournal();
    this._hideCardPop();
    if (this.battle) this._abortBattle(true);
    this._echoPulse = 0;
    this._endShow('reset');
    this.keys = {};
    this._drag = null;
    this._pinch = null;
    this._placePlayer(SPAWN_X, SPAWN_Z);
    this.dayT = START_T;
    this._syncPhase(true);
    this.camYaw = 0;
    this.camPitch = 0.3;
    this.camDist = 7.5;
    this._showTouch(true);
    this._refreshHud();
  }

  /** ESC closes the world's own panels before it pauses. */
  onEscape() {
    if (this.show?.el && this.show._sel >= 0) { this.show._select(-1); return true; }
    if (this._journalOpen) { this._closeJournal(); return true; }
    if (this.dialogueNpc) { this._closeDialogue(); return true; }
    return false;
  }

  // ---------------- ambience ----------------

  /** The island's own loops (SKY's chime always, OREN + BRUD near the evening stage). */
  restartAmbience() {
    this.stopAmbience(0.05);
    const { audio } = this.ctx;
    this.amb = {
      chime: audio.playLoopRaw('chime', 0.05),
      thump: audio.playLoopRaw('thump', 0.0001),
      boom: audio.playLoopRaw('boom', 0.0001),
    };
    this._ambT = 1;                  // gains follow on the next frame
  }

  /**
   * Start only the ambience loops that had not decoded yet. Restarting all
   * three dipped the chime that was already playing every 2 s on a slow phone.
   * playLoopRaw() starts on the shared epoch, so a late loop lands in phase.
   */
  _retryAmbience() {
    const { audio } = this.ctx;
    this.amb.chime ??= audio.playLoopRaw('chime', 0.05);
    this.amb.thump ??= audio.playLoopRaw('thump', 0.0001);
    this.amb.boom ??= audio.playLoopRaw('boom', 0.0001);
    this._ambT = 1;
  }

  stopAmbience(fade = 0.4) {
    for (const h of Object.values(this.amb ?? {})) h?.stop(fade);
    this.amb = null;
  }

  // ---------------- input ----------------

  _span() {
    const [a, b] = [...this._pts.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }

  /** Phone controls: left-thumb joystick, right-thumb jump & talk. */
  _setupTouch() {
    if (!IS_TOUCH) return;
    const tc = this._hud.touch;
    tc.classList.toggle('hidden', !!this.battle);
    const joyEl = $('joystick');
    const knob = $('joy-knob');
    this.joy = { x: 0, y: 0, active: false, id: null, cx: 0, cy: 0 };
    const R = 42;
    const setKnob = (dx, dy) => {
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    const track = (e) => {
      if (e.pointerId !== this.joy.id) return;
      let dx = e.clientX - this.joy.cx, dy = e.clientY - this.joy.cy;
      const d = Math.hypot(dx, dy);
      if (d > R) { dx = (dx / d) * R; dy = (dy / d) * R; }
      this.joy.x = dx / R;
      this.joy.y = dy / R;
      setKnob(dx, dy);
    };
    joyEl.onpointerdown = (e) => {
      joyEl.setPointerCapture(e.pointerId);
      const rect = joyEl.getBoundingClientRect();
      this.joy.id = e.pointerId;
      this.joy.active = true;
      this.joy.cx = rect.left + rect.width / 2;
      this.joy.cy = rect.top + rect.height / 2;
      track(e);
    };
    joyEl.onpointermove = track;
    const end = (e) => {
      if (e.pointerId !== this.joy.id) return;
      this.joy.id = null;
      this.joy.active = false;
      this.joy.x = this.joy.y = 0;
      setKnob(0, 0);
    };
    joyEl.onpointerup = end;
    joyEl.onpointercancel = end;
    $('btn-interact').onclick = () => this._interact();
    $('btn-jump').onclick = () => { this._touchJump = true; };
  }

  // The battle pads take the bottom of the screen; the joystick and buttons
  // would sit beside them in landscape and a stray E could start a second
  // battle, so they step away for the duration.
  _showTouch(on) {
    if (!IS_TOUCH) return;
    this._hud.touch.classList.toggle('hidden', !on);
    if (!on && this.joy) { this.joy.active = false; this.joy.x = this.joy.y = 0; }
  }

  _keyDown(e) {
    if (this.battle) {
      // auto-repeat would play a held lane on every repeat tick
      if (e.repeat) return;
      const lane = {
        Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3,
        Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3,
        KeyD: 0, KeyF: 1, KeyJ: 2, KeyK: 3,
      }[e.code];
      if (lane !== undefined) this.battle.fight.hit(lane, e.timeStamp);
      return;
    }
    this.keys[e.code] = true;
    if (e.repeat) return;
    if (e.code === 'KeyE') this._interact();
    else if (e.code === 'KeyJ') this._toggleJournal();
    else if (this.show.joined && !this.show.grand) {
      const slot = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3 }[e.code];
      if (slot !== undefined) this.show._select(this.show._sel === slot ? -1 : slot);
    }
  }

  // Gamepad (ctx.pad, polled by main.js): left stick walks, right stick
  // orbits, A jumps, X talks, Y opens the journal, B backs out. In a battle
  // the four lanes are the D-pad (← ↑ ↓ →) or X Y A B.
  _padInput() {
    const pad = this.ctx.pad;
    const out = this._pin ??= { mx: 0, mz: 0, jump: false, cx: 0, cy: 0 };
    out.mx = out.mz = out.cx = out.cy = 0;
    out.jump = false;
    if (!pad?.connected) return out;
    if (this.battle) {
      const f = this.battle.fight;
      if (pad.pressed(14) || pad.pressed(2)) f.hit(0);
      if (pad.pressed(12) || pad.pressed(3)) f.hit(1);
      if (pad.pressed(13) || pad.pressed(0)) f.hit(2);
      if (pad.pressed(15) || pad.pressed(1)) f.hit(3);
      return out;
    }
    out.cx = pad.axis(2);
    out.cy = pad.axis(3);
    if (this.dialogueNpc) {
      const acc = $('dlg-accept'), bat = $('dlg-battle');
      if (pad.pressed(0)) {
        if (!acc.classList.contains('hidden')) acc.click();
        else this._closeDialogue();
      } else if (pad.pressed(2) && !bat.classList.contains('hidden')) bat.click();
      else if (pad.pressed(1)) this._closeDialogue();
      return out;
    }
    if (this._journalOpen) {
      if (pad.pressed(1) || pad.pressed(3)) this._closeJournal();
      return out;
    }
    if (this.show.joined) {
      if (pad.pressed(14)) this.show.padStep(-1, 0);
      if (pad.pressed(15)) this.show.padStep(1, 0);
      if (pad.pressed(12)) this.show.padStep(0, -1);
      if (pad.pressed(13)) this.show.padStep(0, 1);
      if (pad.pressed(1)) this.show.leave('leave');
    }
    out.mx = pad.axis(0);
    out.mz = pad.axis(1);
    out.jump = pad.pressed(0);
    if (pad.pressed(2)) this._interact();
    if (pad.pressed(3)) this._toggleJournal();
    return out;
  }

  // ---------------- interaction ----------------

  _nearestNpc() {
    let best = null, bd = 3.2;
    const p = this.player.group.position;
    for (const npc of this.npcs) {
      if (!npc.rig.group.visible) continue;
      const d = npc.rig.group.position.distanceTo(p);
      if (d < bd) { bd = d; best = npc; }
    }
    return best;
  }

  _onStageTop() {
    const p = this.player.group.position;
    return Math.hypot(p.x - STAGE_X, p.z - STAGE_Z) <= STAGE_R && p.y >= STAGE_TOP - 0.25;
  }

  _canJoinShow() {
    return StageShow.isShowTime(this.dayT * 24) && !this.horror && !this.battle
      && !this.show.joined && !this.show.loading && this._onStageTop();
  }

  /** E / the touch E button / pad X: whatever is in reach. */
  _interact() {
    if (this.battle) return;
    if (this.dialogueNpc) { this._closeDialogue(); return; }
    if (this._journalOpen) { this._closeJournal(); return; }
    if (this.show.joined || this.show.loading) { this.show.leave('leave'); return; }
    if (this._canJoinShow()) {
      const grand = this.missions.grand.state === 'active';
      // BLACK in a slot turns the whole village to horror (setShowHorror):
      // warm those costumes in idle time now, not twenty extrusions mid-show
      this._prewarmHorror();
      this.show.join({ grand });
      return;
    }
    const npc = this._nearestNpc();
    if (npc) this._talkTo(npc);
  }

  _talkTo(npc) {
    this.dialogueNpc = npc;
    npc.paused = true;
    this._hideBubble();
    this.ctx.audio.sfx('talk');
    const id = npc.spec.id;
    const accept = $('dlg-accept'), fight = $('dlg-battle');
    $('dlg-name').textContent = npc.spec.name;
    $('dlg-portrait').src = this.portraitOf(id);
    const d = this._dialogueFor(npc);
    $('dlg-text').textContent = d.text;
    const bind = (btn, opt) => {
      btn.classList.toggle('hidden', !opt);
      btn.onclick = null;
      if (!opt) return;
      btn.textContent = opt.label;
      btn.onclick = opt.fn;
    };
    bind(accept, d.accept);
    // any musician on the ladder can be challenged, mission or not
    const tier = BATTLERS[id];
    const missionFight = d.accept?.battle;
    bind(fight, tier && !missionFight ? {
      label: `BATTLE ${TIERS[tier].name}`,
      fn: () => { this._closeDialogue(); this._startBattle(npc, { tier }); },
    } : null);
    if (tier && !missionFight && this.fame < TIERS[tier].gate) fight.title = `Needs ${TIERS[tier].gate} ★`;
    else fight.removeAttribute('title');
    $('dialogue').classList.remove('hidden');
  }

  _dialogueFor(npc) {
    const id = npc.spec.id, M = this.missions, H = this.dayT * 24;
    // deliveries and finds complete on reaching the right villager
    if (M.delivery.state === 'active' && id === MISSIONS.delivery.to) {
      this._completeMission('delivery');
      return { text: MISSIONS.delivery.complete };
    }
    if (M.gray.state === 'active' && id === MISSIONS.gray.npc && inWindow(MISSIONS.gray, H)) {
      this._completeMission('gray');
      return { text: MISSIONS.gray.complete };
    }
    const mid = missionFor(id, M);
    if (mid) {
      const def = MISSIONS[mid];
      const st = stateOf(M, mid);
      if (st === 'ready') {
        this._completeMission(mid);
        return { text: def.complete };
      }
      if (st === 'available') {
        if (def.offer && !inHours(H, def.offer[0], def.offer[1])) return { text: def.notNow ?? def.remind };
        const now = def.type === 'battle' && def.opp === id && inWindow(def, H);
        return {
          text: def.desc,
          accept: { label: now ? 'BATTLE!' : 'ACCEPT', battle: now, fn: () => this._acceptMission(mid, npc) },
        };
      }
      if (st === 'active' && def.type === 'battle' && def.opp === id) {
        if (!inWindow(def, H)) return { text: def.remind };
        return {
          text: def.remind,
          accept: {
            label: 'BATTLE!', battle: true,
            fn: () => { this._closeDialogue(); this._startBattle(npc, { tier: def.tier, missionId: mid }); },
          },
        };
      }
      if (st === 'active') return { text: def.remind };
    }
    const lines = npc.spec.lines ?? ['...'];
    return { text: lines[npc.lineIdx++ % lines.length] };
  }

  _closeDialogue() {
    $('dialogue').classList.add('hidden');
    $('dlg-accept').classList.add('hidden');
    $('dlg-battle').classList.add('hidden');
    if (this.dialogueNpc) { this.dialogueNpc.paused = false; this.dialogueNpc = null; }
  }

  // ---------------- missions ----------------

  _acceptMission(mid, npc = null) {
    const m = this.missions[mid];
    const def = MISSIONS[mid];
    m.state = 'active';
    m.count = 0;
    this.activeMissionId = mid;
    this.ctx.audio.sfx('pickup');
    this._closeDialogue();
    const f = this.flags;
    if (mid === 'lostbeat') {
      f.orbs = [false, false, false];
      this.orbs.forEach((o) => { o.taken = false; o.group.visible = true; });
    }
    if (mid === 'harvest') {
      f.crops = [false, false, false, false, false];
      this.goldCrops.forEach((c) => { c.taken = false; c.mesh.visible = true; });
    }
    if (mid === 'ribbon') { f.ribbon = false; this.ribbon.visible = true; }
    if (mid === 'echohunt') { f.echoes = [false, false, false, false, false]; this.echoOrbs.setTaken(f.echoes); }
    if (mid === 'delivery') { this.crystal.visible = true; f.deliveryDay = this.day; }
    this._updateMissionUI();
    this.ctx.ui.toast(`MISSION: ${def.title}`);
    if (def.type === 'battle' && npc?.spec.id === def.opp && inWindow(def, this.dayT * 24)) {
      this._startBattle(npc, { tier: def.tier, missionId: mid });
    }
  }

  _completeMission(mid) {
    const m = this.missions[mid];
    if (m.state === 'done') return;
    const before = new Set(MISSION_ORDER.filter((k) => stateOf(this.missions, k) === 'locked'));
    m.state = 'done';
    if (this.activeMissionId === mid) {
      this.activeMissionId = MISSION_ORDER.find((k) => ['active', 'ready'].includes(this.missions[k].state)) ?? null;
    }
    const def = MISSIONS[mid];
    this.fame += def.fame;
    if (mid === 'delivery') this.crystal.visible = false;
    if (mid === 'ribbon') this.ribbon.visible = false;
    this.ctx.audio.sfx('win');
    this.bursts.spawn(this.player.group.position.clone().add(new THREE.Vector3(0, 2, 0)),
      { count: this._n(80), colors: [0xffd76e, 0xffffff, 0x7c6cff], speed: 4 });
    this._updateFameUI();
    this._updateMissionUI();
    this.ctx.ui.toast(`MISSION COMPLETE  +${def.fame} ★`);

    if (mid === 'echohunt') {
      // tonight the island does not sleep, legend or not. Finished after
      // tonight's dark hours are over, it is the coming night.
      const H = this.dayT * 24;
      const late = H >= this._darkEnd() && H < 12;
      this.flags.echoNight = late ? this.day : this._nightId();
      this._prewarmHorror();
      this._later(2.6, () => this.ctx.ui.toast(`...BLACK: ${late ? 'tomorrow night' : 'tonight'} they sing in the dark...`, 4200));
    }
    if (mid === 'grand') {
      // the title is progress: it holds even if the player quits before the
      // fanfare below has played (exit() drops pending timers)
      this.legend = true;
      this._prewarmHorror();
      this._updateFameUI();
      this._later(1.6, () => {
        this.ctx.ui.toast('★ VILLAGE LEGEND — the island sings your name! ★', 5000);
        this.player.setTint('gold');
        // his statue rises out of the plaza
        this._setStatue(true, true);
        const base = this.statue.group.position;
        this.bursts.spawn(new THREE.Vector3(base.x, PLAZA_Y + 0.3, base.z),
          { count: this._n(70), colors: [0xffd76e, 0xffc21a, 0xffffff], speed: 3, up: 3 });
        this.ctx.audio.sfx('win');
        this._later(5.4, () => this.ctx.ui.toast('Stay up after 22:00. They sing differently in the dark.', 6000));
      });
      return;
    }
    // missions this one opened up
    const opened = MISSION_ORDER.filter((k) => before.has(k) && stateOf(this.missions, k) === 'available');
    if (opened.length) {
      const k = opened[0];
      this._later(2.6, () => this.ctx.ui.toast(`NEW: ${MISSIONS[k].title} — talk to ${this.specOf(MISSIONS[k].giver)?.name}`, 3600));
    }
  }

  _failDelivery() {
    const m = this.missions.delivery;
    m.state = 'available';
    this.crystal.visible = false;
    if (this.activeMissionId === 'delivery') this.activeMissionId = null;
    this.ctx.ui.toast('Too late — the show started without DURPLE\'s melody. Ask SKY again tomorrow.', 4200);
    this._updateMissionUI();
  }

  _trackedMission() {
    return this.activeMissionId
      ?? MISSION_ORDER.find((k) => ['active', 'ready'].includes(this.missions[k].state)) ?? null;
  }

  _updateMissionUI() {
    const h = this._hud;
    const mid = this._trackedMission();
    if (!mid) { h.tracker.classList.add('hidden'); return; }
    const def = MISSIONS[mid], m = this.missions[mid];
    h.tracker.classList.remove('hidden');
    h.mtTitle.textContent = def.title;
    h.mtDesc.textContent = m.state === 'ready' ? `Return to ${this.specOf(def.giver)?.name}!` : def.remind;
    const win = windowLabel(def);
    h.mtProgress.textContent = def.progress(m) + (win && m.state !== 'ready' ? ` · ${win}` : '');
  }

  _updateFameUI() {
    const title = this.legend ? titleFor(this.fame, true)
      : this.missions.champion.state === 'done' ? 'CHAMPION' : titleFor(this.fame, false);
    this._hud.fame.innerHTML = `★ ${this.fame}<small class="fame-title"> · ${title}</small>`;
  }

  _updateCardsUI() {
    const n = this.cards.takenCount;
    this._hud.cards.classList.toggle('hidden', n === 0);
    this._hud.cards.textContent = `♪ ${n}/${this.cards.count}`;
  }

  // ---------------- journal ----------------

  _toggleJournal() { if (this._journalOpen) this._closeJournal(); else this._openJournal(); }

  _openJournal() {
    if (this.battle) return;
    this._closeDialogue();
    this._journalOpen = true;
    const M = this.missions;
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const tracked = this._trackedMission();
    const active = MISSION_ORDER.filter((k) => ['active', 'ready'].includes(M[k].state));
    const open = MISSION_ORDER.filter((k) => stateOf(M, k) === 'available');
    const done = MISSION_ORDER.filter((k) => M[k].state === 'done');
    const locked = MISSION_ORDER.filter((k) => stateOf(M, k) === 'locked').length;
    const row = (k, body, cls = '') => `<li class="${cls}" data-m="${k}"><b>${esc(MISSIONS[k].title)}</b><span>${body}</span></li>`;
    let html = '';
    if (active.length) {
      html += '<h3>ACTIVE <small>tap to track</small></h3><ul class="jr-list">';
      for (const k of active) {
        const def = MISSIONS[k], m = M[k];
        const w = windowLabel(def);
        const body = m.state === 'ready' ? `Return to ${esc(this.specOf(def.giver)?.name)}` : esc(def.progress(m)) + (w ? ` · ${w}` : '');
        html += row(k, body, `jr-active${k === tracked ? ' tracked' : ''}`);
      }
      html += '</ul>';
    }
    if (open.length) {
      html += '<h3>ASK AROUND</h3><ul class="jr-list">';
      for (const k of open) {
        const def = MISSIONS[k];
        const when = def.offer ? ` (${fmtHour(def.offer[0])}–${fmtHour(def.offer[1])})` : '';
        html += row(k, `Talk to ${esc(this.specOf(def.giver)?.name)}${when}`);
      }
      html += '</ul>';
    }
    if (locked) html += `<p class="jr-note">${locked} more mission${locked > 1 ? 's' : ''} unlock as the island gets to know you.</p>`;
    if (done.length) html += `<h3>DONE</h3><p class="jr-done">${done.map((k) => esc(MISSIONS[k].title)).join(' · ')}</p>`;
    const wins = Object.values(this.flags.wins).reduce((s, w) => s + w.n, 0);
    html += `<h3>THE ISLAND</h3><p class="jr-stats">Day ${this.day + 1} · ${fmtHour(this.dayT * 24)}`
      + ` · ${wins} battle${wins === 1 ? '' : 's'} won · Sound Cards ${this.cards.takenCount}/${this.cards.count}`
      + ` · ${this.flags.combos.length} stage mix${this.flags.combos.length === 1 ? '' : 'es'}</p>`;
    $('jr-sub').textContent = `★ ${this.fame}`;
    const body = $('jr-body');
    body.innerHTML = html;
    body.querySelectorAll('li.jr-active').forEach((li) => {
      li.tabIndex = 0;
      const track = () => { this.activeMissionId = li.dataset.m; this._updateMissionUI(); this._openJournal(); };
      li.onclick = track;
      li.onkeydown = (e) => { if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); track(); } };
    });
    this._resetArmed = false;
    $('jr-reset').textContent = 'RESET ISLAND';
    this._hud.journal.classList.remove('hidden');
  }

  _closeJournal() {
    this._journalOpen = false;
    this._hud?.journal.classList.add('hidden');
  }

  // Two presses: the first arms it for three seconds.
  _resetIsland() {
    const btn = $('jr-reset');
    if (!this._resetArmed) {
      this._resetArmed = true;
      btn.textContent = 'TAP AGAIN TO WIPE ALL PROGRESS';
      clearTimeout(this._resetT);
      this._resetT = setTimeout(() => { this._resetArmed = false; btn.textContent = 'RESET ISLAND'; }, 3000);
      return;
    }
    clearTimeout(this._resetT);
    this._resetArmed = false;
    if (this.battle) this._abortBattle(true);
    this._endShow('reset');
    this._resetProgress();
    this.activeMissionId = null;
    this._echoPulse = 0;
    this.darkNight = false;
    this._showHorror = false;
    this._applyHorrorLook(false, { quiet: true });
    this._syncPhase(true);
    this._applyProgress();
    this.restart();
    this._closeJournal();
    this.ctx.ui.toast('A brand-new island. Welcome, JASON.');
  }

  // ---------------- the show (called by StageShow) ----------------

  specOf(id) { return this.specById[id] ?? null; }
  portraitOf(id) { return this._spriteFiles?.[id]?.idle ?? this.ctx.ui.portraits?.get(id) ?? ''; }

  /** Who is at the show right now and could be called up. */
  showCandidates() {
    const out = [];
    for (const npc of this.npcs) {
      if (!npc.present) continue;
      const p = npc.rig.group.position;
      if (Math.hypot(p.x - STAGE_X, p.z - STAGE_Z) < 26) out.push(npc.spec.id);
    }
    return out;
  }

  onShowJoined(grand) {
    // an echo's phase Ⅱ ends here: the show plays on the island's own grid
    this._echoPulse = 0;
    this._syncPhase();
    this.ctx.ui.toast(grand
      ? 'THE GRAND CONCERT — everyone is coming up!'
      : 'YOU JOINED THE SHOW — tap a slot to call someone else up', 3200);
    this.ctx.audio.sfx('pickup');
  }

  onEncoreEvening() {
    const m = this.missions.encore;
    if (m.state !== 'active' || this.flags.encoreDay === this.day) return;
    this.flags.encoreDay = this.day;
    m.count++;
    this._updateMissionUI();
    if (m.count >= MISSIONS.encore.need) this._completeMission('encore');
    else this.ctx.ui.toast(`ENCORE — evening ${m.count}/${MISSIONS.encore.need}`);
  }

  onGrandFinale() {
    const top = new THREE.Vector3(STAGE_X, STAGE_TOP + 2.5, STAGE_Z);
    for (let k = 0; k < 4; k++) {
      this._later(k * 0.35, () => this.bursts.spawn(top.clone().add(new THREE.Vector3(rand(-4, 4), rand(0, 3), rand(-2, 2))),
        { count: this._n(90), colors: [0xffd76e, 0xff4d6d, 0x4dd8ff, 0xffffff], speed: 7, up: 5 }));
    }
    this._sprunkT = 10;
    this.ctx.engine.pulse(0.8, 0.3);
    this.ctx.ui.toast('THE WHOLE ISLAND PLAYS AS ONE!', 3600);
    if (this.missions.grand.state === 'active') this._completeMission('grand');
  }

  onSecretCombo() {
    this.ctx.ui.toast('★ SECRET COMBO — SPRUNK! ★', 3500);
    this._sprunkT = 8;
    this.bursts.spawn(new THREE.Vector3(STAGE_X, STAGE_TOP + 2, STAGE_Z),
      { count: this._n(100), colors: [0xff4d6d, 0xffd76e, 0x4dd8ff, 0x7c6cff], speed: 6, up: 4 });
    if (!this.flags.secret) {
      this.flags.secret = true;
      this.fame += 5;
      this._updateFameUI();
      this._later(1.2, () => this.ctx.ui.toast('+5 ★ — the Studio\'s secret, live on the island'));
    }
  }

  /** A new four-way mix on stage: +2 fame the first time. Returns true when it paid. */
  rewardMix(key) {
    if (this.flags.combos.includes(key)) return false;
    this.flags.combos.push(key);
    if (this.flags.combos.length > 300) this.flags.combos.shift();
    this.fame += 2;
    this._updateFameUI();
    this.ctx.ui.toast('NEW MIX  +2 ★');
    return true;
  }

  // ---------------- horror: the dark show and BLACK on stage ----------------

  get horror() { return this.darkNight || this._showHorror; }

  /**
   * End a show JASON joined without the fanfare (mode exit, RESTART, reset):
   * phase Ⅰ first, so the island's ambience restarts on its own loops, and
   * no "BLACK left the stage" toast on the way out.
   */
  _endShow(reason) {
    const was = this.horror;
    this._showHorror = false;
    this._syncPhase(true);
    this.show.leave(reason);
    if (was && !this.horror) this._applyHorrorLook(false, { quiet: true });
  }

  /** The show's BLACK rule (StageShow calls it). */
  setShowHorror(on) {
    if (this._showHorror === on) return;
    const was = this.horror;
    this._showHorror = on;
    if (this.horror !== was) this._applyHorrorLook(this.horror, { reason: 'show' });
    this._syncPhase();
  }

  /**
   * The dark show.
   *
   * Village Legend does not end the game — it changes what night is. Normally
   * the villagers walk home at 22:00 and vanish indoors until dawn. Once you
   * are Legend (or on the night THE ECHO HUNT ends) they stay out, gather on
   * the stage, and the whole island drops into phase Ⅲ: the audio engine's
   * phase (slower, darker, a drone underneath), the cast in the original
   * horror costumes, and a corrupted grade — chromatic split, grain, drained
   * colour.
   */
  _setDarkNight(on) {
    if (this.darkNight === on) return;
    const was = this.horror;
    this.darkNight = on;
    if (this.horror !== was) this._applyHorrorLook(this.horror, { reason: 'night' });
    this._syncPhase();
  }

  // One owner for the audio phase: horror Ⅲ, an echo's Ⅱ, or Ⅰ.
  _syncPhase(quiet = false) {
    const want = this.horror ? 3 : this._echoPulse > 0 ? 2 : 1;
    if (want === this._phase) return;
    const prev = this._phase;
    this._phase = want;
    this.ctx.audio.setPhase(want);
    if (!quiet) this.ctx.audio.sfx(want > prev ? 'phasedown' : 'phaseup');
  }

  _applyHorrorLook(on, { reason = 'night', quiet = false } = {}) {
    const { engine, ui } = this.ctx;
    if (!quiet) {
      // blackout dip while the island re-shapes itself — same beat as the mixer's
      this._blackout?.cancel();
      this._blackout = engine.addTween((t) => {
        engine.grade.uniforms.uLift.value = -0.8 * Math.sin(Math.PI * Math.min(1, t));
      }, 1.2, { onDone: () => { engine.grade.uniforms.uLift.value = 0; this._blackout = null; } });
    }
    for (const npc of this.npcs ?? []) this._lookNpc(npc);
    // JASON stays himself. The village corrupts around the legend, not with them.
    this.player?.setTint?.(this.legend ? 'gold' : 'normal');
    if (quiet) return;
    if (reason === 'show') {
      ui.toast(on ? 'BLACK HAS TAKEN THE STAGE — HORROR MODE' : 'BLACK left the stage. The show breathes again.', 3200);
    } else {
      ui.toast(on ? '☾ THE DARK SHOW — the village will not sleep tonight' : '☀ Dawn. The island exhales.', 4200);
    }
  }

  _lookNpc(npc) {
    const on = this.horror;
    npc.rig.setTint?.(on ? 'corrupt' : null);
    npc.rig.setPhaseLook?.(on ? 3 : 1);
  }

  /** The hour the dark show ends: 02:24 as it always has, 05:30 (the villagers' dawn) under ?sound=next. */
  _darkEnd() { return this.ctx.audio.soundNext ? HOURS.wake : DARK_END_DEFAULT; }

  /** The night a moment belongs to: 22:00 on day N through 05:30 on day N+1 is night N. */
  _nightId() { return this.dayT >= 0.5 ? this.day : this.day - 1; }

  // ---------------- beat battles ----------------

  _startBattle(npc, { tier = BATTLERS[npc.spec.id] ?? 1, missionId = null } = {}) {
    if (this.battle || this.show.joined || this.show.loading) return;
    const T = TIERS[tier] ?? TIERS[1];
    if (!missionId && this.fame < T.gate) {
      this.ctx.ui.toast(`${npc.spec.name} only battles stars — ${T.gate} ★ needed`, 3000);
      return;
    }
    const { audio } = this.ctx;
    const id = npc.spec.id;
    const att = (this.flags.attempts[id] = (this.flags.attempts[id] ?? 0) + 1);
    // the battle's clock is the ambience's: make sure it runs
    if (!this.amb) this.restartAmbience();
    else if (!this.amb.thump) this._retryAmbience();
    // audio.playLoopRaw() returns null when the sample has not decoded yet, so
    // every one of these handles is genuinely optional
    this.amb?.thump?.setGain(0.55);
    this.amb?.boom?.setGain(0.5);
    this.amb?.chime?.setGain(0.3);
    const fight = new BeatBattle({
      audio, name: npc.spec.name, tier, seed: hashStr(id) + att * 1000 + tier * 7, calib: this.flags.calib,
      onEnd: (r) => this._onBattleEnd(r),
      onQuit: () => this._abortBattle(),
    });
    this.battle = { fight, npc, missionId, tier };
    npc.paused = true;
    this._hideBubble();
    this._hideCardPop();
    fight.open();
    this._showTouch(false);
    this._hud.root.classList.add('battling');
    // face-off: JASON turns to the opponent; the camera settles over his
    // shoulder, turned enough that JASON does not hide the rival
    const p = this.player.group.position, q = npc.rig.group.position;
    const yaw = Math.atan2(q.x - p.x, q.z - p.z);
    this.player.group.rotation.y = yaw;
    this.camYaw = yaw + Math.PI + 0.5;
    this.camPitch = 0.3;
    this._lastOrbit = this.ctx.engine.time;
  }

  _restoreBattleMix() {
    this.amb?.thump?.setGain(0.0001);
    this.amb?.boom?.setGain(0.0001);
    this.amb?.chime?.setGain(0.05);
    this._ambT = 1;
  }

  /** Leave a battle without a result (GIVE UP, exit, restart). */
  _abortBattle(silent = false) {
    const b = this.battle;
    if (!b) return;
    this.battle = null;
    b.fight.abort();
    b.npc.paused = false;
    this._hud.root.classList.remove('battling');
    if (silent) return;
    this._restoreBattleMix();
    this._showTouch(true);
    this.ctx.ui.toast(`Battle abandoned — talk to ${b.npc.spec.name} for a rematch`);
  }

  _onBattleEnd(res) {
    const b = this.battle;
    if (!b) return;
    this.battle = null;
    b.npc.paused = false;
    this._hud.root.classList.remove('battling');
    this._restoreBattleMix();
    this._showTouch(true);
    this.flags.calib = res.calib;
    if (!res.win) return;
    const id = b.npc.spec.id, name = b.npc.spec.name;
    const w = (this.flags.wins[id] ??= { day: -1, n: 0 });
    w.n++;
    const H = this.dayT * 24;
    if (b.missionId && this.missions[b.missionId].state === 'active') {
      if (inWindow(MISSIONS[b.missionId], H)) this._completeMission(b.missionId);
      else this.ctx.ui.toast(`Won — but the hour has passed. ${name} wants a rematch at the right time!`, 3600);
    } else if (w.day !== this.day) {
      w.day = this.day;
      const gain = TIERS[b.tier]?.fame ?? 3;
      this.fame += gain;
      this.ctx.ui.toast(`You beat ${name}!  +${gain} ★`);
    } else {
      this.ctx.ui.toast(`You beat ${name} again! (fame once a day per rival)`);
    }
    // two wins in one in-game day: the daily double
    if (this.flags.daily.day !== this.day) this.flags.daily = { day: this.day, n: 0 };
    if (++this.flags.daily.n === 2) {
      this.fame += 5;
      this._later(2.4, () => this.ctx.ui.toast('DAILY DOUBLE — two wins today  +5 ★'));
    }
    this._updateFameUI();
  }

  // ---------------- lore ----------------

  _pickCard(id) {
    const spec = this.specOf(id);
    if (!this.flags.cards.includes(id)) this.flags.cards.push(id);
    const n = this.cards.takenCount;
    this.ctx.audio.sfx('pickup');
    this.oneShots.play(id, { kind: 'normal', dur: 2 });
    const pos = this.player.group.position.clone().add(new THREE.Vector3(0, 1.6, 0));
    this.bursts.spawn(pos, { count: this._n(36), colors: [0xffffff, 0xffd76e], speed: 3 });
    $('cp-portrait').src = this.portraitOf(id);
    $('cp-title').textContent = `SOUND CARD ${n}/${this.cards.count}`;
    $('cp-name').textContent = spec?.name ?? id;
    $('cp-text').textContent = spec?.agenda ?? '';
    this._hud.cardPop.classList.remove('hidden');
    this._cardPopT = 4.5;
    this._updateCardsUI();
    if (n >= this.cards.count && !this._headphoneGlow) {
      this._headphoneGlow = true;
      this._later(1.5, () => this.ctx.ui.toast('ALL 20 SOUND CARDS — JASON\'s headphones hum with the whole island', 4200));
    }
  }

  _hideCardPop() {
    this._cardPopT = 0;
    this._hud?.cardPop.classList.add('hidden');
  }

  _pickEcho(i) {
    const m = this.missions.echohunt;
    this.flags.echoes[i] = true;
    m.count++;
    // one bar of BLACK's original horror loop (140 BPM), where the echo lay
    this.oneShots.play('echo', { kind: 'horror', dur: 240 / 140, gain: 0.85 });
    this.bursts.spawn(this.echoOrbs.orbs[i].group.position.clone().add(new THREE.Vector3(0, 1, 0)),
      { count: this._n(40), colors: [0xffffff, 0x9fb4ff, 0x111111], speed: 3 });
    // the island slips into phase Ⅱ for twenty seconds
    if (!this.horror) { this._echoPulse = 20; this._syncPhase(); }
    this._updateMissionUI();
    if (m.count === 3) {
      // BLACK, right behind you
      const p = this.player.group.position, rot = this.player.group.rotation.y;
      const bx = p.x - Math.sin(rot) * 2.6, bz = p.z - Math.cos(rot) * 2.6;
      this._blackVisit = { x: bx, z: bz, t: 3.5 };
      this.ctx.ui.toast('...you hear it too...', 3200);
    } else if (m.count < MISSIONS.echohunt.need) {
      this.ctx.ui.toast(`Echo ${m.count}/${MISSIONS.echohunt.need}`);
    }
    if (m.count >= MISSIONS.echohunt.need) this._completeMission('echohunt');
  }

  // ---------------- timers (frozen with the mode while paused) ----------------

  _later(sec, fn) { this._timers.push({ t: sec, fn }); }

  _runTimers(dt) {
    const list = this._timers;
    if (!list.length) return;
    // in place, no per-frame arrays; a timer a callback adds waits for the next frame
    let due = null, j = 0;
    for (let i = 0; i < list.length; i++) {
      const tm = list[i];
      tm.t -= dt;
      if (tm.t <= 0) (due ??= []).push(tm.fn);
      else list[j++] = tm;
    }
    list.length = j;
    if (due) for (const fn of due) { try { fn(); } catch (e) { console.warn(e); } }
  }

  /** Particle counts follow the quality tier. */
  _n(count) { return Math.max(4, Math.round(count * (this.ctx.engine.tier?.particles ?? 1))); }

  // ---------------- per-frame update ----------------

  update(dt) {
    if (!this._built) return;
    const { engine, audio } = this.ctx;
    const t = engine.time;

    // ----- day cycle (a new day at midnight) -----
    const prevT = this.dayT;
    this.dayT = (this.dayT + dt / DAY_LENGTH) % 1;
    if (this.dayT < prevT) this.day++;
    const dayT = this.dayT;
    const H = dayT * 24;
    this.show.setDay(this.day);
    const elev = Math.sin(((dayT - 0.25) / 0.5) * Math.PI);   // >0 during day
    const dayMix = clamp(elev * 2.4, 0, 1);
    const dusk = clamp(1 - Math.abs(elev) * 3.2, 0, 1);
    const night = 1 - dayMix;
    const p = this.player.group.position;
    this._updateEnvironment(dt, t, dayT, dayMix, dusk, night);

    // clock UI — the string changes every in-game minute, not every frame
    const clockStr = `${dayMix > 0.25 ? '☀' : '☾'} ${fmtHour(H)}`;
    if (clockStr !== this._clockStr) { this._clockStr = clockStr; this._hud.clock.textContent = clockStr; }

    // ----- the show and the dark show -----
    const showTime = StageShow.isShowTime(H);
    // 22:00 ends an evening show; the Grand Concert (50 s) plays past curfew
    if ((this.show.joined || this.show.loading) && !showTime && !this.show.grand) this.show.leave('late');
    if ((this.show.joined || this.show.loading)
      && Math.hypot(p.x - STAGE_X, p.z - STAGE_Z) > SHOW_LEAVE_R) this.show.leave('walk');
    const darkAllowed = this.legend || this.flags.echoNight === this._nightId();
    // The dark show's phase-Ⅲ sound keeps its original hours by default
    // (22:00 to 02:24); ?sound=next runs it the whole villagers' night, to 05:30.
    const darkHour = H >= HOURS.night || H < this._darkEnd();
    // A beat battle freezes the dark show where it is: flipping it mid-battle
    // changed the tempo under the player and faked a dawn at 23:00.
    if (!this.battle) this._setDarkNight(darkAllowed && darkHour && !this.show.joined && !this.show.loading);
    if (this._echoPulse > 0) {
      this._echoPulse -= dt;
      if (this._echoPulse <= 0) { this._echoPulse = 0; this._syncPhase(); }
    }
    // SKY's deadline for the melody
    if (this.missions.delivery.state === 'active'
      && (this.day !== this.flags.deliveryDay || H >= MISSIONS.delivery.deadline)) this._failDelivery();

    // ----- stage show lights (evening, and straight through a dark night) -----
    const evening = showTime || this.horror;
    const energy = audio.getEnergy();
    const beat = audio.beatPos;
    this._sprunkT = Math.max(0, (this._sprunkT ?? 0) - dt);
    for (let i = 0; i < this.stageCones.length; i++) {
      const cone = this.stageCones[i];
      const spot = this.stageLamps[i];
      cone.material.uniforms.uTime.value = t;
      cone.material.uniforms.uOpacity.value = evening ? 0.1 + energy.bass * 0.22 : 0.02;
      // the lamp sweeps; the beam follows the light it draws
      spot.target.position.x = spot.userData.aimX + Math.sin(t * 0.7 + i * 2.1) * 2.4;
      aimLightCone(cone, spot.position, spot.target.position, { radius: 2.2 });
      spot.intensity = evening ? SPOT_BASE + energy.bass * SPOT_BASS : 0;
      // Stage light bleeds toward blood red as the corruption takes hold.
      // Lerp from each lamp's OWN colour, not from white — the rig ships with
      // tinted spots (#ff4d6d and friends) and assuming white erased them.
      spot.userData.baseColor ??= spot.color.clone();
      if (this._sprunkT > 0) spot.color.setHSL((t * 0.35 + i / 3) % 1, 0.9, 0.55);   // the secret four: rainbow
      else spot.color.copy(spot.userData.baseColor).lerp(DARK_SPOT, this._darkMix);
    }
    this.stageRing.material.emissiveIntensity = 0.9 + energy.bass * 1.8;   // was 1.2 + 4×bass: a pink bloom wash over the band
    // the plaza's inlay rings glow on the bass after dusk
    this.gfxU.uInlay.value = night * (0.35 + energy.bass * (evening ? 1.6 : 0.4));

    this._updateGrade(dt, beat);

    // ----- ambience gains (throttled) -----
    // The ambience keeps its original evening window by default; ?sound=next
    // follows the new show hours.
    const ambEvening = audio.soundNext ? evening : ((dayT > 0.7 && dayT < 0.95) || this.horror);
    // a loop that had not rendered yet when the island opened (playLoopRaw
    // hands back null) is retried: the battles run on the ambience's clock
    if (this.amb && !(this.amb.chime && this.amb.thump && this.amb.boom) && !this.show.joined && !this.battle
      && (this._ambRetry = (this._ambRetry ?? 0) - dt) <= 0) {
      this._ambRetry = 2;
      this._retryAmbience();
    }
    this._ambT += dt;
    if (this.amb && this._ambT > 0.2 && !this.battle && !this.show.joined) {
      this._ambT = 0;
      const distStage = p.distanceTo(this.stagePos);
      const att = Math.pow(clamp(1 - distStage / 80, 0, 1), 2);
      this.amb.thump?.setGain(ambEvening ? 0.5 * att : 0.0001);
      this.amb.boom?.setGain(ambEvening ? 0.4 * att : 0.0001);
      this.amb.chime?.setGain(ambEvening ? 0.35 * att : 0.04 + att * 0.06);
    }
    if (evening && energy.bass > 0.45) engine.pulse(energy.bass * 0.15);

    // ----- player -----
    const pin = this._padInput();
    this._updatePlayer(dt, t, pin, { showTime, beat, energy });
    this._updateCamera(dt, t, pin);
    this.grass.update(p.x, p.y, p.z, -Math.sin(this.camYaw), -Math.cos(this.camYaw));

    // ----- NPCs -----
    const cam = this.camera.position;
    for (const npc of this.npcs) this._updateNpc(npc, dt, H, beat, energy.level, cam);
    this._updateBlackEyes(H, t);

    // ----- interact prompt (DOM only when it changes) -----
    this._updatePrompt(H);

    // ----- pickups -----
    this._updatePickups(dt, t, night > 0.5 || isNightHour(H));

    // ----- battle, show, marker, bubbles, timers -----
    this.battle?.fight.update(dt);
    this.show.update(dt);
    this._updateMarker(t);
    this._updateBubble(dt);
    if (this._cardPopT > 0 && (this._cardPopT -= dt) <= 0) this._hideCardPop();
    this._runTimers(dt);
    this.bursts.update(dt);
  }

  /** Sun, sky, water, fog, window/lamp glow, fireflies for this moment of the day. */
  _updateEnvironment(dt, t, dayT, dayMix, dusk, night) {
    const U = this.gfxU;
    const theta = ((dayT - 0.25) / 0.5) * Math.PI;
    // the true sun (the sky draws it, and the moon opposite it)
    this.sunDir.set(Math.cos(theta), Math.sin(theta), 0.35).normalize();
    this.moonDir.copy(this.sunDir).negate();
    const up = this.sunDir.y;
    const sunK = sstep(-0.02, 0.14, up);          // the sun's light; 0 once it has set
    const gold = 1 - sstep(0.06, 0.42, up);       // low sun: golden hour
    const moonK = sstep(0.02, 0.22, -up);
    const tw = sstep(-0.25, 0.1, up);             // night 0 → twilight → day 1
    const skyDay = sstep(-0.2, 0.2, up);
    U.uTime.value = t;
    U.uSkyDay.value = skyDay;
    U.uDusk.value = dusk;

    // One key light: the sun by day, the moon by night, swapped where both
    // are dark. Its shadow box sits ahead of the camera and snaps to whole
    // shadow texels in light space, so shadow edges hold still as JASON walks.
    const key = this.sun;
    if (up > -0.02) {
      _key.copy(this.sunDir);
      _key.y = Math.max(_key.y, 0.1);
      key.color.copy(SUN_NOON).lerp(SUN_GOLD, gold);
      key.intensity = 3.0 * sunK * (1 - 0.2 * gold);
    } else {
      _key.copy(this.moonDir);
      _key.y = Math.max(_key.y, 0.35);
      key.color.copy(MOON_COL);
      key.intensity = 0.6 * moonK;
    }
    _key.normalize();
    U.uKeyDir.value.copy(_key);
    U.uKeyCol.value.copy(key.color).multiplyScalar(key.intensity);
    U.uSunView.value.copy(_key).transformDirection(this.camera.matrixWorldInverse);
    const p = this.player.group.position;
    const fx = -Math.sin(this.camYaw), fz = -Math.cos(this.camYaw);
    const half = this._shadowHalf ?? 42;
    _focus.set(p.x + fx * half * 0.45, p.y, p.z + fz * half * 0.45);
    _right.crossVectors(_UP, _key).normalize();
    _upL.crossVectors(_key, _right);
    const texel = (2 * half) / (key.shadow.mapSize.x || 2048);
    const su = _focus.dot(_right), sv = _focus.dot(_upL);
    _focus.addScaledVector(_right, Math.round(su / texel) * texel - su)
      .addScaledVector(_upL, Math.round(sv / texel) * texel - sv);
    key.target.position.copy(_focus);
    key.position.copy(_focus).addScaledVector(_key, 120);

    // ambience: sky-blue by day, a warm wash at dusk, moonlit blue at night
    this.hemi.color.copy(HEMI_NIGHT).lerp(HEMI_DAY, tw).lerp(HEMI_DUSK, dusk * 0.35);
    this.hemi.groundColor.copy(GROUND_NIGHT).lerp(GROUND_DAY, tw);
    this.hemi.intensity = lerp(0.9, 0.55, tw);
    const env = up > 0.2 ? this.envs.day
      : up > -0.12 ? (this.envs.dusk ?? (up > 0.02 ? this.envs.day : this.envs.night))
        : this.envs.night;
    if (this.scene.environment !== env) this.scene.environment = env;
    this.scene.environmentIntensity = lerp(0.3, 0.5, tw);

    // the fog is the sky's own horizon toward the camera, so the far hills
    // melt into it; the water reflects the same sky
    skyAt(U.uFog.value, fx, 0.02, fz, this.sunDir, skyDay, dusk);
    this.scene.fog.color.copy(U.uFog.value);
    this.scene.fog.density = U.uFogD.value = lerp(0.0075, 0.0042, tw);
    skyAt(U.uHor.value, fx, 0, fz, this.sunDir, skyDay, dusk);
    skyAt(U.uZen.value, 0, 1, 0, this.sunDir, skyDay, dusk);
    U.uLight.value = lerp(0.12, 1, tw);

    // villager cutouts catch the light of the hour on their rims
    if ((this._rimT = (this._rimT ?? 0) - dt) <= 0) {
      this._rimT = 0.5;
      _rim.copy(RIM_NIGHT).lerp(RIM_DAY, tw).lerp(RIM_GOLD, gold * sunK);
      const k = 0.35 + gold * sunK * 0.2 + (1 - tw) * 0.15;
      for (const npc of this.npcs) npc.rig.setRim?.(_rim, k);
    }

    this.windowMat.emissiveIntensity = night * 2.2;
    this.lampMat.emissiveIntensity = night * 2.6;
    this.lanternMat.emissiveIntensity = night * 3.2;
    for (const l of this.lampLights) l.intensity = night * 40;
    // the field costs nothing while it is invisible (noon)
    const ff = night * 0.5;
    this.fireflies.points.visible = ff > 0.01;
    if (this.fireflies.points.visible) {
      this.fireflies.points.material.opacity = ff;
      this.fireflies.update(dt);
    }
    // the rowboat rocks at its mooring; the statue glows after dark
    this.boat.position.y = WATER_Y + 0.12 + Math.sin(t * 1.3) * 0.06;
    this.boat.rotation.z = Math.sin(t * 0.9) * 0.04;
    this.boat.rotation.x = Math.sin(t * 1.1 + 1) * 0.025;
    this.statue.update(dt, t, night);
    // the hero accent; all twenty Sound Cards make the headphones hum on the beat
    // At 1.5 (and 2.5 before that) a light half a metre over his head bloomed
    // it white under the stage spots; 0.7 from 3 m up reads as a warm key.
    let glow = 0.3 + night * 0.4;
    if (this._headphoneGlow) glow += 0.6 * Math.pow(1 - (this.ctx.audio.beatPos % 1), 3);
    this.playerGlow.intensity = glow;
  }

  // ----- corruption grade -----
  // Eased rather than switched: the island slides into it over ~2.5 s, which
  // also stops the chromatic split from popping on the frame the clock ticks.
  // Saturation goes through the engine's base (it re-adds its own beat boost
  // every frame), grain on top of the quality tier's own.
  _updateGrade(dt, beat) {
    const { engine } = this.ctx;
    this._darkMix += ((this.horror ? 1 : 0) - this._darkMix) * Math.min(1, dt * 0.4);
    this._echoMix += ((this._echoPulse > 0 ? 1 : 0) - this._echoMix) * Math.min(1, dt * 0.8);
    const g = engine.grade.uniforms;
    const grain = engine.tier?.grain ?? 0.05;
    if (this._darkMix > 0.002 || this._echoMix > 0.002) {
      const d = this._darkMix, e = this._echoMix * (1 - d);
      // Glitch bursts on the beat, not a constant shimmer — a steady RGB split
      // reads as a broken screen; one that stabs on the kick reads as dread.
      const stab = Math.pow(1 - (beat % 1), 6) * d;
      g.uCA.value = 0.0007 + d * 0.0022 + stab * 0.006 + e * 0.001;
      g.uGrain.value = grain + d * 0.09 + e * 0.02;
      engine.setSaturationBase(1.1 - d * 0.55 - e * 0.2);
      g.uContrast.value = 1.05 + d * 0.22 + e * 0.05;
      g.uVignette.value = 0.85 + d * 0.55 + e * 0.2;
      this._gradeDirty = true;
    } else if (this._gradeDirty) {
      // eased all the way out: snap to the world's own look exactly
      this._gradeDirty = false;
      this._darkMix = this._echoMix = 0;
      g.uCA.value = 0.0007;
      g.uGrain.value = grain;
      engine.setSaturationBase(1.1);
      g.uContrast.value = 1.05;
      g.uVignette.value = 0.85;
    }
  }

  _canStand(x, z, feetY) {
    if (x * x + z * z > PLAY_RADIUS * PLAY_RADIUS) return false;
    const g = this.col.groundAt(x, z);
    return g >= WATER_Y - WADE_DEPTH && g <= feetY + STEP_UP;
  }

  /** A villager's step that would take them below ankle depth, and deeper than where they stand (g0). */
  _npcTooDeep(x, z, g0) {
    const g = this.col.groundAt(x, z);
    return g < WATER_Y - NPC_WADE && g < g0;
  }

  _updatePlayer(dt, t, pin, { showTime, beat, energy }) {
    const p = this.player.group.position;
    const locked = !!this.dialogueNpc || !!this.battle || this._journalOpen;
    let mx = 0, mz = 0, analog = false;
    if (!locked) {
      if (this.keys.KeyW || this.keys.ArrowUp) mz -= 1;
      if (this.keys.KeyS || this.keys.ArrowDown) mz += 1;
      if (this.keys.KeyA || this.keys.ArrowLeft) mx -= 1;
      if (this.keys.KeyD || this.keys.ArrowRight) mx += 1;
      if (this.joy?.active) { mx += this.joy.x; mz += this.joy.y; analog = true; }
      if (pin.mx || pin.mz) { mx += pin.mx; mz += pin.mz; analog = true; }
    }
    const mag = Math.min(1, Math.hypot(mx, mz));
    const moving = mag > 0.12;
    const ground = this.col.groundAt(p.x, p.z);
    const wading = this.grounded && ground < WATER_Y + 0.3;
    // SHIFT runs; a stick pushed all the way runs. The keys alone always
    // read full tilt, so they walk (they used to run at every press).
    const run = this.keys.ShiftLeft || this.keys.ShiftRight || (analog && mag > 0.94);
    const speed = (run ? 10.5 : 6.2) * (moving ? mag : 0) * (wading ? 0.55 : 1);
    if (moving) {
      const ang = Math.atan2(mx, mz) + this.camYaw;
      const dirX = Math.sin(ang), dirZ = Math.cos(ang);
      const nx = p.x + dirX * speed * dt, nz = p.z + dirZ * speed * dt;
      // where he stood before this step: the one place known to be outside every solid
      const px0 = p.x, pz0 = p.z;
      // the sea, a ledge too tall to step up: slide along it on one axis
      if (this._canStand(nx, nz, p.y)) { p.x = nx; p.z = nz; }
      else if (this._canStand(nx, p.z, p.y)) p.x = nx;
      else if (this._canStand(p.x, nz, p.y)) p.z = nz;
      // a solid pushed him somewhere he cannot stand (water, a ledge): undo the step
      if (this.col.resolve(p, PLAYER_R) && !this._canStand(p.x, p.z, p.y)) { p.x = px0; p.z = pz0; }
      let dr = Math.atan2(dirX, dirZ) - this.player.group.rotation.y;
      dr = wrapAngle(dr);
      this.player.group.rotation.y += dr * clamp(dt * 10, 0, 1);
      if (wading) {
        this._splashT = (this._splashT ?? 0) - dt;
        if (this._splashT <= 0) {
          this._splashT = 0.3;
          this.bursts.spawn(new THREE.Vector3(p.x, WATER_Y + 0.1, p.z),
            { count: this._n(10), colors: [0xffffff, 0xcfe8ff], speed: 1.6, up: 1.2, life: 0.6, size: 0.08, gravity: -9 });
        }
      }
    }
    // jump
    if ((this.keys.Space || this._touchJump || pin.jump) && this.grounded && !locked) {
      this.playerVelY = 7.5;
      this.grounded = false;
    }
    this._touchJump = false;
    const groundY = this.col.groundAt(p.x, p.z);
    if (!this.grounded) {
      this.playerVelY -= 22 * dt;
      p.y += this.playerVelY * dt;
      if (p.y <= groundY) {
        p.y = groundY;
        this.grounded = true;
        this.player.land?.(this.playerVelY);
        this.playerVelY = 0;
      }
    } else if (groundY < p.y - 0.6) {
      this.grounded = false;          // walked off a ledge (the stage edge): fall
      this.playerVelY = 0;
    } else {
      p.y = damp(p.y, groundY, 14, dt);
    }
    const fight = this.battle?.fight;
    const nearStage = p.distanceTo(this.stagePos) < 14;
    this.player.update(dt, {
      anim: !this.grounded ? 'air'
        : moving ? 'walk'
        : fight ? 'dance'
        : this.show.joined || (showTime && nearStage && !locked) ? 'dance'
        : this.dialogueNpc ? 'talk' : 'idle',
      speed: moving ? speed : 0,
      velY: this.playerVelY,
      beat, energy: energy.level,
      level: fight ? fight.playerLevel : undefined,
    });
    this.crystal.rotation.y += dt * 2.5;
    this.crystal.position.y = 2.7 + Math.sin(t * 2.4) * 0.12;
    this._moving = moving;
  }

  _updateCamera(dt, t, pin) {
    const p = this.player.group.position;
    if (pin.cx || pin.cy) {
      this.camYaw -= pin.cx * 2.4 * dt;
      this.camPitch = clamp(this.camPitch + pin.cy * 1.6 * dt, 0.05, 1.25);
      this._lastOrbit = t;
    }
    // On a phone (or a pad) the camera swings in behind JASON as he walks
    // mostly forward; sideways input keeps it still, or it would circle.
    const stick = this.joy?.active ? this.joy.x : (pin.mx || pin.mz ? pin.mx : null);
    if (this._moving && stick !== null && Math.abs(stick) < 0.35 && t - this._lastOrbit > 1.5 && !this.battle) {
      const target = this.player.group.rotation.y + Math.PI;
      const diff = wrapAngle(target - this.camYaw);
      this.camYaw += clamp(diff * (1 - Math.exp(-1.6 * dt)), -1.4 * dt, 1.4 * dt);
    }
    const cy = Math.sin(this.camPitch), ch = Math.cos(this.camPitch);
    // The Grand Concert fills the stage with twenty: from the usual 7.5 m the
    // front row fills the screen, so the camera backs off to take in the band.
    const want = this.show.grand ? Math.max(this.camDist, 13) : this.camDist;
    // pull in in front of a wall or a roof between JASON and the camera
    let dist = want;
    for (let k = 1; k <= 6; k++) {
      const f = (k / 6) * want;
      if (this.col.blocksView(p.x + Math.sin(this.camYaw) * ch * f, p.y + 1.2 + cy * f, p.z + Math.cos(this.camYaw) * ch * f)) {
        dist = Math.max(1.6, f - want / 6);
        break;
      }
    }
    this._camDistNow = damp(this._camDistNow ?? dist, dist, dist < (this._camDistNow ?? dist) ? 30 : 4, dt);
    const cd = this._camDistNow;
    _camT.set(
      p.x + Math.sin(this.camYaw) * ch * cd,
      p.y + 1.2 + cy * cd,
      p.z + Math.cos(this.camYaw) * ch * cd);
    // keep the camera above the ground and out of the water
    _camT.y = Math.max(_camT.y, this.col.groundAt(_camT.x, _camT.z) + 0.6, WATER_Y + 0.6);
    this.camera.position.x = damp(this.camera.position.x, _camT.x, 10, dt);
    this.camera.position.y = damp(this.camera.position.y, _camT.y, 10, dt);
    this.camera.position.z = damp(this.camera.position.z, _camT.z, 10, dt);
    // In a battle the camera aims lower, which lifts JASON and his rival
    // into the top half of the frame, clear of the battle panel (on a
    // landscape phone the panel covers the whole middle of the screen).
    const lookUp = this.battle ? (innerHeight < 500 ? -0.5 : 0.3) : 1.7;
    this._lookY = damp(this._lookY ?? lookUp, lookUp, 4, dt);
    this.camera.lookAt(p.x, p.y + this._lookY, p.z);
  }

  _updatePrompt(H) {
    // key: 'grand', 'join', the villager in reach, or null. The text is built
    // only when it changes, not every frame.
    let key = null;
    if (!this.dialogueNpc && !this.battle && !this._journalOpen && !this.show.joined && !this.show.loading) {
      if (this._canJoinShow()) key = this.missions.grand.state === 'active' ? 'grand' : 'join';
      else key = this._nearestNpc() ?? null;
    }
    if (key === this._promptKey) return;
    this._promptKey = key;
    const el = this._hud.prompt;
    if (!key) { el.classList.add('hidden'); return; }
    const verb = IS_TOUCH ? 'Tap' : 'Press';
    el.innerHTML = key === 'grand' ? `${verb} <b>E</b> to start the GRAND CONCERT`
      : key === 'join' ? `${verb} <b>E</b> to join the show`
      : `${verb} <b>E</b> to talk to ${key.spec.name}`;
    el.classList.remove('hidden');
  }

  _updatePickups(dt, t, night) {
    const p = this.player.group.position;
    const M = this.missions, f = this.flags;
    if (M.lostbeat.state === 'active') {
      for (let i = 0; i < this.orbs.length; i++) {
        const o = this.orbs[i];
        if (o.taken) continue;
        o.orb.position.y = 1 + Math.sin(t * 2.2 + o.group.position.x) * 0.2;
        o.orb.rotation.y += dt;
        if (o.group.position.distanceTo(p) >= 2.4) continue;
        o.taken = f.orbs[i] = true;
        o.group.visible = false;
        const m = M.lostbeat;
        m.count++;
        this.ctx.audio.sfx('pickup');
        this.bursts.spawn(o.group.position.clone().add(new THREE.Vector3(0, 1, 0)),
          { count: this._n(40), colors: [0xff5555, 0xffaa88] });
        if (m.count >= 3) { m.state = 'ready'; this.ctx.ui.toast('All beat-orbs found! Return to OREN'); }
        else this.ctx.ui.toast(`Beat-orb ${m.count}/3`);
        this._updateMissionUI();
      }
    }
    if (M.harvest.state === 'active') {
      for (let i = 0; i < this.goldCrops.length; i++) {
        const c = this.goldCrops[i];
        if (c.taken) continue;
        c.mesh.rotation.y += dt * 1.5;
        if (c.mesh.position.distanceTo(p) >= 2) continue;
        c.taken = f.crops[i] = true;
        c.mesh.visible = false;
        const m = M.harvest;
        m.count++;
        this.ctx.audio.sfx('pickup');
        this.bursts.spawn(c.mesh.position, { count: this._n(30), colors: [0xffd76e, 0xfff3c4] });
        if (m.count >= 5) { m.state = 'ready'; this.ctx.ui.toast('Harvest done! Return to MR. TREE'); }
        else this.ctx.ui.toast(`Golden crops ${m.count}/5`);
        this._updateMissionUI();
      }
    }
    if (M.ribbon.state === 'active' && !f.ribbon) {
      this.ribbon.rotation.y += dt * 1.4;
      this.ribbon.position.y += Math.sin(t * 2) * 0.002;
      if (this.ribbon.position.distanceTo(p) < 2) {
        f.ribbon = true;
        this.ribbon.visible = false;
        M.ribbon.count = 1;
        M.ribbon.state = 'ready';
        this.ctx.audio.sfx('pickup');
        this.bursts.spawn(this.ribbon.position, { count: this._n(30), colors: [0xff6fa5, 0xffc9e0] });
        this.ctx.ui.toast('Found the ribbon! Return to PINKI');
        this._updateMissionUI();
      }
    }
    const hit = this.echoOrbs.update(dt, t, p, M.echohunt.state === 'active', night);
    if (hit >= 0) this._pickEcho(hit);
    const card = this.cards.update(t, p, night);
    if (card) this._pickCard(card);
  }

  /** Where a villager stands, if they are out (not indoors). */
  _npcPos(id) {
    const n = this.npcById[id];
    return n?.rig.group.visible ? n.rig.group.position : null;
  }

  /** The gold marker over the tracked mission's villager (or the stage when that is the goal). */
  _updateMarker(t) {
    const mid = this._trackedMission();
    let target = null;
    if (mid && !this.battle) {
      const def = MISSIONS[mid], m = this.missions[mid];
      const H = this.dayT * 24;
      if (m.state === 'ready') target = this._npcPos(def.giver);
      else if (def.type === 'deliver') target = this._npcPos(def.to);
      else if (def.type === 'battle' && inWindow(def, H)) target = this._npcPos(def.opp);
      else if (def.type === 'find') target = this._npcPos(def.npc);
      else if ((def.type === 'grand' || def.type === 'concerts') && StageShow.isShowTime(H) && !this.show.joined) {
        target = _v.set(STAGE_X, STAGE_TOP, STAGE_Z);
      }
    }
    this.marker.visible = !!target;
    if (!target) return;
    this.marker.position.set(target.x, target.y + 3.1 + Math.sin(t * 3) * 0.2, target.z);
    this.marker.rotation.y += 0.04;
  }

  // ---------------- chatter ----------------
  // Villagers near JASON now and then say one of their lines out loud; the
  // third line of each tells where they spend the day, so the schedule can be
  // found by walking around and listening.
  _updateBubble(dt) {
    const el = this._hud.bubble;
    if (this._bubble) {
      const b = this._bubble;
      b.t -= dt;
      const g = b.npc.rig.group;
      if (b.t <= 0 || !g.visible || this.dialogueNpc || this.battle) { this._hideBubble(); return; }
      _v.copy(g.position);
      _v.y += (b.npc.rig.height ?? 2) + 0.35;
      _v.project(this.camera);
      if (_v.z > 1 || Math.abs(_v.x) > 1.1 || Math.abs(_v.y) > 1.1) { el.style.visibility = 'hidden'; return; }
      el.style.visibility = '';
      el.style.left = `${Math.round((_v.x * 0.5 + 0.5) * innerWidth)}px`;
      el.style.top = `${Math.round((-_v.y * 0.5 + 0.5) * innerHeight)}px`;
      return;
    }
    this._chatT = (this._chatT ?? 6) - dt;
    if (this._chatT > 0 || this.dialogueNpc || this.battle || this.show.joined || this._journalOpen) return;
    this._chatT = 9 + Math.random() * 7;
    const p = this.player.group.position;
    let best = null, bd = 8;
    for (const npc of this.npcs) {
      if (!npc.rig.group.visible || npc.paused || npc.act === 'sleep') continue;
      const d = npc.rig.group.position.distanceTo(p);
      if (d < bd) { bd = d; best = npc; }
    }
    if (!best?.spec.lines?.length) return;
    const lines = best.spec.lines;
    el.textContent = lines[Math.floor(Math.random() * lines.length)];
    el.classList.remove('hidden');
    this._bubble = { npc: best, t: 3.6 };
  }

  _hideBubble() {
    this._bubble = null;
    this._hud?.bubble.classList.add('hidden');
  }

  // BLACK's eyes by the water: only while BLACK haunts the shore at night
  _updateBlackEyes(H, t) {
    const black = this.npcById.echo;
    const on = black?.act === 'haunt' && black.rig.group.visible;
    this.blackEyes.visible = !!on;
    if (!on) return;
    const g = black.rig.group.position;
    _v.copy(this.camera.position).sub(g).setY(0).normalize();
    this.blackEyes.position.set(g.x + _v.x * 0.3, g.y + 1.95, g.z + _v.z * 0.3);
    this.blackEyes.material.opacity = 0.75 + 0.25 * Math.sin(t * 1.3);
  }

  // ---------------- villagers ----------------

  _updateNpc(npc, dt, H, beat, energy, cam) {
    const { rig } = npc;
    const id = npc.spec.id;
    const pos = rig.group.position;
    const grp = rig.group;
    const tgt = npc.target;
    let act;
    let speed = 2.7;

    // ----- where to be -----
    const spot = this.show.spotFor(id, H);
    if (this._blackVisit && id === 'echo') {
      // THE ECHO HUNT: at 3/5, BLACK stands right behind JASON for a moment
      const v = this._blackVisit;
      v.t -= dt;
      if (v.t <= 0) this._blackVisit = null;
      pos.set(v.x, this.col.groundAt(v.x, v.z), v.z);
      grp.visible = npc.present = true;
      npc.act = 'haunt';
      grp.rotation.y = Math.atan2(this.player.group.position.x - pos.x, this.player.group.position.z - pos.z);
      rig.update(dt, { anim: 'idle', beat, energy });
      return;
    }
    if (spot) {
      // tonight's lineup (from the 16:00 soundcheck), or called up by JASON
      tgt.copy(spot);
      act = 'perform';
      if (this.show.joined || this.show.loading) {
        // come now, whatever the day plan says
        speed = 5;
        if (!npc.present || pos.distanceTo(spot) > 40) {
          // from bed or across the island: appear in the wings
          pos.set(STAGE_X + (npc.idx % 2 ? 7 : -7), 0, STAGE_Z + 6);
          pos.y = this.col.groundAt(pos.x, pos.z);
        }
      }
    } else {
      const plan = planFor(id, H, this.darkNight);
      act = plan.act;
      switch (plan.at) {
        case 'hidden':
          grp.visible = npc.present = false;
          npc.act = 'hidden';
          return;
        case 'home':
          tgt.copy(npc.door);
          break;
        case 'show':
          this._audienceSpot(npc, tgt);
          break;
        case 'stageFront':
          tgt.copy(this.pois.stageFront);
          break;
        case 'houses': {
          const h = this.houses[(Math.floor(H) + npc.idx) % this.houses.length];
          tgt.copy(h.door);
          act = 'idle';
          break;
        }
        case 'beach': {
          const pt = this.lapPath[npc.lap % this.lapPath.length];
          if (Math.hypot(pt.x - pos.x, pt.z - pos.z) < 1.6) npc.lap++;
          tgt.copy(this.lapPath[npc.lap % this.lapPath.length]);
          speed = 4.6;
          break;
        }
        default: {
          const base = this.pois[plan.at] ?? this.pois.plaza;
          if (act === 'circle') {
            const a = npc.offA + this.ctx.engine.time * 0.13;
            tgt.set(base.x + Math.sin(a) * 9, base.y, base.z + Math.cos(a) * 9);
            act = 'dance';
          } else if (act === 'wander') {
            npc.wander.t -= dt;
            if (npc.wander.t <= 0 || npc.wander.at !== plan.at) {
              npc.wander.at = plan.at;
              npc.wander.t = 4 + Math.random() * 5;
              const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * 6;
              npc.wander.x = base.x + Math.cos(a) * r;
              npc.wander.z = base.z + Math.sin(a) * r;
            }
            tgt.set(npc.wander.x, base.y, npc.wander.z);
            act = 'idle';
          } else if (act === 'haunt') {
            tgt.copy(base);
          } else {
            tgt.set(base.x + Math.cos(npc.offA) * npc.offR, base.y, base.z + Math.sin(npc.offA) * npc.offR);
          }
        }
      }
    }
    npc.act = act;
    // Out and about, or asleep indoors (a sleeper vanishes once at the door;
    // BRUD's bench nap is a day job, not bed, so he stays in view).
    npc.present = !(act === 'sleep' && pos.distanceTo(npc.door) < 1.6);

    // ----- LOD: far villagers keep walking, but are not drawn or animated -----
    const dCam = pos.distanceTo(cam);
    grp.visible = npc.present && dCam < NPC_DRAW_R;

    if (this.battle?.npc === npc) {
      // the opponent: faces JASON and plays the call
      const f = this.battle.fight;
      const pp = this.player.group.position;
      grp.rotation.y = Math.atan2(pp.x - pos.x, pp.z - pos.z);
      rig.update(dt, { anim: 'dance', beat, energy, level: f.opponentLevel });
      return;
    }
    if (npc.paused) {
      rig.lookTarget = this.player.group.position;
      const pp = this.player.group.position;
      grp.rotation.y = Math.atan2(pp.x - pos.x, pp.z - pos.z);
      rig.update(dt, { anim: 'talk', beat, energy });
      return;
    }

    // ----- steering -----
    const dx = tgt.x - pos.x, dz = tgt.z - pos.z;
    const d = Math.hypot(dx, dz);
    const arrive = act === 'perform' ? 0.3 : act === 'haunt' ? 0.5 : 1.4;
    let anim = act === 'perform' ? 'dance' : act === 'haunt' ? 'idle' : act;
    if (d > arrive) {
      // An in-game hour is ten seconds, so a stroll from the field to the
      // stage would take half the evening: villagers with far to go hurry,
      // and out of sight they cover ground faster still.
      if (d > 18) speed *= 2;
      if (!grp.visible) speed *= 1.8;
      let dirX = dx / d, dirZ = dz / d;
      // stuck against a wall: sidestep for a moment, then try again
      if (npc.sideT > 0) {
        npc.sideT -= dt;
        const a = npc.side * 1.2;
        const c = Math.cos(a), s = Math.sin(a);
        [dirX, dirZ] = [dirX * c - dirZ * s, dirX * s + dirZ * c];
      }
      const ox = pos.x, oz = pos.z;
      const step = Math.min(d, speed * dt);
      // Straight lines cross the pond (OWAKCX's door-to-laps route dipped a
      // metre under the surface). Villagers keep to ankle-deep water: a step
      // that goes deeper slides along one axis, like JASON's, or not at all;
      // the stuck timer below then sidesteps. Walking OUT of water is always allowed.
      const g0 = this.col.groundAt(ox, oz);
      pos.x = ox + dirX * step;
      pos.z = oz + dirZ * step;
      if (this._npcTooDeep(pos.x, pos.z, g0)) {
        pos.z = oz;
        if (this._npcTooDeep(pos.x, oz, g0)) { pos.x = ox; pos.z = oz + dirZ * step; }
        if (this._npcTooDeep(pos.x, pos.z, g0)) pos.z = oz;
      }
      this.col.resolve(pos, NPC_R);
      if (this._npcTooDeep(pos.x, pos.z, g0)) { pos.x = ox; pos.z = oz; }
      const moved = Math.hypot(pos.x - ox, pos.z - oz);
      if (moved < step * 0.3) {
        npc.stuck += dt;
        if (npc.stuck > 0.6) { npc.stuck = 0; npc.side = Math.random() < 0.5 ? -1 : 1; npc.sideT = 1.2; }
      } else npc.stuck = Math.max(0, npc.stuck - dt);
      grp.rotation.y = Math.atan2(dirX, dirZ);
      anim = 'walk';
    } else if (act === 'perform' || act === 'dance') {
      // performers face the crowd, the crowd faces the stage
      grp.rotation.y = act === 'perform' ? 0 : Math.atan2(STAGE_X - pos.x, STAGE_Z - pos.z);
    }
    pos.y = damp(pos.y, this.col.groundAt(pos.x, pos.z), 12, dt);

    if (!grp.visible || dCam > NPC_ANIM_R) return;
    rig.update(dt, {
      anim,
      beat: beat + npc.offA,
      speed,
      energy,
      level: act === 'perform' ? this.show.level(id) : undefined,
    });
  }

  /** A place in the crowd in front of the stage, spread over an arc. */
  _audienceSpot(npc, out) {
    const k = npc.idx;
    const a = Math.PI / 2 + ((k * 0.618) % 1 - 0.5) * 2.1;
    const r = 9.5 + (k % 3) * 1.6;
    out.set(STAGE_X + Math.cos(a) * r, 0, STAGE_Z + Math.sin(a) * r);
    out.y = this.col.groundAt(out.x, out.z);
    return out;
  }
}
