// G* galaxy model (pure, deterministic). Frame: galaxy, unit pc, disk in the XZ plane, +Y north pole.
//
// Components (luminosity fractions of GSTAR_LUMINOSITY): exponential disk with a 2-armed logarithmic
// density wave and a bar, a Hernquist bulge, young-star associations and HII regions along the arms,
// and the solar-neighbourhood star catalogue around S* (individual stars replacing the star clouds
// within LOCAL_R of S*, with matching luminosity density).
import { rng, gaussian } from '../core/noise.js';
import { blackbodyRGB } from '../core/color.js';

export const GALAXY = {
  Rd: 3200,          // disk scale length, pc
  hz: 260,           // disk scale height (old), pc
  hzYoung: 90,       // young population scale height, pc
  Rmax: 17000,
  bulgeA: 650,       // Hernquist scale, pc
  barLen: 3800, barAng: 0.45,
  pitch: (13 * Math.PI) / 180,
  armR0: 2600,
  fracBulge: 0.18, fracYoung: 0.16, fracHII: 0.02,
  LOCAL_R: 260,      // pc, radius of the individual-star sphere around S*
};

// Hero emission nebula: offset from S* (pc) and half-size of its volume box (pc).
export const NEBULA = { offset: [31, 9, -27], half: 16 };

export function armPhase(R, phiStar, Rstar) {
  // Arm 0 passes through S* (R*, φ*).
  return phiStar - Math.log(Rstar / GALAXY.armR0) / Math.tan(GALAXY.pitch) + Math.log(R / GALAXY.armR0) / Math.tan(GALAXY.pitch);
}

// Spiral modulation at (R, φ): 1 + arm contrast (2 arms), sharpened for young populations.
export function armDensity(R, phi, phiStar, Rstar, sharp) {
  const ph = armPhase(R, phiStar, Rstar);
  const c = Math.cos(2 * (phi - ph));
  return Math.pow(0.5 + 0.5 * c, sharp);
}

function sampleExpDisk(r, Rd) {
  // R e^{-R/Rd} (gamma k=2) via sum of two exponentials.
  return -Rd * Math.log(Math.max(1e-12, r() * r()));
}

export function buildGalaxy({ seed = 9001, star = [8200 * Math.cos(0.62), 14, 8200 * Math.sin(0.62)], nDisk = 90000, nYoung = 30000, nBulge = 26000, nHII = 1800, totalL = 4.2e10 } = {}) {
  const G = GALAXY;
  const r = rng(seed);
  const Rstar = Math.hypot(star[0], star[2]);
  const phiStar = Math.atan2(star[2], star[0]);
  const pos = [], lum = [], col = [], rad = [];
  const tooCloseToStar = (x, y, z) => (x - star[0]) ** 2 + (y - star[1]) ** 2 + (z - star[2]) ** 2 < G.LOCAL_R * G.LOCAL_R;
  let removedL = 0;
  const push = (x, y, z, L, rgb, radius) => {
    if (tooCloseToStar(x, y, z)) { removedL += L; return; }
    pos.push(x, y, z); lum.push(L); col.push(rgb[0], rgb[1], rgb[2]); rad.push(radius);
  };
  const tint = (T, k = 1) => blackbodyRGB(T).map((c) => c * k);
  // Old disk.
  const Ld = (totalL * (1 - G.fracBulge - G.fracYoung - G.fracHII)) / nDisk;
  for (let i = 0; i < nDisk;) {
    const R = sampleExpDisk(r, G.Rd);
    if (R > G.Rmax || R < 300) continue;
    const phi = r() * Math.PI * 2;
    // Bar: elongated inner distribution.
    const inBar = R < G.barLen ? 1 : 0;
    const arm = armDensity(R, phi, phiStar, Rstar, 1.0);
    const accept = inBar ? 0.75 + 0.25 * Math.cos(2 * (phi - G.barAng)) ** 2 : 0.45 + 0.55 * arm;
    if (r() > accept) continue;
    const y = G.hz * Math.log(Math.max(1e-9, r())) * (r() < 0.5 ? -1 : 1) * 0.5;
    const T = 4300 + 1400 * r() + 600 * arm;
    push(R * Math.cos(phi), y, R * Math.sin(phi), Ld * (0.4 + 1.2 * r()), tint(T), 70 + 60 * r());
    i++;
  }
  // Young disk: narrow arms, blue, thin.
  const Ly = (totalL * G.fracYoung) / nYoung;
  for (let i = 0; i < nYoung;) {
    const R = sampleExpDisk(r, G.Rd * 1.15);
    if (R > G.Rmax || R < G.barLen * 0.9) continue;
    const phi = r() * Math.PI * 2;
    if (r() > armDensity(R, phi, phiStar, Rstar, 10)) continue;
    const y = gaussian(r) * G.hzYoung;
    push(R * Math.cos(phi), y, R * Math.sin(phi), Ly * Math.exp(gaussian(r) * 0.8), tint(9000 + 9000 * r()), 30 + 40 * r());
    i++;
  }
  // HII regions: pink knots on the arms' leading edge (Hα dominated, some OIII).
  const Lh = (totalL * G.fracHII) / nHII;
  const hAlpha = [1.9, 0.62, 0.78];
  for (let i = 0; i < nHII;) {
    const R = sampleExpDisk(r, G.Rd * 1.2);
    if (R > G.Rmax || R < G.barLen) continue;
    const phi = r() * Math.PI * 2;
    if (r() > armDensity(R, phi - 0.06, phiStar, Rstar, 24)) continue;
    const y = gaussian(r) * 40;
    const k = 1 / (0.2126 * hAlpha[0] + 0.7152 * hAlpha[1] + 0.0722 * hAlpha[2]);
    push(R * Math.cos(phi), y, R * Math.sin(phi), Lh * Math.exp(gaussian(r)), hAlpha.map((c) => c * k), 20 + 50 * r());
    i++;
  }
  // Bulge (Hernquist: M(<r) ∝ r²/(r+a)² → r = a√u/(1−√u)), slightly flattened.
  const Lb = (totalL * G.fracBulge) / nBulge;
  for (let i = 0; i < nBulge; i++) {
    const s = Math.sqrt(r() * 0.995);
    const rr = (G.bulgeA * s) / (1 - s);
    const ct = 2 * r() - 1, st = Math.sqrt(1 - ct * ct), ph = r() * Math.PI * 2;
    push(rr * st * Math.cos(ph), rr * ct * 0.62, rr * st * Math.sin(ph), Lb * (0.5 + r()), tint(3900 + 900 * r()), 40 + Math.min(200, rr * 0.15));
  }
  return {
    positions: new Float32Array(pos), lum: new Float32Array(lum), color: new Float32Array(col), radius: new Float32Array(rad),
    removedL, Rstar, phiStar,
  };
}

// Individual stars within LOCAL_R of S* (excluding S* itself), positions relative to S*.
// Luminosity function dN/dL ∝ L^-1.75 truncated to the stars that matter visually (L ≥ Lmin); their
// count is set so the catalogue carries `share` of the luminosity removed from the star clouds (the
// remaining faint-star light is a diffuse glow we do not draw).
export function buildLocalStars({ seed = 31337, totalL, Lmin = 40, Lmax = 5e4, share = 0.85, maxN = 40000, exclude = 0.08 } = {}) {
  const r = rng(seed);
  const R = GALAXY.LOCAL_R;
  const a = -0.75;
  const meanL = ((Lmax ** 0.25 - Lmin ** 0.25) / 0.25) / ((Lmin ** a - Lmax ** a) / 0.75);
  const n = Math.min(maxN, Math.max(1000, Math.round((share * totalL) / meanL)));
  const pos = new Float32Array(n * 3), lum = new Float32Array(n), col = new Float32Array(n * 3), rad = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let x, y, z;
    do { x = (2 * r() - 1) * R; y = (2 * r() - 1) * R; z = (2 * r() - 1) * R; } while (x * x + y * y + z * z > R * R || x * x + y * y + z * z < exclude * exclude);
    // Thin-disk vertical structure about the mid-plane (S* is 14 pc above it).
    y = y * 0.55 - 14 * (Math.abs(y) / R);
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    const L = Math.pow(Lmin ** a + r() * (Lmax ** a - Lmin ** a), 1 / a);
    lum[i] = L;
    // Main-sequence-ish temperature from luminosity, with a giant branch for bright cool stars.
    let T = 5772 * Math.pow(L, 0.14);
    if (L > 30 && r() < 0.55) T = 3600 + 1400 * r();
    T = Math.min(32000, Math.max(2800, T));
    const c = blackbodyRGB(T);
    col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2];
  }
  return { positions: pos, lum, color: col, radius: rad, n, meanL };
}
