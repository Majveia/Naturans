// Shared GLSL and uniforms for everything drawn in the planet frame (terrain, water, sky, town, actors).
import * as THREE from 'three';
import { ATMO_GLSL } from '../atmosphere.js';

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
export function makeShared() {
  return {
    camPlanet: { value: new THREE.Vector3() }, sunDir: { value: new THREE.Vector3() }, sunE: { value: new THREE.Vector3() },
    townOff: { value: new THREE.Vector3() }, townBasis: { value: new THREE.Matrix3() }, townMap: { value: null },
    townMapRect: { value: new THREE.Vector4() }, lampLux: { value: 0 },
  };
}
