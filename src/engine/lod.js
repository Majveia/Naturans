// LOD / fade registry.
//
// Contract (enforced by the pop audit in the harness):
//   * Every LOD decision, representation swap and fade factor goes through `lod.decide(key, fn)`,
//     evaluated in world.update(ctx). Rendering and world.prepare(ctx) never make decisions; they
//     only turn the current camera into camera-relative transforms.
//   * Freeze modes (engine.update(t, { freeze })):
//       'lod'   – simulation advances, every decide() returns its previous value. The harness renders
//                 frame t+dt with LOD frozen at t and live; the difference is the image change caused
//                 purely by LOD evolution. Smooth fades give a small per-frame excess; pops do not.
//       'world' – nothing but the camera moves (secondary screen for undeclared discontinuities).
//   * All fades are functions of continuous quantities (distance, angular size, altitude), never of
//     time-based hysteresis, so any frame can be reproduced from its camera pose alone.
export class Lod {
  constructor() {
    this.frozen = false;
    this.cache = new Map();
    this.events = [];
    this.maxEvents = 4000;
    this.t = 0;
  }

  decide(key, fn) {
    if (this.frozen && this.cache.has(key)) return this.cache.get(key);
    const v = fn();
    const prev = this.cache.get(key);
    if (prev !== undefined && typeof v !== 'object' && prev !== v && typeof v !== 'number') this.event('switch', { key, from: prev, to: v });
    this.cache.set(key, v);
    return v;
  }

  event(kind, detail) {
    if (this.events.length >= this.maxEvents) this.events.shift();
    this.events.push({ kind, detail, t: this.t });
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }
}

export function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

export function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

// Fade on a logarithmic quantity (e.g. angular size spanning decades).
export function logFade(x, lo, hi) {
  if (!(x > 0)) return 0;
  return smoothstep(Math.log(lo), Math.log(hi), Math.log(x));
}
