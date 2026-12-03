// Camera rig: documentary-style camera paths that span every scale.
//
// A rig is a list of segments. Each segment lives in one reference frame and describes the camera as
// an orbit around a focus point: log10(distance in metres), azimuth, elevation, a look-target offset,
// roll and field of view, all keyframed and interpolated with monotone cubics (no overshoot, so no
// "bounce" at keyframes). Consecutive segments overlap; inside the overlap the two poses are converted
// to the deeper frame and blended (position lerp + orientation slerp with smootherstep weights), so the
// camera is continuous in position, velocity and orientation across frame hand-offs.
import { convertPoint, convertQuat, qlook, qrot, qslerp, qmul, qaxis, norm, cross } from '../world/frames.js';

// Monotone cubic (Fritsch–Carlson) interpolation of y(x) at x.
export function pchip(xs, ys, x) {
  const n = xs.length;
  if (n === 1 || x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let i = 0;
  while (i < n - 2 && x > xs[i + 1]) i++;
  const h = (k) => xs[k + 1] - xs[k];
  const d = (k) => (ys[k + 1] - ys[k]) / h(k);
  const m = (k) => {
    if (k === 0) return d(0);
    if (k === n - 1) return d(n - 2);
    const a = d(k - 1), b = d(k);
    if (a * b <= 0) return 0;
    const w1 = 2 * h(k) + h(k - 1), w2 = h(k) + 2 * h(k - 1);
    return (w1 + w2) / (w1 / a + w2 / b);
  };
  const hh = h(i), t = (x - xs[i]) / hh;
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * hh * m(i) + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * hh * m(i + 1);
}

export function smootherstep(x) { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10); }

// Evaluate a channel defined on keys [{t, <name>}] (keys missing the channel are skipped).
export function channel(keys, name, t, dflt = 0) {
  const xs = [], ys = [];
  for (const k of keys) if (k[name] !== undefined) { xs.push(k.t); ys.push(k[name]); }
  if (!xs.length) return dflt;
  return pchip(xs, ys, t);
}

export function channel3(keys, name, t, dflt = [0, 0, 0]) {
  const xs = [], ys = [[], [], []];
  for (const k of keys) if (k[name] !== undefined) { xs.push(k.t); for (let c = 0; c < 3; c++) ys[c].push(k[name][c]); }
  if (!xs.length) return dflt.slice();
  return [0, 1, 2].map((c) => pchip(xs, ys[c], t));
}

// Evaluate one segment → pose in its frame.
//   seg = { frame, t0, t1, blendIn, focus(t, U) → point (frame units), basis(t, U) → {x, y, z} (optional),
//           up(t, U, pos) → vector (optional), keys: [{ t, logD, az, el, look: [a,b,c] (in units of distance,
//           in the basis), fov, roll }] }
export function evalSegment(seg, t, U) {
  const F = U.frames[seg.frame];
  const keys = seg.keys;
  const focus = seg.focus(t, U);
  const B = seg.basis ? seg.basis(t, U) : { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const logD = channel(keys, 'logD', t, 0);
  const dist = 10 ** logD / F.unit;
  const az = channel(keys, 'az', t, 0), el = channel(keys, 'el', t, 0);
  const off = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
  const w = (v) => [B.x[0] * v[0] + B.y[0] * v[1] + B.z[0] * v[2], B.x[1] * v[0] + B.y[1] * v[1] + B.z[1] * v[2], B.x[2] * v[0] + B.y[2] * v[1] + B.z[2] * v[2]];
  const o = w(off);
  const pos = [focus[0] + o[0] * dist, focus[1] + o[1] * dist, focus[2] + o[2] * dist];
  const look = channel3(keys, 'look', t, [0, 0, 0]);
  const lw = w(look);
  const target = [focus[0] + lw[0] * dist, focus[1] + lw[1] * dist, focus[2] + lw[2] * dist];
  const dir = norm([target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]]);
  const up = seg.up ? seg.up(t, U, pos) : B.y;
  let q = qlook(dir, up);
  const roll = channel(keys, 'roll', t, 0);
  if (roll) q = qmul(q, qaxis([0, 0, 1], roll));
  const fov = channel(keys, 'fov', t, 50);
  return { frame: F, pos, q, fov, dist: 10 ** logD, focus };
}

export function blendPoses(a, b, w) {
  const deep = a.frame.depth >= b.frame.depth ? a.frame : b.frame;
  const pa = convertPoint(a.pos, a.frame, deep), pb = convertPoint(b.pos, b.frame, deep);
  const qa = convertQuat(a.q, a.frame, deep), qb = convertQuat(b.q, b.frame, deep);
  return {
    frame: deep,
    pos: [pa[0] + (pb[0] - pa[0]) * w, pa[1] + (pb[1] - pa[1]) * w, pa[2] + (pb[2] - pa[2]) * w],
    q: qslerp(qa, qb, w),
    fov: a.fov + (b.fov - a.fov) * w,
    dist: Math.exp(Math.log(a.dist) + (Math.log(b.dist) - Math.log(a.dist)) * w),
  };
}

export class Rig {
  constructor(segments) {
    this.segments = segments;
  }

  get duration() { return Math.max(...this.segments.map((s) => s.t1)); }

  pose(t, U) {
    const segs = this.segments;
    let i = segs.findIndex((s) => t >= s.t0 && t <= s.t1);
    if (i < 0) i = t < segs[0].t0 ? 0 : segs.length - 1;
    // Use the latest segment that has started (later segments take over during their blend-in).
    for (let k = segs.length - 1; k >= 0; k--) { if (t >= segs[k].t0) { i = k; break; } }
    const s = segs[i];
    const p = evalSegment(s, Math.min(Math.max(t, s.t0), s.t1), U);
    if (i > 0 && s.blendIn > 0 && t < s.t0 + s.blendIn) {
      const prev = segs[i - 1];
      const pp = evalSegment(prev, Math.min(t, prev.t1), U);
      return blendPoses(pp, p, smootherstep((t - s.t0) / s.blendIn));
    }
    return p;
  }
}

// Up vector for planet-surface segments: local radial direction (planet frame).
export function radialUp(t, U, pos) { return norm(pos); }

export function orthoBasisFromUp(up, hint = [0, 0, 1]) {
  const y = norm(up);
  let x = cross(hint, y);
  if (Math.hypot(...x) < 1e-6) x = cross([1, 0, 0], y);
  x = norm(x);
  const z = cross(x, y);
  return { x, y, z };
}

export { qrot };
