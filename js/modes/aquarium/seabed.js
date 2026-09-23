// ============================================================
//  SEA-SPRUNKIES — the sea floor: sand with ripples, rocks and
//  far outcrops, Sprunki-coloured coral, the treasure chest, the
//  air stones and a kelp forest that bends in the current.
// ============================================================
import * as THREE from 'three';
import { fbm, clamp } from '../../core/utils.js';
import { FLOOR_Y } from './water.js';

// a coral palette from the cast's own colours (OREN, RADDY, PINKI, DURPLE,
// SIMON, OWAKCX, SKY, MR. SUN)
const CORAL = [0xff7a1a, 0xe8262b, 0xe86aa0, 0x9b6ad8, 0xf2d24b, 0xb7e84d, 0x69b7e8, 0xffb02e];

const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** Sand height at (x, z): small dunes in the tank, a basin rising far out. */
export function groundY(x, z) {
  const r = Math.hypot(x, z);
  return FLOOR_Y
    + Math.sin(x * 0.3) * 0.35 + Math.cos(z * 0.4) * 0.35
    + fbm(x * 0.02 + 3.1, z * 0.02 - 1.7, 3) * 3.5 * smooth(28, 80, r)
    + smooth(70, 150, r) * 9;
}

// kelp beds and the open sand between them; all inside r = 25, so the
// camera ring (r >= 28) never passes through a stalk
export const BEDS = [
  { x: -16, z: -9 }, { x: 15, z: -12 }, { x: -8, z: 14 }, { x: 19, z: 8 }, { x: -22, z: 5 },
];
export const CHEST_POS = new THREE.Vector3(8, 0, 4);
export const STONES = [{ x: -11, z: -2 }, { x: 12, z: -3 }, { x: -2, z: 9 }];

function seeded(seed) {
  let s = seed >>> 0;
  return (a = 1, b) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const r = s / 4294967296;
    return b === undefined ? r * a : a + r * (b - a);
  };
}

// ---------------- sand ----------------

// ripples: a cheap normal wobble in world space, faded out with distance
const FLOOR_FRAG = /* glsl */`
#include <normal_fragment_maps>
{
  float fd = length(vCausWP - cameraPosition);
  float w = sin(vCausWP.z * 0.35) * 2.0;
  vec3 rp = vec3(cos(vCausWP.x * 1.7 + vCausWP.z * 0.6 + w), 0.0, 0.45 * sin(vCausWP.z * 1.3 + vCausWP.x * 0.2));
  normal = normalize(normal + (viewMatrix * vec4(rp * 0.2 * (1.0 - smoothstep(30.0, 90.0, fd)), 0.0)).xyz);
}
`;

function buildFloor(caustics) {
  const geo = new THREE.PlaneGeometry(320, 320, 96, 96);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const sand = new THREE.Color(0xcdb98d), dark = new THREE.Color(0x9c8a64), weed = new THREE.Color(0x7d8a5a);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    pos.setY(i, groundY(x, z));
    const n = fbm(x * 0.06, z * 0.06, 3), m = fbm(x * 0.021 + 7, z * 0.021 - 3, 2);
    c.copy(sand).lerp(dark, clamp(0.35 + n * 0.6, 0, 1) * 0.55);
    c.lerp(weed, clamp(m * 1.6 - 0.35, 0, 0.5));
    c.toArray(col, i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', FLOOR_FRAG);
  };
  caustics.apply(mat, 'floor');
  const floor = new THREE.Mesh(geo, mat);
  floor.receiveShadow = true;     // (no noShadow flag: that would hide the sand from GTAO)
  return floor;
}

// ---------------- rocks ----------------

/** One lumpy rock, flat-shaded, coloured per face (moss on top). */
function rockInto(out, rnd, { x, y, z, r, sy = 0.75, detail = 1, moss = 0.55 }) {
  let g = new THREE.IcosahedronGeometry(1, detail);   // non-indexed already in r170
  if (g.index) g = g.toNonIndexed();
  const p = g.attributes.position;
  const k1 = rnd(10), k2 = rnd(10);
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // the same corner gets the same push on every face that shares it
    const n = fbm(v.x * 1.3 + k1, v.z * 1.3 + v.y * 0.7 + k2, 3);
    v.multiplyScalar(1 + n * 0.32);
    v.set(v.x * r, v.y * r * sy, v.z * r);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  const m = new THREE.Matrix4().makeRotationY(rnd(Math.PI * 2));
  m.setPosition(x, y, z);
  g.applyMatrix4(m);
  g.computeVertexNormals();
  const nrm = g.attributes.normal;
  const stone = new THREE.Color(0x4a5660), moss1 = new THREE.Color(0x4f7a3a), pink = new THREE.Color(0xb46a78);
  const c = new THREE.Color();
  for (let f = 0; f < p.count; f += 3) {
    const ny = nrm.getY(f);
    c.copy(stone).offsetHSL(0, 0, rnd(-0.05, 0.05));
    if (ny > moss && rnd() < 0.8) c.copy(moss1).offsetHSL(rnd(-0.03, 0.03), 0, rnd(-0.06, 0.04));
    else if (ny > 0.1 && rnd() < 0.12) c.copy(pink);        // coralline crust
    for (let j = 0; j < 3; j++) { out.col.push(c.r, c.g, c.b); }
  }
  for (let i = 0; i < p.count; i++) {
    out.pos.push(p.getX(i), p.getY(i), p.getZ(i));
    out.nrm.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
  }
  g.dispose();
}

function stoneInto(out, x, y, z) {
  const g = new THREE.CylinderGeometry(0.34, 0.42, 0.34, 10, 1).toNonIndexed();
  g.translate(x, y + 0.12, z);
  g.computeVertexNormals();
  const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    out.pos.push(p.getX(i), p.getY(i), p.getZ(i));
    out.nrm.push(n.getX(i), n.getY(i), n.getZ(i));
    out.col.push(0.09, 0.1, 0.12);
  }
  g.dispose();
}

function meshFrom(out, mat) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(out.nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(out.col, 3));
  g.computeBoundingSphere();
  return new THREE.Mesh(g, mat);
}

// ---------------- coral ----------------

function brainGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 3);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const groove = Math.sin(v.x * 16 + Math.sin(v.z * 9) * 2.4) * Math.sin(v.z * 15 + Math.sin(v.y * 8) * 2.2);
    v.multiplyScalar(1 + groove * 0.05);
    p.setXYZ(i, v.x, Math.max(v.y, -0.25) * 0.62, v.z);
  }
  g.computeVertexNormals();
  return g;
}

const TUBE_VERT = /* glsl */`
#include <begin_vertex>
vTubeY = position.y;
`;
const TUBE_GLOW = /* glsl */`
#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * smoothstep(0.72, 1.0, vTubeY) * uTubeGlow;
`;

// ---------------- kelp ----------------

const KELP_VERT_PARS = /* glsl */`
uniform float uT;
attribute vec3 aCurA;
attribute vec3 aCurB;
attribute float aSeed;
varying float vKelpY;
`;
// the blade tapers, ruffles, and bends with the current in WORLD space: aCurA
// and aCurB are the world current axes brought into each blade's own space
const KELP_BEGIN = /* glsl */`
#include <begin_vertex>
{
  float ky = position.y;
  float k = pow(ky, 1.6);
  transformed.x *= 1.0 - 0.7 * ky;
  transformed.z += sin(ky * 7.0 + aSeed) * 0.07;
  transformed += aCurA * (sin(uT * 0.8 + aSeed + ky * 3.0) * k)
               + aCurB * (cos(uT * 0.6 + aSeed * 2.0 + ky * 2.0) * k);
}
`;
const KELP_NORMAL = /* glsl */`
objectNormal = normalize(vec3(0.0, 0.55, 1.0));
`;

function patchKelpVertex(sh, uniforms, withVarying) {
  sh.uniforms.uT = uniforms.uT;
  sh.vertexShader = KELP_VERT_PARS + sh.vertexShader
    .replace('#include <begin_vertex>', KELP_BEGIN + (withVarying ? 'vKelpY = position.y;\n' : ''));
}

function buildKelp(rnd, caustics, uniforms) {
  const stalks = [];
  for (const bed of BEDS) {
    const n = 4 + Math.floor(rnd(3));
    for (let i = 0; i < n; i++) {
      const a = rnd(Math.PI * 2), d = rnd(0.5, 3.8);
      const x = bed.x + Math.cos(a) * d, z = bed.z + Math.sin(a) * d;
      if (Math.hypot(x, z) > 25) continue;
      if (Math.hypot(x - CHEST_POS.x, z - CHEST_POS.z) < 3.5) continue;
      stalks.push({ x, z, h: rnd(8, 19) });
    }
  }
  const blades = stalks.length * 3;
  const geo = new THREE.PlaneGeometry(0.62, 1, 1, 14);
  geo.translate(0, 0.5, 0);
  const curA = new Float32Array(blades * 3), curB = new Float32Array(blades * 3), seeds = new Float32Array(blades);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.62, side: THREE.DoubleSide });
  const base = new THREE.Color(0x1d5a34), tip = new THREE.Color(0x8fc24a);
  const kelpU = { uKelpBase: { value: base }, uKelpTip: { value: tip }, uKelpGlow: uniforms.uKelpGlow };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, kelpU);
    patchKelpVertex(sh, uniforms, true);
    sh.vertexShader = sh.vertexShader.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + KELP_NORMAL);
    sh.fragmentShader = 'uniform vec3 uKelpBase, uKelpTip;\nuniform float uKelpGlow;\nvarying float vKelpY;\n' + sh.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(uKelpBase, uKelpTip, vKelpY);')
      // both faces are lit from above: fold the normal into the upper half
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz); float u = dot(normal, upV); if (u < 0.0) normal -= 2.0 * u * upV; }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vKelpY * uKelpGlow;');
  };
  caustics.apply(mat, 'kelp');
  const mesh = new THREE.InstancedMesh(geo, mat, blades);
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  depth.onBeforeCompile = (sh) => patchKelpVertex(sh, uniforms, false);
  depth.customProgramCacheKey = () => 'aqua-kelp-depth';
  mesh.customDepthMaterial = depth;

  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const inv = new THREE.Quaternion(), wa = new THREE.Vector3(), wb = new THREE.Vector3();
  const tint = new THREE.Color();
  const Y = new THREE.Vector3(0, 1, 0);
  let i = 0;
  for (const st of stalks) {
    const yaw0 = rnd(Math.PI);
    const amp = 0.5 + st.h * 0.09;
    const seed = rnd(100);
    for (let b = 0; b < 3; b++) {
      const yaw = yaw0 + b * (Math.PI / 3) + rnd(-0.2, 0.2);
      const h = st.h * rnd(0.72, 1.0);
      const w = rnd(1.1, 1.7);
      q.setFromAxisAngle(Y, yaw);
      s.set(w, h, 1);
      p.set(st.x + rnd(-0.25, 0.25), groundY(st.x, st.z) - 0.3, st.z + rnd(-0.25, 0.25));
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      // world current axes (x strong, z weak) in the blade's own space
      inv.copy(q).invert();
      wa.set(amp, 0, 0).applyQuaternion(inv).divide(s);
      wb.set(0, 0, amp * 0.45).applyQuaternion(inv).divide(s);
      wa.toArray(curA, i * 3);
      wb.toArray(curB, i * 3);
      seeds[i] = seed + b * 0.7;
      tint.setHSL(0, 0, 1).offsetHSL(rnd(-0.03, 0.04), 0, rnd(-0.12, 0.05));
      mesh.setColorAt(i, tint);
      i++;
    }
  }
  geo.setAttribute('aCurA', new THREE.InstancedBufferAttribute(curA, 3));
  geo.setAttribute('aCurB', new THREE.InstancedBufferAttribute(curB, 3));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

// ---------------- chest ----------------

function buildChest(caustics) {
  const chest = new THREE.Group();
  const chestMat = caustics.apply(new THREE.MeshStandardMaterial({ color: 0x6b4a2a, roughness: 0.7 }), 'plain');
  const trimMat = caustics.apply(new THREE.MeshStandardMaterial({ color: 0xc9a14a, roughness: 0.35, metalness: 0.8 }), 'plain');
  const base = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.4, 1.6), chestMat);
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 2.6, 12, 1, false, 0, Math.PI), chestMat);
  lid.rotation.z = Math.PI / 2;
  lid.rotation.y = Math.PI / 2;
  lid.position.y = 0.7;
  lid.rotation.x = -0.5;
  const band = new THREE.Mesh(new THREE.BoxGeometry(2.66, 0.18, 1.66), trimMat);
  band.position.y = 0.35;
  const glowIn = new THREE.PointLight(0xffd76e, 30, 8, 2);
  glowIn.position.y = 1;
  const gold = new THREE.Mesh(
    new THREE.SphereGeometry(0.65, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xffd76e, emissive: 0xffb02e, emissiveIntensity: 1.6, roughness: 0.3, metalness: 0.7 }));
  gold.position.y = 0.7;
  gold.scale.y = 0.5;
  gold.userData.noShadow = true;
  chest.add(base, lid, band, gold, glowIn);
  for (const o of [base, lid, band]) { o.castShadow = true; o.receiveShadow = true; }
  chest.position.set(CHEST_POS.x, groundY(CHEST_POS.x, CHEST_POS.z) + 0.55, CHEST_POS.z);
  chest.rotation.y = -0.6;
  CHEST_POS.y = chest.position.y;
  return { chest, glowIn };
}

// ---------------- the whole floor ----------------

/**
 * Builds everything on the sea floor into `scene`. Returns the pieces the
 * mode drives: uniforms (uT, uTubeGlow, uKelpGlow), the chest light and the
 * bubble emitters (world positions).
 */
export function buildSeabed(scene, caustics) {
  const rnd = seeded(20260923);
  const uniforms = { uT: { value: 0 }, uTubeGlow: { value: 0 }, uKelpGlow: { value: 0.1 } };

  const floor = buildFloor(caustics);
  scene.add(floor);

  // rocks near the beds and in between, then the far outcrops that give the
  // fog a skyline
  const rocks = { pos: [], nrm: [], col: [] };
  for (const bed of BEDS) {
    for (let i = 0; i < 2; i++) {
      const a = rnd(Math.PI * 2), d = rnd(2.5, 5.5);
      const x = bed.x + Math.cos(a) * d, z = bed.z + Math.sin(a) * d;
      if (Math.hypot(x, z) > 27) continue;
      rockInto(rocks, rnd, { x, y: groundY(x, z) + 0.2, z, r: rnd(0.9, 2.6) });
    }
  }
  for (let i = 0; i < 4; i++) {
    const a = rnd(Math.PI * 2), d = rnd(4, 20);
    const x = Math.cos(a) * d, z = Math.sin(a) * d * 0.7;
    rockInto(rocks, rnd, { x, y: groundY(x, z) + 0.1, z, r: rnd(0.6, 1.4) });
  }
  for (let i = 0; i < 11; i++) {
    const a = (i / 11) * Math.PI * 2 + rnd(-0.2, 0.2), d = rnd(58, 96);
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    rockInto(rocks, rnd, { x, y: groundY(x, z) + rnd(-1, 2), z, r: rnd(6, 15), sy: rnd(0.7, 1.4), detail: 2, moss: 0.45 });
  }
  for (const st of STONES) stoneInto(rocks, st.x, groundY(st.x, st.z), st.z);
  const rockMat = caustics.apply(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, flatShading: true }), 'plain');
  const rockMesh = meshFrom(rocks, rockMat);
  rockMesh.castShadow = true;
  rockMesh.receiveShadow = true;
  scene.add(rockMesh);

  // brain coral
  const brains = [];
  for (const bed of BEDS) {
    const n = 2 + Math.floor(rnd(2));
    for (let i = 0; i < n; i++) {
      const a = rnd(Math.PI * 2), d = rnd(3, 7);
      const x = bed.x + Math.cos(a) * d, z = bed.z + Math.sin(a) * d;
      if (Math.hypot(x, z) > 27) continue;
      brains.push({ x, z, r: rnd(0.7, 1.5) });
    }
  }
  const brainMat = caustics.apply(new THREE.MeshStandardMaterial({ roughness: 0.75 }), 'plain');
  const brainMesh = new THREE.InstancedMesh(brainGeometry(), brainMat, brains.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sv = new THREE.Vector3(), pv = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  brains.forEach((b, i) => {
    q.setFromAxisAngle(Y, rnd(Math.PI * 2));
    m.compose(pv.set(b.x, groundY(b.x, b.z) + 0.1, b.z), q, sv.setScalar(b.r));
    brainMesh.setMatrixAt(i, m);
    brainMesh.setColorAt(i, c.set(CORAL[i % CORAL.length]).offsetHSL(0, -0.15, -0.05));
  });
  brainMesh.castShadow = true;
  brainMesh.receiveShadow = true;
  brainMesh.computeBoundingSphere();
  scene.add(brainMesh);

  // tube sponges: open tubes in clusters; their lips glow at night
  const tubes = [];
  for (let k = 0; k < 7; k++) {
    const bed = BEDS[k % BEDS.length];
    const a = rnd(Math.PI * 2), d = rnd(4, 8);
    const cx = bed.x + Math.cos(a) * d, cz = bed.z + Math.sin(a) * d;
    if (Math.hypot(cx, cz) > 27 || Math.hypot(cx - CHEST_POS.x, cz - CHEST_POS.z) < 3) continue;
    const hue = CORAL[(k * 3) % CORAL.length];
    const n = 3 + Math.floor(rnd(4));
    for (let i = 0; i < n; i++) {
      const x = cx + rnd(-0.9, 0.9), z = cz + rnd(-0.9, 0.9);
      tubes.push({ x, z, h: rnd(1, 3.6), s: rnd(0.7, 1.2), hue });
    }
  }
  const tubeGeo = new THREE.CylinderGeometry(0.32, 0.42, 1, 12, 3, true);
  tubeGeo.translate(0, 0.5, 0);
  const tubeMat = new THREE.MeshStandardMaterial({ roughness: 0.8, side: THREE.DoubleSide });
  tubeMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTubeGlow = uniforms.uTubeGlow;
    sh.vertexShader = 'varying float vTubeY;\n' + sh.vertexShader.replace('#include <begin_vertex>', TUBE_VERT);
    sh.fragmentShader = 'uniform float uTubeGlow;\nvarying float vTubeY;\n' + sh.fragmentShader
      .replace('#include <emissivemap_fragment>', TUBE_GLOW);
  };
  caustics.apply(tubeMat, 'tube');
  const tubeMesh = new THREE.InstancedMesh(tubeGeo, tubeMat, tubes.length);
  tubes.forEach((t, i) => {
    q.setFromAxisAngle(Y, rnd(Math.PI * 2));
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rnd(-0.18, 0.18));
    q.multiply(tilt);
    m.compose(pv.set(t.x, groundY(t.x, t.z) - 0.2, t.z), q, sv.set(t.s, t.h, t.s));
    tubeMesh.setMatrixAt(i, m);
    tubeMesh.setColorAt(i, c.set(t.hue).offsetHSL(rnd(-0.03, 0.03), 0, rnd(-0.08, 0.04)));
  });
  tubeMesh.castShadow = true;
  tubeMesh.receiveShadow = true;
  tubeMesh.computeBoundingSphere();
  scene.add(tubeMesh);

  const kelp = buildKelp(rnd, caustics, uniforms);
  scene.add(kelp);

  const { chest, glowIn } = buildChest(caustics);
  scene.add(chest);

  // bubble sources: the chest's lid gap and the three air stones
  const emitters = [
    new THREE.Vector3(CHEST_POS.x, CHEST_POS.y + 0.9, CHEST_POS.z),
    ...STONES.map((s) => new THREE.Vector3(s.x, groundY(s.x, s.z) + 0.3, s.z)),
  ];
  return { uniforms, chestLight: glowIn, emitters, kelp, floor };
}

/** An open spot on the sand near a kelp bed (for eggs), away from the chest. */
export function sandSpot(rand) {
  for (let tries = 0; tries < 12; tries++) {
    const bed = BEDS[Math.floor(rand(BEDS.length))];
    const a = rand(Math.PI * 2), d = rand(4, 7);
    const x = bed.x + Math.cos(a) * d, z = bed.z + Math.sin(a) * d;
    if (Math.hypot(x, z) > 26 || Math.hypot(x - CHEST_POS.x, z - CHEST_POS.z) < 3) continue;
    return new THREE.Vector3(x, groundY(x, z), z);
  }
  return new THREE.Vector3(0, groundY(0, 0), -6);
}
