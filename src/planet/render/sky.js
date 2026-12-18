// Atmosphere of Veyra (part of the planet layer), LUT-based (src/planet/render/atmo-lut.js).
//
// Camera inside the atmosphere: a shell at the far plane, depth-tested, shades only pixels nothing in
// the planet layer covered: sky radiance from the sky-view LUT, and it transmits what earlier layers
// drew (stars, the star's disk) by the view transmittance. Terrain, water and town apply their own
// aerial perspective through inscatter() (AP volume lookup).
// Camera in space: one pass over the whole atmosphere disk, drawn after the planet's surface, applies
// aerial perspective to the ground (dst · T + L) and draws the limb glow, from the per-frame disk LUT;
// inscatter() then returns (0, 1) for camera rays so nothing is counted twice.
import * as THREE from 'three';
import { ATMO, setAtmosphereSky } from '../atmosphere.js';
import { COMMON } from './common.js';
import { AtmosphereLUTs, DISK_GLSL } from './atmo-lut.js';
import { CloudRenderer } from './clouds.js';

const SHELL_VS = /* glsl */`
precision highp float;
in vec3 position;
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform float farZ;
out vec3 vRel;
void main() {
  vec3 rel = (modelMatrix * vec4(position, 1.0)).xyz;
  vRel = rel;
  gl_Position = projectionMatrix * viewMatrix * vec4(rel, 1.0);
  if (farZ > 0.5) gl_Position.z = 0.0;   // reversed-Z: far plane, behind everything in this layer
}`;

const SKY_FS = COMMON + /* glsl */`
uniform float gain;
in vec3 vRel;
out vec4 outColor;
void main() {
  vec3 rd = normalize(vRel);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  if (ta.y <= 0.0) discard;
  vec4 sv = texture(atmoSky, apDirUV(rd, SKY_SIZE));
  vec3 L = sv.rgb * (1.0 / A_LSCALE);
  float a = sv.a;
  vec2 tg = raySphere(camPlanet, rd, A_R);
  if (tg.x > 0.0 && tg.x < 1e29) {
    // Ground that nothing in this layer covered: the sea-level sphere, lit like open ocean.
    vec3 up = normalize(camPlanet + rd * tg.x);
    float mu = dot(up, sunDir);
    L += a * vec3(0.012, 0.03, 0.045) / PI * (sunTrans(A_R, mu) * max(mu, 0.0) + skyAmbient(mu));
    a = 0.0;
  }
  outColor = vec4(min(L * sunE * gain, vec3(60000.0)), mix(1.0, a, gain));
}`;

const SPACE_FS = COMMON + DISK_GLSL + /* glsl */`
uniform sampler2D atmoDisk;
uniform float gain;
in vec3 vRel;
out vec4 outColor;
void main() {
  vec2 uv;
  if (!diskUV(normalize(vRel), uv)) discard;
  vec4 d = texture(atmoDisk, uv);
  vec3 L = d.rgb * (1.0 / A_LSCALE);
  outColor = vec4(min(L * sunE * gain, vec3(60000.0)), mix(1.0, d.a, gain));
}`;

const BLEND = {
  transparent: true, depthWrite: false,
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.SrcAlphaFactor,
};

export class SkyRenderer {
  constructor(layer, shared) { this.layer = layer; this.shared = shared; }

  init() {
    this.luts = new AtmosphereLUTs(this.shared);
    this.luts.ensureStatic(this.layer.U.engine.renderer);
    // depthTest with z = far (reversed-Z: 0): the shell shades only pixels nothing in the planet layer
    // covered (terrain, water, town keep their own aerial perspective); it never writes depth.
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SHELL_VS, fragmentShader: SKY_FS,
      uniforms: { ...this.shared, gain: { value: 1 }, farZ: { value: 1 } },
      side: THREE.BackSide, depthTest: true, ...BLEND,
    });
    // From space: over everything the planet layer drew (no depth test), after it (render order).
    // Back faces cover the same disk from outside and still cover it when the camera is between the
    // top of the atmosphere and this proxy, where front faces would be culled.
    this.spaceMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SHELL_VS, fragmentShader: SPACE_FS,
      uniforms: { ...this.shared, ...this.luts.disk, atmoDisk: { value: this.luts.diskTexture }, gain: { value: 1 }, farZ: { value: 0 } },
      side: THREE.BackSide, depthTest: false, ...BLEND,
    });
    // Proxy for the ray-traced shell, 0.3 % (16 km) larger than the top of the atmosphere: at 64 × 48 the
    // flat facets sag at most ~6 km, so they still enclose the air (the shaders discard rays that miss it).
    const geo = new THREE.SphereGeometry((ATMO.R + ATMO.top) * 1.003, 64, 48);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.space = new THREE.Mesh(geo, this.spaceMat);
    this.space.frustumCulled = false;
    this.space.renderOrder = 1000;
    this.space.visible = false;
    this.layer.scene.add(this.mesh, this.space);
    this.mode = 'inside';
    this.clouds = new CloudRenderer(this.layer, this.shared);
    this.clouds.init(this.layer.U.engine.renderer);
  }

  // Art direction (src/planet/artdir.js preset): sky scattering coefficients (the static LUTs regenerate
  // on the next prepare) and the cloud field (cover, kind, tint; re-baked only when cover or kind change).
  setArtDir(a) {
    if (!a) return;
    if (a.sky) setAtmosphereSky(a.sky);
    if (a.cloud && this.clouds) this.clouds.setParams(a.cloud);
  }

  update() {}

  prepare(ctx, view, gain) {
    const cam = view.pos;
    this.mode = this.luts.update(ctx.engine.renderer, cam, this.shared.sunDir.value);
    const inside = this.mode === 'inside';
    this.mesh.visible = inside;
    this.space.visible = !inside;
    for (const m of [this.mesh, this.space]) m.position.set(-cam[0], -cam[1], -cam[2]);
    this.mat.uniforms.gain.value = gain;
    this.spaceMat.uniforms.gain.value = gain;
    this.clouds.prepare(ctx, view, gain);
  }
}
