// Self-test scenes: each one carries a known defect (or its clean twin) so we can prove that every
// automated check actually catches what it claims to catch. See tools/harness/selftest.mjs.
import * as THREE from 'three';
import { smoothstep } from '../engine/lod.js';

const FS_QUAD_VS = /* glsl */`
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function quad(fragmentShader, uniforms = {}, extra = {}) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const m = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: FS_QUAD_VS, fragmentShader, uniforms,
    depthTest: false, depthWrite: false, ...extra,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  return mesh;
}

function starfield(n, seed) {
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pos = new Float32Array(n * 3), lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = rnd() * 2 - 1, ph = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
    pos.set([r * Math.cos(ph) * 100, u * 100, r * Math.sin(ph) * 100], i * 3);
    lum[i] = Math.pow(rnd(), 6) * 4 + 0.02;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('lum', new THREE.BufferAttribute(lum, 1));
  const m = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: `in float lum; out float vL; void main(){ vL = lum; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); gl_PointSize = 3.0; }`,
    fragmentShader: `in float vL; out vec4 o; void main(){ vec2 q = gl_PointCoord*2.-1.; float a = exp(-3.0*dot(q,q)); o = vec4(vec3(vL*a), 1.); }`,
    blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  return p;
}

export const SELFTEST_SHOTS = {
  'st-gradient-raw': { expect: { banding: true } },
  'st-gradient-dither': { expect: { banding: false } },
  'st-haze': { expect: { haze: true }, void: true },
  'st-void-clean': { expect: { haze: false, exposure: true }, void: true },
  'st-pop-hard': { expect: { pop: true }, pop: { t0: 3.5, t1: 7.5 } },
  'st-pop-fade': { expect: { pop: false }, pop: { t0: 3.5, t1: 7.5 } },
  'st-heavy': { expect: { phoneBudget: false } },
  'st-light': { expect: { phoneBudget: true } },
  'st-ui-big': { expect: { ui: false } },
  'st-ui-small': { expect: { ui: true } },
  'st-dead': { expect: { exposure: false } },
  'st-blown': { expect: { exposure: false } },
};

export class SelfTestWorld {
  constructor(name) {
    this.name = name;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    this.postParams = { exposure: 1, bloomStrength: 0, dither: true, mode: 1 };
    this.layers = [{ name: 'main', enabled: true, render: (r) => r.render(this.scene, this.camera) }];
    this.uiEls = [];
    const n = name;
    if (n === 'st-gradient-raw' || n === 'st-gradient-dither') {
      // Smooth dark ramp 0 → 48 sRGB levels across the frame, left 10% pure black.
      this.scene.add(quad(`
        in vec2 vUv; out vec4 o;
        float lin(float s){ return s <= 0.04045 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4); }
        void main(){ float x = clamp((vUv.x - 0.1) / 0.9, 0.0, 1.0); float s = x * 48.0 / 255.0; o = vec4(vec3(lin(s)), 1.0); }`));
      this.postParams.dither = n === 'st-gradient-dither';
    } else if (n === 'st-haze' || n === 'st-void-clean') {
      this.scene.add(starfield(3000, 7));
      if (n === 'st-haze') {
        // A 2/255 veil in display space: the classic "gray void" defect.
        this.scene.add(quad(`out vec4 o; void main(){ o = vec4(vec3(2.0/255.0/12.92), 1.0); }`, {}, { blending: THREE.AdditiveBlending, transparent: true }));
      }
    } else if (n === 'st-pop-hard' || n === 'st-pop-fade') {
      this.scene.add(starfield(1500, 3));
      const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial({ color: 0x777777, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      const sph = new THREE.Mesh(new THREE.SphereGeometry(1.2, 48, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.box = box; this.sph = sph;
      this.scene.add(box, sph);
      this.hard = n === 'st-pop-hard';
    } else if (n === 'st-heavy' || n === 'st-light') {
      const K = n === 'st-heavy' ? 3000 : 1;
      this.scene.add(quad(`
        in vec2 vUv; out vec4 o; uniform float u;
        void main(){ vec4 a = vec4(vUv.xyxy * 0.001 + u); vec4 b = vec4(1.0001, 0.9999, 1.0002, 0.9998);
          for (int i = 0; i < ${K}; i++) { a = a * b + vec4(0.0001); }
          o = vec4(fract(a.rgb) * 0.02, 1.0); }`, { u: { value: 0 } }));
    } else if (n === 'st-ui-big' || n === 'st-ui-small') {
      this.scene.add(starfield(2000, 5));
    } else if (n === 'st-dead') {
      // The 'all-black frame' defect: a faint sub-visible field, nothing reaches the eye.
      this.scene.add(quad(`in vec2 vUv; out vec4 o; void main(){ o = vec4(vec3(0.004 * vUv.x), 1.0); }`));
    } else if (n === 'st-blown') {
      // Blown highlights: a third of the frame clips to white.
      this.scene.add(starfield(2000, 9));
      this.scene.add(quad(`in vec2 vUv; out vec4 o; void main(){ o = vec4(vec3(vUv.x > 0.66 ? 4.0 : 0.0), 1.0); }`, {}, { blending: THREE.AdditiveBlending, transparent: true }));
    }
  }

  ui(root) {
    if (this.name === 'st-ui-big') {
      this.uiEls.push(mk(root, 'panel', { left: '10%', top: '10%', width: '35%', height: '35%', background: 'rgba(255,255,255,0.1)' }));
      this.uiEls.push(mk(root, 'button', { right: '20px', bottom: '20px', width: '30px', height: '30px', background: 'rgba(255,255,255,0.2)' }, true));
    } else if (this.name === 'st-ui-small') {
      this.uiEls.push(mk(root, 'label', { left: '16px', top: '14px', width: '90px', height: '14px' }));
      this.uiEls.push(mk(root, 'button', { right: '16px', bottom: '16px', width: '44px', height: '44px' }, true));
    }
  }

  dispose() { for (const el of this.uiEls) el.remove(); this.uiEls = []; }

  meta() {
    const pop = SELFTEST_SHOTS[this.name].pop;
    return { name: this.name, duration: 10, stills: [5], timing: [5], pop: pop || null, void: !!SELFTEST_SHOTS[this.name].void, expect: SELFTEST_SHOTS[this.name].expect };
  }

  updateCamera(ctx) {
    this.camera.aspect = ctx.aspect;
    if (this.box) {
      // Dolly from 20 to 2 units over 10 s.
      const d = 20 - 1.8 * ctx.t;
      this.camera.position.set(0, 0.3, d);
      this.camera.lookAt(0, 0, 0);
    } else {
      this.camera.position.set(0, 0, 0);
      this.camera.lookAt(0, 0, -1);
    }
    this.camera.updateProjectionMatrix();
  }

  update(ctx) {
    if (this.box) {
      const d = this.camera.position.z;
      if (this.hard) {
        const fine = ctx.lod.decide('st-object', () => (d < 10 ? 'fine' : 'coarse')) === 'fine';
        this.box.material.opacity = fine ? 0 : 1;
        this.sph.material.opacity = fine ? 1 : 0;
      } else {
        const f = ctx.lod.decide('st-object-fade', () => smoothstep(12, 8, d));
        this.box.material.opacity = 1 - f;
        this.sph.material.opacity = f;
      }
    }
  }

  prepare() { this.camera.updateMatrixWorld(); }

  post() { return this.postParams; }
}

function mk(root, role, style, touch = false) {
  const el = document.createElement('div');
  el.dataset.ui = role;
  if (touch) el.setAttribute('data-touch', '');
  Object.assign(el.style, { position: 'absolute', border: '1px solid rgba(255,255,255,0.4)', borderRadius: '6px', pointerEvents: 'auto' }, style);
  root.appendChild(el);
  return el;
}
