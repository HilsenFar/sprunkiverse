// ============================================================
//  SPRUNKI WARS — rule modules (the RA3 mission "libraries" from
//  G:\RTS-Projekt: lib_end_mission, lib_skirmish_setup, ...). A scenario
//  lists the rules it runs; each rule is a small object:
//
//    tick(dt)        advance its own clock (optional)
//    check()         null, or the winning faction
//    hud()           a short status line for the stats row (optional)
//    unitKilled(u)   bookkeeping hook (optional)
//    save() / load() its state for the match save (optional)
//
//  Rules talk to the mode only through a few documented calls
//  (m._mainOf, m.stats, m._launchWave, m._waveCleared, m._objectiveDone),
//  so a new mission is data plus, at most, one new rule here.
// ============================================================
import { PLAYER, ENEMY } from './data.js';

/** Lose when your Main Stage falls. Every scenario runs it. */
function holdStage(m) {
  return { check: () => (m._mainOf[PLAYER] && !m._mainOf[PLAYER].alive ? ENEMY : null) };
}

/** Win by levelling THE STATIC's Main Stage. */
function destroyMain(m) {
  return { check: () => (m._mainOf[ENEMY] && !m._mainOf[ENEMY].alive ? PLAYER : null) };
}

/**
 * Waves from the layout's gates: wave n brings round((base + grow*(n-1)) * size)
 * units, every `bossEvery`-th a boss. With `total` the rule is won once that
 * many waves are cleared; without it the storm never ends and the score is
 * the number of waves cleared.
 */
function surviveWaves(m, o) {
  const s = { n: 0, cleared: 0, timer: o.first ?? o.every, left: {} };
  return {
    kind: 'waves',
    get launched() { return s.n; },
    get cleared() { return s.cleared; },
    get total() { return o.total ?? 0; },
    tick(dt) {
      if (o.total && s.n >= o.total) return;
      s.timer -= dt;
      if (s.timer > 0) return;
      s.n++;
      s.timer = o.every;
      const spawned = m._launchWave(s.n, o);
      if (spawned > 0) s.left[s.n] = spawned;
      else { s.cleared++; m._waveCleared(s.n); }   // the army cap swallowed it: count it as held
    },
    unitKilled(u) {
      const k = u.waveId;
      if (!k || !(s.left[k] > 0)) return;
      if (--s.left[k] === 0) {
        delete s.left[k];
        s.cleared++;
        m._waveCleared(k);
      }
    },
    check: () => (o.total && s.cleared >= o.total ? PLAYER : null),
    hud() {
      const of = o.total ? `/${o.total}` : '';
      if (o.total && s.n >= o.total) return `WAVE ${s.n}${of} · CLEAR THEM`;
      return s.n === 0 ? `FIRST WAVE ${Math.ceil(s.timer)}s` : `WAVE ${s.n}${of} · NEXT ${Math.ceil(s.timer)}s`;
    },
    save: () => ({ n: s.n, cleared: s.cleared, timer: Math.round(s.timer * 10) / 10, left: { ...s.left } }),
    load(v) {
      if (!v || typeof v !== 'object') return;
      s.n = Math.max(0, v.n | 0);
      s.cleared = Math.max(0, v.cleared | 0);
      s.timer = Number.isFinite(v.timer) ? v.timer : o.every;
      s.left = {};
      for (const [k, c] of Object.entries(v.left ?? {})) if (c > 0) s.left[k] = c | 0;
    },
  };
}

/**
 * A checklist, done in order. Each step: { text, progress(m) -> [have, need], hint }.
 * The last step completed wins the scenario.
 */
function objectives(m, o) {
  const s = { i: 0 };
  const status = (step) => {
    const [have, need] = step.progress(m);
    return { have: Math.min(have, need), need, done: have >= need };
  };
  return {
    kind: 'objectives',
    tick() {
      while (s.i < o.steps.length && status(o.steps[s.i]).done) {
        s.i++;
        m._objectiveDone(s.i, o.steps);
      }
    },
    check: () => (s.i >= o.steps.length ? PLAYER : null),
    hud() {
      const step = o.steps[s.i];
      if (!step) return 'ALL DONE';
      const st = status(step);
      return `${s.i + 1}/${o.steps.length} ${step.text.toUpperCase()}${st.need > 1 ? ` ${st.have}/${st.need}` : ''}`;
    },
    get step() { return o.steps[s.i] ?? null; },
    save: () => ({ i: s.i }),
    load(v) { if (v && Number.isFinite(v.i)) s.i = Math.max(0, Math.min(o.steps.length, v.i | 0)); },
  };
}

export const RULES = { holdStage, destroyMain, surviveWaves, objectives };

/** The rule set a scenario asks for: [['name', opts], ...] -> rule objects. */
export function makeRules(m, scen) {
  return (scen.rules ?? []).map(([name, opts]) => {
    const f = RULES[name];
    if (!f) throw new Error(`wars: unknown rule "${name}"`);
    return f(m, opts ?? {});
  });
}
