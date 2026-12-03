// Base class for scale layers: a three.js scene + camera rendered camera-relative in its frame.
import * as THREE from 'three';

export class Layer {
  constructor(U, name, frameName) {
    this.U = U;
    this.name = name;
    this.frame = U.frames[frameName];
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = true;
    this.camera = new THREE.PerspectiveCamera(50, 1, 1e-3, 1e12);
    this.enabled = true;
    this.near = 1e-3;
    this.far = 1e12;
  }

  async init() {}
  update() {}

  prepare(ctx, view) {
    const c = this.camera;
    c.position.set(0, 0, 0);
    c.quaternion.set(view.q[0], view.q[1], view.q[2], view.q[3]);
    c.fov = view.fov;
    c.aspect = view.aspect;
    c.near = this.near;
    c.far = this.far;
    c.updateProjectionMatrix();
    c.updateMatrixWorld(true);
  }

  render(renderer) {
    renderer.render(this.scene, this.camera);
  }

  // Camera-relative position (float32-safe) of a point given in this layer's frame units.
  rel(p, view, out = new THREE.Vector3()) {
    return out.set(p[0] - view.pos[0], p[1] - view.pos[1], p[2] - view.pos[2]);
  }
}

