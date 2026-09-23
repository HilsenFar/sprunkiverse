// ============================================================
//  STUDIO camera.
//
//  'stage' — a front arc (±ARC) with a slow sway, so the mod's backdrop
//  wall and the whole line-up are always in view. A drag may look around
//  inside the arc; the sway takes over again a few seconds later.
//  'free'  — fly anywhere (full orbit, pan, wide zoom). Going back to
//  'stage' glides home along the orbit instead of snapping.
//
//  Framing: the HUD owns the bottom of the screen (roster, kit and phase
//  rows) and the top bar owns the top. frame() finds the camera distance at
//  which the line-up fits the free rectangle the mode measured, then shifts
//  the optical centre into that rectangle with an off-axis projection
//  (camera.setViewOffset). The engine keeps owning fov and aspect; the
//  offset is a pure 2D shift, and raycasts stay exact because
//  Raycaster.setFromCamera goes through the same projection.
// ============================================================
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp, lerp } from '../../core/utils.js';

const ARC = 0.55;                      // stage mode: how far a drag may orbit off the front (rad)
const SWAY = 0.2, SWAY_SPRUNK = 0.3;   // sway amplitude (rad)
const SWAY_W = 0.15, SWAY_W_SPRUNK = 0.36;   // sway speed (rad of phase per second)
const FIT_ARC = 0.26;                  // frame() keeps the line-up inside the frame across ±this
const RESUME_AFTER = 4;                // s after a drag before the sway leads again
const HOME_TWEEN = 0.9;                // s, free → stage glide

const UP = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _sph = new THREE.Spherical();
const _q = new THREE.Quaternion();

export class StageCamera {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {HTMLElement} dom       element OrbitControls listens on (the canvas)
   * @param {object} opts
   *   target   Vector3 the stage camera orbits (default 0, 2.2, 0)
   *   homeDir  Vector3 from target toward the authored camera pose
   *   homeDist authored distance (the fit never comes much closer than this)
   */
  constructor(camera, dom, {
    target = new THREE.Vector3(0, 2.2, 0),
    homeDir = new THREE.Vector3(0, 1.4, 11.8),
    homeDist = 11.88,
  } = {}) {
    this.camera = camera;
    this.homeTarget = target.clone();
    this.homeDir = homeDir.clone().normalize();
    this.baseDist = homeDist;
    this.homeDist = homeDist;
    this.mode = 'stage';
    this.sway = true;
    this.content = [];                 // world points the stage frame must hold
    this.ceiling = null;               // world point kept above the free box (see setContent)
    this.freeRect = null;              // {left, top, right, bottom} in CSS px
    this.framedAspect = 0;             // camera aspect/fov the last frame() saw
    this.framedFov = 0;
    this._swayT = 0;
    this._clock = 0;
    this._dragging = false;
    this._releasedAt = -Infinity;
    this._tween = null;

    const c = this.controls = new OrbitControls(camera, dom);
    c.enableDamping = true;
    c.dampingFactor = 0.05;
    c.target.copy(this.homeTarget);
    c.autoRotate = false;              // the sway replaces it (autoRotate ran per frame, not per second)
    c.addEventListener('start', () => { this._dragging = true; });
    c.addEventListener('end', () => { this._dragging = false; this._releasedAt = this._clock; });
    this._applyLimits();
    this.placeHome();
  }

  set enabled(on) { this.controls.enabled = !!on && !this._tween; }
  get enabled() { return this.controls.enabled; }

  /** 'stage' | 'free'. Going back to 'stage' glides home first (instant: jump). */
  setMode(mode, { instant = false } = {}) {
    const was = this.mode;
    this.mode = mode === 'free' ? 'free' : 'stage';
    if (this.mode === 'free') {
      this._tween = null;
      this.controls.enabled = true;
      this.controls.enableDamping = true;
      this._applyLimits();
      return;
    }
    if (instant || was === 'stage') { this._tween = null; this._applyLimits(); this.placeHome(); return; }
    this._startHomeTween();
  }

  /** Jump to the home pose, keeping the current sway azimuth in stage mode. */
  placeHome() {
    const c = this.controls;
    c.target.copy(this.homeTarget);
    const az = this.mode === 'stage' ? clamp(this._azimuth(), -ARC, ARC) : 0;
    this._poseAt(az, this.homeDist, this.camera.position);
    this.camera.lookAt(c.target);
    c.update();
  }

  /**
   * The world points the line-up occupies (called when the layout changes).
   * `ceiling`: a point that should stay above the top of the free box, such as
   * the top edge of the backdrop wall, so a tall screen shows the wall rather
   * than the empty dark above it.
   */
  setContent(points, { ceiling = null } = {}) {
    this.content = points;
    this.ceiling = ceiling;
  }

  /** Free screen rectangle (CSS px) the line-up must fit inside. */
  setFreeRect(rect) { this.freeRect = rect; }

  /**
   * Fit the line-up to the free rectangle: pick the home distance, then shift
   * the optical centre with a view offset. Uses the fov/aspect the engine set
   * on the camera. `snap`: move a stage camera onto the new home distance.
   */
  frame({ snap = true } = {}) {
    const cam = this.camera;
    const W = innerWidth, H = innerHeight;
    this.framedAspect = cam.aspect;
    this.framedFov = cam.fov;
    if (!this.content.length || !W || !H) return;
    const F = this.freeRect ?? { left: 0, top: 0, right: W, bottom: H };
    const fw = Math.max(60, F.right - F.left), fh = Math.max(60, F.bottom - F.top);

    const savedPos = cam.position.clone(), savedQuat = cam.quaternion.clone();
    cam.clearViewOffset();             // measure on a centred projection

    // how far the content sits in front of the target, along the home axis
    let depth = 0;
    for (const p of this.content) depth += _v.subVectors(p, this.homeTarget).dot(this.homeDir);
    depth /= this.content.length;

    // the line-up may fill the free box's width, but only part of a tall box:
    // the mod's backdrop wall has to keep showing above the heads (a short
    // phone box goes mostly to the performers)
    const hCap = clamp(0.95 - (fh - 250) / 1000, 0.66, 0.92);
    let d = this.homeDist;
    let b = null;
    for (let it = 0; it < 4; it++) {
      b = this._bounds(d, W, H);
      const f = Math.min(fw / b.w, (fh * hCap) / b.h);
      // the content's apparent size goes with 1/(d - depth)
      d = clamp(depth + (d - depth) / f, this.baseDist * 0.86, this.baseDist * 3.2);
    }
    b = this._bounds(d, W, H);
    this.homeDist = d;

    // centre the line-up across the free box; vertically it stands on the
    // HUD, the way a stage does: spare height goes above the heads
    const spare = Math.max(0, fh - b.h);
    const wantCx = (F.left + F.right) / 2;
    const wantCy = F.bottom - b.h / 2 - Math.min(spare * 0.12, 24);
    const shiftX = wantCx - b.cx;
    let shiftY = wantCy - b.cy;
    // …unless that leaves the ceiling (the wall's top) inside the box: then
    // the line-up rises until the ceiling clears the top or the heads reach it
    if (b.ceil !== null && b.ceil + shiftY > F.top) {
      shiftY = Math.max(F.top - (b.cy - b.h / 2), F.top - b.ceil);
    }
    cam.setViewOffset(W, H, -shiftX, -shiftY, W, H);

    cam.position.copy(savedPos);
    cam.quaternion.copy(savedQuat);
    cam.updateMatrixWorld();
    this._applyLimits();
    if (snap && this.mode === 'stage' && !this._tween) {
      // keep the angle the player (or the sway) is at; only the distance changes
      const c = this.controls;
      _v.subVectors(cam.position, c.target);
      _v.setLength(this.homeDist);
      cam.position.copy(c.target).add(_v);
      c.update();
    }
  }

  /** Per frame: sway, the free → stage glide, then OrbitControls (time-based). */
  update(dt, { sprunk = false } = {}) {
    this._clock += dt;
    const c = this.controls;
    if (this._tween) {
      this._stepTween(dt);
    } else if (this.mode === 'stage') {
      const idle = !this._dragging && this._clock - this._releasedAt > RESUME_AFTER;
      this._swayT += dt * (sprunk ? SWAY_W_SPRUNK : SWAY_W);
      if (idle) {
        const amp = this.sway ? (sprunk ? SWAY_SPRUNK : SWAY) : 0;
        const want = amp * Math.sin(this._swayT);
        const turn = (want - this._azimuth()) * clamp(dt * 0.8, 0, 1);
        if (Math.abs(turn) > 1e-6) {
          _v.subVectors(this.camera.position, c.target).applyAxisAngle(UP, turn);
          this.camera.position.copy(c.target).add(_v);
        }
      }
    }
    c.update(dt);
  }

  /** Finish a running glide at once (leaving the mode mid-glide). */
  finish() {
    if (this._tween) { this._tween.t = this._tween.dur; this._stepTween(0); }
  }

  // ---------------- internals ----------------

  _azimuth() {
    _v.subVectors(this.camera.position, this.controls.target);
    return Math.atan2(_v.x, _v.z);
  }

  /** Camera position on the home orbit at azimuth `az` and distance `d`. */
  _poseAt(az, d, out) {
    _q.setFromAxisAngle(UP, az);
    return out.copy(this.homeDir).applyQuaternion(_q).multiplyScalar(d).add(this.homeTarget);
  }

  /** Screen-space bounds (CSS px) of the content, united over the fit arc. */
  _bounds(d, W, H) {
    const cam = this.camera;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, ceil = null;
    for (const az of [-FIT_ARC, 0, FIT_ARC]) {
      this._poseAt(az, d, cam.position);
      cam.lookAt(this.homeTarget);
      cam.updateMatrixWorld();
      if (this.ceiling) {
        _p.copy(this.ceiling).project(cam);
        const y = (1 - _p.y) * 0.5 * H;
        ceil = ceil === null ? y : Math.max(ceil, y);
      }
      for (const pt of this.content) {
        _p.copy(pt).project(cam);
        const x = (_p.x + 1) * 0.5 * W, y = (1 - _p.y) * 0.5 * H;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
    return { w, h, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, ceil };
  }

  _applyLimits() {
    const c = this.controls;
    const free = this.mode === 'free';
    c.enablePan = free;
    // stop just short of the poles: exactly 0 or PI gimbal-locks OrbitControls
    c.minPolarAngle = free ? 0.02 : 0.6;
    c.maxPolarAngle = free ? Math.PI - 0.02 : 1.5;
    c.minAzimuthAngle = free ? -Infinity : -ARC;
    c.maxAzimuthAngle = free ? Infinity : ARC;
    c.minDistance = free ? 2.5 : this.homeDist * 0.55;
    c.maxDistance = free ? Math.max(44, this.homeDist * 2) : this.homeDist * 1.5;
  }

  // free → stage: glide along the orbit (spherical lerp around a lerped
  // target), so the camera never cuts through the cast or the wall
  _startHomeTween() {
    const c = this.controls;
    _v.subVectors(this.camera.position, c.target);
    _sph.setFromVector3(_v);
    const from = { target: c.target.clone(), r: _sph.radius, phi: _sph.phi, theta: _sph.theta };
    const toPos = this._poseAt(0, this.homeDist, new THREE.Vector3());
    _sph.setFromVector3(_v.subVectors(toPos, this.homeTarget));
    let dTheta = _sph.theta - from.theta;
    dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta));   // the short way round
    this._tween = {
      t: 0, dur: HOME_TWEEN, from,
      to: { target: this.homeTarget.clone(), r: _sph.radius, phi: _sph.phi, theta: from.theta + dTheta },
    };
    c.enabled = false;
    c.enableDamping = false;           // drop leftover drag inertia instead of fighting it
  }

  _stepTween(dt) {
    const tw = this._tween;
    tw.t = Math.min(tw.dur, tw.t + dt);
    const k = tw.t / tw.dur;
    const e = k * k * (3 - 2 * k);
    const c = this.controls;
    c.target.lerpVectors(tw.from.target, tw.to.target, e);
    _sph.set(lerp(tw.from.r, tw.to.r, e), lerp(tw.from.phi, tw.to.phi, e), lerp(tw.from.theta, tw.to.theta, e));
    this.camera.position.setFromSpherical(_sph).add(c.target);
    this.camera.lookAt(c.target);
    if (k >= 1) {
      this._tween = null;
      this._applyLimits();
      c.enableDamping = true;
      c.enabled = true;
      this._releasedAt = this._clock - RESUME_AFTER;   // sway picks up straight away
    }
  }
}
