// Raycast-suspension rover — pure module (float64, planet body frame, no DOM/three.js).
// Rigid-body chassis (6 DOF) + 4 spring/damper wheels with a combined-slip tyre model, AWD with a
// power-limited torque curve, weight transfer emerging from the suspension, chassis/terrain contact and
// building walls. Sub-stepped at 240 Hz by step().
import { enuBasis } from '../planet/terrain.js';

export const ROVER = {
  mass: 1650,
  half: [1.0, 0.42, 2.15],              // chassis box half extents (body X right, Y up, Z forward)
  boxOffsetY: 0.18,                      // chassis box centre above the CoM
  wheels: [[-0.94, -0.30, 1.42], [0.94, -0.30, 1.42], [-0.94, -0.30, -1.38], [0.94, -0.30, -1.38]],
  wheelRadius: 0.43,
  rest: 0.46, travel: 0.32,
  k: 46000, cBump: 4300, cRebound: 5600,
  mu: 1.05,
  maxTorque: 2600,                       // per-axle-shared total N·m at the wheels, low speed
  power: 165e3,                          // W
  brake: 13000,                          // N total
  maxSteer: 0.6, steerSpeedFalloff: 22,  // rad, m/s
  cdA: 0.95, rho: 1.12, crr: 0.018,
  gm: 6.6743e-11 * 0.5 * 5.9722e24,
  substep: 1 / 240,
};

const I0 = (() => {
  const m = ROVER.mass, [hx, hy, hz] = ROVER.half;
  const w = 2 * hx, h = 2 * hy + 0.3, l = 2 * hz;
  return [m / 12 * (h * h + l * l), m / 12 * (w * w + l * l), m / 12 * (w * w + h * h)];
})();

// Quaternion helpers ([x, y, z, w]).
function qrot(q, v, out = [0, 0, 0]) {
  const [x, y, z, w] = q;
  const ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
  out[0] = ix * w + iw * -x + iy * -z - iz * -y;
  out[1] = iy * w + iw * -y + iz * -x - ix * -z;
  out[2] = iz * w + iw * -z + ix * -y - iy * -x;
  return out;
}
function qconjrot(q, v, out) { return qrot([-q[0], -q[1], -q[2], q[3]], v, out); }
function qnorm(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]); q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

// Rotation (quaternion) that maps body axes (X right, Y up, Z fwd) to the given world axes.
export function quatFromAxes(right, up, fwd) {
  const m00 = right[0], m10 = right[1], m20 = right[2];
  const m01 = up[0], m11 = up[1], m21 = up[2];
  const m02 = fwd[0], m12 = fwd[1], m22 = fwd[2];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s; } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2; w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2; w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2; w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const q = [x, y, z, w]; qnorm(q); return q;
}

function tyre(s, B, C) { return Math.sin(C * Math.atan(B * s)); }

export class Vehicle {
  constructor(terrain, buildingGrid, pos, heading = 0) {
    this.T = terrain;
    this.grid = buildingGrid;
    this.p = pos.slice();
    this.v = [0, 0, 0];
    this.w = [0, 0, 0];
    const u = this.up();
    const B = enuBasis(u);
    const c = Math.cos(heading), s = Math.sin(heading);
    const fwd = [B.n[0] * c + B.e[0] * s, B.n[1] * c + B.e[1] * s, B.n[2] * c + B.e[2] * s];
    const right = cross(fwd, u);
    this.q = quatFromAxes(right, u, fwd);
    this.wheels = ROVER.wheels.map(() => ({ compression: 0, contact: false, spin: 0, angle: 0, load: 0, slip: 0 }));
    this.steer = 0;
    this.speed = 0;
    this.acc = 0;
    this.placeOnGround();
  }

  up() { const r = Math.hypot(...this.p); return [this.p[0] / r, this.p[1] / r, this.p[2] / r]; }

  groundInfo(pt) {
    const T = this.T;
    const r = Math.hypot(pt[0], pt[1], pt[2]);
    const u = [pt[0] / r, pt[1] / r, pt[2] / r];
    const h = T.groundHeight(u[0], u[1], u[2]);
    return { clearance: r - (T.R + h), u, h };
  }

  groundNormal(u) {
    const B = enuBasis(u), e = 0.5 / this.T.R, T = this.T;
    const hh = (a, b) => {
      const d = [u[0] + B.e[0] * a + B.n[0] * b, u[1] + B.e[1] * a + B.n[1] * b, u[2] + B.e[2] * a + B.n[2] * b];
      const l = Math.hypot(...d);
      return T.groundHeight(d[0] / l, d[1] / l, d[2] / l);
    };
    const gx = (hh(e, 0) - hh(-e, 0)) / 1.0, gy = (hh(0, e) - hh(0, -e)) / 1.0;
    const n = [u[0] - B.e[0] * gx - B.n[0] * gy, u[1] - B.e[1] * gx - B.n[1] * gy, u[2] - B.e[2] * gx - B.n[2] * gy];
    const l = Math.hypot(...n);
    return [n[0] / l, n[1] / l, n[2] / l];
  }

  // Chassis sample points (body frame): 8 box corners + 4 bottom edge midpoints.
  static samples() {
    const [hx, hy, hz] = ROVER.half, oy = ROVER.boxOffsetY;
    const pts = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) pts.push([sx * hx, oy + sy * hy, sz * hz]);
    pts.push([0, oy - hy, hz], [0, oy - hy, -hz], [hx, oy - hy, 0], [-hx, oy - hy, 0]);
    return pts;
  }

  placeOnGround() {
    // Lift the body until every wheel ray reaches the ground at mid-travel and no chassis point is buried.
    const u = this.up();
    const g = this.groundInfo(this.p);
    const target = ROVER.rest + ROVER.wheelRadius - 0.12 + 0.3;
    const lift = target - g.clearance;
    for (let k = 0; k < 3; k++) this.p[k] += u[k] * lift;
    this.resolveGround(1.0);
  }

  step(dt, input) {
    const n = Math.max(1, Math.round(dt / ROVER.substep));
    const h = dt / n;
    for (let i = 0; i < n; i++) this.substep(h, input);
  }

  substep(dt, input) {
    const m = ROVER.mass;
    const F = [0, 0, 0], Tq = [0, 0, 0];
    const up = this.up();
    const r = Math.hypot(...this.p);
    const gacc = ROVER.gm / (r * r);
    for (let k = 0; k < 3; k++) F[k] -= up[k] * gacc * m;

    const bodyUp = qrot(this.q, [0, 1, 0]);
    const bodyFwd = qrot(this.q, [0, 0, 1]);
    const bodyRight = qrot(this.q, [1, 0, 0]);
    const vLong = dot(this.v, bodyFwd);
    this.speed = vLong;
    // Steering with speed-dependent limit, rate-limited.
    const steerTarget = (input.steer || 0) * ROVER.maxSteer / (1 + Math.abs(vLong) / ROVER.steerSpeedFalloff);
    this.steer += Math.max(-2.5 * dt, Math.min(2.5 * dt, steerTarget - this.steer));
    const throttle = input.throttle || 0, brake = input.brake || 0;
    // Drive force (AWD, power-limited).
    const wantDir = throttle >= 0 ? 1 : -1;
    let driveTotal = 0;
    if (Math.abs(throttle) > 0.01) {
      const vAbs = Math.max(1.5, Math.abs(vLong));
      const fMaxTorque = ROVER.maxTorque * 4 / ROVER.wheelRadius * 0.25;
      const fPower = ROVER.power / vAbs;
      driveTotal = wantDir * Math.abs(throttle) * Math.min(fMaxTorque, fPower);
      if (throttle < 0 && vLong > 1.0) driveTotal = 0; // reverse only when (nearly) stopped
    }
    const braking = brake > 0.01 || (throttle < 0 && vLong > 1.0) ? Math.max(brake, throttle < 0 ? -throttle : 0) : 0;

    for (let i = 0; i < 4; i++) {
      const W = this.wheels[i];
      const mount = ROVER.wheels[i];
      const mw = qrot(this.q, mount);
      const mp = [this.p[0] + mw[0], this.p[1] + mw[1], this.p[2] + mw[2]];
      const d = [-bodyUp[0], -bodyUp[1], -bodyUp[2]];
      const maxLen = ROVER.rest + ROVER.wheelRadius;
      // Ray vs terrain along d: iterate on the radial clearance.
      let t = 0, f0 = this.groundInfo(mp).clearance;
      const cosT = Math.max(0.2, -dot(d, up));
      t = f0 / cosT;
      for (let it = 0; it < 3; it++) {
        const q = [mp[0] + d[0] * t, mp[1] + d[1] * t, mp[2] + d[2] * t];
        const c = this.groundInfo(q).clearance;
        t += c / cosT;
      }
      if (t < maxLen && t > -0.5) {
        const comp = Math.min(ROVER.travel + 0.2, maxLen - t);
        const contact = [mp[0] + d[0] * t, mp[1] + d[1] * t, mp[2] + d[2] * t];
        const rel = [contact[0] - this.p[0], contact[1] - this.p[1], contact[2] - this.p[2]];
        const vc = [this.v[0] + this.w[1] * rel[2] - this.w[2] * rel[1], this.v[1] + this.w[2] * rel[0] - this.w[0] * rel[2], this.v[2] + this.w[0] * rel[1] - this.w[1] * rel[0]];
        const compVel = -dot(vc, d) * -1; // positive when compressing
        const vComp = -dot(vc, bodyUp) * -1;
        void compVel;
        const damp = vComp < 0 ? ROVER.cBump : ROVER.cRebound;
        let Fs = ROVER.k * comp - damp * vComp;
        // Bump stop beyond travel.
        if (comp > ROVER.travel) Fs += 400000 * (comp - ROVER.travel);
        Fs = Math.max(0, Fs);
        W.compression = comp; W.contact = true; W.load = Fs;
        const nrm = this.groundNormal(this.groundInfo(contact).u);
        // Wheel axes on the ground plane.
        const steerA = i < 2 ? this.steer : 0;
        const cs = Math.cos(steerA), sn = Math.sin(steerA);
        let wf = [bodyFwd[0] * cs + bodyRight[0] * sn, bodyFwd[1] * cs + bodyRight[1] * sn, bodyFwd[2] * cs + bodyRight[2] * sn];
        const dn = dot(wf, nrm);
        wf = [wf[0] - nrm[0] * dn, wf[1] - nrm[1] * dn, wf[2] - nrm[2] * dn];
        const wl = Math.hypot(...wf); wf = [wf[0] / wl, wf[1] / wl, wf[2] / wl];
        const wr = cross(wf, nrm);
        const vl = dot(vc, wf), vt = dot(vc, wr);
        const Fz = Fs;
        const fMax = ROVER.mu * Fz;
        // Longitudinal: drive / brake / rolling resistance (traction-limited).
        let Fx = driveTotal * 0.25;
        if (braking > 0) {
          const stop = -vl * m * 0.25 / dt; // force that would stop this quarter this substep
          const fb = ROVER.brake * 0.25 * braking;
          Fx += Math.max(-fb, Math.min(fb, stop));
        }
        Fx -= ROVER.crr * Fz * Math.tanh(vl * 2);
        // Lateral: slip-angle tyre curve at speed, viscous at low speed (no jitter at rest).
        const alpha = Math.atan2(vt, Math.abs(vl) + 0.8);
        const Fy = -fMax * tyre(alpha, 9.5, 1.85) * Math.min(1, (Math.abs(vt) + Math.abs(vl)) * 2 + 0.05);
        // Friction circle.
        let fx = Fx, fy = Fy;
        const mag = Math.hypot(fx, fy);
        if (mag > fMax && mag > 0) { fx *= fMax / mag; fy *= fMax / mag; W.slip = 1; } else W.slip = mag / Math.max(1, fMax);
        const Fw = [bodyUp[0] * Fs + wf[0] * fx + wr[0] * fy, bodyUp[1] * Fs + wf[1] * fx + wr[1] * fy, bodyUp[2] * Fs + wf[2] * fx + wr[2] * fy];
        for (let k = 0; k < 3; k++) F[k] += Fw[k];
        const tq = cross(rel, Fw);
        for (let k = 0; k < 3; k++) Tq[k] += tq[k];
        W.spin += (vl / ROVER.wheelRadius) * dt;
        W.angle = steerA;
      } else {
        W.compression = 0; W.contact = false; W.load = 0; W.angle = i < 2 ? this.steer : 0;
        W.spin += (dot(this.v, bodyFwd) / ROVER.wheelRadius) * dt * 0.98;
      }
    }
    // Aero drag.
    const sp = Math.hypot(...this.v);
    for (let k = 0; k < 3; k++) F[k] -= 0.5 * ROVER.rho * ROVER.cdA * sp * this.v[k];

    // Integrate (semi-implicit Euler). Angular dynamics in the body frame with diagonal inertia.
    for (let k = 0; k < 3; k++) this.v[k] += F[k] / m * dt;
    const wb = qconjrot(this.q, this.w, [0, 0, 0]);
    const tb = qconjrot(this.q, Tq, [0, 0, 0]);
    const Iw = [I0[0] * wb[0], I0[1] * wb[1], I0[2] * wb[2]];
    const gyro = cross(wb, Iw);
    for (let k = 0; k < 3; k++) wb[k] += (tb[k] - gyro[k]) / I0[k] * dt;
    // Mild angular damping (air + chassis compliance).
    for (let k = 0; k < 3; k++) wb[k] *= 1 - 0.15 * dt;
    qrot(this.q, wb, this.w);
    for (let k = 0; k < 3; k++) this.p[k] += this.v[k] * dt;
    const [wx, wy, wz] = this.w;
    const [qx, qy, qz, qw] = this.q;
    this.q[0] += 0.5 * dt * (wx * qw + wy * qz - wz * qy);
    this.q[1] += 0.5 * dt * (wy * qw + wz * qx - wx * qz);
    this.q[2] += 0.5 * dt * (wz * qw + wx * qy - wy * qx);
    this.q[3] += 0.5 * dt * (-wx * qx - wy * qy - wz * qz);
    qnorm(this.q);

    this.resolveGround(dt);
    this.resolveBuildings();
    this.acc = F;
  }

  // Chassis/terrain contact: penalty-free projection + velocity correction (never below ground).
  resolveGround(dt) {
    let worst = 0, worstPt = null;
    for (const s of Vehicle.samples()) {
      const w = qrot(this.q, s);
      const pt = [this.p[0] + w[0], this.p[1] + w[1], this.p[2] + w[2]];
      const c = this.groundInfo(pt).clearance;
      if (c < worst) { worst = c; worstPt = { pt, w }; }
    }
    // Wheels count as solid too (hub must stay at least the radius above ground).
    for (const mount of ROVER.wheels) {
      const w = qrot(this.q, mount);
      const pt = [this.p[0] + w[0], this.p[1] + w[1], this.p[2] + w[2]];
      const c = this.groundInfo(pt).clearance - 0.05;
      if (c < worst) { worst = c; worstPt = { pt, w }; }
    }
    if (worstPt) {
      const n = this.groundNormal(this.groundInfo(worstPt.pt).u);
      // Push the whole body out along the normal and kill inward velocity at that point.
      for (let k = 0; k < 3; k++) this.p[k] += n[k] * -worst;
      const rel = worstPt.w;
      const vc = [this.v[0] + this.w[1] * rel[2] - this.w[2] * rel[1], this.v[1] + this.w[2] * rel[0] - this.w[0] * rel[2], this.v[2] + this.w[0] * rel[1] - this.w[1] * rel[0]];
      const vn = dot(vc, n);
      if (vn < 0) {
        for (let k = 0; k < 3; k++) this.v[k] -= n[k] * vn * 0.9;
        // Scrub some spin from the impact.
        for (let k = 0; k < 3; k++) this.w[k] *= 0.9;
      }
      // Friction on scraping contact.
      const vt = [vc[0] - n[0] * vn, vc[1] - n[1] * vn, vc[2] - n[2] * vn];
      for (let k = 0; k < 3; k++) this.v[k] -= vt[k] * Math.min(1, 4 * dt);
    }
  }

  resolveBuildings() {
    if (!this.grid) return;
    const [tx, ty] = this.T.planetToTownLocal(this.p);
    if (Math.hypot(tx, ty) > 2000) return;
    for (const s of [...Vehicle.samples().slice(0, 8), [0, 0, 0]]) {
      const w = qrot(this.q, s);
      const pt = [this.p[0] + w[0], this.p[1] + w[1], this.p[2] + w[2]];
      const [px, py, pz] = this.T.planetToTownLocal(pt);
      const res = this.grid.resolveCircle(px, py, 0.05, pz);
      if (!res) continue;
      const q = this.T.townLocalToPlanet(res[0], res[1], pz);
      const d = [q[0] - pt[0], q[1] - pt[1], q[2] - pt[2]];
      const dl = Math.hypot(...d);
      if (dl < 1e-9) continue;
      const n = [d[0] / dl, d[1] / dl, d[2] / dl];
      for (let k = 0; k < 3; k++) this.p[k] += d[k];
      const vn = dot(this.v, n);
      if (vn < 0) { for (let k = 0; k < 3; k++) this.v[k] -= n[k] * vn * 1.3; }
      for (let k = 0; k < 3; k++) this.w[k] *= 0.85;
    }
  }

  axes() {
    return { right: qrot(this.q, [1, 0, 0]), up: qrot(this.q, [0, 1, 0]), fwd: qrot(this.q, [0, 0, 1]) };
  }

  worldPoint(local) { const w = qrot(this.q, local); return [this.p[0] + w[0], this.p[1] + w[1], this.p[2] + w[2]]; }
}
