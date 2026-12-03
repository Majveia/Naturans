// HDR target, physically-flavoured bloom (glare), filmic tone mapping, and black-gated dithering.
//
// OLED guardrails implemented here:
//   * ACES-fitted curve has a toe that maps linear values below ~0.0037 to exactly 0.
//   * Bloom uses a soft threshold so faint sources never contribute a veil, and the bloom result is
//     floored (bloomFloor) so the long tail of glare cannot lift the void.
//   * TPDF dither is gated by output luminance: pixels that quantise to 0 stay exactly 0.
import * as THREE from 'three';

const VS = /* glsl */`
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const DOWN_FS = /* glsl */`
precision highp float;
uniform sampler2D src;
uniform vec2 texel;
uniform float threshold;
uniform float knee;
uniform int firstPass;
in vec2 vUv;
out vec4 outColor;
vec3 s(vec2 o) { return texture(src, vUv + texel * o).rgb; }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec3 a = s(vec2(-2.0, 2.0)), b = s(vec2(0.0, 2.0)), c = s(vec2(2.0, 2.0));
  vec3 d = s(vec2(-2.0, 0.0)), e = s(vec2(0.0)), f = s(vec2(2.0, 0.0));
  vec3 g = s(vec2(-2.0, -2.0)), h = s(vec2(0.0, -2.0)), i = s(vec2(2.0, -2.0));
  vec3 j = s(vec2(-1.0, 1.0)), k = s(vec2(1.0, 1.0)), l = s(vec2(-1.0, -1.0)), m = s(vec2(1.0, -1.0));
  vec3 col;
  if (firstPass == 1) {
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25;
    vec3 g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    float w0 = 0.125 / (1.0 + luma(g0)), w1 = 0.125 / (1.0 + luma(g1)), w2 = 0.125 / (1.0 + luma(g2));
    float w3 = 0.125 / (1.0 + luma(g3)), w4 = 0.5 / (1.0 + luma(g4));
    col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
    float br = max(col.r, max(col.g, col.b));
    float rq = clamp(br - threshold + knee, 0.0, 2.0 * knee);
    rq = rq * rq / (4.0 * knee + 1e-5);
    col *= max(rq, br - threshold) / max(br, 1e-5);
  } else {
    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  outColor = vec4(max(col, vec3(0.0)), 1.0);
}`;

const UP_FS = /* glsl */`
precision highp float;
uniform sampler2D src;
uniform vec2 texel;
uniform float radius;
uniform float weight;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec2 d = texel * radius;
  vec3 c = texture(src, vUv + vec2(-d.x, d.y)).rgb + 2.0 * texture(src, vUv + vec2(0.0, d.y)).rgb + texture(src, vUv + d).rgb
         + 2.0 * texture(src, vUv + vec2(-d.x, 0.0)).rgb + 4.0 * texture(src, vUv).rgb + 2.0 * texture(src, vUv + vec2(d.x, 0.0)).rgb
         + texture(src, vUv - d).rgb + 2.0 * texture(src, vUv + vec2(0.0, -d.y)).rgb + texture(src, vUv + vec2(d.x, -d.y)).rgb;
  outColor = vec4(c * (weight / 16.0), 1.0);
}`;

const FINAL_FS = /* glsl */`
precision highp float;
uniform sampler2D hdr;
uniform sampler2D bloom;
uniform float exposure;
uniform float bloomStrength;
uniform float bloomFloor;
uniform float frame;
uniform int dither;
uniform int mode;          // 0 = film (ACES fitted), 1 = identity (tests)
uniform float vignette;
uniform vec2 resolution;
in vec2 vUv;
out vec4 outColor;

const mat3 ACESIn = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
const mat3 ACESOut = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
vec3 rrtOdt(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 acesFitted(vec3 c) { return clamp(ACESOut * rrtOdt(ACESIn * c), 0.0, 1.0); }
vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec3 c = texture(hdr, vUv).rgb;
  vec3 b = max(texture(bloom, vUv).rgb - vec3(bloomFloor), vec3(0.0));
  c = max(c, vec3(0.0)) + b * bloomStrength;
  if (vignette > 0.0) {
    vec2 q = (vUv - 0.5) * vec2(resolution.x / resolution.y, 1.0);
    c *= 1.0 - vignette * dot(q, q);
  }
  c *= exposure;
  c = (mode == 0) ? acesFitted(c) : clamp(c, 0.0, 1.0);
  c = toSRGB(c);
  if (dither == 1) {
    vec2 p = gl_FragCoord.xy;
    float n1 = ign(p + frame * 5.588238);
    float n2 = ign(p.yx * 1.37 + vec2(17.3, 3.7) + frame * 3.1);
    float tri = n1 + n2 - 1.0;
    float m = max(c.r, max(c.g, c.b));
    float gate = smoothstep(0.5 / 255.0, 2.5 / 255.0, m);
    c += vec3(tri / 255.0) * gate;
  }
  outColor = vec4(c, 1.0);
}`;

function fullscreenTriangle() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  return g;
}

export class Post {
  constructor(renderer, { msaa = 4, bloomLevels = 6 } = {}) {
    this.renderer = renderer;
    this.msaa = msaa;
    this.levels = bloomLevels;
    const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    this.hdr = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, samples: msaa, depthBuffer: true, depthTexture,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    this.mips = [];
    for (let i = 0; i < this.levels; i++) {
      this.mips.push(new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
      }));
    }
    const geo = fullscreenTriangle();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const raw = (fs, uniforms, extra = {}) => new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: fs, uniforms,
      depthTest: false, depthWrite: false, ...extra,
    });
    this.downMat = raw(DOWN_FS, {
      src: { value: null }, texel: { value: new THREE.Vector2() }, threshold: { value: 1.0 }, knee: { value: 0.5 }, firstPass: { value: 1 },
    });
    this.upMat = raw(UP_FS, { src: { value: null }, texel: { value: new THREE.Vector2() }, radius: { value: 1.0 }, weight: { value: 1.0 } }, {
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true,
    });
    this.finalMat = raw(FINAL_FS, {
      hdr: { value: this.hdr.texture }, bloom: { value: null }, exposure: { value: 1 }, bloomStrength: { value: 0.04 },
      bloomFloor: { value: 0.002 }, frame: { value: 0 }, dither: { value: 1 }, mode: { value: 0 }, vignette: { value: 0.0 },
      resolution: { value: new THREE.Vector2(1, 1) },
    });
    this.quad = new THREE.Mesh(geo, this.finalMat);
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.params = { exposure: 1, bloomStrength: 0.04, bloomThreshold: 1.0, bloomKnee: 0.5, bloomFloor: 0.002, dither: true, mode: 0, vignette: 0.0 };
  }

  setSize(w, h) {
    this.w = w; this.h = h;
    this.hdr.setSize(w, h);
    this.hdr.depthTexture.image.width = w;
    this.hdr.depthTexture.image.height = h;
    let mw = w, mh = h;
    for (let i = 0; i < this.levels; i++) {
      mw = Math.max(1, Math.floor(mw / 2)); mh = Math.max(1, Math.floor(mh / 2));
      this.mips[i].setSize(mw, mh);
    }
    this.finalMat.uniforms.resolution.value.set(w, h);
  }

  pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  render(params, frame) {
    const p = Object.assign({}, this.params, params || {});
    const r = this.renderer;
    const useBloom = p.bloomStrength > 0;
    if (useBloom) {
      // Downsample chain.
      let src = this.hdr.texture, sw = this.w, sh = this.h;
      for (let i = 0; i < this.levels; i++) {
        const u = this.downMat.uniforms;
        u.src.value = src; u.texel.value.set(1 / sw, 1 / sh);
        u.firstPass.value = i === 0 ? 1 : 0; u.threshold.value = p.bloomThreshold; u.knee.value = p.bloomKnee;
        r.setRenderTarget(this.mips[i]); r.clear(true, false, false);
        this.pass(this.downMat, this.mips[i]);
        src = this.mips[i].texture; sw = this.mips[i].width; sh = this.mips[i].height;
      }
      // Upsample chain (additive into the next-larger mip).
      for (let i = this.levels - 1; i > 0; i--) {
        const u = this.upMat.uniforms;
        u.src.value = this.mips[i].texture;
        u.texel.value.set(1 / this.mips[i].width, 1 / this.mips[i].height);
        u.radius.value = 1.0; u.weight.value = 1.0;
        this.pass(this.upMat, this.mips[i - 1]);
      }
    }
    const f = this.finalMat.uniforms;
    f.bloom.value = useBloom ? this.mips[0].texture : this.mips[this.levels - 1].texture;
    f.exposure.value = p.exposure;
    f.bloomStrength.value = useBloom ? p.bloomStrength / this.levels : 0;
    f.bloomFloor.value = p.bloomFloor;
    f.frame.value = frame % 64;
    f.dither.value = p.dither ? 1 : 0;
    f.mode.value = p.mode;
    f.vignette.value = p.vignette;
    this.pass(this.finalMat, null);
  }
}
