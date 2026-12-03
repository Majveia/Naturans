// Walking character — pure module (float64, planet body frame, no DOM/three.js).
// Kinematic capsule: radial gravity, ground snapping against the exact rendered terrain triangles,
// slope limits, jumping, and building walls as vertical prisms (town ENU frame).
import { enuBasis } from '../planet/terrain.js';

export const PLAYER = {
  radius: 0.32, height: 1.72, eye: 1.62,
  walk: 1.55, run: 4.8, accelGround: 14, accelAir: 2.2, friction: 10,
  jump: 3.4, maxSlope: 0.72, // cos-free: max |grad h| (≈ 36°) walkable
  gm: 6.6743e-11 * 0.5 * 5.9722e24,
};

export class Player {
  constructor(terrain, buildingGrid, pos) {
    this.T = terrain;
    this.grid = buildingGrid;
    this.p = pos.slice();
    this.v = [0, 0, 0];
    this.yaw = 0;     // heading: 0 = north, +π/2 = east (local tangent frame)
    this.pitch = 0;
    this.onGround = false;
    this.lastGroundClearance = 0;
    this.snapToGround();
  }

  up() { const r = Math.hypot(...this.p); return [this.p[0] / r, this.p[1] / r, this.p[2] / r]; }

  basis() {
    const u = this.up();
    const B = enuBasis(u);
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const f = [B.n[0] * c + B.e[0] * s, B.n[1] * c + B.e[1] * s, B.n[2] * c + B.e[2] * s];
    const rgt = [B.e[0] * c - B.n[0] * s, B.e[1] * c - B.n[1] * s, B.e[2] * c - B.n[2] * s];
    return { up: u, fwd: f, right: rgt, B };
  }

  groundR(u) { return this.T.R + this.T.groundHeight(u[0], u[1], u[2]); }

  snapToGround() {
    const u = this.up();
    const gr = this.groundR(u);
    const r = Math.hypot(...this.p);
    if (r < gr) { for (let k = 0; k < 3; k++) this.p[k] = u[k] * gr; }
  }

  // input: { move: [x (right), y (forward)], run: bool, jump: bool }, look: yaw already applied.
  step(dt, input) {
    const { up, fwd, right } = this.basis();
    const mv = input.move || [0, 0];
    const mag = Math.min(1, Math.hypot(mv[0], mv[1]));
    const speed = (input.run ? PLAYER.run : PLAYER.walk) * mag;
    const nx = mag > 1e-6 ? mv[0] / Math.hypot(mv[0], mv[1]) : 0, ny = mag > 1e-6 ? mv[1] / Math.hypot(mv[0], mv[1]) : 0;
    const want = [0, 1, 2].map((k) => (fwd[k] * ny + right[k] * nx) * speed);
    const vr = this.v[0] * up[0] + this.v[1] * up[1] + this.v[2] * up[2];
    const vh = [this.v[0] - up[0] * vr, this.v[1] - up[1] * vr, this.v[2] - up[2] * vr];
    const acc = this.onGround ? PLAYER.accelGround : PLAYER.accelAir;
    const dv = [want[0] - vh[0], want[1] - vh[1], want[2] - vh[2]];
    const dl = Math.hypot(...dv), maxDv = acc * dt;
    const s = dl > maxDv ? maxDv / dl : 1;
    for (let k = 0; k < 3; k++) vh[k] += dv[k] * s;
    let vUp = vr;
    const r = Math.hypot(...this.p);
    vUp -= (PLAYER.gm / (r * r)) * dt;
    if (input.jump && this.onGround) { vUp = PLAYER.jump; this.onGround = false; }
    for (let k = 0; k < 3; k++) this.v[k] = vh[k] + up[k] * vUp;

    // Integrate.
    const prev = this.p.slice();
    for (let k = 0; k < 3; k++) this.p[k] += this.v[k] * dt;

    // Walls (town prisms) in local ENU.
    if (this.grid) {
      const [tx, ty, tz] = this.T.planetToTownLocal(this.p);
      if (Math.hypot(tx, ty) < 2000) {
        const res = this.grid.resolveCircle(tx, ty, PLAYER.radius, tz);
        if (res) {
          const rr = Math.hypot(...this.p);
          const q = this.T.townLocalToPlanet(res[0], res[1], tz);
          const qr = Math.hypot(...q);
          for (let k = 0; k < 3; k++) this.p[k] = q[k] / qr * rr;
          // Remove velocity into the wall: project horizontal velocity onto the displacement-free direction.
          const d = [this.p[0] - prev[0], this.p[1] - prev[1], this.p[2] - prev[2]];
          const dl2 = Math.hypot(...d);
          if (dl2 > 1e-9) {
            const vlen = Math.hypot(...this.v);
            const vdotd = (this.v[0] * d[0] + this.v[1] * d[1] + this.v[2] * d[2]) / dl2;
            const keep = Math.max(0, Math.min(vlen, vdotd));
            for (let k = 0; k < 3; k++) this.v[k] = d[k] / dl2 * keep;
          }
        }
      }
    }

    // Ground.
    const u2 = this.up();
    const gr = this.groundR(u2);
    const r2 = Math.hypot(...this.p);
    const snapDist = this.onGround ? 0.35 : 0.0; // stick to ground over small bumps/steps when walking
    if (r2 <= gr + 1e-4 || (this.onGround && r2 - gr < snapDist && vUp <= 0.01)) {
      for (let k = 0; k < 3; k++) this.p[k] = u2[k] * gr;
      const vr2 = this.v[0] * u2[0] + this.v[1] * u2[1] + this.v[2] * u2[2];
      if (vr2 < 0) for (let k = 0; k < 3; k++) this.v[k] -= u2[k] * vr2;
      this.onGround = true;
      // Too steep: slide back along the slope instead of climbing.
      const slope = this.slopeAt(u2);
      if (slope > PLAYER.maxSlope) {
        const g = this.downhill(u2);
        for (let k = 0; k < 3; k++) this.v[k] += g[k] * 6 * dt;
      }
    } else {
      this.onGround = false;
    }
    this.lastGroundClearance = Math.hypot(...this.p) - this.groundR(this.up());
  }

  slopeAt(u) {
    const B = enuBasis(u), e = 0.6 / this.T.R, T = this.T;
    const h = (a, b) => {
      const d = [u[0] + B.e[0] * a + B.n[0] * b, u[1] + B.e[1] * a + B.n[1] * b, u[2] + B.e[2] * a + B.n[2] * b];
      const l = Math.hypot(...d);
      return T.groundHeight(d[0] / l, d[1] / l, d[2] / l);
    };
    const gx = (h(e, 0) - h(-e, 0)) / 1.2, gy = (h(0, e) - h(0, -e)) / 1.2;
    return Math.hypot(gx, gy);
  }

  downhill(u) {
    const B = enuBasis(u), e = 0.6 / this.T.R, T = this.T;
    const h = (a, b) => {
      const d = [u[0] + B.e[0] * a + B.n[0] * b, u[1] + B.e[1] * a + B.n[1] * b, u[2] + B.e[2] * a + B.n[2] * b];
      const l = Math.hypot(...d);
      return T.groundHeight(d[0] / l, d[1] / l, d[2] / l);
    };
    const gx = (h(e, 0) - h(-e, 0)) / 1.2, gy = (h(0, e) - h(0, -e)) / 1.2;
    const l = Math.hypot(gx, gy) || 1;
    return [0, 1, 2].map((k) => -(B.e[k] * gx + B.n[k] * gy) / l);
  }

  eyePosition(out = [0, 0, 0]) {
    const u = this.up();
    for (let k = 0; k < 3; k++) out[k] = this.p[k] + u[k] * PLAYER.eye;
    return out;
  }
}
