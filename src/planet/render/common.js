// Shared GLSL and uniforms for everything drawn in the planet frame (terrain, water, sky, town, actors).
import * as THREE from 'three';
import { ATMO_GLSL, ATMO_PARAMS } from '../atmosphere.js';

export const COMMON = /* glsl */`
precision highp float;
uniform vec3 camPlanet;       // camera position, planet frame (m)
uniform vec3 sunDir;          // planet frame
uniform vec3 sunE;            // solar illuminance outside the atmosphere × colour, pre-exposed kcd
uniform vec3 townOff;         // camera − town origin, planet frame (m, float64-derived)
uniform mat3 townBasis;       // columns e, n, u (planet frame)
uniform sampler2D townMap;    // R: road, G: lamp illuminance, B: plateau
uniform vec4 townMapRect;     // x0, y0, 1/w, 1/h (town-local metres)
uniform float lampLux;        // lamp illuminance scale (pre-exposed kcd per unit map value)
` + ATMO_GLSL;


// One set of uniform objects shared (by reference) by every planet-frame material.
// The atmo* / cloud* entries are owned by the sky renderer (src/planet/render/sky.js, atmo-lut.js): the
// scattering coefficients (from ATMO_PARAMS, see setAtmosphereSky), the LUT textures and their state.
export function makeShared() {
  const P = ATMO_PARAMS;
  return {
    camPlanet: { value: new THREE.Vector3() }, sunDir: { value: new THREE.Vector3() }, sunE: { value: new THREE.Vector3() },
    townOff: { value: new THREE.Vector3() }, townBasis: { value: new THREE.Matrix3() }, townMap: { value: null },
    townMapRect: { value: new THREE.Vector4() }, lampLux: { value: 0 },
    atmoBR: { value: new THREE.Vector3(...P.betaR) }, atmoBM: { value: P.betaM }, atmoMext: { value: P.mieExt },
    atmoHM: { value: P.HM }, atmoG: { value: P.g }, atmoAbs: { value: new THREE.Vector3(...P.absorb) },
    atmoBO: { value: new THREE.Vector3(...P.betaO) },
    atmoTrans: { value: null }, atmoMS: { value: null }, atmoIrr: { value: null }, atmoSky: { value: null },
    atmoAP: { value: null }, atmoAPT: { value: null }, atmoAPParams: { value: new THREE.Vector4(1e5, 0, 0, 0) },
    cloudMap: { value: null }, cloudParams: { value: new THREE.Vector4(0, 0, 0, 0) },
  };
}
