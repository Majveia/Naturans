// In-page harness API (window.__N). Driven by tools/harness/*.mjs through Playwright.
// Everything here is deterministic given (shot, seed, t).

function readCanvas(engine) {
  const gl = engine.gl;
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  const buf = new Uint8Array(w * h * 4);
  engine.renderer.setRenderTarget(null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  return { w, h, buf };
}

// Per-pixel max-channel absolute difference, aggregated into 16×16 blocks.
export function diffImages(a, b, block = 16) {
  const { w, h } = a;
  const bw = Math.ceil(w / block), bh = Math.ceil(h / block);
  const sums = new Float64Array(bw * bh), counts = new Float64Array(bw * bh);
  let total = 0;
  const A = a.buf, B = b.buf;
  for (let y = 0; y < h; y++) {
    const by = (y / block) | 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = Math.max(Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]), Math.abs(A[i + 2] - B[i + 2]));
      total += d;
      const bi = by * bw + ((x / block) | 0);
      sums[bi] += d; counts[bi]++;
    }
  }
  let blockMax = 0, at = 0;
  for (let i = 0; i < sums.length; i++) {
    const m = sums[i] / counts[i];
    if (m > blockMax) { blockMax = m; at = i; }
  }
  // Report the block position in top-down image coordinates.
  const bx = at % bw, byb = (at / bw) | 0;
  return { mean: total / (w * h), blockMax, blockX: bx * block, blockY: h - (byb + 1) * block };
}

function toPNGDataURL(img) {
  const { w, h, buf } = img;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx2 = c.getContext('2d');
  const id = ctx2.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * w * 4;
    id.data.set(buf.subarray(src, src + w * 4), y * w * 4);
  }
  ctx2.putImageData(id, 0, 0);
  return c.toDataURL('image/png');
}

// Calibrate the software rasterizer: shader ALU throughput and fill rate at a resolution.
function calibrate(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const gl = c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
  const vs = `#version 300 es
  in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
  const fs = (K) => `#version 300 es
  precision highp float; out vec4 o; uniform float u;
  void main(){ vec4 a = vec4(gl_FragCoord.xyxy * 0.001 + u); vec4 b = vec4(1.0001, 0.9999, 1.0002, 0.9998);
    for (int i = 0; i < ${K}; i++) { a = a * b + vec4(0.0001); }
    o = a; }`;
  const prog = (src) => {
    const pr = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, src]]) {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(pr, sh);
    }
    gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr); return pr;
  };
  const vb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const px = new Uint8Array(4);
  const time = (K, N) => {
    const pr = prog(fs(K)); gl.useProgram(pr);
    const loc = gl.getUniformLocation(pr, 'u');
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now();
    for (let i = 0; i < N; i++) { gl.uniform1f(loc, i); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
    return (performance.now() - t0) / N;
  };
  const passMs = time(1, 5);
  const ms512 = time(512, 3);
  const flops = 512 * 4 * 2 * w * h;
  const gflops = flops / ((ms512 - passMs) * 1e6);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return { w, h, passMs, gflops, fillMpix: (w * h) / (passMs * 1e3) };
}

export function installHarness(app) {
  const engine = () => app.engine;
  const store = new Map();
  let nextId = 1;

  const N = {
    version: 1,
    ready: app.ready,

    async load(shot, opts = {}) {
      const meta = await app.loadShot(shot, opts);
      return meta;
    },

    // Render the frame for time t. Returns timing + renderer counters.
    renderAt(t, { freeze = false } = {}) {
      const e = engine();
      const gl = e.gl;
      const px = new Uint8Array(4);
      const t0 = performance.now();
      e.update(t, { freeze });
      e.render();
      const t1 = performance.now();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t2 = performance.now();
      return { t, jsMs: t1 - t0, swMs: t2 - t0, waitMs: t2 - t1, ...e.lastInfo, rw: e.size.rw, rh: e.size.rh };
    },

    // Median timing of `n` renders at t (after one warm-up render).
    timeAt(t, n = 3) {
      N.renderAt(t);
      const runs = [];
      for (let i = 0; i < n; i++) runs.push(N.renderAt(t));
      const med = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(runs.length / 2)];
      return { ...runs[0], jsMs: med('jsMs'), swMs: med('swMs'), waitMs: med('waitMs') };
    },

    capture() {
      const id = nextId++;
      store.set(id, readCanvas(engine()));
      return id;
    },
    release(id) { store.delete(id); },
    diff(a, b) { return diffImages(store.get(a), store.get(b)); },
    png(id) { return toPNGDataURL(store.get(id)); },

    resize(w, h, dpr = 1, renderScale = 1) { app.resize(w, h, dpr, renderScale); return engine().size; },
    calibrate(w, h) { return calibrate(w, h); },
    caps() { return { ...engine().capabilities, reversedDepthActive: engine().reversedDepth }; },
    events() { return engine().lod.drainEvents(); },

    // Pop audit over [t0, t1]: tiles the interval, renders each tile end frozen ('lod') and live, and
    // bisects any tile whose excess exceeds tau down to single frames. A single-frame excess above
    // tau is a pop.
    async popAudit({ t0, t1, step = 0.25, fps = 60, tau = 4, freeze = 'lod', maxRenders = 4000, savePops = 4 }) {
      const dtf = 1 / fps;
      const pops = [];
      let renders = 0, worst = 0, worstAt = t0;
      const live = (t) => { renders++; N.renderAt(t); };
      const check = async (ta, tb) => {
        const frames = Math.max(1, Math.round((tb - ta) * fps));
        renders++; N.renderAt(tb, { freeze });
        const F = N.capture();
        live(tb);
        const L = N.capture();
        const d = N.diff(F, L);
        const perFrame = d.blockMax;
        if (frames === 1 && perFrame > worst) { worst = perFrame; worstAt = ta; }
        if (perFrame <= tau || renders > maxRenders) {
          if (frames > 1 && perFrame / frames > worst) { worst = Math.max(worst, perFrame / frames); }
          N.release(F); N.release(L);
          return;
        }
        if (frames === 1) {
          const pop = { t: ta, tb, ...d };
          if (pops.length < savePops) { pop.frozenPNG = N.png(F); pop.livePNG = N.png(L); }
          pops.push(pop);
          N.release(F); N.release(L);
          return;
        }
        N.release(F); N.release(L);
        live(ta);
        const tm = ta + Math.floor(frames / 2) * dtf;
        await check(ta, tm);
        await check(tm, tb);
      };
      live(t0);
      let ta = t0;
      while (ta < t1 - 1e-9) {
        const tb = Math.min(t1, ta + step);
        await check(ta, tb);
        ta = tb;
        if (renders > maxRenders) break;
      }
      return { pops, renders, worstPerFrame: worst, worstAt, truncated: renders > maxRenders };
    },

    uiRects() {
      const out = [];
      for (const el of document.querySelectorAll('[data-ui]')) {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        let op = 1, p = el;
        while (p && p !== document.body) { op *= parseFloat(getComputedStyle(p).opacity); p = p.parentElement; }
        const visible = cs.display !== 'none' && cs.visibility !== 'hidden' && op > 0.02 && r.width > 0 && r.height > 0;
        out.push({ role: el.dataset.ui, x: r.x, y: r.y, w: r.width, h: r.height, visible, opacity: op, touch: el.hasAttribute('data-touch') });
      }
      return { rects: out, vw: innerWidth, vh: innerHeight };
    },

    // Hooks used by input/physics tests (filled in by the app when the world supports them).
    probe(name, ...args) { return app.probe ? app.probe(name, ...args) : null; },
  };
  window.__N = N;
  return N;
}
