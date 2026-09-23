// ============================================================
//  GOD MODE — Jason speaks.
//
//  Three lines from JasonBox 3D (voice "Jason (en)", the owner's own takes,
//  lifted out of its base64 sample bank as small mp3s): a greeting on the
//  first visit of a session, one for blessings and one for wrath. A line
//  waits for its decode instead of being dropped (JasonBox lost its own
//  greeting that way), a global cooldown keeps him from nagging, and the
//  mode ducks its own loops under him while he talks.
//
//  Plays through the audio engine's SFX bus, so the SFX slider and mute
//  apply. Nothing here touches js/audio.js.
// ============================================================

const LINES = {
  hello: 'assets/voice/jason_hello.mp3',   // "I am Jason. Welcome to my world."
  bless: 'assets/voice/jason_bless.mp3',   // "Jason smiles upon you!"
  smite: 'assets/voice/jason_smite.mp3',   // "You have angered Jason!"
};
const COOLDOWN = 9;          // s between any two lines
const LATE = 2.5;            // s: a line still decoding after this is dropped, not played late
const GAIN = 0.9;

let greeted = false;         // once per page session, across restarts and re-entries

export class JasonVoice {
  /**
   * @param {object} audio  the AudioEngine
   * @param {(dur:number) => void} duck  called with the line's length when he speaks
   */
  constructor(audio, duck) {
    this.audio = audio;
    this.duck = duck;
    this._bufs = new Map();
    this._loading = null;
    this._next = 0;            // audio-context time before which he stays quiet
    this._waiting = false;     // a line is waiting for its decode
  }

  /** Fetch and decode every line (idempotent; a failure can be retried). */
  load() {
    const ctx = this.audio.ctx;
    // no sound yet, or a failed fetch less than 30 s ago (offline, missing files)
    if (!ctx || performance.now() - (this._failT ?? -1e9) < 30000) return Promise.resolve(false);
    this._loading ??= Promise.all(Object.entries(LINES).map(async ([key, url]) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      this._bufs.set(key, await ctx.decodeAudioData(await res.arrayBuffer()));
    })).then(() => true, (err) => {
      console.warn('[god] voice lines unavailable', err);
      this._loading = null;
      this._failT = performance.now();
      return false;
    });
    return this._loading;
  }

  /** The greeting, once per session (a visit with the sound still asleep
   *  does not use it up). */
  hello() {
    if (greeted) return;
    this.say('hello', 1, () => { greeted = true; });
  }

  /** Say a line with probability `chance`, unless he spoke in the last 9 s. */
  say(key, chance = 1, onPlay = null) {
    const ctx = this.audio.ctx;
    if (!ctx || !LINES[key] || ctx.state !== 'running') return;
    if (ctx.currentTime < this._next || this._waiting || Math.random() > chance) return;
    const asked = ctx.currentTime;
    const go = () => {
      this._waiting = false;
      const buf = this._bufs.get(key);
      // a paused or hidden game must not fire the line on resume
      if (!buf || ctx.state !== 'running' || ctx.currentTime - asked > LATE) return;
      onPlay?.();
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = GAIN;
      src.connect(g);
      g.connect(this.audio.sfxBus ?? this.audio.master ?? ctx.destination);
      src.onended = () => { try { g.disconnect(); } catch { /* already gone */ } };
      src.start(ctx.currentTime + 0.02);
      this._next = ctx.currentTime + Math.max(COOLDOWN, buf.duration + 1);
      this.duck?.(buf.duration);
    };
    if (this._bufs.has(key)) go();
    else {
      this._waiting = true;
      this.load().then((ok) => { if (ok) go(); else this._waiting = false; });
    }
  }
}
