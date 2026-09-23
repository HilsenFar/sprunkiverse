// ============================================================
//  Persistent store — settings now, mode saves from wave 2
//  JSON in localStorage under 'sprunkiverse:v1:<key>'. The v1 in
//  the prefix is the migration hook: a v2 reads v1 once and moves on.
// ============================================================

const PREFIX = 'sprunkiverse:v1:';
const WRITE_DELAY = 300;   // ms: slider drags and per-frame updates coalesce into one write

// localStorage can be missing, blocked (Safari private mode, sandboxed
// iframes, storage-disabled policies) or throw on first touch. Every access
// goes through try/catch, and the in-memory copy below keeps the session
// consistent when the disk never answers.
let disk = null;
try {
  disk = globalThis.localStorage ?? null;
  disk?.getItem(PREFIX + 'probe');
} catch { disk = null; }

// key -> serialized JSON (string) or null for "removed". The value is
// serialized at set() time, so a caller that mutates its object afterwards
// cannot change what was saved, and get() always hands out a fresh copy.
const mem = new Map();
const dirty = new Set();
let timer = null;

function readRaw(key) {
  if (mem.has(key)) return mem.get(key);
  let raw = null;
  try { raw = disk?.getItem(PREFIX + key) ?? null; } catch { raw = null; }
  mem.set(key, raw);
  return raw;
}

function flush() {
  clearTimeout(timer);
  timer = null;
  for (const key of dirty) {
    const raw = mem.get(key);
    try {
      if (raw === null || raw === undefined) disk?.removeItem(PREFIX + key);
      else disk?.setItem(PREFIX + key, raw);
    } catch { /* quota or blocked storage: the memory copy still serves this session */ }
  }
  dirty.clear();
}

function schedule(key) {
  dirty.add(key);
  if (timer === null) timer = setTimeout(flush, WRITE_DELAY);
}

export const store = {
  /** The stored value, or `fallback` when there is none or it cannot be parsed. */
  get(key, fallback = undefined) {
    const raw = readRaw(key);
    if (raw === null || raw === undefined) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  },

  /** Saves a JSON-serializable value (debounced). Returns false if it could not be serialized. */
  set(key, value) {
    let raw;
    try { raw = JSON.stringify(value); } catch { return false; }
    if (raw === undefined) return false;   // undefined / functions: nothing to keep
    mem.set(key, raw);
    schedule(key);
    return true;
  },

  /** Read-modify-write: fn gets the current value (or `fallback`) and returns the new one. */
  update(key, fn, fallback = undefined) {
    let next;
    try { next = fn(this.get(key, fallback)); } catch (e) { console.warn('store.update', key, e); return this.get(key, fallback); }
    this.set(key, next);
    return next;
  },

  remove(key) {
    mem.set(key, null);
    schedule(key);
  },

  /** Writes pending changes now (the page is about to go away). */
  flush,

  /** false when nothing survives a reload (blocked storage) — the UI may say so. */
  get persistent() { return disk !== null; },
};

// Mobile browsers kill backgrounded tabs without an unload event: pagehide and
// the switch to hidden are the last reliable moments to write.
if (typeof document !== 'undefined') {
  // Another tab of the game wrote a key: forget our copy (unless we hold an
  // unwritten change of our own), so the next read sees theirs instead of
  // handing out, and later re-saving, a stale one.
  addEventListener('storage', (e) => {
    if (e.storageArea !== disk || !e.key?.startsWith(PREFIX)) return;
    const key = e.key.slice(PREFIX.length);
    if (!dirty.has(key)) mem.delete(key);
  });
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
}
