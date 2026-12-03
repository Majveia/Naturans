// Veyra's atmosphere: physical constants + shared GLSL (single scattering with Chapman optical depth
// for the sun path, explicit planet shadow, and an empirical twilight/sky-ambient irradiance).
// Gravity 7.4 m/s² → scale height ≈ 10.5 km; 0.82 bar; aerosol-rich coastal air.
export const ATMO = {
  R: 5.2e6,
  top: 110e3,
  HR: 10.5e3,
  HM: 1.4e3,
  betaR: [5.8e-6 * 0.8, 13.5e-6 * 0.8, 33.1e-6 * 0.8],
  betaM: 18e-6,
  mieExt: 1.11,
  g: 0.78,
};

export const ATMO_GLSL = /* glsl */`
const float A_R = ${ATMO.R.toFixed(1)};
const float A_TOP = ${(ATMO.R + ATMO.top).toFixed(1)};
const float A_HR = ${ATMO.HR.toFixed(1)};
const float A_HM = ${ATMO.HM.toFixed(1)};
const vec3 A_BR = vec3(${ATMO.betaR.map((b) => b.toExponential(4)).join(', ')});
const float A_BM = ${ATMO.betaM.toExponential(4)};
const float A_MEXT = ${ATMO.mieExt.toFixed(3)};
const float A_G = ${ATMO.g.toFixed(3)};

// Schüler's approximation to the Chapman grazing-incidence function: column density along a ray
// from radius r with zenith cosine mu, in units of (scale height × surface density).
float chapman(float r, float mu, float H) {
  float X = A_R / H;
  float h = max((r - A_R) / H, 0.0);
  float c = sqrt(X + h);
  if (mu >= 0.0) return c / (c * mu + 1.0) * exp(-h);
  float x0 = sqrt(1.0 - mu * mu) * (X + h);
  float c0 = sqrt(x0);
  return 2.0 * c0 * exp(X - x0) - c / (1.0 - c * mu) * exp(-h);
}

// Transmittance to the sun from point p (planet frame, m), including the planet's shadow.
vec3 sunTransmittance(vec3 p, vec3 s) {
  float r = length(p);
  float mu = dot(p, s) / r;
  // Planet shadow (soft over ~0.3° to mimic the sun's disk and refraction).
  float b = r * mu;
  float d2 = r * r - b * b;
  float shadow = mu < 0.0 ? smoothstep(A_R - 2000.0, A_R + 4000.0, sqrt(max(d2, 0.0))) : 1.0;
  vec3 tau = A_BR * A_HR * chapman(r, mu, A_HR) + vec3(A_BM * A_MEXT * A_HM * chapman(r, mu, A_HM));
  return exp(-min(tau, vec3(80.0))) * shadow;
}

float phaseR(float c) { return 0.0596831 * (1.0 + c * c); }
float phaseM(float c) {
  float g = A_G, g2 = g * g;
  return 0.1193662 * (1.0 - g2) * (1.0 + c * c) / ((2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}

vec2 raySphere(vec3 ro, vec3 rd, float R) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - R * R;
  float h = b * b - c;
  if (h < 0.0) return vec2(1e30, -1e30);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// Single-scattered radiance (per unit solar illuminance) and transmittance along ro + t·rd, t ∈ [t0, t1].
vec3 inscatter(vec3 ro, vec3 rd, float t0, float t1, vec3 s, int steps, out vec3 trans) {
  float dt = (t1 - t0) / float(steps);
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  vec2 od = vec2(0.0);
  float c = dot(rd, s);
  for (int i = 0; i < 64; i++) {
    if (i >= steps) break;
    float t = t0 + (float(i) + 0.5) * dt;
    vec3 p = ro + rd * t;
    float h = length(p) - A_R;
    float dR = exp(-h / A_HR) * dt, dM = exp(-h / A_HM) * dt;
    od += vec2(dR, dM);
    vec3 tv = exp(-(A_BR * od.x + A_BM * A_MEXT * od.y));
    vec3 ts = sunTransmittance(p, s);
    sumR += tv * ts * dR;
    sumM += tv * ts * dM;
  }
  trans = exp(-(A_BR * od.x + A_BM * A_MEXT * od.y));
  // Crude multiple-scattering boost (Hillaire's LUT replaces this): isotropic fraction of the Rayleigh term.
  return sumR * A_BR * (phaseR(c) + 0.02) + sumM * A_BM * phaseM(c);
}

// Sky irradiance on a horizontal surface per unit solar illuminance, as a function of the sun's
// elevation (empirical fit to clear-sky measurements incl. civil/nautical twilight), bluish at twilight.
vec3 skyAmbient(float sinElev) {
  float e = degrees(asin(clamp(sinElev, -1.0, 1.0)));
  float l = e >= 0.0 ? log(0.004 + 0.11 * pow(max(sinElev, 0.0), 0.85)) / log(10.0)
                     : max(-2.4 + 0.36 * max(e, -6.0) + 0.44 * min(e + 6.0, 0.0), -8.1);
  float tw = 1.0 - smoothstep(-2.0, 8.0, e);
  vec3 tint = mix(vec3(0.86, 0.98, 1.22), vec3(0.62, 0.8, 1.55), tw);
  return tint * pow(10.0, l);
}
`;
