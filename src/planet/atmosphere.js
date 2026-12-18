// Veyra's atmosphere: physical constants + the shared GLSL used by everything drawn in the planet frame.
//
// Model (Hillaire 2020, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique"):
//   * Rayleigh + Mie (Cornette–Shanks) scattering, aerosol absorption, an ozone layer; exponential and
//     tent density profiles. The coefficients are UNIFORMS fed from ATMO_PARAMS (setAtmosphereSky), so
//     an art direction can swap the air; the static LUTs regenerate when the parameters change.
//   * LUTs (src/planet/render/atmo-lut.js), static: transmittance T(r, μ), multiple-scattering transfer
//     Ψms(r, μs), sky irradiance E(r, μs); per frame: the sky-view LUT and a camera-centric
//     aerial-perspective volume (camera inside the atmosphere), or the "disk" LUT (camera in space:
//     aerial perspective + limb glow for every ray, applied per pixel by the sky renderer).
//   * The planet's shadow is part of the sun transmittance (soft over the star's angular radius), so
//     the terminator, the twilight wedge and the shadow cast on the atmosphere come out of the model.
//
// Public GLSL API (terrain, water, town, actors use it; keep these signatures stable):
//   vec2  raySphere(vec3 ro, vec3 rd, float R)                 entry/exit distances (1e30, -1e30 = miss)
//   vec3  sunTransmittance(vec3 p, vec3 s)                      sunlight reaching planet-frame point p,
//                                                                incl. planet shadow and cloud shadow
//   vec3  inscatter(ro, rd, t0, t1, s, steps, out vec3 trans)   in-scattered radiance per unit solar
//                                                                illuminance on [t0, t1] and the view
//                                                                transmittance. When ro is the camera it is a
//                                                                LUT lookup; with the camera in space it returns
//                                                                (0, trans 1) because the sky renderer applies
//                                                                aerial perspective per pixel over the disk.
//   vec3  aerial(vec3 rel, out vec3 trans)                      the same for a camera-relative position
//   vec3  skyAmbient(float sinElev)                             sky irradiance on a horizontal surface at sea
//   vec3  skyAmbient(float sinElev, float h)                    level (or altitude h, m) per unit solar
//                                                                illuminance
//   vec3  skyRadiance(vec3 p, vec3 rd)                          sky radiance per unit solar illuminance seen
//                                                                from p along rd (reflections)
//   float cloudShadow(vec3 p, vec3 s)                           fraction of sunlight passing the cloud deck
// Gravity 7.4 m/s² → scale height ≈ 10.5 km; 0.82 bar; aerosol-rich coastal air; a thin ozone layer.
export const ATMO = {
  R: 5.2e6,
  top: 110e3,
  HR: 10.5e3,
  HM: 1.4e3,
  betaR: [5.8e-6 * 0.8, 13.5e-6 * 0.8, 33.1e-6 * 0.8],
  betaM: 18e-6,
  mieExt: 1.11,
  g: 0.78,
  // Ozone absorption at peak density (m⁻¹; 0.85 × Earth) and its tent profile.
  betaO: [0.65e-6 * 0.85, 1.881e-6 * 0.85, 0.085e-6 * 0.85],
  ozoneH: 25e3,
  ozoneW: 15e3,
  // Mean surface albedo seen by multiply-scattered light (ocean-dominated world).
  groundAlbedo: 0.1,
  // Angular radius of the star seen from Veyra (rad): R* / a = 0.93 R_sun / 0.86 AU.
  sunAngularRadius: 0.0050,
  // Cloud deck used for cloud shadows (m above sea level).
  cloudBase: 1400,
  cloudTop: 2600,
};

// Live scattering parameters (what the shaders and the LUTs use). Change them with setAtmosphereSky();
// `version` lets the LUT module notice and regenerate.
export const ATMO_PARAMS = {
  betaR: ATMO.betaR.slice(),
  betaM: ATMO.betaM,
  mieExt: ATMO.mieExt,
  HM: ATMO.HM,
  g: ATMO.g,
  absorb: [0, 0, 0],          // aerosol absorption at sea level (m⁻¹), carried by the aerosol profile
  betaO: ATMO.betaO.slice(),
  version: 0,
};

// Apply an art-direction sky block { rayleigh, mie, mieH, g, absorb[3] } (src/planet/artdir.js):
// rayleigh scales Earth's Rayleigh coefficients, mie is the sea-level aerosol scattering coefficient
// (m⁻¹) with scale height mieH (m), g the aerosol asymmetry, absorb an extra absorption (m⁻¹ at sea
// level, following the aerosol) that colours the haze and twilight.
export function setAtmosphereSky(sky = {}) {
  const k = sky.rayleigh ?? 0.8;
  ATMO_PARAMS.betaR = [5.8e-6 * k, 13.5e-6 * k, 33.1e-6 * k];
  ATMO_PARAMS.betaM = sky.mie ?? ATMO.betaM;
  ATMO_PARAMS.HM = sky.mieH ?? ATMO.HM;
  ATMO_PARAMS.g = sky.g ?? ATMO.g;
  ATMO_PARAMS.absorb = (sky.absorb || [0, 0, 0]).slice(0, 3);
  ATMO_PARAMS.version++;
  return ATMO_PARAMS;
}

export const LUT = {
  trans: [256, 64],
  ms: [32, 32],
  irr: [64, 16],
  sky: [192, 108],
  ap: [32, 64, 32],      // azimuth, zenith, distance slices (2D atlas: slices side by side)
  disk: [256, 256],      // azimuth about the nadir axis × impact parameter (camera in space)
  // In-scattering in the per-frame LUTs is stored × scale (half-float range for dim twilight skies).
  scale: 1e4,
};

// Medium + LUT parameterisations, shared by the LUT generators and the samplers.
export const ATMO_CORE = /* glsl */`
#ifndef PI
#define PI 3.14159265359
#endif
uniform vec3 atmoBR;     // Rayleigh scattering at sea level (m⁻¹)
uniform float atmoBM;    // aerosol scattering at sea level (m⁻¹)
uniform float atmoMext;  // aerosol extinction / scattering
uniform float atmoHM;    // aerosol scale height (m)
uniform float atmoG;     // aerosol asymmetry
uniform vec3 atmoAbs;    // aerosol absorption at sea level (m⁻¹)
uniform vec3 atmoBO;     // ozone absorption at peak (m⁻¹)
const float A_R = ${ATMO.R.toFixed(1)};
const float A_TOP = ${(ATMO.R + ATMO.top).toFixed(1)};
const float A_HR = ${ATMO.HR.toFixed(1)};
const float A_OH = ${ATMO.ozoneH.toFixed(1)};
const float A_OW = ${ATMO.ozoneW.toFixed(1)};
const float A_GROUND = ${ATMO.groundAlbedo.toFixed(3)};
const float SUN_ANG = ${ATMO.sunAngularRadius.toFixed(5)};
const float A_LSCALE = ${LUT.scale.toFixed(1)};
const vec2 TRANS_SIZE = vec2(${LUT.trans[0].toFixed(1)}, ${LUT.trans[1].toFixed(1)});
const vec2 MS_SIZE = vec2(${LUT.ms[0].toFixed(1)}, ${LUT.ms[1].toFixed(1)});
const vec2 IRR_SIZE = vec2(${LUT.irr[0].toFixed(1)}, ${LUT.irr[1].toFixed(1)});
const vec2 SKY_SIZE = vec2(${LUT.sky[0].toFixed(1)}, ${LUT.sky[1].toFixed(1)});
const vec3 AP_SIZE = vec3(${LUT.ap.map((x) => x.toFixed(1)).join(', ')});

vec2 raySphere(vec3 ro, vec3 rd, float R) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - R * R;
  float h = b * b - c;
  if (h < 0.0) return vec2(1e30, -1e30);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// Densities at altitude h (m): Rayleigh, aerosol, ozone.
vec3 atmoDensity(float h) {
  return vec3(exp(-h / A_HR), exp(-h / atmoHM), max(0.0, 1.0 - abs(h - A_OH) / A_OW));
}
vec3 atmoExtinction(vec3 d) { return atmoBR * d.x + vec3(atmoBM * atmoMext * d.y) + atmoAbs * d.y + atmoBO * d.z; }

float phaseR(float c) { return 0.0596831 * (1.0 + c * c); }
float phaseM(float c) {
  float g = atmoG, g2 = g * g;
  return 0.1193662 * (1.0 - g2) * (1.0 + c * c) / ((2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}

// ---- transmittance LUT parameterisation (Bruneton 2017) -------------------------------------------
vec2 transUV(float r, float mu) {
  float H = sqrt(A_TOP * A_TOP - A_R * A_R);
  float rho = sqrt(max(r * r - A_R * A_R, 0.0));
  float disc = r * r * (mu * mu - 1.0) + A_TOP * A_TOP;
  float d = max(0.0, -r * mu + sqrt(max(disc, 0.0)));
  float dmin = A_TOP - r, dmax = rho + H;
  float xmu = (d - dmin) / max(dmax - dmin, 1.0);
  return vec2(xmu, rho / H) * (1.0 - 1.0 / TRANS_SIZE) + 0.5 / TRANS_SIZE;
}
// Unit coordinates (texel centres at i / (size − 1)) → (r, μ).
void transParams(vec2 x, out float r, out float mu) {
  float H = sqrt(A_TOP * A_TOP - A_R * A_R);
  float rho = H * x.y;
  r = sqrt(rho * rho + A_R * A_R);
  float dmin = A_TOP - r, dmax = rho + H;
  float d = dmin + x.x * (dmax - dmin);
  mu = d < 1.0 ? 1.0 : (H * H - rho * rho - d * d) / (2.0 * r * d);
  mu = clamp(mu, -1.0, 1.0);
}

// ---- sky-view parameterisation (Hillaire 2020): azimuth from the sun, zenith squeezed at the horizon
vec2 skyParamsToUV(float r, float cosV, float cosL, vec2 size) {
  float vH = sqrt(max(r * r - A_R * A_R, 0.0));
  float beta = max(acos(clamp(vH / r, -1.0, 1.0)), 1e-4);
  float zh = PI - beta;
  float vza = acos(clamp(cosV, -1.0, 1.0));
  float v;
  if (vza < zh) { float c = clamp(vza / zh, 0.0, 1.0); v = 0.5 * (1.0 - sqrt(1.0 - c)); }
  else { float c = clamp((vza - zh) / beta, 0.0, 1.0); v = 0.5 + 0.5 * sqrt(c); }
  float u = sqrt(clamp(-cosL * 0.5 + 0.5, 0.0, 1.0));
  return vec2(u, v) * (1.0 - 1.0 / size) + 0.5 / size;
}
// Unit coordinates → direction in the local frame (x toward the sun's azimuth, y up).
vec3 skyUVToDir(vec2 uv, float r) {
  float vH = sqrt(max(r * r - A_R * A_R, 0.0));
  float beta = max(acos(clamp(vH / r, -1.0, 1.0)), 1e-4);
  float zh = PI - beta;
  float vza;
  if (uv.y < 0.5) { float c = 1.0 - 2.0 * uv.y; vza = zh * (1.0 - c * c); }
  else { float c = 2.0 * uv.y - 1.0; vza = zh + beta * c * c; }
  float cosL = -(uv.x * uv.x * 2.0 - 1.0);
  float sinL = sqrt(max(1.0 - cosL * cosL, 0.0));
  float sv = sin(vza);
  return vec3(sv * cosL, cos(vza), sv * sinL);
}
`;

// Samplers, marching and the public API (appended after camPlanet / sunDir in COMMON).
export const ATMO_GLSL = ATMO_CORE + /* glsl */`
uniform sampler2D atmoTrans;   // T(r, μ) to the top of the atmosphere
uniform sampler2D atmoMS;      // Ψms(r, μs)
uniform sampler2D atmoIrr;     // sky irradiance on a horizontal surface E(r, μs) / E_sun
uniform sampler2D atmoSky;     // sky-view LUT for the current camera (× A_LSCALE)
uniform sampler2D atmoAP;      // aerial perspective: in-scattering (× A_LSCALE), atlas of distance slices
uniform sampler2D atmoAPT;     // aerial perspective: transmittance
uniform vec4 atmoAPParams;     // x: AP max distance (m), y: 1 = AP volume valid, z: 1 = sky-view valid,
                               // w: 1 = camera in space (aerial perspective applied by the sky renderer)
uniform samplerCube cloudMap;  // r: cloud potential (> 0.5 = cloud), g: optical depth / 60, b: top / 12 km
uniform vec4 cloudParams;      // x: 1 = clouds on, y: shadow strength, z, w: unused

vec3 transToTop(float r, float mu) { return texture(atmoTrans, transUV(r, mu)).rgb; }

// Sunlight transmittance at radius r with sun zenith cosine muS (clear sky), incl. the planet's soft
// shadow (fraction of the star's disk above the geometric horizon).
vec3 sunTrans(float r, float muS) {
  float rr = max(r, A_R + 1.0);
  float cosH = -sqrt(max(1.0 - (A_R * A_R) / (rr * rr), 0.0));
  float el = (muS - cosH) * rr / A_R;              // ≈ elevation above the horizon (rad), near it
  float vis = smoothstep(-SUN_ANG, SUN_ANG, el);
  if (vis <= 0.0) return vec3(0.0);
  return transToTop(min(rr, A_TOP), max(muS, cosH + 1e-4)) * vis;
}

vec3 msLum(float r, float muS) {
  vec2 uv = vec2(muS * 0.5 + 0.5, (r - A_R) / (A_TOP - A_R));
  return texture(atmoMS, clamp(uv, 0.0, 1.0) * (1.0 - 1.0 / MS_SIZE) + 0.5 / MS_SIZE).rgb;
}

// Cloud deck: fraction of direct sunlight that passes it on the way to p.
float cloudShadow(vec3 p, vec3 s) {
  if (cloudParams.x < 0.5) return 1.0;
  float r = length(p);
  float rc = A_R + ${((ATMO.cloudBase + ATMO.cloudTop) / 2).toFixed(1)};
  if (r > rc) return 1.0;
  vec2 hit = raySphere(p, s, rc);
  vec3 q = p + s * max(hit.y, 0.0);
  vec4 c = textureLod(cloudMap, q, 1.0);
  float cov = smoothstep(0.44, 0.56, c.r);              // r: cloud potential (src/planet/render/clouds.js)
  float tau = c.g * 60.0 * (0.35 + 0.65 * smoothstep(0.5, 0.8, c.r));
  float block = cov * (1.0 - exp(-tau * 0.5));
  return 1.0 - cloudParams.y * block;
}

vec3 sunTransmittance(vec3 p, vec3 s) {
  float r = length(p);
  vec3 q = p;
  if (r > A_TOP) {
    // Above the atmosphere: the sun ray may still graze it (moon, spacecraft).
    vec2 e = raySphere(p, s, A_TOP);
    if (e.x > 0.0 && e.x < 1e29) { q = p + s * e.x; r = A_TOP; } else return vec3(1.0);
  }
  return sunTrans(r, dot(q, s) / r) * cloudShadow(q, s);
}

// One marching segment: in-scattered radiance per unit solar illuminance on [t0, t1] (single
// scattering with the planet shadow + Hillaire's multiple-scattering term), energy-conserving step
// integration. dist: 0 uniform, +1 denser toward t1, -1 denser toward t0.
vec3 atmoSegment(vec3 ro, vec3 rd, float t0, float t1, vec3 s, int N, float dist, inout vec3 T) {
  float c = dot(rd, s);
  float pR = phaseR(c), pM = phaseM(c);
  vec3 L = vec3(0.0);
  float fN = float(N);
  float tPrev = t0;
  for (int i = 0; i < 64; i++) {
    if (i >= N) break;
    float x1 = (float(i) + 1.0) / fN, xm = (float(i) + 0.5) / fN;
    float w1 = dist > 0.5 ? 1.0 - (1.0 - x1) * (1.0 - x1) : (dist < -0.5 ? x1 * x1 : x1);
    float wm = dist > 0.5 ? 1.0 - (1.0 - xm) * (1.0 - xm) : (dist < -0.5 ? xm * xm : xm);
    float tN = t0 + (t1 - t0) * w1;
    float t = t0 + (t1 - t0) * wm;
    float dt = tN - tPrev;
    tPrev = tN;
    vec3 p = ro + rd * t;
    float r = length(p);
    vec3 dens = atmoDensity(r - A_R);
    vec3 sR = atmoBR * dens.x;
    float sM = atmoBM * dens.y;
    vec3 ext = atmoExtinction(dens);
    float muS = dot(p, s) / r;
    vec3 S = sunTrans(r, muS) * (sR * pR + sM * pM) + msLum(r, muS) * (sR + sM);
    vec3 Ts = exp(-ext * dt);
    L += T * (S - S * Ts) / max(ext, vec3(1e-12));
    T *= Ts;
  }
  return L;
}

// Whole ray [t0, t1]: samples concentrate where the air is densest (at the tangent point for limb
// rays, at the low end otherwise).
vec3 atmoMarch(vec3 ro, vec3 rd, float t0, float t1, vec3 s, int N, out vec3 trans) {
  trans = vec3(1.0);
  if (t1 <= t0) return vec3(0.0);
  float tc = -dot(ro, rd);
  if (tc <= t0) return atmoSegment(ro, rd, t0, t1, s, N, -1.0, trans);
  if (tc >= t1) return atmoSegment(ro, rd, t0, t1, s, N, 1.0, trans);
  int h = max(N / 2, 2);
  vec3 L = atmoSegment(ro, rd, t0, tc, s, h, 1.0, trans);
  return L + atmoSegment(ro, rd, tc, t1, s, h, -1.0, trans);
}

// ---- camera-centric LUTs: local frame at the camera (up, the sun's horizontal direction) ------------
void apFrame(out vec3 up, out vec3 sx) {
  up = normalize(camPlanet);
  vec3 sh = sunDir - up * dot(sunDir, up);
  float l = length(sh);
  sx = l > 1e-5 ? sh / l : normalize(abs(up.x) < 0.9 ? cross(up, vec3(1.0, 0.0, 0.0)) : cross(up, vec3(0.0, 1.0, 0.0)));
}
vec2 apDirUV(vec3 rd, vec2 size) {
  vec3 up, sx;
  apFrame(up, sx);
  float cosV = dot(rd, up);
  vec3 h = rd - up * cosV;
  float hl = length(h);
  float cosL = hl > 1e-6 ? dot(h, sx) / hl : 1.0;
  return skyParamsToUV(length(camPlanet), cosV, cosL, size);
}
vec3 aerialLookup(vec3 rd, float dist, out vec3 trans) {
  vec2 uv = apDirUV(rd, AP_SIZE.xy);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  float tS = max(ta.x, 0.0);
  float x = clamp((dist - tS) / atmoAPParams.x, 0.0, 1.0);
  float k = sqrt(x) * AP_SIZE.z - 1.0;              // slice k sits at maxDist·((k+1)/N)²
  float k0 = floor(k);
  float fk = k - k0;
  float tw = 1.0 / AP_SIZE.z;
  vec2 a1 = vec2((uv.x + clamp(k0 + 1.0, 0.0, AP_SIZE.z - 1.0)) * tw, uv.y);
  vec3 L1 = texture(atmoAP, a1).rgb, T1 = texture(atmoAPT, a1).rgb;
  vec3 L0 = vec3(0.0), T0 = vec3(1.0);
  if (k0 >= 0.0) {
    vec2 a0 = vec2((uv.x + k0) * tw, uv.y);
    L0 = texture(atmoAP, a0).rgb;
    T0 = texture(atmoAPT, a0).rgb;
  }
  trans = mix(T0, T1, fk);
  return mix(L0, L1, fk) * (1.0 / A_LSCALE);
}

vec3 aerial(vec3 rel, out vec3 trans) {
  trans = vec3(1.0);
  float d = length(rel);
  if (d < 1e-3 || atmoAPParams.w > 0.5) return vec3(0.0);
  if (atmoAPParams.y > 0.5) return aerialLookup(rel / d, d, trans);
  vec3 rd = rel / d;
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  return atmoMarch(camPlanet, rd, max(ta.x, 0.0), min(d, ta.y), sunDir, 8, trans);
}

vec3 inscatter(vec3 ro, vec3 rd, float t0, float t1, vec3 s, int steps, out vec3 trans) {
  trans = vec3(1.0);
  if (t1 <= t0) return vec3(0.0);
  if (dot(ro - camPlanet, ro - camPlanet) < 1.0) {
    if (atmoAPParams.w > 0.5) return vec3(0.0);      // camera in space: applied per pixel by the sky
    if (atmoAPParams.y > 0.5) return aerialLookup(rd, t1, trans);
  }
  return atmoMarch(ro, rd, t0, t1, s, max(steps, 4), trans);
}

vec3 skyAmbient(float sinElev, float h) {
  vec2 uv = vec2(clamp((sinElev + 0.4) / 1.4, 0.0, 1.0), clamp(h / (A_TOP - A_R), 0.0, 1.0));
  return texture(atmoIrr, uv * (1.0 - 1.0 / IRR_SIZE) + 0.5 / IRR_SIZE).rgb;
}
vec3 skyAmbient(float sinElev) { return skyAmbient(sinElev, 0.0); }

// Sky radiance per unit solar illuminance seen from p looking along rd (for reflections).
vec3 skyRadiance(vec3 p, vec3 rd) {
  if (atmoAPParams.z > 0.5 && dot(p - camPlanet, p - camPlanet) < 4.0e6) {
    return texture(atmoSky, apDirUV(rd, SKY_SIZE)).rgb * (1.0 / A_LSCALE);
  }
  vec2 ta = raySphere(p, rd, A_TOP);
  vec2 tg = raySphere(p, rd, A_R);
  float t1 = ta.y;
  if (tg.x > 0.0) t1 = min(t1, tg.x);
  vec3 tr;
  return atmoMarch(p, rd, max(ta.x, 0.0), max(t1, 0.0), sunDir, 12, tr);
}
`;
