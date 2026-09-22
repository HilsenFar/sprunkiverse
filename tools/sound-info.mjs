// ============================================================
//  tools/sound-info.mjs — measure the original Sprunki recordings
//
//  node tools/sound-info.mjs           print the table only
//  node tools/sound-info.mjs --write   also store the numbers in sounds.json
//
//  For every mp3 in assets/sprunki/sounds/sounds.json this asks ffprobe
//  for the exact PCM length (frames), sample rate, channel count and the
//  encoder delay (the silent priming samples LAME/ffmpeg put in front).
//  audio.js needs them for the exact-grid loops behind ?sound=next: a
//  browser that honours the gapless header already drops the delay,
//  one that does not is recognised by its longer decode and gets the
//  delay skipped by hand. Nothing here is guessed from the waveform.
//
//  The table also shows how each recording sits on the loop grid: the
//  mod (Scratch) restarts every sound once per period (4.8 s = 2 bars at
//  100 BPM, ~6.85 s = 4 bars at 140 BPM in horror) and lets the previous
//  take ring on, so audio.js folds one overflow period back onto the top
//  and cuts whatever rings past two periods.
//
//  Needs ffprobe on PATH. Only metadata fields are written; entries and
//  file paths are never touched.
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = path.join(ROOT, 'assets/sprunki/sounds/sounds.json');
const write = process.argv.includes('--write');

const text = fs.readFileSync(MANIFEST, 'utf8');
const man = JSON.parse(text);
const bpm = man.bpm ?? 100;
const horrorBpm = man.horrorBpm ?? 140;
const loopBars = man.loopBars ?? 2;
const horrorLoopBars = man.horrorLoopBars ?? 4;

function probe(file) {
  const out = execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=sample_rate,channels,duration_ts,time_base,start_time',
    '-of', 'json', file,
  ], { encoding: 'utf8' });
  const s = JSON.parse(out).streams[0];
  const sr = +s.sample_rate;
  const [num, den] = s.time_base.split('/').map(Number);
  // duration_ts counts in time_base units and already excludes the priming
  // and the end padding, so it converts to the exact PCM frame count
  const frames = Math.round((+s.duration_ts * num * sr) / den);
  const delay = Math.round((+s.start_time || 0) * sr);
  return { sr, ch: +s.channels, frames, delay };
}

const rows = [];
for (const [id, e] of Object.entries(man.sounds)) {
  const info = e.info ?? {};
  for (const kind of ['normal', 'horror']) {
    if (!e[kind]) continue;
    const file = path.join(ROOT, e[kind]);
    const m = { ...probe(file) };
    const keep = info[kind]?.bars;               // a hand-set override survives re-measuring
    if (keep) m.bars = keep;
    info[kind] = m;
    const b = kind === 'horror' ? horrorBpm : bpm;
    const bars = m.bars ?? (kind === 'horror' ? horrorLoopBars : loopBars);
    const loopSec = (bars * 240) / b;
    const sec = m.frames / m.sr;
    rows.push({
      id, kind, sr: m.sr, ch: m.ch, sec: +sec.toFixed(3), delay: m.delay,
      barsAtBpm: +(sec / (240 / b)).toFixed(2), loopBars: bars, loopSec: +loopSec.toFixed(3),
      foldSec: +Math.max(0, Math.min(loopSec, sec - loopSec)).toFixed(3),
      cutSec: +Math.max(0, sec - 2 * loopSec).toFixed(3),
    });
  }
  e.info = info;
}
console.table(rows);

if (write) {
  const out = { bpm, horrorBpm, loopBars, horrorLoopBars, ...man };
  out.horrorBpm = horrorBpm; out.loopBars = loopBars; out.horrorLoopBars = horrorLoopBars;
  // keep the file's own line endings and (missing) final newline
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const tail = /\r?\n$/.test(text) ? eol : '';
  fs.writeFileSync(MANIFEST, JSON.stringify(out, null, 1).replace(/\n/g, eol) + tail);
  console.log(`wrote ${path.relative(ROOT, MANIFEST)}`);
}
