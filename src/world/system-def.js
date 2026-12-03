// The hero star system S* — pure data + initial conditions (no DOM/three.js), shared by the renderer,
// the ephemeris and the invariant tests.
import { AU, DAY, MSUN, MEARTH, MJUP, REARTH, RJUP, RSUN, G, keplerToState } from '../sim/nbody.js';

const deg = Math.PI / 180;

export const STAR = {
  name: 'Ilvane', m: 0.92 * MSUN, radius: 0.93 * RSUN, teff: 5450, luminosity: 0.72, // L in L_sun
};

// Planets: Keplerian elements about the star at epoch (ecliptic = system frame XY plane, +Z north).
export const PLANETS = [
  { name: 'Cinder', m: 0.4 * MEARTH, radius: 0.78 * REARTH, a: 0.33 * AU, e: 0.08, i: 2.1 * deg, node: 40 * deg, peri: 110 * deg, M: 200 * deg,
    kind: 'rock', albedo: 0.12 },
  { name: 'Veyra', m: 0.5 * MEARTH, radius: 5.2e6, a: 0.86 * AU, e: 0.031, i: 0.0, node: 0, peri: 75 * deg, M: 15 * deg,
    kind: 'home', albedo: 0.3, day: 22.0 * 3600, tilt: 21 * deg },
  { name: 'Hesper', m: 0.6 * MJUP, radius: 0.92 * RJUP, a: 3.1 * AU, e: 0.045, i: 1.3 * deg, node: 110 * deg, peri: 300 * deg, M: 95 * deg,
    kind: 'giant', albedo: 0.45, rings: { inner: 1.35, outer: 2.3 } },
  { name: 'Vasq', m: 14 * MEARTH, radius: 3.6 * REARTH, a: 7.8 * AU, e: 0.06, i: 2.6 * deg, node: 250 * deg, peri: 20 * deg, M: 300 * deg,
    kind: 'ice', albedo: 0.5 },
];

// Veyra's moon (orbit about Veyra, elements in the system frame).
export const MOONS = [
  { name: 'Osk', parent: 'Veyra', m: 0.012 * MEARTH, radius: 1.5e6, a: 1.8e8, e: 0.04, i: 5.2 * deg, node: 30 * deg, peri: 140 * deg, M: 60 * deg,
    kind: 'moon', albedo: 0.14 },
];

// Initial N-body state in the barycentric system frame (metres, m/s).
export function makeBodies({ withMoons = true } = {}) {
  const muStar = G * STAR.m;
  const bodies = [{ name: STAR.name, m: STAR.m, x: [0, 0, 0], v: [0, 0, 0] }];
  for (const p of PLANETS) {
    const s = keplerToState(muStar + G * p.m, p.a, p.e, p.i, p.node, p.peri, p.M);
    bodies.push({ name: p.name, m: p.m, x: s.x, v: s.v });
  }
  if (withMoons) {
    for (const mo of MOONS) {
      const parent = bodies.find((b) => b.name === mo.parent);
      const pdef = PLANETS.find((p) => p.name === mo.parent);
      const s = keplerToState(G * (pdef.m + mo.m), mo.a, mo.e, mo.i, mo.node, mo.peri, mo.M);
      // Put the planet-moon pair's barycentre where the planet was.
      const f = mo.m / (pdef.m + mo.m);
      const bx = parent.x.slice(), bv = parent.v.slice();
      parent.x = bx.map((c, k) => c - f * s.x[k]);
      parent.v = bv.map((c, k) => c - f * s.v[k]);
      bodies.push({ name: mo.name, m: mo.m, x: bx.map((c, k) => c + (1 - f) * s.x[k]), v: bv.map((c, k) => c + (1 - f) * s.v[k]) });
    }
  }
  // Move to the barycentric frame.
  const M = bodies.reduce((a, b) => a + b.m, 0);
  const cx = [0, 1, 2].map((k) => bodies.reduce((a, b) => a + b.m * b.x[k], 0) / M);
  const cv = [0, 1, 2].map((k) => bodies.reduce((a, b) => a + b.m * b.v[k], 0) / M);
  for (const b of bodies) { b.x = b.x.map((c, k) => c - cx[k]); b.v = b.v.map((c, k) => c - cv[k]); }
  return bodies;
}

export const EPHEMERIS_DT = 0.1 * DAY;
