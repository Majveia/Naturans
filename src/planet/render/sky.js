// Atmosphere shell for Veyra (part of the planet layer): per-pixel single scattering; transmits what
// earlier layers drew (stars, the sun's disk) by the view-path transmittance.
import * as THREE from 'three';
import { ATMO } from '../atmosphere.js';
import { COMMON } from './common.js';

const SKY_VS = /* glsl */`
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
  gl_Position.z = 0.0;   // reversed-Z: far plane, behind everything in this layer
}`;
const SKY_FS = COMMON + /* glsl */`
uniform float gain;
in vec3 vRel;
out vec4 outColor;
void main() {
  vec3 rd = normalize(vRel);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  if (ta.y <= 0.0) discard;
  float t0 = max(ta.x, 0.0), t1 = ta.y;
  vec2 tg = raySphere(camPlanet, rd, A_R);
  if (tg.x > 0.0) t1 = min(t1, tg.x);
  vec3 tr;
  vec3 L = inscatter(camPlanet, rd, t0, t1, sunDir, 24, tr) * sunE;
  // The sun's disk itself comes from the system layer, attenuated by this transmittance.
  float a = dot(tr, vec3(0.2126, 0.7152, 0.0722));
  if (tg.x > 0.0) a = 0.0;  // ground: nothing behind shows through
  outColor = vec4(min(L * gain, vec3(60000.0)), mix(1.0, a, gain));
}`;

export class SkyRenderer {
  constructor(layer, shared) { this.layer = layer; this.shared = shared; }

  init() {
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SKY_VS, fragmentShader: SKY_FS, uniforms: { ...this.shared, gain: { value: 1 } },
      // depthTest with z = far (reversed-Z: 0): the shell shades only pixels nothing in the planet layer
      // covered (terrain, water, town keep their own aerial perspective); it never writes depth.
      side: THREE.BackSide, depthTest: true, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.SrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(ATMO.R + ATMO.top, 128, 96), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.layer.scene.add(this.mesh);
  }

  update() {}

  prepare(ctx, view, gain) {
    const cam = view.pos;
    this.mesh.position.set(-cam[0], -cam[1], -cam[2]);
    this.mat.uniforms.gain.value = gain;
  }
}
