// ============================================================
//  SPRUNKI WORLD — beat battles: call and response
//
//  A 4-beat count-in, then rounds of two bars each: in the CALL bar
//  the opponent plays a one-bar phrase (the pads light up and sing
//  their lane's note), in the RESPONSE bar JASON plays it back.
//  Phrases are seeded per opponent, attempt and tier, so a rematch
//  is a new tune. Tiers follow JasonBox 3D's ladder: eighths with
//  training rings, eighths from memory, sixteenths from memory.
//
//  Timing is judged on what the player HEARS (audio.heardBeatPos:
//  the output and Bluetooth latency taken off) at the moment the
//  finger went down (event.timeStamp, not the click that fires on
//  release), and a small per-player offset learned from their own
//  hits takes care of whatever latency is left.
// ============================================================
import { clamp } from '../../core/utils.js';

// A minor pentatonic, the key of the island's loops: any two lanes sound
// right together and against the ambience.
const LANE_HZ = [440, 523.25, 587.33, 659.25];   // A4 C5 D5 E5

export const TIERS = Object.freeze({
  1: Object.freeze({ name: 'Ⅰ', rounds: 3, grid: 2, steps: [3, 4, 4], perfect: 0.09, good: 0.19, rings: true, win: 0.65, fame: 3, gate: 0 }),
  2: Object.freeze({ name: 'Ⅱ', rounds: 3, grid: 2, steps: [4, 5, 6], perfect: 0.08, good: 0.17, rings: false, win: 0.65, fame: 6, gate: 20 }),
  3: Object.freeze({ name: 'Ⅲ', rounds: 4, grid: 4, steps: [5, 6, 7, 8], perfect: 0.07, good: 0.15, rings: false, win: 0.7, fame: 12, gate: 50 }),
});

const PTS_PERFECT = 100;
const PTS_GOOD = 70;          // all GOOD clears the 65% bar; all GOOD plus mashing does not
const PTS_WRONG = 40;         // a press with no note behind it
const mult = (combo) => (combo >= 8 ? 1.5 : combo >= 4 ? 1.25 : 1);
const CALIB_MAX = 0.12;       // s — the learned offset never drifts past this

export function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** One one-bar phrase: [{ at (beats into the bar), lane }]. */
function makePhrase(rng, T, round) {
  const slots = 4 * T.grid;
  const n = T.steps[Math.min(round, T.steps.length - 1)];
  const picked = new Set([0]);   // every phrase starts on the one: easy to hear where it begins
  for (let guard = 0; picked.size < n && guard < 400; guard++) {
    const s = Math.floor(rng() * slots);
    if (s % T.grid !== 0 && rng() < 0.45) continue;   // off-beats are the spice, not the meal
    picked.add(s);
  }
  let prevLane = -1, prevSlot = -9;
  return [...picked].sort((a, b) => a - b).map((s) => {
    let lane = Math.floor(rng() * 4);
    // the same pad on neighbouring sixteenths is a trill, not a phrase
    if (lane === prevLane && s - prevSlot <= 1) lane = (lane + 1 + Math.floor(rng() * 3)) % 4;
    prevLane = lane; prevSlot = s;
    return { at: s / T.grid, lane };
  });
}

/** Highest score the chart allows (every note PERFECT, combo unbroken). */
function maxScoreFor(n) {
  let s = 0;
  for (let k = 1; k <= n; k++) s += PTS_PERFECT * mult(k);
  return s;
}

// ---------------- the pads' voices (new sounds: battle only) ----------------

function tone(audio, lane, when, { type = 'triangle', gain = 0.2, dur = 0.16 } = {}) {
  const ctx = audio.ctx;
  if (!ctx || !audio.musicBus) return null;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(LANE_HZ[lane], when);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(gain, when + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  o.connect(g); g.connect(audio.musicBus);
  o.start(when); o.stop(when + dur + 0.05);
  o.onended = () => { try { g.disconnect(); } catch { /* gone */ } };
  return o;
}

function tick(audio, when, accent) {
  const ctx = audio.ctx;
  if (!ctx || !audio.musicBus) return null;
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(accent ? 1760 : 1320, when);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(accent ? 0.09 : 0.05, when + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, when + 0.04);
  o.connect(g); g.connect(audio.musicBus);
  o.start(when); o.stop(when + 0.08);
  o.onended = () => { try { g.disconnect(); } catch { /* gone */ } };
  return o;
}

const $ = (id) => document.getElementById(id);

// ============================================================

export class BeatBattle {
  /**
   * @param {object} o
   *   audio  — the AudioEngine
   *   name   — the opponent's display name
   *   tier   — 1..3
   *   seed   — phrase seed (opponent + attempt + tier)
   *   calib  — the player's learned timing offset in seconds (+ = presses late)
   *   onEnd(result), onQuit()
   */
  constructor({ audio, name, tier = 1, seed = 1, calib = 0, onEnd = null, onQuit = null }) {
    this.audio = audio;
    this.name = name;
    this.tier = TIERS[tier] ? tier : 1;
    this.T = TIERS[this.tier];
    this.calib = clamp(Number(calib) || 0, -CALIB_MAX, CALIB_MAX);
    this.onEnd = onEnd;
    this.onQuit = onQuit;
    const rng = mulberry32(seed >>> 0);
    this.phrases = Array.from({ length: this.T.rounds }, (_, r) => makePhrase(rng, this.T, r));
    this.noteCount = this.phrases.reduce((s, p) => s + p.length, 0);
    this.maxScore = maxScoreFor(this.noteCount);
    this.notes = [];               // response notes, built once the start bar is known
    this.start = null;             // beat of the count-in's downbeat
    this.score = 0;
    this.combo = 0;
    this.stats = { perfect: 0, good: 0, miss: 0, wrong: 0 };
    this.state = 'wait';           // wait | count | call | response | result | done
    this.round = 0;
    this.over = false;
    this.result = null;
    this.opponentLevel = 0;        // 0..1, for the opponent's face and dance
    this.playerLevel = 0;
    this._scheduled = new Set();
    this._osc = new Set();
    this._errs = [];
    this._lastBeat = null;
    this._resultT = 0;
    this._msg = '';
    this._lit = 0;                 // bitmask of lanes lit by the call
  }

  // ---------------- DOM ----------------

  open() {
    this.el = $('battle');
    this.pads = [...document.querySelectorAll('#battle .pad')];
    this.el.classList.remove('hidden');
    $('battle-title').textContent = `VS ${this.name} · TIER ${this.T.name}`;
    this._setScore();
    this._setMsg('GET READY…');
    const mark = $('battle-bar-mark');
    if (mark) mark.style.left = `${Math.round(this.T.win * 100)}%`;
    for (const pad of this.pads) {
      const lane = +pad.dataset.lane;
      // pointerdown, not click: click fires on release, a press-length late
      pad.onpointerdown = (e) => { e.preventDefault(); this.hit(lane, e.timeStamp); };
      pad.onkeydown = (e) => {
        if (e.repeat) return;
        if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); this.hit(lane, e.timeStamp); }
      };
      pad.classList.remove('call', 'hit');
    }
    const quit = $('battle-quit');
    if (quit) quit.onclick = () => this.onQuit?.();
  }

  _close() {
    for (const pad of this.pads ?? []) {
      pad.onpointerdown = null;
      pad.onkeydown = null;
      pad.classList.remove('call', 'hit');
    }
    const quit = $('battle-quit');
    if (quit) quit.onclick = null;
    document.querySelectorAll('#battle .ring, #battle .pad-feedback').forEach((el) => el.remove());
    this.el?.classList.add('hidden');
    for (const n of this.notes) n.ring = null;
  }

  _setMsg(t) {
    if (t === this._msg) return;
    this._msg = t;
    const el = $('battle-msg');
    el.textContent = t;
    el.classList.toggle('count', this.state === 'count');   // the 4-3-2-1 reads big
  }

  _setScore() {
    const pct = this.maxScore ? this.score / this.maxScore : 0;
    $('battle-score').textContent = String(Math.round(this.score));
    const combo = $('battle-combo');
    if (combo) combo.textContent = this.combo >= 2 ? `COMBO ×${this.combo}${mult(this.combo) > 1 ? ` · ${mult(this.combo)}×` : ''}` : '';
    const fill = $('battle-bar-fill');
    if (fill) {
      fill.style.width = `${Math.round(clamp(pct, 0, 1) * 100)}%`;
      fill.classList.toggle('winning', pct >= this.T.win);
    }
  }

  _feedback(lane, label, color) {
    const pad = this.pads?.[lane];
    if (!pad) return;
    const fb = document.createElement('div');
    fb.className = 'pad-feedback';
    fb.textContent = label;
    fb.style.color = color;
    pad.appendChild(fb);
    setTimeout(() => fb.remove(), 650);
  }

  // ---------------- timeline ----------------
  // count-in [S, S+4) · round r: call [S+4+8r, S+8+8r), response [S+8+8r, S+12+8r)

  _callBar(r) { return this.start + 4 + 8 * r; }
  get _end() { return this.start + 4 + 8 * this.T.rounds; }

  _begin(beat) {
    // the next downbeat with at least a beat and a half to spare
    let s = Math.ceil(beat / 4) * 4;
    if (s - beat < 1.5) s += 4;
    this.start = s;
    this.notes = [];
    this.phrases.forEach((ph, r) => {
      for (const p of ph) {
        this.notes.push({ round: r, lane: p.lane, beat: this._callBar(r) + 4 + p.at, judged: false, pts: 0, ring: null });
      }
    });
    // count-in clicks: 4 · 3 · 2 · 1
    for (let k = 0; k < 4; k++) this._keep(tick(this.audio, this._timeOf(s + k), k === 0));
  }

  _timeOf(b) {
    const A = this.audio;
    return A.ctx.currentTime + (b - A.beatPos) * A.secPerBeat;
  }

  _keep(o) {
    if (!o) return;
    this._osc.add(o);
    o.addEventListener('ended', () => this._osc.delete(o));
  }

  _stopTones() {
    for (const o of this._osc) { try { o.stop(); } catch { /* not started or gone */ } }
    this._osc.clear();
  }

  // The opponent's phrase for round r (and the response bar's metronome),
  // scheduled on the audio clock a beat and a half ahead: sample-accurate,
  // whatever the frame rate does.
  _schedule(r) {
    this._scheduled.add(r);
    const C = this._callBar(r);
    const now = this.audio.ctx.currentTime;
    for (const p of this.phrases[r]) {
      const t = this._timeOf(C + p.at);
      if (t > now - 0.02) this._keep(tone(this.audio, p.lane, t, { type: 'square', gain: 0.085, dur: 0.18 }));
    }
    for (let k = 0; k < 4; k++) {
      const t = this._timeOf(C + 4 + k);
      if (t > now) this._keep(tick(this.audio, t, k === 0));
    }
  }

  // A long stall of the main thread (not the pause menu: that suspends the
  // audio clock with it) jumps the clock past notes nobody could play. The
  // round in progress restarts on the next bar instead of being lost.
  _rearm(beat) {
    this._stopTones();
    const heard = this.audio.heardBeatPos;
    let r = 0;
    while (r < this.T.rounds - 1 && heard >= this._callBar(r) + 8) r++;
    let next = Math.ceil(beat / 4) * 4;
    if (next - beat < 1.5) next += 4;
    const shift = Math.max(0, next - this._callBar(r));
    this.start += shift;
    for (const n of this.notes) {
      if (n.round < r) continue;
      if (n.round === r && n.pts) this.score = Math.max(0, this.score - n.pts);
      n.beat += shift;
      n.judged = false;
      n.pts = 0;
      n.ring?.remove(); n.ring = null;
    }
    for (let k = r; k < this.T.rounds; k++) this._scheduled.delete(k);
    this._setScore();
  }

  // ---------------- per frame ----------------

  update(dt) {
    if (this.state === 'done') return;
    if (this.state === 'result') {
      this._resultT -= dt;
      this.opponentLevel = Math.max(0, this.opponentLevel - dt * 2);
      if (this._resultT <= 0) this._finish();
      return;
    }
    const A = this.audio;
    // no sound yet (no gesture since ?autostart, an iOS interruption): the
    // clock stands still, and so does the battle
    if (!A.ctx || A.ctx.state !== 'running' || A.epoch === null) {
      this._setMsg('TAP OR PRESS A KEY TO TURN THE SOUND ON');
      return;
    }
    const beat = A.beatPos;
    if (this.start === null) this._begin(beat);
    if (this._lastBeat !== null && beat - this._lastBeat > 1.5) this._rearm(beat);
    this._lastBeat = beat;

    for (let r = 0; r < this.T.rounds; r++) {
      if (!this._scheduled.has(r) && beat >= this._callBar(r) - 1.5) this._schedule(r);
    }

    const heard = A.heardBeatPos;
    const spb = A.secPerBeat;
    const S = this.start;

    // ----- what the player is hearing now -----
    if (heard < S) {
      this.state = 'wait';
      this._setMsg('GET READY…');
    } else if (heard < S + 4) {
      this.state = 'count';
      this._setMsg(`${4 - Math.floor(heard - S)}`);
    } else if (heard < this._end) {
      const k = Math.floor((heard - S - 4) / 4);
      this.round = Math.floor(k / 2);
      const calling = k % 2 === 0;
      this.state = calling ? 'call' : 'response';
      const tag = `ROUND ${this.round + 1}/${this.T.rounds}`;
      this._setMsg(calling ? `${tag} · LISTEN TO ${this.name}…` : `${tag} · YOUR TURN!`);
    }

    // ----- the call: pads light as the opponent's notes sound -----
    let lit = 0, lvl = 0;
    if (this.state === 'call') {
      const C = this._callBar(this.round);
      for (const p of this.phrases[this.round]) {
        const d = heard - (C + p.at);
        if (d >= 0 && d < 0.3) lit |= 1 << p.lane;
        if (d >= 0) lvl = Math.max(lvl, Math.exp(-d * 5));
      }
    }
    this.opponentLevel = lvl;
    this.playerLevel = Math.max(0, this.playerLevel - dt * 4);
    if (lit !== this._lit) {
      this._lit = lit;
      this.pads.forEach((pad, i) => pad.classList.toggle('call', !!(lit & (1 << i))));
    }

    // ----- the response: training rings, and notes that went by unplayed -----
    // hit() judges a press at heard − calib: a late presser (calib > 0) can
    // still land a note that far past its good window, so it is not missed yet
    const goodB = (this.T.good + Math.max(0, this.calib)) / spb;
    for (const n of this.notes) {
      if (n.judged) continue;
      const until = n.beat - heard;
      if (this.T.rings && until <= 2 && until > -goodB) {
        if (!n.ring) {
          n.ring = document.createElement('div');
          n.ring.className = 'ring';
          this.pads[n.lane].appendChild(n.ring);
        }
        const p = clamp(until / 2, -0.2, 1);
        n.ring.style.transform = `scale(${1 + p * 1.4})`;
        n.ring.style.opacity = String(clamp(1.2 - p, 0, 1));
      }
      if (-until > goodB) {
        n.judged = true;
        n.ring?.remove(); n.ring = null;
        this.stats.miss++;
        this.combo = 0;
        this._setScore();
      }
    }

    if (heard >= this._end + 0.5) this._result();
  }

  // ---------------- input ----------------

  /** A pad went down. `timeStamp` is the event's own (performance.now() base). */
  hit(lane, timeStamp) {
    if (this.over || this.state === 'result' || this.state === 'done') return;
    const pad = this.pads?.[lane];
    if (pad) {
      pad.classList.add('hit');
      setTimeout(() => pad.classList.remove('hit'), 90);
    }
    const A = this.audio;
    if (A.ctx?.state === 'running') this._keep(tone(A, lane, A.ctx.currentTime + 0.005, { gain: 0.2, dur: 0.14 }));
    this.playerLevel = 1;
    if (this.start === null || !A.ctx || A.ctx.state !== 'running') return;

    const spb = A.secPerBeat;
    // how long ago the finger actually went down
    const lag = Number.isFinite(timeStamp) ? clamp((performance.now() - timeStamp) / 1000, 0, 0.1) : 0;
    const heard = A.heardBeatPos - (lag + this.calib) / spb;
    let best = null, bd = this.T.good / spb;
    for (const n of this.notes) {
      if (n.judged || n.lane !== lane) continue;
      const d = Math.abs(heard - n.beat);
      if (d <= bd) { bd = d; best = n; }
    }
    if (best) {
      const err = (heard - best.beat) * spb;
      const perfect = Math.abs(err) <= this.T.perfect;
      this.combo++;
      const pts = (perfect ? PTS_PERFECT : PTS_GOOD) * mult(this.combo);
      best.judged = true;
      best.pts = pts;
      best.ring?.remove(); best.ring = null;
      this.score += pts;
      this.stats[perfect ? 'perfect' : 'good']++;
      this._errs.push(err);
      this._feedback(lane, perfect ? 'PERFECT!' : 'GOOD', perfect ? '#ffd76e' : '#4dd8ff');
    } else {
      // Only a press during JASON's own bar with no note behind it costs
      // anything: playing along with the opponent's call is fine, mashing
      // the response is not.
      const S = this.start;
      const k = Math.floor((heard - S - 4) / 4);
      if (heard >= S + 4 && heard < this._end + 0.25 && k % 2 === 1) {
        this.score = Math.max(0, this.score - PTS_WRONG);
        this.combo = 0;
        this.stats.wrong++;
        this._feedback(lane, 'MISS', '#ff4d6d');
      }
    }
    this._setScore();
  }

  // ---------------- the end ----------------

  _result() {
    this.state = 'result';
    this.over = true;
    this._resultT = 2.4;
    this._stopTones();
    const pct = this.maxScore ? this.score / this.maxScore : 0;
    const win = pct >= this.T.win;
    const p = Math.round(pct * 100);
    this._setMsg(win ? `YOU WIN — ${p}%! ${this.name} IS SPEECHLESS` : `${p}% — ${this.name} SMIRKS. TRY AGAIN!`);
    this.audio.sfx?.(win ? 'win' : 'lose');
    // learn a little of the player's own timing: half the mean error of
    // this battle's hits, never more than CALIB_MAX in total
    let calib = this.calib;
    if (this._errs.length >= 5) {
      const mean = this._errs.reduce((s, e) => s + e, 0) / this._errs.length;
      calib = clamp(calib + mean * 0.5, -CALIB_MAX, CALIB_MAX);
    }
    this.result = { win, pct, score: Math.round(this.score), tier: this.tier, calib, ...this.stats };
  }

  _finish() {
    this.state = 'done';
    this._close();
    this.onEnd?.(this.result);
  }

  /** Leave now without a result (quit, exit, restart). */
  abort() {
    if (this.state === 'done') return;
    this.over = true;
    this.state = 'done';
    this._stopTones();
    this._close();
  }
}
