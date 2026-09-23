// ============================================================
//  SPRUNKI WARS — the data tables. Everything the sim knows about a
//  unit, a building, a tech, a difficulty, a map layout or a scenario
//  is a plain record here (the AoE2 lesson from G:\RTS-Projekt:
//  "everything that can be data, IS data"). wars.js runs the rules
//  generically and never hard-codes a stat, so balancing is an edit
//  in this file and nowhere else.
// ============================================================

export const PLAYER = 'player';
export const ENEMY = 'enemy';

export const BOUND_X = 92;       // battlefield half-width (XZ clamp)
export const BOUND_Z = 90;
export const UNIT_CAP = 60;      // per-faction hard cap (perf + pacing)
export const BUILD_MIN_Z = 24;   // a faction builds on its own half, at least this far from the centre line
export const CARRY = 12;         // beats a roadie hauls per trip (ROAD CASES raises it)
export const MINE_RATE = 11;     // beats mined per second while at a node
export const NODE_AMOUNT = 1600;
export const NODE_CROWD = 5;     // roadies per node before the others look elsewhere

export const FACTION = {
  [PLAYER]: { color: 0x35e0ff, css: '#35e0ff', name: 'YOUR BAND', tint: null },
  [ENEMY]:  { color: 0xff4d6d, css: '#ff4d6d', name: 'THE STATIC', tint: 'corrupt' },
};

// ------------------------------------------------------------
//  Units. `char` maps to a Sprunki spec in characters.js (and to the
//  toolbar portrait assets/sprunki/<char>.svg); `key` is the hotkey.
// ------------------------------------------------------------
export const UNITS = {
  roadie:    { name: 'ROADIE',    char: 'tunner', role: 'worker',    cost: 50,  build: 4,  hp: 70,  speed: 8.5, dmg: 5,  range: 1.8, cd: 1.1,  aggro: 0,  r: 0.7,  key: 'KeyZ', blurb: 'mines ♪ BEATS, fights only when ordered' },
  thumper:   { name: 'THUMPER',   char: 'thump',  role: 'melee',     cost: 75,  build: 6,  hp: 190, speed: 7.5, dmg: 16, range: 2.0, cd: 0.85, aggro: 17, r: 0.85, key: 'KeyX', blurb: 'melee tank' },
  wobbler:   { name: 'WOBBLER',   char: 'wobb',   role: 'ranged',    cost: 90,  build: 7,  hp: 90,  speed: 7,   dmg: 13, range: 15, cd: 1.15, aggro: 19, r: 0.7,  key: 'KeyC', proj: 0xffe28a, blurb: 'shoots at range' },
  chorister: { name: 'CHORISTER', char: 'chime',  role: 'healer',    cost: 100, build: 8,  hp: 100, speed: 7.5, dmg: 0,  range: 0,  cd: 0,    aggro: 0,  r: 0.7,  key: 'KeyV', heal: 18, healR: 11, healCd: 1.1, blurb: 'heals nearby allies' },
  diva:      { name: 'DIVA',      char: 'voxo',   role: 'artillery', cost: 150, build: 11, hp: 80,  speed: 5,   dmg: 46, range: 24, cd: 2.5,  aggro: 26, r: 0.8,  key: 'KeyB', proj: 0xffd9e8, aoe: 3.4, blurb: 'lobs area-blast artillery' },
  // STATIC STORM only: never trained, walks out of the Static every 5th wave
  boss:      { name: 'OWAKCX',    char: 'owakcx', role: 'melee',     cost: 0,   build: 0,  hp: 1500, speed: 5.2, dmg: 42, range: 2.8, cd: 1.3, aggro: 30, r: 1.6,  scale: 2.4, tint: 'void', boss: true, blurb: 'a horror from the Static' },
};
/** Toolbar order (and what the AI may train). */
export const TRAINABLE = ['roadie', 'thumper', 'wobbler', 'chorister', 'diva'];

// ------------------------------------------------------------
//  Buildings. `trains` lists producible unit keys; `attack` makes a
//  building shoot (the SPEAKER TOWER). `size` is the placement ghost's
//  footprint [w, h, d]; `sight` is its fog-of-war vision radius.
// ------------------------------------------------------------
export const BUILDINGS = {
  // the stage fires back like an AoE Town Center, so an early rush is a fight, not a teardown
  stage:  { name: 'MAIN STAGE',    hp: 2600, r: 5.5, footR: 6.8, trains: ['roadie'], depot: true, isMain: true, barY: 8.5, sight: 26, muzzleY: 6.2,
            attack: { dmg: 12, cd: 1.1, range: 16, proj: 0xdfe6ff, role: 'tower' } },
  studio: { name: 'STUDIO',        hp: 750,  r: 3.6, trains: ['thumper', 'wobbler', 'chorister', 'diva'], cost: 150, barY: 6, size: [6, 4, 6], key: 'KeyG', sight: 18, blurb: 'trains THUMPER, WOBBLER, CHORISTER and DIVA' },
  tower:  { name: 'SPEAKER TOWER', hp: 600,  r: 2,   trains: [], cost: 125, barY: 8.6, size: [3.4, 7.6, 3.4], key: 'KeyT', sight: 24, muzzleY: 6.6,
            attack: { dmg: 14, cd: 1.0, range: 18, proj: 0x8fe6ff, role: 'tower' }, blurb: 'a defensive speaker stack that blasts anything in range' },
};

// ------------------------------------------------------------
//  Counters (AoE2 attack/armour classes). COUNTERS[attackerRole][targetClass]
//  multiplies damage; the target class is a unit's role or 'building'.
//  ARMOUR[unitKey][attackerRole] is what the target shrugs off.
//
//  Deviation from the audit's table: ranged -> artillery 1.75 was added and
//  melee -> artillery lowered to 1.25. Without it the WOBBLER had no combat
//  prey at all (x1.5 only against healers and workers), so a clean triangle
//  now holds: THUMPER beats WOBBLER, WOBBLER beats DIVA, DIVA beats THUMPER
//  blobs; towers punish melee rushes and DIVAs out-range towers. Melee does
//  x0.6 to buildings, so the DIVA (x1.5) is the siege unit and a THUMPER mob
//  no longer flattens a Main Stage in 13 s. (At the audit's x2, three HARD
//  DIVAs levelled a 2200-HP stage in ~17 s from outside its reach; now the
//  stage has 2600 HP and it takes them ~35 s.)
// ------------------------------------------------------------
export const COUNTERS = {
  worker:    { building: 0.5 },
  melee:     { ranged: 1.3, healer: 1.25, building: 0.6 },
  ranged:    { artillery: 1.75, healer: 1.5, worker: 1.5, building: 0.5 },
  artillery: { melee: 1.75, building: 1.5 },
  tower:     { melee: 1.25, worker: 1.5 },
};
export const ARMOUR = {
  thumper: { ranged: 0.85 },
  boss:    { ranged: 0.8, tower: 0.8 },
};

/** Damage multiplier of an attacker role against a target (unit key or null for buildings). */
export function counterMul(fromRole, targetKey, targetIsBuilding) {
  const cls = targetIsBuilding ? 'building' : UNITS[targetKey]?.role;
  return (COUNTERS[fromRole]?.[cls] ?? 1) * (targetIsBuilding ? 1 : (ARMOUR[targetKey]?.[fromRole] ?? 1));
}

const keyLabel = (code) => code?.replace(/^Key/, '') ?? '';

/** "Strong vs … · Weak vs …", generated from the tables (tooltips, help). */
export function matchupText(key) {
  const def = UNITS[key];
  const strong = TRAINABLE.filter((k) => counterMul(def.role, k, false) > 1).map((k) => UNITS[k].name);
  if ((COUNTERS[def.role]?.building ?? 1) > 1) strong.push('buildings');
  const weak = TRAINABLE.filter((k) => counterMul(UNITS[k].role, key, false) > 1).map((k) => UNITS[k].name);
  if (counterMul('tower', key, false) > 1) weak.push('towers');
  const parts = [];
  if (strong.length) parts.push(`Strong vs ${strong.join(', ')}`);
  if (weak.length) parts.push(`Weak vs ${weak.join(', ')}`);
  return parts.join(' · ');
}

export function unitTip(key) {
  const d = UNITS[key];
  const m = matchupText(key);
  return `${d.name} (${d.cost} ♪, key ${keyLabel(d.key)}): ${d.blurb}.${m ? ` ${m}.` : ''}`;
}

export function buildingTip(key) {
  const d = BUILDINGS[key];
  let t = `${d.name} (${d.cost} ♪, key ${keyLabel(d.key)}): ${d.blurb}.`;
  if (d.attack) {
    const strong = TRAINABLE.filter((k) => counterMul(d.attack.role, k, false) > 1).map((k) => UNITS[k].name);
    const weak = TRAINABLE.filter((k) => (COUNTERS[UNITS[k].role]?.building ?? 1) > 1).map((k) => UNITS[k].name);
    if (strong.length) t += ` Strong vs ${strong.join(', ')}.`;
    if (weak.length) t += ` Weak vs ${weak.join(', ')}.`;
  }
  return t;
}

export const keyName = keyLabel;

// ------------------------------------------------------------
//  Techs — the UPGRADES row. `mods` feeds a faction's modifier set
//  (wars.js _recalcMods): carry is a new value, healR adds, every other
//  entry multiplies. `needs` gates one tech behind another.
// ------------------------------------------------------------
export const TECHS = {
  amp:     { name: 'AMP UP',       short: 'AMP UP',  cost: 200, icon: 'gi-bolt',     mods: { dmg: 1.3 },               desc: 'Every unit and tower hits 30% harder.' },
  cases:   { name: 'ROAD CASES',   short: 'CASES',   cost: 120, icon: 'gi-hex',      mods: { carry: 18 },              desc: 'ROADIES carry 18 ♪ per trip instead of 12.' },
  reverb:  { name: 'REVERB',       short: 'REVERB',  cost: 180, icon: 'gi-waveform', mods: { range: 1.2 },             desc: 'WOBBLER, DIVA and SPEAKER TOWER range +20%.' },
  harmony: { name: 'HARMONY',      short: 'HARMONY', cost: 150, icon: 'gi-heart',    mods: { heal: 1.5, healR: 3 },    desc: 'CHORISTERS heal 50% more and reach 3 further.' },
  armour:  { name: 'STAGE ARMOUR', short: 'ARMOUR',  cost: 200, icon: 'gi-shield',   mods: { bHp: 1.4 },               desc: 'Every building gets 40% more max HP, standing ones too.' },
  encore:  { name: 'ENCORE',       short: 'ENCORE',  cost: 250, icon: 'gi-star',     mods: { speed: 1.15 }, needs: 'amp', desc: 'Every unit moves 15% faster.' },
};
/** A faction's modifiers before any tech. */
export const BASE_MODS = { dmg: 1, carry: CARRY, range: 1, heal: 1, healR: 0, bHp: 1, speed: 1 };
export const TECH_ORDER = ['amp', 'cases', 'reverb', 'harmony', 'armour', 'encore'];

// ------------------------------------------------------------
//  Difficulty — picked before the match. Every curve is CAPPED (the old
//  AI grew without bound: x2 damage at 5:00, x3 at 10:00). `hype` is THE
//  STATIC's damage multiplier over match time t (s), shown as the HYPE chip;
//  `assist` is their bonus income in beats/s on top of mining; `aiTick` is
//  how often (s) the AI may queue a unit; `waveCap` is the most units one
//  wave may take along (the rest stay home and defend); `studios` is how
//  many studios the AI keeps once it banks the beats.
// ------------------------------------------------------------
export const DIFFICULTY = {
  easy: {
    name: 'EASY', blurb: 'A relaxed Static: no bonus income, small late waves.',
    assist: () => 0, hype: () => 1,
    firstWave: 90, waveEvery: () => 60, waveMin: 6, waveCap: (t) => Math.min(14, 5 + t / 60), workers: 4, aiTick: 4.5, studios: 1,
    counter: false, rebuild: false, defend: true, techs: false, towers: false, fog: false,
    storm: { size: 0.7, hype: 1.15 },
  },
  normal: {
    name: 'NORMAL', blurb: 'The Static rebuilds, defends and hypes up to x1.15.',
    assist: () => 1.5, hype: (t) => Math.min(1.15, 1 + t / 1200),
    firstWave: 60, waveEvery: (t) => Math.max(30, 50 - t / 15), waveMin: 4, waveCap: (t) => Math.min(24, 6 + t / 30), workers: 6, aiTick: 3, studios: 2,
    counter: false, rebuild: true, defend: true, techs: false, towers: false, fog: false,
    storm: { size: 1, hype: 1.35 },
  },
  hard: {
    name: 'HARD', blurb: 'Counter-picks your army, buys upgrades, hypes up to x1.5. Fog of war.',
    assist: (t) => Math.min(12, 3.5 * (1 + t / 130)), hype: (t) => Math.min(1.5, 1 + t / 450),
    firstWave: 40, waveEvery: (t) => Math.max(20, 42 - t / 12), waveMin: 3, waveCap: () => Infinity, workers: 7, aiTick: 2.2, studios: 3,
    counter: true, rebuild: true, defend: true, techs: true, towers: true, fog: true,
    storm: { size: 1.25, hype: 1.6 },
  },
  sprunked: {
    name: 'SPRUNKED', blurb: 'HARD in the horror phase: the Static hypes up to x1.8. Fog of war.',
    assist: (t) => Math.min(16, 4 * (1 + t / 110)), hype: (t) => Math.min(1.8, 1.1 + t / 360),
    firstWave: 35, waveEvery: (t) => Math.max(18, 38 - t / 12), waveMin: 3, waveCap: () => Infinity, workers: 8, aiTick: 2, studios: 3,
    counter: true, rebuild: true, defend: true, techs: true, towers: true, fog: true, horror: true,
    storm: { size: 1.5, hype: 1.9 },
  },
};
export const DIFF_ORDER = ['easy', 'normal', 'hard', 'sprunked'];

// ------------------------------------------------------------
//  Layouts — battlefields built from shared blocks (AoE2 section 3):
//  node spots, per-faction bases (main stage, studio, starting force) and
//  optional extras. z > 0 is the player's half.
// ------------------------------------------------------------
const HOME_NODES = [[-26, 68], [26, 68]];
const PLAYER_BASE = { z: 74, studio: [-38, 74], roadies: 4, thumpers: 2 };
export const LAYOUTS = {
  // the classic mirrored skirmish; the studios sit off the node-to-stage lines
  mirror: {
    nodes: [...HOME_NODES, [-26, -68], [26, -68], [0, 0], [-42, 6], [42, -6]],
    bases: { [PLAYER]: PLAYER_BASE, [ENEMY]: { z: -74, studio: [38, -74], roadies: 4, thumpers: 2 } },
  },
  // STATIC STORM: your base only; the Static pours out of three gates
  storm: {
    nodes: [...HOME_NODES, [0, 22], [-44, 30], [44, 30]],
    nodeAmount: 2600,
    bases: { [PLAYER]: PLAYER_BASE },
    gates: [[-58, -84], [0, -88], [58, -84]],
  },
  // GIG 1: a small Static outpost (no Main Stage, no economy) to flatten
  outpost: {
    nodes: [...HOME_NODES, [0, 22]],
    bases: { [PLAYER]: { ...PLAYER_BASE, thumpers: 0 } },
    extras: {
      [ENEMY]: {
        buildings: [['studio', 10, -34], ['tower', -8, -26]],
        units: [['thumper', 0, -22], ['thumper', 4, -22], ['wobbler', 2, -30]],
      },
    },
  },
};

// ------------------------------------------------------------
//  Scenarios = layout + rule modules (rules.js, the RA3 "libraries") +
//  which AI runs. `record` says what the personal best measures.
//  Campaign gigs carry their own difficulty and unlock in order.
// ------------------------------------------------------------
export const SCENARIOS = {
  skirmish: {
    name: 'SKIRMISH', short: 'SKIRMISH', layout: 'mirror', ai: 'skirmish', record: 'time',
    rules: [['holdStage'], ['destroyMain']],
    blurb: 'Level THE STATIC\'s Main Stage before they level yours.',
    intro: 'SPRUNKI WARS — gather ♪, build a band, level THE STATIC\'s Main Stage.',
  },
  storm: {
    name: 'STATIC STORM', short: 'STORM', layout: 'storm', ai: 'waves', record: 'waves',
    rules: [['holdStage'], ['surviveWaves', { first: 50, every: 45, base: 3, grow: 1.5, bossEvery: 5 }]],
    blurb: 'No enemy base. Hold your stage against endless waves from three gates; every 5th wave brings a horror boss.',
    intro: 'STATIC STORM — the first wave comes in 50 s. Mine, train, build SPEAKER TOWERS.',
  },
  gig1: {
    name: 'GIG 1 · FIRST GIG', short: 'GIG 1', campaign: 1, layout: 'outpost', ai: 'passive', record: 'time', difficulty: 'easy', beats: 400,
    rules: [['holdStage'], ['objectives', { steps: [
      { text: 'Train 3 THUMPERS', progress: (m) => [m.stats[PLAYER].trainedBy.thumper ?? 0, 3],
        hint: 'Press THUMPER (or X) three times. Your ROADIES keep mining ♪ on their own.' },
      { text: 'Flatten the Static outpost', progress: (m) => m._enemyBuildingsProgress(),
        hint: 'Select your band (drag a box, or ARMY) and right-click / tap the red buildings.' },
    ] }]],
    blurb: 'The tutorial gig: train 3 THUMPERS, then flatten a small Static outpost.',
    intro: 'GIG 1 — train 3 THUMPERS at your STUDIO.',
  },
  gig2: {
    name: 'GIG 2 · SOUNDCHECK', short: 'GIG 2', campaign: 2, layout: 'storm', ai: 'waves', record: 'time', difficulty: 'normal',
    rules: [['holdStage'], ['surviveWaves', { first: 55, every: 42, base: 3, grow: 1.4, bossEvery: 5, total: 5 }]],
    blurb: 'Hold your stage through 5 Static waves. The last one brings a boss.',
    intro: 'GIG 2 — five waves are coming. The first in 55 s.',
  },
  gig3: {
    name: 'GIG 3 · HEADLINER', short: 'GIG 3', campaign: 3, layout: 'mirror', ai: 'skirmish', record: 'time', difficulty: 'hard',
    rules: [['holdStage'], ['destroyMain']],
    blurb: 'A full skirmish on HARD, fog of war included. Win it and you headline.',
    intro: 'GIG 3 — HEADLINER. THE STATIC plays HARD tonight.',
  },
};
export const SCEN_ORDER = ['skirmish', 'storm', 'gig1', 'gig2', 'gig3'];
