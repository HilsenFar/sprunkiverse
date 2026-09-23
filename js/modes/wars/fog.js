// ============================================================
//  SPRUNKI WARS — fog of war (HARD and SPRUNKED only; it costs
//  readability, so EASY and NORMAL play with the whole field lit).
//
//  A coarse grid (4-u cells) of what YOUR BAND can see right now and has
//  ever seen. The mode feeds it sight circles ~5x/s; enemy units outside
//  sight are hidden, enemy buildings stay on the map once explored (the
//  AoE convention). The dark overlay is ONE extra draw: a transparent copy
//  of the ground mesh (same geometry, never disposed here) whose alphaMap is
//  the grid, so the fog hugs the terrain and never darkens units or
//  buildings. Cells ease toward their target so edges glide instead of
//  popping.
// ============================================================
import * as THREE from 'three';

const A_UNSEEN = 0.8;      // overlay alpha, never explored
const A_EXPLORED = 0.46;   // explored, not in sight right now
const EASE = 8;            // 1/s, how fast a cell's darkness follows its target

export class FogOfWar {
  constructor({ bx, bz, cell = 4 }) {
    this.cell = cell;
    this.w = Math.ceil((2 * bx) / cell);
    this.h = Math.ceil((2 * bz) / cell);
    this.gx = (this.w * cell) / 2;       // the grid's half extents (>= the field's)
    this.gz = (this.h * cell) / 2;
    const n = this.w * this.h;
    this.visible = new Uint8Array(n);
    this.explored = new Uint8Array(n);
    this.alpha = new Float32Array(n);
    // row j covers z = gz - (j + 0.5) * cell: row 0 is YOUR end of the field
    this.data = new Uint8Array(n * 4);
    this.tex = new THREE.DataTexture(this.data, this.w, this.h, THREE.RGBAFormat);
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;
    this.tex.wrapS = this.tex.wrapT = THREE.ClampToEdgeWrapping;
    this.enabled = false;
    this.mesh = null;
    this._img = null;
    this.reset();
  }

  /** Grid index of a field point, or -1 outside the grid. */
  index(x, z) {
    const i = Math.floor((x + this.gx) / this.cell);
    const j = Math.floor((this.gz - z) / this.cell);
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) return -1;
    return j * this.w + i;
  }

  /** True when the player can see (x, z) right now. Always true with the fog off. */
  visibleAt(x, z) {
    if (!this.enabled) return true;
    const k = this.index(x, z);
    return k >= 0 && this.visible[k] === 1;
  }

  exploredAt(x, z) {
    if (!this.enabled) return true;
    const k = this.index(x, z);
    return k >= 0 && this.explored[k] === 1;
  }

  reset() {
    this.visible.fill(0);
    this.explored.fill(0);
    this.alpha.fill(A_UNSEEN);
    this._write();
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (this.mesh) this.mesh.visible = this.enabled;
  }

  /**
   * Recompute sight. `sources` yields { x, z, r } circles (the player's
   * units and buildings); dt eases the overlay toward the new state.
   */
  update(sources, dt) {
    if (!this.enabled) return;
    const { w, h, cell, visible, explored } = this;
    visible.fill(0);
    for (const s of sources) {
      const r2 = s.r * s.r;
      const i0 = Math.max(0, Math.floor((s.x - s.r + this.gx) / cell));
      const i1 = Math.min(w - 1, Math.floor((s.x + s.r + this.gx) / cell));
      const j0 = Math.max(0, Math.floor((this.gz - s.z - s.r) / cell));
      const j1 = Math.min(h - 1, Math.floor((this.gz - s.z + s.r) / cell));
      for (let j = j0; j <= j1; j++) {
        const cz = this.gz - (j + 0.5) * cell - s.z;
        for (let i = i0; i <= i1; i++) {
          const cx = -this.gx + (i + 0.5) * cell - s.x;
          if (cx * cx + cz * cz <= r2) { const k = j * w + i; visible[k] = 1; explored[k] = 1; }
        }
      }
    }
    const f = 1 - Math.exp(-EASE * dt);
    for (let k = 0; k < visible.length; k++) {
      const target = visible[k] ? 0 : explored[k] ? A_EXPLORED : A_UNSEEN;
      this.alpha[k] += (target - this.alpha[k]) * f;
    }
    this._write();
  }

  _write() {
    const d = this.data;
    for (let k = 0; k < this.alpha.length; k++) {
      const a = Math.round(this.alpha[k] * 255);
      d[k * 4] = a; d[k * 4 + 1] = a; d[k * 4 + 2] = a; d[k * 4 + 3] = 255;
    }
    this.tex.needsUpdate = true;
    this._imgDirty = true;
  }

  /**
   * The dark overlay: a transparent twin of `ground` sharing its geometry.
   * `size` is the ground plane's edge length (a square PlaneGeometry laid
   * flat), used to map its UVs onto the grid. Call again if the ground mesh
   * is ever replaced.
   */
  attach(scene, ground, size) {
    if (this.mesh) { this.mesh.parent?.remove(this.mesh); this.mesh.material.dispose(); }
    const t = this.tex;
    t.repeat.set(size / (2 * this.gx), size / (2 * this.gz));
    t.offset.set((this.gx - size / 2) / (2 * this.gx), (this.gz - size / 2) / (2 * this.gz));
    const mat = new THREE.MeshBasicMaterial({
      color: 0x03040a, transparent: true, alphaMap: t, depthWrite: false, fog: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.Mesh(ground.geometry, mat);
    this.mesh.position.copy(ground.position);
    this.mesh.quaternion.copy(ground.quaternion);
    this.mesh.scale.copy(ground.scale);
    this.mesh.renderOrder = 1;
    this.mesh.userData.noShadow = true;
    this.mesh.userData.noAO = true;
    this.mesh.visible = this.enabled;
    scene.add(this.mesh);
  }

  /** The grid as a minimap overlay (THE STATIC's end on top). Cached per update. */
  minimapImage() {
    if (typeof ImageData === 'undefined') return null;
    if (!this._img) this._img = new ImageData(this.w, this.h);
    if (!this._imgDirty) return this._img;
    const px = this._img.data;
    for (let j = 0; j < this.h; j++) {
      const row = this.h - 1 - j;          // flip: minimap top = far (negative z)
      for (let i = 0; i < this.w; i++) {
        const k = j * this.w + i, o = (row * this.w + i) * 4;
        px[o] = 3; px[o + 1] = 4; px[o + 2] = 10;
        px[o + 3] = Math.round(this.alpha[k] * 235);
      }
    }
    this._imgDirty = false;
    return this._img;
  }

  /** Explored cells as a compact base64 bitfield (the match save). */
  saveExplored() {
    const bytes = new Uint8Array(Math.ceil(this.explored.length / 8));
    for (let k = 0; k < this.explored.length; k++) if (this.explored[k]) bytes[k >> 3] |= 1 << (k & 7);
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
  }

  loadExplored(str) {
    if (typeof str !== 'string') return;
    let s;
    try { s = atob(str); } catch { return; }
    for (let k = 0; k < this.explored.length; k++) {
      const b = s.charCodeAt(k >> 3) || 0;
      this.explored[k] = (b >> (k & 7)) & 1;
      this.alpha[k] = this.explored[k] ? A_EXPLORED : A_UNSEEN;
    }
    this._write();
  }

  dispose() {
    if (this.mesh) { this.mesh.parent?.remove(this.mesh); this.mesh.material.dispose(); this.mesh = null; }
    this.tex.dispose();
  }
}
