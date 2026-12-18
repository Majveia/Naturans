// The universe world: frames, clocks, ephemeris, scale layers, shots and play mode.
//
// Render order (far → near), each layer with its own camera-relative float64 transforms and its own
// depth range:  cosmos (Mpc)  →  galaxy (pc)  →  system (m)  →  planet (m, rotating body frame).
//
// Photometry: every layer writes PRE-EXPOSED values (scene luminance in kcd/m² × U.exposure) so that
// galaxy surface brightness (~1e-7 kcd/m²) and the stellar disk (~1e6 kcd/m²) both survive half-float.
import * as THREE from 'three';
import { Frame, MPC, PC, qaxis, qmul, convertPoint, convertQuat, qrot, norm, dot, cross } from './frames.js';
import { Ephemeris, DAY, YEAR } from '../sim/nbody.js';
import { makeBodies, PLANETS, STAR, EPHEMERIS_DT } from './system-def.js';
import { Terrain, enuBasis } from '../planet/terrain.js';
import { BuildingGrid } from '../surface/town-layout.js';
import { channel } from '../cinema/rig.js';
import { SHOTS } from '../shots/index.js';
import { artDir, DEFAULT_ARTDIR } from '../planet/artdir.js';

export { COSMOLOGY, growth } from '../cosmos/cosmology.js';
import { growth } from '../cosmos/cosmology.js';
export { Layer } from './layer.js';

export class Universe {
  constructor(app) {
    this.app = app;
    this.engine = app.engine;
    this.exposure = 1;
    this.clock = 0;
    this.shot = null;
    this.mode = 'shot';
    this.probes = {};
  }

  async init() {
    // ---- frames --------------------------------------------------------------------------------
    const cosmos = new Frame('cosmos', MPC);
    const galaxy = new Frame('galaxy', PC, cosmos);
    const system = new Frame('system', 1, galaxy);
    const planet = new Frame('planet', 1, system);
    this.frames = { cosmos, galaxy, system, planet };

    // Star S* inside G*: in a spiral arm, 8.2 kpc from the centre, slightly above the mid-plane.
    this.starInGalaxy = [8200 * Math.cos(0.62), 14, 8200 * Math.sin(0.62)];
    // Ecliptic inclined ~58° to the galactic plane.
    const qSys = qmul(qaxis([0, 1, 0], 1.1), qaxis([1, 0, 0], -Math.PI / 2 + 1.01));
    system.setPose(this.starInGalaxy, qSys);

    // ---- physics: ephemeris + terrain ------------------------------------------------------------
    this.ephemeris = new Ephemeris(() => makeBodies(), { dt: EPHEMERIS_DT });
    this.veyraDef = PLANETS.find((p) => p.name === 'Veyra');
    this.veyraIndex = 2; // star, Cinder, Veyra, ...
    this.terrain = new Terrain();
    this.buildingGrid = new BuildingGrid(this.terrain.town.buildings);
    this.spinAxisTilt = qaxis([1, 0, 0], this.veyraDef.tilt);
    this.duskTime = 0.42 * YEAR;
    this.duskTheta = this.solveSpinForSunElevation(this.duskTime, -8 * Math.PI / 180);
    this.artDir = artDir(DEFAULT_ARTDIR);

    // ---- layers ----------------------------------------------------------------------------------
    const [{ CosmosLayer }, { GalaxyLayer }, { SystemLayer }, { PlanetLayer }] = await Promise.all([
      import('../layers/cosmos.js'), import('../layers/galaxy.js'), import('../layers/system.js'), import('../layers/planet.js'),
    ]);
    this.cosmos = new CosmosLayer(this);
    this.galaxy = new GalaxyLayer(this);
    this.system = new SystemLayer(this);
    this.planet = new PlanetLayer(this);
    this.layers = [this.cosmos, this.galaxy, this.system, this.planet];
    for (const l of this.layers) await l.init();
    // The cosmos layer decides where G* lives (a knot of the cosmic web).
    galaxy.setPose(this.cosmos.galaxyNode, this.cosmos.galaxyQuat || [0, 0, 0, 1]);
    this.setClocks({ a: 1, galaxyMyr: 0, sysTime: 0.42 * YEAR, spin: this.duskTheta });
  }

  // ---- clocks ------------------------------------------------------------------------------------
  // Planet spin angle θ such that the town sees the sun at the requested elevation (setting) at sysTime.
  solveSpinForSunElevation(sysTime, elev) {
    const eph = this.ephemeris.at(sysTime);
    const pv = eph.position(this.veyraIndex), ps = eph.position(0);
    const sunSys = norm([ps[0] - pv[0], ps[1] - pv[1], ps[2] - pv[2]]);
    const town = this.terrain.townDir;
    let best = 0, bestErr = 1e9;
    for (let k = 0; k < 7200; k++) {
      const th = (k / 7200) * Math.PI * 2;
      const q = qmul(this.spinAxisTilt, qaxis([0, 0, 1], th));
      const sunP = qrot([-q[0], -q[1], -q[2], q[3]], sunSys);
      const e = Math.asin(dot(sunP, town));
      // Setting: elevation decreasing with θ.
      const q2 = qmul(this.spinAxisTilt, qaxis([0, 0, 1], th + 1e-3));
      const e2 = Math.asin(dot(qrot([-q2[0], -q2[1], -q2[2], q2[3]], sunSys), town));
      if (e2 < e && Math.abs(e - elev) < bestErr) { bestErr = Math.abs(e - elev); best = th; }
    }
    return best;
  }

  // Spin angle at system time t, consistent with the sidereal day (dusk over the town at duskTime).
  spinAt(sysTime) {
    return this.duskTheta + (2 * Math.PI * (sysTime - this.duskTime)) / this.veyraDef.day;
  }

  setClocks(c) {
    this.clocks = { ...c };
    const a = c.a ?? 1;
    this.clocks.a = a;
    this.clocks.D = growth(a);
    // Star system state.
    const eph = this.ephemeris.at(c.sysTime);
    this.eph = eph;
    const pv = eph.position(this.veyraIndex);
    const spin = c.spin ?? this.duskTheta;
    this.planetQuat = qmul(this.spinAxisTilt, qaxis([0, 0, 1], spin));
    this.frames.planet.setPose(pv, this.planetQuat);
    const ps = eph.position(0);
    this.sunDirSystem = norm([ps[0] - pv[0], ps[1] - pv[1], ps[2] - pv[2]]);
    this.sunDistance = Math.hypot(ps[0] - pv[0], ps[1] - pv[1], ps[2] - pv[2]);
    this.sunDirPlanet = qrot([-this.planetQuat[0], -this.planetQuat[1], -this.planetQuat[2], this.planetQuat[3]], this.sunDirSystem);
  }

  // ---- art direction -----------------------------------------------------------------------------
  // Veyra's look (src/planet/artdir.js). Every shot starts from the default so frames stay a pure
  // function of (shot, t); look-dev shots switch it in their setup.
  setArtDir(id) {
    this.artDir = artDir(id);
    if (this.planet) this.planet.setArtDir(this.artDir);
    return this.artDir.id;
  }

  // ---- shots -------------------------------------------------------------------------------------
  setShot(name) {
    const def = SHOTS[name];
    if (!def) throw new Error(`unknown shot ${name}`);
    this.mode = 'shot';
    this.shot = typeof def === 'function' ? def(this) : def;
    this.setArtDir(DEFAULT_ARTDIR);
    if (this.shot.setup) this.shot.setup(this);
    const s = this.shot;
    return { name, duration: s.duration, stills: s.stills, timing: s.timing, pop: s.pop || null, void: !!s.void };
  }

  evalClocks(t) {
    const k = this.shot.clock || [];
    const c = {
      a: channel(k, 'a', t, 1),
      galaxyMyr: channel(k, 'galaxyMyr', t, 0),
      sysTime: channel(k, 'sysDays', t, 0.42 * 365.25) * DAY,
      spin: channel(k, 'spin', t, NaN),
    };
    if (Number.isNaN(c.spin)) c.spin = this.spinAt(c.sysTime) + channel(k, 'spinOffset', t, 0);
    return c;
  }

  // ---- engine interface --------------------------------------------------------------------------
  updateCamera(ctx) {
    if (this.mode === 'shot') {
      // Clocks drive frame poses, which the camera conversions depend on.
      this.setClocks(this.evalClocks(ctx.t));
      if (this.shot.actors) this.shot.actors(this, ctx.t);
      const p = this.shot.rig.pose(ctx.t, this);
      this.cam = { frame: p.frame, pos: p.pos, q: p.q, fov: p.fov };
      this.exposure = 2 ** channel(this.shot.clock || [], 'ev', ctx.t, 0);
    } else if (this.play) {
      this.play.updateCamera(ctx);
    }
    this.views = {};
    for (const l of this.layers) {
      const F = l.frame;
      this.views[l.name] = {
        frame: F,
        pos: convertPoint(this.cam.pos, this.cam.frame, F),
        q: convertQuat(this.cam.q, this.cam.frame, F),
        fov: this.cam.fov,
        aspect: ctx.aspect,
        unit: F.unit,
        exposure: this.exposure,
      };
    }
  }

  update(ctx) {
    for (const l of this.layers) l.update(ctx, this.views[l.name]);
  }

  prepare(ctx) {
    for (const l of this.layers) l.prepare(ctx, this.views[l.name]);
  }

  post() {
    return { exposure: 1, bloomStrength: this.shot?.bloom ?? 0.05, bloomThreshold: 1.2, bloomKnee: 0.6, dither: true, mode: 0, vignette: 0.06 };
  }

  // ---- play mode (until the interactive layer lands: the signature take as an autopilot loop) ------
  async startPlay(params) {
    const name = params.get('shot') || 'signature';
    this.setShot(name);
    this.clock = Number(params.get('t') || 0);
    this.playLoop = this.shot.duration;
  }

  tick(dt) {
    this.clock += dt;
    if (this.clock > this.playLoop) this.clock = 0;
  }

  probe(name, ...args) {
    const f = this.probes[name];
    return f ? f(...args) : null;
  }

  // Distance (m) from the camera to the origin of a frame.
  cameraDistanceTo(frameName) {
    const v = this.views[frameName];
    return Math.hypot(...v.pos) * v.unit;
  }
}

export { enuBasis, cross };
