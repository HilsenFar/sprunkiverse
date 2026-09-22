// ============================================================
//  Sanity check for assets/sprunki/sprites.json.
//    node tools/check-sprites.mjs
//
//  Every costume key must be one sprites3d.js knows, every file
//  must exist, and no horror frame may sit in an everyday slot.
//  That last one happened once: the Scratch export's "idle2"
//  costume was the horror idle, so gore flashed through the
//  happy phases for months. In this set every horror frame is
//  painted with SVG gradients and no everyday frame is, which
//  makes a cheap and reliable tell.
// ============================================================
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVERYDAY = ['idle', 'anim', 'anim2'];
const HORROR = ['horrorIdle', 'horror', 'horror2'];
const KNOWN = new Set([...EVERYDAY, ...HORROR]);

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/sprunki/sprites.json'), 'utf8'));
const errors = [], notes = [];
const cache = new Map();
const read = (file) => {
  if (!cache.has(file)) {
    const full = path.join(ROOT, file);
    cache.set(file, fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null);
  }
  return cache.get(file);
};

for (const [id, files] of Object.entries(manifest)) {
  if (!files || typeof files !== 'object') { errors.push(`${id}: not a costume map`); continue; }
  if (typeof files.idle !== 'string') errors.push(`${id}: no idle costume (it anchors every other frame)`);
  for (const [key, file] of Object.entries(files)) {
    if (!KNOWN.has(key)) errors.push(`${id}.${key}: unknown key (known: ${[...KNOWN].join(', ')})`);
    if (file === null) continue;
    if (typeof file !== 'string') { errors.push(`${id}.${key}: not a path`); continue; }
    const svg = read(file);
    if (svg === null) { errors.push(`${id}.${key}: missing file ${file}`); continue; }
    const grads = (svg.match(/="url\(#/g) ?? []).length;
    if (EVERYDAY.includes(key) && grads) {
      errors.push(`${id}.${key}: ${file} is painted with ${grads} gradients: that is horror art in an everyday slot`);
    }
    const images = (svg.match(/<image\b/g) ?? []).length, texts = (svg.match(/<text\b/g) ?? []).length;
    if (images || texts) notes.push(`${id}.${key}: ${images} bitmap(s), ${texts} text(s), drawn as cards`);
  }
  const horror = HORROR.filter((k) => typeof files[k] === 'string');
  if (!horror.length) notes.push(`${id}: no horror frames (stays in its own look at phase III)`);
}

for (const n of notes) console.log('  ' + n);
if (errors.length) {
  for (const e of errors) console.error('✗ ' + e);
  process.exit(1);
}
console.log(`✓ sprites.json: ${Object.keys(manifest).length} characters, ${cache.size} costume files checked`);
