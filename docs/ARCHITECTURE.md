# Architecture

Read this before changing any module. It is the contract between modules (and between the parallel
agents that build them). `PLAN.md` says *why*; this file says *how it fits together*.

## One world, four frames

```
cosmos  (unit Mpc, comoving at a = 1, origin = box centre)     src/layers/cosmos.js
  └─ galaxy G*  (unit pc, disk in XZ, +Y north)                 src/layers/galaxy.js
       └─ system S*  (unit m, ecliptic XY, +Z north)            src/layers/system.js
            └─ planet Veyra  (unit m, rotating body frame, +Z spin axis)   src/layers/planet.js
```

* `src/world/frames.js`: `Frame` (origin in parent units + rotation quaternion), `convertPoint`,
  `convertQuat`, `convertDir`. Everything on the CPU is **float64**.
* `src/world/universe.js`: builds the frames, the ephemeris (`src/sim/nbody.js`), the terrain, and
  the layers; owns the clocks (`a`, `galaxyMyr`, `sysTime`, `spin`, `ev`) and the camera. Each frame it
  converts the camera into every layer's frame (`U.views[layer.name]`).
* The camera is `{frame, pos, q, fov}` in any frame. Shots produce it with `src/cinema/rig.js`.

## Precision rules (no jitter at any scale)

1. Never send a large coordinate to the GPU. Every drawable has a float64 origin in its layer frame;
   its `position` is set each frame to `origin − view.pos` (camera-relative) on the CPU. Vertex data
   is stored relative to that origin (e.g. terrain chunks relative to the chunk centre, local stars
   relative to S*, the town relative to its plateau centre).
2. The layer camera sits at the origin with the view rotation only (`Layer.prepare`).
3. Depth is reversed-Z with a 32-bit float depth buffer; each layer clears depth and chooses its own
   near/far. Near planes must be a pure function of the camera pose (never of the previous frame).

## Photometry contract

* Shaders output **pre-exposed scene luminance**: kcd/m² × `view.exposure` (`2^ev`). Clamp outputs to
  60 000 (half-float target). Post applies bloom (a PSF) and ACES with a black toe; true #000 survives.
* Point-like sources go through `src/render/points.js` (`POINT_HEAD` + `footprint()`): luminous
  intensity in **cd / unit²**, flux-conserving Gaussian footprint, resolved sources grow with
  `radius/d` at constant surface brightness. Total flux must match across every representation swap
  (cosmos particle ↔ galaxy particles; star point ↔ limb-darkened disk; planet point ↔ sphere).
* Physical inputs: `src/core/color.js` (`blackbodyRGB`, `SUN_CANDELA`), `src/world/system-def.js`
  (star and planets), `src/planet/atmosphere.js` (Rayleigh/Mie, Chapman, twilight sky irradiance).

## Layer interface (`src/world/layer.js`)

```js
class MyLayer extends Layer {          // super(U, 'name', 'frameName')
  async init()                         // build data; register probes in U.probes.<name>
  update(ctx, view)                    // ALL LOD / fade / representation decisions, via ctx.lod.decide()
  prepare(ctx, view)                   // camera-relative transforms + uniforms only (no decisions)
  render(renderer, ctx)                // default: renderer.render(this.scene, this.camera)
}
```

`view = {frame, pos, q, fov, aspect, unit, exposure}`; `ctx = {t, dt, height, width, lod, freeze}`.

## LOD contract (enforced by the pop audit)

* Every LOD choice goes through `ctx.lod.decide(key, fn)` inside `update`. With `freeze: 'lod'` the
  harness renders frame *t+dt* with decisions frozen at *t*, and again live; any 16×16 block that
  differs by more than τ = 4 levels in a single frame is a **pop** and fails the gate.
* Fades are functions of continuous quantities (distance, angular size, altitude), never of time or
  history, so any frame is reproducible from its time alone. A rendered frame must be a pure function
  of `t` (determinism: the harness renders frames out of order).
* Representation swaps must be invisible: matched flux, matched geometry (CDLOD morphing makes a
  fully-morphed child identical to its parent), cross-fades over a range of angular size.

## Shots (`src/shots/index.js`)

A shot is `fn(U) → {duration, stills[], timing[], pop: {t0, t1}, rig, clock[], setup?, actors?}`.
`signature` is one unbroken take through every scale; golden shots 01–11 are windows into it, 12
(`drive`) is its own rig. Clock keys (`a`, `sysDays`, `ev`, …) are PCHIP-interpolated.

## Physics (pure modules, unit-tested)

* `src/sim/nbody.js`: Yoshida-4 symplectic N-body, `Ephemeris` (deterministic, checkpointed).
* `src/planet/terrain.js`: cube-sphere height field; `groundHeight` is exactly the rendered finest
  triangles. `src/actors/player.js`, `src/actors/vehicle.js`: walker and rover against it.
* `test/*.test.mjs`: energy drift, orbit stability, 1000 + 1000 random spawns never through the
  ground or into buildings, with mutants that prove the checks can fail.

## Verification tools

| command | what |
|---|---|
| `node tools/harness/peek.mjs <shot> <t,t,…> <outDir> [w h]` | quick renders, timings, probes (dev) |
| `node tools/harness/shots.mjs --iter N --set golden\|signature\|all` | golden shots + timing + pop audit |
| `python3 tools/harness/metrics.py shots/N --contact signature` | OLED black/haze, banding, contact sheet |
| `node tools/harness/report.mjs shots/N` | apply `gates.json` → report.md |
| `node tools/harness/selftest.mjs` | prove every detector catches its seeded defect |
| `node tools/harness/iterate.mjs --iter N --prev M --round R` | the whole loop + blind critic prep |
| `node tools/harness/decide.mjs --iter N --round R` | keep/revert + regenerate SCOREBOARD.md |
| `npm test` | physics invariants |

Budgets (`tools/harness/gates.json`): desktop 1920×1080 at 16.7 ms modelled GPU, ≤ 6 ms JS,
≤ 1500 draw calls; phone 1560×720 at 33.3 ms modelled GPU, ≤ 7.5 ms JS, ≤ 400 calls. GPU time is
modelled from SwiftShader time × calibrated GFLOPS ratio; JS time and counts are measured directly.
