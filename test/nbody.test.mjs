// Invariants: N-body energy drift within tolerance; stable orbits; the checks catch a bad integrator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NBody, Ephemeris, DAY, YEAR, keplerToState, elementsFromState, G, MSUN, AU } from '../src/sim/nbody.js';
import { makeBodies, PLANETS, MOONS } from '../src/world/system-def.js';

export const ENERGY_TOL = 1e-7;      // |ΔE/E| max over the run
export const SMA_TOL = 0.01;         // semi-major axes within 1 %

function energyDrift(integrator, years, dt, withMoons = true) {
  const sim = new NBody(makeBodies({ withMoons }), { integrator });
  const E0 = sim.energy();
  let worst = 0;
  const steps = Math.round(years * YEAR / dt);
  const every = Math.max(1, Math.floor(steps / 400));
  for (let s = 0; s < steps; s++) {
    sim.step(dt);
    if (s % every === 0) worst = Math.max(worst, Math.abs((sim.energy() - E0) / E0));
  }
  return worst;
}

test('Kepler conversion round-trips', () => {
  const mu = G * MSUN;
  const s = keplerToState(mu, 1.3 * AU, 0.2, 0.3, 1.0, 2.0, 0.7);
  const el = elementsFromState(mu, s.x, s.v);
  assert.ok(Math.abs(el.a / (1.3 * AU) - 1) < 1e-12, `a ${el.a}`);
  assert.ok(Math.abs(el.e - 0.2) < 1e-12, `e ${el.e}`);
  assert.ok(Math.abs(el.inc - 0.3) < 1e-12, `i ${el.inc}`);
});

test(`energy drift |ΔE/E| < ${ENERGY_TOL} over 300 years (yoshida4, dt = 0.1 d, star + 4 planets + moon)`, () => {
  const drift = energyDrift('yoshida4', 300, 0.1 * DAY);
  assert.ok(drift < ENERGY_TOL, `drift ${drift}`);
});

test('energy check catches a bad integrator (explicit Euler must fail)', () => {
  const drift = energyDrift('euler', 30, 0.1 * DAY);
  assert.ok(drift > ENERGY_TOL * 100, `euler drift unexpectedly small: ${drift}`);
});

test(`orbits stable: planet semi-major axes within ${SMA_TOL * 100}% over 2000 years, moon bound`, () => {
  const sim = new NBody(makeBodies({ withMoons: false }), { integrator: 'yoshida4' });
  const a0 = PLANETS.map((p, k) => sim.osculating(k + 1, 0).a);
  let worst = 0;
  const dt = 0.5 * DAY;
  const steps = Math.round(2000 * YEAR / dt);
  for (let s = 0; s < steps; s++) {
    sim.step(dt);
    if (s % 2000 === 0) {
      for (let k = 0; k < PLANETS.length; k++) {
        const el = sim.osculating(k + 1, 0);
        assert.ok(el.bound && el.e < 0.5, `${PLANETS[k].name} unbound or e=${el.e}`);
        worst = Math.max(worst, Math.abs(el.a / a0[k] - 1));
      }
    }
  }
  assert.ok(worst < SMA_TOL, `worst semi-major-axis change ${worst}`);
});

test('moon Osk stays bound to Veyra with stable orbit over 200 years', () => {
  const sim = new NBody(makeBodies({ withMoons: true }), { integrator: 'yoshida4' });
  const iv = sim.index('Veyra'), im = sim.index('Osk');
  const a0 = sim.osculating(im, iv).a;
  assert.ok(Math.abs(a0 / MOONS[0].a - 1) < 1e-9);
  let worst = 0;
  const dt = 0.1 * DAY;
  for (let s = 0; s < Math.round(200 * YEAR / dt); s++) {
    sim.step(dt);
    if (s % 500 === 0) {
      const el = sim.osculating(im, iv);
      assert.ok(el.bound, 'moon unbound');
      worst = Math.max(worst, Math.abs(el.a / a0 - 1));
    }
  }
  assert.ok(worst < 0.02, `moon semi-major axis drift ${worst}`);
});

test('ephemeris is a pure, continuous function of time', () => {
  const eph = new Ephemeris(() => makeBodies(), { dt: 0.1 * DAY });
  const t = 123.456 * DAY;
  const p1 = eph.at(t).position(2);
  eph.at(400 * DAY);
  const p2 = eph.at(t).position(2);
  assert.deepEqual(p1, p2);
  // Continuity across a step boundary.
  const k = 1000 * 0.1 * DAY;
  const a = eph.at(k - 1e-3).position(2), b = eph.at(k).position(2), c = eph.at(k + 1e-3).position(2);
  const d1 = Math.hypot(...a.map((v, i) => v - b[i])), d2 = Math.hypot(...c.map((v, i) => v - b[i]));
  assert.ok(d1 < 100 && d2 < 100, `discontinuity ${d1} ${d2} m`);
});
