// ============================================================
//  JASON'S SPRUNKIVERSE — boot, menu, mode switching
// ============================================================
import * as THREE from 'three';
import { IS_TOUCH } from './core/utils.js';
import { Engine } from './core/engine.js';
import { AudioEngine } from './audio.js';
import { CHARACTERS, CHARACTERS_EXTRA, JASON_SPEC, renderPortraits } from './characters.js';
import { WorldMode } from './modes/world.js';
import { GodMode } from './modes/god.js';
import { AquariumMode } from './modes/aquarium.js';
import { MixerMode } from './modes/mixer.js';
import { WarsMode } from './modes/wars.js';

const $ = (id) => document.getElementById(id);

const HELP = {
  menu: [
    '<b>SPRUNKI WORLD</b> — open-world life as JASON: explore, talk, run missions.',
    '<b>GOD MODE</b> — raise a society. Bless it. Or not.',
    '<b>SEA-SPRUNKIES</b> — an aquarium. Interaction is forbidden (there is none).',
    '<b>STUDIO</b> — the real Sprunki stage: 20 original sounds, dark phases, secret combos.',
    '<b>SPRUNKI WARS</b> — a real-time strategy skirmish: raise a band, wage war on THE STATIC.',
  ],
  world: [
    '<b>WASD</b> move · <b>SHIFT</b> run · <b>SPACE</b> jump · <b>drag</b> to orbit camera · <b>scroll</b> zoom.',
    '<b>E</b> — talk to a nearby Sprunki. They each have a schedule: work, lunch, evening show, sleep.',
    'Take <b>missions</b> from OREN, SKY, DURPLE and MR. TREE — earn fame ★.',
    'In a <b>beat battle</b>, hit pads <b>1–4</b> exactly on the golden ring.',
    'The stage comes alive after sunset. BLACK only appears at night…',
  ],
  god: [
    '<b>Drag</b> to orbit · <b>scroll</b> zoom · pick a tool, click the island.',
    'Your tribe works on its own: <b>gatherers</b> bring food, <b>lumberjacks</b> chop trees for wood, <b>vibe keepers</b> dance faith into existence.',
    'Villagers <b>ripen at their craft</b>: stick with one job and they climb gatherer → journeyman → <b>maestro</b> (glowing gold — faster, plus a bonus each cycle). The ★ by the pop counter shows how many maestros you have.',
    '<b>Advance through 4 ages</b> — Stone Groove → Bronze Beat → Electric → Neon. Each age unlocks buildings & powers, and adds an instrument to the island\'s song.',
    '<b>⏫ AGE UP</b> costs food + wood + faith and requires key buildings (hover the button).',
    '<b>Wrath</b> (lightning → plague → meteor) also strikes your own people — losing a maestro sets you back minutes. The <b>🛡 ANTHEM</b> blessing shields one villager from the next lethal hit. Win by raising the <b>💎 Neon Monument</b>.',
  ],
  aqua: [
    'There is nothing to do.',
    'That is the point.',
    'Breathe. Watch the Sea-Sprunkies. They are fine.',
  ],
  mixer: [
    '<b>Drag a card onto the stage</b> (or click / keys <b>1–0</b>) — 20 sounds: beats · effects · melodies · voices.',
    'New sounds wait for their next phrase and enter <b>from the top</b> · hit <b>⟳ SYNC</b> to snap everyone together now.',
    '<b>Click</b> a performer to mute · <b>double-click</b> to remove · <b>drag empty space</b> to orbit.',
    '<b>PHASES Ⅰ–Ⅳ</b> (or key <b>P</b>) drag the whole mix darker — every loop is re-composed per phase.',
    'Put <b>BLACK</b> on stage and horror mode takes over. Add <b>OWAKCX</b> too… if you dare.',
    'A certain <b>combo of four</b> unlocks SPRUNK MODE…',
  ],
  wars: [
    '<b>An RTS skirmish.</b> You command <b>YOUR BAND</b> (cyan) against the AI faction <b>THE STATIC</b> (red — the same Sprunkis, corrupted).',
    '<b>Left-click</b> a unit or <b>drag a box</b> to select · <b>right-click</b> to move / attack (tap-to-command on touch).',
    '<b>Middle-drag</b> orbits the camera · <b>scroll</b> zooms · <b>WASD / arrows</b> scroll across the battlefield.',
    'Your <b>ROADIES</b> mine <b>♪ BEATS</b> from speaker nodes. Spend beats to train an army from your <b>STUDIO</b>.',
    '<b>THUMPER</b> tanks & bashes · <b>WOBBLER</b> shoots at range · <b>CHORISTER</b> heals nearby allies · <b>DIVA</b> lobs area-blast artillery.',
    'Build extra <b>STUDIOS</b> forward, buy <b>AMP UP</b> for +30% damage, then level THE STATIC\'s <b>Main Stage</b> to win. Lose yours and it\'s over.',
  ],
};

// ---------------- boot ----------------

const engine = new Engine($('stage'));
const audio = new AudioEngine();

// phones start on MED — they can always dial it up
if (IS_TOUCH) {
  engine.setQuality('medium');
  document.querySelectorAll('[data-q]').forEach((b) =>
    b.classList.toggle('active', b.dataset.q === 'medium'));
}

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

const ctx = { engine, audio, ui };
const modes = {};
let currentMode = null;
let currentName = 'menu';

function setLoad(frac, msg) {
  $('loadbar-fill').style.width = `${Math.round(frac * 100)}%`;
  if (msg) $('load-status').textContent = msg;
}

async function boot() {
  setLoad(0.15, 'building the sprunkiverse…');
  await new Promise((r) => setTimeout(r, 30));

  // optional custom loop kits (user audio dropped into assets/loops). The kits
  // never ship to the public site, so the public hosts skip the lookup instead
  // of logging a 404 on every boot; localhost and LAN addresses still get them.
  if (!/\.gitato\.net$/.test(location.hostname)) {
    try {
      const resp = await fetch('assets/loops/kits.json');
      if (resp.ok) ui.kits = (await resp.json()).kits ?? [];
    } catch { /* no kits — classic only */ }
  }

  setLoad(0.3, 'painting portraits…');
  await new Promise((r) => setTimeout(r, 30));
  ui.portraits = renderPortraits([...CHARACTERS, ...CHARACTERS_EXTRA, JASON_SPEC]);

  setLoad(0.45, 'tuning instruments…');
  $('load-status').textContent = 'ready when you are';
  $('loading-block').classList.add('hidden');
  $('enter-btn').classList.remove('hidden');

  $('enter-btn').onclick = async () => {
    $('enter-btn').classList.add('hidden');
    $('loading-block').classList.remove('hidden');
    try {
      await audio.init((f, id) => setLoad(0.45 + f * 0.55, `synthesizing ${id}…`));
      setLoad(1, 'done');
      $('overlay').classList.add('fade');
      showMenu();
    } catch (e) {
      // no retry button: audio.init opens a fresh AudioContext per call and
      // never closes the previous one, so a retry would stack contexts
      console.error(e);
      $('load-status').textContent = 'Audio could not start. Reload the page.';
    }
  };
}

// ---------------- mode switching ----------------

function getMode(name) {
  if (!modes[name]) {
    modes[name] = {
      world: () => new WorldMode(ctx),
      god: () => new GodMode(ctx),
      aqua: () => new AquariumMode(ctx),
      mixer: () => new MixerMode(ctx),
      wars: () => new WarsMode(ctx),
    }[name]();
  }
  return modes[name];
}

function selectMode(name) {
  if (currentMode) currentMode.exit();
  currentMode = getMode(name);
  currentName = name;
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('help-panel').classList.add('hidden');
  currentMode.enter();
  armBack();
}

// every way out of a mode ends here: the pause panel closes and the Android
// back trap is dropped, whichever of MENU / QUIT / second back press led here
function showMenu() {
  resumeGame();
  disarmBack();
  if (currentMode) { currentMode.exit(); currentMode = null; }
  currentName = 'menu';
  $('hud').classList.add('hidden');
  $('help-panel').classList.add('hidden');
  $('menu').classList.remove('hidden');
}

document.querySelectorAll('.mode-card').forEach((card) => {
  card.onclick = () => selectMode(card.dataset.mode);
});
$('btn-back').onclick = showMenu;

// quality — the topbar and the pause panel both carry a [data-q] trio and
// must show the same choice
function setQuality(q) {
  engine.setQuality(q);
  document.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('active', b.dataset.q === q));
}
document.querySelectorAll('[data-q]').forEach((btn) => { btn.onclick = () => setQuality(btn.dataset.q); });

const MODE_TITLE = {
  menu: 'THE SPRUNKIVERSE', world: 'SPRUNKI WORLD', god: 'GOD MODE',
  aqua: 'SEA-SPRUNKIES', mixer: 'STUDIO', wars: 'SPRUNKI WARS',
};

// help
function showHelp() {
  $('help-title').textContent = MODE_TITLE[currentName] ?? 'HOW TO PLAY';
  $('help-list').innerHTML = (HELP[currentName] ?? HELP.menu).map((l) => `<li>${l}</li>`).join('');
  $('help-panel').classList.remove('hidden');
}
$('btn-help').onclick = showHelp;
$('help-close').onclick = () => $('help-panel').classList.add('hidden');

// ---------------- pause ----------------
// ESC, a pad's Start button or Android back open the panel; the mode's
// update() stops while the renderer keeps drawing the frozen scene behind it.
// Audio runs on. RESTART is each mode's own restart(): only that mode's round,
// never the settings the player picked.

let paused = false;

const PAUSE_HINT = {
  world: 'RESTART: JASON back on the plaza, a fresh morning. Fame and missions stay.',
  god: 'RESTART: a new tribe in the Stone Groove age.',
  aqua: 'RESTART: the observer returns to the first view.',
  mixer: 'RESTART: clears the stage. Kit and phase stay.',
  wars: 'RESTART: a new skirmish.',
};

function pauseGame() {
  if (!currentMode || paused) return;
  paused = true;
  $('help-panel').classList.add('hidden');
  $('pause-sub').textContent = MODE_TITLE[currentName] ?? '';
  $('pause-hint').textContent = PAUSE_HINT[currentName] ?? '';
  $('pause-quality').classList.add('hidden');
  $('pause-settings').setAttribute('aria-expanded', 'false');
  // the HUD behind the backdrop must not take Tab focus or clicks
  for (const el of $('hud').children) if (el.id !== 'pause-panel') el.inert = true;
  $('pause-panel').classList.remove('hidden');
  $('pause-resume').focus();
}

function resumeGame() {
  if (!paused) return;
  paused = false;
  for (const el of $('hud').children) el.inert = false;
  $('pause-panel').classList.add('hidden');
}

function togglePause() { if (paused) resumeGame(); else pauseGame(); }

function restartMode() {
  if (!currentMode) return;
  resumeGame();
  currentMode.restart();
}

$('pause-resume').onclick = resumeGame;
$('pause-restart').onclick = restartMode;
$('pause-settings').onclick = () => {
  const open = $('pause-quality').classList.toggle('hidden');
  $('pause-settings').setAttribute('aria-expanded', String(!open));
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

function armBack() {
  if (backArmed) return;
  try { history.pushState({ sprunki: currentName }, ''); backArmed = true; } catch { /* sandboxed: no trap */ }
}

function disarmBack() {
  if (!backArmed) return;
  backArmed = false;
  backSuppress = true;
  history.back();
}

addEventListener('popstate', () => {
  if (backSuppress) { backSuppress = false; return; }
  if (!backArmed || !currentMode) return;
  backArmed = false;
  if (paused) { showMenu(); return; }
  pauseGame();
  armBack();
});

// Controller: Start (standard mapping, button 9) toggles pause. The pad is
// polled per frame, but only after one has announced itself, so the loop
// costs nothing without a pad.
let padSeen = false;
let padStart = false;
addEventListener('gamepadconnected', () => { padSeen = true; });

function pollPad() {
  if (!padSeen || !currentMode) return;
  let down = false;
  for (const p of navigator.getGamepads?.() ?? []) if (p?.buttons[9]?.pressed) { down = true; break; }
  if (down && !padStart) togglePause();
  padStart = down;
}

addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    if (!$('help-panel').classList.contains('hidden')) { $('help-panel').classList.add('hidden'); return; }
    if (paused) { resumeGame(); return; }
    // a mode may claim Escape for its own cancel (wars: placement); this
    // listener was registered first, so the mode's own keydown handler never
    // got the event — showMenu() → exit() unbound it mid-dispatch
    if (currentMode?.onEscape?.()) return;
    if (currentMode) pauseGame();
    return;
  }
  // the modes bind their keys after this listener, so a paused mode gets
  // none of them (the mixer's 1–0 and P, the world's E, would still act)
  if (paused) e.stopImmediatePropagation();
});

// ---------------- main loop ----------------

const clock = new THREE.Clock();
engine.renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  pollPad();
  if (!paused) currentMode?.update(dt);
  engine.update(dt);
});

// debug / automation hook
window.__SPRUNKIVERSE__ = {
  engine, audio, ui, modes, selectMode, showMenu, pauseGame, resumeGame, restartMode,
  get mode() { return currentMode; },
  get modeName() { return currentName; },
  get paused() { return paused; },
};

boot().catch((e) => {
  console.error(e);
  $('load-status').textContent = 'Failed to load. Reload the page.';
});
