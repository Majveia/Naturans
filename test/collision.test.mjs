// Invariants: player and vehicle never fall through terrain or into buildings across 1,000 random
// spawns each, with random inputs. A mutant ground function proves the check can fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Terrain, latLonToDir } from '../src/planet/terrain.js';
import { BuildingGrid } from '../src/surface/town-layout.js';
import { Player } from '../src/actors/player.js';
import { Vehicle, ROVER } from '../src/actors/vehicle.js';
import { rng } from '../src/core/noise.js';

const T = new Terrain();
const grid = new BuildingGrid(T.town.buildings);
const SPAWNS = Number(process.env.SPAWNS || 1000);
const TOL_PLAYER = 0.01, TOL_VEHICLE = 0.03, TOL_WALL = 0.02;

function spawnPoint(r) {
  const k = r();
  if (k < 0.6) {
    for (;;) {
      const tx = (r() - 0.5) * 1200, ty = (r() - 0.5) * 1200;
      if (!grid.inside(tx, ty, 0, -0.6)) return { p: T.townLocalToPlanet(tx, ty, 0), where: 'town' };
    }
  }
  if (k < 0.85) {
    const road = T.town.roads.find((rd) => rd.kind === 'highway');
    const [x, y] = road.pts[Math.floor(r() * road.pts.length)];
    const ox = (r() - 0.5) * 40, oy = (r() - 0.5) * 40;
    return { p: T.townLocalToPlanet(x + ox, y + oy, 0), where: 'road' };
  }
  const lat = Math.asin(2 * r() - 1), lon = (r() * 2 - 1) * Math.PI;
  const d = latLonToDir(lat, lon);
  return { p: [d[0] * T.R, d[1] * T.R, d[2] * T.R], where: 'planet' };
}

function liftToGround(terrain, p, extra) {
  const r = Math.hypot(...p);
  const u = p.map((c) => c / r);
  const gr = terrain.R + terrain.groundHeight(u[0], u[1], u[2]) + extra;
  return u.map((c) => c * gr);
}

function runPlayers(physTerrain, n, seed) {
  const r = rng(seed);
  let worst = 0, wallHits = 0, violations = 0;
  for (let s = 0; s < n; s++) {
    const sp = spawnPoint(r);
    const start = liftToGround(T, sp.p, r() * 2);
    const pl = new Player(physTerrain, grid, start);
    pl.yaw = r() * Math.PI * 2;
    let input = { move: [0, 0], run: false, jump: false };
    for (let i = 0; i < 4 * 120; i++) {
      if (i % 60 === 0) input = { move: [r() * 2 - 1, r() * 2 - 1], run: r() < 0.4, jump: r() < 0.3 };
      pl.yaw += (r() - 0.5) * 0.05;
      pl.step(1 / 120, input);
      input.jump = false;
      const c = T.clearance(pl.p); // judged against the TRUE rendered ground
      worst = Math.min(worst, c);
      if (c < -TOL_PLAYER) violations++;
      const [tx, ty, tz] = T.planetToTownLocal(pl.p);
      if (Math.hypot(tx, ty) < 1500 && grid.inside(tx, ty, tz, TOL_WALL)) wallHits++;
    }
  }
  return { worst, wallHits, violations };
}

function runVehicles(physTerrain, n, seed, seconds = 3) {
  const r = rng(seed);
  let worst = 0, wallHits = 0, violations = 0, maxSpeed = 0;
  const pts = [...Vehicle.samples(), ...ROVER.wheels];
  for (let s = 0; s < n; s++) {
    const sp = spawnPoint(r);
    const v = new Vehicle(physTerrain, grid, liftToGround(T, sp.p, 0), r() * Math.PI * 2);
    let input = { throttle: 0, steer: 0, brake: 0 };
    for (let i = 0; i < seconds * 60; i++) {
      if (i % 30 === 0) input = { throttle: r() * 2 - 0.6, steer: r() * 2 - 1, brake: r() < 0.15 ? 1 : 0 };
      v.step(1 / 60, input);
      maxSpeed = Math.max(maxSpeed, Math.abs(v.speed));
      for (let k = 0; k < pts.length; k++) {
        const c = T.clearance(v.worldPoint(pts[k])) - (k >= 12 ? ROVER.wheelRadius * 0 : 0);
        worst = Math.min(worst, c);
        if (c < -TOL_VEHICLE) violations++;
      }
      const [tx, ty, tz] = T.planetToTownLocal(v.p);
      if (Math.hypot(tx, ty) < 1500 && grid.inside(tx, ty, tz, TOL_WALL)) wallHits++;
    }
  }
  return { worst, wallHits, violations, maxSpeed };
}

test(`player: ${SPAWNS} random spawns never below terrain (> ${TOL_PLAYER} m) or inside buildings`, () => {
  const res = runPlayers(T, SPAWNS, 101);
  console.log('player', JSON.stringify(res));
  assert.equal(res.violations, 0, `worst clearance ${res.worst}`);
  assert.equal(res.wallHits, 0);
});

test(`vehicle: ${SPAWNS} random spawns never below terrain (> ${TOL_VEHICLE} m) or inside buildings`, () => {
  const res = runVehicles(T, SPAWNS, 202);
  console.log('vehicle', JSON.stringify(res));
  assert.equal(res.violations, 0, `worst clearance ${res.worst}`);
  assert.equal(res.wallHits, 0);
});

test('collision check catches a broken ground function (mutant sinks 0.5 m)', () => {
  const broken = Object.create(T);
  broken.groundHeight = (x, y, z) => T.groundHeight(x, y, z) - 0.5;
  const p = runPlayers(broken, 20, 303);
  const v = runVehicles(broken, 10, 404, 2);
  assert.ok(p.violations > 0, 'player mutant not detected');
  assert.ok(v.violations > 0, 'vehicle mutant not detected');
});
