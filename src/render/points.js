// Flux-conserving point sprites, shared by every scale layer.
//
// Each point is a light source with luminous intensity I (candela), a linear-sRGB colour normalised to
// luminance 1, and a physical radius. The illuminance at the camera is E = I / d² (lux). That flux is
// spread over a Gaussian footprint whose integral over the pixel grid is 1, so total flux is conserved
// whether the source covers one pixel (PSF-limited, sigma >= psfSigma) or many (resolved: sigma grows
// as radius/d, surface brightness then constant as for a real extended object).
//
// Units. Positions are in LAYER units relative to the batch origin (the Points object's position is
// set camera-relative in float64 by the layer, so large coordinates never reach float32). Intensities
// are given in cd / unit² so that E = I'/d² can be evaluated with d in layer units without float32
// overflow. Output is pre-exposed luminance (kcd/m² × exposure), clamped below the half-float limit.
import * as THREE from 'three';

// Shared GLSL: uniforms + footprint() that every point-like shader uses (cosmos, galaxy, system).
export const POINT_HEAD = /* glsl */`
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float fluxScale;   // exposure · 1e-3 / Ω_pixel
uniform float pxPerRad;    // viewport pixels per radian
uniform float psfSigma;    // px
uniform float maxSize;     // px (sprites larger than this fade out: the layer must hand off)
uniform float fadeNear;    // layer units: points closer than this fade out (camera passing through)
uniform float gain;        // per-batch fade (LOD), 0..1
uniform float near;
out vec3 vFlux;
out float vSigma;
out float vSize;
// mv: view-space position (layer units); intensity: cd/unit²; color: luminance-normalised; radius: units.
void footprint(vec4 mv, float intensity, vec3 color, float radius) {
  float d2 = max(dot(mv.xyz, mv.xyz), 1e-30);
  float d = sqrt(d2);
  float rpx = radius / d * pxPerRad;
  float sigma = max(psfSigma, 0.5 * rpx);
  float size = min(ceil(6.0 * sigma) + 1.0, maxSize);
  float fade = gain * smoothstep(fadeNear, 2.0 * fadeNear, d) * (1.0 - smoothstep(0.6 * maxSize, maxSize, 6.0 * sigma));
  vFlux = color * (intensity / d2 * fluxScale * fade);
  vSigma = sigma;
  vSize = size;
  gl_PointSize = size;
  gl_Position = projectionMatrix * mv;
  if (-mv.z < near || fade <= 0.0 || intensity <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const VS = POINT_HEAD + /* glsl */`
in vec3 position;
in float intensity;     // cd / unit²
in vec3 color;          // luminance-normalised linear sRGB
in float radius;        // physical radius (layer units)
void main() {
  footprint(modelViewMatrix * vec4(position, 1.0), intensity, color, radius);
}`;

export const POINT_FS = /* glsl */`
precision highp float;
in vec3 vFlux;
in float vSigma;
in float vSize;
out vec4 outColor;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * vSize;
  float r2 = dot(p, p);
  float w = exp(-0.5 * r2 / (vSigma * vSigma)) / (6.2831853 * vSigma * vSigma);
  vec3 c = min(vFlux * w, vec3(60000.0));
  if (max(c.r, max(c.g, c.b)) < 1e-6) discard;
  outColor = vec4(c, 1.0);
}`;
const FS = POINT_FS;

export function pointUniforms() {
  return {
    fluxScale: { value: 1 }, pxPerRad: { value: 1000 }, psfSigma: { value: 0.62 }, maxSize: { value: 256 },
    fadeNear: { value: 0 }, gain: { value: 1 }, near: { value: 0 },
  };
}

export const ADDITIVE = {
  transparent: true, depthWrite: false, depthTest: true,
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
};

export function pointMaterial(extra = {}) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VS,
    fragmentShader: FS,
    uniforms: pointUniforms(),
    ...ADDITIVE,
    ...extra,
  });
}

// A batch of points with a float64 origin in its layer frame.
export class PointBatch {
  constructor({ positions, intensity, color, radius, origin = [0, 0, 0], material = pointMaterial() }) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('intensity', new THREE.BufferAttribute(intensity, 1));
    g.setAttribute('color', new THREE.BufferAttribute(color, 3));
    g.setAttribute('radius', new THREE.BufferAttribute(radius, 1));
    this.geometry = g;
    this.material = material;
    this.points = new THREE.Points(g, material);
    this.points.frustumCulled = false;
    this.origin = origin.slice();
    this.count = positions.length / 3;
  }

  get u() { return this.material.uniforms; }

  // Camera-relative placement + photometric uniforms. view: layer view; px: viewport height in pixels.
  place(view, height, { near = 0 } = {}) {
    this.points.position.set(this.origin[0] - view.pos[0], this.origin[1] - view.pos[1], this.origin[2] - view.pos[2]);
    const u = this.material.uniforms;
    u.fluxScale.value = photometricScale(view, height);
    u.pxPerRad.value = height / (2 * Math.tan((view.fov * Math.PI) / 360));
    u.near.value = near;
  }
}

// exposure · 1e-3 / Ω_pixel, with E in lux computed from intensities in cd/unit² and d in units.
export function photometricScale(view, height) {
  const pix = (2 * Math.tan((view.fov * Math.PI) / 360)) / height;
  return (view.exposure * 1e-3) / (pix * pix);
}

export function pxPerRad(view, height) {
  return height / (2 * Math.tan((view.fov * Math.PI) / 360));
}
