// Town layout for Veyra — pure, deterministic (no DOM/three.js). Shared by the terrain (plateau and
// road carving), the physics colliders and the renderer.
//
// Coordinates: local ENU metres at the town centre (x = east, y = north, z = up above the plateau).
import { rng } from '../core/noise.js';

export const TOWN_SITE = { lat: 0.3105, lon: -0.6950, plateau: 162, r1: 520, r2: 1150 };

function polylineLength(p) { let L = 0; for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return L; }

export function buildTownLayout(seed = 7) {
  const r = rng(seed);
  const roads = [];
  // Main street: gentle S-curve east-west.
  const main = [];
  for (let x = -430; x <= 430; x += 10) main.push([x, 16 * Math.sin(x / 240)]);
  roads.push({ id: 'main', pts: main, width: 15, kind: 'main' });
  const mainY = (x) => 16 * Math.sin(x / 240);
  // Back streets.
  for (const yb of [-118, 116]) {
    const p = [];
    for (let x = -360; x <= 360; x += 10) p.push([x, yb + 0.6 * mainY(x)]);
    roads.push({ id: `back${yb}`, pts: p, width: 9, kind: 'street' });
  }
  // Cross streets.
  const crossX = [-318, -205, -92, 22, 138, 250, 352];
  for (const cx of crossX) {
    const p = [];
    for (let y = -190; y <= 190; y += 10) p.push([cx + 4 * Math.sin(y / 70 + cx), y]);
    roads.push({ id: `cross${cx}`, pts: p, width: 9, kind: 'street' });
  }
  // Road out of town to the east: a curving random walk (the drive shot's route).
  const out = [[430, mainY(430)]];
  let heading = 0.08, x = 430, y = mainY(430);
  for (let i = 0; i < 360; i++) {
    heading += (r() - 0.5) * 0.06 + 0.002 * Math.sin(i / 9);
    heading = Math.max(-0.5, Math.min(0.6, heading));
    x += 10 * Math.cos(heading); y += 10 * Math.sin(heading);
    out.push([x, y]);
  }
  roads.push({ id: 'east-road', pts: out, width: 10, kind: 'highway' });

  // Buildings: lots along both sides of every in-town road, avoiding road corridors.
  const buildings = [];
  const roadDist = (px, py, skip) => {
    let best = 1e9;
    for (const rd of roads) {
      if (rd.kind === 'highway' || rd === skip) continue;
      best = Math.min(best, distToPolyline(px, py, rd.pts) - rd.width / 2);
    }
    return best;
  };
  const center = (px, py) => Math.hypot(px, py);
  for (const rd of roads) {
    if (rd.kind === 'highway') continue;
    const L = polylineLength(rd.pts);
    for (const side of [-1, 1]) {
      let s = 6 + r() * 6;
      while (s < L - 8) {
        const w = 9 + r() * 15;
        const depth = 12 + r() * 18;
        const [px, py, tx, ty] = pointAt(rd.pts, s + w / 2);
        const nx = -ty * side, ny = tx * side;
        const setback = rd.width / 2 + 3.2 + r() * 1.5;
        const cx = px + nx * (setback + depth / 2), cy = py + ny * (setback + depth / 2);
        const dc = center(cx, cy);
        if (dc < TOWN_SITE.r1 - 40) {
          // Reject if footprint corners intrude on any road corridor or overlap existing buildings.
          const ang = Math.atan2(ty, tx);
          const hx = w / 2 - 0.6, hy = depth / 2;
          const corners = obbCorners(cx, cy, hx, hy, ang);
          const clear = corners.every(([qx, qy]) => roadDist(qx, qy) > 1.2) && roadDist(cx, cy) > 2;
          const overlap = buildings.some((b) => obbOverlap(b, { cx, cy, hx, hy, ang }, 1.0));
          if (clear && !overlap) {
            const centrality = Math.max(0, 1 - dc / 420);
            const floors = Math.max(1, Math.round(1 + r() * 2 + centrality * centrality * (4 + r() * 9)));
            const tower = r() < 0.05 + 0.12 * centrality;
            const height = floors * (3.4 + r() * 0.6) + (tower ? 8 + r() * 25 : 0);
            buildings.push({ id: buildings.length, cx, cy, hx, hy, ang, height, floors, tower,
              style: Math.floor(r() * 6), roof: Math.floor(r() * 4), sign: r() < 0.45, hue: r(), seed: Math.floor(r() * 1e9) });
          }
        }
        s += w + 1.5 + r() * 4;
      }
    }
  }
  return { site: TOWN_SITE, roads, buildings };
}

export function pointAt(pts, s) {
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
    const L = Math.hypot(dx, dy);
    if (s <= L || i === pts.length - 1) {
      const t = Math.min(1, Math.max(0, s / L));
      return [pts[i - 1][0] + dx * t, pts[i - 1][1] + dy * t, dx / L, dy / L];
    }
    s -= L;
  }
  return [pts[0][0], pts[0][1], 1, 0];
}

export function distToPolyline(px, py, pts) {
  let best = 1e18;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], bx = pts[i][0], by = pts[i][1];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    const qx = ax + dx * t - px, qy = ay + dy * t - py;
    const d = qx * qx + qy * qy;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

// Distance to polyline plus the arc-length parameter of the closest point.
export function closestOnPolyline(px, py, pts) {
  let best = 1e18, bestS = 0, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], bx = pts[i][0], by = pts[i][1];
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
    const qx = ax + dx * t - px, qy = ay + dy * t - py;
    const d = qx * qx + qy * qy;
    if (d < best) { best = d; bestS = acc + t * L; }
    acc += L;
  }
  return { d: Math.sqrt(best), s: bestS };
}

export function obbCorners(cx, cy, hx, hy, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + c * a * hx - s * b * hy, cy + s * a * hx + c * b * hy]);
}

function obbOverlap(a, b, margin) {
  // Separating axis test for two rectangles (2D).
  const axes = [a.ang, a.ang + Math.PI / 2, b.ang, b.ang + Math.PI / 2];
  const ca = obbCorners(a.cx, a.cy, a.hx + margin, a.hy + margin, a.ang);
  const cb = obbCorners(b.cx, b.cy, b.hx + margin, b.hy + margin, b.ang);
  for (const t of axes) {
    const ux = Math.cos(t), uy = Math.sin(t);
    const pa = ca.map(([x, y]) => x * ux + y * uy), pb = cb.map(([x, y]) => x * ux + y * uy);
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
  }
  return true;
}

// Spatial hash of building footprints for fast collision queries.
export class BuildingGrid {
  constructor(buildings, cell = 40) {
    this.cell = cell;
    this.map = new Map();
    this.buildings = buildings;
    for (const b of buildings) {
      const rad = Math.hypot(b.hx, b.hy);
      for (let gx = Math.floor((b.cx - rad) / cell); gx <= Math.floor((b.cx + rad) / cell); gx++) {
        for (let gy = Math.floor((b.cy - rad) / cell); gy <= Math.floor((b.cy + rad) / cell); gy++) {
          const k = `${gx},${gy}`;
          if (!this.map.has(k)) this.map.set(k, []);
          this.map.get(k).push(b);
        }
      }
    }
  }

  near(x, y) { return this.map.get(`${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`) || []; }

  // Push a circle (x, y, radius) out of building footprints. Returns corrected position or null.
  resolveCircle(x, y, radius, z = 0) {
    let hit = false;
    for (const b of this.near(x, y)) {
      if (z > b.height + 0.05) continue;
      const c = Math.cos(b.ang), s = Math.sin(b.ang);
      const lx = c * (x - b.cx) + s * (y - b.cy), ly = -s * (x - b.cx) + c * (y - b.cy);
      const qx = Math.max(-b.hx, Math.min(b.hx, lx)), qy = Math.max(-b.hy, Math.min(b.hy, ly));
      let dx = lx - qx, dy = ly - qy;
      let d = Math.hypot(dx, dy);
      if (d >= radius) continue;
      hit = true;
      let nlx, nly;
      if (d > 1e-9) { nlx = qx + dx / d * radius; nly = qy + dy / d * radius; } else {
        // Centre inside the box: exit through the nearest face.
        const ex = b.hx - Math.abs(lx), ey = b.hy - Math.abs(ly);
        if (ex < ey) { nlx = Math.sign(lx || 1) * (b.hx + radius); nly = ly; } else { nlx = lx; nly = Math.sign(ly || 1) * (b.hy + radius); }
      }
      x = b.cx + c * nlx - s * nly;
      y = b.cy + s * nlx + c * nly;
    }
    return hit ? [x, y] : null;
  }

  // Signed penetration test for invariants: is point (x, y) strictly inside any footprint by > tol?
  inside(x, y, z = 0, tol = 0) {
    for (const b of this.near(x, y)) {
      if (z > b.height) continue;
      const c = Math.cos(b.ang), s = Math.sin(b.ang);
      const lx = c * (x - b.cx) + s * (y - b.cy), ly = -s * (x - b.cx) + c * (y - b.cy);
      if (Math.abs(lx) < b.hx - tol && Math.abs(ly) < b.hy - tol) return b;
    }
    return null;
  }
}
