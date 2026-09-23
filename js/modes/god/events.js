// ============================================================
//  GOD MODE — island events.
//
//  Nothing in the sim was random at the game level, so every game played
//  the same and a won island sat still for good. Every 70-130 s one event
//  from this table is drawn, weighted by the state of the tribe (a festival
//  only when they are happy, a grumble only when they are not), never the
//  same one twice in a row and never one that ran in the last 3 minutes.
//  Events keep coming after the victory, so the island stays alive.
//
//  Each entry: { id, icon, name, hint, minAge, once?, dur (s),
//    weight(g) -> number, start(g, e), tick?(g, e, dt), frame?(g, e, dt),
//    end(g, e) }.
//  `e` is the running instance: { def, t (s left), done, ... }. Set
//  e.done = true to end early. tick runs every sim tick (1.6 s), frame every
//  rendered frame (visuals only). end() must undo everything start() did,
//  because a restart or a save/reload also ends the event.
//
//  The helpers used here (g._landPoint, g._addBerryBush, g._spawnWanderer,
//  g._strikeLightning, g._launchMeteor, g._startParty, g._setStrike,
//  g._collapse, g._spawnPickup, g._boostResearch, g._setEclipse, g.atmo)
//  live in god.js.
//
//  SOUND: no event starts or changes music by default. The festival's
//  blessing loops and the eclipse's horror phase only play under
//  ?sound=next (the owner's rule for anything that changes the music).
// ============================================================
import * as THREE from 'three';
import { rand, pick, DriftField } from '../../core/utils.js';

export const EVENT_COOLDOWN = 180;           // s before an event may come back

export const EVENTS = [
  {
    id: 'bloom', icon: '🫐', name: 'BERRY BLOOM', hint: 'Wild bushes fruit near the camp for a while.',
    minAge: 1, maxAge: 2, dur: 150,
    weight: (g) => (g.food > 120 ? 1 : 3),
    start(g, e) {
      e.bushes = [];
      for (let i = 0; i < 2; i++) {
        const p = g._landPoint(12, 30, { around: g.campfire.pos, clearOf: 4 });
        if (p) e.bushes.push(g._addBerryBush(p, { temp: true }));
      }
      if (!e.bushes.length) e.done = true;
    },
    end(g, e) { for (const b of e.bushes ?? []) g._removeBerryBush(b); },
  },
  {
    id: 'wanderer', icon: '🛶', name: 'A WANDERER', hint: 'A Sprunki paddles in to join the tribe. Smite them instead: +15✦.',
    minAge: 1, dur: 45,
    weight: (g) => (g._alive().length < g._popCap().cap ? 2 : 0),
    start(g, e) {
      e.v = g._spawnWanderer();
      if (!e.v) e.done = true;
    },
    tick(g, e) { if (!e.v || e.v.dead || !e.v.wanderer) e.done = true; },
    end(g, e) {
      // time ran out on the walk in: they join where they stand
      if (e.v && !e.v.dead && e.v.wanderer) g._welcome(e.v);
    },
  },
  {
    id: 'storm', icon: '⛈', name: 'STORM FRONT', hint: 'Lightning walks the island and fells trees (+3🪵). MUSIC calms it.',
    minAge: 2, dur: 35,
    weight: () => 2,
    start(g, e) {
      const tier = g.ctx.engine.tier;
      const c = g.controls?.target ?? new THREE.Vector3();
      e.rain = new DriftField(g.scene, {
        count: Math.round(1600 * tier.particles), box: { x: 90, y: 36, z: 90 },
        center: new THREE.Vector3(c.x, 16, c.z), size: 0.14, color: 0xa9c4ff,
        opacity: 0.5, rise: -26, wobble: 0.12, sizeJitter: 0.3,
      });
      e.origin = new THREE.Vector3(c.x, 0, c.z);
      e.next = rand(2, 4);
      g.atmo.storm = 1;
    },
    tick(g, e, dt) {
      if (g.musicBless > 0) { e.done = true; g.toast('The music calms the storm.'); return; }
      e.next -= dt;
      if (e.next > 0) return;
      e.next = rand(5, 9);
      // half the bolts find a tree (wood for the tribe), the rest open ground;
      // both keep clear of villagers — the storm scares, it does not kill
      const trees = g.trees.filter((t) => t.alive && !g._villagerNear(t.pos, 4));
      if (trees.length && Math.random() < 0.5) g._strikeLightning(pick(trees).pos.clone(), { natural: true });
      else {
        const p = g._landPoint(8, 52, { clearOf: 4.5, awayFromVillagers: 4.5 });
        if (p) g._strikeLightning(p, { natural: true });
      }
    },
    frame(g, e, dt) {
      e.rain.update(dt);
      // the rain volume travels with the view
      const c = g.controls?.target;
      if (c) e.rain.points.position.set(c.x - e.origin.x, 0, c.z - e.origin.z);
    },
    end(g, e) { e.rain?.dispose(); g.atmo.storm = 0; },
  },
  {
    id: 'drought', icon: '☀', name: 'DROUGHT', hint: 'Every harvest yields 1 less food. HARVEST breaks it.',
    minAge: 2, dur: 60,
    weight: (g) => (g.farms.length && g.food > 60 ? 2 : 0),
    start(g) { g.atmo.drought = 1; },
    end(g) { g.atmo.drought = 0; },
  },
  {
    id: 'festival', icon: '🎉', name: 'FESTIVAL', hint: 'A free party: the tribe dances and twice as many are born.',
    minAge: 1, dur: 20,
    weight: (g) => (g._avgJoy() > 0.8 ? 3 : 0),
    start(g) { g._startParty(20, { event: true }); g._festival = true; },
    end(g) { g._festival = false; },
  },
  {
    id: 'grumble', icon: '💢', name: 'GRUMBLE', hint: 'The two unhappiest villagers strike: no work, no faith. MUSIC wins them back.',
    minAge: 1, dur: 120,
    weight: (g) => { const j = g._avgJoy(); return j < 0.5 ? 4 * (0.5 - j) : 0; },
    start(g, e) {
      e.who = g._alive().filter((v) => !v.wanderer).sort((a, b) => a.joy - b.joy).slice(0, 2);
      for (const v of e.who) g._setStrike(v, true);
      if (!e.who.length) e.done = true;
    },
    tick(g, e) {
      if (g.musicBless > 0 || e.who.every((v) => v.dead || v.joy > 0.6)) e.done = true;
    },
    end(g, e) { for (const v of e.who ?? []) g._setStrike(v, false); },
  },
  {
    id: 'termites', icon: '🪲', name: 'TERMITES', hint: 'A house smoulders. Tap it with 👁 LOOK and pay 10🪵 to save it.',
    minAge: 2, dur: 45,
    weight: (g) => (g.houseList.length >= 2 ? 1 : 0),
    start(g, e) {
      e.house = pick(g.houseList);
      e.smoke = 0;
      if (!e.house) e.done = true;
    },
    frame(g, e, dt) {
      if (!e.house || e.saved) return;
      e.smoke -= dt;
      if (e.smoke > 0) return;
      e.smoke = 0.45;
      g._burst(e.house.pos.clone().add(new THREE.Vector3(rand(-1, 1), 2.2, rand(-1, 1))),
        { count: 8, colors: [0x55504a, 0x3a3530, 0xff7a2e], speed: 0.7, gravity: 1.6, up: 1.4, life: 1.8, size: 0.34 });
    },
    end(g, e) { if (e.house && !e.saved) g._collapse(e.house); },
  },
  {
    id: 'omen', icon: '☄', name: 'METEOR OMEN', hint: 'Three rings glow: meteors land there in seconds. Each crater leaves a Star Shard (+20✦).',
    minAge: 3, dur: 14,
    weight: () => 1,
    start(g, e) {
      e.pts = [];
      for (let i = 0; i < 3; i++) {
        const p = g._landPoint(6, 42, { clearOf: 9, avoid: e.pts });
        if (p) e.pts.push(p);
      }
      if (!e.pts.length) { e.done = true; return; }
      e.rings = e.pts.map((p) => {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(g.lethal.meteor, 0.14, 8, 48),
          new THREE.MeshBasicMaterial({ color: 0xff5a1e, transparent: true, opacity: 0.8, depthWrite: false }));
        ring.userData.noShadow = true;
        ring.rotation.x = Math.PI / 2;
        ring.position.set(p.x, g._groundY(p.x, p.z) + 0.2, p.z);
        g.scene.add(ring);
        return ring;
      });
      // the tribe sees the sky burn and runs
      for (const p of e.pts) g._panicAround(p, g.lethal.meteor + 3, 5);
      e.fall = 6;
    },
    tick(g, e, dt) {
      if (e.fall === undefined || e.fall <= 0) return;
      e.fall -= dt;
      if (e.fall <= 0) for (const p of e.pts) g._launchMeteor(p, { omen: true });
    },
    frame(g, e) {
      const k = 0.55 + 0.35 * Math.sin(g.ctx.engine.time * 8);
      for (const r of e.rings ?? []) r.material.opacity = e.fall > 0 ? k : Math.max(0, r.material.opacity - 0.02);
    },
    end(g, e) {
      for (const r of e.rings ?? []) { r.removeFromParent(); r.geometry.dispose(); r.material.dispose(); }
    },
  },
  {
    id: 'eclipse', icon: '🌑', name: "BLACK'S ECLIPSE", hint: 'BLACK stands on your totem and joy drains. MUSIC, or a BOLT on BLACK (+50✦), banishes it.',
    minAge: 3, once: true, dur: 40,
    weight: () => 1,
    start(g, e) { g._setEclipse(true, e); },
    tick(g, e) {
      if (g.musicBless > 0) { e.done = true; g.toast('The music drives the eclipse away.'); return; }
      for (const v of g._alive()) v.joy = Math.max(0, v.joy - 0.02);
    },
    end(g, e) { g._setEclipse(false, e); },
  },
  {
    id: 'record', icon: '💿', name: 'LOST RECORD', hint: 'A glowing record fell from the sky. Whoever reaches it first speeds up the running rite (+25%).',
    minAge: 2, dur: 45,
    weight: (g) => (g.temple && g.research.active ? 1 : 0),
    start(g, e) {
      const p = g._landPoint(10, 38, { clearOf: 3 });
      if (!p) { e.done = true; return; }
      e.pick = g._spawnPickup(p, {
        kind: 'record',
        onPick: (v) => {
          g._boostResearch(0.25);
          g.toast(`${v.spec.name} found the lost record: the rite leaps ahead!`);
          e.done = true;
        },
      });
    },
    tick(g, e) { if (!g.research.active) e.done = true; },
    end(g, e) { if (e.pick) g._removePickup(e.pick); },
  },
];

export const EVENT_BY_ID = Object.fromEntries(EVENTS.map((d) => [d.id, d]));

/** Weighted draw among the events that may run now; null if none may. */
export function drawEvent(g, { last, cooldown, onceDone }) {
  const now = g._playT;
  const pool = [];
  let sum = 0;
  for (const d of EVENTS) {
    if (g.age < d.minAge || (d.maxAge && g.age > d.maxAge)) continue;
    if (d.once && onceDone.has(d.id)) continue;
    if (d.id === last) continue;
    if ((cooldown[d.id] ?? -Infinity) > now) continue;
    const w = d.weight(g);
    if (!(w > 0)) continue;
    pool.push([d, w]);
    sum += w;
  }
  if (!pool.length) return null;
  let r = Math.random() * sum;
  for (const [d, w] of pool) { r -= w; if (r <= 0) return d; }
  return pool[pool.length - 1][0];
}
