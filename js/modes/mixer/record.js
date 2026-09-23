// ============================================================
//  STUDIO recording: a video of the stage with the mix as its sound
//  (MediaRecorder on the WebGL canvas + the music bus), the credit plate
//  that rides along in every clip, and handing a file to the player.
//
//  The sound is the music-only tap the visuals read (audio.analyser: the
//  music after its own twin of the master compressor, before the volume
//  sliders), so a muted or turned-down game still records the full mix and
//  UI pops stay out of it. It is delayed by the output latency: the picture
//  dances to what the speakers play, which is that much behind the graph.
// ============================================================
import * as THREE from 'three';

// MP4 first: it plays everywhere a clip gets sent (phones included)
const VIDEO_TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4',
];

export function pickVideoType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  for (const t of VIDEO_TYPES) {
    try { if (MediaRecorder.isTypeSupported(t)) return t; } catch { /* odd engines throw */ }
  }
  return null;
}

/** Can this browser record the canvas with sound at all? */
export function canRecordVideo(canvas) {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  return !!(pickVideoType() && typeof canvas?.captureStream === 'function'
    && AC && typeof AC.prototype.createMediaStreamDestination === 'function');
}

const pad2 = (n) => String(n).padStart(2, '0');

/** jasons-sprunkiverse-mix-YYYYMMDD-HHMM.<ext> */
export function stampName(ext) {
  const d = new Date();
  const day = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  return `jasons-sprunkiverse-mix-${day}-${pad2(d.getHours())}${pad2(d.getMinutes())}.${ext}`;
}

/**
 * Give the player a file: the share sheet on phones when it can take files
 * (save to Files, send it on), a download otherwise. A share needs the tap's
 * activation, which a long render may outlive; then it falls back to the
 * download. A closed share sheet downloads too: a take is never thrown
 * away. Resolves to 'shared' | 'downloaded'.
 */
export async function saveFile(blob, name, { share = false, title = '' } = {}) {
  if (share && typeof navigator.canShare === 'function' && typeof File === 'function') {
    try {
      const file = new File([blob], name, { type: blob.type });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title });
        return 'shared';
      }
    } catch { /* closed sheet, NotAllowedError (activation ran out) and friends: download */ }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'downloaded';
}

/** Put text on the clipboard; false when the browser will not. */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* insecure context (LAN over http) or denied: the old way below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * One take. start() throws when the browser cannot record; stop() resolves
 * to the finished Blob (null when nothing was captured). setRunning(false)
 * pauses the take while the game is paused or hidden, so the clip has no
 * frozen stretch in it.
 */
export class MixRecorder {
  constructor({ canvas, audio, fps = 30, videoBits = 6e6 }) {
    this.canvas = canvas;
    this.audio = audio;
    this.fps = fps;
    this.videoBits = videoBits;
    this.type = pickVideoType();
    this.ext = this.type?.startsWith('video/mp4') ? 'mp4' : 'webm';
    // avc1 fixes the picture size for the whole take (WebM copes with a change)
    this.resizable = this.ext === 'webm';
    this.width = canvas.width;
    this.height = canvas.height;
    this.onerror = null;
    this._rec = null;
    this._chunks = [];
    this._acc = 0;
    this._t0 = 0;
    this._running = false;
  }

  get active() { return !!this._rec && this._rec.state !== 'inactive'; }

  /** Seconds recorded so far (paused stretches do not count). */
  get elapsed() {
    return this._acc + (this._running ? (performance.now() - this._t0) / 1000 : 0);
  }

  start() {
    if (!this.type) throw new Error('no recordable video type');
    const { audio } = this;
    const ctx = audio.ctx;
    const tap = audio.analyser;
    if (!ctx || !tap) throw new Error('audio is not running');
    this._dest = ctx.createMediaStreamDestination();
    this._delay = ctx.createDelay(1);
    this._delay.delayTime.value = Math.min(0.9, Math.max(0, audio.outputLatency ?? 0));
    tap.connect(this._delay);
    this._delay.connect(this._dest);
    this.width = this.canvas.width;
    this.height = this.canvas.height;
    this._video = this.canvas.captureStream(this.fps);
    const stream = new MediaStream([
      ...this._video.getVideoTracks(),
      ...this._dest.stream.getAudioTracks(),
    ]);
    let rec;
    try {
      rec = new MediaRecorder(stream, {
        mimeType: this.type, videoBitsPerSecond: this.videoBits, audioBitsPerSecond: 192000,
      });
    } catch (e) {
      this._release();
      throw e;
    }
    rec.ondataavailable = (e) => { if (e.data?.size) this._chunks.push(e.data); };
    rec.onerror = (e) => this.onerror?.(e);
    rec.start(1000);
    this._rec = rec;
    this._running = true;
    this._t0 = performance.now();
  }

  setRunning(on) {
    const rec = this._rec;
    if (!rec || on === this._running) return;
    try {
      if (on && rec.state === 'paused') rec.resume();
      else if (!on && rec.state === 'recording') rec.pause();
      else return;
    } catch { return; }
    if (on) this._t0 = performance.now();
    else this._acc += (performance.now() - this._t0) / 1000;
    this._running = on;
  }

  stop() {
    const rec = this._rec;
    this._rec = null;
    if (!rec) return Promise.resolve(null);
    if (this._running) this._acc += (performance.now() - this._t0) / 1000;
    this._running = false;
    return new Promise((resolve) => {
      const done = () => {
        this._release();
        const type = (rec.mimeType || this.type || 'video/webm').split(';')[0];
        resolve(this._chunks.length ? new Blob(this._chunks, { type }) : null);
      };
      if (rec.state === 'inactive') { done(); return; }
      rec.onstop = done;
      try { rec.stop(); } catch { done(); }
    });
  }

  _release() {
    try { this.audio.analyser?.disconnect(this._delay); } catch { /* already apart */ }
    try { this._delay?.disconnect(); } catch { /* */ }
    for (const t of this._video?.getTracks() ?? []) t.stop();
    for (const t of this._dest?.stream.getTracks() ?? []) t.stop();
    this._video = this._dest = this._delay = null;
  }
}

/**
 * The attribution every recorded clip carries (CC BY-SA 2.0 asks for it):
 * a small plate at the bottom centre of the picture, where the vignette and
 * the chromatic fringe of the dark phases are weakest. It hangs off the
 * camera on its own layer, so the floor mirror (a camera of its own) never
 * sees it, and it skips fog and tone mapping.
 */
const PLATE_LAYER = 5;
const _p = new THREE.Vector3();
const _q = new THREE.Vector3();

export class CreditPlate {
  constructor(camera, scene) {
    this.camera = camera;
    this.scene = scene;
    this.mesh = null;
    this.aspect = 1;
  }

  _make() {
    const text = "JASON'S SPRUNKIVERSE  ·  Sprunki characters & sounds by NyankoBfLol  ·  CC BY-SA 2.0";
    const H = 64, padX = 26;
    const font = "600 28px 'Chakra Petch', 'Segoe UI', system-ui, sans-serif";
    const c = document.createElement('canvas');
    let g = c.getContext('2d');
    g.font = font;
    const W = Math.ceil(g.measureText(text).width + padX * 2);
    c.width = W;
    c.height = H;
    g = c.getContext('2d');
    g.fillStyle = 'rgba(7, 9, 14, 0.66)';
    g.beginPath();
    if (g.roundRect) g.roundRect(0, 0, W, H, 14);
    else g.rect(0, 0, W, H);
    g.fill();
    g.font = font;
    g.textBaseline = 'middle';
    g.fillStyle = '#e9ecf5';
    g.fillText(text, padX, H / 2 + 1);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.aspect = W / H;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false,
      }));
    mesh.renderOrder = 10000;
    mesh.frustumCulled = false;
    mesh.userData.noShadow = true;
    mesh.layers.set(PLATE_LAYER);
    this.mesh = mesh;
  }

  show(on) {
    const cam = this.camera;
    if (on) {
      if (!this.mesh) this._make();
      if (!cam.parent) this.scene.add(cam);   // a camera's children render only from inside the scene
      cam.add(this.mesh);
      cam.layers.enable(PLATE_LAYER);
      this.update();
    } else if (this.mesh) {
      cam.remove(this.mesh);
      cam.layers.disable(PLATE_LAYER);
    }
  }

  /** Pin it to the bottom edge (the stage camera's view offset included). */
  update() {
    const cam = this.camera;
    if (!this.mesh?.parent) return;
    const h = 0.066;                                   // 3.3% of the picture's height
    const w = Math.min(1.9, (h * this.aspect) / cam.aspect);
    const hh = w < 1.9 ? h : (1.9 * cam.aspect) / this.aspect;
    const my = 0.035;
    const cx = 0, cy = -1 + my + hh / 2;
    // the centre and a corner on the camera's rays, one unit in front
    _p.set(cx, cy, 0.5).applyMatrix4(cam.projectionMatrixInverse);
    _p.multiplyScalar(-1 / _p.z);
    _q.set(cx + w / 2, cy + hh / 2, 0.5).applyMatrix4(cam.projectionMatrixInverse);
    _q.multiplyScalar(-1 / _q.z);
    this.mesh.position.copy(_p);
    this.mesh.scale.set((_q.x - _p.x) * 2, (_q.y - _p.y) * 2, 1);
  }

  dispose() {
    this.show(false);
    if (!this.mesh) return;
    this.mesh.geometry.dispose();
    this.mesh.material.map?.dispose();
    this.mesh.material.dispose();
    this.mesh = null;
  }
}
