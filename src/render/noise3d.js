// Tileable 3D noise textures for volumes (nebulae, clouds). Pure CPU generation, deterministic.
import * as THREE from 'three';
import { hash3 } from '../core/noise.js';

// Periodic gradient-free value noise with quintic interpolation, period p (lattice cells).
function valueNoise(x, y, z, p, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const q = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const ux = q(fx), uy = q(fy), uz = q(fz);
  const h = (a, b, c) => hash3(((a % p) + p) % p, ((b % p) + p) % p, (((c % p) + p) % p) + seed * 1013) / 4294967296;
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(h(xi, yi, zi), h(xi + 1, yi, zi), ux), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), ux), uy),
    l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), ux), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), ux), uy),
    uz,
  );
}

// RGBA8 64³ texture: R = fbm (4 octaves, base period 4), G = fbm (base period 8), B = ridged, A = fine.
export function makeNoiseTexture3D(n = 64, seed = 5) {
  const data = new Uint8Array(n * n * n * 4);
  const fbm = (x, y, z, base, oct, s) => {
    let a = 0, amp = 0.5, norm = 0;
    for (let o = 0; o < oct; o++) {
      const per = base << o;
      a += amp * valueNoise((x * per) / n, (y * per) / n, (z * per) / n, per, s + o);
      norm += amp; amp *= 0.5;
    }
    return a / norm;
  };
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = ((z * n + y) * n + x) * 4;
    const a = fbm(x, y, z, 4, 4, seed);
    const b = fbm(x, y, z, 8, 3, seed + 17);
    const rr = 1 - Math.abs(2 * fbm(x, y, z, 4, 4, seed + 31) - 1);
    const d = fbm(x, y, z, 16, 2, seed + 47);
    data[i] = Math.round(a * 255); data[i + 1] = Math.round(b * 255); data[i + 2] = Math.round(rr * rr * 255); data[i + 3] = Math.round(d * 255);
  }
  const tex = new THREE.Data3DTexture(data, n, n, n);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
