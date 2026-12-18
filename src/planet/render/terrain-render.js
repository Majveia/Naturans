// CDLOD terrain renderer for Veyra: the whole planet surface, land and sea, in ONE draw call.
//
// Chunks (src/planet/chunks.js) live in a fixed pool of vertex-buffer slots. The index buffer lists the
// slots to draw, so a selection change rewrites only the index ranges that changed and uploads only the
// chunks that are new. Per-slot data (camera-relative origin, level, visibility, streaming morph override)
// is one small float texture that the vertex shader reads with gl_VertexID / VERTS: no per-chunk uniforms
// and no per-chunk draw calls.
//
// Selection is a pure function of the camera (position, orientation, fov) evaluated in
// ctx.lod.decide('planet.nodes'): a quadtree descent with horizon culling (against the sea-level sphere,
// which the rendered surface never goes below) and frustum culling with planes widened by FRUSTUM_MARGIN,
// so a selection frozen by the pop audit still covers a turning camera. Node bounds are deterministic and
// cached. Geomorphing is continuous in the per-vertex camera distance.
//
// Harness mode builds missing chunks synchronously, so every frame is a pure function of t. Play mode
// streams: generation is time-sliced (coarse levels first) and a node that is not resident yet is drawn
// as its nearest resident ancestor; when the real chunk arrives it starts fully morphed (identical to its
// parent by construction) and relaxes over REFINE_S seconds, so streaming never pops.
import * as THREE from 'three';
import { LEVELS, VERTS, INDICES, F_STRIDE, B_STRIDE, nodeBounds, nodeEdge, chunkBuilder, buildChunk, chunkIndex } from '../chunks.js';
import { COMMON } from './common.js';
import { SURFACE_GLSL, ensureArtDefaults, makeNoiseTexture } from '../../surface/render/glsl.js';

const LAMBDA = 1.8;                 // range of level k = λ × node edge
const MORPH_START = 0.62;           // morph from MORPH_START·range …
const MORPH_END = 0.985;            // … to MORPH_END·range (fully the parent grid beyond)
const MAX_SLOTS = 448;              // chunk slots in the vertex pool (1221 vertices each)
const MAX_DRAW = 400;               // refinement stops before a selection exceeds this
const FRUSTUM_MARGIN = (6 * Math.PI) / 180;
const BUILD_MS = 3.5;               // play mode: chunk generation budget per frame
const NEW_BOUNDS = 500;             // play mode: new node bounds per frame
const REFINE_S = 0.3;               // play mode: streamed refinements relax from their parent shape
const MAX_BOUNDS = 150000;

// Numeric node id (k ≤ 18, x, y < 2^18): exact in float64.
const P18 = 2 ** 18;
export function nodeId(face, k, x, y) { return ((k * 6 + face) * P18 + x) * P18 + y; }

const TERRAIN_VS = COMMON + /* glsl */`
in vec4 pa;                    // position rel. chunk origin, true height
in vec4 pb;                    // morph target (parent grid), its height
in vec4 na;                    // normal, skirt flag
in vec4 nb;                    // parent-grid normal
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform highp sampler2D slots; // per slot: (origin − camera, level), (visible, morph override, 0, 0)
uniform vec2 morphK[${LEVELS + 1}];  // per level: morph start (m), 1 / (end − start)
out vec3 vN;
out vec3 vRel;
out float vH;
out vec3 vIns;
out vec3 vTr;
out vec2 vTown;
out vec3 vTs;                  // sun transmittance at the surface
out vec3 vSky;                 // horizontal sky irradiance (per unit solar illuminance)
out vec4 vNA;                  // km-scale noise (sampled per vertex at the vertex spacing's mip)
uniform sampler2D noiseTex;
void main() {
  int slot = gl_VertexID / ${VERTS};
  vec4 s1 = texelFetch(slots, ivec2(2 * slot + 1, 0), 0);
  if (s1.x < 0.5) {
    // Outside the view: a point outside the clip volume, so the whole chunk is rejected before raster.
    gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
    vN = vec3(0.0); vRel = vec3(0.0); vH = 0.0; vIns = vec3(0.0); vTr = vec3(0.0); vTown = vec2(0.0);
    vTs = vec3(0.0); vSky = vec3(0.0); vNA = vec4(0.5);
    return;
  }
  vec4 s0 = texelFetch(slots, ivec2(2 * slot, 0), 0);
  vec2 mk = morphK[int(s0.w + 0.5)];
  float k = clamp((length(s0.xyz + pa.xyz) - mk.x) * mk.y, 0.0, 1.0);
  k = max(k, s1.y);
  vec3 rel = s0.xyz + mix(pa.xyz, pb.xyz, k);
  vN = normalize(mix(na.xyz, nb.xyz, k));
  vH = mix(pa.w, pb.w, k);
  vRel = rel;
  vec3 pp = camPlanet + rel;
  vTs = sunTransmittance(pp, sunDir);
  vSky = skyAmbient(dot(normalize(pp), sunDir));
  // Aerial perspective camera → vertex.
  float dist = length(rel);
  vec3 rd = rel / max(dist, 1e-3);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  float t0 = max(ta.x, 0.0);
  vec3 tr = vec3(1.0);
  vIns = dist > t0 ? inscatter(camPlanet, rd, t0, dist, sunDir, dist < 15000.0 ? 2 : 5, tr) : vec3(0.0);
  vTr = tr;
  vec3 tl = townOff + rel;
  vTown = vec2(dot(tl, townBasis[0]), dot(tl, townBasis[1]));
  // Vertex spacing ${(nodeEdge(5.2e6, 0) / 32).toFixed(0)}·2^-level m vs a 156 m texel.
  vNA = textureLod(noiseTex, vTown * (1.0 / 40000.0), max(0.0, log2(${(nodeEdge(5.2e6, 0) / 32 / 156).toFixed(3)}) - s0.w));
  gl_Position = projectionMatrix * viewMatrix * vec4(rel, 1.0);
}`;

const TERRAIN_FS = COMMON + SURFACE_GLSL + /* glsl */`
uniform float gain;
uniform sampler2D noiseTex;    // tileable RGBA noise, mipmapped (footprint-filtered detail)
in vec3 vN;
in vec3 vRel;
in float vH;
in vec3 vIns;
in vec3 vTr;
in vec2 vTown;
in vec3 vTs;
in vec3 vSky;
in vec4 vNA;
out vec4 outColor;

// One noise octave tiling every S metres; fetched only while it still has contrast at this pixel's
// footprint fw (m/px), and faded to the mean before it is skipped, so there is no visible boundary.
vec4 octaveTex(vec2 q, vec2 dx, vec2 dy, float S, float fw, float off) {
  float lod = log2(fw * 256.0 / S);
  float w = 1.0 - smoothstep(1.5, 3.0, lod);
  if (w <= 0.0) return vec4(0.5);
  return mix(vec4(0.5), textureLod(noiseTex, q / S + off, max(lod, 0.0)), w);
}
const mat2 ROT1 = mat2(0.8, 0.6, -0.6, 0.8), ROT2 = mat2(0.28, -0.96, 0.96, 0.28), ROT3 = mat2(-0.6, 0.8, -0.8, -0.6);

// Veyra's ground at the coast: dry ashgrass (greener low, golden high), olive scrub in patches and
// hollows, flood-basalt escarpments with columnar jointing and pale lichen, sand and dark wet tide flats
// at the shore. All albedos come from the art direction (art* uniforms); the noise only modulates them.
vec2 cjDx, cjDy;
vec3 landAlbedo(vec4 nA, vec4 nB, vec4 nC, vec4 nD, vec4 nE, vec3 n, float slope, out float wet, out float bump) {
  float h = vH;
  float d1 = nC.r - 0.5, d2 = nD.r - 0.5, d3 = nE.r - 0.5;
  // Grass: wetter low, golden on the upland, km-scale patches; tufts and grit up close.
  vec3 grass = mix(artVeg, artVegDry, clamp(smoothstep(30.0, 420.0, h) * 0.75 + (nA.r - 0.5) * 1.4 + 0.2, 0.0, 1.0));
  grass *= 0.8 + 0.4 * nB.r + 0.6 * d2 + 0.9 * d3;
  // Scrub in patches, denser in hollows and on moderate slopes.
  float scrubM = smoothstep(0.5, 0.68, nB.g + 0.3 * (nA.g - 0.5) + 0.35 * slope + 0.6 * d1);
  vec3 col = mix(grass, artScrub * (0.75 + 0.6 * nB.b + 1.1 * d2), scrubM);
  // Basalt escarpments: columnar jointing (vertical stripes along the face), ledges, lichen.
  vec3 nE3 = vec3(dot(n, townBasis[0]), dot(n, townBasis[1]), dot(n, townBasis[2]));
  vec2 hn = nE3.xy / max(length(nE3.xy), 1e-4);
  float along = dot(vTown, vec2(-hn.y, hn.x));
  float rockM = smoothstep(0.16, 0.34, slope + 0.2 * (nB.a - 0.5) + 0.35 * d1);
  vec2 cuv = vec2(along * 0.0105, h * 0.0007);
  vec4 cj = rockM > 0.002 ? textureLod(noiseTex, cuv, max(0.0, log2(max(length(cjDx), length(cjDy)) * 256.0))) : vec4(0.5);
  vec3 rock = artRock * (0.6 + 0.8 * cj.r + 0.4 * (cj.g - 0.5) + 1.0 * d2);
  float lich = smoothstep(0.58, 0.72, nC.g + 0.25 * (1.0 - slope)) ;
  rock = mix(rock, artSand * vec3(0.92, 0.96, 0.86) * 1.1, lich * 0.4);
  col = mix(col, rock, rockM);
  // Shore: sand above the waterline, dark wet tide flats in the last metre.
  float sandM = (1.0 - smoothstep(1.5, 7.0, h + 6.0 * (nB.b - 0.5) + 8.0 * d1)) * (1.0 - rockM * 0.7);
  col = mix(col, artSand * (0.8 + 0.4 * nB.r + 0.8 * d2), sandM);
  wet = 1.0 - smoothstep(0.0, 0.9, h);
  col *= 1.0 - 0.45 * wet;
  // Snow on the high range.
  col = mix(col, artSnow, smoothstep(3300.0, 3900.0, h + 400.0 * (1.0 - slope)) * (1.0 - smoothstep(0.25, 0.45, slope)));
  bump = 0.08 * d1 + 0.05 * d2 + 0.03 * d3 + 0.25 * rockM * (cj.r - 0.5);
  return col;
}

void main() {
  vec3 pp = camPlanet + vRel;
  vec3 up = normalize(pp);
  vec3 n = normalize(vN);
  float dist = length(vRel);
  vec3 v = -vRel / max(dist, 1e-3);
  float sinElev = dot(up, sunDir);
  float tw = twilight(sinElev);
  vec3 g = glowDir(up, sunDir);
  // Derivatives are taken in uniform control flow; fetches below use explicit gradients.
  vec3 dpdx = dFdx(vRel), dpdy = dFdy(vRel);
  vec2 p = vTown;
  vec2 dTx = dFdx(p), dTy = dFdy(p);
  float fw = max(max(length(dTx), length(dTy)), 1e-5);
  vec2 tm = (p - townMapRect.xy) * townMapRect.zw;
  vec4 town = vec4(0.0);
  if (tm.x > 0.0 && tm.x < 1.0 && tm.y > 0.0 && tm.y < 1.0) town = textureLod(townMap, tm, 0.0);
  vec4 nA = vNA;
  vec4 nB = octaveTex(ROT1 * p, ROT1 * dTx, ROT1 * dTy, 1100.0, fw, 0.31);
  vec4 nC = octaveTex(ROT2 * p, ROT2 * dTx, ROT2 * dTy, 180.0, fw, 0.57);
  vec4 nD = octaveTex(ROT3 * p, ROT3 * dTx, ROT3 * dTy, 40.0, fw, 0.11);
  vec4 nE = octaveTex(p, dTx, dTy, 12.0, fw, 0.73);
  float slope = 1.0 - dot(n, up);
  // Columnar-jointing coordinates (along the face, up): gradients for the rock-only fetch.
  { vec3 nE3 = vec3(dot(n, townBasis[0]), dot(n, townBasis[1]), 0.0);
    vec2 hn = nE3.xy / max(length(nE3.xy), 1e-4);
    vec2 cuv = vec2(dot(vTown, vec2(-hn.y, hn.x)) * 0.0105, vH * 0.0007);
    cjDx = dFdx(cuv); cjDy = dFdy(cuv); }
  float wet, bump;
  vec3 alb = landAlbedo(nA, nB, nC, nD, nE, n, slope, wet, bump);
  float dhx = dFdx(bump), dhy = dFdy(bump);
  vec3 Ts = vTs, E = vSky;
  vec3 lamp = town.g * lampLux * artLights;
  vec3 col;
  if (vH < 0.0) {
    // Sea: body colour from the sea-bed depth (shallow over the first tens of metres), Fresnel sky
    // reflection and a GGX sun glint; ripples (footprint-filtered) break the reflection up.
    vec2 rip = (nD.ba - 0.5) * 0.22 + (nE.ba - 0.5) * 0.12;
    vec3 wn = normalize(up + townBasis[0] * rip.x + townBasis[1] * rip.y);
    float cosv = max(dot(v, wn), 0.0);
    float F = 0.02 + 0.98 * pow(1.0 - cosv, 5.0);
    vec3 hv = normalize(v + sunDir);
    float a2 = artSeaRough * artSeaRough;
    float nh = max(dot(wn, hv), 0.0);
    float D = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
    vec3 body = mix(artSeaShallow, artSeaDeep, 1.0 - exp(-max(-vH, 0.0) / 14.0));
    // The tide line: the last decimetres of water over sand stay sand-coloured.
    body = mix(body, artSand * 0.45, exp(vH / 0.35));
    vec3 Esky = sunE * E;
    vec3 Esun = sunE * Ts * max(sinElev, 0.0);
    vec3 refl = sunE * skyRadiance(reflect(-v, wn), up, g, E, tw);
    col = body * (Esky + Esun + lamp * PI) / PI + F * (refl + lamp * 0.15) + sunE * Ts * D * F * 0.25 * step(0.0, sinElev);
  } else {
    vec3 nb = n;
    if (abs(dhx) + abs(dhy) > 1e-6) nb = bumpNormal(n, dpdx, dpdy, dhx, dhy);
    vec3 Esun = sunE * Ts * max(dot(nb, sunDir), 0.0);
    vec3 Esky = sunE * duskSky(nb, up, g, E, tw);
    // Town: plateau ground (packed dirt), roads (asphalt), lamp light pools.
    alb = mix(alb, vec3(0.13, 0.115, 0.1) * (0.8 + 0.4 * nC.b), town.b);
    alb = mix(alb, vec3(0.045, 0.045, 0.048), town.r);
    col = alb * ((Esun + Esky) / PI + lamp);
    // Wet tide flats reflect the sky.
    if (wet > 0.001) {
      float Fw = 0.02 + 0.98 * pow(1.0 - max(dot(v, up), 0.0), 5.0);
      col += wet * Fw * 0.6 * sunE * skyRadiance(reflect(-v, up), up, g, E, tw);
    }
  }
  vec3 L = col * vTr + vIns * sunE;
  outColor = vec4(min(L * gain, vec3(60000.0)), 1.0);
}`;

export class TerrainRenderer {
  constructor(layer, shared) {
    this.layer = layer;
    this.U = layer.U;
    this.T = layer.U.terrain;
    this.shared = shared;
    this.cache = new Map();      // node id → resident chunk { id, face, k, x, y, slot, origin, … }
    this.bounds = new Map();     // node id → nodeBounds (deterministic)
    this.jobs = new Map();       // play mode: node id → { gen, node }
    this.selected = [];          // chunks drawn this frame (entries carry .k for probes)
    this.frame = 0;
    this.stats = {};
    this.prevWant = new Set();
  }

  init() {
    ensureArtDefaults(this.shared);
    const T = this.T;
    this.harness = !!(this.U.app && this.U.app.harness);
    this.ranges = [];
    for (let k = 0; k <= LEVELS + 1; k++) this.ranges.push(LAMBDA * nodeEdge(T.R, k));
    // Vertex pool.
    this.fbuf = new THREE.InterleavedBuffer(new Float32Array(MAX_SLOTS * VERTS * F_STRIDE), F_STRIDE);
    this.bbuf = new THREE.InterleavedBuffer(new Int8Array(MAX_SLOTS * VERTS * B_STRIDE), B_STRIDE);
    this.fbuf.setUsage(THREE.DynamicDrawUsage);
    this.bbuf.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.BufferGeometry();
    g.setAttribute('pa', new THREE.InterleavedBufferAttribute(this.fbuf, 4, 0));
    g.setAttribute('pb', new THREE.InterleavedBufferAttribute(this.fbuf, 4, 4));
    g.setAttribute('na', new THREE.InterleavedBufferAttribute(this.bbuf, 4, 0, true));
    g.setAttribute('nb', new THREE.InterleavedBufferAttribute(this.bbuf, 4, 4, true));
    this.pattern = chunkIndex();
    this.index = new THREE.BufferAttribute(new Uint32Array(MAX_SLOTS * INDICES), 1);
    this.index.setUsage(THREE.DynamicDrawUsage);
    g.setIndex(this.index);
    g.setDrawRange(0, 0);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e13);
    this.geometry = g;
    this.free = [];
    for (let s = MAX_SLOTS - 1; s >= 0; s--) this.free.push(s);
    this.drawList = [];          // draw position → chunk
    // Per-slot data texture.
    this.slotData = new Float32Array(MAX_SLOTS * 2 * 4);
    this.slotTex = new THREE.DataTexture(this.slotData, MAX_SLOTS * 2, 1, THREE.RGBAFormat, THREE.FloatType);
    this.slotTex.minFilter = this.slotTex.magFilter = THREE.NearestFilter;
    this.slotTex.generateMipmaps = false;
    this.slotTex.needsUpdate = true;
    this.noiseTex = makeNoiseTexture(THREE);
    const morphK = [];
    for (let k = 0; k <= LEVELS; k++) {
      const r = this.ranges[k];
      morphK.push(k === 0 ? new THREE.Vector2(1e30, 0) : new THREE.Vector2(MORPH_START * r, 1 / ((MORPH_END - MORPH_START) * r)));
    }
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: TERRAIN_VS, fragmentShader: TERRAIN_FS,
      uniforms: { ...this.shared, slots: { value: this.slotTex }, morphK: { value: morphK }, gain: { value: 1 }, noiseTex: { value: this.noiseTex } },
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.group = new THREE.Group();
    this.group.add(this.mesh);
    this.layer.scene.add(this.group);
  }

  // ---- bounds ------------------------------------------------------------------------------------
  boundsOf(id, face, k, x, y) {
    let b = this.bounds.get(id);
    if (b === undefined) {
      if (this.bounds.size >= MAX_BOUNDS) this.bounds.clear();
      b = nodeBounds(this.T, face, k, x, y);
      this.bounds.set(id, b);
      this.newBounds++;
    }
    return b;
  }

  // ---- LOD selection: a pure function of the camera (inside ctx.lod.decide) ------------------------
  selectNodes(view) {
    const T = this.T, R = T.R, cam = view.pos;
    const B = basis(view.q);
    const tanV = Math.tan((view.fov * Math.PI) / 360), tanH = tanV * view.aspect;
    const hH = Math.min(Math.atan(tanH) + FRUSTUM_MARGIN, 3.0), hV = Math.min(Math.atan(tanV) + FRUSTUM_MARGIN, 3.0);
    const planes = frustumPlanes(B, hH, hV);
    const dc = Math.hypot(cam[0], cam[1], cam[2]);
    const horizon = Math.acos(Math.min(1, R / Math.max(dc, R + 0.01)));
    const cd = [cam[0] / dc, cam[1] / dc, cam[2] / dc];
    const budget = this.harness ? Infinity : NEW_BOUNDS;
    this.newBounds = 0;
    // Breadth-first by level, so a capped selection stops refining evenly.
    let level = [];
    const out = [];
    const accept = (face, k, x, y) => {
      if (!this.harness && this.newBounds >= budget && !this.bounds.has(nodeId(face, k, x, y))) return null;
      const id = nodeId(face, k, x, y);
      const b = this.boundsOf(id, face, k, x, y);
      const ca = b.dir[0] * cd[0] + b.dir[1] * cd[1] + b.dir[2] * cd[2];
      const ang = Math.acos(ca > 1 ? 1 : ca < -1 ? -1 : ca);
      if (ang - b.angle > horizon + Math.acos(R / (R + b.hmax))) return false;
      const rx = b.centre[0] - cam[0], ry = b.centre[1] - cam[1], rz = b.centre[2] - cam[2];
      for (const p of planes) if (rx * p[0] + ry * p[1] + rz * p[2] < -b.radius) return false;
      return { id, face, k, x, y, dist: Math.max(0, Math.hypot(rx, ry, rz) - b.radius) };
    };
    for (let f = 0; f < 6; f++) { const n = accept(f, 0, 0, 0); if (n) level.push(n); }
    let count = level.length;
    while (level.length) {
      const next = [];
      for (const n of level) {
        let refine = n.k < LEVELS && n.dist < this.ranges[n.k + 1] && count + 3 <= MAX_DRAW;
        let kids = null;
        if (refine) {
          kids = [];
          for (let c = 0; c < 4 && refine; c++) {
            const m = accept(n.face, n.k + 1, 2 * n.x + (c & 1), 2 * n.y + (c >> 1));
            if (m === null) refine = false;        // play mode: bounds budget spent, refine next frame
            else if (m) kids.push(m);
          }
        }
        if (refine) { count += kids.length - 1; for (const m of kids) next.push(m); }
        else out.push({ id: n.id, face: n.face, k: n.k, x: n.x, y: n.y, dist: n.dist });
      }
      level = next;
    }
    return out;
  }

  // ---- residency ---------------------------------------------------------------------------------
  allocSlot(protect) {
    if (this.free.length) return this.free.pop();
    // Evict the least recently drawn chunk that is not needed this frame.
    let victim = null;
    for (const c of this.cache.values()) {
      if (protect.has(c.id)) continue;
      if (!victim || c.used < victim.used) victim = c;
    }
    if (!victim) return -1;
    this.cache.delete(victim.id);
    if (victim.pos >= 0) this.removeDraw(victim);
    return victim.slot;
  }

  install(n, d, protect) {
    const slot = this.allocSlot(protect);
    if (slot < 0) return null;
    const c = { id: n.id, face: n.face, k: n.k, x: n.x, y: n.y, slot, origin: d.origin, hmin: d.hmin, hmax: d.hmax, used: this.frame, pos: -1, override: 0, born: -1 };
    const fo = slot * VERTS * F_STRIDE, bo = slot * VERTS * B_STRIDE;
    this.fbuf.array.set(d.f32, fo);
    this.bbuf.array.set(d.i8, bo);
    this.fbuf.addUpdateRange(fo, VERTS * F_STRIDE);
    this.bbuf.addUpdateRange(bo, VERTS * B_STRIDE);
    this.fbuf.needsUpdate = true;
    this.bbuf.needsUpdate = true;
    this.cache.set(n.id, c);
    this.stats.built++;
    return c;
  }

  addDraw(c) {
    c.pos = this.drawList.length;
    this.drawList.push(c);
    this.writeIndex(c.pos);
  }

  removeDraw(c) {
    const last = this.drawList.pop();
    if (last !== c) { this.drawList[c.pos] = last; last.pos = c.pos; this.writeIndex(c.pos); }
    c.pos = -1;
  }

  writeIndex(pos) {
    const a = this.index.array, base = this.drawList[pos].slot * VERTS, o = pos * INDICES, pat = this.pattern;
    for (let i = 0; i < INDICES; i++) a[o + i] = pat[i] + base;
    this.index.addUpdateRange(o, INDICES);
    this.index.needsUpdate = true;
  }

  // Play mode: advance chunk generation (coarse levels first, then nearest) within the time budget.
  pump(protect) {
    for (const id of this.jobs.keys()) if (!protect.has(id)) this.jobs.delete(id);
    if (!this.jobs.size) return;
    const t0 = performance.now();
    const order = [...this.jobs.values()].sort((a, b) => a.node.k - b.node.k || a.node.dist - b.node.dist);
    for (const job of order) {
      for (;;) {
        const r = job.gen.next();
        if (r.done) { this.jobs.delete(job.node.id); if (!this.install(job.node, r.value, protect)) return; break; }
        if (performance.now() - t0 > BUILD_MS) return;
      }
      if (performance.now() - t0 > BUILD_MS) return;
    }
  }

  update(ctx, view) {
    this.frame++;
    this.stats = { built: 0, fallback: 0 };
    const sel = ctx.lod.decide('planet.nodes', () => this.selectNodes(view));
    const want = new Set();
    for (const n of sel) want.add(n.id);
    let draw;
    if (this.harness) {
      // Every selected chunk resident now (synchronous build): the frame is a pure function of t.
      draw = [];
      for (const n of sel) {
        let c = this.cache.get(n.id);
        if (!c) c = this.install(n, buildChunk(this.T, n.face, n.k, n.x, n.y), want);
        if (c) draw.push(c);
      }
    } else {
      draw = this.streamSelection(sel, want, ctx);
    }
    for (const c of draw) c.used = this.frame;
    // Rewrite only the draw positions that changed.
    const drawSet = new Set(draw);
    for (let i = this.drawList.length - 1; i >= 0; i--) { const c = this.drawList[i]; if (!drawSet.has(c)) this.removeDraw(c); }
    for (const c of draw) if (c.pos < 0) this.addDraw(c);
    this.selected = draw;
    this.stats.selected = sel.length;
    this.stats.drawn = draw.length;
  }

  // Play mode: draw what is resident, fall back to the nearest resident ancestor (or, on a merge, to the
  // still-resident children) for what is not, and queue the missing chunks.
  streamSelection(sel, want, ctx) {
    const protect = new Set(want);
    const draw = new Set();
    const fallback = new Set();
    const now = performance.now() / 1000;
    const prev = new Set(this.selected);
    for (const n of sel) {
      const c = this.cache.get(n.id);
      // Ancestors stay resident (they are every node's fallback) and are built first.
      let a = n, anc = null;
      while (a.k > 0) {
        a = { face: a.face, k: a.k - 1, x: a.x >> 1, y: a.y >> 1 };
        a.id = nodeId(a.face, a.k, a.x, a.y);
        protect.add(a.id);
        if (!this.cache.has(a.id) && !this.jobs.has(a.id)) { a.dist = n.dist; this.jobs.set(a.id, { gen: chunkBuilder(this.T, a.face, a.k, a.x, a.y), node: a }); }
        if (!anc && this.cache.has(a.id)) anc = this.cache.get(a.id);
      }
      if (c) { draw.add(c); continue; }
      if (!this.jobs.has(n.id)) this.jobs.set(n.id, { gen: chunkBuilder(this.T, n.face, n.k, n.x, n.y), node: n });
      // Merge: the children drawn last frame stand in until the parent arrives.
      const kids = [0, 1, 2, 3].map((q) => this.cache.get(nodeId(n.face, n.k + 1, 2 * n.x + (q & 1), 2 * n.y + (q >> 1))));
      if (n.k < LEVELS && kids.every((q) => q)) { for (const q of kids) { draw.add(q); protect.add(q.id); } continue; }
      if (anc) { fallback.add(anc); this.stats.fallback++; }
    }
    // A fallback ancestor replaces every selected chunk below it (no overlaps).
    const out = [];
    for (const c of draw) {
      let covered = false;
      for (let k = c.k - 1, x = c.x >> 1, y = c.y >> 1; k >= 0 && !covered; k--, x >>= 1, y >>= 1) {
        const a = this.cache.get(nodeId(c.face, k, x, y));
        if (a && fallback.has(a)) covered = true;
      }
      if (!covered) out.push(c);
    }
    for (const a of fallback) {
      let covered = false;
      for (let k = a.k - 1, x = a.x >> 1, y = a.y >> 1; k >= 0 && !covered; k--, x >>= 1, y >>= 1) {
        const b = this.cache.get(nodeId(a.face, k, x, y));
        if (b && fallback.has(b)) covered = true;
      }
      if (!covered) out.push(a);
    }
    // Refinements that replace a fallback start as their parent and relax (pop-free streaming).
    for (const c of out) {
      if (prev.has(c)) continue;
      const p = c.k > 0 ? this.cache.get(nodeId(c.face, c.k - 1, c.x >> 1, c.y >> 1)) : null;
      if (p && prev.has(p) && !this.prevWant.has(p.id)) c.born = now;
    }
    this.prevWant = want;
    for (const c of out) c.override = c.born >= 0 ? Math.max(0, 1 - (now - c.born) / REFINE_S) : 0;
    this.pump(protect);
    return out;
  }

  prepare(ctx, view, gain, additive) {
    const cam = view.pos, d = this.slotData;
    const B = basis(view.q);
    const tanV = Math.tan((view.fov * Math.PI) / 360), tanH = tanV * view.aspect;
    const planes = frustumPlanes(B, Math.atan(tanH), Math.atan(tanV));
    let vis = 0;
    for (const c of this.drawList) {
      const o = c.slot * 8;
      const rx = c.origin[0] - cam[0], ry = c.origin[1] - cam[1], rz = c.origin[2] - cam[2];
      d[o] = rx; d[o + 1] = ry; d[o + 2] = rz; d[o + 3] = c.k;
      // Exact-frustum visibility (culling only: an invisible chunk changes no pixel).
      const b = this.bounds.get(c.id);
      let v = 1;
      if (b) {
        const bx = b.centre[0] - cam[0], by = b.centre[1] - cam[1], bz = b.centre[2] - cam[2];
        for (const p of planes) if (bx * p[0] + by * p[1] + bz * p[2] < -b.radius) { v = 0; break; }
      }
      vis += v;
      d[o + 4] = v; d[o + 5] = this.harness ? 0 : c.override; d[o + 6] = 0; d[o + 7] = 0;
    }
    this.slotTex.needsUpdate = true;
    this.geometry.setDrawRange(0, this.drawList.length * INDICES);
    this.stats.visible = vis;
    // The sky shell blends with dst × transmittance and writes alpha 0 on rays that hit the sea-level
    // sphere. If it is drawn after us (three.js puts transparent materials after opaque ones) it erases
    // the ground below the horizon, so the terrain then joins the transparent list behind it.
    const after = afterSky(this.layer);
    this.mesh.renderOrder = after ? 2 : 0;
    this.mat.uniforms.gain.value = gain;
    this.mat.blending = additive ? THREE.AdditiveBlending : THREE.NoBlending;
    this.mat.transparent = additive || after;
  }
}

// Camera basis (planet frame) from the view quaternion: forward (−Z), right (+X), up (+Y).
function basis(q) {
  const [x, y, z, w] = q;
  const rot = (vx, vy, vz) => {
    const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
    return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
  };
  return { f: rot(0, 0, -1), r: rot(1, 0, 0), u: rot(0, 1, 0) };
}

// Inward normals of the four side planes of a frustum with half-angles hH (horizontal), hV (vertical).
function frustumPlanes(B, hH, hV) {
  const sh = Math.sin(hH), ch = Math.cos(hH), sv = Math.sin(hV), cv = Math.cos(hV);
  const comb = (a, sa, b, sb) => [a[0] * sa + b[0] * sb, a[1] * sa + b[1] * sb, a[2] * sa + b[2] * sb];
  return [comb(B.f, sh, B.r, -ch), comb(B.f, sh, B.r, ch), comb(B.f, sv, B.u, -cv), comb(B.f, sv, B.u, cv)];
}

// True when the planet layer's sky shell would be drawn after opaque geometry without a depth test
// (and so overwrite it): planet-frame geometry must then render after it.
export function afterSky(layer) {
  const m = layer.sky && layer.sky.mat;
  return !!(m && m.transparent && !m.depthTest);
}
