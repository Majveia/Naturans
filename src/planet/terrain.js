// Planet terrain for Veyra — pure module (no DOM/three.js), float64 throughout.
//
// The surface is a cube-sphere: 6 faces, each a quadtree of 32×32-quad chunks down to LEVELS levels.
// Every level samples the SAME finest-grid vertex heights (a level-L vertex is a finest-grid vertex),
// so parent and child agree exactly at shared vertices (no cracks, CDLOD morphing is exact), and the
// physics collides against exactly the triangles the GPU draws at the finest level:
// quads split along the (i,j)→(i+1,j+1) diagonal, heights linear in grid space.
import { Noise3 } from '../core/noise.js';
import { buildTownLayout, TOWN_SITE } from '../surface/town-layout.js';

export const CHUNK = 32;
export const LEVELS = 18;
export const NF = CHUNK * 2 ** LEVELS; // finest-grid cells per face edge (~0.97 m spacing on Veyra)

// Face bases (N, U, V) with U × V = N.
export const FACES = [
  { n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1] },
  { n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
];

const QP = Math.PI / 4;

// Face coordinates u, v ∈ [-1, 1] (tan-warped for near-uniform cells) → unit direction.
export function faceDir(face, u, v, out = [0, 0, 0]) {
  const F = FACES[face];
  const tu = Math.tan(u * QP), tv = Math.tan(v * QP);
  const x = F.n[0] + F.u[0] * tu + F.v[0] * tv;
  const y = F.n[1] + F.u[1] * tu + F.v[1] * tv;
  const z = F.n[2] + F.u[2] * tu + F.v[2] * tv;
  const l = 1 / Math.sqrt(x * x + y * y + z * z);
  out[0] = x * l; out[1] = y * l; out[2] = z * l;
  return out;
}

export function dirToFace(x, y, z) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face;
  if (ax >= ay && ax >= az) face = x > 0 ? 0 : 1;
  else if (ay >= az) face = y > 0 ? 2 : 3;
  else face = z > 0 ? 4 : 5;
  const F = FACES[face];
  const dn = x * F.n[0] + y * F.n[1] + z * F.n[2];
  const tu = (x * F.u[0] + y * F.u[1] + z * F.u[2]) / dn;
  const tv = (x * F.v[0] + y * F.v[1] + z * F.v[2]) / dn;
  return { face, u: Math.atan(tu) / QP, v: Math.atan(tv) / QP };
}

export function latLonToDir(lat, lon) {
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
}

// East/North/Up basis at a direction on the sphere (planet body frame, +Z = spin axis).
export function enuBasis(n) {
  let ex = -n[1], ey = n[0], ez = 0;
  const l = Math.hypot(ex, ey) || 1;
  ex /= l; ey /= l;
  const nx = n[1] * ez - n[2] * ey, ny = n[2] * ex - n[0] * ez, nz = n[0] * ey - n[1] * ex;
  return { e: [ex, ey, ez], n: [nx, ny, nz], u: [n[0], n[1], n[2]] };
}

function smoothstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

export class Terrain {
  constructor({ seed = 1977, radius = 5.2e6, seaLevel = 0, cacheSize = 400000 } = {}) {
    this.seed = seed;
    this.R = radius;
    this.seaLevel = seaLevel;
    this.noise = new Noise3(seed);
    this.noise2 = new Noise3(seed * 7 + 3);
    this.cache = new Map();
    this.cacheSize = cacheSize;
    this.town = buildTownLayout(11);
    const site = TOWN_SITE;
    this.townDir = latLonToDir(site.lat, site.lon);
    this.townBasis = enuBasis(this.townDir);
    this.beltDir = [0, 0, 0];
    this.townCos = Math.cos(12000 / this.R);
    // Backdrop mountain belt direction (25 km NE of town).
    this.beltDir = this.townToDir(26000, 30000);
    // Plateau height = mean natural elevation over the town disk (balanced cut and fill).
    let acc = 0, n = 0;
    for (let ty = -500; ty <= 500; ty += 100) for (let tx = -500; tx <= 500; tx += 100) {
      if (tx * tx + ty * ty > 500 * 500) continue;
      const d = this.townToDir(tx, ty); acc += this.baseHeight(d[0], d[1], d[2]); n++;
    }
    TOWN_SITE.plateau = Math.max(8, Math.round(acc / n));
    this.buildRoadIndex();
    this.buildRoadProfiles();
  }

  // Spatial index of road segments (cell 40 m) with cumulative arc lengths.
  buildRoadIndex() {
    this.roadCell = 40;
    this.roadGrid = new Map();
    for (const rd of this.town.roads) {
      rd.cum = [0];
      for (let i = 1; i < rd.pts.length; i++) rd.cum.push(rd.cum[i - 1] + Math.hypot(rd.pts[i][0] - rd.pts[i - 1][0], rd.pts[i][1] - rd.pts[i - 1][1]));
      const reach = rd.width / 2 + 20;
      for (let i = 1; i < rd.pts.length; i++) {
        const [ax, ay] = rd.pts[i - 1], [bx, by] = rd.pts[i];
        const c = this.roadCell;
        for (let gx = Math.floor((Math.min(ax, bx) - reach) / c); gx <= Math.floor((Math.max(ax, bx) + reach) / c); gx++) {
          for (let gy = Math.floor((Math.min(ay, by) - reach) / c); gy <= Math.floor((Math.max(ay, by) + reach) / c); gy++) {
            const k = gx * 100003 + gy;
            let list = this.roadGrid.get(k);
            if (!list) this.roadGrid.set(k, (list = []));
            list.push(rd, i);
          }
        }
      }
    }
  }

  // Nearest point on each nearby road: [{ rd, d, s }].
  roadQuery(tx, ty) {
    const list = this.roadGrid.get(Math.floor(tx / this.roadCell) * 100003 + Math.floor(ty / this.roadCell));
    const out = [];
    if (!list) return out;
    for (let k = 0; k < list.length; k += 2) {
      const rd = list[k], i = list[k + 1];
      const [ax, ay] = rd.pts[i - 1], [bx, by] = rd.pts[i];
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const t = Math.max(0, Math.min(1, ((tx - ax) * dx + (ty - ay) * dy) / L2));
      const qx = ax + dx * t - tx, qy = ay + dy * t - ty;
      const d = Math.sqrt(qx * qx + qy * qy);
      const prev = out.find((o) => o.rd === rd);
      const s = rd.cum[i - 1] + t * Math.sqrt(L2);
      if (!prev) out.push({ rd, d, s });
      else if (d < prev.d) { prev.d = d; prev.s = s; }
    }
    return out;
  }

  // ---- natural terrain (no town) -------------------------------------------------------------
  baseHeight(x, y, z) {
    const N = this.noise, N2 = this.noise2;
    // Domain warp for organic coastlines.
    const wx = N2.fbm(x * 1.6 + 3.1, y * 1.6 - 1.7, z * 1.6 + 0.4, 3);
    const wy = N2.fbm(x * 1.6 - 5.3, y * 1.6 + 2.2, z * 1.6 + 7.9, 3);
    const wz = N2.fbm(x * 1.6 + 8.8, y * 1.6 + 4.6, z * 1.6 - 2.5, 3);
    const px = x + 0.42 * wx, py = y + 0.42 * wy, pz = z + 0.42 * wz;
    let cont = N.fbm(px * 1.15, py * 1.15, pz * 1.15, 5) * 2.3 + 0.02;
    // The town sits on a low coastal shelf: nudge continentality towards a near-coast value there.
    const td = this.townDir;
    const dot = x * td[0] + y * td[1] + z * td[2];
    const ang = Math.acos(Math.min(1, dot));
    const near = Math.exp(-(ang * ang) / (0.03 * 0.03));
    if (near > 1e-4) {
      // Coast ~4 km south of town, rising inland to the north.
      const B = this.townBasis;
      const ty = this.R * (x * B.n[0] + y * B.n[1] + z * B.n[2]);
      const tx = this.R * (x * B.e[0] + y * B.e[1] + z * B.e[2]);
      const shore = 0.1 + ty / 40000 + 0.05 * Math.sin(tx / 5200) + 0.03 * N2.noise(tx / 3000, ty / 3000, 0.5);
      cont = cont * (1 - near) + shore * near;
    }
    const land = smoothstep(-0.04, 0.06, cont);
    const ocean = -60 - 4200 * smoothstep(0.0, -0.7, cont);
    const lowland = 18 + 700 * smoothstep(0.0, 1.3, cont);
    let h = ocean + (lowland - ocean) * land;
    // Mountain belts: an independent low-frequency mask so ranges form chains, not blanket uplift.
    let belt = smoothstep(0.08, 0.42, N2.fbm(px * 2.3 + 40.1, py * 2.3, pz * 2.3, 3));
    // A range ~25 km north-east of town as a backdrop.
    const bx = x - this.beltDir[0], by = y - this.beltDir[1], bz = z - this.beltDir[2];
    belt = Math.max(belt, Math.exp(-(bx * bx + by * by + bz * bz) / (0.003 * 0.003)));
    belt *= smoothstep(0.02, 0.2, cont);
    const ridge = N.ridged(px * 5.2 + 11.1, py * 5.2, pz * 5.2, 7);
    h += ridge * ridge * 4200 * belt;
    h += N.fbm(x * 46, y * 46, z * 46, 5) * 260 * (0.3 + 0.7 * land) * (0.4 + belt);
    h += N.fbm(x * 820 + 5.5, y * 820, z * 820, 5) * 30 * (0.3 + land);
    h += N.fbm(x * 1.15e4, y * 1.15e4 + 3.3, z * 1.15e4, 4) * 3.6 * (0.25 + land);
    h += N.fbm(x * 2.1e5 + 1.7, y * 2.1e5, z * 2.1e5, 3) * 0.4;
    h += N.noise(x * 2.4e6, y * 2.4e6, z * 2.4e6 + 0.5) * 0.05;
    return h;
  }

  // ---- town carving --------------------------------------------------------------------------
  toTown(x, y, z) {
    const B = this.townBasis, R = this.R;
    return [R * (x * B.e[0] + y * B.e[1] + z * B.e[2]), R * (x * B.n[0] + y * B.n[1] + z * B.n[2])];
  }

  townToDir(tx, ty) {
    // Inverse of toTown (exact on the sphere: tx, ty are R·sin components along e and n).
    const B = this.townBasis, R = this.R;
    const a = tx / R, b = ty / R;
    const c = Math.sqrt(Math.max(0, 1 - a * a - b * b));
    return [B.e[0] * a + B.n[0] * b + B.u[0] * c, B.e[1] * a + B.n[1] * b + B.u[1] * c, B.e[2] * a + B.n[2] * b + B.u[2] * c];
  }

  buildRoadProfiles() {
    const site = TOWN_SITE;
    for (const rd of this.town.roads) {
      if (rd.kind !== 'highway') continue;
      // Natural height along the road, blended with the plateau, smoothed, grade-limited.
      const raw = rd.pts.map(([tx, ty]) => {
        const d = this.townToDir(tx, ty);
        const r = Math.hypot(tx, ty);
        const wp = 1 - smoothstep(site.r1, site.r2, r);
        return wp * site.plateau + (1 - wp) * Math.max(this.baseHeight(d[0], d[1], d[2]), 2.5);
      });
      const sm = raw.map((_, i) => {
        let s = 0, n = 0;
        for (let k = -6; k <= 6; k++) { const j = Math.min(raw.length - 1, Math.max(0, i + k)); s += raw[j]; n++; }
        return s / n;
      });
      for (let i = 1; i < sm.length; i++) sm[i] = Math.max(sm[i - 1] - 0.9, Math.min(sm[i - 1] + 0.9, sm[i]));
      sm[0] = site.plateau;
      rd.profile = sm;
      rd.step = 10;
    }
  }

  townHeight(x, y, z, h) {
    const td = this.townDir;
    if (x * td[0] + y * td[1] + z * td[2] < this.townCos) return h;
    const [tx, ty] = this.toTown(x, y, z);
    const site = TOWN_SITE;
    const r = Math.hypot(tx, ty);
    const roads = this.roadQuery(tx, ty);
    // Plateau.
    const wp = 1 - smoothstep(site.r1, site.r2, r);
    if (wp > 0) {
      let streetW = 0;
      for (const q of roads) {
        if (q.rd.kind === 'highway') continue;
        streetW = Math.max(streetW, 1 - smoothstep(q.rd.width / 2, q.rd.width / 2 + 2.5, q.d));
      }
      const micro = this.noise.fbm(x * 9e4, y * 9e4, z * 9e4, 3) * 0.35 * (1 - streetW);
      h = h * (1 - wp) + (site.plateau + micro) * wp;
    }
    // Highway: carve a smooth, crowned roadbed with shoulders.
    for (const q of roads) {
      const rd = q.rd;
      if (rd.kind !== 'highway' || q.d > rd.width / 2 + 18) continue;
      const k = Math.min(rd.profile.length - 1.001, q.s / rd.step);
      const i = Math.floor(k), f = k - i;
      const rh = rd.profile[i] * (1 - f) + rd.profile[i + 1] * f;
      const crown = 0.06 * (1 - (q.d / (rd.width / 2)) ** 2);
      const wr = 1 - smoothstep(rd.width / 2 + 1, rd.width / 2 + 16, q.d);
      h = h * (1 - wr) + (rh + Math.max(0, crown)) * wr;
    }
    return h;
  }

  // Elevation (m above radius R) at a unit direction. Continuous, deterministic.
  heightAtDir(x, y, z) {
    return this.townHeight(x, y, z, this.baseHeight(x, y, z));
  }

  // ---- finest grid ---------------------------------------------------------------------------
  vertexHeight(face, i, j) {
    const key = (face * (NF + 1) + j) * (NF + 1) + i;
    const c = this.cache.get(key);
    if (c !== undefined) return c;
    const d = faceDir(face, (2 * i) / NF - 1, (2 * j) / NF - 1);
    const h = this.heightAtDir(d[0], d[1], d[2]);
    if (this.cache.size >= this.cacheSize) {
      // Drop the oldest quarter (Map preserves insertion order).
      let n = this.cacheSize >> 2;
      for (const k of this.cache.keys()) { this.cache.delete(k); if (--n <= 0) break; }
    }
    this.cache.set(key, h);
    return h;
  }

  // Ground elevation exactly as rendered at the finest level (planar triangles in grid space).
  groundHeight(x, y, z) {
    const { face, u, v } = dirToFace(x, y, z);
    const gx = (u + 1) * 0.5 * NF, gy = (v + 1) * 0.5 * NF;
    const i = Math.min(NF - 1, Math.max(0, Math.floor(gx))), j = Math.min(NF - 1, Math.max(0, Math.floor(gy)));
    const fx = gx - i, fy = gy - j;
    const h00 = this.vertexHeight(face, i, j), h11 = this.vertexHeight(face, i + 1, j + 1);
    if (fx >= fy) {
      const h10 = this.vertexHeight(face, i + 1, j);
      return h00 + fx * (h10 - h00) + fy * (h11 - h10);
    }
    const h01 = this.vertexHeight(face, i, j + 1);
    return h00 + fy * (h01 - h00) + fx * (h11 - h01);
  }

  // Signed clearance of a planet-frame point above the rendered ground (m).
  clearance(p) {
    const r = Math.hypot(p[0], p[1], p[2]);
    return r - (this.R + this.groundHeight(p[0] / r, p[1] / r, p[2] / r));
  }

  // Town-local ENU (x east, y north, z up above plateau datum) ⇄ planet frame.
  townLocalToPlanet(tx, ty, tz, out = [0, 0, 0]) {
    const d = this.townToDir(tx, ty);
    const r = this.R + TOWN_SITE.plateau + tz;
    out[0] = d[0] * r; out[1] = d[1] * r; out[2] = d[2] * r;
    return out;
  }

  planetToTownLocal(p) {
    const r = Math.hypot(p[0], p[1], p[2]);
    const [tx, ty] = this.toTown(p[0] / r, p[1] / r, p[2] / r);
    return [tx, ty, r - this.R - TOWN_SITE.plateau];
  }
}
