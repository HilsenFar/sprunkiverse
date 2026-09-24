// ============================================================
//  SPRUNKI 3D — Audio Engine
//  Every loop is synthesized in-browser with an OfflineAudioContext.
//  All loops share one tempo / key / progression so any mix works.
//  Each loop renders once plus its tail, and the tail is folded back
//  onto the top, so reverb & delay tails wrap around seamlessly (the
//  same sum the old render-twice-keep-the-2nd-pass trick produced).
//  Loops are mono and seeded, and render in parallel lanes as soon
//  as the page loads — no gesture needed, so ENTER barely waits.
//
//  ?sound=next opts into every change to how existing music sounds
//  (exact-grid original recordings, 140 BPM horror, ...). Without it
//  the mix sounds exactly as it always has.
// ============================================================

export const BPM = 112;
export const BEATS_PER_BAR = 4;
export const BARS = 4;
export const BEAT = 60 / BPM;                       // 0.5357 s
export const BAR = BEAT * BEATS_PER_BAR;            // 2.1428 s
export const LOOP_LEN = BAR * BARS;                 // 8.5714 s
const SR = 44100;
const LOOP_SAMPLES = Math.round(LOOP_LEN * SR);     // 378000 — exact, so loops never drift

// the A/B switch for the owner's ears: ?sound=next = the new sound, default = today's
const SOUND_NEXT = (() => {
  try { return new URLSearchParams(location.search).get('sound') === 'next'; } catch { return false; }
})();

const midiHz = (n) => 440 * Math.pow(2, (n - 69) / 12);

// Chord progression: Am | F | C | G  (one chord per bar)
const PROG = {
  roots: [45, 41, 36, 43],                          // A2 F2 C2 G2
  chords: [
    [57, 60, 64],                                   // A3 C4 E4
    [53, 57, 60],                                   // F3 A3 C4
    [48, 52, 55],                                   // C3 E3 G3
    [55, 59, 62],                                   // G3 B3 D4
  ],
};
const PENTA = [57, 60, 62, 64, 67, 69, 72, 74, 76]; // A minor pentatonic

// ------------------------------------------------------------
//  Musical material per phase — every phase re-composes the
//  classic loops darker: bright pentatonic → wistful minor →
//  phrygian menace → dissonant clusters over a deep pedal.
//  `dark` (0..1) also drives timbre: closing filters, wider
//  detune, slower vibrato, sparser patterns.
// ------------------------------------------------------------
const PHASE_MUSIC = [
  { // Ⅰ — bright: Am F C G
    dark: 0,
    roots: PROG.roots,
    chords: PROG.chords,
    penta: PENTA,
    lead: [
      [0.0, 69, 0.75], [1.0, 72, 0.45], [1.5, 74, 0.45], [2.0, 76, 1.2], [3.25, 74, 0.6],
      [4.0, 72, 0.75], [5.0, 69, 0.45], [5.5, 67, 0.45], [6.0, 69, 1.6],
    ],
    vowels: [['ah', 'oh'], ['oo', 'ah'], ['eh', 'ah'], ['oh', 'oo']],
    echoNotes: [81, 84, 88, 79],
  },
  { // Ⅱ — dusk: Am Em F E — the joy drains out
    dark: 0.35,
    roots: [45, 40, 41, 40],
    chords: [[57, 60, 64], [52, 55, 59], [53, 57, 60], [52, 56, 59]],
    penta: [57, 59, 60, 62, 64, 65, 67, 69, 71],
    lead: [
      [0.0, 69, 1.2], [1.5, 67, 0.45], [2.0, 64, 1.2], [3.25, 65, 0.6],
      [4.0, 64, 0.75], [5.0, 62, 0.45], [5.5, 60, 0.45], [6.0, 59, 1.6],
    ],
    vowels: [['oh', 'oo'], ['oo', 'oh'], ['ah', 'oo'], ['oo', 'oh']],
    echoNotes: [76, 79, 83, 74],
  },
  { // Ⅲ — corrupt: Am B♭ F E(♭9) — phrygian menace, tritone bite
    dark: 0.7,
    roots: [45, 46, 41, 40],
    chords: [[57, 60, 64], [58, 62, 65], [53, 57, 60], [52, 56, 58]],
    penta: [57, 58, 60, 63, 64, 66, 69, 70],
    lead: [
      [0.0, 69, 0.9], [1.0, 70, 0.9], [2.0, 69, 0.6], [2.5, 66, 0.6], [3.0, 63, 1.0],
      [4.0, 64, 1.4], [5.5, 58, 0.5], [6.0, 57, 1.8],
    ],
    vowels: [['oo', 'oh'], ['oh', 'oo'], ['oo', 'ah'], ['oo', 'oo']],
    echoNotes: [70, 75, 78, 69],
  },
  { // Ⅳ — void: minor-second clusters over an A/B♭ pedal — pure dread
    dark: 1,
    roots: [33, 34, 33, 32],
    chords: [[57, 58, 64], [56, 57, 63], [57, 58, 64], [55, 56, 62]],
    penta: [57, 58, 63, 66, 69, 70],
    lead: [[0.0, 69, 3.4], [4.0, 70, 3.4]],
    vowels: [['oo', 'oo'], ['oo', 'oo'], ['oo', 'oo'], ['oo', 'oo']],
    echoNotes: [69, 70, 69, 68],
  },
];

// ------------------------------------------------------------
//  Seeded randomness — every render draws the same noise, so a
//  build is reproducible and two render paths can be compared
//  sample for sample. Same random process Math.random gave, one
//  fixed realization of it.
// ------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(str) {                              // FNV-1a
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// ------------------------------------------------------------
//  Offline-render helpers
// ------------------------------------------------------------

function makeNoiseBuffer(ctx, seconds = 2) {
  const rand = ctx._rand ?? Math.random;            // offline renders are seeded, realtime sfx are not
  const buf = ctx.createBuffer(1, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = rand() * 2 - 1;
  return buf;
}

function env(param, t, attack, peak, decay, floor = 0.0001) {
  param.setValueAtTime(floor, t);
  param.linearRampToValueAtTime(peak, t + attack);
  param.exponentialRampToValueAtTime(floor, t + attack + decay);
}

function kick(ctx, dest, t, gain = 1, fStart = 160) {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.frequency.setValueAtTime(fStart, t);
  osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);
  env(g.gain, t, 0.002, gain, 0.42);
  osc.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + 0.5);
  // beater click
  const c = ctx.createBufferSource(); c.buffer = ctx._noise;
  const cf = ctx.createBiquadFilter(); cf.type = 'highpass'; cf.frequency.value = 3000;
  const cg = ctx.createGain();
  env(cg.gain, t, 0.001, gain * 0.35, 0.02);
  c.connect(cf); cf.connect(cg); cg.connect(dest);
  c.start(t); c.stop(t + 0.05);
}

function hat(ctx, dest, t, gain = 0.5, open = false) {
  const s = ctx.createBufferSource(); s.buffer = ctx._noise;
  const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 8200;
  const g = ctx.createGain();
  env(g.gain, t, 0.001, gain, open ? 0.22 : 0.035);
  s.connect(f); f.connect(g); g.connect(dest);
  s.start(t, ctx._rand()); s.stop(t + (open ? 0.3 : 0.08));
}

function snare(ctx, dest, t, gain = 0.8) {
  const s = ctx.createBufferSource(); s.buffer = ctx._noise;
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.7;
  const g = ctx.createGain();
  env(g.gain, t, 0.001, gain, 0.16);
  s.connect(f); f.connect(g); g.connect(dest);
  s.start(t, ctx._rand()); s.stop(t + 0.25);
  const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(190, t);
  const og = ctx.createGain();
  env(og.gain, t, 0.001, gain * 0.5, 0.09);
  o.connect(og); og.connect(dest);
  o.start(t); o.stop(t + 0.15);
}

function clap(ctx, dest, t, gain = 0.7) {
  for (const dt of [0, 0.011, 0.023, 0.038]) {
    const s = ctx.createBufferSource(); s.buffer = ctx._noise;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1500; f.Q.value = 1.4;
    const g = ctx.createGain();
    env(g.gain, t + dt, 0.001, gain * (dt === 0.038 ? 0.9 : 0.45), dt === 0.038 ? 0.24 : 0.02);
    s.connect(f); f.connect(g); g.connect(dest);
    s.start(t + dt, ctx._rand()); s.stop(t + dt + 0.3);
  }
}

function pluck(ctx, dest, t, freq, gain = 0.5, decay = 0.3, bright = 9) {
  const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq;
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 3;
  f.frequency.setValueAtTime(freq * bright, t);
  f.frequency.exponentialRampToValueAtTime(freq * 1.4, t + decay);
  const g = ctx.createGain();
  env(g.gain, t, 0.002, gain, decay);
  o.connect(f); f.connect(g); g.connect(dest);
  o.start(t); o.stop(t + decay + 0.1);
}

function subBass(ctx, dest, t, freq, dur, gain = 0.8) {
  const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = freq;
  const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = freq * 2.001;
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 320;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.015);
  g.gain.setValueAtTime(gain, t + dur - 0.06);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  const g2 = ctx.createGain(); g2.gain.value = 0.25;
  o.connect(g); o2.connect(g2); g2.connect(g); g.connect(f); f.connect(dest);
  o.start(t); o.stop(t + dur + 0.05);
  o2.start(t); o2.stop(t + dur + 0.05);
}

function saws(ctx, dest, t, freq, dur, gain, { voices = 3, detune = 12, cutoff = 2200, attack = 0.02, release = 0.15, type = 'sawtooth' } = {}) {
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff; f.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.setValueAtTime(gain, Math.max(t + attack, t + dur - release));
  g.gain.linearRampToValueAtTime(0.0001, t + dur);
  f.connect(g); g.connect(dest);
  for (let v = 0; v < voices; v++) {
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    o.detune.value = (v - (voices - 1) / 2) * detune;
    const og = ctx.createGain(); og.gain.value = 1 / voices;
    o.connect(og); og.connect(f);
    o.start(t); o.stop(t + dur + 0.05);
  }
}

// Formant "voice" — saw through 3 parallel bandpass filters shaped as vowels
const VOWELS = {
  ah: [[730, 1090, 2440], [1.0, 0.5, 0.18]],
  oh: [[500, 850, 2500],  [1.0, 0.45, 0.12]],
  eh: [[530, 1840, 2480], [1.0, 0.4, 0.22]],
  oo: [[300, 870, 2240],  [1.0, 0.35, 0.1]],
};

function voice(ctx, dest, t, freq, dur, vowelSeq, gain = 0.5, vibHz = 5.2) {
  const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = freq;
  const vib = ctx.createOscillator(); vib.frequency.value = vibHz;
  const vibG = ctx.createGain(); vibG.gain.value = freq * 0.011;
  vib.connect(vibG); vibG.connect(o.frequency);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.07);
  g.gain.setValueAtTime(gain, t + dur - 0.12);
  g.gain.linearRampToValueAtTime(0.0001, t + dur);
  const filters = [];
  for (let i = 0; i < 3; i++) {
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 9;
    const fg = ctx.createGain();
    o.connect(f); f.connect(fg); fg.connect(g);
    filters.push({ f, fg });
  }
  g.connect(dest);
  const step = dur / vowelSeq.length;
  vowelSeq.forEach((vw, i) => {
    const [freqs, gains] = VOWELS[vw];
    const tt = t + i * step;
    filters.forEach(({ f, fg }, k) => {
      f.frequency.setTargetAtTime(freqs[k], tt, 0.06);
      fg.gain.setTargetAtTime(gains[k] * 0.5, tt, 0.06);
    });
  });
  o.start(t); vib.start(t);
  o.stop(t + dur + 0.05); vib.stop(t + dur + 0.05);
}

// ------------------------------------------------------------
//  Loop builders — each writes ONE pass of the pattern from t0;
//  renderLoop() folds whatever rings past the loop end back onto
//  the top so tails wrap seamlessly.
// ------------------------------------------------------------

const LOOPS = {
  // BEATS ----------------------------------------------------
  thump(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const fStart = 160 - M.dark * 45;
    for (let b = 0; b < BARS * BEATS_PER_BAR; b++) {
      const heavy = M.dark >= 1 && b % 2 === 1;
      kick(ctx, out, t0 + b * BEAT, heavy ? 0.5 : 0.95, fStart);
      if (b % 4 === 3 && M.dark < 0.7) kick(ctx, out, t0 + b * BEAT + BEAT * 0.5, 0.4, fStart);
    }
  },
  snapp(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      if (d < 1) {
        clap(ctx, out, bt + BEAT, 0.62 * (1 - d * 0.3));
        clap(ctx, out, bt + BEAT * 3, 0.62 * (1 - d * 0.3));
        snare(ctx, out, bt + BEAT * 3, 0.3);
      } else {
        snare(ctx, out, bt + BEAT * 3, 0.5);   // one lonely hit in the void
      }
      for (let e = 0; e < 8; e++) {
        if (d >= 1 && e % 2 === 1) continue;
        hat(ctx, out, bt + e * BEAT * 0.5, (e % 2 ? 0.16 : 0.24) * (1 - d * 0.45));
      }
      if (d < 0.7) hat(ctx, out, bt + BEAT * 3.5, 0.2, true);
    }
  },
  tika(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    const vel = [0.3, 0.08, 0.16, 0.1, 0.26, 0.08, 0.18, 0.12, 0.3, 0.08, 0.16, 0.22, 0.26, 0.1, 0.2, 0.14];
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      for (let s = 0; s < 16; s++) {
        if (d >= 1 && s % 2 === 1) continue;           // the shuffle stiffens
        const sw = s % 2 === 1 ? BEAT * 0.03 * (1 - d) : 0;
        hat(ctx, out, bt + s * BEAT * 0.25 + sw, vel[s] * (1 - d * 0.5));
      }
      snare(ctx, out, bt + BEAT * 2.75, 0.18 * (1 - d * 0.4));
      if (bar % 2 === 1 && d < 0.7) snare(ctx, out, bt + BEAT * 1.25, 0.14);
    }
  },

  // BASS -----------------------------------------------------
  boom(ctx, out, t0, M = PHASE_MUSIC[0]) {
    // beats-in-bar / length pairs — the void slows to long dooms
    const pat = M.dark >= 1
      ? [[0, 1.6], [2, 1.6]]
      : [[0, 0.7], [0.75, 0.2], [1.5, 0.45], [2.5, 0.45], [3, 0.45], [3.5, 0.45]];
    for (let bar = 0; bar < BARS; bar++) {
      const rm = M.roots[bar];
      const root = midiHz(rm > 40 ? rm - 12 : rm);  // stay in the sub register
      const bt = t0 + bar * BAR;
      for (const [pos, len] of pat) {
        const f = pos === 2.5 ? root * 1.5 : root;  // fifth for movement
        subBass(ctx, out, bt + pos * BEAT, f, len * BEAT, 0.85);
      }
    }
  },
  wobb(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const root = midiHz(M.roots[bar]);
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = root;
      const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = root * 0.5;
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 7;
      const lfo = ctx.createOscillator(); lfo.frequency.value = (1 / (BEAT * 0.5)) * (1 - d * 0.5);
      const lfoG = ctx.createGain(); lfoG.gain.value = 520 * (1 - d * 0.3);
      f.frequency.value = 680 * (1 - d * 0.45);
      lfo.connect(lfoG); lfoG.connect(f.frequency);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, bt);
      g.gain.linearRampToValueAtTime(0.34, bt + 0.03);
      g.gain.setValueAtTime(0.34, bt + BAR - 0.1);
      g.gain.linearRampToValueAtTime(0.0001, bt + BAR);
      const g2 = ctx.createGain(); g2.gain.value = 0.5;
      o.connect(f); o2.connect(g2); g2.connect(f); f.connect(g); g.connect(out);
      o.start(bt); o2.start(bt); lfo.start(bt);
      o.stop(bt + BAR + 0.05); o2.stop(bt + BAR + 0.05); lfo.stop(bt + BAR + 0.05);
    }
  },

  // MELODY ---------------------------------------------------
  chime(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // delay send for sparkle — the echoes grow longer as it darkens
    const dly = ctx.createDelay(1); dly.delayTime.value = BEAT * 0.75;
    const fb = ctx.createGain(); fb.gain.value = 0.34 + d * 0.25;
    const wet = ctx.createGain(); wet.gain.value = 0.3 + d * 0.2;
    dly.connect(fb); fb.connect(dly); dly.connect(wet); wet.connect(out);
    const bus = ctx.createGain(); bus.connect(out); bus.connect(dly);
    const steps = [0, 2, 4, 7, 4, 2, 5, 4]; // indices into chord-anchored scale walk
    for (let bar = 0; bar < BARS; bar++) {
      const chord = M.chords[bar];
      const bt = t0 + bar * BAR;
      for (let s = 0; s < 8; s++) {
        if (d >= 1 && s !== 0 && s !== 4) continue;   // broken music box
        if (s === 3 && bar % 2 === 0) continue;       // breathe
        const base = chord[s % 3] + 12;
        const n = s % 2 === 0 ? base : M.penta[(steps[s] + bar) % M.penta.length] + 12;
        pluck(ctx, bus, bt + s * BEAT * 0.5, midiHz(n), 0.3, d >= 1 ? 0.55 : 0.24, 9 - d * 5);
      }
    }
  },
  nova(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // 2-bar phrase played twice — the phrase itself is re-composed per phase
    for (let rep = 0; rep < 2; rep++) {
      const rt = t0 + rep * BAR * 2;
      for (const [pos, note, len] of M.lead) {
        saws(ctx, out, rt + pos * BEAT, midiHz(note), len * BEAT, 0.16 * (1 - d * 0.2), {
          voices: 5, detune: 14 + d * 12, cutoff: 3400 * (1 - d * 0.55),
          attack: 0.03 + d * 0.1, release: 0.12 + d * 0.3,
        });
      }
    }
  },
  drift(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      for (const n of M.chords[bar]) {
        saws(ctx, out, bt, midiHz(n), BAR, 0.075,
          { voices: 3, detune: 9 + d * 8, cutoff: 950 * (1 - d * 0.45), attack: 0.5, release: 0.6 });
        saws(ctx, out, bt, midiHz(n - 12), BAR, 0.05,
          { voices: 2, detune: 6 + d * 5, cutoff: 700 * (1 - d * 0.4), attack: 0.6, release: 0.6 });
      }
    }
  },

  // VOICE / FX -----------------------------------------------
  voxo(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    const vib = 5.2 - d * 2.2;
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const chord = M.chords[bar];
      const drop = d >= 0.7 ? 12 : 0;   // the choir sinks an octave
      voice(ctx, out, bt, midiHz(chord[0] - drop), BAR * 0.96, M.vowels[bar], 0.34 * (1 - d * 0.2), vib);
      voice(ctx, out, bt + 0.01, midiHz(chord[2] - drop) * 1.003, BAR * 0.96, M.vowels[bar], 0.2 * (1 - d * 0.25), vib);
      if (bar % 2 === 1 && d < 0.7) {
        voice(ctx, out, bt + BAR * 0.5, midiHz(chord[1] + 12), BAR * 0.46, ['ah'], 0.12, vib);
      }
    }
  },
  echo(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // rising sweep over bars 1-2, falling 3-4 — flatter and lower as it darkens
    const s = ctx.createBufferSource(); s.buffer = ctx._noise; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2.2;
    f.frequency.setValueAtTime(220, t0);
    f.frequency.exponentialRampToValueAtTime(5200 * (1 - d * 0.6), t0 + BAR * 2);
    f.frequency.exponentialRampToValueAtTime(300 * (1 - d * 0.4), t0 + BAR * 4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.13, t0 + BAR * 2);
    g.gain.linearRampToValueAtTime(0.02, t0 + BAR * 4);
    s.connect(f); f.connect(g); g.connect(out);
    s.start(t0); s.stop(t0 + BAR * 4 + 0.02);
    // pingy blips through delay
    const dly = ctx.createDelay(1); dly.delayTime.value = BEAT * 0.75;
    const fb = ctx.createGain(); fb.gain.value = 0.45 + d * 0.2;
    const wet = ctx.createGain(); wet.gain.value = 0.5;
    dly.connect(fb); fb.connect(dly); dly.connect(wet); wet.connect(out);
    for (let bar = 0; bar < BARS; bar++) {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.value = midiHz(M.echoNotes[bar]);
      const og = ctx.createGain();
      env(og.gain, t0 + bar * BAR + BEAT * 1.5, 0.004, 0.2, 0.3);
      o.connect(og); og.connect(out); og.connect(dly);
      o.start(t0 + bar * BAR + BEAT * 1.5); o.stop(t0 + bar * BAR + BEAT * 1.5 + 0.5);
    }
  },

  // ---- the rest of the Sprunki lineup ----------------------
  funbot(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // robo blips on a 16th grid + a servo slide at each bar end
    const grid = [1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1];
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      for (let s = 0; s < 16; s++) {
        if (!grid[s]) continue;
        if (d >= 1 && s % 4 !== 0) continue;
        const o = ctx.createOscillator(); o.type = 'square';
        o.frequency.value = midiHz(M.penta[(s + bar) % M.penta.length] - 12);
        const g = ctx.createGain();
        env(g.gain, bt + s * BEAT * 0.25, 0.002, 0.13 * (1 - d * 0.3), 0.05);
        o.connect(g); g.connect(out);
        o.start(bt + s * BEAT * 0.25); o.stop(bt + s * BEAT * 0.25 + 0.09);
      }
      const o = ctx.createOscillator(); o.type = 'square';
      o.frequency.setValueAtTime(midiHz(M.penta[0]), bt + BEAT * 3.5);
      o.frequency.exponentialRampToValueAtTime(midiHz(M.penta[0]) * (d >= 0.7 ? 0.5 : 2), bt + BEAT * 3.95);
      const g = ctx.createGain();
      env(g.gain, bt + BEAT * 3.5, 0.01, 0.09, 0.4);
      o.connect(g); g.connect(out);
      o.start(bt + BEAT * 3.5); o.stop(bt + BEAT * 4);
    }
  },
  tunner(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    const pat = d >= 1
      ? [[0, 200], [2, 150]]
      : [[0, 220], [0.75, 170], [1.5, 200], [2.25, 150], [3, 200], [3.75, 170]];
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      for (const [pos, f] of pat) kick(ctx, out, bt + pos * BEAT, 0.5, f - d * 30);
    }
  },
  owakcx(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // scratchy stutters: bandpass noise chirps with pitch bends
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const hits = d >= 0.7 ? [0.5, 2.5] : [0.5, 1.25, 2.5, 3.25, 3.75];
      hits.forEach((pos, i) => {
        const s = ctx.createBufferSource(); s.buffer = ctx._noise;
        const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 6;
        const tt = bt + pos * BEAT;
        const top = 2400 * (1 - d * 0.5);
        f.frequency.setValueAtTime(i % 2 ? 500 : top, tt);
        f.frequency.exponentialRampToValueAtTime(i % 2 ? top : 420, tt + 0.16);
        const g = ctx.createGain();
        env(g.gain, tt, 0.004, 0.28 * (1 - d * 0.25), 0.15);
        s.connect(f); f.connect(g); g.connect(out);
        s.start(tt, ctx._rand()); s.stop(tt + 0.25);
      });
    }
  },
  jevin(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // dark whoosh swells that cut on the downbeat
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const s = ctx.createBufferSource(); s.buffer = ctx._noise; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'highpass';
      f.frequency.setValueAtTime(4000, bt + BEAT * 2);
      f.frequency.exponentialRampToValueAtTime(700 * (1 - d * 0.5), bt + BEAT * 4);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, bt + BEAT * 2);
      g.gain.linearRampToValueAtTime(0.15, bt + BEAT * 3.9);
      g.gain.linearRampToValueAtTime(0.0001, bt + BEAT * 4);
      s.connect(f); f.connect(g); g.connect(out);
      s.start(bt + BEAT * 2, ctx._rand()); s.stop(bt + BEAT * 4 + 0.05);
    }
  },
  sun(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // shimmer: sparse high sparkles + a soft off-beat shaker
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      for (const pos of [0, 1.5, 2.75]) {
        const n = M.penta[(bar * 2 + Math.round(pos)) % M.penta.length] + 24;
        pluck(ctx, out, bt + pos * BEAT, midiHz(n), 0.13 * (1 - d * 0.3), 0.4, 7 - d * 3);
      }
      for (let e = 0; e < 8; e++) hat(ctx, out, bt + e * BEAT * 0.5 + BEAT * 0.25, 0.06 * (1 - d * 0.5));
    }
  },
  simon(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // kalimba bells, dotted pattern — a broken chime in the void
    const pos = d >= 1 ? [0, 2] : [0, 0.75, 1.5, 2, 3, 3.5];
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const chord = M.chords[bar];
      pos.forEach((p, i) => {
        const n = chord[i % 3] + 12;
        for (const oct of [0, 12]) {
          const o = ctx.createOscillator(); o.type = 'sine';
          o.frequency.value = midiHz(n + oct);
          const g = ctx.createGain();
          env(g.gain, bt + p * BEAT, 0.003, oct ? 0.05 : 0.15, 0.5);
          o.connect(g); g.connect(out);
          o.start(bt + p * BEAT); o.stop(bt + p * BEAT + 0.6);
        }
      });
    }
  },
  vineria(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // soprano legato above the chords
    const vib = 5.6 - d * 2.4;
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const chord = M.chords[bar];
      voice(ctx, out, bt, midiHz(chord[2] + (d >= 0.7 ? 0 : 12)), BAR * 0.94, M.vowels[bar], 0.2 * (1 - d * 0.2), vib);
    }
  },
  gray(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // low solemn chant, two notes per bar
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const root = M.roots[bar] + (M.roots[bar] < 40 ? 24 : 12);
      voice(ctx, out, bt, midiHz(root), BAR * 0.48, ['oo'], 0.3 * (1 - d * 0.15), 3.4 - d);
      voice(ctx, out, bt + BAR * 0.5, midiHz(root - (d >= 0.7 ? 1 : 2)), BAR * 0.46, ['oh'], 0.26 * (1 - d * 0.15), 3.4 - d);
    }
  },
  mara(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // rhythmic vocal chops
    const grid = d >= 0.7 ? [0, 2] : [0, 0.75, 1, 2, 2.75, 3.5];
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      const chord = M.chords[bar];
      grid.forEach((p, i) => {
        voice(ctx, out, bt + p * BEAT, midiHz(chord[i % 3] + 12), 0.22, [i % 2 ? 'eh' : 'ah'], 0.3 * (1 - d * 0.2), 0.1);
      });
    }
  },
  lime(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    // whistle riff
    const steps = d >= 1 ? [[0, 0, 1.6]] : [[0, 0, 0.7], [1, 2, 0.4], [1.5, 4, 0.4], [2.5, 2, 0.7], [3.25, 1, 0.5]];
    for (let bar = 0; bar < BARS; bar++) {
      const bt = t0 + bar * BAR;
      for (const [p, si, len] of steps) {
        const n = M.penta[(si + bar) % M.penta.length] + 24;
        saws(ctx, out, bt + p * BEAT, midiHz(n), len * BEAT, 0.1 * (1 - d * 0.25),
          { voices: 2, detune: 6, cutoff: 6000 * (1 - d * 0.5), attack: 0.05, release: 0.1, type: 'sine' });
      }
    }
  },

  // BONUS — soaring octave lead for SPRUNK MODE (re-composed per phase)
  bonus(ctx, out, t0, M = PHASE_MUSIC[0]) {
    const d = M.dark;
    for (let rep = 0; rep < 2; rep++) {
      const rt = t0 + rep * BAR * 2;
      for (const [pos, note, len] of M.lead) {
        saws(ctx, out, rt + pos * BEAT, midiHz(note + 12), len * BEAT, 0.14 * (1 - d * 0.15),
          { voices: 7, detune: 18 + d * 10, cutoff: 4200 * (1 - d * 0.5), attack: 0.04, release: 0.2 });
        saws(ctx, out, rt + pos * BEAT, midiHz(note), len * BEAT, 0.07,
          { voices: 3, detune: 10 + d * 6, cutoff: 2400 * (1 - d * 0.5), attack: 0.04, release: 0.2 });
      }
    }
  },
};

// ------------------------------------------------------------
//  Rendering
// ------------------------------------------------------------

// Only these two feed a delay line back into itself; their echoes ring on
// for a whole loop, so they keep a full loop of tail (all the old second
// pass ever gave them). Everything else falls silent within ~0.4 s of the
// loop end, so a second of tail is ample.
const FEEDBACK_LOOPS = new Set(['chime', 'echo']);
const TAIL_SAMPLES = SR;

// thump and tunner end on kicks that ring over the loop point, and a kick's
// pitch sweep shifts with its 128-frame block alignment, so their tail must
// come from a pass where the old first pass sat to match bit for bit. They
// are only kicks — the two cheapest builders — so both passes, rendered the
// old way, cost next to nothing.
const TWO_PASS_LOOPS = new Set(['thump', 'tunner']);

// the loops GOD MODE, SEA-SPRUNKIES and WARS play render first
const ESSENTIAL = ['thump', 'boom', 'chime', 'nova', 'voxo', 'drift'];

const PHASE_RATES = [1, 0.97, 0.92, 0.85];
const PHASE_CUTS = [18000, 7500, 3200, 1300];
const PHASE_WETS = [0.22, 0.28, 0.38, 0.5];

/** Render one classic loop for a phase: mono, seeded, exactly LOOP_SAMPLES long. */
async function renderLoop(id, phase) {
  const L = LOOP_SAMPLES;
  const twoPass = TWO_PASS_LOOPS.has(id);
  const T = twoPass ? 0 : FEEDBACK_LOOPS.has(id) ? L : TAIL_SAMPLES;
  // mono: every builder is (noise, oscillators, filters, delays, no panner),
  // and a mono source up-mixes to L = R — stereo only doubled the memory
  const off = new OfflineAudioContext(1, 2 * L + T, SR);
  off._rand = mulberry32(seedOf(`${id}:${phase}`));
  off._noise = makeNoiseBuffer(off, 2);
  const cut = off.createBuffer(1, L, SR);
  const out = off.createGain();
  out.connect(off.destination);
  // The pattern plays from t0 = LOOP_LEN, exactly where the old second pass
  // sat. Web Audio's output depends on where an event lands against its
  // 128-frame blocks and on the float rounding of its time (a kick's sweep,
  // a one-sample gain step), and LOOP_SAMPLES is not a multiple of 128 — so
  // only the same t0 gives back the loop bit for bit. Rendering is suspended
  // until just before it, so the silent first loop costs next to nothing
  // (an engine without offline suspend() just schedules the notes ahead).
  let failed = null;
  const build = (t0) => {
    try { LOOPS[id](off, out, t0, PHASE_MUSIC[phase - 1]); } catch (e) { failed = e; }
  };
  let deferred = false;
  if (twoPass) build(0);
  else if (typeof off.suspend === 'function') {
    try {
      off.suspend((Math.floor(L / 128) * 128) / SR).then(
        () => { build(LOOP_LEN); return off.resume(); },
        () => build(LOOP_LEN),   // refused after all: schedule now, the notes are still ahead of the render
      );
      deferred = true;
    } catch { /* no offline suspend here */ }
  }
  if (!deferred) build(LOOP_LEN);
  const r = (await off.startRendering()).getChannelData(0);
  if (failed) throw failed;
  // this cycle's tail rings into the next one: fold it onto the top. The
  // graph is linear, so this is the same sum the old render-twice produced.
  for (let i = 0; i < T; i++) r[L + i] += r[2 * L + i];
  cut.getChannelData(0).set(r.subarray(L, 2 * L));
  return cut;
}

// Offline renders and decodes each run on their own thread, so a few lanes
// keep more than one core busy. The queue is live: callers may reorder it
// (the ids someone is listening to jump ahead) or empty it (abandon a job).
// Workers must not throw.
async function drain(queue, lanes, worker) {
  const lane = async () => { while (queue.length) await worker(queue.shift()); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(lanes, queue.length)) }, lane));
}
const renderLanes = () => Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 2));
const DECODE_LANES = 6;

function makeImpulse(ctx, seconds, decay) {
  const rand = mulberry32(seedOf('reverb'));        // the same room every boot (and in a bounce)
  const len = Math.ceil(seconds * ctx.sampleRate);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      d[i] = (rand() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
  }
  return buf;
}

function makeCompressor(ctx) {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.knee.value = 8;
  comp.ratio.value = 3.5; comp.attack.value = 0.004; comp.release.value = 0.22;
  return comp;
}

/** The whole-bar count of a take that needs the least tempo-stretch (custom kits). */
function fitBars(D, barLen, cat) {
  const relaxed = cat === 'voice' || cat === 'fx';
  const lo = relaxed ? 0.75 : 0.9;
  const hi = relaxed ? 1.3 : 1.12;
  let best = null;
  for (let N = 1; N <= 16; N++) {
    const rate = D / (N * barLen);
    if (rate >= lo && rate <= hi) {
      const dev = Math.abs(1 - rate);
      if (!best || dev < best.dev) best = { N, rate, dev };
    }
  }
  return best;
}

// One exact loop of L samples cut from `raw` (from sample `skip` on), at the
// take's own rate: no stretch, no pitch change. A take longer than the loop
// folds its overflow back onto the top — the mod restarts every sound once
// per period and lets the previous one ring on, so bar 1 carries the last
// take's tail. Whatever still rings after two periods is cut (Scratch
// restarts that same sound there), with a short fade so the cut cannot
// click. A take shorter than the loop is padded with silence.
function gridLoop(ctx, raw, skip, L) {
  const out = ctx.createBuffer(raw.numberOfChannels, L, raw.sampleRate);
  const fade = Math.round(0.025 * raw.sampleRate);
  for (let c = 0; c < raw.numberOfChannels; c++) {
    const x = raw.getChannelData(c).subarray(skip);
    const o = out.getChannelData(c);
    o.set(x.subarray(0, Math.min(L, x.length)));
    const over = Math.min(L, x.length - L);
    const cut = x.length > 2 * L;
    for (let i = 0; i < over; i++) {
      o[i] += x[L + i] * (cut && i >= L - fade ? (L - i) / fade : 1);
    }
  }
  return out;
}

// The encoder priming to skip in a decoded MP3 whose tools/sound-info.mjs-style
// `info` gives { frames, delay }: a decoder that honours the gapless header
// hands back exactly `frames` samples (Chrome does); one that does not is
// `delay` samples longer.
function primingSkip(raw, info) {
  return info.frames && info.delay && raw.length >= info.frames + info.delay - 64 ? info.delay : 0;
}

/** 16-bit PCM WAV from Float32 channels. */
function encodeWav(chans, sampleRate) {
  const n = chans[0].length, nc = chans.length;
  const bytes = n * nc * 2;
  const v = new DataView(new ArrayBuffer(44 + bytes));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * nc * 2, true);
  v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, bytes, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nc; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      v.setInt16(o, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
      o += 2;
    }
  }
  return new Blob([v.buffer], { type: 'audio/wav' });
}

// Sound effects: the minimum gap between two triggers of the same effect.
// Identical sounds closer than this only flam; the long heavy ones would
// stack into mud and pump the compressor (ten DIVAs firing at once).
const SFX_GAP = {
  meteor: 0.2, boomhit: 0.12, zap: 0.15, thunder: 0.3, plague: 0.3,
  phasedown: 0.3, phaseup: 0.3, win: 0.2, lose: 0.2, bless: 0.1,
};
const SFX_GAP_DEFAULT = 0.03;
const SFX_VOICES = 24;                              // live sfx calls at once

// ------------------------------------------------------------
//  Engine
// ------------------------------------------------------------

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.buffers = new Map();      // id -> AudioBuffer (classic synth kit, phase Ⅰ)
    this.channels = new Map();     // id -> { source, gain, muted }
    this.epoch = null;             // ctx time of "bar 1 beat 1"
    this.analyser = null;
    this._freq = null;
    this.master = null;
    // active session tempo — classic by default, overridden by custom kits
    this.bpm = BPM;
    this.beatDur = BEAT;
    this.kit = null;               // { id, loops: Map(id -> buffer) }
    this._kitCache = new Map();    // kitId -> { loops, entries }
    // phase system — each phase drags the whole mix darker
    this.phase = 1;
    this.rate = 1;                 // global playback rate (phase-driven)
    this._musicalSources = new Set();
    this._raws = new Set();        // raw loops (ambience, bonus) — see playLoopRaw
    this._drone = null;
    this._droneBufs = new Map();
    // re-composed classic loops per phase; a set fills in as its loops land
    this.phaseBuffers = [this.buffers, null, null, null];
    this._phaseJobs = [null, null, null, null];
    // the original mod recordings (normal + horror sets)
    this.original = null;
    this._origCache = null;
    this._origLoading = null;
    this._decoders = new Map();    // sample rate -> OfflineAudioContext used only to decode
    // boot: prerender needs no context; start opens it on the ENTER click
    this._prerender = null;
    this._started = null;
    this._progress = new Set();
    this._lastId = null;
    // the pause menu and a hidden tab both silence the context
    this._userPaused = false;
    // mix levels as the sliders show them (0..1)
    this._vol = { master: 1, music: 1, sfx: 1, muted: false };
    this._sfxLast = new Map();
    this._sfxLive = 0;
    this._soundNext = SOUND_NEXT;
  }

  /**
   * ?sound=next — every change to how existing music sounds sits behind
   * this. Flipping it at runtime takes effect on the next setPhase / SYNC,
   * and the recordings follow the next time the SPRUNKI kit is picked.
   */
  get soundNext() { return this._soundNext; }
  set soundNext(on) {
    on = !!on;
    if (on === this._soundNext) return;
    this._soundNext = on;
    this._origCache = null;        // conformed per flavour; the service worker keeps the mp3s
    this._routeSfx();
  }

  // ----------------------------------------------------------
  //  Boot
  // ----------------------------------------------------------

  /**
   * Synthesize the classic loops. Uses offline contexts only, so the shell
   * runs it at page load, before the ENTER click. Idempotent (same promise
   * on repeat calls); a failed run can be retried and keeps what rendered.
   * onProgress(fraction, id) fires as each loop lands.
   */
  prerender(onProgress) {
    this._listen(onProgress);
    if (!this._prerender) {
      const ids = [...ESSENTIAL, ...Object.keys(LOOPS).filter((id) => !ESSENTIAL.includes(id))];
      this._prerender = (async () => {
        const failed = [];
        await drain(ids.filter((id) => !this.buffers.has(id)), renderLanes(), async (id) => {
          try {
            this.buffers.set(id, await renderLoop(id, 1));
            this._report(id);
          } catch (e) {
            failed.push(id);
            console.warn('loop render failed:', id, e);
          }
        });
        if (failed.length) throw new Error(`could not render ${failed.join(', ')}`);
        this._progress.clear();
        return this.buffers;
      })();
      this._prerender.catch(() => { this._prerender = null; });
    }
    return this._prerender;
  }

  /**
   * Open the AudioContext and the master chain — call it from the ENTER
   * click (a context needs a gesture to run), then it waits for the
   * prerender. Idempotent and retryable: a retry reuses the context.
   */
  start(onProgress) {
    this._listen(onProgress);
    if (!this._started) {
      this._started = (async () => {
        if (!this.ctx) this._openContext();
        this._wake();
        await this.prerender();
      })();
      this._started.catch(() => { this._started = null; });
    }
    return this._started;
  }

  /** Older name for start(). */
  init(onProgress) { return this.start(onProgress); }

  _listen(fn) {
    if (typeof fn !== 'function') return;
    // a late listener catches up to where the render already is
    const f = this.buffers.size / Object.keys(LOOPS).length;
    if (f > 0) fn(f, this._lastId);
    if (f < 1) this._progress.add(fn);
  }

  _report(id) {
    this._lastId = id;
    const f = this.buffers.size / Object.keys(LOOPS).length;
    for (const fn of this._progress) {
      try { fn(f, id); } catch (e) { console.warn(e); }
    }
  }

  _openContext() {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    // music: sum -> phaseLP -> [dry + reverb] -> music volume -> master -> compressor -> master volume -> out
    // sfx:   sfxBus (sfx volume) -> sfxLP -> [master + the shared reverb] — see _routeSfx
    const sum = ctx.createGain();
    // phase lowpass — wide open in phase 1, chokes the mix in darker phases
    const phaseLP = ctx.createBiquadFilter();
    phaseLP.type = 'lowpass';
    phaseLP.frequency.value = 18000;
    phaseLP.Q.value = 0.4;
    const reverb = ctx.createConvolver();
    reverb.buffer = makeImpulse(ctx, 2.4, 2.6);
    const wet = ctx.createGain(); wet.gain.value = 0.22;
    const mix = ctx.createGain();                 // dry + wet music, before the player's volume
    const musicVol = ctx.createGain();
    const master = ctx.createGain(); master.gain.value = 0.9;
    const comp = makeCompressor(ctx);
    const masterVol = ctx.createGain();
    const sfxBus = ctx.createGain();
    sum.connect(phaseLP);
    phaseLP.connect(mix);
    phaseLP.connect(reverb); reverb.connect(wet); wet.connect(mix);
    mix.connect(musicVol); musicVol.connect(master);
    // the effects' own copy of the phase lowpass (setPhase moves both)
    const sfxLP = ctx.createBiquadFilter();
    sfxLP.type = 'lowpass';
    sfxLP.frequency.value = 18000;
    sfxLP.Q.value = 0.4;
    master.connect(comp); comp.connect(masterVol); masterVol.connect(ctx.destination);
    // The visuals read the music alone, at the level they always read it:
    // a twin of the master stage (0.9 and the same compressor) fed only by
    // the music, before the volume sliders. UI pops no longer spike the EQ
    // wall, and turning the sound down does not stop the dancing.
    const tap = ctx.createGain(); tap.gain.value = 0.9;
    const tapComp = makeCompressor(ctx);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.78;
    mix.connect(tap); tap.connect(tapComp); tapComp.connect(analyser);   // an analyser may end a chain
    this.sum = this.musicBus = sum;
    this.phaseLP = phaseLP;
    this.reverb = reverb;
    this.wetGain = wet;
    this.master = master;
    this.sfxBus = sfxBus;
    this._sfxLP = sfxLP;
    this._musicVol = musicVol;
    this._masterVol = masterVol;
    this.analyser = analyser;
    this._freq = new Uint8Array(analyser.frequencyBinCount);
    this.ctx = ctx;
    this._routeSfx();
    this._applyVolume(true);
  }

  // Today's sound: the effects sat in the music's phase lowpass and reverb,
  // so a dark phase muffles the thunder and every pop has a room tail. They
  // keep that colour on their own branch — the SFX slider, and the visuals'
  // analyser, still see them apart from the music. ?sound=next plays them
  // dry and unfiltered.
  _routeSfx() {
    const { sfxBus, _sfxLP: lp } = this;
    if (!sfxBus) return;
    try { sfxBus.disconnect(); lp.disconnect(); } catch { /* not yet wired */ }
    if (this._soundNext) {
      sfxBus.connect(this.master);
      return;
    }
    sfxBus.connect(lp);
    lp.connect(this.master);
    lp.connect(this.reverb);
  }

  // Resume the context and claim the iOS audio session. Inside the ENTER
  // click this just works; without a gesture yet (?autostart), or after iOS
  // left the context 'interrupted' (a call, Siri), the next touch does it.
  _wake() {
    this._setupSession();
    this._applyRunState();
    if (this._woken) return;
    this._woken = true;
    const kick = () => {
      this._setupSession();
      const s = this.ctx?.state;
      if (s && s !== 'running' && s !== 'closed' && !this._userPaused && !document.hidden) {
        this.ctx.resume().catch(() => {});
      }
    };
    for (const type of ['pointerdown', 'keydown', 'touchend']) {
      addEventListener(type, kick, { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', () => this._applyRunState());
  }

  // One place decides whether sound runs: not while the player has the game
  // paused, not while the page is hidden. Suspending freezes currentTime, so
  // every loop, beatPos and battle cue picks up exactly where it stopped.
  // resume()/suspend() queue in order, so the last call always wins.
  _applyRunState() {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed') return;
    const run = !this._userPaused && !document.hidden;
    (run ? ctx.resume() : ctx.suspend()).catch(() => {});
    const el = this._keepAlive;
    if (el && this._sessionDone) {
      if (run) el.play().catch(() => {}); else el.pause();
    }
  }

  // iPhones put Web Audio in the 'ambient' session, which the ring/silent
  // switch mutes — and most phones sit on silent. Ask for 'playback' (Safari
  // 16.4+); older iOS only switches once a media element plays, so a silent
  // looping <audio> does it. 'playback' pauses the player's own music app
  // while the game runs, which suits a music game.
  _setupSession() {
    if (this._sessionDone) return;
    try {
      if (navigator.audioSession) {
        navigator.audioSession.type = 'playback';
        this._sessionDone = true;
        return;
      }
    } catch { /* read-only on some builds — fall through */ }
    const iOS = /iP(hone|ad|od)/.test(navigator.userAgent)
      || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
    if (!iOS) { this._sessionDone = true; return; }
    if (!this._keepAlive) {
      const el = new Audio(URL.createObjectURL(encodeWav([new Float32Array(4000)], 8000)));
      el.loop = true;
      el.setAttribute('playsinline', '');
      this._keepAlive = el;
    }
    this._keepAlive.play()
      .then(() => { this._sessionDone = true; })
      .catch(() => { /* needs a gesture — the next touch retries */ });
  }

  /** Pause menu: freeze every sound in place. */
  pause() {
    this._userPaused = true;
    this._applyRunState();
  }

  /** Back from the pause menu: everything carries on, in sync. */
  resume() {
    this._userPaused = false;
    this._applyRunState();
  }

  /**
   * Mix levels as the sliders show them, 0..1 each (squared into gain, so
   * half-way reads about half as loud). `muted` silences the output and
   * keeps the levels. Safe before start(): applied when the context opens.
   */
  setVolume({ master, music, sfx, muted } = {}) {
    const v = this._vol;
    const lvl = (x, d) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : d);
    if (master !== undefined) v.master = lvl(master, v.master);
    if (music !== undefined) v.music = lvl(music, v.music);
    if (sfx !== undefined) v.sfx = lvl(sfx, v.sfx);
    if (muted !== undefined) v.muted = !!muted;
    this._applyVolume();
  }

  getVolume() { return { ...this._vol }; }

  _applyVolume(instant = false) {
    if (!this.ctx) return;
    const v = this._vol;
    const t = this.ctx.currentTime;
    const set = (param, x) => {
      if (instant) { param.value = x; return; }
      param.cancelScheduledValues(t);
      param.setTargetAtTime(x, t, 0.03);
    };
    set(this._masterVol.gain, v.muted ? 0 : v.master * v.master);
    set(this._musicVol.gain, v.music * v.music);
    set(this.sfxBus.gain, v.sfx * v.sfx);
  }

  // ----------------------------------------------------------
  //  Clock
  // ----------------------------------------------------------

  get now() { return this.ctx.currentTime; }

  /** Continuous musical position (in beats) since the mix started. */
  get beatPos() {
    if (this.epoch === null) return 0;
    return Math.max(0, ((this.now - this.epoch) * this.rate) / this.beatDur);
  }

  /**
   * Seconds between ctx.currentTime and the speaker: the graph's base
   * latency plus the device's output latency (tens of ms on a desktop,
   * 150-250 ms over Bluetooth).
   */
  get outputLatency() {
    const c = this.ctx;
    if (!c) return 0;
    const l = (c.outputLatency || 0) + (c.baseLatency || 0);
    return Number.isFinite(l) ? Math.min(0.5, Math.max(0, l)) : 0;
  }

  /** beatPos as the player HEARS it — judge rhythm input and sync visuals on this. */
  get heardBeatPos() {
    if (this.epoch === null || !this.ctx) return 0;
    return Math.max(0, ((this.now - this.outputLatency - this.epoch) * this.rate) / this.beatDur);
  }

  /** Real seconds per beat right now (the session tempo at the phase's rate). */
  get secPerBeat() { return this.beatDur / this.rate; }

  // ----------------------------------------------------------
  //  Channels
  // ----------------------------------------------------------

  _getBuffer(id) {
    if (this.kit?.loops.has(id)) return this.kit.loops.get(id);
    const o = this.original;
    if (o) {
      // the recordings never fall back to a synth loop (another tempo grid);
      // a take that failed to load stays silent
      if (o.next) {
        if (o.live !== 'horror') return o.normal.get(id) ?? null;
        // on the 140 BPM grid a missing horror take sits out instead of
        // playing its 100 BPM normal take against everyone
        return o.horror.get(id) ?? (o.normal.has(id) ? this._silence(o) : null);
      }
      // the horror set takes over at phase Ⅲ+ (the normal take stands in while it loads)
      if (this.phase >= 3) return o.horror.get(id) ?? o.normal.get(id) ?? null;
      return o.normal.get(id) ?? null;
    }
    // classic ids resolve to the current phase's re-composed variant when available
    return this.phaseBuffers[this.phase - 1]?.get(id) ?? this.buffers.get(id) ?? null;
  }

  /** Whether `id` can sound in the current session (the Studio greys the rest). */
  hasSound(id) {
    if (this.kit) return this.kit.loops.has(id);
    const o = this.original;
    if (o) return o.normal.has(id) || o.horror.has(id);
    return !!LOOPS[id];
  }

  get playing() { return this.channels.size > 0; }

  isActive(id) { return this.channels.has(id); }
  isMuted(id) { return this.channels.get(id)?.muted ?? false; }

  /**
   * Add a character's loop. Incredibox-style entry: the first sound
   * starts instantly and anchors the epoch; everyone after waits for
   * their loop's next cycle boundary and enters FROM THE TOP — never
   * mid-phrase.
   */
  play(id) {
    if (this.channels.has(id) || !this.ctx) return;
    const buf = this._getBuffer(id);
    if (!buf) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dur = buf.duration;
    let startAt, offset = 0;
    if (this.epoch === null || this.channels.size === 0) {
      startAt = now + 0.03;
      this.epoch = startAt;
    } else {
      const M = Math.max(0, (now + 0.05 - this.epoch) * this.rate);   // musical pos (buffer-seconds)
      const q = this._entryStep(dur);
      const k = Math.ceil(M / q);
      startAt = this.epoch + (k * q) / this.rate;
      offset = (k % Math.round(dur / q)) * q;                          // 0 unless a take spans several steps
    }
    const source = ctx.createBufferSource();
    source.buffer = buf; source.loop = true;
    source.playbackRate.value = this.rate;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);          // baseline so .value never reads the default 1.0
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(1, startAt + 0.04);
    // per-character analyser (post-gain) — drives face/mouth animation
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.35;
    source.connect(gain); gain.connect(analyser); analyser.connect(this.sum);
    source.start(startAt, offset);
    this._musicalSources.add(source);
    source.onended = () => this._musicalSources.delete(source);
    this.channels.set(id, {
      source, gain, analyser, levelBuf: new Uint8Array(analyser.fftSize), muted: false, startAt, startOffset: offset,
    });
    this._wantVariant(id);
  }

  // Entry grid for a loop of `dur` buffer-seconds: its own length — except
  // the exact-grid originals (?sound=next), which enter on the mod's period
  // (2 bars, 4 in horror) so a longer take (OWAKCX's 8-bar horror) joins on
  // the half that is playing, the way the mod's alternating takes do.
  _entryStep(dur) {
    const o = this.original;
    if (!o?.next) return dur;
    const q = o.live === 'horror' ? o.horrorPeriod : o.period;
    const n = Math.round(dur / q);
    return n > 1 && Math.abs(dur - n * q) < 0.002 ? q : dur;
  }

  /** The SYNC button: restart every active loop from the top, together, now. */
  resync() {
    return this._restartAll(null);
  }

  // Restart every loop from the top, together, at t. `set` swaps buffers on
  // the way: how the exact-grid originals jump between their 100 and 140 BPM
  // sets (?sound=next) — the mod cuts over rather than crossfading.
  _restartAll(set) {
    if (!this.ctx || this.channels.size === 0) return false;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const t = now + 0.08;
    this.epoch = t;
    for (const [id, ch] of this.channels) {
      const src = ctx.createBufferSource();
      src.buffer = set?.get(id) ?? ch.source.buffer;
      src.loop = true;
      src.playbackRate.value = this.rate;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(ch.muted ? 0.0001 : 1, t + 0.06);
      src.connect(g); g.connect(ch.analyser ?? this.sum);
      src.start(t, 0);
      this._musicalSources.add(src);
      src.onended = () => this._musicalSources.delete(src);
      const og = ch.gain, os = ch.source;
      const v = Math.max(0.0001, og.gain.value);
      og.gain.cancelScheduledValues(now);
      og.gain.setValueAtTime(v, now);
      og.gain.linearRampToValueAtTime(0.0001, t);
      try { os.stop(t + 0.1); } catch { /* already stopped */ }
      os.onended = () => {
        this._musicalSources.delete(os);
        try { og.disconnect(); } catch { /* */ }
      };
      ch.source = src;
      ch.gain = g;
      ch.startAt = t;
      ch.startOffset = 0;
    }
    // raw texture loops (ambience, bonus) re-anchor to the new grid too
    for (const raw of this._raws) {
      const buf = set?.get(raw.id) ?? raw.source.buffer;
      const voice = this._rawVoice(raw, buf);
      if (this.soundNext) {
        // crossfade like the channels — no 100 ms of doubled SPRUNK lead
        voice.srcGain.gain.setValueAtTime(0.0001, now);
        voice.srcGain.gain.linearRampToValueAtTime(1, t + 0.06);
        this._retireRawVoice(raw, now, t, t + 0.1);
      } else {
        const os = raw.source, og = raw.srcGain;
        try { os.stop(t + 0.1); } catch { /* */ }
        os.onended = () => {
          this._musicalSources.delete(os);
          try { og.disconnect(); } catch { /* */ }
        };
      }
      voice.source.start(t, 0);
      raw.source = voice.source;
      raw.srcGain = voice.srcGain;
    }
    return true;
  }

  stop(id) {
    const ch = this.channels.get(id);
    if (!ch) return;
    const t = this.ctx.currentTime;
    const v = Math.max(0.0001, ch.gain.gain.value);   // read before cancel — avoids full-volume blips
    ch.gain.gain.cancelScheduledValues(t);
    ch.gain.gain.setValueAtTime(v, t);
    ch.gain.gain.linearRampToValueAtTime(0.0001, t + 0.12);
    ch.source.stop(t + 0.15);
    // fully detach the channel's node chain so it can be GC'd
    const { source, gain, analyser } = ch;
    source.onended = () => {
      this._musicalSources.delete(source);
      try { gain.disconnect(); analyser?.disconnect(); } catch { /* already gone */ }
    };
    this.channels.delete(id);
    if (this.channels.size === 0) this.epoch = null;
  }

  setMuted(id, muted) {
    const ch = this.channels.get(id);
    if (!ch) return;
    ch.muted = muted;
    const t = this.ctx.currentTime;
    const v = Math.max(0.0001, ch.gain.gain.value);
    ch.gain.gain.cancelScheduledValues(t);
    ch.gain.gain.setValueAtTime(v, t);
    ch.gain.gain.linearRampToValueAtTime(muted ? 0.0001 : 1, t + 0.09);
  }

  toggleMute(id) {
    const ch = this.channels.get(id);
    if (!ch) return false;
    this.setMuted(id, !ch.muted);
    return ch.muted;
  }

  stopAll() {
    for (const id of [...this.channels.keys()]) this.stop(id);
  }

  // ----------------------------------------------------------
  //  Raw loop playback — ambience / battles / god-mode music.
  //  Shares the same epoch so everything stays phase-locked,
  //  but lives outside the character channel map.
  // ----------------------------------------------------------

  playLoopRaw(id, gain = 0.5) {
    if (!this.ctx) return null;
    const buf = this._getBuffer(id);
    if (!buf) return null;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.03;
    if (this.epoch === null) this.epoch = t;
    const dur = buf.duration;
    const offset = (((t - this.epoch) * this.rate) % dur + dur) % dur;
    const g = ctx.createGain();                      // the handle's level
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.4);
    g.connect(this.sum);
    const raw = { id, gain: g, source: null, srcGain: null };
    Object.assign(raw, this._rawVoice(raw, buf));
    raw.source.start(t, offset);
    this._raws.add(raw);
    this._wantVariant(id, true);
    let alive = true;
    return {
      setGain: (v, ramp = 0.15) => {
        if (!alive) return;
        const n = ctx.currentTime;
        const cur = Math.max(0.0001, g.gain.value);
        g.gain.cancelScheduledValues(n);
        g.gain.setValueAtTime(cur, n);
        g.gain.linearRampToValueAtTime(Math.max(0.0001, v), n + ramp);
      },
      stop: (fade = 0.4) => {
        if (!alive) return;
        alive = false;
        this._raws.delete(raw);
        const n = ctx.currentTime;
        const cur = Math.max(0.0001, g.gain.value);
        g.gain.cancelScheduledValues(n);
        g.gain.setValueAtTime(cur, n);
        g.gain.linearRampToValueAtTime(0.0001, n + fade);
        const os = raw.source;
        os.stop(n + fade + 0.05);
        os.onended = () => {
          this._musicalSources.delete(os);
          try { g.disconnect(); } catch { /* */ }
        };
      },
    };
  }

  // One playing voice of a raw loop: source -> its own fader -> the raw's
  // level (the handle's setGain). Swaps and SYNC crossfade on the fader.
  _rawVoice(raw, buf) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = buf; source.loop = true;
    source.playbackRate.value = this.rate;
    const srcGain = ctx.createGain();
    source.connect(srcGain); srcGain.connect(raw.gain);
    this._musicalSources.add(source);
    source.onended = () => this._musicalSources.delete(source);
    return { source, srcGain };
  }

  // Fade a raw's current voice from `from` down by `to`, stop it at `end`.
  _retireRawVoice(raw, from, to, end) {
    const og = raw.srcGain, os = raw.source;
    const v = Math.max(0.0001, og.gain.value);
    og.gain.cancelScheduledValues(from);
    og.gain.setValueAtTime(v, from);
    og.gain.linearRampToValueAtTime(0.0001, to);
    try { os.stop(end); } catch { /* already stopped */ }
    os.onended = () => {
      this._musicalSources.delete(os);
      try { og.disconnect(); } catch { /* */ }
    };
  }

  // Move a raw loop onto another buffer in place (phase variants,
  // ?sound=next): same epoch offset, 0.2 s crossfade.
  _swapRaw(raw, buf) {
    if (!buf || raw.source.buffer === buf || this.epoch === null) return;
    const t = this.ctx.currentTime + 0.03;
    const dur = buf.duration;
    const offset = (((t - this.epoch) * this.rate) % dur + dur) % dur;
    const voice = this._rawVoice(raw, buf);
    voice.srcGain.gain.setValueAtTime(0.0001, t);
    voice.srcGain.gain.linearRampToValueAtTime(1, t + 0.2);
    voice.source.start(t, offset);
    this._retireRawVoice(raw, t, t + 0.2, t + 0.3);
    raw.source = voice.source;
    raw.srcGain = voice.srcGain;
  }

  // ----------------------------------------------------------
  //  Phases — each one drags the whole mix darker: global
  //  pitch/tempo drop, closing lowpass, swelling reverb and an
  //  atmosphere drone underneath. All live loops stay in sync
  //  because the epoch is rebased for the new rate.
  // ----------------------------------------------------------

  setPhase(p) {
    p = Math.max(1, Math.min(4, p));
    if (!this.ctx || p === this.phase) return;
    const prev = this.phase;
    const now = this.ctx.currentTime;
    this._retime(this._rateFor(p), now);
    this.phase = p;
    this.phaseLP.frequency.setTargetAtTime(PHASE_CUTS[p - 1], now, 0.35);
    this._sfxLP.frequency.setTargetAtTime(PHASE_CUTS[p - 1], now, 0.35);
    this.wetGain.gain.setTargetAtTime(PHASE_WETS[p - 1], now, 0.35);
    this._setDrone(p);
    const o = this.original;
    if (o) {
      // authentic mode: swap to the mod's own horror recordings (and back)
      if (o.next) this._originalGrid(o);
      else this._swapClassicChannels(this._originalSet(o));
    } else if (!this.kit) {
      // synth mode: swap to the phase's re-composed variants as they land.
      // Nothing to render when only raw loops play and they keep their
      // buffers (the World's dark night without ?sound=next).
      this._keepPhaseSets(prev);
      if (p === 1) this._swapClassicChannels(this.buffers);
      else if (this.channels.size || !this._raws.size || this._variantConsumers().length) {
        this._ensurePhaseBuffers(p);
      }
    }
  }

  // The synth kit and custom kits slow down as the phases darken. The
  // exact-grid originals (?sound=next) keep native pitch and tempo — their
  // horror takes already are the mod's dark versions.
  _rateFor(p) {
    return this.original?.next ? 1 : PHASE_RATES[p - 1];
  }

  // Change the global playback rate without losing the beat.
  _retime(newRate, now) {
    if (newRate === this.rate) return;
    const t = now + 0.06;
    const oldEpoch = this.epoch, oldRate = this.rate;
    // keep musical position continuous: (t-epochOld)*rateOld == (t-epochNew)*rateNew
    if (this.epoch !== null) {
      this.epoch = t - ((t - this.epoch) * this.rate) / newRate;
    }
    // pending quantized entries get rescheduled below — skip their ramp
    const pendingSrcs = new Set(
      [...this.channels.values()].filter((c) => c.startAt && c.startAt > t).map((c) => c.source));
    for (const src of this._musicalSources) {
      if (pendingSrcs.has(src)) continue;
      src.playbackRate.cancelScheduledValues(now);
      src.playbackRate.setValueAtTime(src.playbackRate.value, now);
      src.playbackRate.linearRampToValueAtTime(newRate, t);
    }
    this.rate = newRate;
    // reschedule pending entries onto the NEW grid so they don't land off-beat
    if (oldEpoch !== null) {
      for (const ch of this.channels.values()) {
        if (!ch.startAt || ch.startAt <= t) continue;
        const buf = ch.source.buffer;
        const M = (ch.startAt - oldEpoch) * oldRate;      // intended musical position
        let newStart = this.epoch + M / newRate;
        const cycle = buf.duration / newRate;
        while (newStart < now + 0.05) newStart += cycle;
        try { ch.source.stop(); } catch { /* not started yet */ }
        this._musicalSources.delete(ch.source);
        const src = this.ctx.createBufferSource();
        src.buffer = buf; src.loop = true;
        src.playbackRate.value = newRate;
        src.connect(ch.gain);
        src.start(newStart, ch.startOffset ?? 0);
        this._musicalSources.add(src);
        src.onended = () => this._musicalSources.delete(src);
        ch.gain.gain.cancelScheduledValues(now);
        ch.gain.gain.setValueAtTime(0.0001, now);
        ch.gain.gain.setValueAtTime(0.0001, newStart);
        ch.gain.gain.linearRampToValueAtTime(ch.muted ? 0.0001 : 1, newStart + 0.04);
        ch.source = src;
        ch.startAt = newStart;
      }
    }
  }

  /** Classic ids that would audibly change with the phase's re-composition. */
  _variantConsumers() {
    const ids = [...this.channels.keys()].filter((id) => LOOPS[id]);
    // raw loops only follow the phase with ?sound=next
    if (this.soundNext) {
      for (const raw of this._raws) if (LOOPS[raw.id] && !ids.includes(raw.id)) ids.push(raw.id);
    }
    return ids;
  }

  // A classic loop starting in phase Ⅱ+ whose variant has not rendered yet
  // (the set was never needed, or dropped): render it next — the channel
  // swaps onto it the moment it lands.
  _wantVariant(id, raw = false) {
    if (this.phase === 1 || this.kit || this.original || !LOOPS[id]) return;
    if (raw && !this.soundNext) return;
    if (this.phaseBuffers[this.phase - 1]?.has(id)) return;
    this._ensurePhaseBuffers(this.phase);
  }

  /**
   * Render the re-composed classic loops for phase p. The set fills in as
   * loops land, the ones someone is listening to first, and every playing
   * loop swaps to its variant the moment it exists. Resolves to the set.
   */
  _ensurePhaseBuffers(p) {
    if (p === 1) return this.prerender();
    const i = p - 1;
    const set = this.phaseBuffers[i] ?? (this.phaseBuffers[i] = new Map());
    if (set.size) this._swapIfCurrent(p, set, set);   // whatever is already there swaps now
    let job = this._phaseJobs[i];
    if (job && job.set === set && !job.stopped) {
      this._prioritize(job);
      return job.promise;
    }
    const queue = Object.keys(LOOPS).filter((id) => !set.has(id));
    if (!queue.length) return Promise.resolve(set);
    job = { set, queue, stopped: false, promise: null };
    this._prioritize(job);
    job.promise = (async () => {
      await drain(queue, renderLanes(), async (id) => {
        if (this.phaseBuffers[i] !== set || set.has(id)) return;   // dropped, or already there
        try {
          const buf = await renderLoop(id, p);
          if (this.phaseBuffers[i] !== set) return;
          set.set(id, buf);
          this._swapIfCurrent(p, set, new Map([[id, buf]]));
        } catch (e) {
          console.warn('phase loop render failed:', id, e);   // that loop keeps its phase-Ⅰ take
        }
      });
      if (this._phaseJobs[i] === job) this._phaseJobs[i] = null;
      return set;
    })();
    this._phaseJobs[i] = job;
    return job.promise;
  }

  _swapIfCurrent(p, set, swap) {
    if (this.phase === p && this.phaseBuffers[p - 1] === set && !this.original && !this.kit) {
      this._swapClassicChannels(swap);
    }
  }

  // the ids someone is listening to go to the front of the render queue
  _prioritize(job) {
    const first = this._variantConsumers();
    for (let k = first.length - 1; k >= 0; k--) {
      const j = job.queue.indexOf(first[k]);
      if (j > 0) { job.queue.splice(j, 1); job.queue.unshift(first[k]); }
    }
  }

  // Keep phase Ⅰ, the current phase and the one just left; drop the other
  // variant sets — they re-render on demand, identically (the renders are
  // seeded). At most three mono sets (~100 MB) instead of four stereo ones.
  // Only the current phase keeps rendering; a set left half-done resumes
  // if the player comes back.
  _keepPhaseSets(prev) {
    for (let k = 1; k < 4; k++) {
      if (k !== this.phase - 1 && k !== prev - 1) this.phaseBuffers[k] = null;
      const job = this._phaseJobs[k];
      if (job && k !== this.phase - 1) { job.queue.length = 0; job.stopped = true; }
    }
  }

  // Leaving the synth session: stop spending CPU on variants nobody will
  // hear. What already rendered stays cached.
  _stopPhaseJobs() {
    for (const job of this._phaseJobs) {
      if (job) { job.queue.length = 0; job.stopped = true; }
    }
  }

  // ----------------------------------------------------------
  //  The original mod recordings — straight out of the .sb3.
  //  Default: loops get a tiny tempo-stretch onto the 100 BPM
  //  grid, or a silence-pad up to the next whole bar.
  //  ?sound=next: exact grid — native pitch and tempo, horror at
  //  its own 140 BPM, one mod period per loop with the overflow
  //  folded back on top (see gridLoop).
  // ----------------------------------------------------------

  async _readOriginalManifest() {
    const resp = await fetch('assets/sprunki/sounds/sounds.json');
    if (!resp.ok) throw new Error('sounds.json missing');
    const man = await resp.json();
    const next = this.soundNext;
    const bpm = man.bpm ?? 100;
    // the horror takes are 140 BPM recordings; the old conform laid them on the normal grid
    const horrorBpm = next ? (man.horrorBpm ?? bpm) : bpm;
    return {
      man, next, bpm, horrorBpm,
      // the mod's loop period: every sound restarts once per period
      period: ((man.loopBars ?? 2) * 240) / bpm,
      horrorPeriod: ((man.horrorLoopBars ?? 4) * 240) / horrorBpm,
      normal: new Map(), horror: new Map(), failed: new Set(),
      horrorJob: null, horrorDone: false,
      live: 'normal',              // ?sound=next: which set's grid the session runs on
      silence: null,
    };
  }

  async _ensureOriginal(onProgress = () => {}) {
    if (this._origCache && this._origCache.next !== this.soundNext) this._origCache = null;
    if (!this._origLoading) {
      this._origLoading = (async () => {
        const o = this._origCache ?? await this._readOriginalManifest();
        // the normal takes gate the kit (whatever failed last time is retried)
        await this._loadOriginalSet(o, 'normal', onProgress);
        this._origCache = o;
        this._loadOriginalHorror(o);            // background — only phase Ⅲ+ needs them
        return o;
      })();
      // a failed load is not cached: the next setOriginalKit tries again
      this._origLoading.finally(() => { this._origLoading = null; }).catch(() => {});
    }
    return this._origLoading;
  }

  async _loadOriginalSet(o, kind, onProgress = () => {}) {
    const sounds = o.man.sounds;
    const ids = Object.keys(sounds).filter((id) => sounds[id][kind] && !o[kind].has(id));
    let done = 0;
    await drain([...ids], DECODE_LANES, async (id) => {
      try {
        const buf = await this._loadOriginal(o, id, kind);
        o[kind].set(id, buf);
        o.failed.delete(`${kind}:${id}`);
        // a horror take landing while its set is live swaps straight in
        const live = o.next ? o.live === 'horror' : this.phase >= 3;
        if (kind === 'horror' && this.original === o && live) this._swapClassicChannels(new Map([[id, buf]]));
      } catch (err) {
        o.failed.add(`${kind}:${id}`);
        console.warn('original sound failed:', id, kind, err);
      }
      onProgress(++done / ids.length, id);
    });
  }

  // The horror takes only matter from phase Ⅲ on, so they load behind the
  // normal set. Resolves when this pass is through.
  _loadOriginalHorror(o) {
    if (!o.horrorJob) {
      o.horrorJob = this._loadOriginalSet(o, 'horror').then(() => {
        o.horrorDone = true;
        o.horrorJob = null;
      });
    }
    return o.horrorJob;
  }

  async _loadOriginal(o, id, kind) {
    const e = o.man.sounds[id];
    if (!o.next) return this._conformPad(await this._decode(e[kind]), o.bpm);
    const r = await fetch(e[kind]);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const info = e.info?.[kind] ?? {};
    const horror = kind === 'horror';
    const period = horror ? o.horrorPeriod : o.period;
    const bpm = horror ? o.horrorBpm : o.bpm;
    const bars = info.bars ?? Math.round((period * bpm) / 240);
    return this._conformExact(await r.arrayBuffer(), info, bpm, bars);
  }

  /** Switch the classic cast onto the original mod recordings. */
  async setOriginalKit(onProgress = () => {}) {
    let o = null;
    try { o = await this._ensureOriginal(onProgress); } catch (e) { console.warn(e); }
    if (!o || !o.normal.size) return false;
    // ?sound=next starts on the grid of the set it will play
    if (o.next && this.phase >= 3) await this._loadOriginalHorror(o);
    this.stopAll();
    this.epoch = null;
    this.kit = null;
    this._stopPhaseJobs();
    this.original = o;
    if (o.next) {
      o.live = this.phase >= 3 ? 'horror' : 'normal';
      this._retime(this._rateFor(this.phase), this.ctx.currentTime);
    }
    this.bpm = o.next && o.live === 'horror' ? o.horrorBpm : o.bpm;
    this.beatDur = 60 / this.bpm;
    return true;
  }

  // The buffers the cast should be on right now.
  _originalSet(o) {
    const set = new Map(o.normal);
    if (o.next ? o.live === 'horror' : this.phase >= 3) {
      if (o.next) for (const id of set.keys()) set.set(id, o.horror.get(id) ?? this._silence(o));
      else for (const [k, v] of o.horror) set.set(k, v);
    }
    return set;
  }

  // ?sound=next: crossing phase Ⅱ/Ⅲ moves the originals between their
  // 100 BPM and 140 BPM sets. Everyone restarts from the top on the new grid,
  // together, and beatPos follows the new tempo. The horror takes may still
  // be loading — then the switch happens the moment they are in.
  _originalGrid(o) {
    const go = () => {
      if (this.original !== o) return;
      const want = this.phase >= 3 ? 'horror' : 'normal';
      if (o.live === want) return;
      o.live = want;
      this.bpm = want === 'horror' ? o.horrorBpm : o.bpm;
      this.beatDur = 60 / this.bpm;
      if (this.channels.size) this._restartAll(this._originalSet(o));
      else this.epoch = null;
    };
    if (this.phase >= 3 && !o.horrorDone) this._loadOriginalHorror(o).then(go);
    else go();
  }

  // one silent horror period — the stand-in for a horror take that failed
  _silence(o) {
    o.silence ??= this.ctx.createBuffer(1, Math.round(o.horrorPeriod * SR), SR);
    return o.silence;
  }

  async _decode(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await this.ctx.decodeAudioData(await r.arrayBuffer());
  }

  async _conformPad(raw, bpm) {
    const barLen = (60 / bpm) * 4;
    const ch0 = raw.getChannelData(0);
    let s = 0;
    const win = Math.min(ch0.length, Math.floor(raw.sampleRate * 0.2));
    while (s < win && Math.abs(ch0[s]) < 0.01) s++;
    const startT = s / raw.sampleRate;
    const D = raw.duration - startT;
    const bars = D / barLen;
    const near = Math.max(1, Math.round(bars));
    const rate = D / (near * barLen);
    let N, useRate;
    if (rate >= 0.93 && rate <= 1.09) { N = near; useRate = rate; }       // gentle stretch
    else { N = Math.max(1, Math.ceil(bars - 0.02)); useRate = 1; }        // musical rest at the end
    const SRO = 44100;
    const off = new OfflineAudioContext(Math.min(2, raw.numberOfChannels), Math.round(N * barLen * SRO), SRO);
    const src = off.createBufferSource();
    src.buffer = raw;
    src.playbackRate.value = useRate;
    src.connect(off.destination);
    src.start(0, startT);
    return await off.startRendering();
  }

  // ?sound=next: the recordings already sit on their grid from sample 0
  // (onsets measured on the masters), so there is nothing to trim or
  // stretch. Decode at the file's own rate (no resampling), drop the
  // encoder priming if the browser kept it, copy exact whole bars.
  async _conformExact(ab, info, bpm, bars) {
    const raw = await this._decodeAt(ab, info.sr);
    return gridLoop(this.ctx, raw, primingSkip(raw, info), Math.round(bars * (240 / bpm) * raw.sampleRate));
  }

  // Decode at a given rate (default: the context's) with a throwaway
  // offline context, so a file decoded at its own rate is never resampled.
  async _decodeAt(ab, sr = this.ctx.sampleRate) {
    let dec = this._decoders.get(sr);
    if (!dec) this._decoders.set(sr, dec = new OfflineAudioContext(1, 1, sr));
    return dec.decodeAudioData(ab);
  }

  /** Crossfade every playing classic channel onto a new buffer set, keeping sync & mute state. */
  _swapClassicChannels(set) {
    const ctx = this.ctx;
    for (const [id, ch] of this.channels) {
      const buf = set.get(id);
      if (!buf) continue;                       // kit loops etc. keep playing untouched
      if (ch.source.buffer === buf) continue;   // already on this variant
      const t = ctx.currentTime + 0.03;
      const dur = buf.duration;
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      src.playbackRate.value = this.rate;
      const g = ctx.createGain();
      const pending = ch.startAt && ch.startAt > t;   // hasn't entered yet — keep its clean entry
      if (pending) {
        g.gain.setValueAtTime(0.0001, ch.startAt);
        g.gain.linearRampToValueAtTime(ch.muted ? 0.0001 : 1, ch.startAt + 0.04);
        src.connect(g); g.connect(ch.analyser ?? this.sum);
        src.start(ch.startAt, (ch.startOffset ?? 0) % dur);
      } else {
        const offset = (((t - this.epoch) * this.rate) % dur + dur) % dur;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(ch.muted ? 0.0001 : 1, t + 0.2);
        src.connect(g); g.connect(ch.analyser ?? this.sum);
        src.start(t, offset);
      }
      this._musicalSources.add(src);
      src.onended = () => this._musicalSources.delete(src);
      // fade the old voice out and detach its gain
      const oldGain = ch.gain, oldSrc = ch.source;
      const v = Math.max(0.0001, oldGain.gain.value);
      oldGain.gain.cancelScheduledValues(t);
      oldGain.gain.setValueAtTime(v, t);
      oldGain.gain.linearRampToValueAtTime(0.0001, t + 0.2);
      oldSrc.stop(t + 0.3);
      oldSrc.onended = () => {
        this._musicalSources.delete(oldSrc);
        try { oldGain.disconnect(); } catch { /* */ }
      };
      ch.source = src;
      ch.gain = g;
    }
    // raw loops follow too with ?sound=next: the World's dark night
    // re-composes, and the SPRUNK lead stops clashing with darker chords
    if (this.soundNext) for (const raw of this._raws) this._swapRaw(raw, set.get(raw.id));
  }

  _setDrone(p) {
    if (this._drone) { this._drone.stop(); this._drone = null; }
    this._droneToken = (this._droneToken ?? 0) + 1;
    const token = this._droneToken;
    if (p <= 1) return;
    const levels = [0, 0.05, 0.085, 0.11];
    (async () => {
      let buf = this._droneBufs.get(p);
      if (!buf) {
        buf = await this._makeDrone(p);
        this._droneBufs.set(p, buf);
      }
      if (this.phase !== p || token !== this._droneToken) return;   // superseded while rendering
      const ctx = this.ctx;
      const source = ctx.createBufferSource();
      source.buffer = buf; source.loop = true;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.linearRampToValueAtTime(levels[p - 1], ctx.currentTime + 1.2);
      source.connect(g); g.connect(this.sum);
      source.start();
      this._drone = {
        buffer: buf,
        level: levels[p - 1],
        stop: () => {
          const n = ctx.currentTime;
          g.gain.cancelScheduledValues(n);
          g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), n);
          g.gain.linearRampToValueAtTime(0.0001, n + 0.6);
          source.stop(n + 0.7);
          source.onended = () => { try { g.disconnect(); } catch { /* */ } };
        },
      };
    })();
  }

  async _makeDrone(p) {
    const SRO = 44100, DUR = 8;
    const off = new OfflineAudioContext(1, DUR * SRO, SRO);   // mono, like the loops
    off._rand = mulberry32(seedOf(`drone:${p}`));
    off._noise = makeNoiseBuffer(off, 2);
    const out = off.createGain(); out.gain.value = 1; out.connect(off.destination);
    if (p === 2) {
      // cold wind
      const s = off.createBufferSource(); s.buffer = off._noise; s.loop = true;
      const f = off.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 380; f.Q.value = 0.8;
      const g = off.createGain(); g.gain.value = 0.6;
      const lfo = off.createOscillator(); lfo.frequency.value = 0.21;
      const lfoG = off.createGain(); lfoG.gain.value = 0.28;
      lfo.connect(lfoG); lfoG.connect(g.gain);
      s.connect(f); f.connect(g); g.connect(out);
      s.start(0); lfo.start(0);
    } else if (p === 3) {
      // beating low drone
      for (const [fq, gv] of [[55, 0.3], [55.8, 0.3], [82.41, 0.16]]) {
        const o = off.createOscillator(); o.type = 'sawtooth'; o.frequency.value = fq;
        const f = off.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 240;
        const g = off.createGain(); g.gain.value = gv;
        o.connect(f); f.connect(g); g.connect(out);
        o.start(0);
      }
      const s = off.createBufferSource(); s.buffer = off._noise; s.loop = true;
      const f = off.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 110;
      const g = off.createGain(); g.gain.value = 0.5;
      s.connect(f); f.connect(g); g.connect(out);
      s.start(0);
    } else {
      // the void: sub drone + whispers + a slow heartbeat
      const o = off.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 41.2;
      const of2 = off.createBiquadFilter(); of2.type = 'lowpass'; of2.frequency.value = 160;
      const og = off.createGain(); og.gain.value = 0.4;
      o.connect(of2); of2.connect(og); og.connect(out);
      o.start(0);
      const s = off.createBufferSource(); s.buffer = off._noise; s.loop = true;
      const bp = off.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 7; bp.frequency.value = 1200;
      const lfo = off.createOscillator(); lfo.frequency.value = 0.17;
      const lfoG = off.createGain(); lfoG.gain.value = 700;
      lfo.connect(lfoG); lfoG.connect(bp.frequency);
      const wg = off.createGain(); wg.gain.value = 0.16;
      s.connect(bp); bp.connect(wg); wg.connect(out);
      s.start(0); lfo.start(0);
      for (let i = 0; i < DUR; i++) {            // heartbeat every second → loops cleanly
        for (const dt of [0, 0.18]) {
          const hb = off.createOscillator(); hb.type = 'sine'; hb.frequency.value = 48;
          const hg = off.createGain();
          env(hg.gain, i + dt, 0.005, dt === 0 ? 0.5 : 0.3, 0.14);
          hb.connect(hg); hg.connect(out);
          hb.start(i + dt); hb.stop(i + dt + 0.25);
        }
      }
    }
    return await off.startRendering();
  }

  // ----------------------------------------------------------
  //  Custom loop kits — user audio files conformed to the grid.
  //  Each file is silence-trimmed, snapped to the nearest whole
  //  number of bars at the kit BPM (micro tempo-stretch), and
  //  resampled offline into a perfectly loopable buffer.
  //  ?sound=next: no trim, no stretch — the same bar count, laid
  //  onto the grid at the take's own pitch and tempo.
  //  A kit marked "exact": true (the public assets/kits ones) is cut
  //  on the grid already and always plays sample for sample (_exactLoop).
  // ----------------------------------------------------------

  /**
   * Activate a kit (or null → back to the classic synth kit).
   * @returns entries [{ id, name, cat }] that survived conforming.
   */
  async setKit(def, onProgress = () => {}) {
    this.stopAll();
    this.epoch = null;
    const wasExact = this.original?.next;
    this.original = null;
    // the exact-grid originals ran at rate 1 — back to the phase's rate
    if (wasExact && this.ctx) this._retime(this._rateFor(this.phase), this.ctx.currentTime);
    if (!def) {
      this.kit = null;
      this.bpm = BPM;
      this.beatDur = BEAT;
      return [];
    }
    this._stopPhaseJobs();
    // an exact kit sounds the same either way; the conformed ones differ under ?sound=next
    const key = this.soundNext && !def.exact ? `${def.id}:next` : def.id;
    let cached = this._kitCache.get(key);
    if (!cached) {
      const loops = new Map();
      const entries = [];
      for (let i = 0; i < def.loops.length; i++) {
        const L = def.loops[i];
        const id = `kit:${def.id}:${i}`;
        try {
          const resp = await fetch(L.file);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const buf = def.exact
            ? await this._exactLoop(await resp.arrayBuffer(), L, def.bpm)
            : await this._conform(await this.ctx.decodeAudioData(await resp.arrayBuffer()), def.bpm, L.cat);
          if (buf) {
            loops.set(id, buf);
            entries.push({ id, name: L.name, cat: L.cat });
          } else {
            console.warn(`kit loop skipped (no bar fit): ${L.file}`);
          }
        } catch (e) {
          console.warn(`kit loop failed: ${L.file}`, e);
        }
        onProgress((i + 1) / def.loops.length, L.name);
      }
      cached = { loops, entries };
      this._kitCache.set(key, cached);
    }
    this.kit = { id: def.id, loops: cached.loops };
    this.bpm = def.bpm;
    this.beatDur = 60 / def.bpm;
    return cached.entries;
  }

  // An "exact" kit loop: whole bars at the kit BPM from its first sample,
  // with the seam made in the file (the tail that crosses the end is already
  // folded onto the top). The MP3 carries `info.pre` samples of the loop's own
  // tail in front and as many of its head behind, so the encoder never sees
  // the cut and the seam gets no codec edge. Decode at the file's own rate,
  // skip that context (plus the priming if the browser kept it), copy the
  // bars: no trim, no stretch, no fold.
  async _exactLoop(ab, L, bpm) {
    const info = L.info ?? {};
    const raw = await this._decodeAt(ab, info.sr);
    const skip = (info.pre ?? 0) + primingSkip(raw, info);
    const barN = (240 / bpm) * raw.sampleRate;
    const n = Math.round((L.bars ?? Math.max(1, Math.round((raw.length - 2 * skip) / barN))) * barN);
    const out = this.ctx.createBuffer(raw.numberOfChannels, n, raw.sampleRate);
    for (let c = 0; c < raw.numberOfChannels; c++) {
      out.copyToChannel(raw.getChannelData(c).subarray(skip, skip + n), c);
    }
    return out;
  }

  async _conform(raw, bpm, cat = 'beat') {
    const barLen = (60 / bpm) * 4;
    // skip leading silence (mp3 encoder padding etc.)
    const ch0 = raw.getChannelData(0);
    let s = 0;
    const win = Math.min(ch0.length, Math.floor(raw.sampleRate * 0.25));
    while (s < win && Math.abs(ch0[s]) < 0.02) s++;
    const startT = s / raw.sampleRate;
    const D = raw.duration - startT;
    if (D < 0.4) return null;
    // find the whole-bar interpretation needing the least tempo-stretch
    const best = fitBars(D, barLen, cat);
    if (!best) return null;
    // ?sound=next: the same bar count (so the same loops survive), laid from
    // sample 0 at rate 1 — no threshold trim, no stretch
    if (this.soundNext) return gridLoop(this.ctx, raw, 0, Math.round(best.N * barLen * raw.sampleRate));
    const SRO = 44100;
    const off = new OfflineAudioContext(
      Math.min(2, raw.numberOfChannels), Math.round(best.N * barLen * SRO), SRO);
    const src = off.createBufferSource();
    src.buffer = raw;
    src.playbackRate.value = best.rate;
    src.loop = true;
    src.loopStart = startT;
    src.loopEnd = raw.duration;
    src.connect(off.destination);
    src.start(0, startT);
    return await off.startRendering();
  }

  // ----------------------------------------------------------
  //  One-shot sound effects (realtime synthesis)
  // ----------------------------------------------------------

  sfx(name, { gain = 1 } = {}) {
    const ctx = this.ctx;
    // a suspended context (pause menu, hidden tab) would queue these up and
    // fire them all at once on resume
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const last = this._sfxLast.get(name);
    if (last !== undefined && now - last < (SFX_GAP[name] ?? SFX_GAP_DEFAULT)) return;
    if (this._sfxLive >= SFX_VOICES) return;
    this._sfxLast.set(name, now);
    this._sfxLive++;
    let voices = 0;
    const ended = () => { if (--voices === 0) this._sfxLive--; };
    const t = now + 0.01;
    // their own bus (see _routeSfx): not in the visuals' analyser
    const out = this.sfxBus;
    if (!this._noiseRT) this._noiseRT = makeNoiseBuffer(ctx, 2);
    const noise = (dur, filterType, freq, q, peak, decay, freqEnd) => {
      voices++;
      const s = ctx.createBufferSource(); s.buffer = this._noiseRT; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = filterType; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
      if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
      const g = ctx.createGain();
      env(g.gain, t, 0.004, peak * gain, decay);
      s.connect(f); f.connect(g); g.connect(out);
      s.start(t, Math.random()); s.stop(t + dur + 0.1);
      s.onended = () => { try { g.disconnect(); f.disconnect(); } catch { /* */ } ended(); };
    };
    const tone = (type, f0, f1, dur, peak, delay = 0) => {
      voices++;
      const o = ctx.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(f0, t + delay);
      if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + delay + dur);
      const g = ctx.createGain();
      env(g.gain, t + delay, 0.005, peak * gain, dur);
      o.connect(g); g.connect(out);
      o.start(t + delay); o.stop(t + delay + dur + 0.1);
      o.onended = () => { try { g.disconnect(); } catch { /* */ } ended(); };
    };

    switch (name) {
      case 'zap':       // lightning strike
        noise(0.4, 'highpass', 2000, 1, 0.7, 0.3);
        tone('sawtooth', 3200, 90, 0.35, 0.5);
        noise(1.6, 'lowpass', 300, 1, 0.6, 1.4, 60);
        break;
      case 'meteor':    // whistle + slam
        tone('sine', 1800, 220, 1.1, 0.25);
        noise(1.1, 'bandpass', 2600, 2, 0.2, 1.0, 500);
        break;
      case 'boomhit':   // explosion
        tone('sine', 160, 32, 0.8, 0.9);
        noise(1.8, 'lowpass', 900, 0.8, 0.8, 1.6, 80);
        break;
      case 'plague':
        tone('sawtooth', 110, 55, 2.2, 0.22);
        tone('sawtooth', 116.3, 58, 2.2, 0.22);   // beating dissonance
        noise(2.2, 'bandpass', 400, 4, 0.15, 2.0, 150);
        break;
      case 'bless': {   // rising sparkle arpeggio
        const notes = [880, 1108.7, 1318.5, 1760, 2217.5];
        notes.forEach((f, i) => tone('sine', f, f, 0.5, 0.22, i * 0.07));
        noise(0.9, 'highpass', 6000, 1, 0.12, 0.8);
        break;
      }
      case 'pickup':
        tone('square', 660, 1320, 0.12, 0.18);
        tone('square', 990, 1980, 0.12, 0.12, 0.07);
        break;
      case 'talk':
        tone('triangle', 340, 420, 0.06, 0.16);
        break;
      case 'win': {
        const seq = [523.25, 659.25, 783.99, 1046.5];
        seq.forEach((f, i) => tone('triangle', f, f, 0.3, 0.28, i * 0.12));
        break;
      }
      case 'lose':
        tone('sawtooth', 300, 150, 0.7, 0.2);
        tone('sawtooth', 302, 148, 0.7, 0.2, 0.02);
        break;
      case 'pop':       // spawn
        tone('sine', 300, 720, 0.14, 0.3);
        break;
      case 'bubble':
        tone('sine', 300 + Math.random() * 500, 900 + Math.random() * 600, 0.15, 0.08);
        break;
      case 'click':
        tone('triangle', 900, 700, 0.05, 0.12);
        break;
      case 'thunder':
        noise(2.6, 'lowpass', 260, 1, 0.5, 2.4, 50);
        break;
      case 'phasedown':  // descent into a darker phase
        tone('sawtooth', 340, 46, 1.1, 0.28);
        tone('sawtooth', 344, 48, 1.1, 0.28, 0.02);
        noise(1.8, 'lowpass', 700, 1, 0.4, 1.6, 70);
        break;
      case 'phaseup': {  // climbing back toward the light
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone('triangle', f, f, 0.35, 0.2, i * 0.06));
        noise(0.8, 'highpass', 5200, 1, 0.1, 0.7);
        break;
      }
    }
    if (voices === 0) this._sfxLive--;       // unknown name — nothing started
  }

  /** Spectrum energy for visuals: { bass, mid, high, level } in 0..1 */
  getEnergy() {
    if (!this.analyser) return { bass: 0, mid: 0, high: 0, level: 0 };
    this.analyser.getByteFrequencyData(this._freq);
    const f = this._freq;
    const avg = (a, b) => {
      let s = 0;
      for (let i = a; i < b; i++) s += f[i];
      return s / ((b - a) * 255);
    };
    const bass = avg(1, 9);       // ~43–390 Hz
    const mid = avg(10, 48);      // ~430–2070 Hz
    const high = avg(60, 220);    // ~2.6–9.5 kHz
    return { bass, mid, high, level: bass * 0.5 + mid * 0.35 + high * 0.15 };
  }

  /** Raw spectrum bins (Uint8Array) — for the EQ wall. */
  getSpectrum() {
    if (!this.analyser) return null;
    this.analyser.getByteFrequencyData(this._freq);
    return this._freq;
  }

  /** Instantaneous level (0..1) of one character's own loop — for face sync. */
  getChannelLevel(id) {
    const ch = this.channels.get(id);
    if (!ch?.analyser) return 0;
    ch.analyser.getByteTimeDomainData(ch.levelBuf);
    let peak = 0;
    for (let i = 0; i < ch.levelBuf.length; i += 2) {
      const v = Math.abs(ch.levelBuf[i] - 128);
      if (v > peak) peak = v;
    }
    return Math.min(1, peak / 48);   // generous norm so quiet sustained voices still sing
  }

  // ----------------------------------------------------------
  //  SAVE MIX
  // ----------------------------------------------------------

  /**
   * Render the live mix offline: every unmuted channel, the raw loops (the
   * SPRUNK lead) and the phase drone, through the same phase filter, reverb
   * and compressor as the speakers. `loops` times the longest loop from the
   * top of the phrase, then the reverb rings out. Resolves to a 16-bit
   * stereo WAV Blob, or null when nothing is playing.
   */
  async bounce({ loops = 2 } = {}) {
    if (!this.ctx) return null;
    const voices = [];
    for (const ch of this.channels.values()) {
      if (!ch.muted) voices.push({ buffer: ch.source.buffer, level: 1, rate: this.rate });
    }
    for (const raw of this._raws) {
      voices.push({ buffer: raw.source.buffer, level: raw.gain.gain.value, rate: this.rate });
    }
    if (!voices.length) return null;
    const n = Math.max(1, Math.round(loops));
    const len = n * Math.max(...voices.map((v) => v.buffer.duration / v.rate));
    if (this._drone) voices.push({ buffer: this._drone.buffer, level: this._drone.level, rate: 1 });
    const sr = this.ctx.sampleRate;                 // the reverb's impulse lives at this rate
    const off = new OfflineAudioContext(2, Math.ceil((len + 2.5) * sr), sr);
    const sum = off.createGain();
    const lp = off.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.4; lp.frequency.value = this.phaseLP.frequency.value;
    const reverb = off.createConvolver(); reverb.buffer = this.reverb.buffer;
    const wet = off.createGain(); wet.gain.value = this.wetGain.gain.value;
    const master = off.createGain(); master.gain.value = 0.9;
    const comp = makeCompressor(off);
    sum.connect(lp); lp.connect(master);
    lp.connect(reverb); reverb.connect(wet); wet.connect(master);
    master.connect(comp); comp.connect(off.destination);
    const fade = 0.03;                              // the loops stop on the last beat without a click
    for (const v of voices) {
      const s = off.createBufferSource();
      s.buffer = v.buffer; s.loop = true; s.playbackRate.value = v.rate;
      const g = off.createGain();
      g.gain.setValueAtTime(v.level, 0);
      g.gain.setValueAtTime(v.level, len - fade);
      g.gain.linearRampToValueAtTime(0, len);
      s.connect(g); g.connect(sum);
      s.start(0); s.stop(len);
    }
    const out = await off.startRendering();
    return encodeWav([out.getChannelData(0), out.getChannelData(1)], sr);
  }
}
