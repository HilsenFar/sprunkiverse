// ============================================================
//  STUDIO wet floor — a mirror under dark lacquered glass.
//
//  The mirror is a Reflector (a second render of the whole scene), so it
//  follows the quality tier: ULTRA/HIGH render it at the tier's size (shaped
//  to the screen, so no axis is starved) with the tier's MSAA, and sample it
//  with a small Poisson blur plus a fresnel falloff: the floor reads as wet
//  lacquer, and the blur hides the lower resolution. MED drops the mirror
//  and turns the glass opaque: a glossy floor that still catches every
//  spotlight, for the price of one draw.
// ============================================================
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

const WetFloorShader = {
  name: 'WetFloorShader',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uBlur: { value: 0.0045 },
  },
  vertexShader: /* glsl */`
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec3 vWorld;
    #include <common>
    #include <logdepthbuf_pars_vertex>
    void main() {
      vUv = textureMatrix * vec4(position, 1.0);
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorld = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
      #include <logdepthbuf_vertex>
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    uniform float uBlur;
    varying vec4 vUv;
    varying vec3 vWorld;
    #include <logdepthbuf_pars_fragment>
    float blendOverlay(float base, float blend) {
      return base < 0.5 ? (2.0 * base * blend) : (1.0 - 2.0 * (1.0 - base) * (1.0 - blend));
    }
    vec3 blendOverlay(vec3 base, vec3 blend) {
      return vec3(blendOverlay(base.r, blend.r), blendOverlay(base.g, blend.g), blendOverlay(base.b, blend.b));
    }
    const vec2 TAPS[8] = vec2[8](
      vec2(-0.613, 0.617), vec2(0.170, -0.040), vec2(-0.299, -0.791), vec2(0.645, 0.493),
      vec2(-0.651, -0.717), vec2(0.421, 0.027), vec2(-0.817, -0.271), vec2(0.977, -0.108));
    void main() {
      #include <logdepthbuf_fragment>
      vec2 uv = vUv.xy / vUv.w;
      vec3 acc = texture2D(tDiffuse, uv).rgb;
      for (int i = 0; i < 8; i++) acc += texture2D(tDiffuse, uv + TAPS[i] * uBlur).rgb;
      acc /= 9.0;
      // grazing angles mirror more than looking straight down
      vec3 V = normalize(cameraPosition - vWorld);
      float fres = pow(1.0 - clamp(V.y, 0.0, 1.0), 3.0);
      gl_FragColor = vec4(blendOverlay(acc, color) * mix(0.55, 1.0, fres), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

export class WetFloor {
  constructor(scene, { radius = 16 } = {}) {
    const geo = new THREE.CircleGeometry(radius, 48);
    this.mirror = new Reflector(geo, {
      textureWidth: 1024, textureHeight: 1024,
      color: 0x889099, clipBias: 0.003, shader: WetFloorShader,
    });
    this.mirror.rotation.x = -Math.PI / 2;
    this.mirror.position.y = -0.02;
    this.mirror.userData.noShadow = true;
    scene.add(this.mirror);

    this.glass = new THREE.Mesh(
      geo,
      new THREE.MeshPhysicalMaterial({
        color: 0x0a0b16, transparent: true, opacity: 0.72,
        roughness: 0.25, clearcoat: 1,
      }));
    this.glass.rotation.x = -Math.PI / 2;
    this.glass.receiveShadow = true;
    scene.add(this.glass);
    this.tier = null;
    this.aspect = 16 / 9;
  }

  /** Follow the quality tier (engine.tier). */
  applyTier(tier) {
    this.tier = tier;
    const mirrored = tier.name !== 'medium';
    this.mirror.visible = mirrored;
    const g = this.glass.material;
    if (g.transparent !== mirrored) {
      g.transparent = mirrored;
      g.opacity = mirrored ? 0.72 : 1;
      g.roughness = mirrored ? 0.25 : 0.2;
      g.clearcoat = mirrored ? 1 : 0;
      g.needsUpdate = true;
    }
    if (mirrored) {
      const rt = this.mirror.getRenderTarget();
      if (rt.samples !== tier.reflectorSamples) {
        rt.samples = tier.reflectorSamples;
        rt.dispose();                  // reallocated with the new sample count on next use
      }
      this._size();
    }
  }

  /** Shape the mirror target to the screen (call on resize). */
  setAspect(aspect) {
    this.aspect = aspect || 1;
    if (this.tier && this.mirror.visible) this._size();
  }

  _size() {
    const s = this.tier.reflectorSize;
    const a = this.aspect;
    const w = Math.max(64, Math.round(s * Math.min(1, a)));
    const h = Math.max(64, Math.round(s * Math.min(1, 1 / a)));
    const rt = this.mirror.getRenderTarget();
    if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
    // the blur is in screen UV; a sharper target can afford a tighter blur
    this.mirror.material.uniforms.uBlur.value = 0.0045 * Math.sqrt(1024 / s);
  }
}
