// Star-system layer (frame: system S*, unit m, ecliptic = XY, +Z north).
//
// The star is a limb-darkened disk when resolved and a flux-conserving point source when not; planets
// and the moon are Lambert spheres lit by the star when resolved and phase-correct points when not,
// cross-faded on angular size with matched total flux. Veyra's resolved disk belongs to the planet
// layer (it carries terrain, ocean and atmosphere); here Veyra exists only as a point.
import * as THREE from 'three';
import { Layer } from '../world/layer.js';
import { PointBatch } from '../render/points.js';
import { STAR, PLANETS, MOONS } from '../world/system-def.js';
import { SUN_CANDELA, blackbodyRGB } from '../core/color.js';
import { logFade } from '../engine/lod.js';

const LD_U = 0.62;   // linear limb-darkening coefficient (V band, Teff ≈ 5450 K)

const STAR_VS = /* glsl */`
precision highp float;
in vec3 position;
in vec3 normal;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform mat3 normalMatrix;
out vec3 vN;
out vec3 vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;
const STAR_FS = /* glsl */`
precision highp float;
uniform vec3 radiance;     // pre-exposed centre radiance (rgb)
uniform float u;           // limb darkening
uniform float gain;
in vec3 vN;
in vec3 vV;
out vec4 outColor;
void main() {
  float mu = max(dot(normalize(vN), normalize(vV)), 0.0);
  outColor = vec4(min(radiance * (1.0 - u * (1.0 - mu)) * gain, vec3(60000.0)), 1.0);
}`;

const BODY_VS = STAR_VS;
const BODY_FS = /* glsl */`
precision highp float;
uniform vec3 albedo;       // Lambert reflectance (rgb)
uniform vec3 sunDir;       // view space, unit
uniform float sunE;        // pre-exposed illuminance / π  (kcd/m² · exposure per unit albedo)
uniform float gain;
uniform int bands;         // giant-planet banding
uniform vec3 poleView;     // pole direction in view space
in vec3 vN;
in vec3 vV;
out vec4 outColor;
void main() {
  vec3 n = normalize(vN);
  float c = max(dot(n, sunDir), 0.0);
  vec3 a = albedo;
  if (bands == 1) {
    float lat = dot(n, poleView);
    float b = 0.5 + 0.5 * sin(lat * 23.0 + 1.3 * sin(lat * 7.0));
    a *= mix(vec3(0.82, 0.74, 0.62), vec3(1.08, 1.02, 0.92), b);
  }
  // Terminator softening (atmospheric scattering in thick atmospheres) for giants.
  if (bands == 1) c = max(c, 0.0) * smoothstep(-0.02, 0.08, dot(n, sunDir) + 0.02);
  outColor = vec4(min(a * sunE * c * gain, vec3(60000.0)), 1.0);
}`;

const RING_FS = /* glsl */`
precision highp float;
uniform vec3 sunDir;      // view space
uniform float sunE;
uniform float gain;
uniform float inner, outer;   // in planet radii
uniform vec3 planetView;      // planet centre, view space (units of planet radius)
in vec2 vUv;
in vec3 vPos;                 // view space (units of planet radius)
out vec4 outColor;
float hash(float x) { return fract(sin(x * 127.1) * 43758.5453); }
void main() {
  float r = length(vUv);
  if (r < inner || r > outer) discard;
  float x = (r - inner) / (outer - inner);
  float opt = 0.55 + 0.45 * sin(x * 61.0) * sin(x * 17.0 + 1.0) + 0.3 * (hash(floor(x * 220.0)) - 0.5);
  opt *= smoothstep(0.0, 0.04, x) * (1.0 - smoothstep(0.92, 1.0, x));
  opt *= 1.0 - 0.85 * smoothstep(0.55, 0.57, x) * (1.0 - smoothstep(0.6, 0.62, x));  // a gap
  float alpha = clamp(opt, 0.0, 0.95);
  // Planet shadow on the rings: ray from the ring point toward the sun hits the planet sphere?
  vec3 oc = vPos - planetView;
  float b = dot(oc, sunDir);
  float cc = dot(oc, oc) - 1.0;
  float h = b * b - cc;
  float lit = (h > 0.0 && -b - sqrt(h) > 0.0) ? 0.0 : 1.0;
  vec3 col = vec3(0.92, 0.86, 0.76) * 0.6 * sunE * lit * 0.5;
  outColor = vec4(min(col * alpha * gain, vec3(60000.0)), alpha * gain);
}`;
const RING_VS = /* glsl */`
precision highp float;
in vec3 position;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float radiusM;
out vec2 vUv;
out vec3 vPos;
void main() {
  vUv = position.xy;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vPos = mv.xyz / radiusM;
  gl_Position = projectionMatrix * mv;
}`;

function lambertPhase(alpha) { return (Math.sin(alpha) + (Math.PI - alpha) * Math.cos(alpha)) / Math.PI; }

export class SystemLayer extends Layer {
  constructor(U) {
    super(U, 'system', 'system');
    this.near = 10;
    this.far = 1e15;
  }

  async init() {
    const U = this.U;
    const sphere = new THREE.SphereGeometry(1, 96, 64);
    // Star.
    this.starI = STAR.luminosity * SUN_CANDELA;         // cd
    this.starColor = blackbodyRGB(STAR.teff);
    this.starMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: STAR_VS, fragmentShader: STAR_FS,
      uniforms: { radiance: { value: new THREE.Vector3() }, u: { value: LD_U }, gain: { value: 1 } },
    });
    this.star = new THREE.Mesh(sphere, this.starMat);
    this.star.frustumCulled = false;
    this.scene.add(this.star);
    this.starPoint = new PointBatch({
      positions: new Float32Array(3), intensity: new Float32Array([this.starI]), color: new Float32Array(this.starColor), radius: new Float32Array([0]),
    });
    this.scene.add(this.starPoint.points);
    // Bodies: index in the ephemeris, definition, mesh, point.
    const defs = [...PLANETS.map((p, i) => ({ ...p, idx: i + 1 })), ...MOONS.map((m, i) => ({ ...m, idx: PLANETS.length + 1 + i }))];
    const tint = { rock: [0.55, 0.5, 0.46], home: [0.42, 0.48, 0.55], giant: [1.0, 0.92, 0.78], ice: [0.62, 0.82, 0.95], moon: [0.6, 0.58, 0.55] };
    this.bodies = defs.map((d) => {
      const t = tint[d.kind];
      const lt = 0.2126 * t[0] + 0.7152 * t[1] + 0.0722 * t[2];
      const rho = (1.5 * d.albedo) / lt;   // Lambert reflectance from geometric albedo, coloured
      const albedo = t.map((c) => Math.min(0.98, c * rho));
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: BODY_VS, fragmentShader: BODY_FS,
        uniforms: { albedo: { value: new THREE.Vector3(...albedo) }, sunDir: { value: new THREE.Vector3() }, sunE: { value: 0 }, gain: { value: 1 }, bands: { value: d.kind === 'giant' ? 1 : 0 }, poleView: { value: new THREE.Vector3(0, 1, 0) } },
      });
      const mesh = new THREE.Mesh(sphere, mat);
      mesh.frustumCulled = false;
      mesh.scale.setScalar(d.radius);
      this.scene.add(mesh);
      const pt = new PointBatch({ positions: new Float32Array(3), intensity: new Float32Array(1), color: new Float32Array(albedo.map((c) => c / (0.2126 * albedo[0] + 0.7152 * albedo[1] + 0.0722 * albedo[2]))), radius: new Float32Array(1) });
      this.scene.add(pt.points);
      let ring = null;
      if (d.rings) {
        const rg = new THREE.RingGeometry(d.rings.inner * d.radius, d.rings.outer * d.radius, 256, 1);
        // RingGeometry lies in XY; keep positions in metres, uv from position / radius in shader.
        const rmat = new THREE.RawShaderMaterial({
          glslVersion: THREE.GLSL3, vertexShader: RING_VS.replace('vUv = position.xy;', 'vUv = position.xy / radiusM;'), fragmentShader: RING_FS,
          uniforms: { sunDir: { value: new THREE.Vector3() }, sunE: { value: 0 }, gain: { value: 1 }, inner: { value: d.rings.inner }, outer: { value: d.rings.outer }, planetView: { value: new THREE.Vector3() }, radiusM: { value: d.radius } },
          side: THREE.DoubleSide, transparent: true, depthWrite: false,
          blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        });
        ring = new THREE.Mesh(rg, rmat);
        ring.frustumCulled = false;
        ring.rotation.set(0.42, 0.1, 0);  // ring plane = equator, tilted 24° to the orbit
        this.scene.add(ring);
      }
      return { def: d, mat, mesh, pt, ring, albedo, isVeyra: d.name === 'Veyra' };
    });
    U.probes.system = () => this.bodies.map((b) => ({ name: b.def.name, gainMesh: b.gainMesh, gainPt: b.gainPt }));
  }

  update(ctx, view) {
    const U = this.U;
    const eph = U.eph;
    const cam = view.pos;
    const h = ctx.height, ppr = h / (2 * Math.tan((view.fov * Math.PI) / 360));
    const ps = eph.position(0);
    this.starPos = ps;
    const ds = Math.hypot(ps[0] - cam[0], ps[1] - cam[1], ps[2] - cam[2]);
    const starPx = (STAR.radius / ds) * ppr;
    this.starDisk = ctx.lod.decide('system.starDisk', () => logFade(starPx, 1.5, 3.5));
    for (const b of this.bodies) {
      const p = eph.position(b.def.idx);
      b.pos = p;
      const d = Math.hypot(p[0] - cam[0], p[1] - cam[1], p[2] - cam[2]);
      const px = (b.def.radius / d) * ppr;
      const k = `system.${b.def.name}`;
      b.gainMesh = b.isVeyra ? 0 : ctx.lod.decide(k, () => logFade(px, 1.5, 3.5));
      // Veyra's resolved disk comes from the planet layer, which fades in over the same range.
      b.gainPt = b.isVeyra ? 1 - ctx.lod.decide('planet.disk', () => logFade(px, 1.5, 3.5)) : 1 - b.gainMesh;
    }
    // Near plane: well inside the nearest rendered surface.
    let nearest = ds - STAR.radius;
    for (const b of this.bodies) if (!b.isVeyra) nearest = Math.min(nearest, Math.hypot(b.pos[0] - cam[0], b.pos[1] - cam[1], b.pos[2] - cam[2]) - b.def.radius * 2.4);
    this.near = Math.max(1, nearest * 0.5);
  }

  prepare(ctx, view) {
    super.prepare(ctx, view);
    const cam = view.pos, h = ctx.height;
    const ex = view.exposure;
    const ps = this.starPos;
    // Star disk: centre radiance from I = L_c π R² (1 − u/3).
    const Lc = this.starI / (Math.PI * STAR.radius ** 2 * (1 - LD_U / 3)) * 1e-3 * ex;
    this.starMat.uniforms.radiance.value.set(...this.starColor.map((c) => c * Lc));
    this.starMat.uniforms.gain.value = this.starDisk;
    this.star.position.set(ps[0] - cam[0], ps[1] - cam[1], ps[2] - cam[2]);
    this.star.scale.setScalar(STAR.radius);
    this.star.visible = this.starDisk > 0;
    this.starPoint.origin = ps;
    this.starPoint.place(view, h, { near: this.near });
    this.starPoint.u.gain.value = 1 - this.starDisk;
    const viewInv = this.camera.matrixWorldInverse;
    const tmp = new THREE.Vector3();
    for (const b of this.bodies) {
      const p = b.pos;
      const rel = [p[0] - cam[0], p[1] - cam[1], p[2] - cam[2]];
      const toStar = [ps[0] - p[0], ps[1] - p[1], ps[2] - p[2]];
      const r2 = toStar[0] ** 2 + toStar[1] ** 2 + toStar[2] ** 2;
      const E = this.starI / r2;                      // lux at the body
      const sunE = (E / Math.PI) * 1e-3 * ex;
      const sd = tmp.set(toStar[0], toStar[1], toStar[2]).normalize().transformDirection(viewInv);
      b.mesh.position.set(rel[0], rel[1], rel[2]);
      b.mesh.visible = b.gainMesh > 0;
      const u = b.mat.uniforms;
      u.sunDir.value.copy(sd);
      u.sunE.value = sunE;
      u.gain.value = b.gainMesh;
      u.poleView.value.set(0, 0, 1).transformDirection(viewInv);
      // Point: Lambert-sphere phase law, I = p E R² Φ(α); p = (2/3)ρ.
      const dc = Math.hypot(...rel), dsn = Math.sqrt(r2);
      const cosA = -(rel[0] * toStar[0] + rel[1] * toStar[1] + rel[2] * toStar[2]) / (dc * dsn);
      const alpha = Math.acos(Math.max(-1, Math.min(1, cosA)));
      const lumAlb = 0.2126 * b.albedo[0] + 0.7152 * b.albedo[1] + 0.0722 * b.albedo[2];
      const I = (2 / 3) * lumAlb * E * b.def.radius ** 2 * lambertPhase(alpha);
      b.pt.geometry.attributes.intensity.array[0] = I;
      b.pt.geometry.attributes.intensity.needsUpdate = true;
      b.pt.origin = p;
      b.pt.place(view, h, { near: this.near });
      b.pt.u.gain.value = b.gainPt;
      if (b.ring) {
        b.ring.position.copy(b.mesh.position);
        b.ring.visible = b.gainMesh > 0 || b.gainPt > 0;
        const ru = b.ring.material.uniforms;
        ru.sunDir.value.copy(sd);
        ru.sunE.value = sunE;
        ru.gain.value = Math.max(b.gainMesh, 0);
        ru.planetView.value.set(rel[0], rel[1], rel[2]).applyMatrix4(viewInv).multiplyScalar(1 / b.def.radius);
      }
    }
  }
}
