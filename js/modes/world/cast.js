// ============================================================
//  SPRUNKI WORLD — the island's cast: all 20 Sprunkis, their
//  day plans, persona lines and battle tiers.
//
//  The ten original villagers keep the lines they have in
//  characters.js. The ten Studio-only members get theirs here,
//  ported from JasonBox 3D (strings.js, English set) and moved to
//  this island's geography; the third line of each still tells
//  the player where to find them, so the schedule can be
//  discovered by talking instead of read from a menu.
// ============================================================
import { CHARACTERS, CHARACTERS_EXTRA } from '../../characters.js';

// The clock, in hours. One in-game hour is DAY_LENGTH / 24 = 10 s.
export const HOURS = Object.freeze({
  wake: 5.5,      // breakfast on the plaza
  work: 8,
  lunch: 11.5,
  work2: 13,
  show: 17,       // the evening show at the stage
  night: 22,      // bedtime, and the dark show for a legend
});

/** Night as the villagers live it: 22:00 to 05:30. */
export const isNightHour = (H) => H >= HOURS.night || H < HOURS.wake;
/** Is H inside [a, b)? Windows may wrap past midnight (a > b). */
export const inHours = (H, a, b) => (a <= b ? H >= a && H < b : H >= a || H < b);
/** "05:30" */
export const fmtHour = (H) => {
  const h = Math.floor(((H % 24) + 24) % 24), m = Math.floor((H % 1) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

// What the ten studio-only members are like on the island.
const EXTRA = {
  funbot: {
    agenda: 'A drum machine with feelings. Wanders the plaza all day.',
    lines: ['BEEP. Amen break engaged.', 'I dream in 44.1 kHz.', 'Recharging at sundown. Plaza patrol until then.'],
  },
  tunner: {
    agenda: 'Fishes off the pier. Whistles in tune, mostly.',
    lines: ['Howdy. Tunner here.', 'I whistle when the fish bite.', 'The pier. Me. Whistling. All afternoon.'],
  },
  owakcx: {
    agenda: 'Wind-up energy. Runs laps on the beach every morning.',
    lines: ['OWAKCX! Pronounced... uh...', 'Wind-up! Spinny-spinny!', 'I run laps along the beach in the mornings.'],
  },
  jevin: {
    agenda: 'Hood up, choir behind him. Lurks by the houses at dusk.',
    lines: ['Jevin. The hood stays ON.', 'The choir follows me. Creepy, right?', 'I lurk by the houses in the evening.'],
  },
  sun: {
    agenda: 'Rises before the sun. Rules the field at noon.',
    lines: ['GOOD MORNING! ALWAYS!', 'Sunshine and piano for everyone!', 'I rise BEFORE the sun. Noon at the field is MY time.'],
  },
  simon: {
    agenda: 'Rings the morning bell. Speaks in square waves.',
    lines: ['SIMON SAYS: hi!', 'Square waves are the honest waves.', 'I announce from the bell every morning.'],
  },
  vineria: {
    agenda: 'Tends the grove. Her flowers hum along.',
    lines: ['The flowers sing, if you listen.', 'My garden is my choir.', 'I water the grove in the morning.'],
  },
  gray: {
    agenda: 'Sleeps all day. Only the grove sees him at night.',
    lines: ['...what. I was almost asleep.', 'Night is better. Quieter.', "Don't find me. Especially not in the grove at night."],
  },
  mara: {
    agenda: 'Gossips in harmony. Always fixing her ribbon.',
    lines: ['Hihi! Is my ribbon straight?', 'The choir lives in my ponytail... I think.', 'I pick flowers by the grove.'],
  },
  lime: {
    agenda: 'A computer who computes beats. At night. LOUDLY.',
    lines: ['HI! I AM MR. FUN COMPUTER!', 'MY SONG IS 100% VIRUS-FREE!', 'I COMPUTE BEATS AT NIGHT! ON THE PLAZA!'],
  },
};

/**
 * The world's 20 villagers as fresh spec objects (never the shared ones from
 * characters.js, so nothing added here leaks into the Studio or God mode).
 */
export function worldCast() {
  return [
    ...CHARACTERS.map((c) => ({ ...c })),
    ...CHARACTERS_EXTRA.map((c) => ({ ...c, ...(EXTRA[c.id] ?? { agenda: '', lines: ['...'] }) })),
  ];
}

// Daytime jobs of the ten originals (unchanged from the ten-villager island).
const WORK = {
  thump: { at: 'rocks', act: 'work' },
  snapp: { at: 'stall1', act: 'talk' },
  tika: { at: 'grove', act: 'work' },
  boom: { at: 'bench', act: 'sleep' },
  wobb: { at: 'stall2', act: 'work' },
  chime: { at: 'bell', act: 'sing' },
  nova: { at: 'stage', act: 'sing' },
  drift: { at: 'field', act: 'work' },
  voxo: { at: 'stage', act: 'sing' },
  // the studio members
  funbot: { at: 'plaza', act: 'wander' },
  tunner: { at: 'pier', act: 'work' },
  owakcx: { at: 'rocks', act: 'work' },
  jevin: { at: 'plaza', act: 'wander' },
  sun: { at: 'plaza', act: 'wander' },
  simon: { at: 'plaza', act: 'wander' },
  vineria: { at: 'grove', act: 'work' },
  gray: { at: 'grove', act: 'wander' },
  mara: { at: 'grove', act: 'wander' },
  lime: { at: 'stall2', act: 'work' },
};

// planFor runs for twenty villagers every frame: hand out shared, frozen
// plan objects instead of allocating new ones.
const PLANS = new Map();
const plan = (at, act) => {
  const k = `${at}/${act}`;
  let v = PLANS.get(k);
  if (!v) PLANS.set(k, v = Object.freeze({ at, act }));
  return v;
};

/**
 * Where a villager wants to be at hour H, and doing what.
 * Returns { at, act } where `at` is a POI key, 'home' or 'show' (the world
 * decides performer or audience), and act is an animation-ish activity:
 * sleep | idle | talk | work | sing | dance | wander | laps | circle | haunt | lurk.
 * `dark` = the dark show is on: nobody sleeps through it (a plain boolean,
 * so the per-frame call allocates nothing).
 */
export function planFor(id, H, dark = false) {
  // --- the night people first ---
  if (id === 'echo') {
    if (dark) return plan('stageFront', 'dance');
    if (inHours(H, 23, 4)) return plan('shore', 'haunt');
    if (inHours(H, 17.5, 23) || inHours(H, 4, 5)) return plan('plaza', 'circle');
    return plan('hidden', 'hidden');
  }
  if (id === 'gray') {
    if (isNightHour(H)) return plan('grove', 'wander');
    return plan('home', 'sleep');
  }
  if (dark && isNightHour(H)) return plan('show', 'dance');

  // --- personal quirks ---
  if (id === 'sun') {
    // up before the sun, in bed at sunset
    if (H < 5 || H >= 18) return plan('home', 'sleep');
    if (inHours(H, 11, 14)) return plan('field', 'sing');
    if (H < HOURS.work) return plan('plaza', 'idle');
    return plan('plaza', 'wander');
  }
  if (id === 'lime') {
    // MR. FUN COMPUTER keeps computer hours
    if (isNightHour(H)) return plan('plaza', 'wander');
    if (H < 12) return plan('home', 'sleep');
    if (H < HOURS.show) return plan('stall2', 'work');
    return plan('show', 'dance');
  }
  if (id === 'owakcx' && inHours(H, HOURS.wake, HOURS.lunch)) return plan('beach', 'laps');
  if (id === 'simon' && inHours(H, HOURS.wake, HOURS.lunch)) return plan('bell', 'sing');
  if (id === 'jevin' && inHours(H, HOURS.show, HOURS.night)) return plan('houses', 'lurk');
  if (id === 'mara' && inHours(H, HOURS.lunch, HOURS.work2)) return plan('stall1', 'talk');

  // --- everyone else's day ---
  if (isNightHour(H)) return plan('home', 'sleep');
  if (H < HOURS.work) return plan('plaza', 'idle');
  if (H < HOURS.lunch) return WORK[id] ?? plan('plaza', 'idle');
  if (H < HOURS.work2) return plan('plaza', 'talk');
  if (H < HOURS.show) return WORK[id] ?? plan('plaza', 'idle');
  return plan('show', 'dance');
}

// Who can take the stage at the evening show, per slot. The ones whose own
// plan keeps them away from the show (BLACK, GRAY, MR. SUN, JEVIN) are not on
// the rota; the player can still call anyone who is at the stage up by hand.
export const SLOT_CATS = ['beat', 'effect', 'melody', 'voice'];
const ROTA = {
  beat: ['thump', 'snapp', 'tika', 'funbot', 'tunner'],
  effect: ['wobb', 'owakcx'],
  melody: ['chime', 'nova', 'drift', 'boom', 'simon'],
  voice: ['voxo', 'vineria', 'mara', 'lime'],
};
/** Tonight's four performers, one per category, rotating with the day. */
export function lineupFor(day) {
  return SLOT_CATS.map((cat, k) => {
    const r = ROTA[cat];
    return r[(day + k) % r.length];
  });
}

// Beat-battle opponents and their tier (JasonBox's ladder, on this cast).
export const BATTLERS = Object.freeze({
  thump: 1, snapp: 1, tika: 1, chime: 1,
  sun: 2, tunner: 2, nova: 2,
  wobb: 3,
});

// Fame titles, shown in the fame chip.
const TITLES = [[0, 'NEWCOMER'], [15, 'BACKUP DANCER'], [40, 'LOCAL HERO'], [80, 'HEADLINER'], [130, 'SUPERSTAR']];
export function titleFor(fame, legend) {
  if (legend) return 'VILLAGE LEGEND';
  let t = TITLES[0][1];
  for (const [min, name] of TITLES) if (fame >= min) t = name;
  return t;
}
