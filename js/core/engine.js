// ============================================================
//  Engine — renderer + cinematic post pipeline shared by modes
//  ACES filmic tonemapping · MSAA scene pass (FXAA on MED) ·
//  HDR bloom · GTAO contact shadows (ULTRA) · film grade
//  (vignette, grain, chromatic aberration) folded into the
//  output pass · IBL environments · soft shadows · quality
//  tiers with dynamic resolution · pooled flash lights
// ============================================================
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { damp } from './utils.js';
import { ScenePass, GradeOutputPass, FxaaGrainPass, createAOPass, makeCopyQuad } from './post.js';

/**
 * Quality profiles. `engine.tier` is one of these; modes read the knobs they
 * own (Reflector size/samples, NPC shadows, particle counts) and the engine
 * applies the rest itself. Shadow map sizes scale every castShadow light
 * relative to 2048 (the size the modes author), so a light authored at 1024
 * gets 512 / 1024 / 2048.
 */
export const TIERS = Object.freeze({
  medium: Object.freeze({
    name: 'medium', maxDpr: 1.25, msaa: 0, msaaFullMP: Infinity, fxaa: true, ao: false,
    shadowMapSize: 1024, shadowSoft: false, shadowEvery: 2, npcShadows: false,
    reflectorSize: 512, reflectorSamples: 0, bloomScale: 0.5, particles: 0.5,
    bloomBase: 0.65, grain: 0.035,
  }),
  high: Object.freeze({
    name: 'high', maxDpr: 1.5, msaa: 4, msaaFullMP: 2.5, fxaa: false, ao: false,
    shadowMapSize: 2048, shadowSoft: true, shadowEvery: 1, npcShadows: true,
    reflectorSize: 1024, reflectorSamples: 4, bloomScale: 1, particles: 1,
    bloomBase: 0.85, grain: 0.05,
  }),
  ultra: Object.freeze({
    name: 'ultra', maxDpr: 2, msaa: 4, msaaFullMP: Infinity, fxaa: false, ao: true,
    shadowMapSize: 4096, shadowSoft: true, shadowEvery: 1, npcShadows: true,
    reflectorSize: 2048, reflectorSamples: 4, bloomScale: 1, particles: 1.5,
    bloomBase: 0.95, grain: 0.05,
  }),
});

const AUTHORED_SHADOW = 2048;

const TONE_MAPS = {
  aces: { mapping: THREE.ACESFilmicToneMapping, exposure: 1.12 },
  // Khronos PBR Neutral keeps base colours; AgX rolls highlights off softly
  neutral: { mapping: THREE.NeutralToneMapping, exposure: 1.0 },
  agx: { mapping: THREE.AgXToneMapping, exposure: 1.0 },
};

// Dynamic resolution. The render scale steps down when frames run slow and
// creeps back up when there is headroom. A step down that buys nothing (vsync
// or a battery saver capping the rate) is undone and not retried for a while.
const DYN = {
  floor: 0.6, down: 0.88, up: 1.06,
  slow: 1 / 48, fast: 1 / 57,   // below ~48 fps steps down, above ~57 steps up
  settle: 3,          // s after a scene starts before judging
  hold: 2,            // s between changes (each one reallocates the targets)
  lockout: 20,        // s without step-downs after one did not help (doubles per miss)
  lockoutMax: 320,
};

const FX_LIGHTS = 2;

// ---------------- sky environment ----------------

const SKY_VS = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const SKY_FS = /* glsl */`
  uniform vec3 uTop, uHorizon, uGround, uSunColor, uSunDir;
  uniform float uSunIntensity, uSunCos, uSharp;
  varying vec3 vDir;
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    vec3 col = h >= 0.0
      ? mix(uHorizon, uTop, pow(h, uSharp))
      : mix(uHorizon, uGround, pow(-h, 0.35));
    float sun = smoothstep(uSunCos, mix(uSunCos, 1.0, 0.6), dot(d, uSunDir));
    col += uSunColor * (uSunIntensity * sun);
    gl_FragColor = vec4(col, 1.0);
  }
`;

function disposeScene(scene) {
  if (typeof scene.dispose === 'function') { scene.dispose(); return; }
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
  });
}

export class Engine {
  constructor(canvas) {
    // Every scene draw goes to a render target (the composer), so the canvas
    // itself needs neither MSAA nor a depth buffer. Antialiasing happens in
    // the scene pass (MSAA) or, on MED, in an FXAA pass.
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = true;
    // the engine schedules shadow renders itself: once per frame (every other
    // frame on MED), never again for the Reflector or the AO normal pass
    this.renderer.shadowMap.autoUpdate = false;
    // renderer.info then holds whole-frame totals for the dev overlay
    this.renderer.info.autoReset = false;
    this.renderer.setSize(window.innerWidth, window.innerHeight);

    // A/B flags for the colour pipeline, judged by eye: ?tm=neutral|agx and
    // ?bloomth=1 (bloom threshold; 1.0 leaves well-lit sprite whites alone)
    const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    const tm = params.get('tm');
    this.setToneMapping(tm && TONE_MAPS[tm] ? tm : 'aces');
    const bloomTh = parseFloat(params.get('bloomth'));

    this.tier = TIERS.high;
    this.quality = 'high';
    this.pixelRatio = 1;
    this.renderEnabled = true;     // false = keep presenting the last frame (menus, overlays)
    this.lost = false;
    this.onLost = null;
    this.onRestored = null;
    this.dynamicResolution = true;
    this.frameTime = 1 / 60;       // EMA of dt, for the dev overlay
    this._renderRequested = true;
    this._resizePending = false;
    this._shadowDirty = true;
    this._frame = 0;
    this._sceneAge = 0;
    this._dyn = {
      scale: 1, ema: 0, acc: 0, slow: 0, fast: 0, sinceChange: 0,
      lockUntil: 0, lockout: DYN.lockout, probe: null,
    };
    this._qualityFns = new Set();

    // IBL environments (the studio room is the default). Each target is kept
    // with its recipe so a lost GL context can refill it in place (scenes keep
    // their texture objects). The PMREM generator lives only while bakes run:
    // its 768×1024 half-float scratch target (~6 MB) and blur program are
    // freed on the next update, so the bakes of one mode build share them.
    this._pmrem = null;
    this._copyQuad = makeCopyQuad();
    this._envs = new Map();
    this.envTex = this._makeEnv('room', () => new RoomEnvironment(), 0.04);

    // Post pipeline: scene (MSAA) → [GTAO on ULTRA] → bloom → grade+output → [FXAA on MED]
    this.composer = new EffectComposer(this.renderer);
    this.scenePass = new ScenePass(new THREE.Scene(), new THREE.PerspectiveCamera());
    this.renderPass = this.scenePass;            // older name
    // threshold 0.82 (today's look) until the owner has compared ?bloomth=1,
    // where only lights and emissives bloom
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight), 0.85, 0.85,
      bloomTh >= 0.5 && bloomTh <= 4 ? bloomTh : 0.82);
    const bloomSetSize = this.bloom.setSize.bind(this.bloom);
    this.bloom.setSize = (w, h) => {
      const s = this.tier.bloomScale;
      bloomSetSize(Math.max(2, Math.round(w * s)), Math.max(2, Math.round(h * s)));
    };
    this.grade = new GradeOutputPass();
    this.fxaa = new FxaaGrainPass(this.grade.uniforms);
    this.fxaa.enabled = false;
    this.ao = null;
    this._aoLoading = false;
    this._aoOpts = {};
    this.composer.addPass(this.scenePass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.grade);
    this.composer.addPass(this.fxaa);

    this._bloomBase = 0.85;
    this.bloomExtra = 0;           // mode-driven offset (e.g. mixer phases)
    this._pulse = 0;
    this._satBase = 1.1;
    this._satBoost = 0;
    this.time = 0;
    this.tweens = [];

    // pooled lights for flashes and glows: in the scene at intensity 0 from
    // setScene(…, { fx: true }) on, so a lightning bolt never changes the
    // light count (= no shader recompile)
    this._fxScene = null;
    this._fxSeq = 0;               // stamps when a light was taken, for stealing the oldest glow
    this._fxWarned = false;
    this._fx = Array.from({ length: FX_LIGHTS }, () => {
      const light = new THREE.PointLight(0xffffff, 0, 40, 1.6);
      light.name = 'engine-fx';
      return { light, kind: null, t: 0, dur: 0, peak: 0, follow: null, token: 0, since: 0 };
    });

    this._tierApplied = null;
    this.setQuality('high');
    window.addEventListener('resize', () => { this._resizePending = true; });
    this._watchDpr();

    canvas.addEventListener('webglcontextlost', () => {
      this.lost = true;
      this.onLost?.();
    });
    // three's own listener (registered in the renderer constructor) has
    // already rebuilt the GL state when this one runs
    canvas.addEventListener('webglcontextrestored', () => this._onContextRestored());
  }

  // ---------------- scenes ----------------

  /**
   * Make `scene` the one the pipeline draws. A different scene than before
   * starts from the neutral grade (resetLook), so set look values after this
   * call. opts.fx = true puts the two pooled flash lights in the scene up
   * front (for modes that call flash/glow): every lit fragment pays for them
   * even at intensity 0, so modes that never flash leave it off.
   */
  setScene(scene, camera, { fx = false } = {}) {
    if (scene !== this.activeScene) this.resetLook();
    this.scenePass.scene = scene;
    this.scenePass.camera = camera;
    this.activeScene = scene;
    this.activeCamera = camera;
    if (this.ao) { this.ao.scene = scene; this.ao.camera = camera; }
    this._attachFx(fx ? scene : null);
    this.applyShadowTier(scene);
    this._sceneAge = 0;
    this._dyn.probe = null;
    this._updateCamera();
    this.requestRender();
  }

  /**
   * Size every castShadow light's map to the tier (relative to the size the
   * mode authored) and give its materials the tier's shadow filter. Called by
   * setScene and setQuality; cheap when nothing changes. The first size a
   * light is seen with counts as authored, so modes keep writing their HIGH
   * size (2048, or 1024 for a minor light) and never engine.tier's; a light
   * built after a tier size was written can name its size in
   * userData.shadowAuthoredSize instead.
   */
  applyShadowTier(scene = this.activeScene) {
    if (!scene) return;
    const tier = this.tier;
    const maxSize = this.renderer.capabilities.maxTextureSize || 4096;
    scene.traverse((o) => {
      if (!o.isLight || !o.castShadow || !o.shadow) return;
      const base = (o.userData.shadowAuthoredSize ??= o.shadow.mapSize.x || AUTHORED_SHADOW);
      const size = THREE.MathUtils.clamp(Math.round(base * tier.shadowMapSize / AUTHORED_SHADOW), 256, maxSize);
      if (o.shadow.mapSize.x !== size || o.shadow.mapSize.y !== size) {
        o.shadow.mapSize.set(size, size);
        if (o.shadow.map) { o.shadow.map.dispose(); o.shadow.map = null; }   // three reallocates it
      }
    });
    // the filter is a shader define: materials compiled under the other type
    // need one rebuild (programs stay cached per type, so flipping back is free)
    const type = this.renderer.shadowMap.type;
    if (scene.userData.engineShadowType !== type) {
      if (scene.userData.engineShadowType !== undefined) {
        scene.traverse((o) => {
          if (!o.material) return;
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.needsUpdate = true;
        });
      }
      scene.userData.engineShadowType = type;
    }
    this._shadowDirty = true;
  }

  /** Free a scene's shadow maps (e.g. a cached mode the player left). three
   *  reallocates them on the scene's next frame. */
  releaseShadowMaps(scene) {
    scene?.traverse((o) => {
      if (o.isLight && o.shadow?.map) { o.shadow.map.dispose(); o.shadow.map = null; }
    });
    if (scene === this.activeScene) this._shadowDirty = true;
  }

  // ---------------- quality ----------------

  setQuality(q) {
    const tier = TIERS[q] ?? TIERS.high;
    this.tier = tier;
    this.quality = tier.name;
    // the look values the tier owns (mixer.exit re-applies them this way)
    this.grade.uniforms.uGrain.value = tier.grain;
    this._bloomBase = tier.bloomBase;
    if (this._tierApplied === tier) return;
    this._tierApplied = tier;

    this.renderer.shadowMap.type = tier.shadowSoft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.fxaa.enabled = tier.fxaa;
    this.grade.grain = !(tier.fxaa && this.fxaa.addsGrain);
    if (tier.ao) this._enableAO(); else this._disableAO();
    Object.assign(this._dyn, { scale: 1, probe: null, lockUntil: 0, lockout: DYN.lockout });
    this._resize();
    this.applyShadowTier();
    for (const fn of this._qualityFns) fn(tier);
  }

  /** Subscribe to quality changes: fn(tier). Returns an unsubscribe function. */
  onQuality(fn) {
    this._qualityFns.add(fn);
    return () => this._qualityFns.delete(fn);
  }

  /** A/B hook for the colour pipeline: 'aces' (default) | 'neutral' | 'agx'.
   *  `?tm=neutral` in the URL does the same at boot. */
  setToneMapping(name = 'aces', exposure) {
    const key = TONE_MAPS[name] ? name : 'aces';
    const tm = TONE_MAPS[key];
    this.toneMapping = key;
    this.renderer.toneMapping = tm.mapping;
    this.renderer.toneMappingExposure = exposure ?? tm.exposure;
    this.requestRender();
  }

  /** Per-mode AO tuning (ULTRA only): { radius, thickness, intensity, … } in
   *  world units. Pass nothing to go back to the defaults. */
  setAO(opts = {}) {
    this._aoOpts = { ...opts };
    this.ao?.configure(this._aoOpts);
  }

  async _enableAO() {
    if (this.ao || this._aoLoading) return;
    this._aoLoading = true;
    try {
      const pass = await createAOPass(this.scenePass.scene, this.scenePass.camera, {
        scale: () => (this.pixelRatio >= 1.75 ? 0.5 : 1),   // retina ULTRA: AO at 1 sample per CSS pixel
      });
      if (!this.tier.ao || this.ao || this.lost) { pass.dispose(); return; }  // tier changed while loading
      pass.scene = this.scenePass.scene;
      pass.camera = this.scenePass.camera;
      pass.configure(this._aoOpts);
      this.composer.insertPass(pass, 1);   // after the scene, before bloom: AO in linear HDR
      this.ao = pass;
      this.requestRender();
    } catch (err) {
      console.warn('[engine] ambient occlusion unavailable', err);
    } finally {
      this._aoLoading = false;
    }
  }

  _disableAO() {
    if (!this.ao) return;
    this.composer.removePass(this.ao);
    this.ao.dispose();
    this.ao = null;
  }

  // ---------------- look ----------------

  /** Back to the neutral grade every mode starts from, so a mode only sets
   *  what it changes. setScene() calls it whenever the scene changes; main
   *  may call it too (it is idempotent). */
  resetLook() {
    this.bloomExtra = 0;
    this._satBase = 1.1;
    this._satBoost = 0;
    this._pulse = 0;
    const g = this.grade.uniforms;
    g.uVignette.value = 1.0;
    g.uCA.value = 0.0007;
    g.uContrast.value = 1.05;
    g.uLift.value = 0;
    g.uGrain.value = this.tier.grain;
    g.uSaturation.value = this._satBase;
  }

  /** Resting saturation; beat pulses add on top of it. */
  setSaturationBase(v) { this._satBase = v; }
  get saturationBase() { return this._satBase; }

  /** Kick the bloom (and optionally saturation) — used on musical beats. */
  pulse(strength = 0.35, sat = 0) {
    this._pulse = Math.max(this._pulse, strength);
    this._satBoost = Math.max(this._satBoost, sat);
  }

  // ---------------- environments ----------------

  /**
   * PMREM environment from a sky gradient (+ optional sun disc), for outdoor
   * scenes that should not reflect the indoor studio. Colours are sRGB like
   * any THREE.Color input. Cached by its parameters: calling again with the
   * same values is free and returns the same texture. engine.envTex stays the
   * studio default. A bake takes ~20 ms, and the first of a batch compiles
   * the blur program (~200 ms): build every sky a mode needs in its _build,
   * behind the LOADING plate, never lazily during play. Each one holds about
   * 6 MB of GPU memory until releaseEnvironment().
   */
  makeSkyEnvironment({
    top = 0x4a7fd4, horizon = 0xc4dcf2, ground = 0x3a3832,
    sunDir = null, sunColor = 0xfff1d6, sunIntensity, sunSize = 0.05, sharpness = 0.6,
  } = {}) {
    const cTop = new THREE.Color(top), cHor = new THREE.Color(horizon), cGnd = new THREE.Color(ground);
    const cSun = new THREE.Color(sunColor);
    const dir = sunDir
      ? (Array.isArray(sunDir) ? new THREE.Vector3().fromArray(sunDir) : sunDir.clone()).normalize()
      : new THREE.Vector3(0, 1, 0);
    const sunI = sunIntensity ?? (sunDir ? 8 : 0);
    const key = ['sky', cTop.getHexString(), cHor.getHexString(), cGnd.getHexString(), cSun.getHexString(),
      dir.toArray().map((v) => v.toFixed(3)).join(','), sunI, sunSize, sharpness].join('|');
    return this._makeEnv(key, () => {
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), new THREE.ShaderMaterial({
        uniforms: {
          uTop: { value: cTop }, uHorizon: { value: cHor }, uGround: { value: cGnd },
          uSunColor: { value: cSun }, uSunDir: { value: dir },
          uSunIntensity: { value: sunI }, uSunCos: { value: Math.cos(sunSize) }, uSharp: { value: sharpness },
        },
        vertexShader: SKY_VS,
        fragmentShader: SKY_FS,
        side: THREE.BackSide,
        depthWrite: false,
      })));
      return scene;
    }, 0.02);
  }

  /** Free a texture from makeSkyEnvironment() that no scene uses any more. */
  releaseEnvironment(tex) {
    if (!tex || tex === this.envTex) return;
    for (const [key, e] of this._envs) {
      if (e.target.texture === tex) { e.target.dispose(); this._envs.delete(key); return; }
    }
  }

  _makeEnv(key, makeScene, sigma) {
    const hit = this._envs.get(key);
    if (hit) return hit.target.texture;
    const target = this._renderEnv(makeScene, sigma, null);
    this._envs.set(key, { target, makeScene, sigma });
    return target.texture;
  }

  _renderEnv(makeScene, sigma, into) {
    this._pmrem ??= new THREE.PMREMGenerator(this.renderer);
    const scene = makeScene();
    const fresh = this._pmrem.fromScene(scene, sigma);
    disposeScene(scene);
    if (!into) return fresh;
    const prev = this.renderer.getRenderTarget();
    this._copyQuad.render(this.renderer, fresh.texture, into);
    this.renderer.setRenderTarget(prev);
    fresh.dispose();
    return into;
  }

  _onContextRestored() {
    this.lost = false;
    // PMREM targets are GPU-only content and come back empty: refill each in
    // place so every scene.environment reference stays valid
    for (const e of this._envs.values()) this._renderEnv(e.makeScene, e.sigma, e.target);
    this._shadowDirty = true;
    // an AO pass still loading when the context went was dropped (_enableAO
    // bails out while lost): ULTRA gets it back now, not on the next tier change
    if (this.tier.ao && !this.ao) this._enableAO();
    this.requestRender();
    this.onRestored?.(this.envTex);
  }

  // ---------------- flash lights ----------------

  /**
   * A short light flash (lightning, explosions) from the pooled PointLights:
   * full `intensity` at once, fading linearly to 0 over `duration` seconds.
   * Returns { light, active, stop() }.
   */
  flash(position, { color = 0xffffff, intensity = 800, distance = 60, decay = 1.6, duration = 0.5 } = {}) {
    const s = this._takeFx();
    if (!s) return this._deadFx();
    s.kind = 'flash';
    s.t = 0;
    s.dur = Math.max(0.01, duration);
    s.peak = intensity;
    const l = s.light;
    l.position.copy(position);
    l.color.set(color);
    l.distance = distance;
    l.decay = decay;
    l.intensity = intensity;
    return this._fxHandle(s);
  }

  /**
   * A steady light that follows `object` (a meteor's glow) until stop() or
   * until the object leaves the scene. Returns { light, active, stop() }.
   */
  glow(object, { color = 0xffffff, intensity = 300, distance = 40, decay = 1.8 } = {}) {
    const s = this._takeFx();
    if (!s) return this._deadFx();
    s.kind = 'glow';
    s.follow = object;
    const l = s.light;
    l.color.set(color);
    l.distance = distance;
    l.decay = decay;
    l.intensity = intensity;
    object.getWorldPosition(l.position);
    return this._fxHandle(s);
  }

  /** Switch every pooled light off (e.g. before a restart). */
  clearFx() { for (const s of this._fx) this._releaseFx(s); }

  // put the pool in `scene` (null = take it out), every light switched off
  _attachFx(scene) {
    this._fxScene = scene;
    for (const s of this._fx) {
      this._releaseFx(s);
      if (!scene) s.light.removeFromParent();
      else if (s.light.parent !== scene) scene.add(s.light);
    }
  }

  _takeFx() {
    const scene = this.activeScene;
    if (!scene) return null;
    if (this._fxScene !== scene || this._fx.some((s) => s.light.parent !== scene)) {
      // not set up with { fx: true } (or a scene.clear() took the lights):
      // attach now, at the price of one recompile of the scene's lit materials
      if (!this._fxWarned) {
        this._fxWarned = true;
        console.warn('[engine] flash/glow in a scene set without { fx: true }: lights added late (one shader recompile)');
      }
      this._attachFx(scene);
    }
    // an idle light first, then the dimmest flash, then the longest-held glow
    let best = null, score = Infinity;
    for (const s of this._fx) {
      const v = s.kind === null ? -1 : s.kind === 'flash' ? s.light.intensity : 1e12 + s.since;
      if (v < score) { score = v; best = s; }
    }
    best.token++;
    best.since = ++this._fxSeq;
    best.follow = null;
    return best;
  }

  _releaseFx(s) {
    s.kind = null;
    s.follow = null;
    s.light.intensity = 0;
  }

  _fxHandle(s) {
    const token = s.token;
    const live = () => s.token === token && s.kind !== null;
    return {
      light: s.light,
      get active() { return live(); },
      stop: () => { if (live()) this._releaseFx(s); },
    };
  }

  _deadFx() { return { light: null, active: false, stop() {} }; }

  _stepFx(dt) {
    for (const s of this._fx) {
      if (s.kind === 'flash') {
        s.t += dt;
        const k = 1 - s.t / s.dur;
        if (k <= 0) this._releaseFx(s); else s.light.intensity = s.peak * k;
      } else if (s.kind === 'glow') {
        if (!s.follow?.parent) this._releaseFx(s);
        else s.follow.getWorldPosition(s.light.position);
      }
    }
  }

  // ---------------- tweens ----------------

  /** Simple tween: fn receives progress 0..1 every frame for dur seconds. Returns a cancel handle. */
  addTween(fn, dur, { ease = (t) => t, onDone = null } = {}) {
    const tw = { fn, dur, ease, onDone, elapsed: 0, cancelled: false };
    this.tweens.push(tw);
    return { cancel: () => { tw.cancelled = true; } };
  }

  /**
   * Run every live tween to its end state and fire its onDone, then clear the
   * list. main calls it before a restart or leaving a mode, so a pending
   * onDone (a grave, a removed rig) lands in the old run, not the new one.
   */
  completeTweens() {
    // an onDone may start a follow-up tween: finish those too (bounded)
    for (let pass = 0; pass < 8 && this.tweens.length; pass++) {
      const list = this.tweens;
      this.tweens = [];
      for (const tw of list) {
        if (tw.cancelled) continue;
        tw.cancelled = true;
        try {
          tw.fn(tw.ease(1));
          tw.onDone?.();
        } catch (err) {
          console.error('[engine] tween', err);
        }
      }
    }
    this.tweens.length = 0;
  }

  _stepTweens(dt) {
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i];
      if (!tw) continue;              // an onDone above cleared the list
      if (tw.cancelled) { this.tweens.splice(i, 1); continue; }
      tw.elapsed += dt;
      const t = Math.min(1, tw.elapsed / tw.dur);
      tw.fn(tw.ease(t));
      if (t >= 1) {
        this.tweens.splice(i, 1);
        tw.onDone?.();
      }
    }
  }

  // ---------------- size / resolution ----------------

  /** Draw one frame even while renderEnabled is false (e.g. after a resize). */
  requestRender() { this._renderRequested = true; }

  _targetPixelRatio() {
    const dpr = window.devicePixelRatio || 1;
    return Math.max(0.5, Math.min(dpr, this.tier.maxDpr) * this._dyn.scale);
  }

  _resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const pr = this._targetPixelRatio();
    this.pixelRatio = pr;
    this.renderer.setPixelRatio(pr);
    this.composer.setPixelRatio(pr);
    // HIGH halves its MSAA samples on very large renders (4K, retina)
    const mp = (w * pr) * (h * pr) / 1e6;
    const tier = this.tier;
    this.scenePass.setSamples(mp > tier.msaaFullMP ? tier.msaa / 2 : tier.msaa);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this._updateCamera();
    this.requestRender();              // a canvas resize clears what it showed
  }

  _updateCamera() {
    if (!this.activeCamera) return;
    const w = window.innerWidth, h = window.innerHeight;
    const a = w / h;
    // portrait phones: widen the vertical FOV so the composition still fits
    const base = this.activeCamera.userData.baseFov ?? this.activeCamera.fov;
    this.activeCamera.userData.baseFov = base;
    let fov = base;
    const ref = 1.6;
    if (a < ref) {
      const scale = Math.pow(ref / a, 0.7);
      fov = THREE.MathUtils.radToDeg(
        2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(base) / 2) * scale));
      fov = Math.min(fov, 80);
    }
    this.activeCamera.fov = fov;
    this.activeCamera.aspect = a;
    this.activeCamera.updateProjectionMatrix();
  }

  // dragging the window to a monitor with another DPR fires no resize event
  _watchDpr() {
    if (typeof matchMedia === 'undefined') return;
    try {
      const mq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      const onChange = () => {
        mq.removeEventListener('change', onChange);
        this._resizePending = true;
        this._watchDpr();
      };
      mq.addEventListener('change', onChange);
    } catch { /* old browsers: resize events still cover zoom */ }
  }

  _dynTick(dt, active) {
    const d = this._dyn;
    const hidden = typeof document !== 'undefined' && document.hidden;
    if (!active || hidden || this._sceneAge < DYN.settle) {
      d.ema = 0; d.acc = 0; d.slow = 0; d.fast = 0;
      return;
    }
    d.ema = d.ema ? d.ema + (dt - d.ema) * 0.05 : dt;
    d.sinceChange += dt;
    d.acc += dt;
    if (d.acc < 1) return;             // judge once per second
    d.acc = 0;
    if (!this.dynamicResolution || d.sinceChange < DYN.hold) return;
    if (d.probe) {
      // did the last step down buy anything? A frame rate capped by vsync
      // or a battery saver does not move when the resolution drops.
      const helped = d.ema < d.probe.ema * 0.95;
      if (!helped) {
        d.scale = d.probe.scale;
        d.lockUntil = this.time + d.lockout;
        d.lockout = Math.min(d.lockout * 2, DYN.lockoutMax);   // back off: each retry costs a hitch
        d.probe = null;
        this._applyDynScale();
        return;
      }
      d.probe = null;
      d.lockout = DYN.lockout;
    }
    d.slow = d.ema > DYN.slow ? d.slow + 1 : 0;
    d.fast = d.ema < DYN.fast ? d.fast + 1 : 0;
    if (d.slow >= 2 && d.scale > DYN.floor && this.time >= d.lockUntil) {
      d.probe = { scale: d.scale, ema: d.ema };
      d.scale = Math.max(DYN.floor, d.scale * DYN.down);
      this._applyDynScale();
    } else if (d.fast >= 5 && d.scale < 1) {
      d.scale = Math.min(1, d.scale * DYN.up);
      this._applyDynScale();
    }
  }

  _applyDynScale() {
    const d = this._dyn;
    d.slow = 0; d.fast = 0; d.sinceChange = 0;
    this._resize();
  }

  /** Numbers for the ?dev overlay. */
  getStats() {
    const info = this.renderer.info;
    return {
      fps: 1 / Math.max(1e-4, this.frameTime),
      frameMs: this.frameTime * 1000,
      pixelRatio: this.pixelRatio,
      dynamicScale: this._dyn.scale,
      msaa: this.scenePass.samples,
      ao: !!this.ao,
      calls: info.render.calls,
      triangles: info.render.triangles,
      programs: info.programs?.length ?? 0,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
    };
  }

  // ---------------- frame ----------------

  /**
   * Advance and draw one frame. While `paused`, tweens and flash lights hold
   * still (time, grain and pulse decay keep going); the frame is drawn only
   * when renderEnabled is true or a render was requested.
   */
  update(dt, { paused = false } = {}) {
    this.time += dt;
    this.frameTime += (dt - this.frameTime) * 0.05;
    if (this._resizePending) { this._resizePending = false; this._resize(); }
    if (this._pmrem) { this._pmrem.dispose(); this._pmrem = null; }   // the bakes are done

    if (!paused) {
      this._stepTweens(dt);
      this._stepFx(dt);
      this._sceneAge += dt;
    }

    this._pulse = damp(this._pulse, 0, 6, dt);
    this._satBoost = damp(this._satBoost, 0, 3, dt);
    this.bloom.strength = this._bloomBase + this.bloomExtra + this._pulse;
    this.grade.uniforms.uSaturation.value = this._satBase + this._satBoost;
    this.grade.uniforms.uTime.value = this.time;

    this._dynTick(dt, !paused && this.renderEnabled && !this.lost);
    if (this.lost) return;
    // a collapsed window (hidden pane, minimised embed) has a 0x0 drawing
    // buffer: every pass would hit an incomplete framebuffer. Keep the
    // request for when it has a size again.
    if (!innerWidth || !innerHeight) return;
    if (this.renderEnabled || this._renderRequested) {
      this._renderRequested = false;
      this._render(dt);
    }
  }

  _render(dt) {
    this._frame++;
    const every = this.tier.shadowEvery;
    if (this._shadowDirty || every <= 1 || this._frame % every === 0) this.renderer.shadowMap.needsUpdate = true;
    this._shadowDirty = false;
    this.renderer.info.reset();
    this.composer.render(dt);
  }
}
