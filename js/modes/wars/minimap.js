// ============================================================
//  SPRUNKI WARS — minimap. A 2D canvas in #hud-wars, redrawn at
//  ~8 Hz from the sim's own lists (no second 3D render): the two halves,
//  beat nodes sized by what is left, buildings, unit dots, the camera's
//  ground footprint and red "under attack" pings. THE STATIC's half is
//  at the top, as seen from the default camera.
//  The mode owns input: toWorld() turns a pointer into field coordinates.
// ============================================================

const PING_LIFE = 2;       // s a ping ring stays up
const MAX_PINGS = 6;

export class Minimap {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ bx:number, bz:number, colors:{player:string, enemy:string} }} opts
   */
  constructor(canvas, { bx, bz, colors }) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.bx = bx;
    this.bz = bz;
    this.colors = colors;
    this.pings = [];
    this._w = 0; this._h = 0; this._dpr = 1;
    this._fogCanvas = null;
  }

  /** Match the backing store to the CSS size (call on resize / show). */
  fit() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (w !== this.canvas.width || h !== this.canvas.height) {
      this.canvas.width = w; this.canvas.height = h;
    }
    this._w = w; this._h = h; this._dpr = dpr;
    this._cssW = r.width; this._cssH = r.height; this._left = r.left; this._top = r.top;
    return true;
  }

  // field (x, z) <-> backing-store pixels; z = -bz (THE STATIC) is the top edge
  mx(x) { return ((x + this.bx) / (2 * this.bx)) * this._w; }
  my(z) { return ((z + this.bz) / (2 * this.bz)) * this._h; }

  /** Client pointer -> field { x, z } (clamped to the field). */
  toWorld(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const v = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    return { x: (u * 2 - 1) * this.bx, z: (v * 2 - 1) * this.bz };
  }

  ping(x, z) {
    this.pings.push({ x, z, t: 0 });
    if (this.pings.length > MAX_PINGS) this.pings.shift();
  }

  clear() { this.pings.length = 0; }

  /**
   * state: {
   *   dt, nodes:[{x,z,frac}], buildings:[{x,z,r,enemy,main}], units:[{x,z,enemy,sel}],
   *   footprint:[[x,z]x4] | null, fog: FogOfWar | null, gates:[[x,z]] | null
   * }
   */
  draw(s) {
    if (!this._w && !this.fit()) return;
    const g = this.g, W = this._w, H = this._h, k = this._dpr;
    g.clearRect(0, 0, W, H);

    // halves: the Static's red top, your cyan bottom, a neutral strip between
    g.fillStyle = '#0a0d18';
    g.fillRect(0, 0, W, H);
    g.globalAlpha = 0.16;
    g.fillStyle = this.colors.enemy; g.fillRect(0, 0, W, this.my(-30));
    g.fillStyle = this.colors.player; g.fillRect(0, this.my(30), W, H - this.my(30));
    g.globalAlpha = 1;

    // fog of war: the grid blown up with smoothing (one drawImage)
    if (s.fog?.enabled) {
      const img = s.fog.minimapImage();
      if (img) {
        if (!this._fogCanvas) this._fogCanvas = document.createElement('canvas');
        const fc = this._fogCanvas;
        if (fc.width !== img.width || fc.height !== img.height) { fc.width = img.width; fc.height = img.height; }
        fc.getContext('2d').putImageData(img, 0, 0);
        g.imageSmoothingEnabled = true;
        const f = s.fog;
        g.drawImage(fc, this.mx(-f.gx), this.my(-f.gz), this.mx(f.gx) - this.mx(-f.gx), this.my(f.gz) - this.my(-f.gz));
      }
    }

    // gates (STATIC STORM)
    if (s.gates) {
      g.strokeStyle = this.colors.enemy; g.lineWidth = 1.5 * k;
      for (const [x, z] of s.gates) {
        g.beginPath(); g.arc(this.mx(x), this.my(z), 4 * k, Math.PI, 0); g.stroke();
      }
    }

    // beat nodes: circle area follows what is left, grey once dry
    for (const n of s.nodes) {
      const r = (1.6 + 2.6 * Math.sqrt(Math.max(0, n.frac))) * k;
      g.fillStyle = n.frac > 0 ? '#9fd8ff' : '#3a4150';
      g.beginPath(); g.arc(this.mx(n.x), this.my(n.z), r, 0, Math.PI * 2); g.fill();
    }

    // buildings
    for (const b of s.buildings) {
      const half = Math.max(2.5 * k, (b.r / (2 * this.bx)) * W * 1.1);
      g.fillStyle = b.enemy ? this.colors.enemy : this.colors.player;
      g.fillRect(this.mx(b.x) - half, this.my(b.z) - half, half * 2, half * 2);
      if (b.main) {
        g.strokeStyle = '#ffffff'; g.lineWidth = 1 * k;
        g.strokeRect(this.mx(b.x) - half, this.my(b.z) - half, half * 2, half * 2);
      }
    }

    // units: 2-px dots, selected ones white
    const d = Math.max(2, Math.round(1.5 * k));
    for (const u of s.units) {
      g.fillStyle = u.sel ? '#ffffff' : u.enemy ? this.colors.enemy : this.colors.player;
      g.fillRect(this.mx(u.x) - d / 2, this.my(u.z) - d / 2, u.big ? d * 2 : d, u.big ? d * 2 : d);
    }

    // camera footprint
    if (s.footprint) {
      g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 1 * k;
      g.beginPath();
      s.footprint.forEach(([x, z], i) => (i ? g.lineTo(this.mx(x), this.my(z)) : g.moveTo(this.mx(x), this.my(z))));
      g.closePath(); g.stroke();
    }

    // pings
    for (let i = this.pings.length - 1; i >= 0; i--) {
      const p = this.pings[i];
      p.t += s.dt;
      if (p.t >= PING_LIFE) { this.pings.splice(i, 1); continue; }
      const f = p.t / PING_LIFE;
      g.strokeStyle = `rgba(255,77,109,${(1 - f).toFixed(3)})`;
      g.lineWidth = 2 * k;
      g.beginPath(); g.arc(this.mx(p.x), this.my(p.z), (4 + 14 * f) * k, 0, Math.PI * 2); g.stroke();
    }

    // frame
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1 * k;
    g.strokeRect(0.5 * k, 0.5 * k, W - k, H - k);
  }
}
