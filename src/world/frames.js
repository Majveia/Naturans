// Hierarchical reference frames (pure, float64).
//   cosmos (Mpc, comoving at a=1)  ⊃  galaxy G* (pc)  ⊃  system S* (m)  ⊃  planet Veyra (m, rotating body frame)
// Each frame has a pose in its parent: origin (parent units) and rotation q (frame axes → parent axes).
export const MPC = 3.0856775814913673e22;
export const PC = 3.0856775814913673e16;
export const KPC = 1e3 * PC;
export const AU_M = 1.495978707e11;
export const LY = 9.4607304725808e15;

export function qmul(a, b, out = [0, 0, 0, 1]) {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}
export function qconj(q) { return [-q[0], -q[1], -q[2], q[3]]; }
export function qrot(q, v, out = [0, 0, 0]) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  out[0] = ix * w - iw * x - iy * z + iz * y;
  out[1] = iy * w - iw * y - iz * x + ix * z;
  out[2] = iz * w - iw * z - ix * y + iy * x;
  return out;
}
export function qaxis(axis, angle) {
  const l = Math.hypot(...axis), s = Math.sin(angle / 2) / l;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}
export function qnormalize(q) { const l = Math.hypot(...q); return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]; }
export function qslerp(a, b, t) {
  let [bx, by, bz, bw] = b;
  let c = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (c < 0) { c = -c; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (c > 0.99995) return qnormalize([a[0] + (bx - a[0]) * t, a[1] + (by - a[1]) * t, a[2] + (bz - a[2]) * t, a[3] + (bw - a[3]) * t]);
  const th = Math.acos(c), s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}
// Rotation whose columns are the given orthonormal axes (x, y, z) → quaternion.
export function qfromBasis(x, y, z) {
  const m00 = x[0], m10 = x[1], m20 = x[2], m01 = y[0], m11 = y[1], m21 = y[2], m02 = z[0], m12 = z[1], m22 = z[2];
  const tr = m00 + m11 + m22;
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]; } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  return qnormalize(q);
}
// Camera orientation looking from eye along dir with an approximate up (camera looks down -Z, +Y up).
export function qlook(dir, up) {
  const f = norm(dir);
  let r = cross(f, up);
  if (Math.hypot(...r) < 1e-9) r = cross(f, Math.abs(f[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  r = norm(r);
  const u = cross(r, f);
  return qfromBasis(r, u, [-f[0], -f[1], -f[2]]);
}
export function norm(v) { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; }
export function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
export function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
export function lerp3(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }

export class Frame {
  constructor(name, unit, parent = null) {
    this.name = name;
    this.unit = unit;           // metres per unit
    this.parent = parent;
    this.origin = [0, 0, 0];    // in parent units
    this.q = [0, 0, 0, 1];      // frame axes → parent axes
    this.depth = parent ? parent.depth + 1 : 0;
  }
  setPose(origin, q) { this.origin = origin.slice(); this.q = q.slice(); }
  ratio() { return this.unit / this.parent.unit; }
  pointToParent(p) { const r = qrot(this.q, p); const k = this.ratio(); return [this.origin[0] + r[0] * k, this.origin[1] + r[1] * k, this.origin[2] + r[2] * k]; }
  pointFromParent(p) { const k = 1 / this.ratio(); return qrot(qconj(this.q), [(p[0] - this.origin[0]) * k, (p[1] - this.origin[1]) * k, (p[2] - this.origin[2]) * k]); }
  quatToParent(q) { return qmul(this.q, q); }
  quatFromParent(q) { return qmul(qconj(this.q), q); }
}

function pathToRoot(f) { const p = []; while (f) { p.push(f); f = f.parent; } return p; }

export function convertPoint(p, from, to) {
  if (from === to) return p.slice();
  const up = pathToRoot(from), down = pathToRoot(to);
  const common = up.find((f) => down.includes(f));
  let x = p.slice(), f = from;
  while (f !== common) { x = f.pointToParent(x); f = f.parent; }
  const chain = down.slice(0, down.indexOf(common)).reverse();
  for (const g of chain) x = g.pointFromParent(x);
  return x;
}

export function convertQuat(q, from, to) {
  if (from === to) return q.slice();
  const up = pathToRoot(from), down = pathToRoot(to);
  const common = up.find((f) => down.includes(f));
  let x = q.slice(), f = from;
  while (f !== common) { x = f.quatToParent(x); f = f.parent; }
  const chain = down.slice(0, down.indexOf(common)).reverse();
  for (const g of chain) x = g.quatFromParent(x);
  return x;
}

export function convertDir(d, from, to) {
  const q = convertQuat([0, 0, 0, 1], from, to);
  return qrot(q, d);
}

// Distance in metres between a point given in frame A and the origin of frame B.
export function metresBetween(p, from, to) {
  const x = convertPoint(p, from, to);
  return Math.hypot(...x) * to.unit;
}
