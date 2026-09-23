// ============================================================
//  SPRUNKI WORLD — the island's secrets
//
//  · Sound Cards: one per Sprunki, twenty in all, left at the
//    island's landmarks. Picking one up plays two seconds of that
//    character's original recording and shows who they are.
//    BLACK's and GRAY's cards only show at night.
//  · Echo orbs: THE ECHO HUNT's five night-only orbs. Each one
//    plays a bar of BLACK's original horror loop where it lay.
//  · OneShots: the player for those snippets. The recordings are
//    the ones the Studio's SPRUNKI kit uses (assets/sprunki/sounds,
//    precached); decoded on demand, the last few kept.
// ============================================================
import * as THREE from 'three';
import { makeLightCone } from '../../core/utils.js';

export const CAT_COLOR = { beat: 0xff8c42, effect: 0xb8a4ff, melody: 0x4dd8ff, voice: 0xff6fa5 };

// ---------------- one-shot player ----------------

export class OneShots {
  constructor(audio) {
    this.audio = audio;
    this._man = null;
    this._bufs = new Map();        // "id:kind" -> AudioBuffer, least recently used first
  }

  _manifest() {
    this._man ??= fetch('assets/sprunki/sounds/sounds.json')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    return this._man;
  }

  async _buffer(id, kind) {
    const key = `${id}:${kind}`;
    const hit = this._bufs.get(key);
    if (hit) { this._bufs.delete(key); this._bufs.set(key, hit); return hit; }
    const man = await this._manifest();
    const url = man?.sounds?.[id]?.[kind];
    if (!url || !this.audio.ctx) return null;
    const r = await fetch(url);
    if (!r.ok) return null;
    const buf = await this.audio.ctx.decodeAudioData(await r.arrayBuffer());
    this._bufs.set(key, buf);
    while (this._bufs.size > 3) this._bufs.delete(this._bufs.keys().next().value);
    return buf;
  }

  /** Warm a snippet (decode ahead) without playing it. */
  prefetch(id, kind = 'normal') { this._buffer(id, kind).catch(() => {}); }

  /**
   * Play the first `dur` seconds of a character's original recording on the
   * music bus. Resolves true when it started.
   */
  async play(id, { kind = 'normal', dur = 2, gain = 0.75, fade = 0.35 } = {}) {
    const A = this.audio;
    try {
      const buf = await this._buffer(id, kind);
      if (!buf || !A.ctx || A.ctx.state !== 'running' || !A.musicBus) return false;
      const ctx = A.ctx;
      const t = ctx.currentTime + 0.02;
      const len = Math.min(dur, buf.duration);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.02);
      g.gain.setValueAtTime(gain, Math.max(t + 0.02, t + len - fade));
      g.gain.linearRampToValueAtTime(0.0001, t + len);
      src.connect(g); g.connect(A.musicBus);
      src.start(t);
      src.stop(t + len + 0.05);
      src.onended = () => { try { g.disconnect(); } catch { /* gone */ } };
      return true;
    } catch (e) {
      console.warn('one-shot', id, kind, e);
      return false;
    }
  }
}

// ---------------- sound cards ----------------

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export class SoundCards {
  /**
   * @param scene
   * @param items [{ id, cat, pos: Vector3 (ground point), night: bool }]
   */
  constructor(scene, items) {
    const geo = new THREE.BoxGeometry(0.5, 0.7, 0.05);
    this.items = items.map((it, k) => ({ ...it, taken: false, phase: k * 0.7 }));
    this.meshes = {};
    for (const cat of Object.keys(CAT_COLOR)) {
      const list = this.items.filter((it) => it.cat === cat);
      if (!list.length) continue;
      const mat = new THREE.MeshStandardMaterial({
        color: CAT_COLOR[cat], emissive: CAT_COLOR[cat], emissiveIntensity: 1.4, roughness: 0.35, metalness: 0.15,
      });
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;   // twenty cards across the island; the bounds would be the island
      list.forEach((it, i) => { it.mesh = mesh; it.index = i; });
      scene.add(mesh);
      this.meshes[cat] = mesh;
    }
    this.count = this.items.length;
    this._meshList = Object.values(this.meshes);   // walked every frame
  }

  /** ids already collected (from a save). */
  setTaken(ids) {
    const set = new Set(ids);
    for (const it of this.items) it.taken = set.has(it.id);
  }

  get takenCount() { return this.items.reduce((n, it) => n + (it.taken ? 1 : 0), 0); }

  /**
   * Spin and bob the cards; return the id of a card JASON just walked into,
   * or null. Night-only cards (BLACK, GRAY) exist only after dark.
   */
  update(t, player, night) {
    let picked = null;
    for (const it of this.items) {
      const shown = !it.taken && (!it.night || night);
      if (shown && !picked && it.pos.distanceToSquared(player) < 2.2 * 2.2
        && Math.abs(player.y + 0.9 - (it.pos.y + 1.1)) < 1.6) {
        it.taken = true;
        picked = it.id;
      }
      const vis = !it.taken && (!it.night || night);
      _p.set(it.pos.x, it.pos.y + 1.1 + Math.sin(t * 2 + it.phase) * 0.12, it.pos.z);
      _q.setFromAxisAngle(_up, t * 1.6 + it.phase);
      _s.setScalar(vis ? 1 : 0);
      it.mesh.setMatrixAt(it.index, _m.compose(_p, _q, _s));
    }
    for (const mesh of this._meshList) mesh.instanceMatrix.needsUpdate = true;
    return picked;
  }
}

// ---------------- the echo orbs ----------------

export class EchoOrbs {
  /** @param spots Vector3[] ground points */
  constructor(scene, spots) {
    const orbMat = new THREE.MeshStandardMaterial({
      color: 0x050507, roughness: 0.18, metalness: 0.7, emissive: 0xdfe6ff, emissiveIntensity: 0.18,
    });
    const orbGeo = new THREE.SphereGeometry(0.42, 18, 14);
    this.orbs = spots.map((pos) => {
      const g = new THREE.Group();
      g.position.copy(pos);
      const orb = new THREE.Mesh(orbGeo, orbMat);
      orb.position.y = 1;
      g.add(orb);
      // a pale beam, only visible in the dark: the way to find them. Built
      // like the beat-orbs' beams: flipped, so the tip sits on the orb and
      // the bright wide end opens 50 m up, where it shows over the trees.
      const beam = makeLightCone(0xe8eeff, 0.06, 1.3, 50);
      beam.position.y = 25.5;
      beam.rotation.x = Math.PI;
      g.add(beam);
      g.visible = false;
      scene.add(g);
      return { group: g, orb, beam, taken: false };
    });
  }

  setTaken(flags) { this.orbs.forEach((o, i) => { o.taken = !!flags?.[i]; }); }

  /** Show while the hunt runs at night; returns the index JASON touched, or -1. */
  update(dt, t, player, active, night) {
    let hit = -1;
    for (let i = 0; i < this.orbs.length; i++) {
      const o = this.orbs[i];
      const vis = active && night && !o.taken;
      o.group.visible = vis;
      if (!vis) continue;
      o.orb.position.y = 1 + Math.sin(t * 1.7 + i) * 0.25;
      o.orb.rotation.y += dt * 0.6;
      o.beam.material.uniforms.uTime.value = t;
      if (hit < 0 && o.group.position.distanceTo(player) < 2.4) { o.taken = true; o.group.visible = false; hit = i; }
    }
    return hit;
  }
}
