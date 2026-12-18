// CDLOD terrain + water renderer for Veyra (part of the planet layer).
//
// Chunks come from src/planet/chunks.js (heights = the physics' finest-grid vertices). Selection is a
// pure function of the camera position; per-vertex morphing makes splits/merges invisible.
import * as THREE from 'three';
import { LEVELS, nodeBounds, buildChunk, chunkIndex, nodeKey, FACE_ARC } from '../chunks.js';
import { COMMON } from './common.js';

const LAMBDA = 2.1;           // CDLOD range factor (range = λ × node edge)
const MORPH_START = 0.72;     // morph begins at this fraction of the range

const TERRAIN_VS = COMMON + /* glsl */`
in vec3 position;
in vec3 morph;
in vec3 normal;
in vec3 mnormal;
in vec2 hgt;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 morphRange;      // start, end (m)
uniform float flatten;        // 1 = water pass
out vec3 vN;
out vec3 vRel;
out float vH;
out vec3 vIns;
out vec3 vTr;
out vec2 vTown;
void main() {
  vec3 rel0 = (modelMatrix * vec4(position, 1.0)).xyz;
  float d = length(rel0);
  float k = clamp((d - morphRange.x) / (morphRange.y - morphRange.x), 0.0, 1.0);
  vec3 p = mix(position, morph, k);
  vec3 n = normalize(mix(normal, mnormal, k));
  float h = mix(hgt.x, hgt.y, k);
  vec3 rel = (modelMatrix * vec4(p, 1.0)).xyz;
  vec3 pp = camPlanet + rel;
  vec3 up = normalize(pp);
  // Water pass: the surface sits at sea level; vH carries the sea-bed height (negative = depth).
  if (flatten > 0.5) { rel -= up * h; n = up; }
  vRel = rel;
  vN = n;
  vH = h;
  // Aerial perspective camera → vertex.
  float dist = length(rel);
  vec3 rd = rel / max(dist, 1e-3);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  float t0 = max(ta.x, 0.0);
  vec3 tr = vec3(1.0);
  vIns = dist > t0 ? inscatter(camPlanet, rd, t0, dist, sunDir, 6, tr) : vec3(0.0);
  vTr = tr;
  vec3 tl = townOff + rel;
  vTown = vec2(dot(tl, townBasis[0]), dot(tl, townBasis[1]));
  gl_Position = projectionMatrix * viewMatrix * vec4(rel, 1.0);
}`;

const TERRAIN_FS = COMMON + /* glsl */`
uniform float flatten;
uniform float gain;
in vec3 vN;
in vec3 vRel;
in float vH;
in vec3 vIns;
in vec3 vTr;
in vec2 vTown;
out vec4 outColor;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec3 pp = camPlanet + vRel;
  vec3 up = normalize(pp);
  vec3 n = normalize(vN);
  float slope = 1.0 - dot(n, up);
  float sinElev = dot(up, sunDir);
  vec3 Ts = sunTransmittance(pp, sunDir);
  vec3 Esun = sunE * Ts * max(dot(n, sunDir), 0.0);
  vec3 Esky = sunE * skyAmbient(sinElev) * (0.55 + 0.45 * dot(n, up));
  vec2 tm = (vTown - townMapRect.xy) * townMapRect.zw;
  vec4 town = (tm.x > 0.0 && tm.x < 1.0 && tm.y > 0.0 && tm.y < 1.0) ? texture(townMap, tm) : vec4(0.0);
  vec3 col;
  if (flatten > 0.5) {
    // Water: dark body + Fresnel sky + sun glint (GGX, rough).
    vec3 v = -normalize(vRel);
    float cosv = max(dot(v, up), 0.0);
    float F = 0.02 + 0.98 * pow(1.0 - cosv, 5.0);
    vec3 hv = normalize(v + sunDir);
    float a2 = artSeaRough * artSeaRough;
    float nh = max(dot(up, hv), 0.0);
    float D = a2 / (3.14159 * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
    vec3 skyRad = sunE * skyAmbient(sinElev) / 3.14159 * 1.4;
    // Water body: shallow (sand/reef showing through) to deep over the first tens of metres.
    vec3 body = mix(artSeaShallow, artSeaDeep, 1.0 - exp(-max(-vH, 0.0) / 14.0));
    col = body * (Esky + Esun) / 3.14159 + F * skyRad + sunE * Ts * D * F * 0.25 * step(0.0, sinElev);
  } else {
    // Ground albedo (art direction): vegetation wetter low / drier high, scrub, rock on slopes, sand by
    // the sea, snow on the high range.
    float hn = hash12(floor(vTown * 0.25)) * 0.12;
    vec3 grass = mix(artVeg, artVegDry, smoothstep(80.0, 700.0, vH));
    vec3 scrub = artScrub;
    vec3 rock = artRock;
    vec3 sand = artSand;
    vec3 snow = artSnow;
    col = mix(scrub, grass, 0.55 + hn);
    col = mix(col, rock, smoothstep(0.08, 0.22, slope));
    col = mix(sand, col, smoothstep(2.0, 9.0, vH));
    col = mix(col, snow, smoothstep(3300.0, 3900.0, vH + 400.0 * (1.0 - slope)) * (1.0 - smoothstep(0.25, 0.45, slope)));
    // Town: plateau ground (packed dirt), roads (asphalt), lamp light pools.
    col = mix(col, vec3(0.13, 0.115, 0.1), town.b);
    col = mix(col, vec3(0.045, 0.045, 0.048), town.r);
    col = col * (Esun + Esky) / 3.14159 + col * town.g * lampLux * artLights;
  }
  vec3 L = col * vTr + vIns * sunE;
  outColor = vec4(min(L * gain, vec3(60000.0)), 1.0);
}`;

export class TerrainRenderer {
  constructor(layer, shared) {
    this.layer = layer;
    this.T = layer.U.terrain;
    this.shared = shared;
    this.cache = new Map();
    this.maxCache = 900;
    this.selected = [];
  }

  init() {
    const T = this.T;
    this.index = new THREE.BufferAttribute(chunkIndex(), 1);
    this.ranges = [];
    for (let k = 0; k <= LEVELS; k++) this.ranges.push(LAMBDA * T.R * (FACE_ARC / 2 ** k));
    this.terrainMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: TERRAIN_VS, fragmentShader: TERRAIN_FS,
      uniforms: { ...this.shared, morphRange: { value: new THREE.Vector2(1, 2) }, flatten: { value: 0 }, gain: { value: 1 } },
    });
    this.waterMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: TERRAIN_VS, fragmentShader: TERRAIN_FS,
      uniforms: { ...this.shared, morphRange: { value: new THREE.Vector2(1, 2) }, flatten: { value: 1 }, gain: { value: 1 } },
    });
    this.group = new THREE.Group();
    this.layer.scene.add(this.group);
  }

  // ---- LOD selection (a pure function of the camera position) ------------------------------------
  selectNodes(cam) {
    const T = this.T, out = [];
    const dc = Math.hypot(...cam);
    const Rmin = T.R - 4600, Rmax = T.R + 9200;
    const visAng = Math.acos(Math.min(1, Rmin / Math.max(dc, Rmin + 1))) + Math.acos(Rmin / Rmax);
    const cd = cam.map((c) => c / dc);
    const visit = (face, k, x, y) => {
      const b = nodeBounds(T, face, k, x, y);
      // Horizon cull: the node's cap lies entirely beyond the visible cap.
      const ang = Math.acos(Math.max(-1, Math.min(1, b.dir[0] * cd[0] + b.dir[1] * cd[1] + b.dir[2] * cd[2])));
      if (ang - b.angle > visAng) return;
      const dist = Math.max(0, Math.hypot(cam[0] - b.centre[0], cam[1] - b.centre[1], cam[2] - b.centre[2]) - b.radius);
      if (k < LEVELS && dist < this.ranges[k + 1] && out.length < 2000) {
        for (let c = 0; c < 4; c++) visit(face, k + 1, 2 * x + (c & 1), 2 * y + (c >> 1));
      } else {
        out.push({ face, k, x, y });
      }
    };
    for (let f = 0; f < 6; f++) visit(f, 0, 0, 0);
    return out;
  }

  getChunk(n) {
    const key = nodeKey(n.face, n.k, n.x, n.y);
    let c = this.cache.get(key);
    if (c) { this.cache.delete(key); this.cache.set(key, c); return c; }
    const d = buildChunk(this.T, n.face, n.k, n.x, n.y);
    const g = new THREE.BufferGeometry();
    g.setIndex(this.index);
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('morph', new THREE.BufferAttribute(d.mor, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.nor, 3));
    g.setAttribute('mnormal', new THREE.BufferAttribute(d.mnor, 3));
    g.setAttribute('hgt', new THREE.BufferAttribute(d.hgt, 2));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(...d.bound.centre), d.bound.radius);
    const range = this.ranges[n.k];
    const mesh = new THREE.Mesh(g, this.terrainMat);
    const mr = new THREE.Vector2(range * MORPH_START, range);
    mesh.onBeforeRender = () => { this.terrainMat.uniforms.morphRange.value.copy(mr); this.terrainMat.uniformsNeedUpdate = true; };
    let water = null;
    if (d.hmin < 0) {
      water = new THREE.Mesh(g, this.waterMat);
      water.onBeforeRender = () => { this.waterMat.uniforms.morphRange.value.copy(mr); this.waterMat.uniformsNeedUpdate = true; };
    }
    c = { key, origin: d.origin, mesh, water, k: n.k };
    this.cache.set(key, c);
    if (this.cache.size > this.maxCache) {
      for (const [k2, old] of this.cache) {
        if (old.inUse) continue;
        old.mesh.geometry.dispose();
        this.cache.delete(k2);
        if (this.cache.size <= this.maxCache * 0.8) break;
      }
    }
    return c;
  }

  update(ctx, view) {
    const sel = ctx.lod.decide('planet.nodes', () => this.selectNodes(view.pos));
    for (const c of this.cache.values()) c.inUse = false;
    this.selected = sel.map((n) => { const c = this.getChunk(n); c.inUse = true; return c; });
  }

  prepare(ctx, view, gain, additive) {
    const cam = view.pos;
    const g = this.group;
    g.clear();
    // The sky shell blends with dst × transmittance and writes alpha 0 on rays that hit the sea-level
    // sphere. If it is drawn after us (three.js puts transparent materials after opaque ones) it erases
    // the ground below the horizon, so the terrain then joins the transparent list behind it.
    const after = afterSky(this.layer);
    for (const c of this.selected) {
      c.mesh.position.set(c.origin[0] - cam[0], c.origin[1] - cam[1], c.origin[2] - cam[2]);
      c.mesh.renderOrder = after ? 2 : 0;
      g.add(c.mesh);
      if (c.water) { c.water.position.copy(c.mesh.position); c.water.renderOrder = after ? 3 : 0; g.add(c.water); }
    }
    for (const m of [this.terrainMat, this.waterMat]) {
      m.uniforms.gain.value = gain;
      m.blending = additive ? THREE.AdditiveBlending : THREE.NoBlending;
      m.transparent = additive || after;
    }
  }
}

// True when the planet layer's sky shell would be drawn after opaque geometry without a depth test
// (and so overwrite it): planet-frame geometry must then render after it.
export function afterSky(layer) {
  const m = layer.sky && layer.sky.mat;
  return !!(m && m.transparent && !m.depthTest);
}
