// Colour science helpers (pure). Blackbody chromaticity via the CIE 1931 analytic fits of
// Wyman, Sloan & Shirley (2013); XYZ → linear sRGB (Rec.709 primaries, D65).

function g(x, mu, s1, s2) { const s = x < mu ? s1 : s2; const t = (x - mu) / s; return Math.exp(-0.5 * t * t); }
export function cieXYZ(lambdaNm) {
  const l = lambdaNm;
  const x = 1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2);
  const y = 0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1);
  const z = 1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8);
  return [x, y, z];
}

export function planck(lambdaNm, T) {
  const l = lambdaNm * 1e-9;
  const h = 6.62607015e-34, c = 2.99792458e8, k = 1.380649e-23;
  return (2 * h * c * c) / (l ** 5 * (Math.exp((h * c) / (l * k * T)) - 1));
}

export function xyzToLinearSRGB([X, Y, Z]) {
  return [
    3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
    -0.969266 * X + 1.8760108 * Y + 0.041556 * Z,
    0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
  ];
}

const cache = new Map();
// Linear sRGB colour of a blackbody at temperature T, normalised to luminance Y = 1 (negatives clipped).
export function blackbodyRGB(T) {
  const key = Math.round(T / 10);
  if (cache.has(key)) return cache.get(key);
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 5) {
    const p = planck(l, T);
    const [x, y, z] = cieXYZ(l);
    X += x * p; Y += y * p; Z += z * p;
  }
  const rgb = xyzToLinearSRGB([X / Y, 1, Z / Y]).map((v) => Math.max(0, v));
  const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const out = rgb.map((v) => v / lum);
  cache.set(key, out);
  return out;
}

// Photometry. Luminous intensity of the Sun (cd) and solar luminosity.
export const L_SUN_W = 3.828e26;
export const SUN_CANDELA = 2.84e27;          // ≈ 3.828e26 W × 93 lm/W / 4π
// Surface luminance (kcd/m²) of a blackbody photosphere relative to the Sun's 1.6e9 cd/m².
export function photosphereLuminanceKcd(T) { return 1.6e6 * (T / 5772) ** 4; }
