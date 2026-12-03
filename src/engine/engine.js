// The engine owns the renderer, the HDR/post pipeline, the LOD registry and the frame loop.
// It knows nothing about the universe: a World supplies layers and a camera.
//
// World interface:
//   world.layers                     ordered far → near; each { name, enabled, render(renderer, ctx) }
//   world.updateCamera(ctx)          evaluate the camera for ctx.t (always called)
//   world.update(ctx)                simulation, LOD and fades for ctx.t (skipped when frozen)
//   world.prepare(ctx)               camera-relative transforms only, no decisions (always called)
//   world.post(ctx) -> params        exposure / bloom / tone-mapping parameters
import * as THREE from 'three';
import { Post } from './post.js';
import { Lod } from './lod.js';

export class Engine {
  constructor(canvas, { harness = false, msaa = 4 } = {}) {
    const renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, depth: false, stencil: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: harness, reversedDepthBuffer: true,
    });
    renderer.autoClear = false;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x000000, 1);
    renderer.info.autoReset = false;
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.reversedDepth = renderer.state.buffers.depth.getReversed ? renderer.state.buffers.depth.getReversed() : false;
    this.capabilities = {
      reversedDepth: renderer.capabilities.reversedDepthBuffer === true,
      floatRT: renderer.extensions.has('EXT_color_buffer_float'),
      maxTexture: renderer.capabilities.maxTextureSize,
    };
    this.harness = harness;
    this.lod = new Lod();
    this.post = new Post(renderer, { msaa });
    this.world = null;
    this.t = 0;
    this.frame = 0;
    this.size = { w: 1, h: 1, dpr: 1, renderScale: 1, rw: 1, rh: 1 };
    this.lastInfo = { calls: 0, triangles: 0, points: 0, lines: 0 };
    this.ctx = { t: 0, dt: 0, frame: 0, frozen: false, aspect: 1, width: 1, height: 1, engine: this, lod: this.lod };
  }

  setWorld(world) {
    this.world = world;
  }

  resize(w, h, dpr = 1, renderScale = 1) {
    const s = this.size;
    s.w = w; s.h = h; s.dpr = dpr; s.renderScale = renderScale;
    s.rw = Math.max(1, Math.round(w * dpr * renderScale));
    s.rh = Math.max(1, Math.round(h * dpr * renderScale));
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.post.setSize(s.rw, s.rh);
  }

  // Advance to absolute time t.
  //   freeze = false   live
  //   freeze = 'lod'   simulation advances, LOD decisions keep their previous values
  //   freeze = 'world' only the camera moves
  update(t, { freeze = false } = {}) {
    const ctx = this.ctx;
    ctx.dt = t - this.t;
    ctx.t = t;
    ctx.frame = this.frame;
    ctx.freeze = freeze;
    ctx.aspect = this.size.rw / this.size.rh;
    ctx.width = this.size.rw;
    ctx.height = this.size.rh;
    this.lod.frozen = freeze !== false;
    this.lod.t = t;
    this.t = t;
    const world = this.world;
    world.updateCamera(ctx);
    if (freeze !== 'world') world.update(ctx);
    world.prepare(ctx);
  }

  render() {
    const r = this.renderer;
    const ctx = this.ctx;
    r.info.reset();
    r.setRenderTarget(this.post.hdr);
    r.setClearColor(0x000000, 1);
    r.clear(true, true, false);
    for (const layer of this.world.layers) {
      if (!layer.enabled) continue;
      r.setRenderTarget(this.post.hdr);
      r.clearDepth();
      layer.render(r, ctx);
    }
    this.post.render(this.world.post(ctx), this.frame);
    const info = r.info.render;
    this.lastInfo = { calls: info.calls, triangles: info.triangles, points: info.points, lines: info.lines };
    this.frame++;
  }
}
