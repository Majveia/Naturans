// Boot: engine + world + mode (play | harness | bench).
import { Engine } from './engine/engine.js';
import { installHarness } from './harness/api.js';

const params = new URLSearchParams(location.search);
const harness = params.has('harness');
const bench = params.has('bench');
const canvas = document.getElementById('view');
const uiRoot = document.getElementById('ui');

const engine = new Engine(canvas, { harness, msaa: Number(params.get('msaa') ?? 4) });

const app = {
  engine,
  world: null,
  universe: null,
  params,
  harness,
  uiRoot,
  ready: Promise.resolve(),

  resize(w, h, dpr = 1, renderScale = 1) {
    engine.resize(w, h, dpr, renderScale);
  },

  async loadShot(name, opts = {}) {
    if (app.world && app.world.dispose && app.world !== app.universe) app.world.dispose();
    if (name.startsWith('st-')) {
      const { SelfTestWorld } = await import('./harness/selftest.js');
      const w = new SelfTestWorld(name);
      w.ui(uiRoot);
      app.world = w;
      engine.setWorld(w);
      return w.meta();
    }
    if (!app.universe) {
      const { Universe } = await import('./world/universe.js');
      app.universe = new Universe(app);
      await app.universe.init();
    }
    app.world = app.universe;
    engine.setWorld(app.universe);
    return app.universe.setShot(name, opts);
  },

  probe(name, ...args) {
    return app.world && app.world.probe ? app.world.probe(name, ...args) : null;
  },
};

window.__app = app;

if (harness) {
  const w = Number(params.get('w') || innerWidth), h = Number(params.get('h') || innerHeight);
  app.resize(w, h, 1, 1);
  installHarness(app);
} else if (bench) {
  import('./bench/bench.js').then((m) => m.runBench(app));
} else {
  start();
}

async function start() {
  const fit = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    app.resize(innerWidth, innerHeight, dpr, app.renderScale ?? 1);
  };
  fit();
  addEventListener('resize', fit);
  const { Universe } = await import('./world/universe.js');
  app.universe = new Universe(app);
  await app.universe.init();
  app.world = app.universe;
  engine.setWorld(app.universe);
  await app.universe.startPlay(params);
  let last = performance.now();
  const loop = (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    app.universe.tick(dt, now);
    engine.update(app.universe.clock);
    engine.render();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
