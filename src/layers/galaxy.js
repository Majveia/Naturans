// Galaxy layer (frame: galaxy G*, unit pc, disk in XZ, +Y north).
//
//   clouds   ~150k star clouds (old disk, young arms, HII regions, bulge), flux-conserving
//   local    ~37k individual stars within 260 pc of S* (replace the clouds there, same light)
//   nebula   raymarched emission nebula 35 pc from S*: Hα shell, OIII core, dust pillars
// The whole layer fades in as the cosmos layer hands G* over (U.galaxyHandoff).
import * as THREE from 'three';
import { Layer } from '../world/layer.js';
import { PC } from '../world/frames.js';
import { PointBatch, photometricScale, pxPerRad } from '../render/points.js';
import { buildGalaxy, buildLocalStars, NEBULA } from '../galaxy/model.js';
export { NEBULA };
import { makeNoiseTexture3D } from '../render/noise3d.js';
import { SUN_CANDELA, blackbodyRGB } from '../core/color.js';
import { GSTAR_LUMINOSITY } from './cosmos.js';
import { logFade } from '../engine/lod.js';


const NEB_VS = /* glsl */`
precision highp float;
in vec3 position;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
out vec3 vLocal;
void main() {
  vLocal = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const NEB_FS = /* glsl */`
precision highp float;
precision highp sampler3D;
uniform sampler3D noiseTex;
uniform vec3 camLocal;     // camera in box units ([-1,1]³ is the box)
uniform float halfPc;      // box half-size in pc
uniform float emis;        // pre-exposed emission scale (per pc of path)
uniform float gain;
uniform vec3 starDir;      // unused for now (ionising cluster at the centre)
in vec3 vLocal;
out vec4 outColor;

float nz(vec3 p, float s, int ch) { vec4 v = texture(noiseTex, p * s); return ch == 0 ? v.r : ch == 1 ? v.g : ch == 2 ? v.b : v.a; }

// Density model: a wind-blown shell (radius 0.55) torn into filaments, with dust pillars pointing at
// the ionising cluster in the centre. Returns (ionised gas, dust, OIII fraction).
vec3 field(vec3 p) {
  float r = length(p);
  vec3 w = p + 0.22 * (vec3(nz(p, 0.31, 0), nz(p + 3.1, 0.31, 0), nz(p - 1.7, 0.31, 0)) - 0.5);
  float rw = length(w);
  float shell = exp(-pow((rw - 0.56) / 0.17, 2.0));
  float fil = nz(w, 0.62, 2);
  float fine = nz(w, 1.4, 1);
  float gas = shell * (0.25 + 1.6 * fil * fil) * (0.55 + 0.9 * fine);
  // Pillars: dense columns on the far side, elongated radially.
  vec3 dir = normalize(w + 1e-4);
  float ang = nz(dir * 2.0 + 7.0, 0.5, 0);
  float pillar = smoothstep(0.62, 0.8, ang) * smoothstep(0.35, 0.55, rw) * (1.0 - smoothstep(0.75, 0.95, rw));
  float dust = 2.8 * pillar * (0.6 + 0.8 * fine) + 0.35 * smoothstep(0.62, 0.9, rw) * fil;
  gas *= 1.0 - smoothstep(0.8, 1.0, r);
  dust *= 1.0 - smoothstep(0.85, 1.0, r);
  float oiii = 1.0 - smoothstep(0.25, 0.55, rw);
  return vec3(gas, dust, oiii);
}

void main() {
  vec3 ro = camLocal;
  vec3 rd = normalize(vLocal - camLocal);
  vec3 inv = 1.0 / rd;
  vec3 t0 = (-1.0 - ro) * inv, t1 = (1.0 - ro) * inv;
  vec3 tmin = min(t0, t1), tmax = max(t0, t1);
  float ta = max(max(max(tmin.x, tmin.y), tmin.z), 0.0);
  float tb = min(min(tmax.x, tmax.y), tmax.z);
  if (tb <= ta) discard;
  const int STEPS = 56;
  float dt = (tb - ta) / float(STEPS);
  // Interleaved-gradient jitter hides step banding (TPDF dither does the rest in post).
  float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = ta + dt * j;
  vec3 col = vec3(0.0);
  float trans = 1.0;
  vec3 hAlpha = vec3(1.9, 0.62, 0.78) * 0.85;
  vec3 oIII = vec3(0.25, 1.15, 1.05);
  vec3 sII = vec3(1.6, 0.25, 0.3);
  float dsPc = dt * halfPc;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * t;
    vec3 f = field(p);
    vec3 c = mix(mix(hAlpha, sII, 0.25 * f.x), oIII, f.z * 0.7);
    float e = f.x * f.x;
    col += trans * c * e * emis * dsPc;
    trans *= exp(-f.y * 0.55 * dsPc);
    if (trans < 0.01) break;
    t += dt;
  }
  outColor = vec4(min(col * gain, vec3(60000.0)), 1.0 - trans);
}`;

export class GalaxyLayer extends Layer {
  constructor(U) {
    super(U, 'galaxy', 'galaxy');
    this.near = 1e-9;
    this.far = 1e7;
  }

  async init() {
    const U = this.U;
    const star = U.starInGalaxy;
    const g = buildGalaxy({ star, totalL: GSTAR_LUMINOSITY });
    const unit = SUN_CANDELA / (PC * PC);         // cd/pc² per L☉
    const toI = (lum) => { const out = new Float32Array(lum.length); for (let i = 0; i < lum.length; i++) out[i] = lum[i] * unit; return out; };
    this.clouds = new PointBatch({ positions: g.positions, intensity: toI(g.lum), color: g.color, radius: g.radius, origin: [0, 0, 0] });
    this.scene.add(this.clouds.points);
    const s = buildLocalStars({ totalL: g.removedL });
    this.local = new PointBatch({ positions: s.positions, intensity: toI(s.lum), color: s.color, radius: s.radius, origin: star });
    this.scene.add(this.local.points);
    // Ionising cluster of the nebula (hot O/B stars), drawn as points too.
    const nc = [U.starInGalaxy[0] + NEBULA.offset[0], U.starInGalaxy[1] + NEBULA.offset[1], U.starInGalaxy[2] + NEBULA.offset[2]];
    this.nebulaCentre = nc;
    const cl = [[0, 0, 0, 6e4, 38000], [0.9, -0.4, 0.3, 2.2e4, 32000], [-0.6, 0.5, -0.8, 1.5e4, 30000], [0.3, 1.1, 0.6, 8e3, 26000], [-1.2, -0.7, 0.4, 5e3, 24000]];
    const cpos = new Float32Array(cl.length * 3), cI = new Float32Array(cl.length), cC = new Float32Array(cl.length * 3), cR = new Float32Array(cl.length);
    cl.forEach(([x, y, z, L, T], i) => {
      cpos.set([x, y, z], i * 3); cI[i] = L * unit; cC.set(blackbodyRGB(T), i * 3);
    });
    this.cluster = new PointBatch({ positions: cpos, intensity: cI, color: cC, radius: cR, origin: nc });
    this.scene.add(this.cluster.points);
    // Nebula volume.
    const H = NEBULA.half;
    const geo = new THREE.BoxGeometry(2, 2, 2);
    this.nebulaMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: NEB_VS, fragmentShader: NEB_FS,
      uniforms: { noiseTex: { value: makeNoiseTexture3D(64, 5) }, camLocal: { value: new THREE.Vector3() }, halfPc: { value: H }, emis: { value: 1 }, gain: { value: 1 }, starDir: { value: new THREE.Vector3() } },
      side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.nebula = new THREE.Mesh(geo, this.nebulaMat);
    this.nebula.scale.setScalar(H);
    this.nebula.frustumCulled = false;
    this.nebula.renderOrder = 1;   // after the points, so its dust attenuates what lies behind
    this.scene.add(this.nebula);
    this.gain = 0;
    U.probes.galaxy = () => ({ clouds: this.clouds.count, local: this.local.count, removedL: g.removedL });
  }

  update(ctx, view) {
    const U = this.U;
    this.gain = U.galaxyHandoff ?? 1;
    // Camera distance to the nebula (pc): the volume is drawn only when it covers enough pixels.
    const nc = this.nebulaCentre;
    const dn = Math.hypot(view.pos[0] - nc[0], view.pos[1] - nc[1], view.pos[2] - nc[2]);
    // …and only when it can show at all: its brightest surface (≈3e-6 kcd/m², ×3 margin) times the
    // exposure must reach ~0.3 of an 8-bit step after tone mapping. Below that the ray march costs
    // up to ~600 ms SwiftShader per frame for pixels that are exactly 0 (planet-orbit at ev −4.8).
    const peak = 1e-5 * view.exposure;
    this.nebulaGain = ctx.lod.decide('galaxy.nebula', () => (1 - logFade(dn, 2500, 6000)) * logFade(peak, 2e-4, 8e-4));
  }

  prepare(ctx, view) {
    super.prepare(ctx, view);
    const h = ctx.height;
    for (const b of [this.clouds, this.local, this.cluster]) {
      b.place(view, h, { near: this.near });
      b.u.gain.value = this.gain;
    }
    // Star clouds are ~100 pc objects: fade them as the camera enters them.
    this.clouds.u.fadeNear.value = 60;
    this.clouds.u.maxSize.value = 384;
    const nc = this.nebulaCentre, H = NEBULA.half;
    this.nebula.position.set(nc[0] - view.pos[0], nc[1] - view.pos[1], nc[2] - view.pos[2]);
    this.nebula.visible = this.nebulaGain > 0;
    const u = this.nebulaMat.uniforms;
    u.camLocal.value.set((view.pos[0] - nc[0]) / H, (view.pos[1] - nc[1]) / H, (view.pos[2] - nc[2]) / H);
    // Surface brightness: a ~20 pc path through the bright shell gives ≈ 19 mag/arcsec² (3e-6 kcd/m²).
    u.emis.value = 1.6e-7 * view.exposure;
    u.gain.value = this.gain * this.nebulaGain;
    this.fluxScale = photometricScale(view, h);
    this.pxPerRad = pxPerRad(view, h);
  }
}
