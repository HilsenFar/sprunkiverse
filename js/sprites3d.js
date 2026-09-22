// ============================================================
//  Original Sprunki sprites → 3D.
//  Loads the actual 2D vector costumes (Scratch, CC BY-SA 2.0,
//  characters by NyankoBfLol) and extrudes their exact shapes
//  into layered papercraft-style 3D meshes. Costume pairs give
//  the authentic Scratch flip-book animation; the horror set
//  (horrorIdle / horror / horror2) is swapped in at phase Ⅲ+.
//
//  Every costume is baked into at most three merged meshes —
//  opaque fills, flat strokes, and the few translucent or
//  radial-gradient fills — with the SVG paint (gradients too)
//  in vertex colours. A cutout costs 2-4 draw calls instead of
//  ~45, and a tint is a uniform write, not 100 material edits.
// ============================================================
import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { clamp, lerp, IS_TOUCH } from './core/utils.js';
import { disposeRig } from './characters.js';

// one disposal helper for both rig kinds (see characters.js)
export { disposeRig };

const svgLoader = new SVGLoader();
// the idle costume's full drawing (incl. the invisible Scratch touch rect)
// lands at this height — the old procedural figures stood around 1.8
const TARGET_H = 2.3;
const DEPTH_K = 0.14;       // extrusion depth, as a fraction of the idle drawing's height
const EDGE_SHADE = 0.78;    // side walls a shade darker than the faces, so the cut edge reads
// Overlapping layers step forward in z so their caps never z-fight. The
// total relief is bounded (Vineria alone stacks 130+ paths, which used to
// float her face 1.85 units off her body), but a step never drops below
// STEP_MIN so the caps stay separable in a 24-bit depth buffer.
const RELIEF_K = 0.07;
const STEP_MAX = 0.006, STEP_MIN = 0.0015;

// sprites.json costume keys. idle / anim / anim2 are the everyday frames;
// the horror set only exists from phase Ⅲ on and is built on first use.
const NORMAL_KEYS = ['idle', 'anim', 'anim2'];
const HORROR_KEYS = ['horrorIdle', 'horror', 'horror2'];
const KNOWN_KEYS = new Set([...NORMAL_KEYS, ...HORROR_KEYS]);

let manifest = null;
export async function loadSpriteManifest() {
  if (manifest !== null) return manifest;
  try {
    const r = await fetch('assets/sprunki/sprites.json');
    manifest = r.ok ? await r.json() : {};
  } catch {
    manifest = {};
  }
  // the first mode that needs cutouts also warms the rest of the cast in
  // idle time, so a later Studio drop or villager spawn finds them built
  prewarmSprites(manifest);
  return manifest;
}

// ---------------- quality ----------------

// Clearcoat is the heaviest standard-lit shader; paper cutouts barely need
// it, so the MEDIUM tier (and every phone by default) uses plain Standard.
let quality = IS_TOUCH ? 'medium' : 'high';
const liveRigs = new Set();          // WeakRefs, so a quality change reaches rigs on stage
const canTrack = typeof WeakRef === 'function';

/** Follow the engine's quality tier: setSpriteQuality(engine.tier) or a tier name. */
export function setSpriteQuality(tier) {
  const name = typeof tier === 'string' ? tier : tier?.name;
  if (!name || name === quality) return;
  const hadCoat = quality !== 'medium';
  quality = name;
  if ((quality !== 'medium') === hadCoat) return;
  for (const ref of liveRigs) {
    const rig = ref.deref();
    if (!rig || rig._disposed) liveRigs.delete(ref);
    else rig._rebuildMats();
  }
}

// ---------------- paint ----------------

const _col = new THREE.Color();
const _rgb = { r: 0, g: 0, b: 0 };

/** sRGB components (0..1) of a CSS colour, or null for none / url() / junk. */
function srgbOf(v) {
  if (!v || v === 'none' || v === 'transparent' || v === 'currentColor' || v.startsWith('url(')) return null;
  try {
    _col.r = NaN;                  // setStyle leaves an unknown colour untouched
    _col.setStyle(v, THREE.SRGBColorSpace);
    if (Number.isNaN(_col.r)) return null;
    _col.getRGB(_rgb, THREE.SRGBColorSpace);
    return [_rgb.r, _rgb.g, _rgb.b];
  } catch { return null; }
}

const toByte = (v) => Math.round(clamp(v, 0, 1) * 255);
const hexOf = (c) => '#' + c.slice(0, 3).map((v) => toByte(v).toString(16).padStart(2, '0')).join('');

// The colour buffers hold sRGB bytes (the SVG's own 8-bit values, exact in
// the darks, interpolated in sRGB like the SVG does); the shaders decode.
// Side walls get EDGE_SHADE applied in linear light, precomputed per byte.
const SHADE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  const lin = (c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4)) * EDGE_SHADE;
  SHADE[i] = toByte(lin < 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055);
}

function readAttrs(src) {
  const out = {};
  for (const [, k, v] of src.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) out[k] = v;
  return out;
}
function readStyle(src) {
  const out = {};
  for (const part of (src ?? '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * <linearGradient>/<radialGradient> defs → id → { type, stops, ...geometry }.
 * SVGLoader implements neither, so without this every url() fill fell back
 * to flat grey: 54-96% of each horror costume lost its palette.
 */
function parseGradients(text) {
  const out = new Map();
  const re = /<(linear|radial)Gradient\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1Gradient>)/g;
  for (const [, type, head, body] of text.matchAll(re)) {
    const a = readAttrs(head);
    if (!a.id) continue;
    const stops = [];
    for (const [, s] of (body ?? '').matchAll(/<stop\b([^>]*?)\/?>/g)) {
      const sa = readAttrs(s);
      const st = readStyle(sa.style);
      const off = sa.offset ?? '0';
      let o = off.endsWith('%') ? parseFloat(off) / 100 : parseFloat(off);
      if (Number.isNaN(o)) o = 0;
      const op = parseFloat(st['stop-opacity'] ?? sa['stop-opacity'] ?? '1');
      stops.push({
        o: clamp(o, stops.length ? stops[stops.length - 1].o : 0, 1),   // offsets never go back
        c: srgbOf(st['stop-color'] ?? sa['stop-color'] ?? '#000000') ?? [0, 0, 0],
        a: Number.isNaN(op) ? 1 : clamp(op, 0, 1),
      });
    }
    if (!stops.length) continue;
    const num = (k, d) => { const v = parseFloat(a[k]); return Number.isNaN(v) ? d : v; };
    // only user-space gradients without their own transform map straight onto
    // path coordinates (all 737 in the set); anything else paints its mid colour
    const g = { type, stops, user: a.gradientUnits === 'userSpaceOnUse' && !a.gradientTransform };
    if (type === 'linear') Object.assign(g, { x1: num('x1', 0), y1: num('y1', 0), x2: num('x2', 1), y2: num('y2', 0) });
    else Object.assign(g, { cx: num('cx', 0.5), cy: num('cy', 0.5), r: num('r', 0.5) });
    out.set(a.id, g);
  }
  return out;
}

/** Colour + alpha of a stop list at t (0..1), sRGB, into out[4]. */
function sampleStops(stops, t, out) {
  let i = 0;
  while (i < stops.length - 1 && stops[i + 1].o < t) i++;
  const a = stops[i], b = stops[Math.min(i + 1, stops.length - 1)];
  const f = b.o > a.o ? clamp((t - a.o) / (b.o - a.o), 0, 1) : (t >= b.o ? 1 : 0);
  for (let k = 0; k < 3; k++) out[k] = a.c[k] + (b.c[k] - a.c[k]) * f;
  out[3] = a.a + (b.a - a.a) * f;
  return out;
}

// ---------------- SVG transforms ----------------
// 2D affine as [a, b, c, d, e, f] (SVG matrix order).

const IDENTITY = [1, 0, 0, 1, 0, 0];
const mul = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];
const apply = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
function invert(M) {
  const det = M[0] * M[3] - M[1] * M[2] || 1e-12;
  return [M[3] / det, -M[1] / det, -M[2] / det, M[0] / det,
    (M[2] * M[5] - M[3] * M[4]) / det, (M[1] * M[4] - M[0] * M[5]) / det];
}

function parseTransform(str) {
  let m = IDENTITY;
  if (!str) return m;
  for (const [, fn, args] of str.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const v = args.split(/[\s,]+/).filter(Boolean).map(Number);
    let t = null;
    if (fn === 'translate') t = [1, 0, 0, 1, v[0] || 0, v[1] || 0];
    else if (fn === 'scale') t = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else if (fn === 'matrix' && v.length === 6) t = v;
    else if (fn === 'rotate') {
      const r = (v[0] || 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
      t = [c, s, -s, c, 0, 0];
      if (v.length === 3) t = mul(mul([1, 0, 0, 1, v[1], v[2]], t), [1, 0, 0, 1, -v[1], -v[2]]);
    }
    if (t) m = mul(m, t);
  }
  return m;
}

/** Current transform matrix of an element: its ancestors' transforms, then its own. */
function ctmOf(node) {
  const chain = [];
  for (let n = node; n && n.nodeType === 1; n = n.parentNode) chain.push(n);
  let m = IDENTITY;
  for (let i = chain.length - 1; i >= 0; i--) {
    const t = chain[i].getAttribute('transform');
    if (t) m = mul(m, parseTransform(t));
  }
  return m;
}

/** Offset of the outermost <g translate(…)>: Scratch's crop of the stage. */
function stageOffset(svg) {
  for (let n = svg.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1 || n.nodeName !== 'g') continue;    // horror files open with <defs>
    const m = parseTransform(n.getAttribute('transform'));
    return [m[4], m[5]];
  }
  return [0, 0];
}

const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line']);
const SKIP_TAGS = new Set(['defs', 'clipPath', 'mask', 'symbol', 'pattern', 'marker', 'style', 'title', 'desc', 'metadata']);

/** Shapes, bitmaps and text in paint order. */
function paintOrder(svg) {
  const out = [];
  const walk = (n) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1 || SKIP_TAGS.has(c.nodeName)) continue;
      if (SHAPE_TAGS.has(c.nodeName) || c.nodeName === 'image' || c.nodeName === 'text') out.push(c);
      if (c.nodeName !== 'text') walk(c);
    }
  };
  walk(svg);
  return out;
}

/** Fill/stroke paint of an element: flat sRGB, or a gradient in its user space. */
function paintOf(node, attr, value, grads) {
  // the nearest element that sets this property decides (it may be an inherited <g>)
  for (let n = node; n && n.nodeType === 1; n = n.parentNode) {
    if (!n.hasAttribute(attr)) continue;
    const g = grads.get(n.getAttribute(`data-${attr}-grad`));
    if (g?.user) return { grad: g, inv: invert(ctmOf(node)), ctm: ctmOf(node) };
    break;
  }
  return { flat: srgbOf(value) ?? [0.533, 0.533, 0.533] };
}

// ---------------- non-path content ----------------
// SVGLoader only returns paths. BLACK's white mask is an embedded bitmap,
// MR. FUN's screen says "Hello!" in real <text>, and several horror frames
// carry photos — each becomes one flat textured card in its paint layer.

const FONTS = {
  'Sans Serif': 'Helvetica, Arial, sans-serif',
  Serif: 'Georgia, "Times New Roman", serif',
  Handwriting: '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive',
  Marker: '"Arial Black", Impact, sans-serif',
  Curly: '"Brush Script MT", "Segoe Script", cursive',
  Pixel: '"Courier New", monospace',
};

/** Card for an <image>: { corners (view space TL,TR,BR,BL), map, ready }. */
function imageCard(node) {
  if (typeof Image === 'undefined') return null;
  const href = node.getAttribute('href') || node.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href')
    || node.getAttribute('xlink:href');
  const w = parseFloat(node.getAttribute('width')), h = parseFloat(node.getAttribute('height'));
  if (!href || !(w > 0) || !(h > 0)) return null;
  const x = parseFloat(node.getAttribute('x')) || 0, y = parseFloat(node.getAttribute('y')) || 0;
  const M = ctmOf(node);
  const corners = [apply(M, x, y), apply(M, x + w, y), apply(M, x + w, y + h), apply(M, x, y + h)];
  const img = new Image();
  const map = new THREE.Texture(img);
  map.colorSpace = THREE.SRGBColorSpace;
  // loaded before the template resolves, so a card never shows an empty
  // texture. (Not img.decode(): Chrome holds that until a hidden tab is shown.)
  const ready = new Promise((resolve) => {
    img.onload = () => { map.needsUpdate = true; resolve(true); };
    img.onerror = () => resolve(false);
    img.src = href;
  });
  return { corners, map, ready };
}

/** Card for a <text>: the tspans drawn onto a canvas. */
function textCard(node) {
  if (typeof document === 'undefined') return null;
  const fs = parseFloat(node.getAttribute('font-size')) || 16;
  const family = FONTS[node.getAttribute('font-family')] ?? 'sans-serif';
  const fill = node.getAttribute('fill') || '#000000';
  const anchor = node.getAttribute('text-anchor') || 'start';
  const lines = [];
  let lx = parseFloat(node.getAttribute('x')) || 0, ly = parseFloat(node.getAttribute('y')) || 0;
  const spans = [...node.childNodes].filter((c) => c.nodeType === 1 && c.nodeName === 'tspan');
  if (!spans.length) lines.push({ x: lx, y: ly, s: node.textContent ?? '' });
  for (const t of spans) {
    if (t.hasAttribute('x')) lx = parseFloat(t.getAttribute('x')) || 0;
    if (t.hasAttribute('y')) ly = parseFloat(t.getAttribute('y')) || 0;
    ly += parseFloat(t.getAttribute('dy')) || 0;
    lines.push({ x: lx, y: ly, s: t.textContent ?? '' });
  }
  if (!lines.some((l) => l.s.trim())) return null;

  const K = 4;                                   // canvas px per SVG unit of font
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  const font = `${fs * K}px ${family}`;
  ctx.font = font;
  const asc = fs * 0.9, desc = fs * 0.3, pad = fs * 0.15;
  let minX = Infinity, maxX = -Infinity;
  for (const l of lines) {
    l.w = ctx.measureText(l.s).width / K;
    l.x -= anchor === 'middle' ? l.w / 2 : anchor === 'end' ? l.w : 0;
    minX = Math.min(minX, l.x); maxX = Math.max(maxX, l.x + l.w);
  }
  const minY = Math.min(...lines.map((l) => l.y)) - asc - pad;
  const maxY = Math.max(...lines.map((l) => l.y)) + desc + pad;
  minX -= pad; maxX += pad;
  cv.width = Math.max(2, Math.ceil((maxX - minX) * K));
  cv.height = Math.max(2, Math.ceil((maxY - minY) * K));
  ctx.font = font;                               // resizing the canvas reset it
  ctx.fillStyle = fill;
  ctx.textBaseline = 'alphabetic';
  for (const l of lines) ctx.fillText(l.s, (l.x - minX) * K, (l.y - minY) * K);
  const M = ctmOf(node);
  const corners = [apply(M, minX, minY), apply(M, maxX, minY), apply(M, maxX, maxY), apply(M, minX, maxY)];
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  return { corners, map, ready: Promise.resolve(true) };
}

// ---------------- costume templates ----------------

class Bucket {
  constructor({ alpha = false, normals = true, grad = false } = {}) {
    Object.assign(this, { alpha, normals, grad, parts: [], n: 0 });
  }
  push(part) { this.parts.push(part); this.n += part.pos.length / 3; }
  build() {
    if (!this.n) return null;
    const n = this.n, cs = this.alpha ? 4 : 3;
    const pos = new Float32Array(n * 3), col = new Uint8Array(n * cs);
    const nrm = this.normals ? new Int8Array(n * 3) : null;
    const col2 = this.grad ? new Uint8Array(n * 4) : null;
    const rad = this.grad ? new Float32Array(n * 4) : null;
    let o = 0;
    for (const p of this.parts) {
      const k = p.pos.length / 3;
      pos.set(p.pos, o * 3);
      col.set(p.col, o * cs);
      if (nrm) nrm.set(p.nrm, o * 3);
      if (col2) { col2.set(p.col2, o * 4); rad.set(p.rad, o * 4); }
      o += k;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (nrm) geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true));
    geo.setAttribute('color', new THREE.BufferAttribute(col, cs, true));
    if (col2) {
      geo.setAttribute('aColor2', new THREE.BufferAttribute(col2, 4, true));
      geo.setAttribute('aRad', new THREE.BufferAttribute(rad, 4));
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    geo.userData.shared = true;            // template geometry: shared by every rig, never per-rig disposed
    this.parts = [];
    return geo;
  }
}

const boxOf = (lists, grow = 0) => {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const pts of lists) {
    for (const p of pts) {
      const x = p.x ?? p[0], y = p.y ?? p[1];
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x;
      if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y;
    }
  }
  b.x0 -= grow; b.y0 -= grow; b.x1 += grow; b.y1 += grow;
  return b;
};
const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Parse + extrude one costume, one path per step, so the scheduler can
 * spread the work over frames. Geometry lands in Scratch STAGE coordinates
 * (the SVG's crop offset removed), so every costume of a character lines up
 * exactly as in Scratch once the rig applies one shared transform.
 */
function* buildSteps(text) {
  const grads = parseGradients(text);
  // SVGLoader cannot resolve url(#…) paint and warns twice per use: swap in
  // the gradient's mid colour and remember the id for the vertex colours
  const src = grads.size ? text.replace(/\b(fill|stroke)="url\(\s*#([^)"\s]+)\s*\)"/g, (m, attr, id) => {
    const g = grads.get(id);
    return `${attr}="${g ? hexOf(sampleStops(g.stops, 0.5, [0, 0, 0, 0])) : '#888888'}" data-${attr}-grad="${id}"`;
  }) : text;
  const data = svgLoader.parse(src);
  yield;

  const [tx, ty] = stageOffset(data.xml);
  const pts = new Map();
  for (const path of data.paths) pts.set(path, path.subPaths.map((s) => s.getPoints()));
  const all = boxOf([...pts.values()].flat());
  if (!(all.x1 > all.x0)) throw new Error('empty svg');
  const sizeX = all.x1 - all.x0, sizeY = all.y1 - all.y0;
  const H = Math.max(sizeY, 1);

  // some costumes carry a baked-in canvas-sized background rectangle —
  // extruding it puts a giant flat slab in front of the camera; skip those
  const totalArea = Math.max(sizeX * sizeY, 1);
  const isBackdrop = (path) => {
    const subs = pts.get(path);
    const n = subs.reduce((a, s) => a + s.length, 0);
    const b = boxOf(subs);
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    return n <= 14 && w >= sizeX * 0.92 && h >= sizeY * 0.92 && w * h >= totalArea * 0.85;
  };

  // ---- collect paint items in paint order, each on the lowest free level ----
  const items = [];
  const place = (box) => {
    let lv = 0;
    for (const it of items) if (it.level >= lv && overlaps(box, it.box)) lv = it.level + 1;
    return lv;
  };
  const byNode = new Map(data.paths.map((p) => [p.userData?.node, p]));
  const order = paintOrder(data.xml).map((n) => byNode.get(n) ?? n);
  for (const p of data.paths) if (!order.includes(p)) order.push(p);   // e.g. <use> clones
  const pending = [];

  for (const entry of order) {
    if (!(entry instanceof THREE.ShapePath)) {
      // shapes SVGLoader produced nothing for (no `d`, zero size) fall through here too
      const card = entry.nodeName === 'image' ? imageCard(entry)
        : entry.nodeName === 'text' ? textCard(entry) : null;
      if (card) {
        const box = boxOf([card.corners]);
        items.push({ kind: 'card', box, level: place(box), card });
        pending.push(card.ready.then((ok) => { card.ok = ok; }));
      }
      continue;
    }
    const path = entry;
    if (isBackdrop(path)) continue;
    const style = path.userData.style ?? {};
    const node = path.userData.node;
    if (style.fill && style.fill !== 'none') {
      const opacity = (style.fillOpacity ?? 1) * (style.opacity ?? 1);
      // Scratch touch-rects & other near-invisible fills: don't extrude them —
      // they'd cast opaque shadows and inflate the tap hitbox
      if (opacity < 0.05) continue;
      const geos = [];
      for (const shape of SVGLoader.createShapes(path)) {
        try {
          geos.push(new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false, curveSegments: 7 }));
        } catch { /* skip malformed sub-shape */ }
      }
      if (geos.length) {
        const box = boxOf(pts.get(path));
        items.push({ kind: 'fill', box, level: place(box), geos, opacity, paint: paintOf(node, 'fill', style.fill, grads) });
      }
      yield;
    }
    if (style.stroke && style.stroke !== 'none' && (style.strokeWidth ?? 0) > 0) {
      const geos = [];
      for (const sub of pts.get(path)) {
        const geo = SVGLoader.pointsToStroke(sub, style);
        if (geo) geos.push(geo);
      }
      if (geos.length) {
        const box = boxOf(pts.get(path), style.strokeWidth / 2);
        items.push({ kind: 'stroke', box, level: place(box), geos, paint: paintOf(node, 'stroke', style.stroke, grads) });
      }
      yield;
    }
  }
  if (!items.length) throw new Error('empty svg');

  // ---- z layout: every fill a solid slab from (almost) the common back plane
  // to its level's front plane, so the layers never hang apart ----
  const levels = items.reduce((m, it) => Math.max(m, it.level), 0);
  const depth = DEPTH_K * H;
  const step = clamp(RELIEF_K * H / Math.max(levels, 1), STEP_MIN * H, STEP_MAX * H);
  const front = (lv) => depth + lv * step;
  const back = (lv) => lv * step * 0.5;     // a slight stagger keeps the back caps apart too

  const fill = new Bucket(), glow = new Bucket({ alpha: true, grad: true });
  const stroke = new Bucket({ normals: false });
  const cards = [];
  const rgba = [0, 0, 0, 0];

  for (const it of items) {
    yield;                                   // Vineria bakes ~30k vertices: keep slices short
    if (it.kind === 'card') { cards.push(it); continue; }
    const { paint } = it;
    const g = paint.grad;
    if (it.kind === 'stroke') {
      for (const geo of it.geos) {
        const P = geo.attributes.position.array;
        const n = P.length / 3;
        // one copy on the level's front plane, one just behind the back plane
        const pos = new Float32Array(n * 6), col = new Uint8Array(n * 6);
        for (let i = 0; i < n; i++) {
          const x = P[i * 3], y = P[i * 3 + 1];
          pos[i * 3] = pos[(n + i) * 3] = x - tx;
          pos[i * 3 + 1] = pos[(n + i) * 3 + 1] = y - ty;
          pos[i * 3 + 2] = front(it.level);
          pos[(n + i) * 3 + 2] = -H * 0.002;
          const c = g?.type === 'linear' ? linearAt(g, paint.inv, x, y, rgba) : (g ? sampleStops(g.stops, 0.5, rgba) : paint.flat);
          for (let k = 0; k < 3; k++) col[i * 3 + k] = col[(n + i) * 3 + k] = toByte(c[k]);
        }
        stroke.push({ pos, col });
        geo.dispose();
      }
      continue;
    }

    // fills: opaque flat/linear paint → merged fill; alpha or radial → glow
    const radial = g?.type === 'radial';
    const fades = it.opacity < 0.999 || (g && g.stops.some((s) => s.a < 0.999));
    const toGlow = radial || fades;
    const z0 = back(it.level), z1 = front(it.level);
    let c0 = null, c1 = null, radv = null;
    if (radial) {
      // per-fragment ramp: centre and 1/radius in stage space, stops at the ends
      const [cx, cy] = apply(paint.ctm, g.cx, g.cy);
      const r = g.r * Math.sqrt(Math.abs(paint.ctm[0] * paint.ctm[3] - paint.ctm[1] * paint.ctm[2]));
      const s0 = g.stops[0], s1 = g.stops[g.stops.length - 1];
      const span = Math.max(s1.o - s0.o, 1e-4);
      c0 = [...s0.c, s0.a * it.opacity];
      c1 = [...s1.c, s1.a * it.opacity];
      radv = [cx - tx, cy - ty, r > 0 ? 1 / (r * span) : 0, -s0.o / span];
    }
    for (const geo of it.geos) {
      const P = geo.attributes.position.array, N = geo.attributes.normal.array;
      const n = P.length / 3;
      const sides = geo.groups.find((gr) => gr.materialIndex === 1);
      const sideFrom = sides ? sides.start : n, sideTo = sides ? sides.start + sides.count : n;
      const pos = new Float32Array(n * 3), nrm = new Int8Array(n * 3);
      const cs = toGlow ? 4 : 3;
      const col = new Uint8Array(n * cs);
      const col2 = toGlow ? new Uint8Array(n * 4) : null;
      const rad = toGlow ? new Float32Array(n * 4) : null;
      for (let i = 0; i < n; i++) {
        const x = P[i * 3], y = P[i * 3 + 1];
        pos[i * 3] = x - tx;
        pos[i * 3 + 1] = y - ty;
        pos[i * 3 + 2] = z0 + P[i * 3 + 2] * (z1 - z0);
        for (let k = 0; k < 3; k++) nrm[i * 3 + k] = Math.round(clamp(N[i * 3 + k], -1, 1) * 127);
        const side = i >= sideFrom && i < sideTo;
        const c = radial ? c0 : g?.type === 'linear' ? linearAt(g, paint.inv, x, y, rgba) : (g ? sampleStops(g.stops, 0.5, rgba) : paint.flat);
        for (let k = 0; k < 3; k++) {
          const b = toByte(c[k]);
          col[i * cs + k] = side ? SHADE[b] : b;
        }
        if (toGlow) {
          col[i * 4 + 3] = toByte((radial || g ? c[3] : 1) * (radial ? 1 : it.opacity));
          const d = radial ? c1 : null;
          for (let k = 0; k < 4; k++) {
            const b = d ? toByte(d[k]) : col[i * 4 + k];
            col2[i * 4 + k] = d && k < 3 && side ? SHADE[b] : b;
          }
          if (radv) rad.set(radv, i * 4);
        }
      }
      (toGlow ? glow : fill).push({ pos, nrm, col, col2, rad });
      geo.dispose();
    }
  }

  // cards: flat quads on their level's front plane
  const extras = [];
  if (pending.length) yield pending;          // wait for bitmaps to decode
  for (const { card, level } of cards) {
    if (!card.ok) { card.map.dispose(); continue; }
    const z = front(level);
    const [tl, tr, br, bl] = card.corners.map(([x, y]) => [x - tx, y - ty]);
    // CCW seen from +z in these (y-down) coordinates: TL, TR, BL / TR, BR, BL
    const quad = [tl, tr, bl, tr, br, bl];
    const uv = [0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0, 0];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(quad.flatMap(([x, y]) => [x, y, z]), 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(quad.flatMap(() => [0, 0, 1]), 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeBoundingSphere();
    geo.userData.shared = true;
    extras.push({ geometry: geo, map: card.map });
  }

  return {
    H,
    // full drawing bounds in stage space (incl. the invisible touch rect) —
    // the idle costume's box anchors every frame of the character
    box: { x0: all.x0 - tx, y0: all.y0 - ty, x1: all.x1 - tx, y1: all.y1 - ty },
    fill: fill.build(), glow: glow.build(), stroke: stroke.build(), extras,
    levels, step,
  };
}

/** Linear gradient colour at an SVG view-space point (pad spread). */
function linearAt(g, inv, x, y, out) {
  // runs per vertex: no temporaries
  const ux = inv[0] * x + inv[2] * y + inv[4], uy = inv[1] * x + inv[3] * y + inv[5];
  const dx = g.x2 - g.x1, dy = g.y2 - g.y1;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? clamp(((ux - g.x1) * dx + (uy - g.y1) * dy) / L2, 0, 1) : 0;
  return sampleStops(g.stops, t, out);
}

// ---------------- build scheduler ----------------
// A costume is 5-50 ms of parsing and extruding (3-5x that on phones).
// Work runs in short slices between frames: urgent builds (a rig someone
// is waiting for) in back-to-back tasks, prewarm builds only in idle time.

const SLICE_MS = 8;
const jobs = [];
let urgentPosted = false, idlePosted = false;
const port = (() => {
  if (typeof MessageChannel === 'undefined') return null;
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { urgentPosted = false; pump(null); };
  return ch.port2;
})();

/** Highest-priority job that can run now (first come, first served on ties). */
function nextJob() {
  let best = null;
  for (const j of jobs) if (!j.waiting && (!best || j.entry.prio > best.entry.prio)) best = j;
  return best;
}

function finishJob(job, fn, v) {
  jobs.splice(jobs.indexOf(job), 1);
  fn(v);
}

function pump(deadline) {
  const t0 = performance.now();
  for (;;) {
    const job = nextJob();
    if (!job) break;
    if (!deadline && job.entry.prio <= 0) break;       // prewarm waits for idle time
    let r;
    try { r = job.steps.next(); } catch (err) { finishJob(job, job.reject, err); continue; }
    if (r.done) finishJob(job, job.resolve, r.value);
    else if (r.value?.length) {
      // the build waits on async work (bitmap decodes): park it meanwhile
      job.waiting = true;
      Promise.all(r.value).then(() => { job.waiting = false; schedule(); });
    }
    const spent = performance.now() - t0;
    if (deadline ? deadline.timeRemaining() < 2 || spent > 40 : spent > SLICE_MS) break;
  }
  schedule();
}

function schedule() {
  const job = nextJob();
  if (!job) return;
  if (job.entry.prio > 0) {
    if (urgentPosted) return;
    urgentPosted = true;
    if (port) port.postMessage(0);
    else setTimeout(() => { urgentPosted = false; pump(null); }, 0);
  } else if (!idlePosted) {
    idlePosted = true;
    const run = (d) => { idlePosted = false; pump(d); };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 });
    else {
      setTimeout(() => {
        const end = performance.now() + 6;
        run({ timeRemaining: () => Math.max(0, end - performance.now()) });
      }, 50);
    }
  }
}

// url -> { promise, value, prio } — templates are shared by every rig of a character
const templates = new Map();

/** Build (or reuse) one costume template. prio 0 = idle-time prewarm, 1+ = someone waits. */
function getTemplate(url, prio = 1) {
  let e = templates.get(url);
  if (e) {
    if (prio > e.prio) { e.prio = prio; schedule(); }
    return e.promise;
  }
  e = { prio, value: null };
  e.promise = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`costume ${url}: HTTP ${res.status}`);
    const text = await res.text();
    const value = await new Promise((resolve, reject) => {
      jobs.push({ steps: buildSteps(text), entry: e, resolve, reject, waiting: false });
      schedule();
    });
    e.value = value;
    return value;
  })();
  // a failed load (e.g. a flaky connection) must not pin the rejection —
  // drop it so the next request retries
  e.promise.catch(() => { if (templates.get(url) === e) templates.delete(url); });
  templates.set(url, e);
  return e.promise;
}

/**
 * Build the everyday frames of the whole cast in idle time (the first
 * loadSpriteManifest() does this by itself). Horror frames stay lazy.
 * One costume at a time, so prewarm never floods the network either.
 */
const warmQueue = [];
let warming = false;
export function prewarmSprites(man = manifest, keys = NORMAL_KEYS) {
  if (!man || typeof man !== 'object') return;
  for (const files of Object.values(man)) {
    if (!files || typeof files !== 'object') continue;
    for (const k of keys) {
      const url = files[k];
      if (typeof url === 'string' && !warmQueue.includes(url)) warmQueue.push(url);
    }
  }
  warmNext();
}
function warmNext() {
  if (warming) return;
  while (warmQueue.length && templates.has(warmQueue[0])) warmQueue.shift();   // already asked for
  const url = warmQueue.shift();
  if (!url) return;
  warming = true;
  getTemplate(url, 0).catch(() => {}).finally(() => { warming = false; warmNext(); });
}

// ---------------- materials ----------------
// One shared shader per bucket kind; each rig owns its material instances
// and one uniform set, so tints stay per rig without per-path materials.

const SPR_COMMON = /* glsl */`
uniform vec3 uTintCol;
uniform float uTintAmt;
// The colour buffers hold the SVG's sRGB bytes. Clamp first: at MSAA edge
// samples a steep gradient extrapolates below 0, the pow() branch goes NaN,
// mix() still multiplies it in, and bloom smears one NaN over the frame.
vec3 sprLinear( vec3 c ) {
  c = clamp( c, 0.0, 1.0 );
  return mix( c * 0.0773993808, pow( c * 0.9478672986 + 0.0521327014, vec3( 2.4 ) ), step( 0.04045, c ) );
}`;

function patchFill(sh, U) {
  Object.assign(sh.uniforms, U);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>
#ifdef SPR_GLOW
attribute vec4 aColor2;
attribute vec4 aRad;
varying vec4 vColor2;
varying vec4 vRad;
varying vec2 vSvg;
#endif`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef SPR_GLOW
vColor2 = aColor2;
vRad = aRad;
vSvg = position.xy;
#endif`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
${SPR_COMMON}
uniform float uEmFixed;
uniform vec3 uRimCol;
uniform float uRimK;
#ifdef SPR_GLOW
varying vec4 vColor2;
varying vec4 vRad;
varying vec2 vSvg;
#endif`)
    .replace('#include <color_fragment>', `
#ifdef SPR_GLOW
  float sprT = clamp( length( vSvg - vRad.xy ) * vRad.z + vRad.w, 0.0, 1.0 );
  vec4 sprC = clamp( mix( vColor, vColor2, sprT ), 0.0, 1.0 );
#elif defined( USE_COLOR_ALPHA )
  vec4 sprC = clamp( vColor, 0.0, 1.0 );
#else
  vec4 sprC = vec4( vColor, 1.0 );
#endif
  vec3 sprBase = sprLinear( sprC.rgb );
  diffuseColor.rgb *= mix( sprBase, uTintCol, uTintAmt );
  diffuseColor.a *= sprC.a;`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  // bright fills get almost no self-glow so white characters don't bloom out
  float sprEm = uEmFixed >= 0.0 ? uEmFixed : 0.14 * ( 1.0 - 0.85 * dot( sprBase, vec3( 0.299, 0.587, 0.114 ) ) );
  // a soft rim on grazing surfaces keeps dark cutouts readable on dark sets
  float sprRim = max( 1.0 - abs( dot( normal, normalize( vViewPosition ) ) ), 0.0 );
  totalEmissiveRadiance = diffuseColor.rgb * sprEm + uRimCol * uRimK * ( sprRim * sprRim * sprRim );`);
}

function makeFillMat(U, glow) {
  const coat = quality !== 'medium';
  const mat = new (coat ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial)({
    color: 0xffffff, roughness: 0.6, metalness: 0,
    ...(coat ? { clearcoat: 0.3, clearcoatRoughness: 0.55 } : {}),
    vertexColors: true, side: THREE.DoubleSide, transparent: glow,
    // the glow bucket is mostly fading edges and dimming veils laid over
    // things: writing depth would hide the bitmap cards drawn after it
    depthWrite: !glow,
  });
  if (glow) mat.defines = { SPR_GLOW: '' };
  mat.onBeforeCompile = (sh) => patchFill(sh, U);
  mat.customProgramCacheKey = () => (glow ? 'sprunki-glow-1' : 'sprunki-fill-1');
  return mat;
}

function makeStrokeMat(U) {
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTintCol = U.uTintCol;
    sh.uniforms.uTintAmt = U.uTintAmt;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${SPR_COMMON}`)
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= mix( sprLinear( vColor.rgb ), uTintCol, uTintAmt );');
  };
  mat.customProgramCacheKey = () => 'sprunki-stroke-1';
  return mat;
}

const TINTS = {
  muted: [new THREE.Color(0x555a66), 0.7],
  dusk: [new THREE.Color(0x1c1830), 0.35],
  corrupt: [new THREE.Color(0x140508), 0.3],   // horror costume does most of the work
  void: [new THREE.Color(0x030304), 0.6],
  sick: [new THREE.Color(0x3fae4a), 0.5],
  gold: [new THREE.Color(0xffd76e), 0.5],
};
const WHITE = new THREE.Color(1, 1, 1);
const RIM_COLOR = 0xcfd8ff, RIM_K = 0.35;

/** Hidden flip-book frames stay in the tree; only the shown one takes taps. */
function raycastShown(raycaster, intersects) {
  if (this.parent && !this.parent.visible) return;
  THREE.Mesh.prototype.raycast.call(this, raycaster, intersects);
}

// ---------------- the rig ----------------

/**
 * Rig-compatible wrapper around the original 2D costumes.
 * API matches createSprunki: { group, spec, update, setTint, mats } plus
 * setPhaseLook, setRim, dispose and `ready` (resolves once every costume
 * requested up front is attached).
 *
 * keys limits which everyday frames are built up front (the idle frame
 * always is: it anchors the others). Horror frames are built on the first
 * setPhaseLook(>=3), whatever keys says. Frames that attach after the rig
 * was handed out copy castShadow/receiveShadow/userData from the idle fill
 * mesh, so flags a mode set on the first traverse carry over.
 */
export async function createSpriteRig(spec, files, { keys = null } = {}) {
  const has = (k) => typeof files?.[k] === 'string';
  const upfront = (keys ? keys.filter((k) => KNOWN_KEYS.has(k)) : NORMAL_KEYS).filter(has);
  const anchorKey = has('idle') ? 'idle' : upfront[0] ?? [...KNOWN_KEYS].find(has);
  if (!anchorKey) throw new Error(`no costumes for ${spec?.id}`);
  const anchorUrl = files[anchorKey];
  const anchorP = getTemplate(anchorUrl, 2);
  for (const k of upfront) getTemplate(files[k], 1).catch(() => {});
  const anchor = await anchorP;

  // ONE transform for every frame, taken from the idle costume: Scratch
  // exports each costume cropped differently, but they share stage space,
  // so frames no longer pop in size or jump sideways when they flip
  const s = TARGET_H / Math.max(anchor.box.y1 - anchor.box.y0, 0.001);
  const cx = (anchor.box.x0 + anchor.box.x1) / 2;
  const feet = anchor.box.y1;
  const depthW = s * DEPTH_K * anchor.H;          // one extrusion depth for every frame

  const root = new THREE.Group();
  const inner = new THREE.Group();
  root.add(inner);

  const U = {
    uTintCol: { value: new THREE.Color(1, 1, 1) },
    uTintAmt: { value: 0 },
    uEmFixed: { value: -1 },
    uRimCol: { value: new THREE.Color(RIM_COLOR) },
    uRimK: { value: RIM_K },
  };
  let fillMat = makeFillMat(U, false), glowMat = makeFillMat(U, true);
  const strokeMat = makeStrokeMat(U);
  const mats = [fillMat, strokeMat, glowMat];     // per rig; bitmap/text cards append theirs
  const cardMats = [];
  const costumes = new Map();                     // url -> THREE.Group (one flip-book frame)
  let ref = null;                                 // idle fill mesh: late frames copy its flags

  const rig = {
    group: root, spec, inner, mats, isSprite: true,
    _t: Math.random() * 10, _frame: 0, _fc: -1,
    _mode: 'idle', _phaseLook: 1,
    tint: 'normal',
    height: TARGET_H,
    _disposed: false,
  };

  const tintCard = (m) => {
    const mix = TINTS[rig.tint];
    m.color.copy(WHITE);
    if (mix) m.color.lerp(mix[0], mix[1]);
  };

  const attach = (url, t) => {
    if (rig._disposed || costumes.has(url)) return;
    const g = new THREE.Group();
    // stage space → rig space: SVG y points down, feet at y=0, centred in x,
    // the extrusion centred in z; z also evens out each file's own height
    g.scale.set(s, -s, depthW / (DEPTH_K * t.H));
    g.position.set(-s * cx, s * feet, -depthW / 2);
    g.visible = false;
    const add = (geo, mat, noShadow) => {
      const m = new THREE.Mesh(geo, mat);
      m.raycast = raycastShown;
      if (noShadow) m.userData.noShadow = true;       // strokes, glows, cards: no shadow pass
      if (ref) {
        m.castShadow = ref.castShadow && !noShadow;
        m.receiveShadow = ref.receiveShadow;
        for (const k in ref.userData) if (!(k in m.userData)) m.userData[k] = ref.userData[k];
      }
      g.add(m);
      return m;
    };
    if (t.fill) {
      const m = add(t.fill, fillMat, false);
      if (!ref && url === anchorUrl) ref = m;
    }
    if (t.stroke) add(t.stroke, strokeMat, true);
    for (const x of t.extras) {
      const m = new THREE.MeshStandardMaterial({
        map: x.map, roughness: 0.6, metalness: 0, transparent: true, alphaTest: 0.02,
      });
      tintCard(m);
      mats.push(m);
      cardMats.push(m);
      add(x.geometry, m, true);
    }
    // after the cards: transparent meshes of one frame share an origin, so
    // three draws them in creation order, and the veils belong on top
    if (t.glow) add(t.glow, glowMat, true);
    costumes.set(url, g);
    inner.add(g);
    rig._apply?.();
  };

  const pending = [];
  const request = (url) => {
    if (costumes.has(url)) return;
    const e = templates.get(url);
    if (e?.value) { attach(url, e.value); return; }
    pending.push(getTemplate(url, 1).then((t) => attach(url, t), () => { /* keep the frames we have */ }));
    rig.ready = Promise.all(pending).then(() => rig);
  };
  const variant = (key) => (has(key) ? costumes.get(files[key]) ?? null : null);

  rig._apply = () => {
    const horror = rig._phaseLook >= 3 && (variant('horror') || variant('horrorIdle'));
    let pair;
    if (horror) {
      pair = rig._mode === 'perform'
        ? [variant('horror') ?? variant('horrorIdle'), variant('horror2') ?? variant('horror') ?? variant('horrorIdle')]
        : [variant('horrorIdle') ?? variant('horror'), variant('horrorIdle') ?? variant('horror')];
    } else {
      // the idle frame holds still (breathing comes from update); performing
      // flips the anim pair — the old idle2 slot was a horror frame
      pair = rig._mode === 'perform'
        ? [variant('anim') ?? variant('idle'), variant('anim2') ?? variant('anim') ?? variant('idle')]
        : [variant('idle'), variant('idle')];
    }
    const cur = pair[rig._frame % 2] ?? pair[0] ?? costumes.get(anchorUrl);
    for (const grp of costumes.values()) grp.visible = (grp === cur);
  };

  rig.setPhaseLook = (p) => {
    rig._phaseLook = p;
    if (p >= 3 && !rig._horrorRequested) {
      rig._horrorRequested = true;
      for (const k of HORROR_KEYS) if (has(k)) request(files[k]);
    }
    rig._apply();
  };

  rig.setTint = (mode) => {
    if (rig.tint === mode) return;
    rig.tint = mode;
    const mix = TINTS[mode];
    U.uTintCol.value.copy(mix ? mix[0] : WHITE);
    U.uTintAmt.value = mix ? mix[1] : 0;
    U.uEmFixed.value = mode === 'muted' ? 0.04 : -1;
    for (const m of cardMats) tintCard(m);
    rig._apply();
  };

  /** Rim light colour/strength (default soft cool white 0.35); modes tune it per scene. */
  rig.setRim = (color, k) => {
    if (color !== undefined && color !== null) U.uRimCol.value.set(color);
    if (k !== undefined && k !== null) U.uRimK.value = k;
  };

  rig._rebuildMats = () => {
    const nf = makeFillMat(U, false), ng = makeFillMat(U, true);
    for (const g of costumes.values()) {
      for (const m of g.children) {
        if (m.material === fillMat) m.material = nf;
        else if (m.material === glowMat) m.material = ng;
      }
    }
    fillMat.dispose(); glowMat.dispose();
    mats[mats.indexOf(fillMat)] = nf;
    mats[mats.indexOf(glowMat)] = ng;
    fillMat = nf; glowMat = ng;
  };

  /** Free what this rig owns (its materials). Costume geometry and bitmaps are shared. */
  rig.dispose = () => {
    if (rig._disposed) return;
    rig._disposed = true;
    for (const m of mats) m.dispose();
  };

  attach(anchorUrl, anchor);
  ref ??= costumes.get(anchorUrl)?.children[0] ?? null;
  for (const k of upfront) request(files[k]);
  rig.ready ??= Promise.resolve(rig);
  if (canTrack) {
    if (liveRigs.size > 200) for (const r of liveRigs) if (!r.deref() || r.deref()._disposed) liveRigs.delete(r);
    liveRigs.add(new WeakRef(rig));
  }

  rig.update = (dt, state = {}) => {
    const { anim = 'idle', beat = 0, speed = 0 } = state;
    rig._t += dt;
    const t = rig._t;
    const playing = anim === 'dance' || anim === 'sing';
    // face follows the character's OWN sound; beat-pulse fallback when
    // no per-channel level is available (world stage, ambience)
    const lv = state.level ?? (playing ? Math.pow(1 - (beat % 1), 2) * 0.7 : 0);
    const perform = (playing && lv > 0.05) || anim === 'talk';
    rig._mode = perform ? 'perform' : 'idle';

    // flip-book cadence per activity
    const rising = lv > 0.18 && (rig._lastLv ?? 0) <= 0.18;
    rig._lastLv = lv;
    let frameClock;
    if (anim === 'talk') frameClock = Math.floor(t * 4);
    else if (perform) frameClock = Math.floor(beat * 2);
    else if (anim === 'walk') frameClock = Math.floor((rig._walk ?? 0) / Math.PI);
    else frameClock = Math.floor(t * 1.7);
    if (rising || frameClock !== rig._fc) {
      rig._fc = frameClock;
      rig._frame++;
      rig._apply();
    }

    // paper-doll body language
    let bob = 0, squash = 1, sway = 0, lean = 0;
    switch (anim) {
      case 'walk': {
        rig._walk = (rig._walk ?? 0) + dt * (3 + speed * 0.9);
        const w = rig._walk * Math.PI;
        sway = Math.sin(w) * 0.13;                       // the waddle
        bob = Math.abs(Math.sin(w)) * 0.06;
        lean = 0.09;
        break;
      }
      case 'work': lean = 0.3; bob = Math.abs(Math.sin(t * 5)) * 0.04; break;
      case 'sleep': sway = 0.42; squash = 0.95; bob = Math.sin(t * 1.1) * 0.01; break;
      case 'panic': sway = Math.sin(t * 16) * 0.12; bob = Math.abs(Math.sin(t * 10)) * 0.05; break;
      case 'greet': sway = Math.sin(t * 7) * 0.1; bob = 0.03; break;
      case 'talk': bob = Math.abs(Math.sin(t * 6)) * 0.015; break;
      case 'dance': case 'sing':
        bob = lv * 0.14;
        squash = 1 + lv * 0.08;
        sway = Math.sin(beat * Math.PI) * 0.05;
        break;
      default:
        bob = Math.sin(t * 1.6) * 0.02;
        // the idle frame no longer flips, so it breathes instead
        squash = 1 + Math.sin(t * 2.1) * 0.012;
        if (rig.tint === 'muted') squash *= 0.97;
    }
    const k = clamp(dt * 10, 0, 1);
    inner.position.y = lerp(inner.position.y, bob, k);
    inner.scale.y = lerp(inner.scale.y, squash, k);
    inner.scale.x = inner.scale.z = lerp(inner.scale.x, 1 / Math.sqrt(inner.scale.y), k);
    inner.rotation.z = lerp(inner.rotation.z, sway, k);
    inner.rotation.x = lerp(inner.rotation.x, lean, k);

    // Cutouts normally show their face: y-billboard toward the camera,
    // compensating whatever heading the mode gave the root group.
    //
    // These are not flat sprites — every SVG path is extruded to 14% of the
    // character's height and the layers are stacked in z, so there is a real
    // side and back to look at. Billboarding hides all of it. Set
    // rig.faceCamera = false to let the figure hold its own heading; the inner
    // group then eases back to the root's facing instead of snapping.
    if (rig.cameraRef && rig.faceCamera !== false) {
      const cp = rig.cameraRef.position;
      const yaw = Math.atan2(cp.x - root.position.x, cp.z - root.position.z);
      let target = yaw - root.rotation.y;
      while (target > Math.PI) target -= Math.PI * 2;
      while (target < -Math.PI) target += Math.PI * 2;
      inner.rotation.y = lerp(inner.rotation.y, target, clamp(dt * 8, 0, 1));
    } else if (rig.cameraRef) {
      let cur = inner.rotation.y;
      while (cur > Math.PI) cur -= Math.PI * 2;
      while (cur < -Math.PI) cur += Math.PI * 2;
      inner.rotation.y = lerp(cur, 0, clamp(dt * 4, 0, 1));
    }
  };

  rig._apply();
  return rig;
}
