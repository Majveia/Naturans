// Town renderer (part of the planet layer): buildings, road mask, street-lamp light pools.
// Town-local ENU metres (x east, y north, z up above the plateau datum), group placed camera-relative.
import * as THREE from 'three';
import { TOWN_SITE } from '../town-layout.js';
import { COMMON } from '../../planet/render/common.js';
import { logFade } from '../../engine/lod.js';
import { afterSky } from '../../planet/render/terrain-render.js';

const BLD_VS = COMMON + /* glsl */`
in vec3 position;
in vec3 normal;
in mat4 instanceMatrix;
in vec4 style;               // hue, seed, floors, tower
uniform mat4 modelMatrix;
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
out vec3 vN;
out vec3 vON;
out vec3 vRel;
out vec3 vObj;
out vec3 vSize;
out vec4 vStyle;
out vec3 vIns;
out vec3 vTr;
out vec2 vTown;
void main() {
  vec4 wp = instanceMatrix * vec4(position, 1.0);
  vec3 rel = (modelMatrix * wp).xyz;
  vRel = rel;
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  vObj = position;
  vON = normal;
  vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vStyle = style;
  float dist = length(rel);
  vec3 rd = rel / max(dist, 1e-3);
  vec3 tr = vec3(1.0);
  vec2 ta = raySphere(camPlanet, rd, A_TOP);
  vIns = dist > max(ta.x, 0.0) ? inscatter(camPlanet, rd, max(ta.x, 0.0), dist, sunDir, 4, tr) : vec3(0.0);
  vTr = tr;
  vec3 tl = townOff + rel;
  vTown = vec2(dot(tl, townBasis[0]), dot(tl, townBasis[1]));
  gl_Position = projectionMatrix * viewMatrix * vec4(rel, 1.0);
}`;
const BLD_FS = COMMON + /* glsl */`
uniform float windowLum;     // pre-exposed kcd for a lit window
uniform float gain;
in vec3 vN;
in vec3 vON;
in vec3 vRel;
in vec3 vObj;
in vec3 vSize;
in vec4 vStyle;
in vec3 vIns;
in vec3 vTr;
in vec2 vTown;
out vec4 outColor;
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
void main() {
  vec3 pp = camPlanet + vRel;
  vec3 up = normalize(pp);
  vec3 n = normalize(vN);
  float sinElev = dot(up, sunDir);
  vec3 Ts = sunTransmittance(pp, sunDir);
  vec3 Esun = sunE * Ts * max(dot(n, sunDir), 0.0);
  vec3 Esky = sunE * skyAmbient(sinElev) * (0.55 + 0.45 * dot(n, up));
  // Facade palette: weathered plaster, corrugated metal, dark timber, sun-bleached paint.
  float hue = vStyle.x;
  vec3 base = mix(vec3(0.24, 0.2, 0.16), vec3(0.17, 0.19, 0.2), step(0.5, hue));
  base = mix(base, vec3(0.32, 0.12, 0.08), step(0.85, hue));
  vec3 L = base * (Esun + Esky) / 3.14159;
  vec2 tm = (vTown - townMapRect.xy) * townMapRect.zw;
  float lamp = texture(townMap, tm).g * (1.0 - smoothstep(4.0, 14.0, vObj.z * vSize.z));
  L += base * lamp * lampLux * artLights * 0.6;
  // Windows on walls: bays every ~3.2 m, floors every 3.6 m, ground floor taller (shopfronts).
  if (abs(vON.z) < 0.5) {
    float along = abs(vON.x) > 0.5 ? (vObj.y + 0.5) * vSize.y : (vObj.x + 0.5) * vSize.x;
    float z = vObj.z * vSize.z;
    float bays = max(1.0, floor((abs(vON.x) > 0.5 ? vSize.y : vSize.x) / 3.2));
    float bw = (abs(vON.x) > 0.5 ? vSize.y : vSize.x) / bays;
    vec2 cell = vec2(floor(along / bw), floor((z - 1.0) / 3.6));
    vec2 f = vec2(fract(along / bw), fract((z - 1.0) / 3.6));
    float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.28, f.y) * step(f.y, 0.84) * step(0.0, cell.y) * step(z, vSize.z - 1.2);
    float r = hash13(vec3(cell, vStyle.y * 0.001 + vON.x * 3.0 + vON.y * 7.0));
    float lit = step(0.55, r);
    vec3 warm = mix(vec3(1.0, 0.6, 0.28), vec3(0.7, 0.85, 1.0), step(0.9, hash13(vec3(cell.yx, vStyle.y))));
    L = mix(L, L * 0.35 + warm * windowLum * lit * (0.35 + 0.9 * r), win);
  }
  vec3 col = L * vTr + vIns * sunE;
  outColor = vec4(min(col * gain, vec3(60000.0)), 1.0);
}`;

export class TownRenderer {
  constructor(layer, shared) {
    this.layer = layer;
    this.T = layer.U.terrain;
    this.shared = shared;
  }

  init() {
    const T = this.T;
    const B = T.townBasis;
    this.origin = T.townLocalToPlanet(0, 0, 0);
    this.basisM = new THREE.Matrix3().set(B.e[0], B.n[0], B.u[0], B.e[1], B.n[1], B.u[1], B.e[2], B.n[2], B.u[2]);
    this.map = this.makeTownMap();
    this.shared.townBasis.value = this.basisM;
    this.shared.townMap.value = this.map.tex;
    this.shared.townMapRect.value.set(...this.map.rect);
    this.buildTown();
  }

  // Road mask, lamp light pools and plateau mask in town-local metres, drawn with Canvas2D.
  makeTownMap() {
    const T = this.T, W = 2048, H = 1024;
    const x0 = -1300, x1 = 4300, y0 = -1500, y1 = 1300;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const sx = W / (x1 - x0), sy = H / (y1 - y0);
    const X = (x) => (x - x0) * sx, Y = (y) => (y - y0) * sy;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'lighter';
    // Plateau (blue).
    const site = TOWN_SITE;
    const grd = g.createRadialGradient(X(0), Y(0), site.r1 * 0.6 * sx, X(0), Y(0), site.r1 * sx);
    grd.addColorStop(0, 'rgb(0,0,230)'); grd.addColorStop(1, 'rgb(0,0,0)');
    g.fillStyle = grd; g.beginPath(); g.arc(X(0), Y(0), site.r1 * sx, 0, Math.PI * 2); g.fill();
    // Roads (red).
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const rd of T.town.roads) {
      g.strokeStyle = 'rgb(255,0,0)';
      g.lineWidth = rd.width * sx;
      g.beginPath();
      rd.pts.forEach(([x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
      g.stroke();
    }
    // Street lamps every ~28 m along in-town roads (green = relative illuminance, inverse-square-ish pool).
    this.lamps = [];
    for (const rd of T.town.roads) {
      if (rd.kind === 'highway') continue;
      let acc = 0;
      for (let i = 1; i < rd.pts.length; i++) {
        const [ax, ay] = rd.pts[i - 1], [bx, by] = rd.pts[i];
        const L = Math.hypot(bx - ax, by - ay);
        acc += L;
        if (acc >= 28) {
          acc = 0;
          const side = this.lamps.length % 2 ? 1 : -1;
          const nx = -(by - ay) / L, ny = (bx - ax) / L;
          this.lamps.push([bx + nx * side * (rd.width / 2 + 0.8), by + ny * side * (rd.width / 2 + 0.8)]);
        }
      }
    }
    for (const [lx, ly] of this.lamps) {
      const rr = 16 * sx;
      const gg = g.createRadialGradient(X(lx), Y(ly), 0, X(lx), Y(ly), rr);
      gg.addColorStop(0, 'rgba(0,200,0,1)'); gg.addColorStop(0.35, 'rgba(0,70,0,1)'); gg.addColorStop(1, 'rgba(0,0,0,1)');
      g.fillStyle = gg; g.beginPath(); g.arc(X(lx), Y(ly), rr, 0, Math.PI * 2); g.fill();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.flipY = false;
    // Smooth content (roads, pools, plateau) at 2.7 m/texel: bilinear without mips is enough and is
    // the cheapest fetch for the surface shaders.
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    return { tex, rect: [x0, y0, 1 / (x1 - x0), 1 / (y1 - y0)] };
  }

  buildTown() {
    const T = this.T;
    const bl = T.town.buildings;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0, 0.5);
    const styles = new Float32Array(bl.length * 4);
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: BLD_VS, fragmentShader: BLD_FS,
      uniforms: { ...this.shared, windowLum: { value: 0 }, gain: { value: 1 } },
    });
    const mesh = new THREE.InstancedMesh(geo, this.mat, bl.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const Rp = T.R + TOWN_SITE.plateau;
    bl.forEach((b, i) => {
      const drop = (b.cx * b.cx + b.cy * b.cy) / (2 * Rp);
      p.set(b.cx, b.cy, -drop - 0.6);
      q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), b.ang);
      s.set(2 * b.hx, 2 * b.hy, b.height + 0.6);
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      styles.set([b.hue, b.seed % 100000, b.floors, b.tower ? 1 : 0], i * 4);
    });
    geo.setAttribute('style', new THREE.InstancedBufferAttribute(styles, 4));
    mesh.frustumCulled = false;
    // Town group: ENU basis at the plateau datum.
    const B = T.townBasis;
    const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(...B.e), new THREE.Vector3(...B.n), new THREE.Vector3(...B.u));
    this.group = new THREE.Group();
    this.group.quaternion.setFromRotationMatrix(basis);
    this.group.add(mesh);
    this.layer.scene.add(this.group);
    this.mesh = mesh;
  }

  update(ctx, view) {
    const cam = view.pos, o = this.origin;
    const d = Math.hypot(cam[0] - o[0], cam[1] - o[1], cam[2] - o[2]);
    this.gain = ctx.lod.decide('planet.town', () => 1 - logFade(d, 1.2e5, 4e5));
  }

  prepare(ctx, view, gain, additive) {
    const cam = view.pos, o = this.origin;
    this.group.position.set(o[0] - cam[0], o[1] - cam[1], o[2] - cam[2]);
    this.group.visible = this.gain > 0;
    this.mat.uniforms.gain.value = gain * this.gain;
    this.mat.uniforms.windowLum.value = 0.035 * view.exposure;   // ~35 cd/m² lit window
    // Draw after the sky shell when it would otherwise overwrite us (see terrain-render.js afterSky).
    const after = afterSky(this.layer);
    this.mesh.renderOrder = after ? 1 : 0;
    this.mat.blending = additive ? THREE.AdditiveBlending : THREE.NoBlending;
    this.mat.transparent = additive || after;
  }
}
