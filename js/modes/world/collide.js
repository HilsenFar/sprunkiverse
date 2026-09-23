// ============================================================
//  SPRUNKI WORLD — what you can walk on and what you bump into
//
//  Ground: the analytic terrain height, raised by walkable
//  platforms (the stage top and its steps, the pier deck).
//  Solids: circles (trunks, posts, rocks) and oriented boxes
//  (houses, stalls, speakers) in a uniform 8 m grid; a mover is
//  pushed out along the contact normal, so it slides along walls
//  instead of stopping dead.
//
//  Every solid prop a build function adds should register here
//  (addCircle / addBox), or JASON and the villagers walk through it.
// ============================================================

const CELL = 8;
// Movers are looked up in their own cell only, so every solid is filed in
// each cell within its reach PLUS the largest mover radius.
const MOVER_MAX_R = 0.6;

export class Collision {
  /** @param {(x:number, z:number) => number} heightFn terrain height */
  constructor(heightFn) {
    this.heightFn = heightFn;
    this.grid = new Map();         // "ix,iz" -> shapes
    this.platforms = [];
    this._stamp = 0;
  }

  _cells(minX, maxX, minZ, maxZ, fn) {
    for (let ix = Math.floor(minX / CELL); ix <= Math.floor(maxX / CELL); ix++) {
      for (let iz = Math.floor(minZ / CELL); iz <= Math.floor(maxZ / CELL); iz++) fn(`${ix},${iz}`);
    }
  }

  _insert(s, reach) {
    reach += MOVER_MAX_R;
    this._cells(s.x - reach, s.x + reach, s.z - reach, s.z + reach, (k) => {
      let list = this.grid.get(k);
      if (!list) this.grid.set(k, list = []);
      list.push(s);
    });
    return s;
  }

  /** A round solid (tree trunk, post, rock). */
  addCircle(x, z, r, tag = '') {
    return this._insert({ kind: 'circle', x, z, r, tag, seen: 0 }, r);
  }

  /**
   * A box solid centred on (x, z) with half extents hx / hz, turned by `rot`
   * (the object's rotation.y, so a house group's own value fits). `top` (world
   * y) makes it block the camera's view below that height too.
   */
  addBox(x, z, hx, hz, rot = 0, tag = '', top = -Infinity) {
    return this._insert({ kind: 'box', x, z, hx, hz, c: Math.cos(rot), s: Math.sin(rot), tag, top, seen: 0 }, Math.hypot(hx, hz));
  }

  /** Is the point inside a box that blocks the view (a house, a stall)? */
  blocksView(x, y, z) {
    const list = this.grid.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`);
    if (!list) return false;
    for (const s of list) {
      if (s.kind !== 'box' || y > s.top) continue;
      const dx = x - s.x, dz = z - s.z;
      const lx = dx * s.c - dz * s.s, lz = dx * s.s + dz * s.c;
      if (Math.abs(lx) <= s.hx + 0.2 && Math.abs(lz) <= s.hz + 0.2) return true;
    }
    return false;
  }

  /** A walkable surface: { kind:'circle', x, z, r, top } or { kind:'box', x, z, hx, hz, rot, top }. */
  addPlatform(p) {
    const q = { ...p };
    if (q.kind === 'box') { q.c = Math.cos(q.rot ?? 0); q.s = Math.sin(q.rot ?? 0); }
    this.platforms.push(q);
    return q;
  }

  /** Height a foot stands at: terrain, or a platform top where that is higher. */
  groundAt(x, z) {
    let h = this.heightFn(x, z);
    for (const p of this.platforms) {
      if (p.top <= h) continue;
      const dx = x - p.x, dz = z - p.z;
      if (p.kind === 'circle') {
        if (dx * dx + dz * dz <= p.r * p.r) h = p.top;
      } else {
        const lx = dx * p.c - dz * p.s, lz = dx * p.s + dz * p.c;
        if (Math.abs(lx) <= p.hx && Math.abs(lz) <= p.hz) h = p.top;
      }
    }
    return h;
  }

  /**
   * Push a mover of radius r out of every solid it overlaps. Mutates pos
   * (x/z only) and returns true when anything pushed.
   */
  resolve(pos, r) {
    const list = this.grid.get(`${Math.floor(pos.x / CELL)},${Math.floor(pos.z / CELL)}`);
    if (!list) return false;
    const stamp = ++this._stamp;
    let pushed = false;
    for (const s of list) {
      if (s.seen === stamp) continue;
      s.seen = stamp;
      if (s.kind === 'circle') {
        const dx = pos.x - s.x, dz = pos.z - s.z;
        const rr = s.r + r;
        const d2 = dx * dx + dz * dz;
        if (d2 >= rr * rr) continue;
        const d = Math.sqrt(d2);
        if (d > 1e-5) { pos.x = s.x + (dx / d) * rr; pos.z = s.z + (dz / d) * rr; }
        else pos.x = s.x + rr;
        pushed = true;
      } else {
        // into the box's frame (rotation by -rot)
        const dx = pos.x - s.x, dz = pos.z - s.z;
        const lx = dx * s.c - dz * s.s, lz = dx * s.s + dz * s.c;
        const cx = Math.max(-s.hx, Math.min(s.hx, lx)), cz = Math.max(-s.hz, Math.min(s.hz, lz));
        const ox = lx - cx, oz = lz - cz;
        const d2 = ox * ox + oz * oz;
        if (d2 >= r * r) continue;
        let nx, nz;
        if (d2 > 1e-10) {
          const d = Math.sqrt(d2);
          const k = (r - d) / d;
          nx = ox * k; nz = oz * k;
        } else {
          // centre inside the box: out through the nearest face
          const px = s.hx - Math.abs(lx) + r, pz = s.hz - Math.abs(lz) + r;
          if (px < pz) { nx = Math.sign(lx || 1) * px; nz = 0; } else { nx = 0; nz = Math.sign(lz || 1) * pz; }
        }
        // back to world space (rotation by +rot)
        pos.x += nx * s.c + nz * s.s;
        pos.z += -nx * s.s + nz * s.c;
        pushed = true;
      }
    }
    return pushed;
  }
}
