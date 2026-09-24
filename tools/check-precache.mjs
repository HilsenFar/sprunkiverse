#!/usr/bin/env node
// ============================================================
//  check-precache — does sw.js list everything the app needs offline?
//
//    node tools/check-precache.mjs              (fetches the pinned CDN files)
//    node tools/check-precache.mjs --mirror DIR (reads three's files from DIR:
//                                                DIR/three.module.js, DIR/<examples/jsm path>)
//
//  Walks what the app actually loads — index.html (links, scripts, the import
//  map, icon sprite uses), every stylesheet's url()/@import, the web manifest's
//  icons, and the ES module graph from js/main.js, following three.js addons
//  into their own imports on the CDN — plus the asset paths the JS names as
//  string literals. Then diffs that against sw.js:
//    · code (html/css/js/json/fonts/manifest) must be in SHELL,
//    · CDN modules must be in CDN,
//    · media may be in SHELL, CDN, or collected at install from
//      sprites.json / sounds.json / assets/kits/kits.json (the service
//      worker's own collect()).
//  It also fails on a SHELL entry that does not exist on disk (the install
//  would reject and the old version would keep serving), and on any list entry
//  under assets/loops/ (the owner's private kits never ship).
//  Exit 0 = complete. Exit 1 = something is missing or wrong. Run it before
//  every deploy, before the VERSION bump.
// ============================================================
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const mirrorIdx = args.indexOf('--mirror');
const MIRROR = mirrorIdx >= 0 ? resolve(args[mirrorIdx + 1] ?? '') : null;
const PRIVATE = /^assets\/loops\//;              // private kits: never listed, never required
const CODE = /\.(html|css|js|mjs|json|webmanifest|woff2?)$/i;
const MEDIA_EXT = 'svg|png|jpg|jpeg|webp|gif|mp3|wav|ogg';

const problems = [];
const warnings = [];
const toPosix = (p) => p.split(sep).join('/');
const rel = (abs) => toPosix(relative(ROOT, abs));
const read = (relPath) => readFileSync(join(ROOT, relPath), 'utf8');
const exists = (relPath) => existsSync(join(ROOT, relPath)) && statSync(join(ROOT, relPath)).isFile();

// ---------------- sw.js lists ----------------

function readSwLists() {
  const src = `${read('sw.js')}\n;globalThis.__lists = { VERSION, SHELL, CDN };`;
  const box = {
    self: { addEventListener() {} },
    caches: {}, fetch() {}, Request: class {}, Response: class {}, URL,
    location: { origin: 'https://sw.invalid' }, console,
  };
  vm.createContext(box);
  vm.runInContext(src, box, { filename: 'sw.js' });
  return box.__lists;
}

// './a/b.js' → 'a/b.js', './' → '' (the start URL, i.e. index.html)
const normLocal = (u) => u.replace(/^\.\//, '').replace(/^\/+/, '');
const isRemote = (u) => /^https?:\/\//i.test(u);

// ---------------- what the app needs ----------------

const need = new Map();   // key (local path or absolute URL) -> Set of "who needs it"
function require_(key, from) {
  // '' is a real key: the start URL './'
  if (key === null || key === undefined || key.startsWith('data:') || key.startsWith('blob:')) return;
  if (!need.has(key)) need.set(key, new Set());
  need.get(key).add(from);
}

/** Resolve a reference found in a local file to a local path or an absolute URL. */
function resolveRef(ref, fromRel) {
  ref = ref.trim().replace(/[?#].*$/, '');
  if (!ref) return null;
  if (isRemote(ref)) return ref;
  if (/^[a-z]+:/i.test(ref)) return null;   // mailto:, javascript:, …
  const base = dirname(join(ROOT, fromRel));
  return rel(resolve(ref.startsWith('/') ? ROOT : base, ref.replace(/^\/+/, '')));
}

// --- index.html ---
const html = read('index.html');
require_('', 'start_url');
require_('index.html', 'start_url');

let importMap = { imports: {} };
const mapMatch = html.match(/<script\s+type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i);
if (mapMatch) importMap = JSON.parse(mapMatch[1]);

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1] ?? null;
const htmlNoComments = html.replace(/<!--[\s\S]*?-->/g, '');
const entryModules = [];
for (const tag of htmlNoComments.match(/<(link|script|img|use|source)\b[^>]*>/gi) ?? []) {
  const name = tag.match(/^<(\w+)/)[1].toLowerCase();
  if (name === 'link') {
    const relAttr = (attr(tag, 'rel') ?? '').toLowerCase();
    if (/preconnect|dns-prefetch|canonical|alternate/.test(relAttr)) continue;
    const href = attr(tag, 'href');
    const r = href && resolveRef(href, 'index.html');
    if (r) require_(r, `index.html <link rel=${relAttr}>`);
  } else if (name === 'script') {
    const src = attr(tag, 'src');
    const r = src && resolveRef(src, 'index.html');
    if (!r) continue;
    require_(r, 'index.html <script>');
    if ((attr(tag, 'type') ?? '').toLowerCase() === 'module') entryModules.push(r);
  } else {
    const src = attr(tag, 'src') ?? attr(tag, 'href');
    const r = src && resolveRef(src, 'index.html');
    if (r) require_(r, `index.html <${name}>`);
  }
}

// --- stylesheets (recursively through @import) ---
const cssSeen = new Set();
function crawlCss(cssRel) {
  if (cssSeen.has(cssRel) || isRemote(cssRel) || !exists(cssRel)) return;
  cssSeen.add(cssRel);
  // comments out, and quoted data: URIs emptied (an inline SVG carries its own
  // url(%23filter) references, which are not files)
  const css = read(cssRel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(["'])data:[\s\S]*?\1/g, '""');
  for (const m of css.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?/g)) {
    const r = resolveRef(m[1], cssRel);
    if (r) { require_(r, `${cssRel} @import`); if (!isRemote(r)) crawlCss(r); }
  }
  for (const m of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
    if (m[1].startsWith('data:') || m[1].startsWith('#')) continue;
    const r = resolveRef(m[1], cssRel);
    if (r) require_(r, `${cssRel} url()`);
  }
}
for (const key of [...need.keys()]) if (/\.css$/i.test(key)) crawlCss(key);

// --- web manifest ---
for (const key of [...need.keys()]) {
  if (!/\.webmanifest$|manifest\.json$/i.test(key) || !exists(key)) continue;
  const man = JSON.parse(read(key));
  for (const icon of man.icons ?? []) {
    const r = resolveRef(icon.src, key);
    if (r) require_(r, `${key} icons`);
  }
  if (man.start_url) require_(resolveRef(man.start_url, key), `${key} start_url`);
}

// --- asset files by basename (for paths the JS builds at runtime) ---
const assetIndex = new Map();   // basename -> [relPath]
(function walk(dirRel) {
  for (const ent of readdirSync(join(ROOT, dirRel), { withFileTypes: true })) {
    const p = dirRel ? `${dirRel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walk(p);
    else if (!PRIVATE.test(p)) {
      if (!assetIndex.has(ent.name)) assetIndex.set(ent.name, []);
      assetIndex.get(ent.name).push(p);
    }
  }
})('assets');

// --- the module graph ---
const fetched = new Map();
async function loadRemote(url) {
  if (fetched.has(url)) return fetched.get(url);
  let text = null;
  if (MIRROR) {
    const m = url.match(/\/build\/(three\.module\.js)$/) ?? url.match(/\/examples\/jsm\/(.+)$/);
    const file = m ? join(MIRROR, m[1]) : null;
    if (file && existsSync(file)) text = readFileSync(file, 'utf8');
  }
  if (text === null) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (res.ok) text = await res.text();
      else problems.push(`could not fetch ${url} (HTTP ${res.status}) — the app would fail to load it too`);
    } catch (e) {
      problems.push(`could not fetch ${url} (${e.message}) — rerun online or with --mirror`);
    }
  }
  fetched.set(url, text);
  return text;
}

function resolveSpecifier(spec, fromKey) {
  if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    return isRemote(fromKey) ? new URL(spec, fromKey).href : resolveRef(spec, fromKey);
  }
  if (isRemote(spec)) return spec;
  const map = importMap.imports ?? {};
  if (map[spec]) return map[spec];
  const prefix = Object.keys(map).filter((k) => k.endsWith('/') && spec.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  if (prefix) return map[prefix] + spec.slice(prefix.length);
  problems.push(`bare import "${spec}" in ${fromKey} is not in the import map`);
  return null;
}

const stripJsComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const IMPORT_RE = /(?:^|[;\s}])(?:import|export)\s*(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"'\n]+)["']/g;
const DYN_IMPORT_RE = /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g;
const LOCAL_ASSET_RE = /["'`]((?:\.\/)?(?:assets|fonts|css|js)\/[^"'`$\s]+?\.(?:json|css|js|woff2|svg|png|jpg|jpeg|webp|mp3|wav|ogg))["'`]/g;
const BARE_FILE_RE = new RegExp(`["'\`]([\\w.-]+\\.(?:${MEDIA_EXT}))["'\`]`, 'g');

const modSeen = new Set();
async function crawlModule(key, from) {
  if (!key || modSeen.has(key)) return;
  modSeen.add(key);
  require_(key, from);
  const remote = isRemote(key);
  if (!remote && !exists(key)) { problems.push(`${from} imports ${key}, which does not exist`); return; }
  const raw = remote ? await loadRemote(key) : read(key);
  if (raw === null) return;
  const src = stripJsComments(raw);
  const specs = [...src.matchAll(IMPORT_RE), ...src.matchAll(DYN_IMPORT_RE)].map((m) => m[1]);
  for (const spec of specs) {
    const target = resolveSpecifier(spec, key);
    if (target) await crawlModule(target, key);
  }
  if (remote) return;
  // asset paths the code names directly ('assets/sprunki/sprites.json') …
  for (const m of src.matchAll(LOCAL_ASSET_RE)) {
    const p = normLocal(m[1]);
    if (!PRIVATE.test(p)) require_(p, `${key} (string)`);
  }
  // … and file names it glues onto a folder at runtime ('backdrop_backdrop.svg')
  for (const m of src.matchAll(BARE_FILE_RE)) {
    const hits = assetIndex.get(m[1]);
    if (hits?.length === 1) require_(hits[0], `${key} (file name)`);
  }
  if (/icons\.svg#/.test(src)) require_('icons.svg', `${key} (<use>)`);
}

// ---------------- compare ----------------

const lists = readSwLists();
const shell = new Set(lists.SHELL.map(normLocal));
const cdnLocal = new Set(lists.CDN.filter((u) => !isRemote(u)).map(normLocal));
const cdnRemote = new Set(lists.CDN.filter(isRemote));

for (const m of entryModules) await crawlModule(m, 'index.html');

// the service worker's install-time collect(): every .svg/.png/.mp3 string in
// the three manifests goes into the bulk cache
const collected = new Set();
for (const manifest of ['assets/sprunki/sprites.json', 'assets/sprunki/sounds/sounds.json', 'assets/kits/kits.json']) {
  if (!exists(manifest)) continue;
  (function walk(node) {
    if (typeof node === 'string') { if (/\.(svg|png|mp3)$/.test(node)) collected.add(normLocal(node)); }
    else if (node && typeof node === 'object') Object.values(node).forEach(walk);
  })(JSON.parse(read(manifest)));
}

const missingShell = [];
const missingCdn = [];
for (const [key, from] of need) {
  const who = [...from].slice(0, 3).join(', ');
  if (isRemote(key)) {
    if (!cdnRemote.has(key)) missingCdn.push(`${key}\n      needed by ${who}`);
    continue;
  }
  if (PRIVATE.test(key)) continue;
  if (key !== '' && !exists(key)) { problems.push(`${who} references ${key}, which does not exist`); continue; }
  if (key === '' || CODE.test(key)) {
    if (!shell.has(key)) missingShell.push(`${key || './'}\n      needed by ${who}`);
  } else if (!shell.has(key) && !cdnLocal.has(key) && !collected.has(key)) {
    missingShell.push(`${key}\n      needed by ${who} (media: SHELL or CDN)`);
  }
}

for (const p of shell) {
  if (PRIVATE.test(p)) problems.push(`SHELL lists private kit file ${p}`);
  else if (p !== '' && !exists(p)) problems.push(`SHELL lists ${p}, which does not exist — the install would fail`);
}
for (const p of cdnLocal) {
  if (PRIVATE.test(p)) problems.push(`CDN lists private kit file ${p}`);
  else if (!exists(p)) problems.push(`CDN lists ${p}, which does not exist`);
}
for (const p of collected) {
  if (!exists(p)) warnings.push(`the sprite/sound manifests name ${p}, which does not exist (bulk cache will 404)`);
}
for (const p of shell) if (!need.has(p)) warnings.push(`SHELL entry ./${p} is not referenced by anything found (stale?)`);
for (const u of cdnRemote) if (!need.has(u)) warnings.push(`CDN entry ${u} is not imported by anything (stale?)`);
for (const p of cdnLocal) if (!need.has(p)) warnings.push(`CDN entry ./${p} is not referenced by anything found (stale?)`);

// ---------------- report ----------------

const localNeeds = [...need.keys()].filter((k) => !isRemote(k)).length;
const remoteNeeds = [...need.keys()].filter(isRemote).length;
console.log(`sw.js ${lists.VERSION}: SHELL ${lists.SHELL.length}, CDN ${lists.CDN.length}`);
console.log(`app needs: ${localNeeds} local files, ${remoteNeeds} CDN modules, ${collected.size} manifest assets (collected at install)`);
if (missingShell.length) console.log(`\nMISSING from SHELL (${missingShell.length}):\n  ${missingShell.join('\n  ')}`);
if (missingCdn.length) console.log(`\nMISSING from CDN (${missingCdn.length}):\n  ${missingCdn.join('\n  ')}`);
if (problems.length) console.log(`\nPROBLEMS (${problems.length}):\n  ${problems.join('\n  ')}`);
if (warnings.length) console.log(`\nwarnings (${warnings.length}):\n  ${warnings.join('\n  ')}`);

const failed = missingShell.length + missingCdn.length + problems.length > 0;
console.log(failed ? '\nFAIL: sw.js does not cover the app.' : '\nOK: sw.js covers every file the app needs.');
process.exit(failed ? 1 : 0);
