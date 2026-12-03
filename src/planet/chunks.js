// CDLOD chunk geometry for Veyra (pure, float64 inputs → float32 buffers; no three.js).
//
// A node (face, depth k, x, y) covers grid cells [x·S, (x+1)·S] × [y·S, (y+1)·S] of the finest grid,
// S = NF / 2^k, sampled with 32×32 quads (vertex stride s = S/32 finest cells). Heights come from
// Terrain.vertexHeight, i.e. the very vertices the physics collides with at the finest level.
//
// Morph targets: an odd vertex morphs to the midpoint of its parent-grid edge (the parent's triangles
// split along the same (i,j)→(i+1,j+1) diagonal), so a fully morphed chunk is geometrically identical
// to its parent: splitting/merging is invisible, and neighbours never crack (CDLOD, Strugar 2010).
import { CHUNK, LEVELS, NF, faceDir } from './terrain.js';

export const FACE_ARC = (Math.PI / 2);   // radians spanned by a face edge (at its centre line)

export function nodeKey(face, k, x, y) { return `${face}/${k}/${x}/${y}`; }

// Global height range of Veyra's terrain (m above R).
export const H_MIN = -4600, H_MAX = 9200;
// Steepest sustained terrain gradient: bounds the relief inside a node from one centre sample.
const MAX_GRADE = 1.6;

// Bounding sphere (planet frame, m) of a node. Heights are bounded by the centre height ± the
// largest relief the terrain can have within the node's radius (and by the global range).
export function nodeBounds(T, face, k, x, y) {
  const S = NF / 2 ** k;
  const u0 = (2 * x * S) / NF - 1, v0 = (2 * y * S) / NF - 1, du = (2 * S) / NF;
  const c = faceDir(face, u0 + du / 2, v0 + du / 2);
  let maxAng = 0;
  for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0, 0.5], [1, 0.5], [0.5, 1]]) {
    const d = faceDir(face, u0 + a * du, v0 + b * du);
    maxAng = Math.max(maxAng, Math.acos(Math.min(1, c[0] * d[0] + c[1] * d[1] + c[2] * d[2])));
  }
  const relief = MAX_GRADE * maxAng * T.R + 8;
  let hMin = H_MIN, hMax = H_MAX;
  if (relief < H_MAX - H_MIN) {
    const hc = T.heightAtDir(c[0], c[1], c[2]);
    hMin = Math.max(H_MIN, hc - relief);
    hMax = Math.min(H_MAX, hc + relief);
  }
  const R0 = T.R + hMin, R1 = T.R + hMax;
  // Sphere around the cap between radii R0..R1 and half-angle maxAng.
  const rc = (R0 * Math.cos(maxAng) + R1) / 2;
  const centre = [c[0] * rc, c[1] * rc, c[2] * rc];
  const far1 = Math.hypot(R1 * Math.sin(maxAng), R1 * Math.cos(maxAng) - rc);
  const far2 = Math.hypot(R0 * Math.sin(maxAng), R0 * Math.cos(maxAng) - rc);
  const r = Math.max(far1, far2, R1 - rc, rc - R0 * Math.cos(maxAng));
  return { centre, radius: r, dir: c, angle: maxAng };
}

// Build a node's vertex data. Positions are relative to `origin` (the node's direction at radius R).
export function buildChunk(T, face, k, x, y) {
  const n = CHUNK + 1;                 // 33 vertices per edge
  const S = NF / 2 ** k, s = S / CHUNK;
  const i0 = x * S, j0 = y * S;
  const m = n + 2;                     // apron for normals
  const H = new Float64Array(m * m);
  const P = new Float64Array(m * m * 3);
  const d = [0, 0, 0];
  for (let b = 0; b < m; b++) for (let a = 0; a < m; a++) {
    const gi = Math.min(NF, Math.max(0, i0 + (a - 1) * s)), gj = Math.min(NF, Math.max(0, j0 + (b - 1) * s));
    const h = T.vertexHeight(face, gi, gj);
    faceDir(face, (2 * gi) / NF - 1, (2 * gj) / NF - 1, d);
    const r = T.R + h, q = b * m + a;
    H[q] = h; P[q * 3] = d[0] * r; P[q * 3 + 1] = d[1] * r; P[q * 3 + 2] = d[2] * r;
  }
  const oc = faceDir(face, (2 * (i0 + S / 2)) / NF - 1, (2 * (j0 + S / 2)) / NF - 1);
  const origin = [oc[0] * T.R, oc[1] * T.R, oc[2] * T.R];
  const pos = new Float32Array(n * n * 3), mor = new Float32Array(n * n * 3), nor = new Float32Array(n * n * 3), mnor = new Float32Array(n * n * 3);
  const hgt = new Float32Array(n * n * 2);
  const at = (a, b) => (b + 1) * m + (a + 1);
  const normalAt = (a, b, out, o) => {
    const qx1 = at(a + 1, b), qx0 = at(a - 1, b), qy1 = at(a, b + 1), qy0 = at(a, b - 1);
    const ex = [P[qx1 * 3] - P[qx0 * 3], P[qx1 * 3 + 1] - P[qx0 * 3 + 1], P[qx1 * 3 + 2] - P[qx0 * 3 + 2]];
    const ey = [P[qy1 * 3] - P[qy0 * 3], P[qy1 * 3 + 1] - P[qy0 * 3 + 1], P[qy1 * 3 + 2] - P[qy0 * 3 + 2]];
    let nx = ex[1] * ey[2] - ex[2] * ey[1], ny = ex[2] * ey[0] - ex[0] * ey[2], nz = ex[0] * ey[1] - ex[1] * ey[0];
    // Orient outward.
    const q = at(a, b);
    if (nx * P[q * 3] + ny * P[q * 3 + 1] + nz * P[q * 3 + 2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz) || 1;
    out[o] = nx / l; out[o + 1] = ny / l; out[o + 2] = nz / l;
  };
  const tmpN = new Float64Array(12);
  let hmin = 1e9, hmax = -1e9;
  for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
    const v = b * n + a, q = at(a, b);
    pos[v * 3] = P[q * 3] - origin[0]; pos[v * 3 + 1] = P[q * 3 + 1] - origin[1]; pos[v * 3 + 2] = P[q * 3 + 2] - origin[2];
    normalAt(a, b, nor, v * 3);
    hgt[v * 2] = H[q];
    hmin = Math.min(hmin, H[q]); hmax = Math.max(hmax, H[q]);
    // Morph target on the parent grid.
    const oa = a & 1, ob = b & 1;
    let qa, qb, na0, nb0, na1, nb1;
    if (!oa && !ob) { na0 = a; nb0 = b; na1 = a; nb1 = b; } else if (oa && !ob) { na0 = a - 1; nb0 = b; na1 = a + 1; nb1 = b; } else if (!oa && ob) { na0 = a; nb0 = b - 1; na1 = a; nb1 = b + 1; } else { na0 = a - 1; nb0 = b - 1; na1 = a + 1; nb1 = b + 1; }
    qa = at(na0, nb0); qb = at(na1, nb1);
    for (let c = 0; c < 3; c++) mor[v * 3 + c] = 0.5 * (P[qa * 3 + c] + P[qb * 3 + c]) - origin[c];
    hgt[v * 2 + 1] = 0.5 * (H[qa] + H[qb]);
    normalAt(na0, nb0, tmpN, 0); normalAt(na1, nb1, tmpN, 3);
    const mx = tmpN[0] + tmpN[3], my = tmpN[1] + tmpN[4], mz = tmpN[2] + tmpN[5];
    const ml = Math.hypot(mx, my, mz) || 1;
    mnor[v * 3] = mx / ml; mnor[v * 3 + 1] = my / ml; mnor[v * 3 + 2] = mz / ml;
  }
  // Bounding sphere (relative to origin).
  let cx = 0, cy = 0, cz = 0;
  for (let v = 0; v < n * n; v++) { cx += pos[v * 3]; cy += pos[v * 3 + 1]; cz += pos[v * 3 + 2]; }
  cx /= n * n; cy /= n * n; cz /= n * n;
  let br = 0;
  for (let v = 0; v < n * n; v++) br = Math.max(br, Math.hypot(pos[v * 3] - cx, pos[v * 3 + 1] - cy, pos[v * 3 + 2] - cz));
  return { origin, pos, mor, nor, mnor, hgt, bound: { centre: [cx, cy, cz], radius: br * 1.001 + 1 }, hmin, hmax, face, k, x, y };
}

let sharedIndex = null;
// Index buffer for 32×32 quads split along (i,j)→(i+1,j+1), wound counter-clockwise seen from outside.
export function chunkIndex() {
  if (sharedIndex) return sharedIndex;
  const n = CHUNK + 1, idx = new Uint16Array(CHUNK * CHUNK * 6);
  let o = 0;
  for (let b = 0; b < CHUNK; b++) for (let a = 0; a < CHUNK; a++) {
    const v00 = b * n + a, v10 = v00 + 1, v01 = v00 + n, v11 = v01 + 1;
    idx[o++] = v00; idx[o++] = v10; idx[o++] = v11;
    idx[o++] = v00; idx[o++] = v11; idx[o++] = v01;
  }
  sharedIndex = idx;
  return idx;
}

export { CHUNK, LEVELS, NF };
