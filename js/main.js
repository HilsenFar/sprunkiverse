// ============================================================
//  JASON'S SPRUNKIVERSE — boot, menu, mode switching
// ============================================================
import * as THREE from 'three';
import { IS_TOUCH, clamp } from './core/utils.js';
import { Engine } from './core/engine.js';
import { store } from './core/save.js';
import { AudioEngine } from './audio.js';
import { CHARACTERS, CHARACTERS_EXTRA, JASON_SPEC, renderPortraits } from './characters.js';
// a namespace import: the quality hook below is optional, never a hard link
import * as sprites from './sprites3d.js';
import { MenuStage } from './modes/menu.js';
import { GodMode } from './modes/god.js';
import { AquariumMode } from './modes/aquarium.js';
import { MixerMode } from './modes/mixer.js';
import { WarsMode } from './modes/wars.js';

const $ = (id) => document.getElementById(id);

const HELP = {
  menu: [
    '<b>GOD MODE</b> — raise a society. Bless it. Or not.',
    '<b>SEA-SPRUNKIES</b> — an aquarium. Interaction is forbidden (you may look around).',
    '<b>STUDIO</b> — the real Sprunki stage: 20 original sounds, dark phases, secret combos.',
    '<b>SPRUNKI WARS</b> — a real-time strategy skirmish: raise a band, wage war on THE STATIC.',
  ],
  god: [
    '<b>Drag</b> to orbit · <b>right-drag / two fingers</b> to pan · <b>scroll / pinch</b> to zoom · <b>double-click</b> the island with 👁 LOOK to fly there · <b>H</b> or ⌂ HOME flies back to the camp.',
    'Your tribe works on its own: <b>gatherers</b> bring food, <b>lumberjacks</b> chop trees for wood, <b>vibe keepers</b> dance faith into existence at totems, drums, speakers and stages. The music buildings multiply their faith.',
    'Villagers <b>ripen at their craft</b>: stick with one job and they climb gatherer → journeyman → <b>maestro</b> (glowing gold, faster, with a bonus each cycle). The pop chip reads <b>pop / cap</b> ★maestros. Huts and houses raise the cap.',
    '<b>Advance through 4 ages</b>: Stone Groove → Bronze Beat → Electric → Neon. The <b>⏫ checklist</b> under the stats shows what the next age still needs.',
    '<b>🛕 GROOVE TEMPLE</b> (Age Ⅱ): open its rites with 📜 RITES or <b>T</b>. A rite drains faith while it runs. The <b>💎 Neon Monument</b> needs one tier-Ⅲ rite.',
    '<b>Wrath</b> (bolt → plague → meteor) also strikes your own people and raises <b>fear</b>; blessings raise <b>love</b>. On touch, wrath and buildings take two taps: aim, then confirm. <b>🛡 ANTHEM</b> shields a villager from the next lethal hit.',
    '<b>Buildings</b> need fairly flat, free ground. The ghost turns red where one cannot stand, and a toast says why. Trees on the site are cleared for +2🪵. The island has day and night.',
    '<b>Island events</b> arrive every minute or two: storms, droughts, wanderers, termites, BLACK\'s eclipse… The banner under the stats says what to do.',
  ],
  aqua: [
    'There is nothing to do.',
    'That is the point.',
    'Breathe. Watch the Sea-Sprunkies. They are fine.',
    'Drag, pinch or scroll to look around; the camera drifts back on its own.',
  ],
  mixer: [
    '<b>Drag a card onto a spot</b> (or click / keys <b>1–0</b>) — 20 sounds: beats · effects · melodies · voices. On an empty spot it joins; on a performer it replaces them.',
    'New sounds wait for their next phrase and enter <b>from the top</b> · hit <b>⟳ SYNC</b> to snap everyone together now.',
    '<b>Click</b> a performer to mute · <b>double-click</b> to remove · drag a performer to another spot to swap, or down onto the roster to remove.',
    '<b>Right-click or hold</b> a performer to SOLO them (<b>S</b> on a focused card).',
    '<b>SHARE</b> copies a link to your mix · <b>SAVE MIX</b> saves a WAV · <b>● REC</b> records a video (it starts on the next bar).',
    '<b>PHASES Ⅰ–Ⅳ</b> (or key <b>P</b>) drag the whole mix darker — every loop is re-composed per phase.',
    'Put <b>BLACK</b> on stage and horror mode takes over. Add <b>OWAKCX</b> too… if you dare.',
    'A certain <b>combo of four</b> unlocks SPRUNK MODE…',
  ],
  wars: [
    '<b>An RTS.</b> You command <b>YOUR BAND</b> (cyan) against <b>THE STATIC</b> (red, the same Sprunkis corrupted). Before each match pick <b>SKIRMISH</b>, <b>STATIC STORM</b> (endless waves) or a campaign <b>GIG</b>, and a difficulty.',
    '<b>Mouse:</b> left-click a unit or drag a box to select (<b>Shift</b> adds, <b>double-click</b> takes every unit of that type on screen) · <b>right-click</b> moves or attacks · <b>Ctrl + right-click</b> attack-moves · <b>middle-drag</b> orbits · <b>scroll</b> zooms to the pointer · <b>WASD / arrows</b> scroll · hold <b>Alt</b> to show every health bar.',
    '<b>Touch:</b> tap units to add them, double-tap for every unit of that type · tap the ground to move, an enemy to attack · <b>long-press</b> clears · drag to scroll, pinch to zoom and turn · <b>A-MOVE</b> makes moving units fight on the way.',
    '<b>Keys:</b> Z X C V B train · G studio · T tower · U upgrades · Q army · E idle roadies · H stop · F centre · <b>Space</b> jumps to the last alert · <b>Ctrl/Shift + 1–5</b> saves a group, <b>1–5</b> recalls it (twice recentres).',
    'Your <b>ROADIES</b> mine <b>♪ BEATS</b> from speaker nodes. Train from your <b>STUDIO</b> (right-click a button to cancel an order) and raise <b>SPEAKER TOWERS</b>; your Main Stage fires back too. Select a building, then right-click (or tap) to set its rally point.',
    '<b>THUMPER</b> beats WOBBLER · <b>WOBBLER</b> beats DIVA · <b>DIVA</b> beats THUMPER and buildings · <b>CHORISTER</b> heals. Hover a button for its matchups. <b>UPGRADES</b> add damage, carry, range, healing, armour and speed.',
    'The minimap moves the camera and shows red pings where you are attacked. Level THE STATIC\'s <b>Main Stage</b> to win; lose yours and it\'s over.',
  ],
};

// ---------------- flags ----------------
// ?touch  phone layout on a desktop (read in core/utils.js)
// ?autostart  skip CLICK TO ENTER (automation; audio may stay suspended until a real gesture)
// ?dev=1  fps / draw calls / triangles / programs overlay + 'SV-PROBE' console lines

const PARAMS = new URLSearchParams(location.search);
const AUTOSTART = PARAMS.has('autostart');
const DEV = PARAMS.has('dev') && PARAMS.get('dev') !== '0';
// the public site: no private loop kits, no per-program shader error readback
const PUBLIC_HOST = /\.gitato\.net$/.test(location.hostname);

// ---------------- boot ----------------

const engine = new Engine($('stage'));
const audio = new AudioEngine();
// Reading back every program's compile log costs a synchronous GPU round trip
// on first use. Local and ?dev builds keep the checks; players do not pay.
engine.renderer.debug.checkShaderErrors = !PUBLIC_HOST || DEV;
// nothing is drawn until the title has gone: the overlay is opaque
engine.renderEnabled = false;

// ---------------- settings (persisted) ----------------

const QUALITIES = ['medium', 'high', 'ultra'];
const VOLUME_KEYS = ['master', 'music', 'sfx'];

function readSettings() {
  const s = store.get('settings', null) ?? {};
  const v = s.volume ?? {};
  const level = (x) => (Number.isFinite(x) ? clamp(x, 0, 1) : 1);
  return {
    // phones start on MED — they can always dial it up
    quality: QUALITIES.includes(s.quality) ? s.quality : (IS_TOUCH ? 'medium' : 'high'),
    volume: { master: level(v.master), music: level(v.music), sfx: level(v.sfx) },
    muted: s.muted === true,
  };
}
const settings = readSettings();
const saveSettings = () => store.set('settings', settings);

const ui = {
  portraits: new Map(),
  kits: [],
  toast(msg, dur = 2400) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(ui._toastT);
    ui._toastT = setTimeout(() => el.classList.remove('show'), dur);
  },
};

// ---------------- gamepad ----------------
// One poll per frame, shared by the shell and (from wave 2) the modes through
// ctx.pad. Standard mapping: 0 A · 1 B · 2 X · 3 Y · 9 Start · 12-15 D-pad
// up/down/left/right · axes 0/1 left stick, 2/3 right stick. Every connected
// pad is merged into one (buttons OR-ed, the strongest axis wins). Nothing is
// polled until a pad has announced itself, so the loop costs nothing without one.
const pad = {
  connected: false,
  _now: [], _prev: [], _axes: [],
  poll() {
    if (!this.connected) return;
    [this._prev, this._now] = [this._now, this._prev];
    this._now.length = 0;
    this._axes.length = 0;
    for (const p of navigator.getGamepads?.() ?? []) {
      if (!p) continue;
      p.buttons.forEach((b, i) => { if (b.pressed) this._now[i] = true; });
      p.axes.forEach((a, i) => { if (Math.abs(a) > Math.abs(this._axes[i] ?? 0)) this._axes[i] = a; });
    }
  },
  /** held this frame */
  down(i) { return this._now[i] === true; },
  /** went down this frame (edge) */
  pressed(i) { return this._now[i] === true && this._prev[i] !== true; },
  /** -1..1 with a dead zone */
  axis(i, dead = 0.2) {
    const a = this._axes[i] ?? 0;
    return Math.abs(a) < dead ? 0 : a;
  },
};
const PAD = { A: 0, B: 1, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

const ctx = { engine, audio, ui, pad, store };
const modes = {};
const menuStage = new MenuStage(ctx);
let currentMode = null;
let currentName = 'menu';
let lastMode = null;       // the card to focus when the menu comes back
let loading = null;        // the mode being entered; input and drawing wait for it
let booted = false;        // the title has been dismissed
let paused = false;
let glLost = false;
let frame = 0;

function setLoad(frac, msg) {
  $('loadbar-fill').style.width = `${Math.round(frac * 100)}%`;
  if (msg) $('load-status').textContent = msg;
}

// Loop synthesis starts at boot (OfflineAudioContext needs no gesture) and the
// click only opens the realtime context. Both report into the same bar; a
// click during synthesis just keeps showing its progress.
let prerendered = false;
let entering = false;
function onAudioProgress(f, id) {
  if (prerendered) return;
  setLoad(0.45 + clamp(f, 0, 1) * 0.55, id ? `synthesizing ${id}…` : null);
}

async function boot() {
  $('reload-btn').classList.add('hidden');   // the boot guard's, in case it fired while we loaded
  setLoad(0.15, 'building the sprunkiverse…');
  await new Promise((r) => setTimeout(r, 30));

  // STUDIO's loop kits. assets/kits holds the public ones (music made for the
  // game, shipped with it) and loads on every host. assets/loops holds the
  // owner's private kits: they never ship to the public site, so the public
  // hosts skip that lookup instead of logging a 404 on every boot; localhost
  // and LAN addresses still get them.
  ui.kits = [];
  for (const url of ['assets/kits/kits.json', ...(PUBLIC_HOST ? [] : ['assets/loops/kits.json'])]) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) continue;
      for (const k of (await resp.json()).kits ?? []) {
        if (!ui.kits.some((p) => p.id === k.id)) ui.kits.push(k);
      }
    } catch { /* no kits here — the cast kits still play */ }
  }

  setLoad(0.3, 'painting portraits…');
  await new Promise((r) => setTimeout(r, 30));
  ui.portraits = renderPortraits([...CHARACTERS, ...CHARACTERS_EXTRA, JASON_SPEC], 160, engine.renderer);

  // the menu's cast starts walking on behind the title
  menuStage.prepare();

  setLoad(0.45, 'tuning instruments…');
  $('enter-btn').textContent = IS_TOUCH ? 'TAP TO ENTER' : 'CLICK TO ENTER';
  $('enter-btn').classList.remove('hidden');
  $('enter-btn').onclick = () => enter();

  audio.prerender(onAudioProgress).then(() => {
    prerendered = true;
    if (!entering) $('loading-block').classList.add('hidden');
  }, (e) => console.error(e));   // start() retries the renders and reports

  if (AUTOSTART) enter({ gesture: false });
}

async function enter({ gesture = true } = {}) {
  if (entering) return;
  entering = true;
  $('enter-btn').classList.add('hidden');
  if (!prerendered) $('loading-block').classList.remove('hidden');
  try {
    // start() opens the AudioContext inside this click; it waits for the
    // offline renders itself
    const started = audio.start(onAudioProgress);
    applyVolume();
    if (gesture) {
      await started;
      applyVolume();
    } else {
      // no gesture behind ?autostart or a pad's A: the context may stay
      // suspended until the first real input, so only the offline renders
      // gate the menu
      started.then(applyVolume, (e) => console.error(e));
      await audio.prerender(onAudioProgress);
    }
    prerendered = true;
    setLoad(1, 'done');
    $('overlay').classList.add('fade');
    booted = true;
    showMenu();
    // a shared STUDIO mix (#studio=…) opens on the stage; the ENTER click
    // above already unlocked the audio
    if (/^#studio=/.test(location.hash)) selectMode('mixer');
    if (audio.ctx && audio.ctx.state !== 'running') ui.toast('Tap or press any key to turn the sound on', 4000);
  } catch (e) {
    // start() is retryable: it never stacks a second AudioContext
    console.error(e);
    entering = false;
    $('loading-block').classList.remove('hidden');
    $('load-status').textContent = 'Audio could not start.';
    $('enter-btn').textContent = 'TRY AGAIN';
    $('enter-btn').classList.remove('hidden');
  }
}

// ---------------- mode switching ----------------

const MODE_CLASSES = { god: GodMode, aqua: AquariumMode, mixer: MixerMode, wars: WarsMode };
// the names players see, for the debug hook and old links
const MODE_ALIAS = { aquarium: 'aqua', sea: 'aqua', studio: 'mixer', rts: 'wars' };

const MODE_TITLE = {
  menu: 'THE SPRUNKIVERSE', god: 'GOD MODE',
  aqua: 'SEA-SPRUNKIES', mixer: 'STUDIO', wars: 'SPRUNKI WARS',
};

/** Canonical mode key, or null for a name that is not a mode. */
function modeKey(name) {
  const key = MODE_ALIAS[name] ?? name;
  return Object.hasOwn(MODE_CLASSES, key) ? key : null;
}

// Mode saves (wave 2): a mode that implements serialize() is written under
// 'mode:<key>' on pause, on quit, when the app is hidden and every 20 s;
// deserialize(o) gets it back once, right after construction, before its
// first enter(). Until a mode implements them, both are no-ops.
const saveKey = (key) => `mode:${key}`;

function persistMode(key = currentName) {
  const m = modes[key];
  if (!m?.serialize) return;
  try { store.set(saveKey(key), m.serialize()); } catch (e) { console.warn('save', key, e); }
}

function getMode(name) {
  const key = modeKey(name);
  if (!key) return null;
  if (!modes[key]) {
    const m = new MODE_CLASSES[key](ctx);
    const saved = m.deserialize ? store.get(saveKey(key), null) : null;
    if (saved) {
      try { m.deserialize(saved); } catch (e) { console.warn('restore', key, e); }
    }
    modes[key] = m;
  }
  return modes[key];
}

// resolves once the browser has painted again; a hidden tab gets no animation
// frames, so a timer stands in
const nextPaint = () => new Promise((resolve) => {
  const t = setTimeout(resolve, 120);
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); resolve(); }, 0));
});

// Build every program the scene needs now, instead of inside the first frame.
// Program variants depend on the target they draw into (tone mapping and
// colour space are the output pass's job, not the material's), so the compile
// runs against the composer's buffer; against the canvas every program would
// be built twice. Where KHR_parallel_shader_compile exists the driver links in
// the background and this polls until every program reports ready.
// Not renderer.compileAsync(): its poll throws (and never resolves) when a
// material is disposed or rebuilt before it is ready, which a mode that swaps
// in sprite rigs does. The wait is capped; whatever is left compiles on first
// draw, as it always did.
async function compileScene(scene, camera, { timeout = 5000 } = {}) {
  const r = engine.renderer;
  if (!scene || !camera) return;
  const prev = r.getRenderTarget();
  let pending;
  try {
    r.setRenderTarget(engine.composer.readBuffer);
    pending = r.compile(scene, camera);
  } finally {
    r.setRenderTarget(prev);
  }
  if (!(pending instanceof Set)) return;
  const until = performance.now() + timeout;
  while (pending.size && performance.now() < until) {
    for (const m of pending) {
      const program = r.properties.get(m).currentProgram;
      if (!program || program.isReady()) pending.delete(m);
    }
    if (pending.size) await new Promise((res) => setTimeout(res, 16));
  }
}

/**
 * Enter a mode. The first entry builds the mode and compiles its shaders behind
 * the LOADING plate; later entries are instant. `instant` skips the plate and
 * the compile (the automation hook: the mode is live when the call returns).
 */
async function selectMode(name, { instant = false } = {}) {
  const key = modeKey(name);
  if (!key) { console.warn(`selectMode: "${name}" is not a mode`); return false; }
  if (loading || (currentMode && currentName === key)) return false;
  const first = !modes[key];
  const t0 = performance.now();
  loading = key;
  lastMode = key;
  syncRender();
  if (first && !instant) {
    $('ml-title').textContent = MODE_TITLE[key];
    $('mode-loading').classList.remove('hidden');
    await nextPaint();   // the plate must be on screen before the main thread stalls
  }

  resumeGame();          // a mode-to-mode switch from the hook
  if (currentMode) leaveMode();
  menuStage.exit();

  let mode = null;
  try {
    mode = getMode(key);
    mode.enter();
    if (first && !instant) await compileScene(mode.scene, mode.camera);
  } catch (e) {
    console.error(e);
    try { mode?.exit(); } catch { /* half-entered: nothing more to undo */ }
    if (first) delete modes[key];   // the next click builds it from scratch
    loading = null;
    $('mode-loading').classList.add('hidden');
    ui.toast(`${MODE_TITLE[key]} could not start`);
    showMenu();
    return false;
  }

  currentMode = mode;
  currentName = key;
  loading = null;
  $('mode-loading').classList.add('hidden');
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('help-panel').classList.add('hidden');
  armBack();
  syncRender();
  if (DEV) console.log('SV-PROBE', `enter ${key} ${Math.round(performance.now() - t0)} ms${first ? ' (first)' : ''}`);
  return true;
}

function leaveMode() {
  persistMode();
  // finish what is mid-flight (a mixer performer leaving the stage takes its
  // rig away in onDone) instead of freezing it half-way into the next visit
  engine.completeTweens();
  currentMode.exit();
  // a cached mode keeps its scene, not its shadow maps (up to 4096² each on
  // ULTRA); they come back on its next frame
  engine.releaseShadowMaps(currentMode.scene);
  currentMode = null;
}

// every way out of a mode ends here: the pause panel closes and the Android
// back trap is dropped, whichever of MENU / QUIT / second back press led here
function showMenu() {
  resumeGame();
  disarmBack();
  if (currentMode) leaveMode();
  currentName = 'menu';
  $('hud').classList.add('hidden');
  $('help-panel').classList.add('hidden');
  $('menu').classList.remove('hidden');
  refreshCards();
  menuStage.enter();
  syncRender();
  // keyboard and pad users land on the card they came from
  const card = document.querySelector(`.mode-card[data-mode="${lastMode}"]`) ?? cards[0];
  card?.focus({ preventScroll: true });
}

// ---------------- menu cards ----------------

const cards = [...document.querySelectorAll('.mode-card')];
// Modes whose round survives a visit to the menu (the others start fresh on
// every enter()). A mode can say so itself with an `inProgress` getter.
const KEEPS_ROUND = new Set(['god']);

for (const card of cards) {
  const name = card.dataset.mode;
  const chip = document.createElement('span');
  chip.className = 'mc-chip';
  chip.textContent = 'IN PROGRESS';
  card.append(chip);
  card.onclick = () => selectMode(name);
  // the stage previews the mode's mood on hover and on keyboard or pad focus;
  // the quiet focus() showMenu() gives a card after a mouse or touch exit
  // is not :focus-visible and leaves the title look alone
  card.addEventListener('pointerenter', () => menuStage.preview(name));
  card.addEventListener('pointerleave', () => menuStage.preview(null));
  card.addEventListener('focus', () => {
    if (card.matches(':focus-visible') || document.body.classList.contains('pad-nav')) menuStage.preview(name);
  });
  card.addEventListener('blur', () => menuStage.preview(null));
}

// SPRUNKI WORLD was retired on 25/9-2026: its save would sit in storage forever
store.remove('mode:world');

// Right after a reload no mode is built yet, but the saves say which rounds
// are waiting. Each test reads only what that mode's serialize() writes.
const SAVED_ROUND = {
  god: (o) => Array.isArray(o.villagers) && o.villagers.length > 0 && !o.won,
  wars: (o) => !!o.match,
};

function refreshCards() {
  for (const card of cards) {
    const key = card.dataset.mode;
    const m = modes[key];
    let on = !!m && (m.inProgress ?? KEEPS_ROUND.has(key));
    if (!m && SAVED_ROUND[key]) {
      const o = store.get(`mode:${key}`);
      on = !!o && typeof o === 'object' && !!SAVED_ROUND[key](o);
    }
    card.classList.toggle('in-progress', on);
  }
}

$('btn-back').onclick = showMenu;

// ---------------- quality ----------------
// the topbar and the pause panel both carry a [data-q] trio and must show the
// same choice; the choice is remembered, the device default is not written

function setQuality(q, { save = true } = {}) {
  if (!QUALITIES.includes(q)) return;
  engine.setQuality(q);
  engine.requestRender();   // a paused or idle frame must be redrawn at the new size
  settings.quality = q;
  if (save) saveSettings();
  document.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('active', b.dataset.q === q));
}
document.querySelectorAll('[data-q]').forEach((btn) => { btn.onclick = () => setQuality(btn.dataset.q); });
// the cutouts follow the tier too (MED drops their clearcoat); the engine only
// reports changes, so the starting tier is handed over once by hand
engine.onQuality((tier) => sprites.setSpriteQuality?.(tier));
setQuality(settings.quality, { save: false });
sprites.setSpriteQuality?.(engine.tier);

// ---------------- sound ----------------
// master / music / sfx 0..1, plus mute (the M key or the pause panel). Mute is
// its own flag, so un-muting returns to the exact levels the player set. The
// audio engine keeps them until start() opens the context.

function applyVolume() {
  audio.setVolume({ ...settings.volume, muted: settings.muted });
}

function syncSoundUI() {
  for (const input of document.querySelectorAll('#pause-volume input[data-vol]')) {
    const pct = Math.round(settings.volume[input.dataset.vol] * 100);
    input.value = String(pct);
    input.style.setProperty('--fill', `${pct}%`);
    input.nextElementSibling.textContent = String(pct);
  }
  const mute = $('pause-mute');
  mute.classList.toggle('active', settings.muted);
  mute.setAttribute('aria-pressed', String(settings.muted));
}

function setMuted(muted, { announce = false } = {}) {
  settings.muted = muted;
  applyVolume();
  saveSettings();
  syncSoundUI();
  if (announce) ui.toast(muted ? 'Sound off (M)' : 'Sound on');
}

for (const input of document.querySelectorAll('#pause-volume input[data-vol]')) {
  input.addEventListener('input', () => {
    const key = input.dataset.vol;
    if (!VOLUME_KEYS.includes(key)) return;
    settings.volume[key] = clamp(Number(input.value) / 100, 0, 1);
    // reaching for a slider means "I want to hear this": it lifts the mute
    if (settings.muted) settings.muted = false;
    applyVolume();
    saveSettings();
    syncSoundUI();
  });
}
$('pause-mute').onclick = () => setMuted(!settings.muted);
syncSoundUI();

// ---------------- help ----------------

function showHelp() {
  $('help-title').textContent = MODE_TITLE[currentName] ?? 'HOW TO PLAY';
  $('help-list').innerHTML = (HELP[currentName] ?? HELP.menu).map((l) => `<li>${l}</li>`).join('');
  $('help-panel').classList.remove('hidden');
}
$('btn-help').onclick = showHelp;
$('help-close').onclick = () => $('help-panel').classList.add('hidden');

// ---------------- pause ----------------
// ESC, a pad's Start button, Android back or the app going to the background
// open the panel. The mode's update() stops, engine tweens hold, the audio
// context is suspended (every loop is scheduled on context time, so they come
// back in sync) and the frozen frame stays on screen without being redrawn.
// RESTART is each mode's own restart(): only that mode's round, never the
// settings the player picked.

const PAUSE_HINT = {
  god: 'RESTART: a new tribe in the Stone Groove age.',
  aqua: 'RESTART: the observer returns to the first view.',
  mixer: 'RESTART: clears the stage. Kit and phase stay.',
  wars: 'RESTART: a new skirmish.',
};

function pauseGame() {
  if (!currentMode || paused) return;
  paused = true;
  audio.pause();
  persistMode();
  hideCredits();
  $('help-panel').classList.add('hidden');
  $('pause-sub').textContent = MODE_TITLE[currentName] ?? '';
  // a mode may name its own restart (wars: which scenario and difficulty)
  $('pause-hint').textContent = currentMode.pauseHint ?? PAUSE_HINT[currentName] ?? '';
  $('pause-options').classList.add('hidden');
  $('pause-settings').setAttribute('aria-expanded', 'false');
  // the HUD behind the backdrop must not take Tab focus or clicks
  for (const el of $('hud').children) if (el.id !== 'pause-panel') el.inert = true;
  $('pause-panel').classList.remove('hidden');
  $('pause-resume').focus();
  syncRender();
}

function resumeGame() {
  if (!paused) return;
  paused = false;
  audio.resume();
  for (const el of $('hud').children) el.inert = false;
  $('pause-panel').classList.add('hidden');
  syncRender();
}

function togglePause() { if (paused) resumeGame(); else pauseGame(); }

function restartMode() {
  if (!currentMode) return;
  // a death, a despawn or a growing tree must land on the old round, not
  // drift into the new one (god.js plants a grave in the death tween's onDone)
  engine.completeTweens();
  resumeGame();
  currentMode.restart();
}

$('pause-resume').onclick = resumeGame;
$('pause-restart').onclick = restartMode;
$('pause-settings').onclick = () => {
  const open = !$('pause-options').classList.toggle('hidden');
  $('pause-settings').setAttribute('aria-expanded', String(open));
  // on a landscape phone the options open below the fold of the card
  if (open) $('pause-options').scrollIntoView({ block: 'nearest' });
};
$('pause-quit').onclick = showMenu;
// a tap on the dimmed backdrop (outside the card) resumes
$('pause-panel').onclick = (e) => { if (e.target === e.currentTarget) resumeGame(); };

// Android back: with display "standalone" there is no browser chrome, so the
// system back button would close the app. A mode pushes one history entry;
// the first back press pops it and pauses (and pushes again), the second
// press quits to the menu. Every exit path drops the entry, so back at the
// menu is the browser's own back again.
let backArmed = false;
let backSuppress = false;   // the popstate our own history.back() causes
// A mode entered before our own history.back() has landed (MENU and a card in
// the same task, as automation does) must not push yet: the pending back would
// then pop the new entry or, landing later, skip one entry too far and leave
// the app on the next quit. The entry is pushed once that popstate arrives.
let armPending = false;

function armBack() {
  if (backArmed) return;
  if (backSuppress) { armPending = true; return; }
  try { history.pushState({ sprunki: currentName }, ''); backArmed = true; } catch { /* sandboxed: no trap */ }
}

function disarmBack() {
  armPending = false;
  if (!backArmed) return;
  backArmed = false;
  backSuppress = true;
  history.back();
}

addEventListener('popstate', () => {
  if (backSuppress) {
    backSuppress = false;
    if (armPending) { armPending = false; if (currentMode) armBack(); }
    return;
  }
  if (creditsEntry) { creditsEntry = false; hideCredits({ popped: true }); return; }
  if (!backArmed || !currentMode) return;
  backArmed = false;
  if (paused) { showMenu(); return; }
  pauseGame();
  armBack();
});

// ---------------- credits ----------------
// From the menu's credit line and the help panel. The surface it was opened
// from goes inert until BACK, ESC, a pad's B or a tap outside the card, and
// focus goes back to the button that opened it. At the menu there is no back
// trap, so the panel pushes its own history entry: Android back closes it
// instead of leaving the app.

let creditsFrom = null;
let creditsEntry = false;
const creditsOpen = () => !$('credits-panel').classList.contains('hidden');

function showCredits() {
  if (creditsOpen()) return;
  creditsFrom = document.activeElement;
  $('menu').inert = true;
  $('hud').inert = true;
  $('credits-panel').classList.remove('hidden');
  $('credits-card').scrollTop = 0;
  $('credits-close').focus();
  if (!currentMode && !backSuppress) {
    try { history.pushState({ sprunki: 'credits' }, ''); creditsEntry = true; } catch { /* sandboxed: BACK only */ }
  }
}

function hideCredits({ popped = false } = {}) {
  if (!creditsOpen()) return;
  $('credits-panel').classList.add('hidden');
  $('menu').inert = false;
  $('hud').inert = false;
  if (creditsEntry) {
    creditsEntry = false;
    if (!popped) { backSuppress = true; history.back(); }
  }
  creditsFrom?.focus?.({ preventScroll: true });
  creditsFrom = null;
}

$('menu-credits').onclick = showCredits;
$('help-credits').onclick = showCredits;
$('credits-close').onclick = () => hideCredits();
$('credits-panel').onclick = (e) => { if (e.target === e.currentTarget) hideCredits(); };

// a mix link pasted while the menu is up; inside STUDIO the mixer reads it
addEventListener('hashchange', () => {
  if (booted && currentName === 'menu' && !loading && /^#studio=/.test(location.hash)) selectMode('mixer');
});

// ---------------- background / foreground ----------------
// The pause standard: leaving the app pauses a running mode, so the player
// comes back to the pause card. The audio engine itself suspends the context
// while the page is hidden (menu included) and wakes it on the next real
// gesture after ?autostart or an iOS interruption; it never resumes over a
// pause the player chose.

document.addEventListener('visibilitychange', () => {
  if (document.hidden && currentMode) pauseGame();
});
addEventListener('pagehide', () => persistMode());
setInterval(() => { if (currentMode && !paused) persistMode(); }, 20000);

// ---------------- graphics context loss ----------------
// Android drops the GL context of a backgrounded app under memory pressure. The
// engine refills its IBL environments in place on restore, so scenes keep their
// texture; should it ever hand back a new default, scenes on the old one are
// re-pointed. A mode with GPU-made textures of its own (render targets, baked
// canvases) gets onGraphicsRestored(envTex). No restore within 4 s: RELOAD.

let envBeforeLoss = null;
let glTimer = 0;

engine.onLost = () => {
  glLost = true;
  envBeforeLoss = engine.envTex;
  pauseGame();
  $('gl-text').textContent = 'The 3D view was reset by the device. Waiting for it to come back…';
  $('gl-reload').classList.add('hidden');
  $('gl-lost').classList.remove('hidden');
  clearTimeout(glTimer);
  glTimer = setTimeout(() => {
    $('gl-text').textContent = 'It did not come back. Reload to continue; your settings are kept.';
    $('gl-reload').classList.remove('hidden');
    $('gl-reload').focus();
  }, 4000);
  syncRender();
};

engine.onRestored = (envTex) => {
  glLost = false;
  clearTimeout(glTimer);
  for (const m of [menuStage, ...Object.values(modes)]) {
    if (envTex && m.scene && m.scene.environment === envBeforeLoss) m.scene.environment = envTex;
    try { m.onGraphicsRestored?.(envTex); } catch (e) { console.warn(e); }
  }
  envBeforeLoss = null;
  $('gl-lost').classList.add('hidden');
  engine.requestRender();
  syncRender();
  ui.toast('Graphics were reset');
  if (paused) $('pause-resume').focus();
};

$('gl-reload').onclick = () => { store.flush(); location.reload(); };

// ---------------- controller ----------------
// Start toggles pause in a mode. The shell's own surfaces (title, menu, pause,
// help) follow the pad: D-pad or left stick moves focus spatially, A presses,
// B backs out. A running mode owns the pad otherwise.

addEventListener('gamepadconnected', () => {
  if (!pad.connected) ui.toast('Controller connected');
  pad.connected = true;
});
// a mouse or keyboard takes over again: the pad's forced focus rings go
addEventListener('pointerdown', () => document.body.classList.remove('pad-nav'), true);
addEventListener('keydown', () => document.body.classList.remove('pad-nav'), true);

const visible = (el) => el.offsetParent !== null;   // null inside anything display:none

function padSurface() {
  if (glLost) return null;
  if (!booted) return $('enter-btn').classList.contains('hidden') ? null : 'title';
  if (loading) return null;
  if (creditsOpen()) return 'credits';
  if (!$('help-panel').classList.contains('hidden')) return 'help';
  if (paused) return 'pause';
  if (!currentMode) return 'menu';
  return null;
}

function padItems(surface) {
  if (surface === 'title') return [$('enter-btn')];
  if (surface === 'credits') return [...$('credits-card').querySelectorAll('a, button')];
  if (surface === 'help') return [$('help-close'), $('help-credits')];
  if (surface === 'menu') return [...cards, $('menu-credits')];
  return [...document.querySelectorAll('#pause-card button, #pause-card input')].filter(visible);
}

// nearest element in the pressed direction, favouring the same row / column
function spatialNext(items, from, dir) {
  const a = from.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, bestScore = Infinity;
  for (const el of items) {
    if (el === from) continue;
    const b = el.getBoundingClientRect();
    const dx = b.left + b.width / 2 - ax, dy = b.top + b.height / 2 - ay;
    const along = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    const across = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    if (along <= 1) continue;
    const score = along + across * 2;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  return best;
}

function padFocus(el) {
  document.body.classList.add('pad-nav');
  el.focus();
}

function padNavigate(surface, dir) {
  const items = padItems(surface);
  if (!items.length) return;
  const cur = items.includes(document.activeElement) ? document.activeElement : null;
  if (!cur) { padFocus(items[0]); return; }
  if (cur.type === 'range' && (dir === 'left' || dir === 'right')) {
    cur.value = String(clamp(Number(cur.value) + (dir === 'left' ? -5 : 5), 0, 100));
    cur.dispatchEvent(new Event('input', { bubbles: true }));
    document.body.classList.add('pad-nav');
    return;
  }
  const next = spatialNext(items, cur, dir);
  if (next) padFocus(next);
}

function padDirection() {
  if (pad.down(PAD.UP)) return 'up';
  if (pad.down(PAD.DOWN)) return 'down';
  if (pad.down(PAD.LEFT)) return 'left';
  if (pad.down(PAD.RIGHT)) return 'right';
  const x = pad.axis(0, 0.5), y = pad.axis(1, 0.5);
  if (!x && !y) return null;
  return Math.abs(x) > Math.abs(y) ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'up' : 'down');
}

let padDir = null;
let padRepeat = 0;

function padUI(dt) {
  if (!pad.connected) return;
  if (pad.pressed(PAD.START) && currentMode && !loading && !glLost) togglePause();
  const surface = padSurface();
  if (!surface) { padDir = null; return; }

  // first step at once, then a 220 ms repeat while held
  const dir = padDirection();
  if (!dir) padRepeat = 0;
  else if (dir !== padDir) { padNavigate(surface, dir); padRepeat = 0.3; }
  else if ((padRepeat -= dt) <= 0) { padNavigate(surface, dir); padRepeat = 0.22; }
  padDir = dir;

  if (pad.pressed(PAD.A)) {
    const items = padItems(surface);
    const el = items.includes(document.activeElement) ? document.activeElement : null;
    // a pad press is not a user activation for the autoplay policy: the title
    // is entered like ?autostart, and the first touch or key wakes the sound
    if (surface === 'title') enter({ gesture: false });
    else if (surface === 'help') (el ?? items[0])?.click();
    else if (el) { if (el.type !== 'range') el.click(); }
    else if (items[0]) padFocus(items[0]);
  }
  if (pad.pressed(PAD.B)) {
    if (surface === 'credits') hideCredits();
    else if (surface === 'help') $('help-panel').classList.add('hidden');
    else if (surface === 'pause') resumeGame();
  }
}

// ---------------- keyboard ----------------

addEventListener('keydown', (e) => {
  // while a mode loads, or the GPU is gone, no key reaches anything
  if (loading || glLost) { e.stopImmediatePropagation(); return; }
  // key as well as code: some virtual keyboards and remote-input tools send
  // events without a physical code
  if (e.code === 'Escape' || e.key === 'Escape') {
    if (creditsOpen()) { hideCredits(); return; }
    if (!$('help-panel').classList.contains('hidden')) { $('help-panel').classList.add('hidden'); return; }
    if (paused) { resumeGame(); return; }
    // a mode may claim Escape for its own cancel (wars: placement); this
    // listener was registered first, so the mode's own keydown handler never
    // got the event — showMenu() → exit() unbound it mid-dispatch
    if (currentMode?.onEscape?.()) return;
    if (currentMode) pauseGame();
    return;
  }
  // M mutes everywhere once the sound is up; no mode binds it. The letter, not
  // the key position: on AZERTY the M sits where QWERTY has the semicolon.
  if (e.key?.toLowerCase() === 'm' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && booted) {
    setMuted(!settings.muted, { announce: true });
  }
  // the modes bind their keys after this listener, so a paused mode gets
  // none of them (the mixer's 1–0 and P, the god's T and H, would still act);
  // nor does one behind the credits
  if (paused || creditsOpen()) e.stopImmediatePropagation();
});

// ---------------- rendering policy ----------------
// Nothing is drawn behind the opaque title, while a mode loads, while the GPU
// is gone or while paused: WebGL keeps presenting the last frame, so a frozen
// scene costs nothing. Resizes and quality changes ask the engine for one
// fresh frame. Phones draw the menu stage every other frame; the cards are the
// point there.

function wantsRender() {
  if (glLost || loading) return false;
  if (currentMode) return !paused;
  if (!menuStage.active) return false;   // the title: nothing behind it is visible
  return !IS_TOUCH || (frame & 1) === 0;
}
// also called on every state change, so a frame driven by hand (automation
// with no animation frames) sees the right flag
function syncRender() { engine.renderEnabled = wantsRender(); }

// ---------------- ?dev=1 probe ----------------
// fps · draw calls · triangles · programs · geometries · textures · pixel ratio
// (× the engine's dynamic-resolution scale) · MSAA · AO, every 500 ms on screen
// and every 2 s as an 'SV-PROBE' console line (readable through chrome://inspect
// on a phone). The engine keeps renderer.info as whole-frame totals of the last
// frame it drew; fps is counted here from wall time, since the loop's dt is
// clamped. Costs nothing without the flag.

function makeProbe() {
  const el = document.createElement('pre');
  el.id = 'dev-stats';
  el.setAttribute('aria-hidden', 'true');
  document.body.append(el);
  const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
  const stats = {};
  let frames = 0, t0 = performance.now(), logT = 0;
  return {
    stats,
    tick() {
      frames++;
      const now = performance.now();
      if (now - t0 < 500) return;
      const e = engine.getStats();
      Object.assign(stats, e, {
        fps: Math.round((frames * 1000) / (now - t0)),
        mode: loading ? `loading ${loading}` : currentName,
        quality: settings.quality,
        drawing: engine.renderEnabled !== false,
      });
      frames = 0;
      t0 = now;
      const line = `fps ${stats.fps} | calls ${e.calls} | tris ${k(e.triangles)} | progs ${e.programs}`
        + ` | geo ${e.geometries} | tex ${e.textures} | dpr ${e.pixelRatio.toFixed(2)}`
        + `${e.dynamicScale < 1 ? ` (dyn ${e.dynamicScale.toFixed(2)})` : ''} | msaa ${e.msaa}${e.ao ? ' | ao' : ''}`
        + ` | ${stats.mode} | ${stats.quality}${stats.drawing ? '' : ' | idle'}`;
      el.textContent = line;
      if (now - logT >= 2000) { logT = now; console.log('SV-PROBE', line); }
    },
  };
}
const probe = DEV ? makeProbe() : null;

// ---------------- main loop ----------------

/** One frame of the whole app. The animation loop calls it; so can automation
 *  in a hidden tab, where there are no animation frames. */
function step(dt) {
  frame++;
  pad.poll();
  padUI(dt);
  if (currentMode) {
    if (!paused) currentMode.update(dt);
  } else if (menuStage.active && !loading) {
    menuStage.update(dt);
  }
  syncRender();
  engine.update(dt, { paused });
  probe?.tick();
}

const clock = new THREE.Clock();
engine.renderer.setAnimationLoop(() => step(Math.min(clock.getDelta(), 0.05)));

// debug / automation hook. selectMode here is the instant path (no plate, no
// awaited compile): the mode is live when the call returns, so
// `S.selectMode('god'); S.mode.update(0.05)` works. openMode is the path a
// card click takes. step(dt) runs one full frame (pad, menu or mode, engine).
window.__SPRUNKIVERSE__ = {
  engine, audio, ui, modes, pad, store, settings, menuStage,
  selectMode: (name) => selectMode(name, { instant: true }),
  openMode: (name) => selectMode(name),
  step: (dt = 1 / 60) => step(dt),
  getMode, showMenu, pauseGame, resumeGame, restartMode, setQuality, setMuted,
  get mode() { return currentMode; },
  get modeName() { return currentName; },
  get paused() { return paused; },
  get loading() { return loading; },
  get probe() { return probe?.stats ?? null; },
};

boot().catch((e) => {
  console.error(e);
  $('load-status').textContent = 'Failed to load. Reload the page.';
  $('reload-btn').classList.remove('hidden');
});
