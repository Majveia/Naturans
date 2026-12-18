// CDLOD chunk geometry for Veyra (pure, float64 inputs → typed arrays; no three.js).
//
// A node (face, depth k, x, y) covers grid cells [x·S, (x+1)·S] × [y·S, (y+1)·S] of the finest grid,
// S = NF / 2^k, sampled with 32×32 quads (vertex stride s = S/32 finest cells). Heights come from
// Terrain.vertexHeight, i.e. the very vertices the physics collides with at the finest level.
//
// Rendered surface = max(height, sea level): below-sea vertices are lifted onto the sea surface (the
// fragment shader shades them as water from the true height), so land and sea are ONE crack-free
// surface with no coplanar water pass. The true height travels with every vertex for shading.
//
// Morph targets: an odd vertex morphs to the midpoint of its parent-grid edge (the parent's triangles
// split along the same (i,j)→(i+1,j+1) diagonal), and every vertex morphs its normal to the parent-grid
// normal, so a fully morphed chunk is identical to its parent in shape AND shading: splitting/merging
// is invisible and neighbours one level apart never crack (CDLOD, Strugar 2010). A skirt (a strip
// hanging below the border) hides the residual T-junctions of streaming fallbacks.
import { CHUNK, LEVELS, NF, faceDir } from './terrain.js';

export const FACE_ARC = (Math.PI / 2);   // radians spanned by a face edge (at its centre line)
export const N1 = CHUNK + 1;             // 33 vertices per edge
export const GRID_VERTS = N1 * N1;       // 1089
export const SKIRT_VERTS = 4 * N1;       // 132
export const VERTS = GRID_VERTS + SKIRT_VERTS;          // 1221 vertices per chunk
export const INDICES = CHUNK * CHUNK * 6 + 4 * CHUNK * 6; // 6912 indices per chunk
export const F_STRIDE = 8;               // float32 per vertex: pos.xyz, h | morph.xyz, hMorph
export const B_STRIDE = 8;               // int8 per vertex:    n.xyz, skirt | nMorph.xyz, 0

export function nodeKey(face, k, x, y) { return `${face}/${k}/${x}/${y}`; }

// Global height range of Veyra's rendered terrain (m above R; the sea surface clamps the bottom).
export const H_MIN = 0, H_MAX = 9200;

// Node edge length (m) at the face centre for depth k.
export function nodeEdge(R, k) { return R * FACE_ARC / 2 ** k; }

// Deterministic bounds of a node's RENDERED surface (any morph state), from a 5×5 subset of its own
// vertex heights plus a margin for the relief the subset cannot see. Pure function of the node.
//   { centre, radius, dir, angle, hmin, hmax }   (planet frame, m)
export function nodeBounds(T, face, k, x, y) {
  const S = NF / 2 ** k;
  const i0 = x * S, j0 = y * S, q = S / 4;
  const u0 = (2 * i0) / NF - 1, v0 = (2 * j0) / NF - 1, du = (2 * S) / NF;
  const c = faceDir(face, u0 + du / 2, v0 + du / 2);
  let maxAng = 0;
  const d = [0, 0, 0];
  for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0, 0.5], [1, 0.5], [0.5, 1]]) {
    faceDir(face, u0 + a * du, v0 + b * du, d);
    maxAng = Math.max(maxAng, Math.acos(Math.min(1, c[0] * d[0] + c[1] * d[1] + c[2] * d[2])));
  }
  let hmin = 1e9, hmax = -1e9, adj = 0;
  const hs = new Float64Array(25);
  for (let b = 0; b < 5; b++) for (let a = 0; a < 5; a++) {
    const h = Math.max(0, T.vertexHeight(face, i0 + a * q, j0 + b * q));
    hs[b * 5 + a] = h;
    if (h < hmin) hmin = h;
    if (h > hmax) hmax = h;
    if (a > 0) adj = Math.max(adj, Math.abs(h - hs[b * 5 + a - 1]));
    if (b > 0) adj = Math.max(adj, Math.abs(h - hs[(b - 1) * 5 + a]));
  }
  const E = nodeEdge(T.R, k);
  const margin = 1 + 0.5 * adj + 0.01 * E;
  hmin = Math.max(H_MIN, hmin - margin);
  hmax = Math.min(H_MAX, hmax + margin);
  const R0 = T.R + hmin, R1 = T.R + hmax;
  // Sphere around the cap between radii R0..R1 and half-angle maxAng.
  const rc = (R0 * Math.cos(maxAng) + R1) / 2;
  const centre = [c[0] * rc, c[1] * rc, c[2] * rc];
  const far1 = Math.hypot(R1 * Math.sin(maxAng), R1 * Math.cos(maxAng) - rc);
  const far2 = Math.hypot(R0 * Math.sin(maxAng), R0 * Math.cos(maxAng) - rc);
  const r = Math.max(far1, far2, R1 - rc, rc - R0 * Math.cos(maxAng));
  return { centre, radius: r, dir: c, angle: maxAng, hmin, hmax };
}

// Incremental chunk builder (a generator: yields after each row of heights so play mode can time-slice
// it; harness mode drains it at once). Returns
//   { origin: [x,y,z] (node direction at radius R, planet frame), f32: Float32Array(VERTS·8),
//     i8: Int8Array(VERTS·8), hmin, hmax (rendered), face, k, x, y }
// Positions are relative to `origin`, so float32 keeps sub-mm precision near the camera.
export function* chunkBuilder(T, face, k, x, y) {
  const S = NF / 2 ** k, s = S / CHUNK;
  const i0 = x * S, j0 = y * S;
  const A = 2;                         // apron (parent-grid normals need ±2 finest-of-node steps)
  const m = N1 + 2 * A;                // 37 samples per edge
  const H = new Float64Array(m * m);
  for (let b = 0; b < m; b++) {
    for (let a = 0; a < m; a++) {
      const gi = Math.min(NF, Math.max(0, i0 + (a - A) * s)), gj = Math.min(NF, Math.max(0, j0 + (b - A) * s));
      H[b * m + a] = T.vertexHeight(face, gi, gj);
    }
    yield b;
  }
  return assembleChunk(T, face, k, x, y, H);
}

export function buildChunk(T, face, k, x, y) {
  const g = chunkBuilder(T, face, k, x, y);
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

function assembleChunk(T, face, k, x, y, H) {
  const S = NF / 2 ** k, s = S / CHUNK;
  const i0 = x * S, j0 = y * S;
  const A = 2, m = N1 + 2 * A;
  const R = T.R;
  // Rendered (sea-clamped) positions, float64.
  const P = new Float64Array(m * m * 3);
  const d = [0, 0, 0];
  for (let b = 0; b < m; b++) for (let a = 0; a < m; a++) {
    const gi = i0 + (a - A) * s, gj = j0 + (b - A) * s;
    faceDir(face, (2 * gi) / NF - 1, (2 * gj) / NF - 1, d);
    const q = b * m + a, r = R + Math.max(0, H[q]);
    P[q * 3] = d[0] * r; P[q * 3 + 1] = d[1] * r; P[q * 3 + 2] = d[2] * r;
  }
  const oc = faceDir(face, (2 * (i0 + S / 2)) / NF - 1, (2 * (j0 + S / 2)) / NF - 1);
  const origin = [oc[0] * R, oc[1] * R, oc[2] * R];
  const at = (a, b) => (b + A) * m + (a + A);
  // Outward unit normal by central differences with grid step st (1 = own grid, 2 = parent grid).
  const nrm = (a, b, st, out, o) => {
    const qx1 = at(a + st, b), qx0 = at(a - st, b), qy1 = at(a, b + st), qy0 = at(a, b - st);
    const ex0 = P[qx1 * 3] - P[qx0 * 3], ex1 = P[qx1 * 3 + 1] - P[qx0 * 3 + 1], ex2 = P[qx1 * 3 + 2] - P[qx0 * 3 + 2];
    const ey0 = P[qy1 * 3] - P[qy0 * 3], ey1 = P[qy1 * 3 + 1] - P[qy0 * 3 + 1], ey2 = P[qy1 * 3 + 2] - P[qy0 * 3 + 2];
    let nx = ex1 * ey2 - ex2 * ey1, ny = ex2 * ey0 - ex0 * ey2, nz = ex0 * ey1 - ex1 * ey0;
    const q = at(a, b);
    if (nx * P[q * 3] + ny * P[q * 3 + 1] + nz * P[q * 3 + 2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
    const l = Math.hypot(nx, ny, nz) || 1;
    out[o] = nx / l; out[o + 1] = ny / l; out[o + 2] = nz / l;
  };
  const f32 = new Float32Array(VERTS * F_STRIDE);
  const i8 = new Int8Array(VERTS * B_STRIDE);
  const q127 = (v) => Math.max(-127, Math.min(127, Math.round(v * 127)));
  const nA = new Float64Array(3), nB = new Float64Array(3), nC = new Float64Array(3);
  let hmin = 1e9, hmax = -1e9;
  for (let b = 0; b < N1; b++) for (let a = 0; a < N1; a++) {
    const v = b * N1 + a, q = at(a, b);
    const o = v * F_STRIDE, ob = v * B_STRIDE;
    f32[o] = P[q * 3] - origin[0]; f32[o + 1] = P[q * 3 + 1] - origin[1]; f32[o + 2] = P[q * 3 + 2] - origin[2];
    f32[o + 3] = H[q];
    const hr = Math.max(0, H[q]);
    if (hr < hmin) hmin = hr;
    if (hr > hmax) hmax = hr;
    nrm(a, b, 1, nA, 0);
    i8[ob] = q127(nA[0]); i8[ob + 1] = q127(nA[1]); i8[ob + 2] = q127(nA[2]); i8[ob + 3] = 0;
    // Morph target on the parent grid (even vertices stay, odd ones go to their parent edge midpoint).
    const oa = a & 1, obb = b & 1;
    let na0 = a, nb0 = b, na1 = a, nb1 = b;
    if (oa && !obb) { na0 = a - 1; na1 = a + 1; } else if (!oa && obb) { nb0 = b - 1; nb1 = b + 1; } else if (oa && obb) { na0 = a - 1; nb0 = b - 1; na1 = a + 1; nb1 = b + 1; }
    const qa = at(na0, nb0), qb = at(na1, nb1);
    for (let c = 0; c < 3; c++) f32[o + 4 + c] = 0.5 * (P[qa * 3 + c] + P[qb * 3 + c]) - origin[c];
    f32[o + 7] = 0.5 * (H[qa] + H[qb]);
    // Parent-grid normals at the parent vertices, interpolated like the parent's rasteriser would.
    nrm(na0, nb0, 2, nB, 0); nrm(na1, nb1, 2, nC, 0);
    let mx = nB[0] + nC[0], my = nB[1] + nC[1], mz = nB[2] + nC[2];
    const ml = Math.hypot(mx, my, mz) || 1;
    mx /= ml; my /= ml; mz /= ml;
    i8[ob + 4] = q127(mx); i8[ob + 5] = q127(my); i8[ob + 6] = q127(mz); i8[ob + 7] = 0;
  }
  // Skirt: the border vertices again, dropped radially by a depth that covers any T-junction gap.
  const spacing = (nodeEdge(R, k) / CHUNK);
  const depth = 2 + 0.5 * spacing;
  let v = GRID_VERTS;
  const border = skirtBorder();
  for (let e = 0; e < border.length; e++, v++) {
    const src = border[e];
    const o = v * F_STRIDE, os = src * F_STRIDE;
    for (let c = 0; c < 8; c++) f32[o + c] = f32[os + c];
    for (let c = 0; c < 8; c++) i8[v * B_STRIDE + c] = i8[src * B_STRIDE + c];
    i8[v * B_STRIDE + 3] = 127;
    // Drop both the position and the morph target along their own radial directions.
    for (const base of [0, 4]) {
      const px = f32[o + base] + origin[0], py = f32[o + base + 1] + origin[1], pz = f32[o + base + 2] + origin[2];
      const r = Math.hypot(px, py, pz), f = (r - depth) / r;
      f32[o + base] = px * f - origin[0]; f32[o + base + 1] = py * f - origin[1]; f32[o + base + 2] = pz * f - origin[2];
    }
  }
  return { origin, f32, i8, hmin, hmax, face, k, x, y };
}

// Grid vertex index of each skirt vertex: bottom edge (b=0, a=0..32), top (b=32), left (a=0), right (a=32).
let borderCache = null;
function skirtBorder() {
  if (borderCache) return borderCache;
  const out = [];
  for (let a = 0; a < N1; a++) out.push(a);                       // bottom
  for (let a = 0; a < N1; a++) out.push(CHUNK * N1 + a);          // top
  for (let b = 0; b < N1; b++) out.push(b * N1);                  // left
  for (let b = 0; b < N1; b++) out.push(b * N1 + CHUNK);          // right
  borderCache = out;
  return out;
}

// Index pattern of one chunk (relative vertex ids 0..VERTS-1) in four quadrant blocks of QUAD_INDICES
// (quadrant q = qx + 2·qy, the same numbering as the child nodes), so a node can be drawn partially, with
// its other quadrants covered by its children (CDLOD). Each block holds its 16×16 quads, split along
// (i,j)→(i+1,j+1) and counter-clockwise seen from outside, then the skirt strips of its two outer edges,
// facing outward.
export const QUAD_INDICES = INDICES / 4;   // 1728
let sharedIndex = null;
export function chunkIndex() {
  if (sharedIndex) return sharedIndex;
  const idx = new Uint16Array(INDICES);
  let o = 0;
  const G = GRID_VERTS, Hq = CHUNK / 2;
  // Border vertex and skirt vertex of edge (0 bottom, 1 top, 2 left, 3 right) at position i.
  const E = (edge, i) => [[i, CHUNK * N1 + i, i * N1, i * N1 + CHUNK][edge], G + edge * N1 + i];
  const skirt = (edge, i) => {
    const [e0, s0] = E(edge, i), [e1, s1] = E(edge, i + 1);
    if (edge === 0 || edge === 3) { idx[o++] = e0; idx[o++] = s0; idx[o++] = s1; idx[o++] = e0; idx[o++] = s1; idx[o++] = e1; }
    else { idx[o++] = e1; idx[o++] = s1; idx[o++] = s0; idx[o++] = e1; idx[o++] = s0; idx[o++] = e0; }
  };
  for (let q = 0; q < 4; q++) {
    const qx = q & 1, qy = q >> 1;
    for (let b = qy * Hq; b < qy * Hq + Hq; b++) for (let a = qx * Hq; a < qx * Hq + Hq; a++) {
      const v00 = b * N1 + a, v10 = v00 + 1, v01 = v00 + N1, v11 = v01 + 1;
      idx[o++] = v00; idx[o++] = v10; idx[o++] = v11;
      idx[o++] = v00; idx[o++] = v11; idx[o++] = v01;
    }
    for (let i = qx * Hq; i < qx * Hq + Hq; i++) skirt(qy ? 1 : 0, i);
    for (let i = qy * Hq; i < qy * Hq + Hq; i++) skirt(qx ? 3 : 2, i);
  }
  sharedIndex = idx;
  return idx;
}

export { CHUNK, LEVELS, NF };
