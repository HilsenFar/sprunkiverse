// ============================================================
//  STUDIO mix codes: a whole mix in ten characters, for links
//  (#studio=s2:06a-7J-) and for the saved last mix.
//
//    s2:06a-7J-
//    |+-- phase 1-4, the one the player chose (BLACK darkens it again on load)
//    +--- kit: s = SPRUNKI (the original recordings), y = SYNTH
//    then the seven slots, left to right: '-' empty, 0-9 a-j a performer
//    of the studio cast (by cast order), A-T the same performer muted.
//
//  Custom kits (assets/loops) are private: their loops exist only on the
//  owner's machine, so they are never encoded. A mix on one of them encodes
//  as the SPRUNKI kit with an empty stage, and any kit letter this build does
//  not know decodes to SPRUNKI too.
// ============================================================

const PLAY = '0123456789abcdefghij';
const MUTE = 'ABCDEFGHIJKLMNOPQRST';
const KIT_LETTER = { sprunki: 's', classic: 'y' };

/** The kits a code can carry: the built-in ones, never a private kit id. */
export const isSharedKit = (kit) => Object.hasOwn(KIT_LETTER, kit);

/**
 * @param {{kit: string, phase: number, slots: Array<{id: string, muted: boolean}|null>}} mix
 * @param {string[]} castIds  the studio cast, in card order
 */
export function encodeMix({ kit, phase, slots }, castIds, slotCount = 7) {
  const shared = isSharedKit(kit);
  const p = Math.min(4, Math.max(1, Math.round(phase) || 1));
  const seen = new Set();
  let s = '';
  for (let i = 0; i < slotCount; i++) {
    const sl = slots?.[i];
    const n = shared && sl ? castIds.indexOf(sl.id) : -1;
    if (n < 0 || n >= PLAY.length || seen.has(sl.id)) { s += '-'; continue; }
    seen.add(sl.id);
    s += (sl.muted ? MUTE : PLAY)[n];
  }
  return `${shared ? KIT_LETTER[kit] : 's'}${p}:${s}`;
}

/** A code back into { kit, phase, slots }, or null when it is not one. */
export function decodeMix(code, castIds, slotCount = 7) {
  if (typeof code !== 'string') return null;
  const m = /^([a-z])([1-4]):([-0-9A-Za-z]{1,16})$/.exec(code.trim());
  if (!m) return null;
  const slots = new Array(slotCount).fill(null);
  const seen = new Set();
  [...m[3]].slice(0, slotCount).forEach((c, i) => {
    let n = PLAY.indexOf(c), muted = false;
    if (n < 0) { n = MUTE.indexOf(c); muted = n >= 0; }
    const id = n >= 0 ? castIds[n] : undefined;
    if (!id || seen.has(id)) return;     // one of each performer, like the stage itself
    seen.add(id);
    slots[i] = { id, muted };
  });
  return { kit: m[1] === 'y' ? 'classic' : 'sprunki', phase: +m[2], slots };
}
