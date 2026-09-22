// ============================================================
//  Post passes for the engine's composer
//  ScenePass (MSAA scene render) · GradeOutputPass (tone map +
//  sRGB + film grade in one pass) · FxaaGrainPass (MED tier AA)
//  · createAOPass (GTAO for ULTRA, loaded on demand)
// ============================================================
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { CopyShader } from 'three/addons/shaders/CopyShader.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';

// Hoskins' sine-free hash: no banding on mobile GPUs, and fed with pixel
// coordinates the grain is one speck per rendered pixel at any resolution.
const HASH12 = /* glsl */`
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
`;

function copyMaterial() {
  return new THREE.ShaderMaterial({
    name: 'EngineCopy',
    uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
    vertexShader: CopyShader.vertexShader,
    fragmentShader: CopyShader.fragmentShader,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

// ---------------- scene pass ----------------

/**
 * Draws the scene into the composer's read buffer, like RenderPass.
 * With samples > 0 it renders into its own multisampled target and copies the
 * resolved image across. The composer's own buffers must stay single-sampled:
 * three r170 invalidates a multisampled buffer after each resolve, and the
 * bloom pass blends back into the read buffer, so MSAA on those would lose
 * the scene under the bloom wherever the driver honours the discard.
 */
export class ScenePass extends Pass {
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = false;
    this.clear = true;
    this.samples = 0;
    this.rt = null;
    this._w = 1;
    this._h = 1;
    this._copy = copyMaterial();
    this._quad = new FullScreenQuad(this._copy);
  }

  setSamples(n) {
    n = Math.max(0, n | 0);
    if (n === this.samples) return;
    this.samples = n;
    this.rt?.dispose();
    this.rt = null;
    if (n > 0) {
      this.rt = new THREE.WebGLRenderTarget(this._w, this._h, { type: THREE.HalfFloatType, samples: n });
      // only the colour is read back; blitting depth on every resolve is wasted bandwidth
      this.rt.resolveDepthBuffer = false;
      this.rt.resolveStencilBuffer = false;
      this.rt.texture.name = 'ScenePass.msaa';
    }
  }

  setSize(w, h) {
    this._w = w;
    this._h = h;
    this.rt?.setSize(w, h);
  }

  render(renderer, writeBuffer, readBuffer) {
    const oldAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    const out = this.renderToScreen ? null : readBuffer;
    if (this.rt) {
      renderer.setRenderTarget(this.rt);
      renderer.clear();
      renderer.render(this.scene, this.camera);
      this._copy.uniforms.tDiffuse.value = this.rt.texture;
      renderer.setRenderTarget(out);
      this._quad.render(renderer);
    } else {
      renderer.setRenderTarget(out);
      if (this.clear) renderer.clear();
      renderer.render(this.scene, this.camera);
    }
    renderer.autoClear = oldAutoClear;
  }

  dispose() {
    this.rt?.dispose();
    this._copy.dispose();
    this._quad.dispose();
  }
}

// ---------------- tone map + film grade ----------------

const GradeOutputShader = {
  vertexShader: /* glsl */`
    precision highp float;
    uniform mat4 modelViewMatrix;
    uniform mat4 projectionMatrix;
    attribute vec3 position;
    attribute vec2 uv;
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uTime, uVignette, uGrain, uCA, uSaturation, uContrast, uLift;
    #include <tonemapping_pars_fragment>
    #include <colorspace_pars_fragment>
    varying vec2 vUv;
    ${HASH12}

    // what OutputPass did: tone map, then encode for the display
    vec3 toDisplay(vec3 c) {
      #ifdef LINEAR_TONE_MAPPING
        c = LinearToneMapping(c);
      #elif defined( REINHARD_TONE_MAPPING )
        c = ReinhardToneMapping(c);
      #elif defined( CINEON_TONE_MAPPING )
        c = CineonToneMapping(c);
      #elif defined( ACES_FILMIC_TONE_MAPPING )
        c = ACESFilmicToneMapping(c);
      #elif defined( AGX_TONE_MAPPING )
        c = AgXToneMapping(c);
      #elif defined( NEUTRAL_TONE_MAPPING )
        c = NeutralToneMapping(c);
      #endif
      #ifdef SRGB_TRANSFER
        c = sRGBTransferOETF(vec4(c, 1.0)).rgb;
      #endif
      return c;
    }

    void main() {
      vec2 d = vUv - 0.5;
      float r2 = dot(d, d);
      vec3 col = toDisplay(texture2D(tDiffuse, vUv).rgb);
      if (uCA > 0.0) {
        // each fringe tap is tone mapped on its own, which is exactly the
        // channel the old display-space grade pass read at that offset
        vec2 off = d * r2 * uCA * 20.0;
        col.r = toDisplay(texture2D(tDiffuse, vUv + off).rgb).r;
        col.b = toDisplay(texture2D(tDiffuse, vUv - off).rgb).b;
      }
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(lum), col, uSaturation);
      col = (col - 0.5) * uContrast + 0.5 + uLift;
      float vig = smoothstep(0.85, 0.2, r2 * uVignette * 2.0);
      col *= mix(0.68, 1.0, vig);
      #ifdef GRAIN
        col += (hash12(gl_FragCoord.xy + fract(uTime) * 61.7) - 0.5) * uGrain;
      #endif
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

/**
 * OutputPass (tone mapping + sRGB encode) with the film grade folded in:
 * vignette, grain, chromatic aberration, saturation, contrast, lift. One
 * full-res pass instead of two. `uniforms` keeps the names the modes write.
 */
export class GradeOutputPass extends Pass {
  constructor() {
    super();
    this.uniforms = {
      tDiffuse: { value: null },
      toneMappingExposure: { value: 1 },
      uTime: { value: 0 },
      uVignette: { value: 1.0 },
      uGrain: { value: 0.04 },
      uCA: { value: 0.0007 },
      uSaturation: { value: 1.1 },
      uContrast: { value: 1.05 },
      uLift: { value: 0.0 },
    };
    this.material = new THREE.RawShaderMaterial({
      name: 'GradeOutputShader',
      uniforms: this.uniforms,
      vertexShader: GradeOutputShader.vertexShader,
      fragmentShader: GradeOutputShader.fragmentShader,
    });
    this.fsQuad = new FullScreenQuad(this.material);
    /** false while a later pass (FXAA) adds the grain, so AA never smears it */
    this.grain = true;
    this._key = null;
  }

  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    this.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;

    // rebuild defines when tone mapping, colour space or grain placement change
    const key = `${renderer.toneMapping}|${renderer.outputColorSpace}|${this.grain}`;
    if (key !== this._key) {
      this._key = key;
      const defs = {};
      if (THREE.ColorManagement.getTransfer(renderer.outputColorSpace) === THREE.SRGBTransfer) defs.SRGB_TRANSFER = '';
      const tm = renderer.toneMapping;
      if (tm === THREE.LinearToneMapping) defs.LINEAR_TONE_MAPPING = '';
      else if (tm === THREE.ReinhardToneMapping) defs.REINHARD_TONE_MAPPING = '';
      else if (tm === THREE.CineonToneMapping) defs.CINEON_TONE_MAPPING = '';
      else if (tm === THREE.ACESFilmicToneMapping) defs.ACES_FILMIC_TONE_MAPPING = '';
      else if (tm === THREE.AgXToneMapping) defs.AGX_TONE_MAPPING = '';
      else if (tm === THREE.NeutralToneMapping) defs.NEUTRAL_TONE_MAPPING = '';
      if (this.grain) defs.GRAIN = '';
      this.material.defines = defs;
      this.material.needsUpdate = true;
    }

    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (!this.renderToScreen && this.clear) renderer.clear();
    this.fsQuad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

// ---------------- FXAA (+ grain) ----------------

const FXAA_MAIN = 'gl_FragColor = ApplyFXAA( tDiffuse, resolution.xy, vUv );';

/**
 * FXAA on the display-space image (MED tier, where MSAA is off). It also adds
 * the film grain after the AA, sharing the grade pass's uGrain/uTime uniform
 * objects, so the grain amount the modes set still applies.
 */
export class FxaaGrainPass extends Pass {
  constructor(gradeUniforms) {
    super();
    const hooked = FXAAShader.fragmentShader.includes(FXAA_MAIN);
    const frag = hooked
      ? FXAAShader.fragmentShader
        .replace('uniform vec2 resolution;', `uniform vec2 resolution;\nuniform float uTime, uGrain;\n${HASH12}`)
        .replace(FXAA_MAIN, `${FXAA_MAIN}
          gl_FragColor.rgb += (hash12(gl_FragCoord.xy + fract(uTime) * 61.7) - 0.5) * uGrain;`)
      : FXAAShader.fragmentShader;
    /** true when this pass carries the grain (the grade pass then leaves it out) */
    this.addsGrain = hooked;
    this.uniforms = {
      tDiffuse: { value: null },
      resolution: { value: new THREE.Vector2(1 / 1024, 1 / 512) },
      uTime: gradeUniforms.uTime,
      uGrain: gradeUniforms.uGrain,
    };
    this.material = new THREE.ShaderMaterial({
      name: 'FxaaGrain',
      uniforms: this.uniforms,
      vertexShader: FXAAShader.vertexShader,
      fragmentShader: frag,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,     // the input is already display-referred
    });
    this.fsQuad = new FullScreenQuad(this.material);
  }

  setSize(w, h) {
    this.uniforms.resolution.value.set(1 / Math.max(1, w), 1 / Math.max(1, h));
  }

  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (!this.renderToScreen && this.clear) renderer.clear();
    this.fsQuad.render(renderer);
  }

  dispose() {
    this.material.dispose();
    this.fsQuad.dispose();
  }
}

// ---------------- ambient occlusion (ULTRA) ----------------

export const AO_DEFAULTS = Object.freeze({
  radius: 0.8, distanceExponent: 1.5, thickness: 1.2, scale: 1, samples: 12,
  distanceFallOff: 1, intensity: 0.85,
});

/** Additive shells, glows and depth-less domes never write depth in the scene
 *  pass, so they must stay out of the AO G-buffer too (or they cast halos).
 *  So must alpha-tested cards (sprite extras): GTAO's override material
 *  ignores alphaTest and would write whole rectangles. Meshes flagged
 *  noShadow (strokes, glows, cards) are decoration by the same rule. The
 *  Reflector floor is hidden too, so its mirror is not rendered a second
 *  time; performers get no contact AO on the mixer stage. */
function hiddenFromAO(o) {
  if (o.isPoints || o.isLine || o.isSprite || o.isReflector) return true;
  if (o.userData.noAO || o.userData.noShadow) return true;
  if (!o.isMesh) return false;
  const m = o.material;
  const skip = (mm) => !mm || mm.blending === THREE.AdditiveBlending || mm.depthWrite === false || mm.alphaTest > 0;
  return Array.isArray(m) ? m.every(skip) : skip(m);
}

/**
 * GTAOPass (three r170), imported on demand so MED/HIGH never download it.
 * `scale` renders the AO buffers below the composer size (retina ULTRA).
 * Rejects when the addon cannot load (offline and never cached); the engine
 * then keeps ULTRA running without AO.
 */
export async function createAOPass(scene, camera, { scale = () => 1 } = {}) {
  const { GTAOPass } = await import('three/addons/postprocessing/GTAOPass.js');
  const pass = new GTAOPass(scene, camera, 1, 1);
  pass.output = GTAOPass.OUTPUT.Default;
  pass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });

  // r170 only hides Points and Lines from its normal/depth render
  pass.overrideVisibility = function () {
    const cache = this._visibilityCache;
    this.scene.traverse((o) => {
      cache.set(o, o.visible);
      if (hiddenFromAO(o)) o.visible = false;
    });
  };

  const baseSetSize = pass.setSize.bind(pass);
  pass.setSize = (w, h) => {
    const s = scale();
    baseSetSize(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
  };

  // r170's dispose() leaves these two materials behind
  const baseDispose = pass.dispose.bind(pass);
  pass.dispose = () => {
    baseDispose();
    pass.gtaoMaterial.dispose();
    pass.blendMaterial.dispose();
  };

  /** radius/thickness/… in world units; intensity = how much of the AO is blended in */
  pass.configure = (opts = {}) => {
    const o = { ...AO_DEFAULTS, ...opts };
    pass.updateGtaoMaterial({
      radius: o.radius, distanceExponent: o.distanceExponent, thickness: o.thickness,
      scale: o.scale, samples: o.samples, distanceFallOff: o.distanceFallOff, screenSpaceRadius: false,
    });
    pass.blendIntensity = o.intensity;
  };
  pass.configure();
  return pass;
}

/** Full-screen copy used to refill a PMREM target in place after context loss. */
export function makeCopyQuad() {
  const material = copyMaterial();
  const quad = new FullScreenQuad(material);
  return {
    render(renderer, texture, target) {
      material.uniforms.tDiffuse.value = texture;
      renderer.setRenderTarget(target);
      quad.render(renderer);
    },
    dispose() { material.dispose(); quad.dispose(); },
  };
}
