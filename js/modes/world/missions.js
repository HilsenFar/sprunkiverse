// ============================================================
//  SPRUNKI WORLD — the mission chain
//
//  Twelve missions in the mould of JasonBox 3D's ladder: one new
//  mechanic at a time (collect → deliver against a deadline →
//  battle → night-only find → timed battle → multi-evening show →
//  champion → the Grand Concert), with prerequisites, time windows
//  and a finale that makes JASON the Village Legend.
//
//  States: 'available' (the giver will offer it once its
//  prerequisites are done), 'active', 'ready' (the goal is met,
//  return to the giver), 'done'. 'locked' is never stored; it is
//  what a mission with unmet prerequisites reads as.
// ============================================================
import { fmtHour, inHours } from './cast.js';

export const MISSIONS = {
  lostbeat: {
    giver: 'thump', title: 'THE LOST BEATS', fame: 10, type: 'collect', need: 3,
    desc: 'Three of my beat-orbs rolled off into the wild. Follow the red beams and bring them back!',
    remind: 'The orbs glow red — you can see their beams from the plaza. Go get them!',
    complete: 'MY BEATS! The ground shall shake again. You are alright, JASON.',
    progress: (m) => `Beat-orbs: ${m.count}/3`,
  },
  delivery: {
    giver: 'chime', title: 'A MELODY FOR DURPLE', fame: 8, type: 'deliver', to: 'nova',
    offer: [5.5, 15], deadline: 17,
    desc: 'I wrote Durple a tiny melody-crystal for tonight. Deliver it before the evening show at 17:00? They practise at the stage!',
    remind: 'Durple needs that melody-crystal before 17:00!',
    late: 'Oh no, the show started without it. Come back tomorrow morning, I will write a new one!',
    notNow: 'I am still writing today\'s melody... come back in the morning!',
    complete: '(DURPLE) A melody? For ME? …it is actually beautiful. Tell Sky… thanks.',
    progress: () => 'Bring the crystal to DURPLE by 17:00',
  },
  battle: {
    giver: 'nova', title: 'BEAT BATTLE: DURPLE', fame: 15, type: 'battle', opp: 'nova', tier: 2,
    desc: 'You? Battle ME? Adorable. I play a phrase, you play it back on the beat. Score 65% or you are just noise.',
    remind: 'Ready to lose? Talk to me and we go again.',
    complete: '…I lost?! Ugh. Respect, JASON. RESPECT.',
    progress: () => 'Defeat DURPLE in a beat battle',
  },
  harvest: {
    giver: 'drift', title: 'HARVEST HANDS', fame: 8, type: 'collect', need: 5,
    desc: 'The golden crops are ready, friend. Gather five of them from my field, nice and slow.',
    remind: 'Five golden crops. The field hums east of the plaza.',
    complete: 'The field thanks you. The drone of the earth grows warmer.',
    progress: (m) => `Golden crops: ${m.count}/5`,
  },
  ribbon: {
    giver: 'mara', title: 'THE LOST RIBBON', fame: 6, type: 'collect', need: 1,
    desc: 'My lucky ribbon blew away! I think it landed down by the pier... Find it? Hihi, please?',
    remind: 'Pink, sparkly, somewhere by the pier. You cannot miss it!',
    complete: 'MY RIBBON! Now my ponytail can sing again. Hihi!',
    progress: (m) => (m.count ? 'Bring the ribbon back to PINKI' : 'Find PINKI\'s ribbon near the pier'),
  },
  gray: {
    giver: 'simon', title: 'WHERE IS GRAY?', fame: 10, type: 'find', npc: 'gray', hours: [22, 5.5],
    prereq: 'lostbeat',
    desc: 'SIMON SAYS: find GRAY! Nobody has seen him in daylight for weeks. Try the grove after 22:00.',
    remind: 'GRAY only comes out at night. The grove, after 22:00.',
    complete: '(GRAY) ...you found me. Fine. Tell Simon I am... fine. Now let me wander.',
    progress: () => 'Find GRAY in the grove at night',
  },
  sunshine: {
    giver: 'sun', title: 'SUNSHINE SHOWDOWN', fame: 12, type: 'battle', opp: 'sun', tier: 2, hours: [11, 14],
    prereq: 'battle',
    desc: 'You beat DURPLE? HA! Battle ME at high noon, 11:00 to 14:00, on my field. The sun is strongest then!',
    remind: 'High noon! 11:00 to 14:00, at the field. BRING SUNSCREEN!',
    complete: 'You out-shone the SUN?! Tomorrow I will rise even EARLIER!',
    progress: () => 'Beat MR. SUN at the field',
  },
  fisher: {
    giver: 'tunner', title: 'FISHER\'S RHYTHM', fame: 10, type: 'battle', opp: 'tunner', tier: 2,
    prereq: 'battle',
    desc: 'Fish only bite when the rhythm is right. Show me yours, partner. I am on the pier most afternoons.',
    remind: 'Come find me on the pier. Afternoons, mostly.',
    complete: 'Well I\'ll be. The fish are biting on YOUR beat now.',
    progress: () => 'Beat TUNNER in a battle',
  },
  encore: {
    giver: 'voxo', title: 'ENCORE ×3', fame: 15, type: 'concerts', need: 3,
    prereq: 'delivery',
    desc: 'A true star plays every night! Join the evening show on three different evenings. 17:00 to 22:00: climb the stage and press E!',
    remind: 'Join the evening show at the stage, one evening at a time. 17:00 to 22:00.',
    complete: 'Three nights! The crowd knows your name now. Almost as well as mine.',
    progress: (m) => `Evenings on stage: ${m.count}/3`,
  },
  echohunt: {
    giver: 'echo', title: 'THE ECHO HUNT', fame: 12, type: 'collect', need: 5, night: true,
    offer: [23, 4],             // BLACK only talks about it by the water, deep in the night
    notNow: '...not here... find me by the water... when the night is deepest...',
    desc: '...five echoes... they fell out of the night... find them before dawn... they only glow in the dark...',
    remind: '...the echoes glow white... only at night...',
    complete: '...you hear it too now... tonight the island will not sleep...',
    progress: (m) => `Echoes: ${m.count}/5 (at night)`,
  },
  champion: {
    giver: 'wobb', title: 'THE CHAMPION\'S GAUNTLET', fame: 20, type: 'battle', opp: 'wobb', tier: 3,
    prereq: ['sunshine', 'fisher'],
    desc: 'So you beat the sun AND the fisherman. Cute. I am GOLD. Double time, eight notes a bar. Try me.',
    remind: 'The champion waits. Bring your fastest fingers.',
    complete: '...I have been OUT-GOLDED. The title is yours, champion.',
    progress: () => 'Beat GARNOLD, the island champion',
  },
  grand: {
    giver: 'thump', title: 'THE GRAND CONCERT', fame: 25, type: 'grand',
    prereq: ['lostbeat', 'delivery', 'battle', 'harvest', 'gray', 'encore', 'champion'],
    desc: 'Everyone on this island owes you one now. Tonight EVERYONE plays. Climb the stage between 17:00 and 22:00 and start the Grand Concert!',
    remind: 'Climb the stage between 17:00 and 22:00 and press E. EVERYONE plays.',
    complete: 'The whole island played as ONE. JASON... you are the legend now.',
    progress: () => 'Start the Grand Concert (17:00–22:00)',
  },
};

/** The order missions are offered, logged and resolved per giver. */
export const MISSION_ORDER = Object.keys(MISSIONS);

export const freshMissions = () =>
  Object.fromEntries(MISSION_ORDER.map((k) => [k, { state: 'available', count: 0 }]));

const prereqs = (def) => (def.prereq ? [].concat(def.prereq) : []);

/** Stored state, or 'locked' while an available mission's prerequisites are open. */
export function stateOf(missions, id) {
  const m = missions[id];
  if (!m) return 'locked';
  if (m.state === 'available' && !prereqs(MISSIONS[id]).every((p) => missions[p]?.state === 'done')) return 'locked';
  return m.state;
}

/** The mission a giver talks about now: the first one of theirs that is not done or locked. */
export function missionFor(giver, missions) {
  return MISSION_ORDER.find((id) => MISSIONS[id].giver === giver
    && !['done', 'locked'].includes(stateOf(missions, id))) ?? null;
}

/** "11:00–14:00", or '' for a mission without a window. */
export function windowLabel(def) {
  const w = def.hours ?? null;
  return w ? `${fmtHour(w[0])}–${fmtHour(w[1])}` : '';
}

/** Is hour H inside the mission's completion window (always true without one)? */
export const inWindow = (def, H) => !def.hours || inHours(H, def.hours[0], def.hours[1]);
