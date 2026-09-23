// ============================================================
//  STUDIO — the classic Sprunki stage.
//  Ten synced loops, seven slots, one secret combo.
//
//  Pieces that live in js/modes/mixer/:
//    stage-camera.js  front-arc camera with sway, HUD-aware framing, FREE fly
//    wet-floor.js     tiered mirror floor under lacquered glass
//    eq-wall.js       the LED spectrum wall behind the line-up
//    mix-code.js      a whole mix in ten characters (links, the saved mix)
//    record.js        video recording, the credit plate, file hand-off
//
//  Stage gestures (Incredibox-style): drag a card onto a performer's spot
//  (an empty one, or someone to replace), drag a performer to another spot
//  or down onto the roster. Tap = mute, double tap = remove, right click or
//  long press = SOLO (the player's own mutes stay as they were).
// ============================================================
import * as THREE from 'three';
import {
  IS_TOUCH, clamp, lerp, rand, easeOutBack, BurstPool, DriftField, makeLightCone, aimLightCone,
} from '../core/utils.js';
import { STUDIO_CAST, createSprunki, makeCustomSpec, renderPortraits } from '../characters.js';
import { loadSpriteManifest, createSpriteRig, disposeRig } from '../sprites3d.js';
import { LOOP_LEN, BEATS_PER_BAR } from '../audio.js';
import { StageCamera } from './mixer/stage-camera.js';
import { WetFloor } from './mixer/wet-floor.js';
import { EqWall } from './mixer/eq-wall.js';
import { encodeMix, decodeMix, isSharedKit } from './mixer/mix-code.js';
import { MixRecorder, CreditPlate, canRecordVideo, saveFile, stampName, copyText } from './mixer/record.js';

const SLOTS = 7;
const CAST_IDS = STUDIO_CAST.map((spec) => spec.id);
const HASH_RE = /^#studio=([^&]*)/;
const LONG_PRESS_MS = 450;                       // touch: hold a performer this long for SOLO
const REC_MAX = 300;                             // a take stops by itself at 5:00
const SHARE_TITLE = "Jason's Sprunkiverse";
const DUST = 700;                                // motes at HIGH; engine.tier.particles scales it
const BEAM_R = 2.0, BEAM_K = 0.6;                // light beam radius at the floor, brightness scale
const CUTE_DIM = 0xb3b3b3;                       // SPRUNK MODE's cute wall, held at ~70%
const SPRUNK_COMBO = ['thump', 'chime', 'tika', 'snapp'];   // Oren · Sky · Clukr · Raddy
const DIGITS = {
  Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Digit5: 4, Digit6: 5, Digit7: 6, Digit8: 7, Digit9: 8, Digit0: 9,
  Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3, Numpad5: 4, Numpad6: 5, Numpad7: 6, Numpad8: 7, Numpad9: 8, Numpad0: 9,
};
const classicEntries = () =>
  STUDIO_CAST.map((spec) => ({ id: spec.id, name: spec.name, cat: spec.cat, spec }));
const isCastKit = (kitId) => kitId === 'classic' || kitId === 'sprunki';

// Phases — each one drags sound & vision darker, Sprunki-style.
const PHASES = [
  { name: 'PHASE I — NEON', tint: 'normal',
    fog: 0x05060d, fogD: 0.03, hemi: 0.3, hemiCol: 0x8a92ff,
    cones: [0xff4d6d, 0x7c6cff, 0x4dd8ff, 0xffd76e], dust: 0x9aa4ff,
    eqHue: 0.62, eqSpan: 0.35, dim: 1,
    portalHue: 0.7, portalDrift: 0.015,
    sat: 1.1, contrast: 1.05, vig: 1.0, grain: 0.032, ca: 0.0004, bloom: 0, key: 320 },
  { name: 'PHASE II — DUSK', tint: 'dusk',
    fog: 0x080512, fogD: 0.037, hemi: 0.2, hemiCol: 0x6a5aa8,
    cones: [0xb44dff, 0x5a3fd8, 0x2f6fd8, 0x8a4dc9], dust: 0x7a6ac9,
    eqHue: 0.72, eqSpan: 0.16, dim: 0.78,
    portalHue: 0.78, portalDrift: 0.008,
    sat: 0.92, contrast: 1.08, vig: 1.25, grain: 0.05, ca: 0.0012, bloom: 0.06, key: 210 },
  { name: 'PHASE III — CORRUPT', tint: 'corrupt',
    fog: 0x0d0206, fogD: 0.048, hemi: 0.12, hemiCol: 0x8a2020,
    cones: [0xff1f1f, 0x8a0f2a, 0xd84a12, 0x5a0a0a], dust: 0x8a2a2a,
    eqHue: 0.97, eqSpan: 0.06, dim: 0.55,
    portalHue: 0.99, portalDrift: 0.003,
    sat: 0.7, contrast: 1.13, vig: 1.5, grain: 0.068, ca: 0.002, bloom: 0.16, key: 120 },
  { name: 'PHASE IV — VOID', tint: 'void',
    fog: 0x010102, fogD: 0.065, hemi: 0.05, hemiCol: 0x3a0a12,
    cones: [0x9a0a0a, 0x2a0208, 0x6a0505, 0xdfe4ff], dust: 0x5a0a0a,
    eqHue: 0.99, eqSpan: 0.02, dim: 0.32,
    portalHue: 0.0, portalDrift: 0.001,
    sat: 0.42, contrast: 1.2, vig: 1.75, grain: 0.1, ca: 0.003, bloom: 0.26, key: 55 },
];
for (const P of PHASES) {
  P.fogC = new THREE.Color(P.fog);
  P.hemiC = new THREE.Color(P.hemiCol);
  P.coneC = P.cones.map((c) => new THREE.Color(c));
  P.dustC = new THREE.Color(P.dust);
}
const HORROR_RED = new THREE.Color(0xff1f1f);
const GOLD_RIM = 0xffc23a;
const RIM_DEFAULT = [0xcfd8ff, 0.35];            // sprites3d's own rim (RIM_COLOR, RIM_K)
const _col = new THREE.Color();
const _v3 = new THREE.Vector3();
const _ndc = new THREE.Vector2();

/**
 * Pedestal positions. Landscape: the classic straight row. Portrait phones
 * (aspect < 0.9): seven across at 1.85 m would leave everyone tiny, so the row
 * closes up into a shallow arc on smaller pedestals: the outer performers
 * stand further back and the inner ones overlap them a little, like a choir.
 */
function slotLayout(portrait) {
  const out = [];
  for (let i = 0; i < SLOTS; i++) {
    const u = i - (SLOTS - 1) / 2;
    out.push(portrait
      ? { x: u * 1.32, z: 3.0 - (u / 3) ** 2 * 1.1, s: 0.7 }
      : { x: u * 1.85, z: 3.0 - Math.abs(u) * 0.22, s: 1 });
  }
  return out;
}

// A pending performer's entry countdown: an arc that fills clockwise round
// the pedestal until its loop comes in on the next phrase.
function makeCountdownMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uProgress: { value: 0 }, uColor: { value: new THREE.Color() } },
    vertexShader: /* glsl */`
      varying vec2 vP;
      void main() {
        vP = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uProgress;
      uniform vec3 uColor;
      varying vec2 vP;
      void main() {
        float a = fract(atan(vP.x, vP.y) / 6.28318530718 + 1.0);
        if (a > uProgress) discard;
        gl_FragColor = vec4(uColor, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

// The colour at an image's top-left pixel: what the backdrop's letterbox
// bars are filled with. Falls back to black (the eye in the dark).
function cornerColour(img) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
    const d = g.getImageData(0, 0, 1, 1).data;
    return `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
  } catch {
    return '#000';
  }
}

/**
 * Rewrite the address bar's hash without a history entry. The state object
 * is kept: main.js's Android back trap lives in it.
 */
function setHash(hash) {
  try {
    history.replaceState(history.state, '', `${location.pathname}${location.search}${hash}`);
  } catch { /* sandboxed frame: no live link, the SHARE button still works */ }
}

const smoothstep = (t) => t * t * (3 - 2 * t);
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export class MixerMode {
  constructor(ctx) {
    this.ctx = ctx;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 200);
    this.camera.position.set(0, 3.6, 11.8);
    this.slots = new Array(SLOTS).fill(null);   // {id, rig, muted, col, waitFrom, flash}
    this.bursts = new BurstPool(this.scene);
    this.raycaster = new THREE.Raycaster();
    this.sprunk = 0;                            // seconds remaining
    this.sprunkHandle = null;
    this._lastBeat = -1;
    this._clickT = null;
    this._built = false;
    this.phase = 1;
    this._strobe = 0;
    this._preHorror = null;
    // 'stage' = the front arc with a gentle sway; 'free' = fly anywhere and
    // inspect the cast from any angle. See _setCamMode.
    this.camMode = 'stage';
    // the stage sway (button: cam-rotate); off for players who asked for less motion
    this.autoRotate = !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.cam = null;                            // StageCamera, made on first enter (needs the canvas)
    // active kit: 'sprunki' = original recordings, 'classic' = synth, else kits.json id
    this.kitId = 'sprunki';
    this.entries = classicEntries();
    this._kitEntries = new Map();               // kitId -> entries with generated specs
    this._kitPortraits = new Map();             // kitId -> Map(id -> dataURL)
    this._kitBusy = false;
    this._queued = [];                          // ids picked while a kit loads; they join when it is ready
    this._loadPct = 0;
    this._loadLabel = 'Loading sounds';
    this._greet = false;                        // 'Click a card' is owed once the kit is ready
    this._sprites = null;                       // original 2D costume manifest (once loaded)
    this._active = false;                       // true while this mode owns the session
    this._portrait = null;                      // slot layout in use
    this._contentPts = [];                      // world points the camera frames
    this._frameDirty = true;
    this._lockedUI = null;
    this._offQuality = null;
    // placement: the spot a dragged card or performer would land on (-1 none),
    // the performer a drag would send back to the roster, and the drag colour
    this._dropTarget = -1;
    this._dropRemove = -1;
    this._dropCol = new THREE.Color();
    this._queuedSlot = new Map();               // queued id -> the spot it was dropped on
    this._cardGesture = false;
    this._stageGesture = null;                  // a press on a performer (tap, hold, carry)
    this._cancelDrag = null;                    // ends the drag in flight (Escape, exit)
    this._clickSl = null;                       // the performer a pending single tap will mute
    this._lastPointer = null;                   // 'mouse' | 'touch' | 'pen', from the last press
    this._rDown = null;                         // where the right button went down (pan vs click)
    this._sprunkOn = false;
    this._soloId = null;                        // SOLO: only this performer sounds
    this._keyAim = new THREE.Vector3(0, 0, -2);
    // mixes: one waiting for its kit, the one to bring back on the next
    // visit (saved, or left behind on exit), and every code this visit has
    // read or written in the address bar (Back lands on those: not a new link)
    this._pendingMix = null;
    this._restoreMix = null;
    this._hashKnown = new Set();
    this._hashT = 0;
    // a link on stage that the player has not changed is not their work: their
    // own mix is kept for the save and the next visit
    this._linkCode = null;
    this._ownMix = null;
    this._kitTarget = null;                     // the kit a switch in flight is heading for
    // recording
    this._rec = null;
    this._recArm = null;
    this._recTimer = null;
    this._plate = null;
    this._bouncing = false;
    this._fanfareT = null;
  }

  /** BLACK on a cast kit owns the phase — manual phase controls are locked. */
  _horrorLocked() {
    return isCastKit(this.kitId) && this.slots.some((sl) => sl?.id === 'echo' && !sl.muted);
  }

  _name(id) { return this.entries.find((e) => e.id === id)?.name ?? id; }

  // ---------------- build ----------------

  _build() {
    const s = this.scene;
    s.environment = this.ctx.engine.envTex;
    s.environmentIntensity = 0.3;
    s.background = new THREE.Color(0x05060d);
    s.fog = new THREE.FogExp2(0x05060d, 0.03);

    this.hemi = new THREE.HemisphereLight(0x8a92ff, 0x0a0714, 0.3);
    s.add(this.hemi);

    // key light with shadows (authored at the HIGH size; the engine scales it per tier)
    const key = new THREE.SpotLight(0xffffff, 320, 40, 0.7, 0.45, 1.8);
    key.position.set(0, 13, 10);
    key.target.position.set(0, 0, -2);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0003;
    s.add(key, key.target);
    this.keyLight = key;

    // mirror floor + dark glass overlay = wet stage (tiered: see wet-floor.js)
    this.floor = new WetFloor(s, { radius: 16 });

    // stage line-up — the classic Sprunki row, subtle floor markers only.
    // Each slot is one group (pedestal, beat ring, entry countdown) so the
    // portrait layout can move and shrink it in one go.
    this.pedestals = [];
    const pedGeo = new THREE.CylinderGeometry(0.85, 0.92, 0.07, 26);
    this._pedMat = new THREE.MeshPhysicalMaterial({ color: 0x141225, roughness: 0.35, clearcoat: 0.8 });
    const ringGeo = new THREE.TorusGeometry(0.88, 0.045, 8, 40);
    const countGeo = new THREE.RingGeometry(0.98, 1.1, 48);
    for (let i = 0; i < SLOTS; i++) {
      const base = new THREE.Group();
      const ped = new THREE.Mesh(pedGeo, this._pedMat);
      ped.position.y = 0.035;
      ped.castShadow = ped.receiveShadow = true;
      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshStandardMaterial({ color: 0x2a2450, emissive: 0x7c6cff, emissiveIntensity: 0.4 }));
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.09;
      const countdown = new THREE.Mesh(countGeo, makeCountdownMaterial());
      countdown.rotation.x = -Math.PI / 2;
      countdown.position.y = 0.1;
      countdown.visible = false;
      countdown.userData.noShadow = true;
      base.add(ped, ring, countdown);
      s.add(base);
      this.pedestals.push({ base, pos: new THREE.Vector3(), ring, countdown });
    }
    this._layoutSlots(innerWidth / innerHeight < 0.9);

    // giant back ring portal
    this.portal = new THREE.Mesh(
      new THREE.TorusGeometry(8.6, 0.16, 12, 80),
      new THREE.MeshBasicMaterial({ color: 0x7c6cff }));
    this.portal.position.set(0, 6.5, -14.5);
    s.add(this.portal);

    // THE original mod backdrops — gray room (Ⅰ–Ⅱ), red wall with eyes (Ⅲ),
    // the eye in the dark (Ⅳ) — rasterized crisp from the extracted assets
    this.backdropMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(44, 16.2),
      new THREE.MeshBasicMaterial({ color: 0x6a6a70, fog: false, toneMapped: false }));
    this.backdropMesh.position.set(0, 7.4, -15.4);
    this.backdropMesh.userData.noShadow = true;
    s.add(this.backdropMesh);
    this.backdropTexs = [null, null, null, null];
    this.cuteTex = null;                        // SPRUNK MODE: the mod's unused 'cute' wall
    const bdFiles = [
      'backdrop_backdrop.svg', 'backdrop_backdrop.svg',
      'backdrop_backdropevil.svg', 'backdrop_scary-dark.png',
    ];
    // Every backdrop goes onto a canvas with the plane's own aspect (44 × 16.2),
    // contain-fitted and centred, the bars filled with the image's corner
    // colour: phase Ⅳ's 440×352 eye used to be stretched 2.17× wide.
    const BD_W = 2048, BD_H = 754;
    const loadBackdrop = (file, onTex) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = BD_W;
        c.height = BD_H;
        const g = c.getContext('2d');
        g.fillStyle = cornerColour(img);
        g.fillRect(0, 0, BD_W, BD_H);
        const iw = img.naturalWidth || img.width || BD_W, ih = img.naturalHeight || img.height || BD_H;
        const k = Math.min(BD_W / iw, BD_H / ih);
        const dw = Math.round(iw * k), dh = Math.round(ih * k);
        g.drawImage(img, Math.round((BD_W - dw) / 2), Math.round((BD_H - dh) / 2), dw, dh);
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        onTex(tex);
        this._applyBackdrop();
        this.ctx.engine.requestRender();
      };
      img.src = `assets/sprunki/${file}`;
    };
    bdFiles.forEach((file, i) => {
      if (i > 0 && bdFiles[i] === bdFiles[i - 1]) return;   // share phase Ⅰ/Ⅱ texture
      loadBackdrop(file, (tex) => {
        for (let k2 = i; k2 < 4; k2++) {
          if (bdFiles[k2] === file) this.backdropTexs[k2] = tex;
        }
      });
    });
    loadBackdrop('backdrop_backdropcute.svg', (tex) => { this.cuteTex = tex; });

    // EQ wall
    this.eqWall = new EqWall(s);

    // light beams: each hangs from its spotlight and is aimed at the light's
    // floor target, so beam and pool swing together (lit from the lamp)
    this.cones = [];
    this.spots = [];
    this._spotHome = [];
    const cols = [0xff4d6d, 0x7c6cff, 0x4dd8ff, 0xffd76e];
    for (let i = 0; i < 4; i++) {
      const x = (i - 1.5) * 4.4;
      const spot = new THREE.SpotLight(cols[i], 120, 30, 0.55, 0.5, 1.7);
      spot.position.set(x, 10.6, -3);
      spot.target.position.set(x * 0.4, 0, 1);
      s.add(spot, spot.target);
      this.spots.push(spot);
      this._spotHome.push(new THREE.Vector3(x * 0.4, 0, 1));
      const cone = makeLightCone(cols[i], 0.12, 2.6, 11, { floorY: 0 });
      aimLightCone(cone, spot.position, spot.target.position, { radius: BEAM_R });
      s.add(cone);
      this.cones.push(cone);
    }

    // dust: built at the ULTRA count, drawn at the tier's (see _applyQuality)
    this.dust = new DriftField(s, {
      count: Math.round(DUST * 1.5), box: { x: 30, y: 14, z: 24 }, center: new THREE.Vector3(0, 7, -2),
      size: 0.05, color: 0x9aa4ff, opacity: 0.3, rise: 0.12, wobble: 0.5,
    });

    this._built = true;
  }

  /** Follow MED / HIGH / ULTRA (engine.onQuality while the mode is active). */
  _applyQuality(tier) {
    if (!this._built || !tier) return;
    this.floor.applyTier(tier);
    this.dust.points.geometry.setDrawRange(0, Math.round(DUST * (tier.particles ?? 1)));
    const cc = tier.name === 'medium' ? 0 : 0.8;
    if (this._pedMat.clearcoat !== cc) {
      this._pedMat.clearcoat = cc;
      this._pedMat.needsUpdate = true;
    }
  }

  /** Place the pedestals (row or portrait arc) and tell the camera what to frame. */
  _layoutSlots(portrait) {
    this._portrait = portrait;
    const L = slotLayout(portrait);
    const pts = [];
    const HW = 0.9, HEAD = 2.75;       // half a performer's width, head height incl. pedestal
    L.forEach((p, i) => {
      const ped = this.pedestals[i];
      ped.base.position.set(p.x, 0, p.z);
      ped.base.scale.setScalar(p.s);
      ped.pos.set(p.x, 0.08 * p.s, p.z);
      const rig = this.slots[i]?.rig;
      if (rig) {
        rig.group.position.copy(ped.pos);
        this._faceStage(rig);
      }
      const front = p.z + 0.9 * p.s;
      pts.push(
        new THREE.Vector3(p.x - HW, 0, front), new THREE.Vector3(p.x + HW, 0, front),
        new THREE.Vector3(p.x - HW, HEAD, p.z), new THREE.Vector3(p.x + HW, HEAD, p.z));
    });
    this._contentPts = pts;
    this._ceiling = new THREE.Vector3(0, 15.4, -15.4);   // top edge of the mod's backdrop wall
    this._frameDirty = true;
  }

  /**
   * Where the HUD leaves the stage free, in CSS px. Normal screens stack the
   * controls above the roster, so the highest of them caps the bottom; short
   * screens dock them to the sides (#mixer-controls turns into a row), so
   * each dock caps its side. The top bar caps the top.
   */
  _measureFree() {
    const W = innerWidth, H = innerHeight;
    const F = { left: 0, top: 0, right: W, bottom: H };
    const rect = (id) => {
      const el = document.getElementById(id);
      if (!el || el.classList.contains('hidden')) return null;
      const r = el.getBoundingClientRect();
      return r.width && r.height ? r : null;
    };
    const tb = rect('topbar');
    if (tb) F.top = tb.bottom;
    const roster = rect('roster');
    if (roster) F.bottom = roster.top;
    const controls = document.getElementById('mixer-controls');
    const docked = controls && getComputedStyle(controls).flexDirection === 'row';
    if (docked) {
      const l = rect('mixer-left'), r = rect('mixer-right');
      if (l) F.left = Math.max(F.left, l.right);
      if (r) F.right = Math.min(F.right, r.left);
    } else {
      for (const id of ['phase-select', 'cam-select', 'kit-select', 'mix-actions']) {
        const r = rect(id);
        if (r) F.bottom = Math.min(F.bottom, r.top);
      }
    }
    const m = 10;
    F.left += m; F.right -= m; F.top += m; F.bottom -= m;
    return F;
  }

  /** Re-fit the stage to the window and the HUD (resize, rotation, HUD changes). */
  _reframe() {
    if (!this.cam) return;
    const portrait = innerWidth / innerHeight < 0.9;
    if (portrait !== this._portrait) this._layoutSlots(portrait);
    this._frameDirty = false;
    this.cam.setContent(this._contentPts, { ceiling: this._ceiling });
    this.cam.setFreeRect(this._measureFree());
    this.cam.frame({ snap: true });
    this.floor.setAspect(this.camera.aspect);
  }

  _buildRoster() {
    const roster = document.getElementById('roster');
    roster.innerHTML = '';
    const { audio } = this.ctx;
    const portraits = isCastKit(this.kitId)
      ? this.ctx.ui.portraits
      : (this._kitPortraits.get(this.kitId) ?? new Map());
    let prevCat = null;
    this.entries.forEach((entry, i) => {
      if (prevCat !== null && entry.cat !== prevCat) {
        const gap = document.createElement('span');
        gap.className = 'cat-gap';
        roster.appendChild(gap);
      }
      prevCat = entry.cat;
      const card = document.createElement('div');
      card.className = 'card';
      // keyboard: cards 11-20 have no digit shortcut, so they need focus + Enter
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.onkeydown = (e) => this._cardKey(e, entry.id);
      card.dataset.id = entry.id;
      card.style.setProperty('--card-color', `#${entry.spec.color.toString(16).padStart(6, '0')}`);
      // the classic cast shows the actual original 2D sprites on the cards
      const img = (isCastKit(this.kitId) && this._sprites?.[entry.id]?.idle)
        ? this._sprites[entry.id].idle
        : portraits.get(entry.id) ?? '';
      card.innerHTML = `
        ${i < 10 ? `<span class="key-hint">${(i + 1) % 10}</span>` : ''}
        <span class="cdot"></span>
        <img alt="" src="${img}" draggable="false" ${img.endsWith('.svg') ? 'style="object-fit:contain;padding:3px"' : ''}>
        <span class="cname">${entry.name}</span>`;
      this._wireCard(card, entry);
      roster.appendChild(card);
      // a take that failed to load (or a kit without it) cannot be picked
      if (!this._kitBusy && audio.hasSound && !audio.hasSound(entry.id)) card.classList.add('no-sound');
      this._syncCard(entry.id, card);
    });
    // a mouse wheel scrolls the roster sideways when it overflows (800 px windows)
    roster.onwheel = (e) => {
      if (roster.scrollWidth <= roster.clientWidth + 1) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      roster.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    this._frameDirty = true;
  }

  /** Card classes and accessible state from the stage (on stage, muted, queued). */
  _syncCard(id, card = null) {
    card ??= document.querySelector(`#roster .card[data-id="${CSS.escape(id)}"]`);
    if (!card) return;
    const sl = this.slots.find((s) => s?.id === id);
    const queued = this._queued.includes(id);
    const solo = !!sl && sl.id === this._soloId;
    card.classList.toggle('on-stage', !!sl);
    card.classList.toggle('muted', !!sl?.muted);
    card.classList.toggle('queued', queued);
    card.classList.toggle('soloed', solo);
    card.setAttribute('aria-pressed', String(!!sl));
    let label = this._name(id);
    if (sl) label += solo ? ', on stage, solo' : sl.muted ? ', on stage, muted' : ', on stage';
    else if (queued) label += ', joins when the sounds are ready';
    else if (card.classList.contains('no-sound')) label += ', no sound in this kit';
    card.setAttribute('aria-label', label);
  }

  /** Focused card: Enter/Space toggles, M mutes, S solos, Delete/Backspace removes. */
  _cardKey(e, id) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) this.toggleCharacter(id);
      return;
    }
    const idx = this.slots.findIndex((sl) => sl?.id === id);
    if (idx < 0 || e.repeat) return;   // M on an off-stage card stays the global mute
    if (e.key?.toLowerCase() === 'm') {
      e.preventDefault();
      e.stopPropagation();             // this performer, not the whole game
      this._toggleMute(idx);
      this.ctx.ui.toast(`${this._name(id)} ${this.slots[idx]?.muted ? 'muted' : 'back in the mix'}`);
    } else if (e.key?.toLowerCase() === 's') {
      e.preventDefault();
      this._toggleSolo(id);
    } else if (e.code === 'Delete' || e.code === 'Backspace') {
      e.preventDefault();
      this._remove(idx);
    }
  }

  /** A floating copy of a performer's card that follows a drag. */
  _makeGhost(id, card = null) {
    card ??= document.querySelector(`#roster .card[data-id="${CSS.escape(id)}"]`);
    let ghost;
    if (card) {
      ghost = card.cloneNode(true);
      ghost.classList.remove('on-stage', 'muted', 'queued', 'soloed', 'dragging');
    } else {
      ghost = document.createElement('div');
      ghost.className = 'card';
      ghost.innerHTML = `<span class="cname">${this._name(id)}</span>`;
    }
    ghost.classList.add('drag-ghost');
    ghost.removeAttribute('tabindex');
    ghost.removeAttribute('role');
    ghost.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ghost);
    return ghost;
  }

  /**
   * Incredibox-style: click a card, or drag it UP onto the stage and drop it
   * on a spot: an empty one, or a performer to replace. A card already on
   * stage drags too and moves its performer (loop and all) to the spot, or
   * swaps two. The spot under the finger lights up while you drag. A sideways
   * swipe scrolls the roster (touch-action: pan-x), so every card is reachable
   * on a phone; the browser then cancels the pointer and nothing toggles.
   */
  _wireCard(card, entry) {
    card.onpointerdown = (e) => {
      if (e.button !== 0 || this._cardGesture || this._stageGesture) return;   // right/middle click, second finger
      e.preventDefault();
      const pid = e.pointerId;
      const start = { x: e.clientX, y: e.clientY };
      const rosterTop = document.getElementById('roster').getBoundingClientRect().top;
      const overStage = (ev) => ev.clientY < rosterTop - 10;
      let ghost = null, moved = false;
      this._cardGesture = true;
      const cleanup = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        removeEventListener('pointercancel', cancel);
        card.classList.remove('dragging');
        ghost?.remove();
        this._cardGesture = false;
        this._cancelDrag = null;
        this._dropTarget = -1;
      };
      const move = (ev) => {
        if (ev.pointerId !== pid) return;
        const dx = ev.clientX - start.x, dy = start.y - ev.clientY;
        if (Math.hypot(dx, dy) > 10) moved = true;
        // only an upward pull becomes a drag (sideways is the roster's scroll)
        if (!ghost && dy > 12 && dy > Math.abs(dx) && !card.classList.contains('no-sound')) {
          ghost = this._makeGhost(entry.id, card);
          card.classList.add('dragging');
          this._dropCol.set(entry.spec.color);
        }
        if (ghost) {
          ghost.style.left = `${ev.clientX}px`;
          ghost.style.top = `${ev.clientY}px`;
          this._dropTarget = overStage(ev) ? this._slotAtScreen(ev.clientX, ev.clientY) : -1;
        }
      };
      const up = (ev) => {
        if (ev.pointerId !== pid) return;
        const dragged = !!ghost;
        cleanup();
        if (dragged) {
          // dropped on the stage: on to that spot (never off the stage)
          if (overStage(ev)) this._dropCard(entry.id, this._slotAtScreen(ev.clientX, ev.clientY));
        } else if (!moved) {
          this.toggleCharacter(entry.id);                                    // plain click
        }
      };
      const cancel = (ev) => { if (ev.pointerId === pid) cleanup(); };   // scroll took over: no toggle
      this._cancelDrag = cleanup;
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
      addEventListener('pointercancel', cancel);
    };
  }

  /**
   * The spot under a screen point: each pedestal's column, from a little
   * above the performer's head to a little below the pedestal, half-way to
   * its neighbours on either side. -1 when the point is on none of them.
   */
  _slotAtScreen(x, y) {
    const W = innerWidth, H = innerHeight;
    const sx = this._scrX ??= new Float32Array(SLOTS);
    const feet = this._scrFeet ??= new Float32Array(SLOTS);
    const head = this._scrHead ??= new Float32Array(SLOTS);
    for (let i = 0; i < SLOTS; i++) {
      const ped = this.pedestals[i];
      _v3.copy(ped.pos).project(this.camera);        // the view offset is in the projection
      if (_v3.z < -1 || _v3.z > 1) { sx[i] = NaN; continue; }   // behind the (free) camera
      sx[i] = ((_v3.x + 1) / 2) * W;
      feet[i] = ((1 - _v3.y) / 2) * H;
      _v3.copy(ped.pos);
      // the performers keep full size on the portrait arc's smaller pedestals
      _v3.y += (this.slots[i]?.rig?.height ?? 2.3) + 0.3;
      _v3.project(this.camera);
      head[i] = ((1 - _v3.y) / 2) * H;
    }
    let best = -1, bestD = Infinity;
    for (let i = 0; i < SLOTS; i++) {
      if (Number.isNaN(sx[i])) continue;
      let gap = Infinity;
      for (let j = 0; j < SLOTS; j++) {
        if (j !== i && !Number.isNaN(sx[j])) gap = Math.min(gap, Math.abs(sx[j] - sx[i]));
      }
      const half = clamp(gap / 2, 24, 160);
      const h = Math.max(30, feet[i] - head[i]);
      const dx = Math.abs(x - sx[i]);
      if (dx > half || y < head[i] - 0.3 * h || y > feet[i] + 0.5 * h) continue;
      if (dx < bestD) { bestD = dx; best = i; }
    }
    return best;
  }

  /** A card dropped on the stage, on spot `target` (-1: not on a spot). */
  _dropCard(id, target) {
    if (this._kitBusy) { this._queue(id, { slot: target, keep: true }); return; }
    const from = this.slots.findIndex((sl) => sl?.id === id);
    if (from >= 0) {                                 // already on: carry them there
      if (target >= 0 && target !== from) this._moveSlot(from, target);
      return;
    }
    if (!this.ctx.audio.hasSound(id)) {
      this.ctx.ui.toast(`${this._name(id)} has no sound in this kit`);
      return;
    }
    if (target < 0) target = this.slots.indexOf(null);
    if (target < 0) {
      this.ctx.ui.toast('Stage is full — drop the card on a performer to swap them');
      return;
    }
    const out = this.slots[target];
    if (!out) { this._add(id, target); return; }
    const was = this._name(out.id);
    this._remove(target);                            // Incredibox: the new one takes the spot
    this._add(id, target, { quiet: true });
    this.ctx.ui.toast(`${this._name(id)} replaced ${was}`);
  }

  /** Swap two spots (or move to an empty one). Loops keep playing. */
  _moveSlot(a, b) {
    const A = this.slots[a], B = this.slots[b];
    if (!A || a === b) return;
    this.slots[b] = A;
    this.slots[a] = B;
    this._cancelTap();
    this.pedestals[a].countdown.visible = false;
    this.pedestals[b].countdown.visible = false;
    this._glide(A, b);
    if (B) this._glide(B, a);
    this.bursts.spawn(this.pedestals[b].pos.clone().add(_v3.set(0, 0.3, 0)),
      { count: 14, colors: [A.col.getHex(), 0xffffff], speed: 2 });
  }

  /** Hop a performer's rig over to spot `idx`. */
  _glide(sl, idx) {
    const rig = sl.rig;
    if (!rig) return;                                // still loading: it appears on its current spot
    sl.moveTween?.cancel();
    const from = rig.group.position.clone();
    const tw = this.ctx.engine.addTween((t) => {
      rig.group.position.lerpVectors(from, this.pedestals[idx].pos, t);
      rig.group.position.y += Math.sin(Math.PI * t) * 0.8;
      this._faceStage(rig);
    }, 0.42, { ease: smoothstep, onDone: () => { if (sl.moveTween === tw) sl.moveTween = null; } });
    sl.moveTween = tw;
  }

  _buildPhaseSelect() {
    const wrap = document.getElementById('phase-select');
    if (wrap.childElementCount) return;
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Phase');
    const cols = ['#ffd76e', '#8a6aff', '#ff3030', '#7a0a14'];
    ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'].forEach((num, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = num;
      btn.dataset.phase = String(i + 1);
      btn.title = PHASES[i].name;
      btn.setAttribute('aria-label', PHASES[i].name);
      btn.style.setProperty('--pc', cols[i]);
      btn.classList.toggle('active', i + 1 === this.phase);
      btn.setAttribute('aria-pressed', String(i + 1 === this.phase));
      btn.onclick = () => {
        if (this._horrorLocked()) {
          this.ctx.ui.toast('BLACK controls the dark — remove them first');
          return;
        }
        this.setPhase(i + 1);
      };
      wrap.appendChild(btn);
    });
    // shown while BLACK holds the phase (see _syncPhaseLock)
    const lock = document.createElement('span');
    lock.className = 'phase-lock';
    lock.setAttribute('aria-hidden', 'true');
    lock.innerHTML = '<svg class="gi"><use href="icons.svg#gi-hazard"></use></svg>';
    wrap.appendChild(lock);
    this._lockedUI = null;
  }

  /** Dim and mark the phase buttons while BLACK owns the phase. */
  _syncPhaseLock() {
    const locked = this._horrorLocked();
    if (locked === this._lockedUI) return;
    this._lockedUI = locked;
    const wrap = document.getElementById('phase-select');
    wrap.classList.toggle('locked', locked);
    wrap.title = locked ? 'BLACK controls the dark' : '';
    wrap.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-disabled', String(locked));
      b.title = locked ? 'BLACK controls the dark' : PHASES[+b.dataset.phase - 1].name;
    });
  }

  /**
   * Camera modes.
   *
   * 'stage': a front arc with a slow sway (the button toggles the sway),
   * framed to the space the HUD leaves free, every cutout y-billboarded so
   * you always see faces. A drag looks around inside the arc.
   *
   * 'free' unlocks the orbit (full polar range, panning, much wider zoom) AND
   * turns billboarding off, so the cast holds its stage heading and you can fly
   * round to the side or behind them. That is the whole point: the figures are
   * extruded and layered, and none of that is visible while they pivot to face
   * you. Back to 'stage' glides home.
   */
  _setCamMode(mode, instant = false) {
    this.camMode = mode;
    const free = mode === 'free';
    this.cam?.setMode(mode, { instant });

    for (const sl of this.slots) {
      if (!sl?.rig) continue;
      sl.rig.faceCamera = !free;
      this._faceStage(sl.rig);
    }

    if (!instant) {
      this.ctx.ui.toast(free
        ? 'FREE CAMERA — drag to fly, right-drag to pan, scroll to zoom'
        : 'STAGE CAMERA');
    }
    this._syncCamButtons();
  }

  toggleAutoRotate() {
    this.autoRotate = !this.autoRotate;
    if (this.cam) this.cam.sway = this.autoRotate;
    if (this.autoRotate && this.camMode === 'free') {
      this.ctx.ui.toast('Camera sway is on — it resumes in STAGE camera');
    }
    this._syncCamButtons();
  }

  /** Face the audience, with a mild inward cheat like a real stage line-up. */
  _faceStage(rig) {
    const p = rig.group.position;
    rig.group.rotation.set(0, Math.atan2(-p.x, 12 - p.z) * 0.6, 0);
  }

  _syncCamButtons() {
    const cam = document.getElementById('cam-mode');
    const rot = document.getElementById('cam-rotate');
    if (cam) {
      cam.classList.toggle('active', this.camMode === 'free');
      cam.title = this.camMode === 'free' ? 'Free camera (click for stage)' : 'Stage camera (click to fly)';
      cam.setAttribute('aria-pressed', String(this.camMode === 'free'));
    }
    if (rot) {
      rot.classList.toggle('active', this.autoRotate);
      rot.title = this.autoRotate ? 'Camera sway on' : 'Camera sway off';
      rot.setAttribute('aria-pressed', String(this.autoRotate));
      rot.disabled = this.camMode === 'free';
    }
  }

  _buildCamSelect() {
    const wrap = document.getElementById('cam-select');
    if (!wrap || wrap.childElementCount) return;
    const mk = (id, icon, label) => {
      const b = document.createElement('button');
      b.id = id;
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.innerHTML = `<svg class="gi" aria-hidden="true"><use href="icons.svg#${icon}"></use></svg>`;
      wrap.appendChild(b);
      return b;
    };
    mk('cam-mode', 'gi-globe', 'Free camera').onclick =
      () => this._setCamMode(this.camMode === 'free' ? 'stage' : 'free');
    mk('cam-rotate', 'gi-refresh', 'Camera sway').onclick =
      () => this.toggleAutoRotate();
    this._syncCamButtons();
  }

  /** Show the original mod backdrop matching the current phase (SPRUNK MODE: the cute one). */
  _applyBackdrop() {
    if (!this.backdropMesh) return;
    const tex = (this._sprunkLook() && this.cuteTex)
      || (this.backdropTexs[this.phase - 1] ?? this.backdropTexs[0]);
    const mat = this.backdropMesh.material;
    if (mat.map !== tex) {
      mat.map = tex ?? null;
      // the cute wall is unlit daylight: held down so it does not blow out the neon room
      mat.color.set(!tex ? 0x6a6a70 : tex === this.cuteTex ? CUTE_DIM : 0xffffff);
      mat.needsUpdate = true;
    }
  }

  setPhase(p, instant = false) {
    p = Math.max(1, Math.min(4, p));
    if (p === this.phase && !instant) return;
    const goingDark = p > this.phase;
    this.phase = p;
    const { audio, engine, ui } = this.ctx;
    audio.setPhase(p);
    if (!instant) {
      audio.sfx(goingDark ? 'phasedown' : 'phaseup');
      // blackout dip while the world re-shapes itself
      engine.addTween((t) => {
        engine.grade.uniforms.uLift.value = -0.75 * Math.sin(Math.PI * Math.min(1, t));
      }, 1.1, { onDone: () => { engine.grade.uniforms.uLift.value = 0; } });
      ui.toast(PHASES[p - 1].name, 2800);
    }
    for (const sl of this.slots) {
      if (!sl?.rig) continue;
      this._retint(sl);
      sl.rig.setPhaseLook?.(p);         // original horror costumes at phase Ⅲ+
    }
    this._applyBackdrop();              // the mod's own wall for this phase
    this._syncPhaseButtons();
  }

  // ---------------- tint, mute, SOLO ----------------

  /** Silent in the mix: the player's own mute, or someone else holds the SOLO. */
  _effMuted(sl) {
    return sl.muted || (this._soloId !== null && sl.id !== this._soloId);
  }

  _tintFor(sl) {
    if (this._effMuted(sl)) return 'muted';
    if (this._sprunkLook() && SPRUNK_COMBO.includes(sl.id)) return 'gold';
    return PHASES[this.phase - 1].tint;
  }

  /** Tint plus rim: SPRUNK MODE's gold four also get a warm gold edge light. */
  _retint(sl) {
    const rig = sl?.rig;
    if (!rig) return;
    const tint = this._tintFor(sl);
    rig.setTint(tint);
    if (tint === 'gold') rig.setRim?.(GOLD_RIM, 1.1);
    else rig.setRim?.(...RIM_DEFAULT);
  }

  _retintAll() { for (const sl of this.slots) this._retint(sl); }

  /** Hand the channel the state it should have (only when it changes: a
   *  pending loop's scheduled fade-in must not be cancelled for nothing). */
  _applyMute(sl) {
    const { audio } = this.ctx;
    const eff = this._effMuted(sl);
    if (audio.isMuted(sl.id) !== eff) audio.setMuted(sl.id, eff);
  }

  _applySolo() {
    for (const sl of this.slots) {
      if (!sl) continue;
      this._applyMute(sl);
      this._retint(sl);
      this._syncCard(sl.id);
    }
  }

  /**
   * SOLO (right click, long press, S on a focused card): only this performer
   * sounds. It never touches the player's own mutes, so the horror lock and
   * the secret combo still read what the player set, and SOLO off brings the
   * mix back exactly as it was.
   */
  _toggleSolo(id) {
    const sl = this.slots.find((s) => s?.id === id);
    if (!sl) return;
    const on = this._soloId !== id;
    this._soloId = on ? id : null;
    if (on && sl.muted) sl.muted = false;         // soloing a muted performer brings them in
    this._applySolo();
    this.ctx.ui.toast(on
      ? `SOLO — ${this._name(id)} (${IS_TOUCH ? 'hold' : 'right-click'} again for everyone)`
      : 'Solo off — everyone back in the mix');
  }

  _clearSolo() {
    if (this._soloId === null) return;
    this._soloId = null;
    this._applySolo();
  }

  _syncPhaseButtons() {
    document.querySelectorAll('#phase-select button').forEach((b) => {
      const on = +b.dataset.phase === this.phase;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  _buildKitSelect() {
    const wrap = document.getElementById('kit-select');
    if (wrap.childElementCount) return;
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Sound kit');
    const kits = [
      { id: 'sprunki', name: 'SPRUNKI' },
      { id: 'classic', name: 'SYNTH' },
      ...(this.ctx.ui.kits ?? []),
    ];
    for (const k of kits) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = k.name;
      btn.dataset.kit = k.id;
      btn.classList.toggle('active', k.id === this.kitId);
      btn.setAttribute('aria-pressed', String(k.id === this.kitId));
      btn.onclick = () => this._switchKit(k.id);
      wrap.appendChild(btn);
    }
    // SYNC — snap every playing loop back to the top, together
    const sync = document.createElement('button');
    sync.type = 'button';
    sync.textContent = '⟳ SYNC';
    sync.className = 'sync-btn';
    sync.title = 'Restart all playing loops from the top, together';
    sync.onclick = () => {
      if (this.ctx.audio.resync()) {
        this.ctx.audio.sfx('click');
        this.ctx.ui.toast('Everyone from the top — SYNCED');
      } else {
        this.ctx.ui.toast('Nothing is playing yet');
      }
    };
    wrap.appendChild(sync);
    wrap.classList.toggle('hidden', kits.length < 2);
    this._frameDirty = true;
  }

  _syncKitButtons() {
    document.querySelectorAll('#kit-select button[data-kit]').forEach((b) => {
      const on = b.dataset.kit === this.kitId;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  // ---------------- share, save, record ----------------

  /** SHARE (link) · SAVE MIX (WAV) · REC (video, where the browser can). */
  _buildActions() {
    const wrap = document.getElementById('mix-actions');
    if (!wrap || wrap.childElementCount) return;
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', 'Your mix');
    const mk = (id, icon, label, fn) => {
      const b = document.createElement('button');
      b.id = id;
      b.type = 'button';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.innerHTML = `<svg class="gi" aria-hidden="true"><use href="icons.svg#${icon}"></use></svg>`;
      b.onclick = fn;
      wrap.appendChild(b);
      return b;
    };
    mk('mix-share', 'gi-share', 'Share this mix as a link', () => this._share());
    mk('mix-save', 'gi-download', 'Save the mix as a WAV file', () => this._saveMix());
    const rec = mk('mix-rec', 'gi-record', 'Record a video of the stage', () => this._toggleRecord());
    rec.insertAdjacentHTML('beforeend', '<span class="rec-time" aria-hidden="true"></span>');
    rec.classList.toggle('hidden', !canRecordVideo(this.ctx.engine.renderer.domElement));
    this._frameDirty = true;
  }

  _syncRecButton() {
    const b = document.getElementById('mix-rec');
    if (!b) return;
    const on = !!this._rec, armed = !!this._recArm;
    b.classList.toggle('rec-on', on);
    b.classList.toggle('armed', armed);
    const label = on ? 'Stop recording and save the video'
      : armed ? 'Recording starts on the next bar (click to cancel)'
      : 'Record a video of the stage';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(on || armed));
    b.querySelector('use')?.setAttribute('href', `icons.svg#${on ? 'gi-stop' : 'gi-record'}`);
    const time = b.querySelector('.rec-time');
    if (time) time.textContent = on ? clock(this._rec.elapsed) : '';
  }

  /** The mix as a link: the share sheet on phones, the clipboard elsewhere. */
  async _share() {
    const { ui } = this.ctx;
    if (!isSharedKit(this.kitId)) {
      ui.toast('Custom kits stay on this device — pick SPRUNKI or SYNTH to share a mix', 3200);
      return;
    }
    if (!this.slots.some(Boolean)) { ui.toast('Put someone on stage first'); return; }
    const code = this._mixCode();
    const url = `${location.origin}${location.pathname}#studio=${code}`;
    if (IS_TOUCH && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: SHARE_TITLE, text: 'Listen to my Sprunki mix', url });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;       // closed the sheet
      }
    }
    if (await copyText(url)) ui.toast('Mix link copied — paste it anywhere');
    else ui.toast(`Your mix link: ${location.host}${location.pathname}#studio=${code}`, 7000);
  }

  /** SAVE MIX: the loops as they sound now (mutes and SOLO included), as a WAV. */
  async _saveMix() {
    const { audio, ui } = this.ctx;
    if (this._bouncing) return;
    if (!audio.playing) { ui.toast('Put someone on stage first — SAVE MIX saves what plays'); return; }
    const btn = document.getElementById('mix-save');
    this._bouncing = true;
    btn?.classList.add('busy');
    ui.toast('Rendering your mix…', 6000);
    try {
      const blob = await audio.bounce({ loops: 4 });
      if (!blob) { ui.toast('Nothing to save — every performer is muted'); return; }
      const name = stampName('wav');
      const how = await saveFile(blob, name, { share: IS_TOUCH, title: SHARE_TITLE });
      ui.toast(how === 'shared' ? 'Mix shared' : `Saved ${name}`, 3200);
    } catch (e) {
      console.warn('bounce', e);
      ui.toast('The mix could not be rendered');
    } finally {
      this._bouncing = false;
      btn?.classList.remove('busy');
    }
  }

  /** REC: arm (the take starts on the next bar you hear), or stop and save. */
  _toggleRecord() {
    const { audio, ui } = this.ctx;
    if (this._rec) { this._stopRecording(); return; }
    if (this._recArm) {
      clearTimeout(this._recArm);
      this._recArm = null;
      this._syncRecButton();
      ui.toast('Recording cancelled');
      return;
    }
    if (!audio.ctx || audio.ctx.state !== 'running') {
      ui.toast('Turn the sound on first — tap anywhere on the stage');
      return;
    }
    let wait = 0;
    if (audio.playing) {
      const hb = audio.heardBeatPos;
      wait = (Math.ceil(hb / BEATS_PER_BAR) * BEATS_PER_BAR - hb) * audio.secPerBeat;
      if (wait < 0.08) wait = 0;
    }
    this._recArm = setTimeout(() => { this._recArm = null; this._startRecording(); }, wait * 1000);
    this._syncRecButton();
    if (wait > 0.3) ui.toast('Recording starts on the next bar…');
  }

  _startRecording() {
    const { engine, audio, ui } = this.ctx;
    if (!this._active) return;
    const med = engine.tier?.name === 'medium';
    const rec = new MixRecorder({
      canvas: engine.renderer.domElement, audio,
      fps: med ? 24 : 30, videoBits: med ? 4e6 : 8e6,
    });
    try {
      rec.start();
    } catch (e) {
      console.warn('record', e);
      document.getElementById('mix-rec')?.classList.add('hidden');
      this._frameDirty = true;
      ui.toast('This browser cannot record video — SAVE MIX saves the sound', 3600);
      this._syncRecButton();
      return;
    }
    rec.onerror = () => this._stopRecording({ failed: true });
    this._rec = rec;
    // a take keeps one picture size: the dynamic resolution holds still until
    // it ends (an MP4 track cannot change size; only a real resize, a turned
    // phone or a quality switch, still ends the take)
    this._dynWas = engine.dynamicResolution;
    engine.dynamicResolution = false;
    this._plate ??= new CreditPlate(this.camera, this.scene);
    this._plate.show(true);
    // a timer, not update(): it must also pause the take while the game is paused
    this._recTimer = setInterval(() => this._recTick(), 250);
    this._syncRecButton();
    ui.toast(`● REC — ${IS_TOUCH ? 'tap' : 'click'} ■ to stop and save (5 min max)`, 3200);
  }

  _recTick() {
    const rec = this._rec;
    if (!rec) return;
    const ac = this.ctx.audio.ctx;
    rec.setRunning(!!ac && ac.state === 'running' && !document.hidden);
    if (rec.elapsed >= REC_MAX) {
      this._stopRecording({ note: '5 minutes' });
      return;
    }
    // an MP4 (avc1) track cannot change size half-way (a phone turned, a
    // quality switch): the take so far is saved instead of broken
    const cv = this.ctx.engine.renderer.domElement;
    if (!rec.resizable && (cv.width !== rec.width || cv.height !== rec.height)) {
      this._stopRecording({ note: 'The picture changed size' });
      return;
    }
    this._syncRecButton();
  }

  async _stopRecording({ failed = false, note = '' } = {}) {
    const rec = this._rec;
    if (!rec) return;
    this._rec = null;
    if (this._dynWas !== undefined) {
      this.ctx.engine.dynamicResolution = this._dynWas;
      this._dynWas = undefined;
    }
    clearInterval(this._recTimer);
    this._recTimer = null;
    this._plate?.show(false);
    this._syncRecButton();
    const { ui } = this.ctx;
    const blob = await rec.stop();
    if (failed || !blob?.size) {
      ui.toast('The recording failed — SAVE MIX saves the sound', 3600);
      return;
    }
    const name = stampName(rec.ext);
    const how = await saveFile(blob, name, { share: IS_TOUCH, title: SHARE_TITLE });
    const done = how === 'shared' ? 'Video shared' : `Saved ${name}`;
    ui.toast(note ? `${note} — ${done}` : done, note ? 4200 : 3200);
  }

  /** Loading progress, with who is waiting to join. */
  _loadToast() {
    const pct = Math.round(this._loadPct * 100);
    const names = this._queued.map((id) => this._name(id));
    let who = '';
    if (names.length > 2) who = ` — ${names.length} performers join when ready`;
    else if (names.length) who = ` — ${names.join(' & ')} ${names.length > 1 ? 'join' : 'joins'} when ready`;
    this.ctx.ui.toast(`${this._loadLabel} — ${pct}%${who}`);
  }

  async _switchKit(kitId) {
    if (this._kitBusy || kitId === this.kitId) return;
    this._kitBusy = true;
    this._kitTarget = kitId;       // what _mixState() reports while the kit loads
    const { audio, ui } = this.ctx;
    const roster = document.getElementById('roster');
    const loading = (label) => {
      this._loadLabel = label;
      this._loadPct = 0;
      roster.style.setProperty('--load', '0');
      roster.classList.add('loading');
      this._loadToast();
    };
    const progress = (f) => {
      this._loadPct = f;
      roster.style.setProperty('--load', String(f));
      this._loadToast();
    };
    let ready = false, readyMsg = '';
    try {
      this._resetStage();
      if (kitId === 'classic') {
        await audio.setKit(null);
        if (!this._active) return;                 // player left mid-switch
        this.entries = classicEntries();
      } else if (kitId === 'sprunki') {
        const firstLoad = !audio._origCache;
        if (firstLoad) loading('Original sounds');
        const ok = await audio.setOriginalKit((f) => { if (firstLoad) progress(f); });
        if (!this._active) { await audio.setKit(null); return; }   // hand the session back clean
        this.entries = classicEntries();
        if (!ok) {
          readyMsg = 'Original sounds unavailable — using synth';
          await audio.setKit(null);
          kitId = 'classic';
        } else if (firstLoad) {
          readyMsg = 'THE ORIGINAL SOUNDS — straight from the mod';
        }
      } else {
        const def = (ui.kits ?? []).find((k) => k.id === kitId);
        if (!def) return;
        const firstLoad = !this._kitEntries.has(kitId);
        if (firstLoad) loading(def.name);
        const raw = await audio.setKit(def, (f) => { if (firstLoad) progress(f); });
        if (!this._active) { await audio.setKit(null); return; }   // player left mid-switch
        if (!this._kitEntries.has(kitId)) {
          const entries = raw.map((e, i) => ({ ...e, spec: makeCustomSpec(e.id, e.name, e.cat, i) }));
          this._kitEntries.set(kitId, entries);
          this._kitPortraits.set(kitId,
            renderPortraits(entries.map((e) => e.spec), 160, this.ctx.engine.renderer));
        }
        this.entries = this._kitEntries.get(kitId);
        if (!this.entries.length) {
          readyMsg = 'No loops in that kit fit the beat grid';
          await audio.setKit(null);
          this.entries = classicEntries();
          kitId = 'classic';
        } else {
          readyMsg = `${def.name} ready — ${this.entries.length} loops @ ${def.bpm} BPM`;
        }
      }
      // the session is up: now give it the phase. Doing this before the switch
      // (as enter() did) rendered the synth's phase set for nothing.
      audio.setPhase(this.phase);
      this.kitId = kitId;
      this._syncKitButtons();
      ready = true;
    } finally {
      this._kitBusy = false;
      roster.classList.remove('loading');
      if (!ready) this._clearQueue();
      // the player left mid-switch: the kit they chose stays their kit (enter()
      // parked 'classic' here only while the switch ran)
      if (!ready && !this._active) this.kitId = this._kitTarget;
    }
    this._buildRoster();
    this._afterKit(readyMsg);
  }

  /**
   * The kit is up: a mix waiting for it goes on stage, queued picks join
   * (on the spot they were dropped on, when it is free), together, and the
   * greeting is paid.
   */
  _afterKit(readyMsg = '') {
    const { audio, ui } = this.ctx;
    let msg = readyMsg;
    const mix = this._pendingMix;
    if (mix) {
      // a link for the other kit (or a switch that fell through): one more try
      if (mix.kit !== this.kitId && !mix.tried && this._kitExists(mix.kit)) {
        mix.tried = true;
        this._switchKit(mix.kit);                    // ends here again
        return;
      }
      this._pendingMix = null;
      const placed = this._applyMix(mix);
      if (mix.from === 'link') this._linkCode = this._mixCode();   // the link as this kit could play it
      const had = mix.slots.filter(Boolean).length;
      if (mix.from === 'link') {
        msg = placed ? `Mix loaded — ${placed} performer${placed > 1 ? 's' : ''} on stage` : 'That mix link has nobody this kit can play';
      } else if (placed) {
        msg = 'Your last mix is back';
      } else if (had) {
        msg = '';
      }
    }
    const queued = this._queued.splice(0);
    const joined = [];
    for (const id of queued) {
      if (!this.entries.some((e) => e.id === id) || this.slots.some((sl) => sl?.id === id)) continue;
      if (!audio.hasSound(id)) continue;
      const want = this._queuedSlot.get(id) ?? -1;
      const slot = want >= 0 && this.slots[want] === null ? want : this.slots.indexOf(null);
      if (slot < 0) break;
      this._add(id, slot, { quiet: true });
      joined.push(this._name(id));
    }
    this._queuedSlot.clear();
    for (const id of queued) this._syncCard(id);
    if (joined.length > 1 || (joined.length && mix)) audio.resync();   // they start together, from the top
    if (joined.length) {
      const who = joined.length > 2 ? `${joined.length} performers` : joined.join(' & ');
      msg = `${who} joined the mix`;
    } else if (this._greet && !this.slots.some(Boolean)) {
      msg = msg ? `${msg} — click a card to start` : 'Click a card to start the mix';
    }
    this._greet = false;
    if (msg) ui.toast(msg, mix ? 3200 : undefined);
  }

  _clearQueue() {
    const q = this._queued.splice(0);
    this._queuedSlot.clear();
    for (const id of q) this._syncCard(id);
  }

  /**
   * A pick while the kit loads: it joins when the sounds are ready (tap again
   * to take it back). A drop (keep) never takes it back; it only moves the
   * spot it wants.
   */
  _queue(id, { slot = -1, keep = false } = {}) {
    const i = this._queued.indexOf(id);
    if (i >= 0 && !keep) {
      this._queued.splice(i, 1);
      this._queuedSlot.delete(id);
    } else {
      if (i < 0) {
        if (this._queued.length >= SLOTS) { this.ctx.ui.toast('Stage is full — remove someone first'); return; }
        this._queued.push(id);
      }
      if (slot >= 0) {
        for (const [q, s] of this._queuedSlot) if (s === slot) this._queuedSlot.delete(q);
        this._queuedSlot.set(id, slot);
      }
    }
    this._syncCard(id);
    this._loadToast();
  }

  _kitExists(kitId) {
    return isCastKit(kitId) || (this.ctx.ui.kits ?? []).some((k) => k.id === kitId);
  }

  // ---------------- mixes: links, the saved mix ----------------

  /** The stage as a mix (kit, the phase the player chose, who stands where). */
  _mixState() {
    return {
      // mid-switch kitId is a placeholder ('classic' on entry): report where it is going
      kit: this._kitBusy ? this._kitTarget : this.kitId,
      phase: this._preHorror ?? this.phase,
      slots: this.slots.map((sl) => (sl ? { id: sl.id, muted: sl.muted } : null)),
    };
  }

  /** The stage as a code for links and saves; a custom kit encodes as an empty SPRUNKI stage. */
  _mixCode() { return encodeMix(this._mixState(), CAST_IDS, SLOTS); }

  /** The mix as it stands: waiting for its kit, live on stage, or kept from the last visit. */
  _liveMix() {
    return this._pendingMix ?? (this._active ? this._mixState() : this._restoreMix);
  }

  /** A link's mix the player has not changed (yet): someone else's work, not theirs. */
  _untouchedLink(mix = this._liveMix()) {
    return !!(this._linkCode && mix && encodeMix(mix, CAST_IDS, SLOTS) === this._linkCode);
  }

  /**
   * A link is about to take the stage: the mix the player had (unless that
   * was itself an untouched link) is kept, so opening a friend's link never
   * overwrites their own work. Once they change the link's mix it is theirs.
   */
  _holdOwnMix(link, current) {
    if (!this._untouchedLink(current)) this._ownMix = current ?? null;
    this._linkCode = encodeMix(link, CAST_IDS, SLOTS);
  }

  /** What the save and the next visit get: the live mix, or the player's own one behind an untouched link. */
  _mixToKeep(mix) {
    if (!this._ownMix || !this._untouchedLink(mix)) return mix;
    const { kit, phase, slots } = this._ownMix;
    return { kit, phase, slots, from: 'save' };
  }

  /**
   * Load a mix (from a link, or the one saved last time): switch to its kit,
   * then _afterKit puts it on stage. While a kit loads it waits its turn.
   */
  loadMix(mix) {
    if (!mix) return;
    if (!this._active) { this._restoreMix = mix; return; }
    if (!this._kitExists(mix.kit)) mix.kit = 'sprunki';
    this._pendingMix = mix;
    if (this._kitBusy) return;
    if (mix.kit !== this.kitId) this._switchKit(mix.kit);
    else this._afterKit();
  }

  /**
   * Put a mix on stage now (its kit is the live one): the phase first, quietly,
   * then everyone on their own spot with their mutes, BLACK and OWAKCX last so
   * the horror lock takes over the way it does live, then all from the top.
   */
  _applyMix(mix) {
    const { audio } = this.ctx;
    this._resetStage();
    if (mix.phase !== this.phase) this.setPhase(mix.phase, true);
    const late = (id) => (id === 'echo' || id === 'owakcx' ? 1 : 0);
    const list = mix.slots
      .map((s, i) => (s ? { ...s, i } : null))
      .filter(Boolean)
      .sort((a, b) => late(a.id) - late(b.id));
    let placed = 0;
    for (const { id, muted, i } of list) {
      if (i >= SLOTS || this.slots[i] || this.slots.some((sl) => sl?.id === id)) continue;
      if (!this.entries.some((e) => e.id === id) || !audio.hasSound(id)) continue;
      this._add(id, i, { quiet: true, muted });
      placed++;
    }
    if (placed > 1) audio.resync();
    return placed;
  }

  /** A #studio= link in the address bar that has not been read yet. */
  _takeHashMix() {
    const m = HASH_RE.exec(location.hash);
    if (!m) return null;
    let code = m[1];
    try { code = decodeURIComponent(code); } catch { /* keep it raw */ }
    // Back (the pause standard) returns to entries holding codes this visit
    // already read or wrote: that is history, not a new link to load
    if (this._hashKnown.has(code)) return null;
    this._hashKnown.add(code);
    const mix = decodeMix(code, CAST_IDS, SLOTS);
    if (!mix) { this.ctx.ui.toast('That mix link is broken'); return null; }
    mix.from = 'link';
    return mix;
  }

  /** Keep the address bar's link on the live mix (so a copied URL is the mix). */
  _syncHash() {
    if (this._pendingMix || this._kitBusy) return;
    const code = isSharedKit(this.kitId) && this.slots.some(Boolean) ? this._mixCode() : null;
    const want = code ? `#studio=${code}` : '';
    const has = HASH_RE.test(location.hash);
    if (want ? location.hash === want : !has) return;
    if (code) this._hashKnown.add(code);
    setHash(want);
  }

  // ---------------- stage management ----------------

  toggleCharacter(id) {
    if (this._kitBusy) { this._queue(id); return; }   // the kit is mid-switch: join when it is ready
    const slotIdx = this.slots.findIndex((sl) => sl?.id === id);
    if (slotIdx >= 0) { this._remove(slotIdx); return; }
    if (this.ctx.audio.hasSound && !this.ctx.audio.hasSound(id)) {
      this.ctx.ui.toast(`${this._name(id)} has no sound in this kit`);
      return;
    }
    const free = this.slots.findIndex((sl) => sl === null);
    if (free < 0) { this.ctx.ui.toast('Stage is full — drag a card onto a performer to swap them'); return; }
    this._add(id, free);
  }

  _add(id, slotIdx, { quiet = false, muted = false } = {}) {
    const spec = this.entries.find((e) => e.id === id)?.spec;
    if (!spec) return;
    // sound first — the character materialises milliseconds later
    const slot = {
      id, rig: null, muted, spawnTween: null, moveTween: null,
      col: new THREE.Color(spec.color), waitFrom: null, landed: false, flash: 0,
    };
    this.slots[slotIdx] = slot;
    this.ctx.audio.play(id);
    this._applyMute(slot);                         // a muted pick, or someone else holds the SOLO
    this.ctx.audio.sfx('pop');
    const pos = this.pedestals[slotIdx].pos;
    this.bursts.spawn(pos.clone().add(new THREE.Vector3(0, 1.4, 0)),
      { count: 30, colors: [spec.color, spec.accent, 0xffffff], speed: 3 });
    this._syncCard(id);
    if (!quiet) this.ctx.ui.toast(`${spec.name} joined the mix`);

    const finish = (rig) => {
      // the slot may have moved to another spot while the rig loaded
      const idx = this.slots.indexOf(slot);
      if (idx < 0 || !this._active) { disposeRig(rig); return; }   // removed while loading
      // strokes, glows and bitmap cards carry noShadow: one shadow draw per cutout
      rig.group.traverse((o) => {
        if (!o.isMesh) return;
        if (!o.userData.noShadow) o.castShadow = true;
        o.userData.charId = id;
      });
      rig.cameraRef = this.camera;                   // cutouts keep facing the orbiting camera
      rig.faceCamera = this.camMode !== 'free';       // …unless the player is flying around them
      rig.group.position.copy(this.pedestals[idx].pos);
      this._faceStage(rig);
      rig.group.scale.setScalar(0.001);
      this.scene.add(rig.group);
      slot.spawnTween = this.ctx.engine.addTween(
        (t) => rig.group.scale.setScalar(Math.max(0.001, t)), 0.55, { ease: easeOutBack });
      slot.rig = rig;
      if (this.phase > 1) rig.setPhaseLook?.(this.phase);
      this._retint(slot);
    };
    // the classic cast uses the original 2D costumes extruded to 3D; fallback: procedural
    const files = isCastKit(this.kitId) ? this._sprites?.[id] : null;
    if (files?.idle) {
      createSpriteRig(spec, files).then(finish).catch(() => finish(createSprunki(spec)));
    } else {
      finish(createSprunki(spec));
    }
  }

  _remove(slotIdx) {
    const sl = this.slots[slotIdx];
    if (!sl) return;
    this.ctx.audio.stop(sl.id);
    sl.spawnTween?.cancel();
    sl.moveTween?.cancel();
    sl.moveTween = null;
    const rig = sl.rig;
    if (rig) {
      const from = rig.group.scale.x;
      this.ctx.engine.addTween((t) => rig.group.scale.setScalar(Math.max(0.001, from * (1 - t))), 0.3, {
        onDone: () => { this.scene.remove(rig.group); disposeRig(rig); },
      });
    }
    const cd = this.pedestals[slotIdx].countdown;
    cd.visible = false;
    this.slots[slotIdx] = null;
    this._syncCard(sl.id);
    if (sl.id === this._soloId) this._clearSolo();  // the soloist left: everyone back in
  }

  _toggleMute(slotIdx) {
    const sl = this.slots[slotIdx];
    if (!sl) return;
    sl.muted = !sl.muted;
    if (sl.muted && sl.id === this._soloId) {       // muting the soloist ends the SOLO
      this._clearSolo();
      return;
    }
    this._applyMute(sl);
    this._retint(sl);
    this._syncCard(sl.id);
  }

  clearStage() {
    for (let i = 0; i < SLOTS; i++) this._remove(i);
  }

  /** An empty stage, with BLACK's horror lock released properly on the way. */
  _resetStage() {
    if (this._preHorror !== null) {
      const back = this._horrorBack();
      this._preHorror = null;
      if (this.phase !== back) this.setPhase(back, true);
    }
    this.clearStage();
    this._endSprunk();
    this._sprunkCooldown = false;       // an empty stage has no combo left to break
  }

  /** Pause panel RESTART: an empty stage. Kit, phase and camera are settings
   *  the player picked, not part of the take, so they stay. A recording keeps
   *  running: it is the player's take, and they stop it. */
  restart() {
    this._pendingMix = null;
    this._clearQueue();
    this.clearStage();
    this._endSprunk();
  }

  // ---------------- input ----------------

  _slotFromEvent(e) {
    _ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(_ndc, this.camera);   // the view offset is in the projection
    const meshes = [];
    // only the costume on show: hidden flip-book frames are not a hitbox
    for (const sl of this.slots) if (sl?.rig) sl.rig.group.traverseVisible((o) => { if (o.isMesh) meshes.push(o); });
    const hit = this.raycaster.intersectObjects(meshes, false)[0];
    if (!hit) return -1;
    const id = hit.object.userData.charId;
    return this.slots.findIndex((sl) => sl?.id === id);
  }

  /** A tap on a performer: single = mute, double = remove. */
  _handleTap(sl) {
    if (this._clickT !== null) {
      clearTimeout(this._clickT);
      this._clickT = null;
      const older = this._clickSl;
      if (older === sl) { const i = this.slots.indexOf(sl); if (i >= 0) this._remove(i); return; }
      const j = this.slots.indexOf(older);
      if (j >= 0) this._toggleMute(j);            // resolve the older pending tap first
    }
    this._clickSl = sl;
    this._clickT = setTimeout(() => {
      this._clickT = null;
      const i = this.slots.indexOf(sl);
      if (i >= 0) this._toggleMute(i);
    }, 260);
  }

  _cancelTap() {
    if (this._clickT !== null) clearTimeout(this._clickT);
    this._clickT = null;
  }

  /**
   * A press on the canvas. Empty stage belongs to the camera (orbit, fly).
   * A press on a performer is the performer's: tap = mute, double tap =
   * remove, hold (touch) = SOLO, drag = carry them onto another spot (swap)
   * or down onto the roster (off the stage). The camera sits the carry out.
   */
  _stageDown(e) {
    this._lastPointer = e.pointerType;
    if (e.button === 2) { this._rDown = { x: e.clientX, y: e.clientY }; return; }
    if (e.button !== 0 || this._stageGesture || this._cardGesture) return;
    const idx = this._slotFromEvent(e);
    if (idx < 0) return;
    const sl = this.slots[idx];
    this.cam.enabled = false;                      // the orbit already saw the press: freeze it
    const g = { pid: e.pointerId, x: e.clientX, y: e.clientY, moved: false, ghost: null, held: false, timer: null };
    this._stageGesture = g;
    const rosterTop = () => document.getElementById('roster').getBoundingClientRect().top;
    if (e.pointerType !== 'mouse') {               // a mouse has the right button for SOLO
      g.timer = setTimeout(() => {
        g.timer = null;
        if (this._stageGesture !== g || g.moved) return;
        g.held = true;
        this._toggleSolo(sl.id);
      }, LONG_PRESS_MS);
    }
    const cleanup = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', cancel);
      clearTimeout(g.timer);
      g.ghost?.remove();
      this._stageGesture = null;
      this._cancelDrag = null;
      this._dropTarget = -1;
      this._dropRemove = -1;
      if (this._active) this.cam.enabled = true;
    };
    const move = (ev) => {
      if (ev.pointerId !== g.pid) return;
      const d = Math.hypot(ev.clientX - g.x, ev.clientY - g.y);
      if (d > 8) { g.moved = true; clearTimeout(g.timer); }
      if (!g.ghost && d > 12 && !g.held && this.slots.includes(sl)) {
        g.ghost = this._makeGhost(sl.id);
        this._dropCol.copy(sl.col);
      }
      if (!g.ghost) return;
      g.ghost.style.left = `${ev.clientX}px`;
      g.ghost.style.top = `${ev.clientY}px`;
      const off = ev.clientY > rosterTop() - 10;   // over the roster: back in the box
      g.ghost.classList.toggle('drop-remove', off);
      this._dropRemove = off ? this.slots.indexOf(sl) : -1;
      this._dropTarget = off ? -1 : this._slotAtScreen(ev.clientX, ev.clientY);
    };
    const up = (ev) => {
      if (ev.pointerId !== g.pid) return;
      const carried = !!g.ghost;
      const off = carried && ev.clientY > rosterTop() - 10;
      const target = carried && !off ? this._slotAtScreen(ev.clientX, ev.clientY) : -1;
      cleanup();
      const from = this.slots.indexOf(sl);
      if (g.held || from < 0) return;
      if (carried) {
        if (off) {
          this._remove(from);
          this.ctx.ui.toast(`${this._name(sl.id)} left the stage`);
        } else if (target >= 0 && target !== from) {
          this._moveSlot(from, target);
        }
      } else if (!g.moved) {
        this._handleTap(sl);
      }
    };
    const cancel = (ev) => { if (ev.pointerId === g.pid) cleanup(); };
    this._cancelDrag = cleanup;
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', cancel);
  }

  /** Right click on a performer: SOLO. A right-drag pan (FREE camera) is not a click. */
  _stageContext(e) {
    e.preventDefault();
    if (this._lastPointer && this._lastPointer !== 'mouse') return;   // touch: the hold does it
    if (this._rDown && Math.hypot(e.clientX - this._rDown.x, e.clientY - this._rDown.y) > 6) return;
    this._rDown = null;
    const idx = this._slotFromEvent(e);
    if (idx >= 0) this._toggleSolo(this.slots[idx].id);
  }

  // ---------------- enter / exit ----------------

  enter() {
    this._active = true;
    if (!this._built) this._build();
    if (!this._sprites) {
      loadSpriteManifest().then((m) => {
        this._sprites = m;
        if (this._active && isCastKit(this.kitId)) this._buildRoster();   // swap cards to the real 2D sprites
      });
    }
    // what goes on stage: a #studio= link beats the mix saved last time (which
    // is kept as the player's own until they change the link's mix)
    this._hashKnown.clear();
    const link = this._takeHashMix();
    if (link) this._holdOwnMix(link, this._restoreMix);
    const mix = link ?? this._restoreMix;
    this._restoreMix = null;
    if (mix) {
      if (!this._kitExists(mix.kit)) mix.kit = 'sprunki';
      this._pendingMix = mix;
      this.kitId = mix.kit;
      this.phase = mix.phase;        // the audio gets it once the kit's session is up
      this._applyBackdrop();
    }
    if (this.kitId === 'classic') this.entries = classicEntries();
    this._greet = true;
    this._buildRoster();
    this._buildKitSelect();
    this._syncKitButtons();
    this._buildPhaseSelect();
    this._buildCamSelect();
    this._buildActions();
    this._syncRecButton();
    this._syncPhaseButtons();
    this._lockedUI = null;
    this._hashT = 0;
    // restore the previously chosen kit's audio session (cache makes this
    // instant); the audio phase is applied once that session is up
    if (this.kitId !== 'classic') {
      const target = this.kitId;
      this.kitId = 'classic';
      this._switchKit(target);
    } else {
      this.ctx.audio.setPhase(this.phase);
    }
    const { engine } = this.ctx;
    engine.setScene(this.scene, this.camera);
    engine.grade.uniforms.uVignette.value = 1.15;
    document.getElementById('hud-mixer').classList.remove('hidden');

    if (!this.cam) {
      this.cam = new StageCamera(this.camera, engine.renderer.domElement);
      this.controls = this.cam.controls;          // seam: the OrbitControls instance
    }
    this.cam.sway = this.autoRotate;
    this.cam.enabled = true;
    this._setCamMode(this.camMode, true);
    this._applyQuality(engine.tier);
    this._offQuality?.();
    this._offQuality = engine.onQuality((tier) => this._applyQuality(tier));
    this._reframe();
    this.cam.placeHome();
    this._onResize = () => { this._frameDirty = true; };
    addEventListener('resize', this._onResize);
    document.fonts?.ready?.then(() => { this._frameDirty = true; });

    // presses on performers (tap, hold, carry) and right-click SOLO; the
    // orbit controls keep every press on empty stage
    const canvas = engine.renderer.domElement;
    this._onPointerDown = (e) => this._stageDown(e);
    this._onContext = (e) => this._stageContext(e);
    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('contextmenu', this._onContext);
    // a mix link pasted into the address bar while the studio is open
    this._onHash = () => {
      const m = this._takeHashMix();
      if (!m) return;
      this._holdOwnMix(m, this._liveMix());
      this.loadMix(m);
    };
    addEventListener('hashchange', this._onHash);
    this._onKey = (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;   // Ctrl+P prints, Ctrl+1 switches tabs
      if (!document.getElementById('help-panel').classList.contains('hidden')) return;
      if (e.code === 'KeyP') {
        if (this._horrorLocked()) this.ctx.ui.toast('BLACK controls the dark — remove them first');
        else this.setPhase(this.phase % 4 + 1);
        return;
      }
      const n = DIGITS[e.code];
      if (n === undefined || !this.entries[n]) return;
      const id = this.entries[n].id;
      if (e.shiftKey) {                               // Shift+digit: mute / unmute that performer
        const idx = this.slots.findIndex((sl) => sl?.id === id);
        if (idx >= 0) this._toggleMute(idx);
        return;
      }
      this.toggleCharacter(id);
    };
    addEventListener('keydown', this._onKey);
    if (!this._kitBusy) this._afterKit();
  }

  exit() {
    this._active = false;
    this._cancelDrag?.();
    // the take ends with the visit and is saved; an armed one never starts
    clearTimeout(this._recArm);
    this._recArm = null;
    if (this._rec) this._stopRecording();
    clearTimeout(this._fanfareT);
    this._fanfareT = null;
    document.getElementById('hud-mixer').classList.add('hidden');
    const canvas = this.ctx.engine.renderer.domElement;
    canvas.removeEventListener('pointerdown', this._onPointerDown);
    canvas.removeEventListener('contextmenu', this._onContext);
    removeEventListener('hashchange', this._onHash);
    removeEventListener('keydown', this._onKey);
    removeEventListener('resize', this._onResize);
    this._offQuality?.();
    this._offQuality = null;
    this._cancelTap();
    this.cam.finish();
    this.cam.enabled = false;
    // the mix comes back on the next visit (and is what serialize() saved);
    // a link left untouched hands back the player's own mix instead
    this._restoreMix = this._mixToKeep(this._pendingMix ?? { ...this._mixState(), from: 'save' });
    this._linkCode = null;
    this._ownMix = null;
    this._pendingMix = null;
    this._clearQueue();
    this._soloId = null;
    // BLACK leaves with the stage: hand the phase back to the one the player
    // chose, or the next visit opens with a phase-up whoosh and blackout
    if (this._preHorror !== null) {
      this.phase = this._horrorBack();
      this._preHorror = null;
      this._syncPhaseButtons();
      this._applyBackdrop();
    }
    this.clearStage();
    this._endSprunk();
    this.keyLight.target.position.copy(this._keyAim.set(0, 0, -2));
    this.keyLight.angle = 0.7;
    // the live link leaves the address bar with the studio: now, and again
    // after main.js's back-trap pop lands on the entry the page opened with
    if (HASH_RE.test(location.hash)) setHash('');
    const strip = () => { if (!this._active && HASH_RE.test(location.hash)) setHash(''); };
    addEventListener('popstate', strip, { once: true });
    setTimeout(() => removeEventListener('popstate', strip), 1500);
    this.ctx.audio.setKit(null);   // other modes always run on the classic 112 BPM session
    this.ctx.audio.setPhase(1);
    // hand the post pipeline back in daylight condition
    this.ctx.engine.resetLook();
  }

  /** Escape cancels a drag in flight (card or performer) instead of pausing. */
  onEscape() {
    if (!this._cancelDrag) return false;
    this._cancelDrag();
    return true;
  }

  /** The pause card says so while a take is being recorded. */
  get pauseHint() {
    return this._rec ? 'RESTART: clears the stage. Kit and phase stay. The recording is paused.' : undefined;
  }

  /** The menu card's IN PROGRESS chip: there is a mix to come back to. */
  get inProgress() {
    if (this._active) return this.slots.some(Boolean);
    return !!(this._pendingMix ?? this._restoreMix)?.slots.some(Boolean);
  }

  /**
   * Saved as 'mode:mixer': the mix as a code (never a custom kit: that
   * encodes as an empty SPRUNKI stage), plus the camera the player chose.
   */
  serialize() {
    const mix = this._mixToKeep(this._liveMix() ?? this._mixState());
    return { v: 1, mix: encodeMix(mix, CAST_IDS, SLOTS), cam: this.camMode, sway: this.autoRotate };
  }

  deserialize(o) {
    if (!o || o.v !== 1) return;
    const mix = decodeMix(o.mix, CAST_IDS, SLOTS);
    if (mix) {
      mix.from = 'save';
      this._restoreMix = mix;
    }
    if (o.cam === 'stage' || o.cam === 'free') this.camMode = o.cam;
    if (typeof o.sway === 'boolean') this.autoRotate = o.sway;
  }

  // ---------------- SPRUNK MODE ----------------

  /**
   * The authentic Sprunki mechanic: BLACK on stage drags everything
   * into horror mode (phase Ⅲ). BLACK together with OWAKCX → phase Ⅳ.
   * Removing them restores the phase you were in before (I or II; under
   * ?sound=next a manual Ⅳ also stays Ⅳ and a manual Ⅲ/Ⅳ comes back).
   */
  _checkHorror() {
    if (!isCastKit(this.kitId)) return;
    const on = (id) => this.slots.some((sl) => sl?.id === id && !sl.muted);
    const black = on('echo');
    if (black) {
      if (this._preHorror === null) this._preHorror = this.phase;
      // ?sound=next: a manual IV stays IV. By default BLACK pulls every mix
      // to III, as it always did (the owner has not heard the new rule yet)
      const deep = this.ctx.audio.soundNext ? Math.max(3, this._preHorror) : 3;
      const target = on('owakcx') ? 4 : deep;
      if (this.phase !== target) {
        const entering = this.phase < 3;
        this.setPhase(target);
        if (target === 4) this.ctx.ui.toast('BLACK & OWAKCX — THE VOID OPENS', 3200);
        else if (entering) this.ctx.ui.toast('BLACK HAS ENTERED — HORROR MODE', 3200);
      }
    } else if (this._preHorror !== null) {
      const back = this._horrorBack();
      this._preHorror = null;
      if (this.phase !== back) this.setPhase(back);
    }
  }

  /**
   * The phase BLACK hands back on leaving: the one the player chose. By
   * default a manual III or IV is not handed back (the mix stays where the
   * horror left it, as it always did); ?sound=next hands it back too.
   */
  _horrorBack() {
    const back = this._preHorror;
    return back >= 3 && !this.ctx.audio.soundNext ? this.phase : back;
  }

  /**
   * SPRUNK MODE's look, phases I-II on the cast kits: the mod's own unused
   * 'cute' wall behind the line-up and the four combo performers in gold,
   * hopping together on every beat. The dark phases keep their horror.
   */
  _sprunkLook() {
    return this.sprunk > 0 && isCastKit(this.kitId) && this.phase <= 2;
  }

  _checkSprunk() {
    if (!isCastKit(this.kitId)) return;   // the secret combo lives with the classic cast
    const activeUnmuted = new Set(
      this.slots.filter((sl) => sl && !sl.muted).map((sl) => sl.id));
    const combo = SPRUNK_COMBO.every((id) => activeUnmuted.has(id));
    if (combo && this.sprunk <= 0 && !this._sprunkCooldown) {
      const { audio } = this.ctx;
      this.sprunk = LOOP_LEN * 2;
      this._sprunkOn = true;
      this._sprunkCooldown = true;
      // the synthesized bonus lead lives on the 112 BPM synth grid — over the
      // original 100 BPM recordings we celebrate with fanfare + visuals instead
      if (this.kitId === 'classic') {
        this.sprunkHandle = audio.playLoopRaw('bonus', 0.5);
      } else {
        this.sprunkHandle = null;
        if (audio.soundNext && audio.playing) this._fanfareOnBar();
        else audio.sfx('win');
      }
      document.getElementById('bonus-banner').classList.remove('hidden');
      this.ctx.engine.pulse(1.2, 0.5);
      this.ctx.ui.toast('★ SECRET COMBO — SPRUNK MODE ★', 3500);
      for (const ped of this.pedestals) {
        this.bursts.spawn(ped.pos.clone().add(new THREE.Vector3(0, 2.4, 0)),
          { count: 40, colors: [0xffd76e, 0xff4d6d, 0x7c6cff, 0x4dd8ff], speed: 5 });
      }
      this._applyBackdrop();
      this._retintAll();
    }
    if (!combo) this._sprunkCooldown = false;
    if (this.sprunk > 0 && !combo) this._endSprunk();
  }

  /**
   * ?sound=next: the fanfare lands on the next bar of the mix (the sfx starts
   * 10 ms after its call). audio.sfx has no start time of its own yet, so a
   * timer carries it there; a few ms of timer jitter stays inside the attack.
   */
  _fanfareOnBar() {
    const { audio } = this.ctx;
    const beat = audio.beatPos;
    const wait = (Math.ceil(beat / BEATS_PER_BAR) * BEATS_PER_BAR - beat) * audio.secPerBeat;
    clearTimeout(this._fanfareT);
    this._fanfareT = setTimeout(() => {
      this._fanfareT = null;
      if (this._active && this.sprunk > 0) audio.sfx('win');
    }, Math.max(0, wait * 1000 - 10));
  }

  _endSprunk() {
    clearTimeout(this._fanfareT);
    this._fanfareT = null;
    if (!this._sprunkOn && !this.sprunkHandle) return;
    this._sprunkOn = false;
    this.sprunk = 0;
    this.sprunkHandle?.stop();
    this.sprunkHandle = null;
    document.getElementById('bonus-banner').classList.add('hidden');
    this._applyBackdrop();                // back to the phase's own wall
    this._retintAll();
  }

  // ---------------- per-frame ----------------

  update(dt) {
    if (!this._built) return;
    const { engine, audio } = this.ctx;
    const t = engine.time;
    // the engine applies a resize after this frame's update, so a change of
    // aspect shows up here one frame later and the fit runs again
    if (this._frameDirty || this.camera.aspect !== this.cam.framedAspect
        || this.camera.fov !== this.cam.framedFov) this._reframe();
    this.cam.update(dt, { sprunk: this.sprunk > 0 });

    // ---- phase morph: everything glides toward the current phase's palette ----
    const cfg = PHASES[this.phase - 1];
    const k = clamp(dt * 2.2, 0, 1);
    this.scene.fog.color.lerp(cfg.fogC, k);
    this.scene.background.lerp(cfg.fogC, k);
    this.scene.fog.density = lerp(this.scene.fog.density, cfg.fogD, k);
    this.hemi.intensity = lerp(this.hemi.intensity, cfg.hemi, k);
    this.hemi.color.lerp(cfg.hemiC, k);
    this.keyLight.intensity = lerp(this.keyLight.intensity, cfg.key, k);
    this.dust.points.material.color.lerp(cfg.dustC, k);
    const g = engine.grade.uniforms;
    engine.setSaturationBase(lerp(engine.saturationBase, cfg.sat, k));
    g.uContrast.value = lerp(g.uContrast.value, cfg.contrast, k);
    g.uVignette.value = lerp(g.uVignette.value, cfg.vig, k);
    g.uGrain.value = lerp(g.uGrain.value, cfg.grain, k);
    g.uCA.value = lerp(g.uCA.value, cfg.ca, k);
    engine.bloomExtra = lerp(engine.bloomExtra, cfg.bloom, k);
    // void phase: irregular cold strobe
    if (this.phase === 4 && Math.random() < dt * 0.55) {
      this._strobe = 1;
      engine.pulse(0.18);
    }
    this._strobe = Math.max(0, this._strobe - dt * 6);

    const energy = audio.getEnergy();
    const beat = audio.heardBeatPos ?? audio.beatPos;   // visuals on what the ear hears (Bluetooth lag)
    const beatFrac = beat % 1;
    const pulse = Math.pow(1 - beatFrac, 2.2);
    const playing = audio.playing;

    // beat kick on the downbeat
    const beatInt = Math.floor(beat);
    if (playing && beatInt !== this._lastBeat) {
      this._lastBeat = beatInt;
      engine.pulse(0.16 + energy.bass * 0.3, this.sprunk > 0 ? 0.12 : 0);
    }

    this._updateSlots(dt, cfg, { beat, energy, pulse, playing, t });

    // SOLO: the key light swings onto the soloist and closes to a spot
    const soloIdx = this._soloId === null ? -1 : this.slots.findIndex((sl) => sl?.id === this._soloId);
    if (soloIdx >= 0) this._keyAim.copy(this.pedestals[soloIdx].pos).setY(0);
    else this._keyAim.set(0, 0, -2);
    this.keyLight.target.position.lerp(this._keyAim, k);
    this.keyLight.angle = lerp(this.keyLight.angle, soloIdx >= 0 ? 0.17 : 0.7, k);

    // EQ wall
    this.eqWall.update(dt, audio.getSpectrum(), {
      hue: cfg.eqHue, span: cfg.eqSpan, dim: cfg.dim, dark: this.phase >= 3 ? 0x050205 : 0x0a0b16, t,
    });

    // portal hue drift + light beams
    this.portal.material.color.setHSL(
      (cfg.portalHue + t * cfg.portalDrift + energy.bass * 0.05 * cfg.dim) % 1,
      0.85, (0.5 + energy.bass * 0.2) * cfg.dim);
    const sweep = 0.6 - this.phase * 0.08;
    for (let i = 0; i < this.cones.length; i++) {
      const cone = this.cones[i];
      const spot = this.spots[i];
      cone.material.uniforms.uTime.value = t;
      cone.material.uniforms.uColor.value.lerp(cfg.coneC[i], k);
      const strobeBoost = i === 3 ? this._strobe : 0;
      // the beams now reach the floor and fall behind the line-up, so they
      // carry less per pixel than the old lamp shades did
      cone.material.uniforms.uOpacity.value = BEAM_K *
        ((playing ? 0.08 + energy.mid * 0.22 + pulse * 0.06 : 0.05) * (0.4 + cfg.dim * 0.6) + strobeBoost * 0.25);
      // the floor pool sweeps; the beam is re-aimed from the lamp to follow it
      const home = this._spotHome[i];
      spot.target.position.set(
        home.x + Math.sin(t * sweep + i * 1.7) * 3.8,
        0,
        home.z + Math.sin(t * sweep * 0.7 + i * 2.3) * 1.3);
      aimLightCone(cone, spot.position, spot.target.position, { radius: BEAM_R });
      spot.color.lerp(cfg.coneC[i], k);
      spot.intensity = ((playing ? 70 + energy.level * 320 : 40) * cfg.dim) + strobeBoost * 900;
    }

    // horror + SPRUNK MODE lifecycle
    this._checkHorror();
    this._syncPhaseLock();
    this._checkSprunk();
    if (this.sprunk > 0) {
      this.sprunk -= dt;
      if (Math.random() < dt * 4) {
        this.bursts.spawn(new THREE.Vector3(rand(-7, 7), rand(5, 9), rand(-8, 0)),
          { count: 24, colors: [0xffd76e, 0xff4d6d, 0x7c6cff, 0x4dd8ff], speed: 3, gravity: -4 });
      }
      if (this.sprunk <= 0) this._endSprunk();
    }

    // the address bar's link follows the mix; the credit plate its corner
    this._hashT -= dt;
    if (this._hashT <= 0) {
      this._hashT = 0.5;
      this._syncHash();
    }
    if (this._rec) this._plate?.update();

    this.dust.update(dt);
    this.bursts.update(dt);
  }

  /**
   * Performers dance, rings pulse — and a performer whose loop has not come
   * in yet (it waits for its next phrase) shows a countdown arc on its
   * pedestal instead of pulsing along as if it were already playing. The
   * spot a drag would land on lights up in the dragged performer's colour
   * (its occupant hops, about to be replaced); SPRUNK MODE's gold four hop
   * together, landing on every beat.
   */
  _updateSlots(dt, cfg, { beat, energy, pulse, playing, t }) {
    const { audio } = this.ctx;
    const now = audio.ctx ? audio.now : 0;
    const latency = audio.outputLatency ?? 0;
    const sprunk = this._sprunkLook();
    const beatFrac = beat % 1;
    for (let i = 0; i < SLOTS; i++) {
      const sl = this.slots[i];
      const ped = this.pedestals[i];
      const { ring, countdown } = ped;
      const hot = i === this._dropTarget;
      if (!sl) {
        countdown.visible = false;
        if (hot) {
          ring.material.emissive.copy(this._dropCol);
          ring.material.emissiveIntensity = (2.4 + Math.sin(t * 12) * 0.6) * Math.max(cfg.dim, 0.7);
        } else {
          ring.material.emissive.set(this.phase >= 3 ? 0x8a0f1a : 0x7c6cff);
          ring.material.emissiveIntensity = (0.35 + Math.sin(t * 2 + i) * 0.15) * cfg.dim;
        }
        continue;
      }
      const silent = this._effMuted(sl);
      const level = (playing && !silent) ? audio.getChannelLevel(sl.id) : 0;
      sl.rig?.update(dt, {
        anim: silent || !playing ? 'idle' : 'dance',
        beat, energy: energy.level, level,
      });
      // hops: the occupant of a drop target, and the gold four in SPRUNK MODE
      if (sl.rig && !sl.moveTween) {
        let hop = hot ? 0.18 * Math.abs(Math.sin(t * 9)) : 0;
        if (sprunk && playing && !silent && SPRUNK_COMBO.includes(sl.id)) {
          hop = Math.max(hop, 0.34 * 4 * beatFrac * (1 - beatFrac));
        }
        sl.rig.group.position.y = ped.pos.y + hop;
      }
      _col.copy(sl.col);
      if (this.phase >= 3) _col.lerp(HORROR_RED, 0.65);
      ring.material.emissive.copy(_col);

      // entry countdown (heard time: the loop starts at startAt + output latency)
      const ch = audio.channels?.get(sl.id);
      const left = ch?.startAt ? ch.startAt + latency - now : 0;
      // only a wait you would notice gets an arc (not the first performer's few ms)
      if (!sl.landed && (left > 0.25 || (sl.waitFrom !== null && left > 0))) {
        sl.waitFrom ??= now;
        const total = Math.max(0.05, ch.startAt + latency - sl.waitFrom);
        countdown.visible = true;
        countdown.material.uniforms.uProgress.value = clamp(1 - left / total, 0, 1);
        countdown.material.uniforms.uColor.value.copy(_col).multiplyScalar(1.6 * (0.4 + cfg.dim * 0.6));
        ring.material.emissiveIntensity = 0.25 * cfg.dim;
        continue;
      }
      if (!sl.landed) {
        sl.landed = true;
        countdown.visible = false;
        if (sl.waitFrom !== null) {                  // it waited: make the entrance land
          sl.flash = 1;
          this.bursts.spawn(ped.pos.clone().add(_v3.set(0, 0.3, 0)),
            { count: 18, colors: [sl.col.getHex(), 0xffffff], speed: 2.4 });
        }
      }
      sl.flash = Math.max(0, sl.flash - dt * 2.5);
      ring.material.emissiveIntensity =
        (silent ? 0.15 : 0.8 + pulse * 2.6 * (playing ? 1 : 0) + sl.flash * 4
          + (sl.id === this._soloId ? 1.2 : 0)) * cfg.dim;
      if (hot) {                                     // about to be replaced (or swapped)
        ring.material.emissive.copy(this._dropCol);
        ring.material.emissiveIntensity = (2.4 + Math.sin(t * 12) * 0.6) * Math.max(cfg.dim, 0.7);
      } else if (i === this._dropRemove) {           // carried down to the roster: leaving
        ring.material.emissive.copy(HORROR_RED);
        ring.material.emissiveIntensity = 2.2 * Math.max(cfg.dim, 0.7);
      }
    }
  }
}
