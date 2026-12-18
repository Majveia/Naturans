// Veyra's weather: a procedural cloud field (cube map, baked once on the GPU) and the cloud deck that
// draws it (part of the planet layer, owned by the sky renderer).
//
// Field (planet frame, +Z spin axis), stored as a smooth "potential" so the deck can threshold it per
// pixel with detail noise: crisp cloud edges at every distance from a 512² bake. The bake holds only
// wavelengths ≥ ~3 texels (≈ 50 km); finer structure comes from the deck's footprint-filtered noise.
//   r: cloud potential (cloud where > 0.5)   g: optical-depth scale (× 60)   b: top height (× 12 km)
// Regimes by latitude: an ITCZ of convective clusters near 6°N, dry subtropical highs, mid-latitude
// storm tracks with frontal bands and cyclone spirals (counter-clockwise in the north), polar stratus,
// a few tropical cyclones; the coast around the town is kept clear (the descent is in clear air).
// The same map shadows the ground (cloudShadow() in atmosphere.js, through sunTransmittance()).
//
// The deck is a sphere at 2 km. Lighting: two-stream reflectance of the layer under direct sunlight
// (transmittance + planet shadow at the cloud top) and skylight. Aerial perspective: inside the
// atmosphere the deck applies aerial() itself; from space the sky pass applies it per pixel over the
// disk afterwards (to the sea-level sphere), so the deck pre-compensates the 2 km of air below it.
import * as THREE from 'three';
import { ATMO } from '../atmosphere.js';
import { COMMON } from './common.js';

export const CLOUD_R = ATMO.R + 0.5 * (ATMO.cloudBase + ATMO.cloudTop);
const SIZE = 512;
const KINDS = { cumulus: 0, stratus: 1, cirrus: 2 };
// Deck detail noise per kind: amplitude, anisotropic scale (planet frame; z = spin axis).
const DETAIL = [[0.1, 1, 1, 1], [0.05, 1, 1, 1.5], [0.08, 0.5, 0.5, 3.0]];
const CONTRAST = [2.2, 1.6, 1.8];

// Gradient noise (pcg3d hash), value range ≈ [-1, 1].
export const NOISE_GLSL = /* glsl */`
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 grad3(vec3 c) {
  uvec3 h = pcg3d(uvec3(ivec3(c) + 32768));
  return vec3(h) * (2.0 / 4294967295.0) - 1.0;
}
float gnoise(vec3 p) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(grad3(i), f);
  float n100 = dot(grad3(i + vec3(1, 0, 0)), f - vec3(1, 0, 0));
  float n010 = dot(grad3(i + vec3(0, 1, 0)), f - vec3(0, 1, 0));
  float n110 = dot(grad3(i + vec3(1, 1, 0)), f - vec3(1, 1, 0));
  float n001 = dot(grad3(i + vec3(0, 0, 1)), f - vec3(0, 0, 1));
  float n101 = dot(grad3(i + vec3(1, 0, 1)), f - vec3(1, 0, 1));
  float n011 = dot(grad3(i + vec3(0, 1, 1)), f - vec3(0, 1, 1));
  float n111 = dot(grad3(i + vec3(1, 1, 1)), f - vec3(1, 1, 1));
  return 1.6 * mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
float fbm(vec3 p, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    s += a * gnoise(p);
    p = p * 2.03 + vec3(17.1, -9.3, 5.7);
    a *= 0.5;
  }
  return s;
}`;

const GEN_VS = /* glsl */`
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const GEN_FS = /* glsl */`
precision highp float;
uniform int face;
uniform float size;
uniform vec3 townDir;
uniform float bias;      // added to the potential: sets the global cover (calibrated, see calibrate())
uniform int kind;        // 0 cumulus (convective + cyclones), 1 stratus (broad decks), 2 cirrus (thin streaks)
uniform float contrast;  // steepens the potential about the 0.5 threshold (1 while calibrating), so the
                         // deck's detail noise frays the cloud edges instead of speckling broad areas
out vec4 o;
${NOISE_GLSL}
// GL cube-map face orientation: texel (s, t) of face → direction.
vec3 faceDir(vec2 fc) {
  vec2 st = fc / size * 2.0 - 1.0;
  float sc = st.x, tc = st.y;
  if (face == 0) return vec3(1.0, -tc, -sc);
  if (face == 1) return vec3(-1.0, -tc, sc);
  if (face == 2) return vec3(sc, 1.0, tc);
  if (face == 3) return vec3(sc, -1.0, -tc);
  if (face == 4) return vec3(sc, -tc, 1.0);
  return vec3(-sc, -tc, -1.0);
}
float h11(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
// Logarithmic-spiral cloud bands around a centre c (unit vector); hemisphere sets the sense of turn.
// stretch elongates the envelope toward azimuth tailAz (local east = 0, north = π/2): comma clouds.
float spiral(vec3 d, vec3 c, float r0, float arms, float wind, float eye, float seed, float stretch, float tailAz) {
  float cd = dot(d, c);
  if (cd < 0.6) return 0.0;
  vec3 e = normalize(cross(vec3(0.0, 0.0, 1.0), c));
  vec3 nn = cross(c, e);
  vec3 v = d - c * cd;
  float rho = max(length(v), 1e-5);
  float th = atan(dot(v, nn), dot(v, e));
  float sense = c.z >= 0.0 ? 1.0 : -1.0;
  float ph = arms * (th + sense * wind * log(rho / r0)) + 1.6 * fbm(d * 16.0 + seed, 3);
  float band = pow(0.5 + 0.5 * cos(ph), 1.4);
  float el = 1.0 + stretch * (0.5 + 0.5 * cos(th - tailAz));
  float env = exp(-pow(rho / (r0 * el), 2.0));
  float core = exp(-pow(rho / (0.3 * r0), 2.0));
  float eyeHole = eye > 0.0 ? 1.0 - exp(-pow(rho / eye, 2.0)) : 1.0;
  return (env * band + 0.7 * core) * eyeHole;
}
void main() {
  vec3 d = normalize(faceDir(gl_FragCoord.xy));
  float latd = degrees(asin(clamp(d.z, -1.0, 1.0)));
  float alat = abs(latd);
  float lon = atan(d.y, d.x);
  // Domain warp, zonally stretched (jet streams shear structures east–west).
  vec3 q = d * 2.1;
  vec3 wv = vec3(fbm(q + vec3(1.3, 4.1, 2.2), 4), fbm(q + vec3(7.7, 0.4, 5.9), 4), fbm(q + vec3(3.1, 8.8, 0.6), 4));
  vec3 w = d * vec3(2.4, 2.4, 4.2) + 0.55 * wv;
  float large = fbm(w, 5);
  float meso = fbm(d * vec3(11.0, 11.0, 16.0) + 1.7 * wv, 3);
  float itcz = exp(-pow((latd - 6.0) / 7.0, 2.0));
  float subtrop = exp(-pow((alat - 25.0) / 8.0, 2.0));
  float storm = exp(-pow((alat - 50.0) / 9.0, 2.0));
  float polar = smoothstep(62.0, 76.0, alat);
  // Synoptic waves break the storm tracks into separate systems (wavenumber 6).
  float wave = cos(6.0 * lon + 2.5 * wv.x + (latd > 0.0 ? 0.0 : 1.7));
  float pot = 0.34 + 0.10 * storm * wave - 0.16 * subtrop + 0.02 * itcz + 0.14 * polar + 0.40 * large + 0.11 * meso;
  // ITCZ: organised convective clusters (300–600 km) with embedded cells.
  float clus = smoothstep(0.02, 0.32, fbm(d * 13.0 + 1.5 * wv, 3));
  float cells = smoothstep(0.05, 0.4, fbm(d * 34.0 + 2.0 * wv, 2));
  float conv = itcz * clus * (0.6 + 0.4 * cells);
  pot += itcz * (0.5 * clus * (0.55 + 0.45 * cells) - 0.10);
  // Extratropical cyclones at the wave crests: comma clouds, counter-clockwise in the north.
  float cyc = 0.0;
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float hemi = i < 6 ? 1.0 : -1.0;
    float k = mod(fi, 6.0);
    float la = radians(hemi * (44.0 + 14.0 * h11(fi * 7.3)));
    float lo = (6.2831853 * (k + 0.5 * h11(fi * 3.7)) - 2.5 * 0.3 - (hemi > 0.0 ? 0.0 : 1.7)) / 6.0;
    vec3 c = vec3(cos(la) * cos(lo), cos(la) * sin(lo), sin(la));
    float tail = hemi > 0.0 ? -1.15 : 1.15;
    cyc = max(cyc, (0.42 + 0.3 * h11(fi * 5.7)) * spiral(d, c, 0.13 + 0.07 * h11(fi * 2.9), 1.0, 1.7, 0.0, fi, 1.6, tail));
  }
  // Tropical cyclones: tight spirals with an eye.
  float trop = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i) + 20.0;
    float hemi = i == 1 ? -1.0 : 1.0;
    float la = radians(hemi * (13.0 + 9.0 * h11(fi * 7.3)));
    float lo = 6.2831853 * h11(fi * 11.9);
    vec3 c = vec3(cos(la) * cos(lo), cos(la) * sin(lo), sin(la));
    // Central dense overcast (~250 km) around the eye, and the rain bands.
    float a = length(d - c);
    float cdo = exp(-pow(a / 0.024, 2.0)) * (1.0 - exp(-pow(a / 0.0045, 2.0)));
    trop = max(trop, spiral(d, c, 0.065, 2.0, 2.2, 0.005, fi, 0.0, 0.0) + 0.8 * cdo);
  }
  pot += cyc + 0.8 * trop;
  float tauS = clamp(0.2 + 0.25 * storm + 0.7 * conv + 0.6 * trop + 0.35 * cyc, 0.08, 1.0);
  float top = clamp(0.18 + 0.3 * storm + 0.65 * conv + 0.6 * trop + 0.2 * cyc, 0.12, 1.0);
  if (kind == 1) {
    // Stratus: broad, smooth decks (marine layers, warm-front overcast); little convection.
    pot = 0.36 + 0.06 * storm * wave - 0.08 * subtrop + 0.16 * polar + 0.5 * large + 0.05 * meso + 0.7 * cyc + 0.5 * trop;
    tauS = clamp(0.28 + 0.15 * storm + 0.3 * cyc + 0.4 * trop, 0.15, 0.8);
    top = clamp(0.12 + 0.1 * storm + 0.3 * trop, 0.1, 0.6);
  } else if (kind == 2) {
    // Cirrus: thin ice streaks drawn out along the jets, plus the cyclones' shields.
    float streak = fbm(d * vec3(3.0, 3.0, 11.0) + 1.4 * wv, 4);
    pot = 0.37 + 0.42 * streak + 0.18 * large + 0.06 * storm - 0.05 * subtrop + 0.45 * cyc + 0.6 * trop;
    tauS = clamp(0.05 + 0.08 * storm + 0.25 * cyc + 0.5 * trop, 0.04, 0.7);
    top = clamp(0.75 + 0.2 * storm, 0.6, 1.0);
  }
  pot = 0.5 + (pot + bias - 0.5) * contrast;
  // Clear coastal air around the town (the descent and the street are under a clear dusk sky).
  float dt = acos(clamp(dot(d, townDir), -1.0, 1.0));
  pot -= 0.7 * (1.0 - smoothstep(0.028, 0.085, dt));
  o = vec4(clamp(pot, 0.0, 1.0), tauS, top, 1.0);
}`;

const DECK_VS = /* glsl */`
precision highp float;
in vec3 position;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
out vec3 vRel;
void main() {
  vec3 rel = (modelMatrix * vec4(position, 1.0)).xyz;
  vRel = rel;
  gl_Position = projectionMatrix * viewMatrix * vec4(rel, 1.0);
}`;

const DECK_FS = COMMON + NOISE_GLSL + /* glsl */`
uniform float gain;
uniform float pixAng;      // radians per pixel
uniform vec3 cloudTint;    // reflectance tint (art direction)
uniform vec4 cloudDetail;  // x: detail amplitude, yzw: anisotropic scale of the detail noise (planet frame)
in vec3 vRel;
out vec4 outColor;
const float RC = ${CLOUD_R.toFixed(1)};
float detail(vec3 p, float foot) {
  float s = 0.0, amp = cloudDetail.x, k = 1.0 / 60000.0;
  for (int i = 0; i < 6; i++) {
    float lam = 1.0 / k;
    float fade = 1.0 - smoothstep(0.18, 0.45, foot / lam);
    if (fade <= 0.0) break;
    s += amp * fade * gnoise(p * k * cloudDetail.yzw);
    k *= 2.37; amp *= 0.58;
  }
  return s;
}
void main() {
  vec3 rd = normalize(vRel);
  float rc = length(camPlanet);
  vec2 h = raySphere(camPlanet, rd, RC);
  float t = rc > RC ? h.x : h.y;
  if (t <= 0.0 || t > 1e29) discard;
  // From below, rays that meet the ground first never reach the deck.
  if (rc < RC) { vec2 g = raySphere(camPlanet, rd, A_R); if (g.x > 0.0 && g.x < t) discard; }
  vec3 p = camPlanet + rd * t;
  vec3 n = p / RC;
  vec4 c = texture(cloudMap, n);
  float foot = t * pixAng;
  float det = detail(p, foot);
  float pot = c.r + det;
  float w = 0.035 + clamp(foot / 60000.0, 0.0, 0.25);
  float cov = smoothstep(0.5 - w, 0.5 + w, pot);
  if (cov < 0.003) discard;
  // Optical depth: thin at the edges, thick in the cores, with turret-scale texture from the detail.
  float tau = c.g * 60.0 * (0.35 + 0.65 * smoothstep(0.5, 0.8, pot)) * (0.55 + 0.9 * smoothstep(-0.12, 0.12, det));
  float alpha = cov * (1.0 - exp(-tau));
  // Two-stream reflectance (g = 0.85) under direct sun at the deck top + skylight.
  float mu = dot(n, sunDir);
  vec3 Tsun = sunTrans(RC, mu);
  float Rc = 0.15 * tau / (2.0 + 0.15 * tau);
  float lit = max((mu + 0.08) / 1.08, 0.0);
  vec3 E = Tsun * lit + skyAmbient(mu, RC - A_R);
  vec3 L = E * (Rc / PI) * cloudTint;
  vec3 col;
  if (atmoAPParams.w > 0.5) {
    // Camera in space: the sky pass will apply aerial perspective down to the sea-level sphere;
    // undo the attenuation of the air between the deck and the ground along this ray.
    vec2 g = raySphere(camPlanet, rd, A_R);
    float tg = (g.x > 0.0 && g.x < 1e29) ? g.x : t;
    vec3 pg = camPlanet + rd * tg;
    vec3 Tg = transToTop(length(pg), dot(normalize(pg), -rd));
    vec3 Tc = transToTop(RC, dot(n, -rd));
    float Tcg = clamp(dot(Tg / max(Tc, vec3(1e-6)), vec3(0.2126, 0.7152, 0.0722)), 0.05, 1.0);
    col = L / Tcg;
  } else {
    vec3 tr;
    vec3 ins = aerial(rd * t, tr);
    col = L * tr + ins;
  }
  outColor = vec4(min(col * sunE * alpha * gain, vec3(60000.0)), alpha * gain);
}`;

export class CloudRenderer {
  constructor(layer, shared) { this.layer = layer; this.shared = shared; }

  init(renderer) {
    const T = this.layer.U.terrain;
    const tc = T.townLocalToPlanet(0, 0, 0);
    const tl = Math.hypot(...tc);
    this.townDir = new THREE.Vector3(tc[0] / tl, tc[1] / tl, tc[2] / tl);
    this.renderer = renderer;
    this.params = { cover: 0.42, kind: 'cumulus', tint: [1, 1, 1] };
    this.gen = this.makeGenerator();
    this.rt = new THREE.WebGLCubeRenderTarget(SIZE, {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
    });
    this.shared.cloudMap.value = this.rt.texture;
    this.shared.cloudParams.value.set(1, 0.85, 0, 0);
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: DECK_VS, fragmentShader: DECK_FS,
      uniforms: {
        ...this.shared, gain: { value: 1 }, pixAng: { value: 1e-3 },
        cloudTint: { value: new THREE.Vector3(1, 1, 1) }, cloudDetail: { value: new THREE.Vector4(0.1, 1, 1, 1) },
      },
      transparent: true, depthWrite: false, depthTest: true, side: THREE.FrontSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    // Proxy geometry for the ray-traced deck: fine near the deck (its depth is tested against the
    // terrain), coarse from far away, inflated so the flat facets still enclose the deck sphere.
    this.geoNear = new THREE.SphereGeometry(CLOUD_R * 1.0004, 256, 160);
    this.geoFar = new THREE.SphereGeometry((CLOUD_R * 1.0004) / (Math.cos(Math.PI / 64) * Math.cos(Math.PI / 80)), 64, 40);
    this.mesh = new THREE.Mesh(this.geoNear, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.layer.scene.add(this.mesh);
    this.baked = null;
    this.setParams(this.params);
  }

  // Art direction: { cover (global cloud fraction), kind ('cumulus' | 'stratus' | 'cirrus'), tint [3] }.
  // Re-bakes the field only when cover or kind change.
  setParams({ cover = 0.42, kind = 'cumulus', tint = [1, 1, 1] } = {}) {
    const k = KINDS[kind] ?? 0;
    this.params = { cover, kind, tint };
    this.mat.uniforms.cloudTint.value.set(tint[0], tint[1], tint[2]);
    this.mat.uniforms.cloudDetail.value.set(...DETAIL[k]);
    const key = `${k}:${cover.toFixed(3)}`;
    if (this.baked === key) return;
    const bias = this.calibrate(k, cover);
    this.bake(this.rt, SIZE, k, bias, CONTRAST[k]);
    this.baked = key;
    this.bias = bias;
  }

  makeGenerator() {
    const mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: GEN_VS, fragmentShader: GEN_FS,
      uniforms: { face: { value: 0 }, size: { value: SIZE }, townDir: { value: this.townDir }, bias: { value: 0 }, kind: { value: 0 }, contrast: { value: 1 } },
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const quad = new THREE.Mesh(g, mat);
    quad.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(quad);
    return { mat, scene, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
  }

  bake(rt, size, kind, bias, contrast = 1) {
    const r = this.renderer, G = this.gen;
    G.mat.uniforms.size.value = size;
    G.mat.uniforms.contrast.value = contrast;
    G.mat.uniforms.kind.value = kind;
    G.mat.uniforms.bias.value = bias;
    const prev = r.getRenderTarget();
    for (let f = 0; f < 6; f++) {
      G.mat.uniforms.face.value = f;
      r.setRenderTarget(rt, f);
      r.render(G.scene, G.cam);
    }
    r.setRenderTarget(prev);
  }

  // Bias that makes the potential exceed 0.5 on exactly `cover` of the sphere: bake a 64² field,
  // read it back and take the solid-angle-weighted quantile.
  calibrate(kind, cover) {
    const n = 64;
    const rt = new THREE.WebGLCubeRenderTarget(n, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: false });
    this.bake(rt, n, kind, 0);
    const hist = new Float64Array(256);
    const buf = new Uint8Array(n * n * 4);
    let total = 0;
    for (let f = 0; f < 6; f++) {
      this.renderer.readRenderTargetPixels(rt, 0, 0, n, n, buf, f);
      for (let y = 0; y < n; y++) {
        const t = ((y + 0.5) / n) * 2 - 1;
        for (let x = 0; x < n; x++) {
          const s = ((x + 0.5) / n) * 2 - 1;
          const w = 1 / (1 + s * s + t * t) ** 1.5;
          hist[buf[(y * n + x) * 4]] += w;
          total += w;
        }
      }
    }
    rt.dispose();
    const target = Math.min(Math.max(cover, 0), 1) * total;
    let acc = 0, v = 255;
    for (; v > 0; v--) { acc += hist[v]; if (acc >= target) break; }
    return 0.5 - v / 255;
  }

  prepare(ctx, view, gain) {
    const cam = view.pos;
    const r = Math.hypot(cam[0], cam[1], cam[2]);
    this.mesh.position.set(-cam[0], -cam[1], -cam[2]);
    this.mesh.geometry = r - CLOUD_R > 400e3 ? this.geoFar : this.geoNear;
    this.mat.side = r > CLOUD_R * 1.0004 ? THREE.FrontSide : THREE.BackSide;
    this.mat.uniforms.gain.value = gain;
    this.mat.uniforms.pixAng.value = (2 * Math.tan((view.fov * Math.PI) / 360)) / ctx.height;
  }
}
