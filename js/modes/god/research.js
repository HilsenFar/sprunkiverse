// ============================================================
//  GOD MODE — the Groove Temple's research tree.
//
//  Faith had nothing to buy once the ages were done: it sat at its cap for
//  three quarters of a game. The temple turns it into a long-term choice.
//  Research DRAINS faith while it runs (it never charges up front), so
//  every rite competes with blessings, wrath and age-ups for the same pool,
//  and vibe keepers dancing at the temple make it go faster. The Monument
//  needs one tier-3 rite, which moves a focused win from ~8 to ~12-15 min.
//
//  Every number the rites change lives in `mods` (freshMods), which god.js
//  reads instead of literals. A save stores only the finished ids; the mods
//  are rebuilt by applying them in table order.
// ============================================================

export const BRANCHES = [
  { id: 'rhythm', name: 'RHYTHM', icon: '🥁', color: 0xffb35c },
  { id: 'harmony', name: 'HARMONY', icon: '🎶', color: 0x7cff9d },
  { id: 'devotion', name: 'DEVOTION', icon: '✦', color: 0xc9a0ff },
];

/** Every tunable the rites touch, at its base value. */
export function freshMods() {
  return {
    work: 1,               // work-speed multiplier (chop + gather)
    hunger: 1,             // hunger growth multiplier
    joyDecay: 0.008,       // joy lost per tick without music
    cure: 0.07,            // chance per tick that a sick villager recovers
    sickDmg: 0.045,        // health lost per tick while sick
    faithCap: 300,
    regrow: [16, 26],      // seconds before a felled tree regrows
    woodPer: 2,            // wood per felled tree
    farmYield: 2,          // food per gather cycle at a farm (berries stay 2)
    harvestFarm: 3,        // HARVEST bonus per farm (berries stay 3)
    xpTiers: [0, 8, 20],   // XP for gatherer / journeyman / maestro
    aura: 1,               // maestro bonus per cycle / tick
    musicDur: 14,          // seconds a MUSIC blessing lasts
    partyWork: 0,          // work rate kept while partying (0..1)
    anthemR: 0,            // ANTHEM also shields everyone within this radius
    fork: 0,               // BOLT forks to this many trees within 8 units
    starfall: false,       // meteor craters leave a faith-humming Star Shard
    monumentWood: 80,
  };
}

export const RESEARCH = [
  // ---- RHYTHM: the economy ----
  { id: 'worksongs', br: 'rhythm', tier: 1, age: 2, cost: 600, time: 45, needs: null,
    label: 'WORK SONGS', desc: 'Everyone works 15% faster.',
    fx: (m) => { m.work *= 1.15; } },
  { id: 'axebeat', br: 'rhythm', tier: 2, age: 2, cost: 1200, time: 70, needs: 'worksongs',
    label: 'AXE BEAT', desc: 'Trees regrow in 9-15 s and give +1 wood.',
    fx: (m) => { m.regrow = [9, 15]; m.woodPer += 1; } },
  { id: 'irrigation', br: 'rhythm', tier: 3, age: 3, cost: 2200, time: 100, needs: 'axebeat',
    label: 'IRRIGATION GROOVE', desc: 'Farms yield 3 food. HARVEST gives +6 per farm.',
    fx: (m) => { m.farmYield = 3; m.harvestFarm = 6; } },
  { id: 'masterclass', br: 'rhythm', tier: 4, age: 4, cost: 3500, time: 130, needs: 'irrigation',
    label: 'MASTER CLASS', desc: 'Journeyman at 5 XP, maestro at 13. Maestro bonus +2.',
    fx: (m) => { m.xpTiers = [0, 5, 13]; m.aura = 2; } },
  // ---- HARMONY: the people ----
  { id: 'lullabies', br: 'harmony', tier: 1, age: 2, cost: 600, time: 45, needs: null,
    label: 'LULLABIES', desc: 'Hunger grows 25% slower. Joy fades slower.',
    fx: (m) => { m.hunger = 0.75; m.joyDecay = 0.005; } },
  { id: 'healing', br: 'harmony', tier: 2, age: 2, cost: 1200, time: 70, needs: 'lullabies',
    label: 'HEALING CHORUS', desc: 'The sick recover 3x faster and suffer less.',
    fx: (m) => { m.cure = 0.2; m.sickDmg = 0.025; } },
  { id: 'choir', br: 'harmony', tier: 3, age: 3, cost: 2200, time: 100, needs: 'healing',
    label: 'CHOIR OF SHIELDS', desc: 'ANTHEM shields everyone within 6 units.',
    fx: (m) => { m.anthemR = 6; } },
  { id: 'encore', br: 'harmony', tier: 4, age: 4, cost: 3500, time: 130, needs: 'choir',
    label: 'ENCORE', desc: 'MUSIC lasts 30 s. Partying workers keep half their pace.',
    fx: (m) => { m.musicDur = 30; m.partyWork = 0.5; } },
  // ---- DEVOTION: your power ----
  { id: 'devotion', br: 'devotion', tier: 1, age: 2, cost: 600, time: 45, needs: null,
    label: 'DEEP DEVOTION', desc: 'Faith can bank up to 500.',
    fx: (m) => { m.faithCap = 500; } },
  { id: 'forkedbolt', br: 'devotion', tier: 2, age: 3, cost: 1200, time: 70, needs: 'devotion',
    label: 'FORKED BOLT', desc: 'BOLT forks into the 2 nearest trees within 8 units (+3 wood each).',
    fx: (m) => { m.fork = 2; } },
  { id: 'starfall', br: 'devotion', tier: 3, age: 3, cost: 2200, time: 100, needs: 'forkedbolt',
    label: 'STARFALL', desc: 'METEOR craters leave a Star Shard: +2 faith per tick for 90 s.',
    fx: (m) => { m.starfall = true; } },
  { id: 'neonrite', br: 'devotion', tier: 4, age: 4, cost: 3500, time: 130, needs: 'starfall',
    label: 'NEON RITE', desc: 'The Monument costs 40 wood less.',
    fx: (m) => { m.monumentWood = 40; } },
];

export const RESEARCH_BY_ID = Object.fromEntries(RESEARCH.map((n) => [n.id, n]));

const ROMAN = ['', 'Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'];

/** Mods with every finished rite applied, in table order (saves store ids only). */
export function modsFor(doneIds) {
  const m = freshMods();
  for (const n of RESEARCH) if (doneIds.has(n.id)) n.fx(m);
  return m;
}

/** Fresh research state: one active rite at a time, progress kept per rite. */
export function freshResearch() {
  return { active: null, paid: {}, done: new Set(), stalled: false };
}

/** A tier-3 rite is what the Monument waits for. */
export function hasTier3(r) {
  for (const id of r.done) if (RESEARCH_BY_ID[id]?.tier >= 3) return true;
  return false;
}

/** null when the rite can run now, otherwise why not (short, for the node). */
export function lockReason(node, { age, temple, done }) {
  if (done.has(node.id)) return null;
  if (!temple) return 'Build the temple';
  if (age < node.age) return `Age ${ROMAN[node.age]}`;
  if (node.needs && !done.has(node.needs)) return `needs ${RESEARCH_BY_ID[node.needs].label}`;
  return null;
}

// ------------------------------------------------------------
//  The research sheet: a centred card on desktop, a bottom sheet on phones
//  (CSS in the GOD HUD section of style.css). Built once into #hud-god.
// ------------------------------------------------------------
export class ResearchPanel {
  /**
   * @param {HTMLElement} root  #hud-god
   * @param {{ onPick(id), onClose() }} cb
   */
  constructor(root, cb) {
    this.cb = cb;
    let el = document.getElementById('god-research');
    if (!el) {
      el = document.createElement('section');
      el.id = 'god-research';
      el.className = 'hidden';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-labelledby', 'gr-title');
      root.appendChild(el);
    }
    this.el = el;
    const cols = BRANCHES.map((b) => {
      const nodes = RESEARCH.filter((n) => n.br === b.id).map((n) => `
        <button type="button" class="gr-node" data-id="${n.id}" data-state="locked">
          <b>${n.label}</b>
          <span class="gr-desc">${n.desc}</span>
          <span class="gr-meta">${n.cost}✦ · ${n.time}s · ${ROMAN[n.age]}</span>
          <span class="gr-lock"></span>
        </button>`).join('');
      return `<div class="gr-col" style="--gr-c:#${b.color.toString(16).padStart(6, '0')}">
        <h3>${b.icon} ${b.name}</h3>${nodes}</div>`;
    }).join('');
    el.innerHTML = `
      <header class="gr-head">
        <h2 id="gr-title">🛕 GROOVE TEMPLE</h2>
        <button type="button" class="gr-close" aria-label="Close the research sheet">✕</button>
      </header>
      <p class="gr-sub">A rite drains faith while it runs. Vibe keepers dancing at the temple speed it up. The <b>Monument</b> needs one tier-Ⅲ rite.</p>
      <p class="gr-status" aria-live="polite"></p>
      <div class="gr-grid">${cols}</div>`;
    this.status = el.querySelector('.gr-status');
    this.nodes = new Map([...el.querySelectorAll('.gr-node')].map((b) => [b.dataset.id, b]));
    el.querySelector('.gr-close').onclick = () => cb.onClose();
    el.querySelector('.gr-grid').onclick = (e) => {
      const btn = e.target.closest('.gr-node');
      if (btn) cb.onPick(btn.dataset.id);
    };
  }

  get open() { return !this.el.classList.contains('hidden'); }

  /** Open the sheet. `state` is refresh()'s argument: the nodes need their
   *  states before focus can land on the first live rite (keyboard and pad
   *  users start inside the sheet, not on the close button). */
  show(state) {
    this.el.classList.remove('hidden');
    if (state) this.refresh(state);
    const first = [...this.nodes.values()].find((b) => b.dataset.state === 'active')
      ?? [...this.nodes.values()].find((b) => b.dataset.state === 'ready');
    (first ?? this.el.querySelector('.gr-close')).focus({ preventScroll: true });
  }

  hide() { this.el.classList.add('hidden'); }

  /** state: { age, temple, research, faith, speed } */
  refresh({ age, temple, research, faith, speed }) {
    if (!this.open) return;
    const ctx = { age, temple, done: research.done };
    for (const [id, btn] of this.nodes) {
      const node = RESEARCH_BY_ID[id];
      const done = research.done.has(id);
      const why = lockReason(node, ctx);
      const st = done ? 'done' : research.active === id ? 'active' : why ? 'locked' : 'ready';
      if (btn.dataset.state !== st) btn.dataset.state = st;
      const p = done ? 1 : Math.min(1, (research.paid[id] ?? 0) / node.cost);
      btn.style.setProperty('--p', p.toFixed(3));
      const lock = btn.querySelector('.gr-lock');
      const text = done ? 'DONE' : st === 'active' ? `RUNNING ${Math.round(p * 100)}%`
        : why ?? (p > 0 ? `PAUSED ${Math.round(p * 100)}%` : 'START');
      if (lock.textContent !== text) lock.textContent = text;
      btn.setAttribute('aria-label', `${node.label}: ${node.desc} ${node.cost} faith, ${node.time} seconds. ${text}`);
      btn.setAttribute('aria-pressed', String(st === 'active'));
    }
    const a = research.active && RESEARCH_BY_ID[research.active];
    this.status.textContent = !temple ? 'Build the temple to begin.'
      : a ? (research.stalled
        ? `${a.label} is stalled: the temple falls silent without faith.`
        : `${a.label} · ${Math.round(Math.min(1, (research.paid[a.id] ?? 0) / a.cost) * 100)}% · speed ×${speed.toFixed(2)} · faith ${Math.floor(faith)}`)
        : 'Pick a rite. Tap a running rite to pause it; its progress is kept.';
  }
}
