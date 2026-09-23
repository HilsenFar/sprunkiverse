// ============================================================
//  SPRUNKI WORLD — the evening show and the Grand Concert
//
//  From 17:00 tonight's four performers (one per category, rotating
//  with the day) walk onto the stage one by one and the rest of the
//  village gathers in front. Until JASON climbs up, the island's
//  own evening ambience plays as it always has.
//
//  JOIN (E on the stage top) starts a real show: the performers'
//  original Sprunki recordings, each entering from the top of its
//  loop, faces synced to their own channel. JASON can call anyone
//  from the crowd up into a slot. The Studio's rules hold: BLACK on
//  stage drags the show into horror, and the secret four still
//  light the place up.
//
//  The Grand Concert (the last mission) calls all twenty up, one
//  every 1.5 s, and ends in the finale that makes JASON the Legend.
// ============================================================
import { STUDIO_CAST } from '../../characters.js';
import { HOURS, inHours, lineupFor, SLOT_CATS } from './cast.js';

const SPRUNK_COMBO = ['thump', 'chime', 'tika', 'snapp'];   // the Studio's secret four
const CAT_LABEL = { beat: 'BEATS', effect: 'EFFECTS', melody: 'MELODIES', voice: 'VOICES' };
// Incredibox order, BLACK last: the one who never gets asked
const GRAND_ORDER = [...STUDIO_CAST.map((c) => c.id).filter((id) => id !== 'echo'), 'echo'];
const ENTER_EVERY = 2;        // s between performers entering a normal show
const GRAND_EVERY = 1.5;      // s between the twenty
const ENCORE_AFTER = 10;      // s on stage before an evening counts for ENCORE
const COMBO_GAP = 10;         // s between two fame rewards for new mixes

export class StageShow {
  constructor(world) {
    this.world = world;
    this.joined = false;
    this.loading = false;
    this.grand = false;
    this.slots = [];
    this.tonight = lineupFor(0);
    this.sound = 'original';
    this.joinedFor = 0;
    this._day = -1;
    this._token = 0;
    this._queue = [];
    this._enterT = 0;
    this._rewardT = 0;
    this._grandT = 0;
    this._grandIdx = 0;
    this._finale = false;
    this._encoreSent = false;
    this._sel = -1;
    this._secretOn = false;
    this.el = null;
  }

  /** Tonight's lineup follows the in-game day. */
  setDay(day) {
    if (day === this._day) return;
    this._day = day;
    this.tonight = lineupFor(day);
  }

  /** Is hour H evening-show time? */
  static isShowTime(H) { return inHours(H, HOURS.show, HOURS.night); }

  /**
   * Where villager `id` performs, or null when they are not on stage. While
   * JASON plays, his slots decide. Otherwise tonight's lineup leaves work
   * for a soundcheck from 16:00, one every quarter of an hour, so the stage
   * is full when the show starts at 17:00.
   */
  spotFor(id, H) {
    if (this.joined || this.loading) {
      const i = this.slots.indexOf(id);
      if (i < 0) return null;
      return this.grand ? this.world.grandSpots[i] : this.world.stageMarks[i];
    }
    const i = this.tonight.indexOf(id);
    if (i < 0 || !inHours(H, HOURS.show - 1 + i * 0.25, HOURS.night)) return null;
    return this.world.stageMarks[i];
  }

  /** The performer's own loop level while the show plays (undefined = beat-pulse fallback). */
  level(id) {
    if (!this.joined) return undefined;
    const audio = this.world.ctx.audio;
    return audio.isActive(id) ? audio.getChannelLevel(id) : 0;
  }

  // ---------------- join / leave ----------------

  async join({ grand = false } = {}) {
    if (this.joined || this.loading) return;
    const w = this.world;
    const { audio, ui } = w.ctx;
    const token = ++this._token;
    this.loading = true;
    this.grand = grand;
    this.slots = grand ? [] : [...this.tonight];
    this._queue = grand ? [...GRAND_ORDER] : [...this.slots];
    this._enterT = 0;
    this._grandT = 0;
    this._grandIdx = 0;
    this._finale = false;
    this._encoreSent = false;
    this._sel = -1;
    this.joinedFor = 0;
    this._openPanel();
    this._status('TUNING UP…');
    // the show replaces the ambience; its loops run on another grid
    w.stopAmbience();
    let ok = false;
    try {
      ok = await audio.setOriginalKit((f) => {
        if (token === this._token) this._status(`TUNING UP… ${Math.round(f * 100)}%`);
      });
    } catch (e) { console.warn(e); }
    if (token !== this._token) {
      // left (or quit the island) while the recordings loaded: setOriginalKit
      // has just claimed the session again, so hand it back once more
      if (w._active) { audio.setKit(null); w.restartAmbience(); }
      else if (audio.original && !audio.channels.size) audio.setKit(null);
      return;
    }
    if (!ok) {
      audio.setKit(null);
      ui.toast('Original sounds unavailable — the band plays the synth kit');
    }
    this.sound = ok ? 'original' : 'synth';
    this.loading = false;
    this.joined = true;
    this._renderPanel();
    w.onShowJoined(grand);
  }

  /**
   * Off the stage. reason: 'leave' (button, E) | 'walk' (walked off) |
   * 'late' (22:00) | 'grand' (after the finale) | 'exit' (mode exit) |
   * 'reset' (restart / reset island).
   */
  leave(reason = 'leave') {
    const was = this.joined || this.loading;
    this._token++;
    if (!was) return;
    const w = this.world;
    const { audio, ui } = w.ctx;
    this.joined = false;
    this.loading = false;
    this.grand = false;
    this.slots = [];
    this._queue = [];
    this._closePanel();
    // back to phase Ⅰ first, so the ambience restarts on its own loops
    w.setShowHorror(false);
    audio.stopAll();
    audio.setKit(null);          // synchronous for null: the classic session the island runs on
    if (reason === 'exit') return;
    w.restartAmbience();
    const msg = {
      leave: 'You stepped off the stage',
      walk: 'You walked off the stage — the band packs up',
      late: 'That\'s the show — goodnight, island!',
      grand: 'What a night. The island will talk about it for years.',
    }[reason];
    if (msg) ui.toast(msg, 3200);
  }

  // ---------------- per frame ----------------

  update(dt) {
    if (!this.joined) return;
    const w = this.world;
    const audio = w.ctx.audio;
    this.joinedFor += dt;
    this._rewardT = Math.max(0, this._rewardT - dt);

    if (this.grand) {
      this._grandT += dt;
      while (this._grandIdx < GRAND_ORDER.length && this._grandT >= this._grandIdx * GRAND_EVERY) {
        const id = GRAND_ORDER[this._grandIdx++];
        this.slots.push(id);
        audio.play(id);
      }
      this._status(`${this.slots.length}/${GRAND_ORDER.length} ON STAGE`);
      const full = GRAND_ORDER.length * GRAND_EVERY;
      if (!this._finale && this._grandT >= full + 6) {
        this._finale = true;
        w.onGrandFinale();
      }
      if (this._finale && this._grandT >= full + 20) this.leave('grand');
      return;
    }

    // tonight's four come in one by one, each on its next loop cycle
    this._enterT -= dt;
    if (this._queue.length && this._enterT <= 0) {
      const id = this._queue.shift();
      if (this.slots.includes(id)) audio.play(id);
      this._enterT = ENTER_EVERY;
      this._renderPanel();
    }
    if (!this._encoreSent && this.joinedFor >= ENCORE_AFTER) {
      this._encoreSent = true;
      w.onEncoreEvening();
    }
  }

  // ---------------- slots ----------------

  /** Put villager `id` into slot i (a villager already on stage swaps places). */
  assign(i, id) {
    if (!this.joined || this.grand || i < 0 || i >= this.slots.length) return;
    const audio = this.world.ctx.audio;
    const old = this.slots[i];
    if (old === id) return;
    const j = this.slots.indexOf(id);
    if (j >= 0) {
      this.slots[j] = old;
      this.slots[i] = id;
    } else {
      this._queue = this._queue.filter((q) => q !== old);
      audio.stop(old);
      this.slots[i] = id;
      audio.play(id);           // enters from the top of its loop
    }
    this.world.ctx.audio.sfx('pop');
    this._afterChange();
  }

  _afterChange() {
    const w = this.world;
    // the Studio's rule: BLACK on stage and the show turns
    w.setShowHorror(this.slots.includes('echo'));
    const secret = SPRUNK_COMBO.every((id) => this.slots.includes(id));
    if (secret && !this._secretOn) w.onSecretCombo();
    this._secretOn = secret;
    // a new four-way mix earns a little fame (not faster than every 10 s)
    const key = [...this.slots].sort().join('+');
    if (this._rewardT <= 0 && w.rewardMix(key)) this._rewardT = COMBO_GAP;
    this._renderPanel();
  }

  // ---------------- panel ----------------

  _openPanel() {
    if (!this.el) this._buildPanel();
    this.el.classList.remove('hidden');
    this._renderPanel();
  }

  _closePanel() {
    this._sel = -1;
    this.el?.classList.add('hidden');
    this.el?.querySelector('.sp-picker')?.classList.add('hidden');
  }

  _status(t) {
    const s = this.el?.querySelector('.sp-status');
    if (s && s.textContent !== t) s.textContent = t;
  }

  _buildPanel() {
    const el = document.createElement('div');
    el.id = 'show-panel';
    el.className = 'hidden';
    el.innerHTML = `
      <div class="sp-head"><span class="sp-title"></span><span class="sp-status"></span></div>
      <div class="sp-slots"></div>
      <div class="sp-picker hidden" role="listbox" aria-label="Call a villager up"></div>
      <div class="sp-foot"><span class="sp-hint"></span><button class="sp-leave" type="button">LEAVE STAGE</button></div>`;
    document.getElementById('hud-world').appendChild(el);
    el.querySelector('.sp-leave').onclick = () => this.leave('leave');
    this.el = el;
  }

  _renderPanel() {
    if (!this.el) return;
    const w = this.world;
    this.el.querySelector('.sp-title').textContent = this.grand ? 'THE GRAND CONCERT' : 'THE EVENING SHOW';
    this.el.querySelector('.sp-hint').textContent = this.grand
      ? 'Everyone is coming up. Enjoy it.'
      : (this._sel >= 0 ? 'Pick who goes up' : 'Tap a slot to call someone else up');
    const box = this.el.querySelector('.sp-slots');
    box.classList.toggle('hidden', this.grand);
    if (this.grand) return;
    if (this.loading) this._status('TUNING UP…');
    else this._status(this.sound === 'original' ? 'ORIGINAL SOUNDS' : 'SYNTH KIT');
    box.replaceChildren(...this.slots.map((id, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sp-slot' + (i === this._sel ? ' sel' : '');
      const spec = w.specOf(id);
      b.innerHTML = `<img alt="" src="${w.portraitOf(id)}"><b></b><small></small>`;
      b.querySelector('b').textContent = spec?.name ?? id;
      b.querySelector('small').textContent = CAT_LABEL[spec?.cat] ?? CAT_LABEL[SLOT_CATS[i]];
      b.disabled = this.loading;
      b.onclick = () => this._select(i === this._sel ? -1 : i);
      return b;
    }));
  }

  _select(i) {
    this._sel = i;
    const picker = this.el.querySelector('.sp-picker');
    if (i < 0) { picker.classList.add('hidden'); this._renderPanel(); return; }
    const w = this.world;
    const ids = w.showCandidates().filter((id) => id !== this.slots[i]);
    if (!ids.length) {
      this._sel = -1;
      picker.classList.add('hidden');
      w.ctx.ui.toast('Nobody else is at the show right now');
      this._renderPanel();
      return;
    }
    picker.replaceChildren(...ids.map((id) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sp-pick' + (this.slots.includes(id) ? ' on' : '');
      b.title = w.specOf(id)?.name ?? id;
      b.setAttribute('aria-label', b.title);
      b.innerHTML = `<img alt="" src="${w.portraitOf(id)}">`;
      b.onclick = () => {
        const slot = this._sel;
        this._sel = -1;
        picker.classList.add('hidden');
        this.assign(slot, id);
      };
      return b;
    }));
    picker.classList.remove('hidden');
    this._renderPanel();
  }

  /** Gamepad: left/right picks a slot, up/down steps its performer through the crowd. */
  padStep(dx, dy) {
    if (!this.joined || this.grand || !this.slots.length) return;
    if (dx) {
      const n = this.slots.length;
      this._sel = ((this._sel < 0 ? 0 : this._sel + dx) % n + n) % n;
      this.el.querySelector('.sp-picker').classList.add('hidden');
      this._renderPanel();
    }
    if (dy && this._sel >= 0) {
      const ids = this.world.showCandidates().filter((id) => !this.slots.includes(id));
      if (!ids.length) return;
      const cur = this.slots[this._sel];
      const all = [cur, ...ids];
      const next = all[(all.indexOf(cur) + (dy > 0 ? 1 : all.length - 1)) % all.length];
      this.assign(this._sel, next);
    }
  }
}
