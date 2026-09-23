// ============================================================
//  STUDIO EQ wall — an LED spectrum meter behind the line-up.
//
//  Each column is one log-spaced band (the bins of the band averaged, not a
//  single bin), with instant attack, a steady release and a peak-hold cap
//  that hangs for a moment and then falls: it reads like a real meter
//  instead of flickering. One InstancedMesh, colours only.
// ============================================================
import * as THREE from 'three';

const RELEASE = 9;         // rows per second a bar falls
const PEAK_HOLD = 0.25;    // s a cap hangs before falling
const PEAK_FALL = 1 / 0.12;   // rows per second a cap falls
const LO_BIN = 1.5, HI_BIN = 220;   // ~70 Hz … ~10 kHz at 48 kHz / fftSize 1024

const _col = new THREE.Color();
const _dark = new THREE.Color();

export class EqWall {
  constructor(scene, { cols = 26, rows = 11 } = {}) {
    this.cols = cols;
    this.rows = rows;
    const box = new THREE.BoxGeometry(0.4, 0.4, 0.4);
    const mesh = this.mesh = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial(), cols * rows);
    // LED-strip proportions: keep the reactive wall low so the mod's own
    // backdrop wall reads clearly behind the lineup
    mesh.scale.set(0.9, 0.45, 1);
    mesh.position.y = -0.15;
    mesh.userData.noShadow = true;
    const dummy = new THREE.Object3D();
    _dark.set(0x0a0b16);
    let idx = 0;
    for (let cx = 0; cx < cols; cx++) {
      for (let ry = 0; ry < rows; ry++) {
        dummy.position.set((cx - (cols - 1) / 2) * 0.52, 0.6 + ry * 0.52, -13.8);
        dummy.updateMatrix();
        mesh.setMatrixAt(idx, dummy.matrix);
        mesh.setColorAt(idx, _dark);
        idx++;
      }
    }
    scene.add(mesh);
    this.level = new Float32Array(cols);    // bar height, rows
    this.peak = new Float32Array(cols);     // cap height, rows
    this.hold = new Float32Array(cols);     // s left before the cap falls
    this._edges = null;
    this._edgesFor = 0;
  }

  // band edges for a spectrum of n bins: log-spaced, every band >= 1 bin
  _bands(n) {
    if (this._edgesFor === n) return this._edges;
    const hi = Math.min(n - 1, HI_BIN);
    const e = new Int32Array(this.cols + 1);
    for (let c = 0; c <= this.cols; c++) e[c] = Math.round(LO_BIN * Math.pow(hi / LO_BIN, c / this.cols));
    for (let c = 1; c <= this.cols; c++) e[c] = Math.max(e[c], e[c - 1] + 1);
    this._edges = e;
    this._edgesFor = n;
    return e;
  }

  /**
   * @param {number} dt
   * @param {Uint8Array|null} spectrum  analyser bins (null = silence)
   * @param {{hue:number, span:number, dim:number, dark:number, t:number}} look
   */
  update(dt, spectrum, { hue, span, dim, dark, t }) {
    const { cols, rows, level, peak, hold, mesh } = this;
    const e = spectrum ? this._bands(spectrum.length) : null;
    _dark.set(dark);
    let idx = 0;
    for (let cx = 0; cx < cols; cx++) {
      let v = 0;
      if (e) {
        let sum = 0;
        const a = e[cx], b = Math.min(e[cx + 1], spectrum.length);
        for (let i = a; i < b; i++) sum += spectrum[i];
        // averaging flattens the thin top bands, so lift them a little
        v = (sum / Math.max(1, b - a) / 255) * 1.15 * (0.92 + 0.3 * cx / cols);
      }
      const now = Math.min(rows, v * rows);
      level[cx] = Math.max(now, level[cx] - RELEASE * dt);
      if (level[cx] >= peak[cx]) { peak[cx] = level[cx]; hold[cx] = PEAK_HOLD; }
      else if (hold[cx] > 0) hold[cx] -= dt;
      else peak[cx] = Math.max(0, peak[cx] - PEAK_FALL * dt);

      const lit = level[cx];
      const cap = peak[cx] > 0.6 ? Math.min(rows - 1, Math.floor(peak[cx])) : -1;
      const h = (hue + (cx / cols) * span + t * 0.02 * dim) % 1;
      for (let ry = 0; ry < rows; ry++) {
        if (ry < lit) {
          _col.setHSL(h, 0.9, (ry >= lit - 1.3 ? 0.72 : 0.45) * dim);
          mesh.setColorAt(idx, _col);
        } else if (ry === cap) {
          _col.setHSL(h, 0.35, 0.8 * dim);
          mesh.setColorAt(idx, _col);
        } else {
          mesh.setColorAt(idx, _dark);
        }
        idx++;
      }
    }
    mesh.instanceColor.needsUpdate = true;
  }
}
