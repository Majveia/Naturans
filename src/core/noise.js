// Deterministic hashing, RNG and gradient noise in float64 (pure module).

// 32-bit integer hash (lowbias32 by Chris Wellons).
export function hash32(x) {
  x = x >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

export function hash3(a, b, c, seed = 0) {
  return hash32((hash32((hash32((a | 0) ^ seed) + (b | 0)) >>> 0) + (c | 0)) >>> 0);
}

export function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return hash32(h);
}

// Small fast PRNG (mulberry32) for deterministic generation.
export function rng(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gaussian(r) {
  const u = Math.max(1e-12, r()), v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Improved Perlin gradient noise, 3D, with a seeded permutation.
// Gradient table equivalent to Perlin's 16-case grad() (12 edge directions + 4 repeats).
const GX = new Float64Array([1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0]);
const GY = new Float64Array([1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1]);
const GZ = new Float64Array([0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1]);
export class Noise3 {
  constructor(seed = 1) {
    const r = rng(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
    this.perm = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  // Returns noise in roughly [-1, 1].
  noise(x, y, z) {
    const P = this.perm;
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    x -= X; y -= Y; z -= Z;
    const xi = X & 255, yi = Y & 255, zi = Z & 255;
    const u = x * x * x * (x * (x * 6 - 15) + 10);
    const v = y * y * y * (y * (y * 6 - 15) + 10);
    const w = z * z * z * (z * (z * 6 - 15) + 10);
    const A = P[xi] + yi, AA = P[A] + zi, AB = P[A + 1] + zi;
    const B = P[xi + 1] + yi, BA = P[B] + zi, BB = P[B + 1] + zi;
    let h = P[AA] & 15; const n000 = GX[h] * x + GY[h] * y + GZ[h] * z;
    h = P[BA] & 15; const n100 = GX[h] * (x - 1) + GY[h] * y + GZ[h] * z;
    h = P[AB] & 15; const n010 = GX[h] * x + GY[h] * (y - 1) + GZ[h] * z;
    h = P[BB] & 15; const n110 = GX[h] * (x - 1) + GY[h] * (y - 1) + GZ[h] * z;
    h = P[AA + 1] & 15; const n001 = GX[h] * x + GY[h] * y + GZ[h] * (z - 1);
    h = P[BA + 1] & 15; const n101 = GX[h] * (x - 1) + GY[h] * y + GZ[h] * (z - 1);
    h = P[AB + 1] & 15; const n011 = GX[h] * x + GY[h] * (y - 1) + GZ[h] * (z - 1);
    h = P[BB + 1] & 15; const n111 = GX[h] * (x - 1) + GY[h] * (y - 1) + GZ[h] * (z - 1);
    const l1 = n000 + u * (n100 - n000), l2 = n010 + u * (n110 - n010);
    const l3 = n001 + u * (n101 - n001), l4 = n011 + u * (n111 - n011);
    const m1 = l1 + v * (l2 - l1), m2 = l3 + v * (l4 - l3);
    return m1 + w * (m2 - m1);
  }

  fbm(x, y, z, octaves, lacunarity = 2.0, gain = 0.5) {
    let a = 1, f = 1, s = 0, n = 0;
    for (let i = 0; i < octaves; i++) {
      s += a * this.noise(x * f + i * 17.13, y * f - i * 9.71, z * f + i * 3.37);
      n += a; a *= gain; f *= lacunarity;
    }
    return s / n;
  }

  ridged(x, y, z, octaves, lacunarity = 2.0, gain = 0.5) {
    let a = 1, f = 1, s = 0, n = 0, prev = 1;
    for (let i = 0; i < octaves; i++) {
      let r = 1 - Math.abs(this.noise(x * f + i * 11.3, y * f + i * 7.1, z * f - i * 5.9));
      r *= r;
      s += a * r * prev;
      prev = Math.min(1, r * 1.6);
      n += a; a *= gain; f *= lacunarity;
    }
    return s / n;
  }
}
