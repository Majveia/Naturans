// Zel'dovich structure formation (pure, deterministic; no DOM/three.js).
//
// A Gaussian random field with a ΛCDM power spectrum (BBKS transfer function, σ8-normalised) is drawn
// on an N³ grid in a periodic comoving box. The displacement field ψ = ∇⁻²∇δ moves particles from their
// Lagrangian positions q to x(a) = q + D(a)·ψ(q), with D the linear growth factor. The deformation
// tensor ∂ψ_i/∂q_j gives, per particle, the three eigenvalues λ1 ≥ λ2 ≥ λ3 so that the density at any a is
//   ρ/ρ̄ = 1 / |(1 − Dλ1)(1 − Dλ2)(1 − Dλ3)|
// which reproduces pancakes (walls), filaments and knots, including caustics at shell crossing.
// The "truncated" variant (Coles, Melott & Shandarin 1993) Gaussian-smooths the initial field at the
// non-linear scale, which keeps the web sharp after shell crossing.
import { rng, gaussian } from '../core/noise.js';

// In-place iterative radix-2 complex FFT of length n on (re, im) with given stride/offset.
function fft1(re, im, n, off, stride, inverse, tmpR, tmpI) {
  for (let i = 0; i < n; i++) { tmpR[i] = re[off + i * stride]; tmpI[i] = im[off + i * stride]; }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = tmpR[i]; tmpR[i] = tmpR[j]; tmpR[j] = t; t = tmpI[i]; tmpI[i] = tmpI[j]; tmpI[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = tmpR[b] * cr - tmpI[b] * ci, xi = tmpR[b] * ci + tmpI[b] * cr;
        tmpR[b] = tmpR[a] - xr; tmpI[b] = tmpI[a] - xi;
        tmpR[a] += xr; tmpI[a] += xi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
  const s = inverse ? 1 / n : 1;
  for (let i = 0; i < n; i++) { re[off + i * stride] = tmpR[i] * s; im[off + i * stride] = tmpI[i] * s; }
}

export function fft3(re, im, n, inverse = false) {
  const tR = new Float64Array(n), tI = new Float64Array(n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) fft1(re, im, n, (z * n + y) * n, 1, inverse, tR, tI);
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) fft1(re, im, n, z * n * n + x, n, inverse, tR, tI);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) fft1(re, im, n, y * n + x, n * n, inverse, tR, tI);
}

// BBKS (Bardeen et al. 1986) transfer function, k in h/Mpc, Γ = Ωm h.
function bbks(k, gamma) {
  const q = k / gamma;
  if (q < 1e-8) return 1;
  return (Math.log(1 + 2.34 * q) / (2.34 * q)) * Math.pow(1 + 3.89 * q + (16.1 * q) ** 2 + (5.46 * q) ** 3 + (6.71 * q) ** 4, -0.25);
}

// Real symmetric 3×3 eigenvalues (descending), analytic (Smith 1961).
export function symEig3(a, b, c, d, e, f) {
  // matrix [[a d e],[d b f],[e f c]]
  const p1 = d * d + e * e + f * f;
  if (p1 < 1e-30) return [a, b, c].sort((x, y) => y - x);
  const q = (a + b + c) / 3;
  const p2 = (a - q) ** 2 + (b - q) ** 2 + (c - q) ** 2 + 2 * p1;
  const p = Math.sqrt(p2 / 6);
  const B00 = (a - q) / p, B11 = (b - q) / p, B22 = (c - q) / p, B01 = d / p, B02 = e / p, B12 = f / p;
  const detB = B00 * (B11 * B22 - B12 * B12) - B01 * (B01 * B22 - B12 * B02) + B02 * (B01 * B12 - B11 * B02);
  const r = Math.max(-1, Math.min(1, detB / 2));
  const phi = Math.acos(r) / 3;
  const e1 = q + 2 * p * Math.cos(phi);
  const e3 = q + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
  return [e1, 3 * q - e1 - e3, e3];
}

// Build the Zel'dovich field. Returns per-particle Lagrangian positions q (Mpc, box-centred),
// displacements ψ (Mpc at D = 1) and deformation eigenvalues λ (D = 1), all Float32Array.
export function buildZeldovich({ n = 64, box = 200, seed = 4242, h = 0.68, omegaM = 0.31, ns = 0.965, sigma8 = 0.81, smoothMpc = 2.2 } = {}) {
  const N3 = n * n * n;
  const r = rng(seed);
  const re = new Float64Array(N3), im = new Float64Array(N3);
  for (let i = 0; i < N3; i++) re[i] = gaussian(r);
  fft3(re, im, n, false);
  const kf = (2 * Math.PI) / box;                  // 1/Mpc
  const dV = (box / n) ** 3;
  const gamma = omegaM * h;
  const P = (k) => (k > 0 ? Math.pow(k / h, ns) * bbks(k / h, gamma) ** 2 : 0);   // unnormalised
  const kv = (i) => (i <= n / 2 ? i : i - n) * kf;
  // σ8 normalisation: σ²(R) = Σ_k P(k) W²(kR) / V for the realised modes.
  const R8 = 8 / h;
  let s8 = 0;
  const W = (x) => (x < 1e-4 ? 1 : (3 * (Math.sin(x) - x * Math.cos(x))) / (x * x * x));
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const k = Math.hypot(kv(x), kv(y), kv(z));
    s8 += P(k) * W(k * R8) ** 2;
  }
  s8 /= box ** 3;
  const A = (sigma8 * sigma8) / s8;
  // δ_k = W_k √(A P(k) / dV) · exp(−k² Rs² / 2)
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (z * n + y) * n + x;
    const k = Math.hypot(kv(x), kv(y), kv(z));
    const amp = k > 0 ? Math.sqrt((A * P(k)) / dV) * Math.exp(-0.5 * k * k * smoothMpc * smoothMpc) : 0;
    re[i] *= amp; im[i] *= amp;
  }
  // ψ_k = i k δ_k / k² ; ∂ψ_i/∂q_j ↔ (i k_j)(i k_i) δ_k / k² = −k_i k_j δ_k / k².
  const field = (fn) => {
    const R = new Float64Array(N3), I = new Float64Array(N3);
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = (z * n + y) * n + x;
      const k = [kv(x), kv(y), kv(z)];
      const k2 = k[0] * k[0] + k[1] * k[1] + k[2] * k[2];
      if (k2 === 0) continue;
      const [cr, ci] = fn(k, k2);  // multiply δ_k by (cr + i ci)
      R[i] = re[i] * cr - im[i] * ci; I[i] = re[i] * ci + im[i] * cr;
    }
    fft3(R, I, n, true);
    return R;
  };
  const psi = [0, 1, 2].map((a) => field((k, k2) => [0, k[a] / k2]));
  const T = {};
  for (const [name, a, b] of [['xx', 0, 0], ['yy', 1, 1], ['zz', 2, 2], ['xy', 0, 1], ['xz', 0, 2], ['yz', 1, 2]]) {
    T[name] = field((k, k2) => [-(k[a] * k[b]) / k2, 0]);
  }
  const q = new Float32Array(N3 * 3), disp = new Float32Array(N3 * 3), lam = new Float32Array(N3 * 3);
  const cell = box / n;
  let sumD = 0;
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (z * n + y) * n + x;
    // Small deterministic jitter breaks the visible lattice in voids (sub-cell, preserves statistics).
    q[i * 3] = (x + 0.5) * cell - box / 2;
    q[i * 3 + 1] = (y + 0.5) * cell - box / 2;
    q[i * 3 + 2] = (z + 0.5) * cell - box / 2;
    disp[i * 3] = psi[0][i]; disp[i * 3 + 1] = psi[1][i]; disp[i * 3 + 2] = psi[2][i];
    // Deformation tensor of the mapping: d_ij = −∂ψ_i/∂q_j  (eigenvalues λ: collapse when Dλ → 1).
    const e = symEig3(-T.xx[i], -T.yy[i], -T.zz[i], -T.xy[i], -T.xz[i], -T.yz[i]);
    lam[i * 3] = e[0]; lam[i * 3 + 1] = e[1]; lam[i * 3 + 2] = e[2];
    sumD += psi[0][i] ** 2 + psi[1][i] ** 2 + psi[2][i] ** 2;
  }
  return { n, box, q, psi: disp, lam, rmsDisplacement: Math.sqrt(sumD / N3) };
}

// Zel'dovich density contrast for eigenvalues λ at growth D (multi-stream regions capped).
export function zDensity(l1, l2, l3, D, cap = 60) {
  const j = Math.abs((1 - D * l1) * (1 - D * l2) * (1 - D * l3));
  return Math.min(cap, 1 / Math.max(j, 1 / cap));
}
