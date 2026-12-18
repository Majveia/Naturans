// Atmosphere look-up tables for Veyra (Hillaire 2020), rendered with full-screen passes.
//
// Static (regenerated when ATMO_PARAMS.version changes, i.e. on setAtmosphereSky):
//   transmittance  256×64   T(r, μ) to the top of the atmosphere (Bruneton parameterisation)
//   multi-scatter   32×32   Ψms(r, μs): isotropic multiple-scattering transfer incl. ground bounce
//   irradiance      64×16   sky irradiance on a horizontal surface E(r, μs) / E_sun
// Per frame (camera-dependent; the caller picks the set for the camera's position):
//   inside the atmosphere
//     sky-view     192×108  radiance for every view direction (+ grey transmittance in alpha)
//     AP volume    32×64×32 in-scattering + transmittance per direction and distance slice (MRT atlas)
//   in space
//     disk         256×256  aerial perspective + limb glow for every ray that meets the atmosphere,
//                           parameterised by azimuth about the nadir axis and impact parameter
// In-scattering in the per-frame LUTs is stored × LUT.scale (half floats keep twilight skies exact).
import * as THREE from 'three';
import { ATMO, ATMO_PARAMS, ATMO_GLSL, LUT } from '../atmosphere.js';

const PRE = /* glsl */`
precision highp float;
uniform vec3 camPlanet;
uniform vec3 sunDir;
` + ATMO_GLSL;

const VS = /* glsl */`
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const TRANS_FS = PRE + /* glsl */`
out vec4 o;
void main() {
  vec2 x = floor(gl_FragCoord.xy) / (TRANS_SIZE - 1.0);
  float r, mu;
  transParams(x, r, mu);
  float tTop = max(0.0, -r * mu + sqrt(max(r * r * (mu * mu - 1.0) + A_TOP * A_TOP, 0.0)));
  const int N = 48;
  float dt = tTop / float(N);
  vec3 tau = vec3(0.0);
  for (int i = 0; i < N; i++) {
    float t = (float(i) + 0.5) * dt;
    float rr = sqrt(r * r + t * t + 2.0 * r * mu * t);
    tau += atmoExtinction(atmoDensity(rr - A_R)) * dt;
  }
  o = vec4(exp(-tau), 1.0);
}`;

// Hillaire 2020 §5.5: second-order luminance with an isotropic phase from 64 directions, and the
// transfer fms; Ψms = L2 / (1 − fms) (infinite series of isotropic bounces).
const MS_FS = PRE + /* glsl */`
out vec4 o;
void main() {
  vec2 x = floor(gl_FragCoord.xy) / (MS_SIZE - 1.0);
  float muS = x.x * 2.0 - 1.0;
  float r = A_R + clamp(x.y, 0.002, 0.998) * (A_TOP - A_R);
  vec3 p = vec3(0.0, 0.0, r);
  vec3 s = vec3(sqrt(max(1.0 - muS * muS, 0.0)), 0.0, muS);
  vec3 L2 = vec3(0.0), F = vec3(0.0);
  const float ISO = 0.0795775;   // 1 / 4π
  for (int k = 0; k < 64; k++) {
    float a = (float(k - (k / 8) * 8) + 0.5) / 8.0, b = (float(k / 8) + 0.5) / 8.0;
    float cosT = 1.0 - 2.0 * b, sinT = sqrt(max(1.0 - cosT * cosT, 0.0));
    float ph = 2.0 * PI * a;
    vec3 rd = vec3(sinT * cos(ph), sinT * sin(ph), cosT);
    vec2 ta = raySphere(p, rd, A_TOP);
    vec2 tg = raySphere(p, rd, A_R);
    bool ground = tg.x > 0.0 && tg.x < 1e29;
    float t1 = ground ? tg.x : ta.y;
    const int N = 20;
    float dt = t1 / float(N);
    vec3 T = vec3(1.0), L = vec3(0.0), f = vec3(0.0);
    for (int i = 0; i < N; i++) {
      vec3 q = p + rd * ((float(i) + 0.5) * dt);
      float rq = length(q);
      vec3 d = atmoDensity(rq - A_R);
      vec3 sc = atmoBR * d.x + vec3(atmoBM * d.y);
      vec3 ext = max(atmoExtinction(d), vec3(1e-12));
      vec3 Ts = exp(-ext * dt);
      vec3 S = sunTrans(rq, dot(q, s) / rq) * sc * ISO;
      L += T * (S - S * Ts) / ext;
      f += T * (sc - sc * Ts) / ext;
      T *= Ts;
    }
    if (ground) {
      vec3 g = p + rd * tg.x;
      float mg = dot(normalize(g), s);
      L += T * sunTrans(A_R, mg) * max(mg, 0.0) * A_GROUND / PI;
    }
    L2 += L / 64.0;
    F += f / 64.0;
  }
  o = vec4(L2 / max(1.0 - F, vec3(1e-3)), 1.0);
}`;

// Sky irradiance on a horizontal surface: cosine-weighted hemisphere (symmetric about the sun plane),
// E = π · mean(L).
const IRR_FS = PRE + /* glsl */`
out vec4 o;
void main() {
  vec2 x = floor(gl_FragCoord.xy) / (IRR_SIZE - 1.0);
  float muS = x.x * 1.4 - 0.4;
  float r = A_R + 1.0 + x.y * (A_TOP - A_R - 2.0);
  vec3 p = vec3(0.0, 0.0, r);
  vec3 s = vec3(sqrt(max(1.0 - muS * muS, 0.0)), 0.0, muS);
  vec3 E = vec3(0.0);
  for (int k = 0; k < 64; k++) {
    float a = (float(k - (k / 8) * 8) + 0.5) / 8.0, b = (float(k / 8) + 0.5) / 8.0;
    float cosT = sqrt(1.0 - b), sinT = sqrt(b);
    float ph = PI * a;
    vec3 rd = vec3(sinT * cos(ph), sinT * sin(ph), cosT);
    vec2 ta = raySphere(p, rd, A_TOP);
    vec3 T;
    E += atmoMarch(p, rd, 0.0, max(ta.y, 0.0), s, 16, T);
  }
  o = vec4(E * (PI / 64.0), 1.0);
}`;

// Local frame at the camera for the camera-centric LUTs (same as apFrame() in the samplers).
const SKY_FS = PRE + /* glsl */`
out vec4 o;
void main() {
  vec2 x = floor(gl_FragCoord.xy) / (SKY_SIZE - 1.0);
  float r = length(camPlanet);
  vec3 up, sx;
  apFrame(up, sx);
  vec3 d = skyUVToDir(x, r);
  vec3 rd = normalize(sx * d.x + up * d.y + cross(up, sx) * d.z);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  vec2 tg = raySphere(camPlanet, rd, A_R);
  float t1 = (tg.x > 0.0 && tg.x < 1e29) ? tg.x : ta.y;
  vec3 T;
  vec3 L = atmoMarch(camPlanet, rd, max(ta.x, 0.0), max(t1, 0.0), sunDir, 28, T);
  o = vec4(L * A_LSCALE, dot(T, vec3(0.2126, 0.7152, 0.0722)));
}`;

const AP_FS = PRE + /* glsl */`
layout(location = 0) out vec4 oL;
layout(location = 1) out vec4 oT;
void main() {
  vec2 f = floor(gl_FragCoord.xy);
  float k = floor(f.x / AP_SIZE.x);
  float i = f.x - k * AP_SIZE.x;
  vec2 x = vec2(i / (AP_SIZE.x - 1.0), f.y / (AP_SIZE.y - 1.0));
  float r = length(camPlanet);
  vec3 up, sx;
  apFrame(up, sx);
  vec3 d = skyUVToDir(x, r);
  vec3 rd = normalize(sx * d.x + up * d.y + cross(up, sx) * d.z);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  vec2 tg = raySphere(camPlanet, rd, A_R);
  float tS = max(ta.x, 0.0);
  float s1 = (k + 1.0) / AP_SIZE.z;
  float t1 = min(tS + atmoAPParams.x * s1 * s1, ta.y);
  if (tg.x > 0.0 && tg.x < 1e29) t1 = min(t1, tg.x);
  vec3 T;
  vec3 L = atmoMarch(camPlanet, rd, tS, max(t1, tS), sunDir, 12, T);
  oL = vec4(L * A_LSCALE, 1.0);
  oT = vec4(T, 1.0);
}`;

// Disk LUT (camera in space). Texel (u, v): u = φ/π, the azimuth about the nadir axis measured from the
// sun's side; v < 0.75: rays that meet the ground, impact parameter b = R·x with
// v = 0.75·sqrt(1 − sqrt(1 − x²)) (dense toward the limb); v ≥ 0.75: rays that only cross the
// atmosphere, b = R + (top − R)·((v − 0.75)/0.25)². rgb: in-scattering × scale, a: grey transmittance.
export const DISK_GLSL = /* glsl */`
uniform vec3 diskN;    // nadir (unit, camera → planet centre)
uniform vec3 diskE1;   // ⟂ nadir, toward the sun's side
uniform vec3 diskE2;   // diskN × diskE1
const vec2 DISK_SIZE = vec2(${LUT.disk[0].toFixed(1)}, ${LUT.disk[1].toFixed(1)});
// Ray direction → disk LUT coordinates (texture space); false when the ray misses the atmosphere.
bool diskUV(vec3 rd, out vec2 uv) {
  float b = length(cross(camPlanet, rd));
  if (b >= A_TOP || dot(rd, diskN) <= 0.0) return false;
  vec3 q = rd - diskN * dot(rd, diskN);
  float phi = abs(atan(dot(q, diskE2), dot(q, diskE1)));
  float v;
  if (b < A_R) {
    float x = b / A_R;
    v = 0.75 * sqrt(1.0 - sqrt(max(1.0 - x * x, 0.0)));
    v = clamp(v, 0.5 / DISK_SIZE.y, 0.75 - 0.5 / DISK_SIZE.y);
  } else {
    v = 0.75 + 0.25 * sqrt((b - A_R) / (A_TOP - A_R));
    v = clamp(v, 0.75 + 0.5 / DISK_SIZE.y, 1.0 - 0.5 / DISK_SIZE.y);
  }
  uv = vec2(phi / PI, v);
  return true;
}`;

const DISK_FS = PRE + DISK_GLSL + /* glsl */`
out vec4 o;
void main() {
  vec2 c = (floor(gl_FragCoord.xy) + 0.5) / DISK_SIZE;
  float phi = PI * c.x;
  float b;
  if (c.y < 0.75) {
    float g = c.y / 0.75;
    float w = 1.0 - g * g;
    b = A_R * sqrt(max(1.0 - w * w, 0.0));
  } else {
    float w = (c.y - 0.75) / 0.25;
    b = A_R + (A_TOP - A_R) * w * w;
  }
  float D = length(camPlanet);
  float sinT = clamp(b / D, 0.0, 1.0), cosT = sqrt(max(1.0 - sinT * sinT, 0.0));
  vec3 rd = normalize(diskN * cosT + (diskE1 * cos(phi) + diskE2 * sin(phi)) * sinT);
  // Chord geometry from the impact parameter (exact for distant cameras).
  float tc = D * cosT;
  float hT = sqrt(max(A_TOP * A_TOP - b * b, 0.0));
  float t0 = max(tc - hT, 0.0), t1 = tc + hT;
  if (b < A_R) t1 = tc - sqrt(max(A_R * A_R - b * b, 0.0));
  vec3 ro = camPlanet + rd * t0;   // march from the entry point (float precision)
  vec3 T;
  vec3 L = atmoMarch(ro, rd, 0.0, max(t1 - t0, 0.0), sunDir, 24, T);
  o = vec4(L * A_LSCALE, dot(T, vec3(0.2126, 0.7152, 0.0722)));
}`;

function rt(w, h, opts = {}) {
  const t = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, ...opts,
  });
  for (const tex of t.textures) {
    tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  return t;
}

export class AtmosphereLUTs {
  // shared: the planet layer's shared uniform objects (makeShared()); textures are published there.
  constructor(shared) {
    this.shared = shared;
    this.version = -1;
    this.targets = {
      trans: rt(...LUT.trans), ms: rt(...LUT.ms), irr: rt(...LUT.irr), sky: rt(...LUT.sky),
      ap: rt(LUT.ap[0] * LUT.ap[2], LUT.ap[1], { count: 2 }), disk: rt(...LUT.disk),
    };
    this.disk = { diskN: { value: new THREE.Vector3() }, diskE1: { value: new THREE.Vector3() }, diskE2: { value: new THREE.Vector3() } };
    const uniforms = { ...shared, ...this.disk };
    const mk = (fs) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: fs, uniforms,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    this.mats = { trans: mk(TRANS_FS), ms: mk(MS_FS), irr: mk(IRR_FS), sky: mk(SKY_FS), ap: mk(AP_FS), disk: mk(DISK_FS) };
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(g, this.mats.trans);
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const s = shared;
    s.atmoTrans.value = this.targets.trans.texture;
    s.atmoMS.value = this.targets.ms.texture;
    s.atmoIrr.value = this.targets.irr.texture;
    s.atmoSky.value = this.targets.sky.texture;
    s.atmoAP.value = this.targets.ap.textures[0];
    s.atmoAPT.value = this.targets.ap.textures[1];
    this.diskTexture = this.targets.disk.texture;
    this.passes = 0;
  }

  pass(renderer, name) {
    this.quad.material = this.mats[name];
    renderer.setRenderTarget(this.targets[name]);
    renderer.render(this.scene, this.cam);
    this.passes++;
  }

  // Static LUTs (only when the air changed).
  ensureStatic(renderer) {
    if (this.version === ATMO_PARAMS.version) return false;
    const P = ATMO_PARAMS, s = this.shared;
    s.atmoBR.value.set(...P.betaR);
    s.atmoBM.value = P.betaM;
    s.atmoMext.value = P.mieExt;
    s.atmoHM.value = P.HM;
    s.atmoG.value = P.g;
    s.atmoAbs.value.set(...P.absorb);
    s.atmoBO.value.set(...P.betaO);
    const prev = renderer.getRenderTarget();
    this.pass(renderer, 'trans');
    this.pass(renderer, 'ms');
    this.pass(renderer, 'irr');
    renderer.setRenderTarget(prev);
    this.version = P.version;
    return true;
  }

  // Per-frame LUTs for the camera (planet-frame position cam [m], float64 array) and the sun.
  // Returns 'inside' or 'space'.
  update(renderer, cam, sunDir) {
    this.ensureStatic(renderer);
    const s = this.shared;
    const r = Math.hypot(cam[0], cam[1], cam[2]);
    const top = ATMO.R + ATMO.top;
    const prev = renderer.getRenderTarget();
    let mode;
    if (r < top) {
      const horizon = Math.sqrt(Math.max(r * r - ATMO.R * ATMO.R, 0));
      s.atmoAPParams.value.set(horizon + 250e3, 1, 1, 0);
      this.pass(renderer, 'sky');
      this.pass(renderer, 'ap');
      mode = 'inside';
    } else {
      s.atmoAPParams.value.set(1e5, 0, 0, 1);
      const n = this.disk.diskN.value.set(-cam[0] / r, -cam[1] / r, -cam[2] / r);
      const e1 = this.disk.diskE1.value.copy(sunDir).addScaledVector(n, -n.dot(sunDir));
      if (e1.lengthSq() < 1e-10) e1.set(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0).addScaledVector(n, -n.dot(e1));
      e1.normalize();
      this.disk.diskE2.value.crossVectors(n, e1).normalize();
      this.pass(renderer, 'disk');
      mode = 'space';
    }
    renderer.setRenderTarget(prev);
    return mode;
  }
}
