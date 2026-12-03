// Direct-summation N-body integrator in float64 (pure module: no DOM, no three.js).
// Integrators: 'yoshida4' (4th-order symplectic, default), 'leapfrog' (2nd-order symplectic, KDK),
// 'euler' (explicit; exists only so the invariant tests can prove they catch a bad integrator).
export const G = 6.6743e-11;
export const AU = 1.495978707e11;
export const DAY = 86400;
export const YEAR = 365.25 * DAY;
export const MSUN = 1.98847e30;
export const MEARTH = 5.9722e24;
export const MJUP = 1.89813e27;
export const REARTH = 6.371e6;
export const RJUP = 6.9911e7;
export const RSUN = 6.957e8;

// Yoshida (1990) 4th-order coefficients.
const CBRT2 = Math.cbrt(2);
const W1 = 1 / (2 - CBRT2);
const W0 = -CBRT2 / (2 - CBRT2);
const YC = [W1 / 2, (W0 + W1) / 2, (W0 + W1) / 2, W1 / 2];
const YD = [W1, W0, W1];

export class NBody {
  constructor(bodies, { integrator = 'yoshida4', softening = 0 } = {}) {
    const n = bodies.length;
    this.n = n;
    this.names = bodies.map((b) => b.name);
    this.m = new Float64Array(bodies.map((b) => b.m));
    this.gm = new Float64Array(bodies.map((b) => G * b.m));
    this.x = new Float64Array(3 * n);
    this.v = new Float64Array(3 * n);
    this.a = new Float64Array(3 * n);
    bodies.forEach((b, i) => { this.x.set(b.x, 3 * i); this.v.set(b.v, 3 * i); });
    this.t = 0;
    this.integrator = integrator;
    this.eps2 = softening * softening;
  }

  index(name) { return this.names.indexOf(name); }

  accel() {
    const { n, x, a, gm, eps2 } = this;
    a.fill(0);
    for (let i = 0; i < n; i++) {
      const xi = x[3 * i], yi = x[3 * i + 1], zi = x[3 * i + 2];
      for (let j = i + 1; j < n; j++) {
        const dx = x[3 * j] - xi, dy = x[3 * j + 1] - yi, dz = x[3 * j + 2] - zi;
        const r2 = dx * dx + dy * dy + dz * dz + eps2;
        const inv = 1 / (r2 * Math.sqrt(r2));
        const fi = gm[j] * inv, fj = gm[i] * inv;
        a[3 * i] += dx * fi; a[3 * i + 1] += dy * fi; a[3 * i + 2] += dz * fi;
        a[3 * j] -= dx * fj; a[3 * j + 1] -= dy * fj; a[3 * j + 2] -= dz * fj;
      }
    }
  }

  drift(h) { const { x, v } = this; for (let k = 0; k < x.length; k++) x[k] += v[k] * h; }
  kick(h) { const { v, a } = this; for (let k = 0; k < v.length; k++) v[k] += a[k] * h; }

  step(dt) {
    if (dt === 0) return;
    switch (this.integrator) {
      case 'euler':
        this.accel(); this.drift(dt); this.kick(dt); break;
      case 'leapfrog':
        this.accel(); this.kick(dt / 2); this.drift(dt); this.accel(); this.kick(dt / 2); break;
      default:
        // Drift-kick composition: c1 D, d1 K, c2 D, d2 K, c3 D, d3 K, c4 D.
        for (let s = 0; s < 3; s++) { this.drift(YC[s] * dt); this.accel(); this.kick(YD[s] * dt); }
        this.drift(YC[3] * dt);
    }
    this.t += dt;
  }

  energy() {
    const { n, x, v, m } = this;
    let ke = 0, pe = 0;
    for (let i = 0; i < n; i++) {
      ke += 0.5 * m[i] * (v[3 * i] ** 2 + v[3 * i + 1] ** 2 + v[3 * i + 2] ** 2);
      for (let j = i + 1; j < n; j++) {
        const dx = x[3 * j] - x[3 * i], dy = x[3 * j + 1] - x[3 * i + 1], dz = x[3 * j + 2] - x[3 * i + 2];
        pe -= G * m[i] * m[j] / Math.sqrt(dx * dx + dy * dy + dz * dz + this.eps2);
      }
    }
    return ke + pe;
  }

  angularMomentum() {
    const { n, x, v, m } = this;
    const L = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const [px, py, pz] = [x[3 * i], x[3 * i + 1], x[3 * i + 2]];
      const [vx, vy, vz] = [v[3 * i] * m[i], v[3 * i + 1] * m[i], v[3 * i + 2] * m[i]];
      L[0] += py * vz - pz * vy; L[1] += pz * vx - px * vz; L[2] += px * vy - py * vx;
    }
    return L;
  }

  // Osculating elements of body i relative to body j.
  osculating(i, j) {
    const { x, v, gm } = this;
    const r = [x[3 * i] - x[3 * j], x[3 * i + 1] - x[3 * j + 1], x[3 * i + 2] - x[3 * j + 2]];
    const u = [v[3 * i] - v[3 * j], v[3 * i + 1] - v[3 * j + 1], v[3 * i + 2] - v[3 * j + 2]];
    return elementsFromState(gm[i] + gm[j], r, u);
  }

  position(i, out = [0, 0, 0]) { out[0] = this.x[3 * i]; out[1] = this.x[3 * i + 1]; out[2] = this.x[3 * i + 2]; return out; }
  velocity(i, out = [0, 0, 0]) { out[0] = this.v[3 * i]; out[1] = this.v[3 * i + 1]; out[2] = this.v[3 * i + 2]; return out; }

  getState() { return { t: this.t, x: this.x.slice(), v: this.v.slice() }; }
  setState(s) { this.t = s.t; this.x.set(s.x); this.v.set(s.v); }
}

export function elementsFromState(mu, r, u) {
  const rr = Math.hypot(r[0], r[1], r[2]);
  const vv2 = u[0] ** 2 + u[1] ** 2 + u[2] ** 2;
  const h = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]];
  const hh = Math.hypot(h[0], h[1], h[2]);
  const energy = vv2 / 2 - mu / rr;
  const a = -mu / (2 * energy);
  const rv = r[0] * u[0] + r[1] * u[1] + r[2] * u[2];
  const ev = [0, 1, 2].map((k) => ((vv2 - mu / rr) * r[k] - rv * u[k]) / mu);
  const e = Math.hypot(ev[0], ev[1], ev[2]);
  const inc = Math.acos(Math.max(-1, Math.min(1, h[2] / hh)));
  return { a, e, inc, energy, bound: energy < 0 };
}

// Keplerian elements → Cartesian state (relative to the primary). Angles in radians.
export function keplerToState(mu, a, e, inc, node, peri, M) {
  let E = M;
  for (let k = 0; k < 50; k++) {
    const d = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-15) break;
  }
  const cE = Math.cos(E), sE = Math.sin(E);
  const fac = Math.sqrt(1 - e * e);
  const xp = a * (cE - e), yp = a * fac * sE;
  const n = Math.sqrt(mu / (a * a * a));
  const rr = a * (1 - e * cE);
  const vxp = -a * n * sE / (1 - e * cE) * 1, vyp = a * n * fac * cE / (1 - e * cE);
  void rr;
  const cO = Math.cos(node), sO = Math.sin(node), cw = Math.cos(peri), sw = Math.sin(peri), ci = Math.cos(inc), si = Math.sin(inc);
  const R11 = cO * cw - sO * sw * ci, R12 = -cO * sw - sO * cw * ci;
  const R21 = sO * cw + cO * sw * ci, R22 = -sO * sw + cO * cw * ci;
  const R31 = sw * si, R32 = cw * si;
  return {
    x: [R11 * xp + R12 * yp, R21 * xp + R22 * yp, R31 * xp + R32 * yp],
    v: [R11 * vxp + R12 * vyp, R21 * vxp + R22 * vyp, R31 * vxp + R32 * vyp],
  };
}

// Deterministic random-access ephemeris: state(t) is a pure function of t. Integrates with a fixed
// step from the epoch, caching checkpoints, and takes one partial step to land exactly on t (which
// keeps positions continuous in t).
export class Ephemeris {
  constructor(makeBodies, { dt = 0.1 * DAY, checkpointEvery = 512, integrator = 'yoshida4' } = {}) {
    this.makeBodies = makeBodies;
    this.dt = dt;
    this.every = checkpointEvery;
    this.integrator = integrator;
    this.sim = new NBody(makeBodies(), { integrator });
    this.checkpoints = new Map([[0, this.sim.getState()]]);
    this.work = new NBody(makeBodies(), { integrator });
  }

  // Returns an NBody whose state is at time t (seconds from epoch, t >= 0).
  at(t) {
    if (t < 0) t = 0;
    const k = Math.floor(t / this.dt + 1e-9);
    const c = Math.floor(k / this.every) * this.every;
    let base = c;
    while (!this.checkpoints.has(base)) base -= this.every;
    const w = this.work;
    w.setState(this.checkpoints.get(base));
    for (let s = base; s < k; s++) {
      w.step(this.dt);
      if ((s + 1) % this.every === 0 && !this.checkpoints.has(s + 1)) this.checkpoints.set(s + 1, w.getState());
    }
    w.t = k * this.dt;
    const rem = t - k * this.dt;
    if (rem > 0) w.step(rem);
    w.t = t;
    return w;
  }
}
