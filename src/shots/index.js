// Golden shots and the signature take.
//
// The signature is one unbroken camera path: cosmic web → G* → the disk → the nebula → S* → Veyra →
// the coast at dusk → a town street. Segments live in the frame that suits their scale; each new
// segment's opening direction is solved from the previous segment's pose so that every frame
// hand-off is a gentle blend, never a cut. Golden shots 01–11 are windows into the signature (so the
// gates judge exactly what the take shows); 12 (drive) is its own rig.
import { Rig, evalSegment, smootherstep, channel } from '../cinema/rig.js';
import { convertPoint, norm, cross, dot } from '../world/frames.js';
import { YEAR, DAY } from '../sim/nbody.js';
import { NEBULA } from '../galaxy/model.js';
import { LOOKDEV_SHOTS } from './lookdev.js';

const deg = Math.PI / 180;
const lerp3 = (a, b, w) => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
const ease = (t, a, b) => smootherstep((t - a) / (b - a));

function basisOf(x, y) { const z = cross(x, y); return { x, y, z }; }
const STD = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
// System frame: ecliptic XY, north +Z → basis with y = north.
const SYS = { x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] };

function azElOf(dir, B) {
  const d = norm(dir);
  const x = dot(d, B.x), y = dot(d, B.y), z = dot(d, B.z);
  return { az: Math.atan2(x, z), el: Math.asin(Math.max(-1, Math.min(1, y))) };
}

// Opening direction of a new segment = direction from its focus to the camera of `prev` at time t.
function matchFrom(prev, t, U, seg) {
  const p = evalSegment(prev, t, U);
  const F = U.frames[seg.frame];
  const cam = convertPoint(p.pos, p.frame, F);
  const f = seg.focus(t, U);
  const B = seg.basis ? seg.basis(t, U) : STD;
  return azElOf([cam[0] - f[0], cam[1] - f[1], cam[2] - f[2]], B);
}

function townBasis(U) {
  const B = U.terrain.townBasis;
  return basisOf(B.e, B.u);
}

export function signature(U) {
  const T = U.terrain;
  const node = U.cosmos.galaxyNode;
  const star = U.starInGalaxy;
  const neb = [star[0] + NEBULA.offset[0], star[1] + NEBULA.offset[1], star[2] + NEBULA.offset[2]];
  const veyraAt = (t, UU) => UU.eph.position(UU.veyraIndex);
  const starAt = (t, UU) => UU.eph.position(0);
  const tb = townBasis(U);
  const townC = T.townLocalToPlanet(0, 0, 0);
  const mainY = (x) => 16 * Math.sin(x / 240);

  // A — the cosmic web forms (a: 0.25 → 1) while the camera orbits and drifts toward G*'s filament.
  const A = {
    frame: 'cosmos', t0: 0, t1: 24, blendIn: 0,
    focus: (t) => lerp3([0, 0, 0], node, ease(t, 6, 24)),
    keys: [
      { t: 0, logD: 25.26, az: 0.3, el: 0.42, fov: 46 },
      { t: 12, logD: 25.0, az: 0.75, el: 0.34 },
      { t: 24, logD: 23.95, az: 1.25, el: 0.22, fov: 44 },
    ],
  };
  // B — into the filament and the group, onto G* (galaxy frame from here, disk normal = +Y).
  const B = {
    frame: 'galaxy', t0: 22, t1: 40, blendIn: 2.5,
    focus: () => [0, 0, 0],
    keys: null,
  };
  // C1 — over the disk, down toward the arm that holds S* and the nebula.
  const C1 = {
    frame: 'galaxy', t0: 38, t1: 58, blendIn: 2.5,
    focus: (t) => lerp3([0, 0, 0], neb, ease(t, 38, 56)),
    keys: null,
  };
  // C2 — around the nebula's pillars, then on toward the star S*.
  const C2 = {
    frame: 'galaxy', t0: 56, t1: 68, blendIn: 2.5,
    focus: (t) => lerp3(neb, star, ease(t, 58, 68)),
    keys: null,
  };
  // D — the star system: S* resolves, the camera finds Veyra (orbits time-lapse 40 days).
  const D = {
    frame: 'system', t0: 66, t1: 82, blendIn: 2.5, basis: () => SYS,
    focus: (t, UU) => lerp3(starAt(t, UU), veyraAt(t, UU), ease(t, 68, 80)),
    keys: null,
  };
  // E — Veyra: from the day side across the terminator toward the coast at dusk.
  const E = {
    frame: 'planet', t0: 80, t1: 94, blendIn: 2.5, basis: () => tb,
    focus: () => townC,
    keys: null,
  };
  // F — descent: cloud-free coastal air, the escarpment town's lights coming on.
  const F = {
    frame: 'planet', t0: 92, t1: 104, blendIn: 2.0, basis: () => tb,
    focus: (t) => T.townLocalToPlanet(-60 * ease(t, 92, 104), mainY(-60 * ease(t, 92, 104)), 10 - 8.4 * ease(t, 96, 104)),
    keys: [
      { t: 94, logD: 4.3, az: -100 * deg, el: 32 * deg, fov: 46 },
      { t: 100, logD: 2.6, az: -96 * deg, el: 14 * deg },
      { t: 104, logD: 1.15, az: -92 * deg, el: 4 * deg, fov: 52 },
    ],
  };
  // G — the street: a slow dolly east along the main street at eye height.
  const G = {
    frame: 'planet', t0: 102, t1: 114, blendIn: 2.0, basis: () => tb,
    focus: (t) => { const x = -60 + 4.2 * (t - 102); return T.townLocalToPlanet(x, mainY(x), 1.6); },
    keys: [
      { t: 102, logD: Math.log10(9), az: -92 * deg, el: 1.5 * deg, fov: 52, look: [0, -0.05, 0] },
      { t: 114, logD: Math.log10(7), az: -96 * deg, el: 0.5 * deg, fov: 52, look: [0, -0.02, 0] },
    ],
  };

  // Solve opening directions so each hand-off is a blend between nearly identical views.
  const bOpen = matchFrom(A, 22, U, B);
  B.keys = [
    { t: 22, logD: channelAt(A, 22, 'logD'), az: bOpen.az, el: bOpen.el, fov: 44 },
    { t: 31, logD: 22.9, az: bOpen.az + 0.25, el: 0.62 },
    { t: 40, logD: 21.18, az: 0.9, el: 0.95, fov: 50 },
  ];
  const c1Open = matchFrom(B, 38, U, C1);
  C1.keys = [
    { t: 38, logD: 21.22, az: c1Open.az, el: c1Open.el, fov: 50 },
    { t: 47, logD: 20.1, az: c1Open.az + 0.35, el: 0.55 },
    { t: 58, logD: Math.log10(26 * 3.0857e16), az: 2.2, el: 0.12, fov: 50, look: [0, 0, 0] },
  ];
  const c2Open = matchFrom(C1, 56, U, C2);
  C2.keys = [
    { t: 56, logD: Math.log10(26 * 3.0857e16), az: c2Open.az, el: c2Open.el, fov: 50 },
    { t: 62, logD: Math.log10(14 * 3.0857e16), az: c2Open.az + 0.6, el: 0.1 },
    { t: 68, logD: 16.25, az: c2Open.az + 1.1, el: 0.18, fov: 50 },
  ];
  // System: S* sits at the barycentre; evaluate at the opening time of D.
  U.setClocks(evalClocksAt(U, 66));
  const dOpen = matchFrom(C2, 66, U, D);
  // Final approach to Veyra from its day side: direction toward the star, lifted 25° above the ecliptic.
  U.setClocks(evalClocksAt(U, 82));
  const pv = U.eph.position(U.veyraIndex), ps = U.eph.position(0);
  const toSun = norm([ps[0] - pv[0], ps[1] - pv[1], ps[2] - pv[2]]);
  const sunAz = Math.atan2(dot(toSun, SYS.x), dot(toSun, SYS.z));
  D.keys = [
    { t: 66, logD: 16.25, az: dOpen.az, el: dOpen.el, fov: 50 },
    { t: 72, logD: 12.6, az: dOpen.az + 0.4, el: 0.45 },
    { t: 82, logD: 8.62, az: sunAz + 0.7, el: 0.42, fov: 46 },
  ];
  const eOpen = matchFrom(D, 80, U, E);
  // The whole gibbous disk at 84 s (aim lowered onto the planet's centre), the terminator and the
  // limb at 88 s, then down through the atmosphere with the horizon and the twilight sky in frame.
  E.keys = [
    { t: 80, logD: channelAt(D, 80, 'logD'), az: eOpen.az, el: eOpen.el, fov: 46, look: [0, 0, 0] },
    { t: 84, logD: 7.33, az: -72 * deg, el: 24 * deg, look: [0, -0.21, 0] },
    { t: 86, look: [0, -0.36, 0] },
    { t: 88, logD: 6.82, az: -88 * deg, el: 38 * deg, look: [0, -0.3, 0] },
    { t: 90, look: [0, 0, 0] },
    { t: 92, look: [0, 0.22, 0] },
    { t: 94, logD: 4.45, az: -100 * deg, el: 33 * deg, fov: 46, look: [0, 0.22, 0] },
  ];

  const rig = new Rig([A, B, C1, C2, D, E, F, G]);
  const clock = sigClock();
  return { rig, clock, duration: 114 };
}

function channelAt(seg, t, name) { return channel(seg.keys, name, t, 0); }

// Clocks: scale factor (structure formation), system time (orbits), exposure (EV, log2).
function sigClock() {
  const T0 = 0.42 * 365.25;
  return [
    { t: 0, a: 0.25, ev: 31.5, sysDays: T0 - 40 },
    { t: 12, a: 1.0 },
    { t: 24, ev: 29.5 },
    { t: 34, ev: 24.5 },
    { t: 40, ev: 21.8 },
    { t: 52, ev: 20.6 },
    { t: 58, ev: 17.5 },
    { t: 64, ev: 16.5 },
    { t: 68, ev: 12.0, sysDays: T0 - 40 },
    { t: 74, ev: 6.0 },
    { t: 80, ev: 2.0, sysDays: T0 },
    { t: 84, ev: -4.8 },
    { t: 88, ev: -4.2 },
    { t: 90, ev: -1.0 },
    { t: 92, ev: 4.0 },
    { t: 94, ev: 5.5 },
    { t: 104, ev: 9.8 },
    { t: 114, ev: 10.2 },
  ];
}

function evalClocksAt(U, t) {
  const k = sigClock();
  const sysDays = channel(k, 'sysDays', t, 0.42 * 365.25);
  return { a: channel(k, 'a', t, 1), galaxyMyr: 0, sysTime: sysDays * DAY, spin: U.spinAt(sysDays * DAY) };
}

// A golden shot as a window [t0, t1] of the signature.
function windowOf(t0, t1, stills, { timing, extra } = {}) {
  return (U) => {
    const S = U.signatureDef || (U.signatureDef = signature(U));
    const shift = (keys) => keys.map((k) => ({ ...k, t: k.t - t0 }));
    return {
      duration: t1 - t0,
      stills: stills.map((s) => s - t0),
      timing: (timing || [stills[0]]).map((s) => s - t0),
      pop: { t0: 0, t1: t1 - t0 },
      rig: { pose: (t, UU) => S.rig.pose(t + t0, UU) },
      clock: shift(S.clock),
      ...extra,
    };
  };
}

export const SHOTS = {
  signature: (U) => {
    const S = U.signatureDef || (U.signatureDef = signature(U));
    const stills = [2, 10, 20, 28, 36, 44, 52, 60, 66, 72, 78, 86, 92, 98, 104, 112];
    return {
      duration: S.duration, stills, timing: [4, 20, 36, 52, 62, 72, 86, 98, 108, 112],
      pop: { t0: 0, t1: S.duration }, rig: S.rig, clock: S.clock,
    };
  },
  'web-wide': windowOf(0, 14, [4, 12]),
  'web-filament': windowOf(16, 26, [18, 24]),
  group: windowOf(26, 34, [28, 32]),
  galaxy: windowOf(34, 42, [37, 41]),
  disk: windowOf(46, 54, [48, 52]),
  nebula: windowOf(54, 62, [56, 60]),
  system: windowOf(68, 76, [70, 74]),
  'planet-orbit': windowOf(82, 90, [84, 88]),
  entry: windowOf(92, 98, [94, 97]),
  landscape: windowOf(98, 104, [100, 103]),
  street: windowOf(104, 114, [106, 112]),
  drive: (U) => drive(U),
  ...LOOKDEV_SHOTS,
};

// 12 — chase camera behind the rover on the east road out of town (rover driven by its own physics).
function drive(U) {
  const T = U.terrain;
  const tb = townBasis(U);
  return {
    duration: 8,
    stills: [2, 6],
    timing: [3],
    pop: { t0: 0, t1: 8 },
    clock: [{ t: 0, ev: 9.6 }, { t: 8, ev: 9.6 }],
    setup: (UU) => UU.setupDrive && UU.setupDrive(),
    actors: (UU, t) => UU.driveTo && UU.driveTo(t),
    rig: new Rig([{
      frame: 'planet', t0: 0, t1: 8, blendIn: 0, basis: () => tb,
      focus: (t, UU) => (UU.drivePos ? UU.drivePos(t) : T.townLocalToPlanet(440 + 12 * t, 0, 1.2)),
      keys: [{ t: 0, logD: Math.log10(8), az: -95 * deg, el: 11 * deg, fov: 55 }, { t: 8, logD: Math.log10(8.5), az: -100 * deg, el: 10 * deg, fov: 55 }],
    }]),
  };
}
