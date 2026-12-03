// Cosmos layer (frame: cosmos, unit Mpc, comoving at a = 1, origin at the box centre).
//
// The cosmic web is a Zel'dovich realisation of ΛCDM (src/cosmos/zeldovich.js). Each particle is a
// galaxy population tracer; the vertex shader moves it to x = a·(q + D(a)ψ) (physical expansion about
// the box centre plus gravitational growth) and assigns luminosity from its collapse state (knots >
// filaments > walls > voids) and the Zel'dovich caustic density, so the web lights up as it forms.
// Light is flux-conserving (src/render/points.js), so brightness falls off physically with distance.
import * as THREE from 'three';
import { Layer } from '../world/layer.js';
import { MPC, qaxis, qmul } from '../world/frames.js';
import { buildZeldovich } from '../cosmos/zeldovich.js';
import { POINT_HEAD, POINT_FS, pointUniforms, ADDITIVE, PointBatch, photometricScale, pxPerRad } from '../render/points.js';
import { SUN_CANDELA, blackbodyRGB } from '../core/color.js';
import { logFade } from '../engine/lod.js';
import { rng } from '../core/noise.js';

export const GSTAR_LUMINOSITY = 4.2e10;   // L☉ (V band-ish), Milky-Way-like

const WEB_VS = POINT_HEAD + /* glsl */`
in vec3 position;      // Lagrangian q (Mpc, box-centred)
in vec3 psi;           // displacement at D = 1 (Mpc)
in vec3 lam;           // deformation eigenvalues λ1 ≥ λ2 ≥ λ3 at D = 1
in vec4 rnd;           // per-particle randoms: luminosity scatter, colour, size, spare
uniform float D;       // linear growth factor
uniform float a;       // scale factor (physical expansion)
uniform float Lunit;   // mean galaxy intensity, cd / Mpc²
uniform float rWeight; // 1 / mean weight at a = 1
uniform float edge;    // comoving radius of the visible sphere (Mpc)
uniform float cull;
void main() {
  vec3 x = position + D * psi;
  vec3 c = smoothstep(vec3(0.35), vec3(0.95), D * lam);
  float j = abs((1.0 - D * lam.x) * (1.0 - D * lam.y) * (1.0 - D * lam.z));
  float caustic = min(1.0 / max(j, 1.0 / 40.0), 40.0);
  float w = 0.012 + 0.10 * c.x + 1.1 * c.x * c.y + 5.0 * c.x * c.y * c.z + 0.012 * caustic * c.x;
  // Luminosity function scatter (log-normal, σ ≈ 0.45 dex) and galaxy formation history (dimmer early).
  float lum = Lunit * w * rWeight * exp2(1.5 * (rnd.x - 0.5) * 2.0) * smoothstep(0.08, 0.6, a);
  float r = length(x);
  lum *= 1.0 - smoothstep(0.82 * edge, edge, r);
  // Colour: dense regions host red ellipticals, filaments and field host blue-white spirals.
  float red = clamp(0.25 + 0.6 * c.x * c.y * c.z + 0.2 * (rnd.y - 0.5), 0.0, 1.0);
  vec3 col = mix(vec3(0.82, 0.93, 1.32), vec3(1.25, 0.98, 0.72), red);
  float radius = 0.014 * sqrt(max(w * rWeight, 0.05)) * (0.6 + 0.8 * rnd.z);
  vec4 mv = modelViewMatrix * vec4(a * x, 1.0);
  footprint(mv, lum, col, radius);
  if (max(vFlux.r, max(vFlux.g, vFlux.b)) / (6.2831853 * vSigma * vSigma) < cull) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

export class CosmosLayer extends Layer {
  constructor(U) {
    super(U, 'cosmos', 'cosmos');
    this.near = 1e-9;   // Mpc; nothing in this layer writes depth
    this.far = 1e5;
  }

  async init() {
    const Z = buildZeldovich({ n: 64, box: 200, seed: 4242, smoothMpc: 2.2 });
    this.Z = Z;
    const N = Z.n ** 3;
    const r = rng(77);
    const rnd = new Float32Array(N * 4);
    for (let i = 0; i < N * 4; i++) rnd[i] = r();
    // Mean weight at a = 1 (same formula as the shader) for luminosity normalisation.
    const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    const weight = (i, D) => {
      const l1 = Z.lam[i * 3] * D, l2 = Z.lam[i * 3 + 1] * D, l3 = Z.lam[i * 3 + 2] * D;
      const c1 = sm(0.35, 0.95, l1), c2 = sm(0.35, 0.95, l2), c3 = sm(0.35, 0.95, l3);
      const j = Math.abs((1 - l1) * (1 - l2) * (1 - l3));
      const caustic = Math.min(1 / Math.max(j, 1 / 40), 40);
      return 0.012 + 0.1 * c1 + 1.1 * c1 * c2 + 5 * c1 * c2 * c3 + 0.012 * caustic * c1;
    };
    let sw = 0;
    for (let i = 0; i < N; i++) sw += weight(i, 1);
    this.meanWeight = sw / N;

    // G*: a filament galaxy (two axes collapsed, third not) near the box centre, in a modest group.
    let best = -1, bestScore = -1e9;
    for (let i = 0; i < N; i++) {
      const l1 = Z.lam[i * 3], l2 = Z.lam[i * 3 + 1], l3 = Z.lam[i * 3 + 2];
      if (!(l1 > 1.0 && l2 > 0.75 && l2 < 1.0 && l3 < 0.3)) continue;
      const x = [0, 1, 2].map((k) => Z.q[i * 3 + k] + Z.psi[i * 3 + k]);
      const rc = Math.hypot(...x);
      if (rc > 40) continue;
      const score = -rc;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best < 0) best = 0;
    this.gIndex = best;
    this.galaxyNode = [0, 1, 2].map((k) => Z.q[best * 3 + k] + Z.psi[best * 3 + k]);
    // Disk orientation of G*: tilted so the signature approach sees it at ~55° inclination.
    this.galaxyQuat = qmul(qaxis([0, 1, 0], 0.9), qaxis([1, 0, 0], 0.62));
    this.galaxyLuminosity = GSTAR_LUMINOSITY;

    // Mean galaxy luminosity per particle: j ≈ 1.2e8 L☉ / Mpc³ × V / N.
    this.Lmean = (1.2e8 * Z.box ** 3) / N;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Z.q, 3));
    g.setAttribute('psi', new THREE.BufferAttribute(Z.psi, 3));
    g.setAttribute('lam', new THREE.BufferAttribute(Z.lam, 3));
    // G* is drawn by its own batch (cross-fades with the galaxy layer): remove it here.
    rnd[best * 4] = -1e3;
    g.setAttribute('rnd', new THREE.BufferAttribute(rnd, 4));
    const mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: WEB_VS, fragmentShader: POINT_FS,
      uniforms: { ...pointUniforms(), D: { value: 1 }, a: { value: 1 }, Lunit: { value: 1 }, rWeight: { value: 1 / this.meanWeight }, edge: { value: 98 }, cull: { value: 2e-5 } },
      ...ADDITIVE,
    });
    this.web = new THREE.Points(g, mat);
    this.web.frustumCulled = false;
    this.scene.add(this.web);

    // G* as a single flux-conserving source until the galaxy layer takes over.
    const Ig = (GSTAR_LUMINOSITY * SUN_CANDELA) / (MPC * MPC);
    const col = blackbodyRGB(5600);
    this.gstar = new PointBatch({
      positions: new Float32Array([0, 0, 0]), intensity: new Float32Array([Ig]), color: new Float32Array(col),
      radius: new Float32Array([0.016]), origin: this.galaxyNode,
    });
    this.scene.add(this.gstar.points);
    this.handoff = 0;
    U_probe(this);
  }

  update(ctx, view) {
    const U = this.U;
    // Hand-off of G* to the galaxy layer: by angular size (it must be ≲ 8 px when the swap completes).
    const dM = Math.hypot(view.pos[0] - this.galaxyNode[0], view.pos[1] - this.galaxyNode[1], view.pos[2] - this.galaxyNode[2]) * MPC;
    this.handoff = ctx.lod.decide('cosmos.gstarHandoff', () => 1 - logFade(dM, 4.5 * MPC, 11 * MPC));
    U.galaxyHandoff = this.handoff;
    // The web itself fades once the camera is deep inside G* (it is then a uniform, invisible glow).
    this.webGain = ctx.lod.decide('cosmos.webGain', () => logFade(dM, 2e19, 2e20));
  }

  prepare(ctx, view) {
    super.prepare(ctx, view);
    const U = this.U;
    const a = U.clocks.a, D = U.clocks.D;
    const u = this.web.material.uniforms;
    u.D.value = D;
    u.a.value = a;
    u.Lunit.value = (this.Lmean * SUN_CANDELA) / (MPC * MPC);
    u.fluxScale.value = photometricScale(view, ctx.height);
    u.pxPerRad.value = pxPerRad(view, ctx.height);
    u.gain.value = this.webGain;
    u.fadeNear.value = 0.02;
    u.near.value = this.near;
    this.web.position.set(-view.pos[0], -view.pos[1], -view.pos[2]);
    this.gstar.origin = this.galaxyNode;
    this.gstar.place(view, ctx.height, { near: this.near });
    this.gstar.u.gain.value = 1 - this.handoff;
  }
}

function U_probe(layer) {
  layer.U.probes.cosmos = () => ({ node: layer.galaxyNode, gIndex: layer.gIndex, meanWeight: layer.meanWeight, rms: layer.Z.rmsDisplacement });
}
