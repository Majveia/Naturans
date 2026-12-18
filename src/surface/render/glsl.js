// Shared GLSL for the surface renderers (terrain, town, people, rover): hashes, value noise with
// footprint fading, surface-gradient bump mapping and a dusk sky-light model built on the atmosphere's
// skyAmbient(). Appended after COMMON (src/planet/render/common.js), whose uniforms it uses.

// Art-direction fallback (the 'basalt-gold' direction of src/planet/artdir.js). The planet layer copies
// the active direction into the shared art* uniforms; these values apply only if none was applied, so a
// renderer is never left with black (all-zero) albedos.
export const ART_DEFAULTS = {
  artVeg: [0.16, 0.14, 0.07], artVegDry: [0.26, 0.21, 0.11], artScrub: [0.07, 0.09, 0.05],
  artRock: [0.09, 0.085, 0.08], artSand: [0.32, 0.28, 0.21], artSnow: [0.78, 0.8, 0.84],
  artSeaDeep: [0.004, 0.014, 0.02], artSeaShallow: [0.03, 0.07, 0.07],
};

export function ensureArtDefaults(shared) {
  const v = shared.artVeg && shared.artVeg.value;
  if (!v || v.x || v.y || v.z) return;
  for (const [k, a] of Object.entries(ART_DEFAULTS)) if (shared[k]) shared[k].value.set(...a);
}

export const SURFACE_GLSL = /* glsl */`
#ifndef PI
#define PI 3.14159265359
#endif
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec3 hash32(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// Zero-mean value-noise octave of frequency freq (1/m), faded out as its period approaches the pixel
// footprint fw (m/px), so detail never shimmers or aliases.
float octave(vec2 p, float freq, float fw) {
  float fade = 1.0 - smoothstep(0.18, 0.5, fw * freq);
  return fade > 0.0 ? (vnoise(p * freq) - 0.5) * fade : 0.0;
}
// Surface-gradient bump mapping (Mikkelsen 2010): perturb n by a height field h (m) over the surface p.
vec3 bumpNormal(vec3 n, vec3 dpdx, vec3 dpdy, float dhdx, float dhdy) {
  vec3 r1 = cross(dpdy, n), r2 = cross(n, dpdx);
  float det = dot(dpdx, r1);
  vec3 g = sign(det) * (dhdx * r1 + dhdy * r2);
  return normalize(abs(det) * n - g);
}
// Twilight weight: 0 in daylight, 1 once the sun is a few degrees below the horizon (sin elevation).
float twilight(float sinElev) { return 1.0 - smoothstep(-0.05, 0.16, sinElev); }
// Direction of the afterglow (the brightest sky, above the sun's azimuth just over the horizon).
vec3 glowDir(vec3 up, vec3 s) {
  vec3 az = s - up * dot(s, up);
  float l = length(az);
  return l > 1e-5 ? normalize(az / l + up * 0.18) : up;
}
// Sky irradiance on a surface with normal n, given the horizontal sky irradiance E (skyAmbient(), per unit
// solar illuminance), the afterglow direction g and the twilight weight tw: a dome term and, at dusk, a
// warm lobe from the afterglow, so slopes facing the sunset read brighter and warmer than those facing
// away (the sky is the key light once the sun has set).
vec3 duskSky(vec3 n, vec3 up, vec3 g, vec3 E, float tw) {
  float dome = 0.55 + 0.45 * dot(n, up);
  float lobe = max(dot(n, g), 0.0);
  return E * mix(vec3(dome), vec3(0.72 * dome) + vec3(1.15, 0.92, 0.82) * (0.9 * lobe), tw);
}
// Sky radiance in direction r (per unit solar illuminance), for reflections: E spread as a sky that
// brightens toward the horizon and, at dusk, toward the afterglow.
vec3 skyRadiance(vec3 r, vec3 up, vec3 g, vec3 E, float tw) {
  float mu = clamp(dot(r, up), 0.0, 1.0);
  float hz = 0.75 + 1.1 * (1.0 - mu) * (1.0 - mu) * (1.0 - mu);
  vec3 rh = r - up * dot(r, up), gh = g - up * dot(g, up);
  float c = max(dot(rh, gh) * inversesqrt(max(dot(rh, rh) * dot(gh, gh), 1e-8)), 0.0);
  float c2 = c * c;
  float glow = c2 * c2 * c * (1.0 - mu) * (1.0 - mu) * 2.2 * tw;
  return E * (1.0 / PI) * (vec3(hz) + glow * vec3(1.3, 0.88, 0.62));
}
`;

// Tileable 256² RGBA noise (four independent channels, smoothed so features span ~3 texels), sampled with
// mipmaps: distant samples average toward 0.5 by themselves, so detail fades with the pixel footprint.
export function makeNoiseTexture(THREE, seed = 0x5eed) {
  const N = 256, C = 4;
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let f = new Float32Array(N * N * C);
  for (let i = 0; i < f.length; i++) f[i] = rnd();
  const blur = (src) => {
    const out = new Float32Array(src.length), w = [1, 4, 6, 4, 1];
    const tmp = new Float32Array(src.length);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < C; c++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += w[k + 2] * src[((y * N) + ((x + k + N) % N)) * C + c];
      tmp[(y * N + x) * C + c] = s / 16;
    }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < C; c++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) s += w[k + 2] * tmp[((((y + k + N) % N) * N) + x) * C + c];
      out[(y * N + x) * C + c] = s / 16;
    }
    return out;
  };
  f = blur(f);
  const data = new Uint8Array(N * N * C);
  for (let c = 0; c < C; c++) {
    let m = 0, v = 0;
    for (let i = c; i < f.length; i += C) m += f[i];
    m /= N * N;
    for (let i = c; i < f.length; i += C) v += (f[i] - m) ** 2;
    const sd = Math.sqrt(v / (N * N));
    for (let i = c; i < f.length; i += C) data[i] = Math.max(0, Math.min(255, Math.round((0.5 + ((f[i] - m) / sd) * 0.19) * 255)));
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapNearestFilter;   // bilinear within the nearest mip: half the texel reads
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
