// Planet layer (frame: planet Veyra, unit m, rotating body frame, +Z spin axis).
//
// Composition of renderers that share one set of planet-frame uniforms (src/planet/render/common.js):
//   sky      src/planet/render/sky.js            atmosphere shell, transmits the layers behind it
//   terrain  src/planet/render/terrain-render.js CDLOD cube-sphere + water
//   town     src/surface/render/town.js          buildings, roads, lamps
// The resolved disk fades in from the system layer's point at 1.5–3.5 px radius ('planet.disk'); while
// it fades, everything draws additively so total flux is continuous.
import { Layer } from '../world/layer.js';
import { STAR } from '../world/system-def.js';
import { SUN_CANDELA, blackbodyRGB } from '../core/color.js';
import { logFade } from '../engine/lod.js';
import { makeShared, applyArtDir } from '../planet/render/common.js';
import { TerrainRenderer } from '../planet/render/terrain-render.js';
import { SkyRenderer } from '../planet/render/sky.js';
import { TownRenderer } from '../surface/render/town.js';

export class PlanetLayer extends Layer {
  constructor(U) {
    super(U, 'planet', 'planet');
    this.near = 0.05;
    this.far = 1e12;
  }

  async init() {
    const U = this.U;
    this.T = U.terrain;
    this.shared = makeShared();
    this.town = new TownRenderer(this, this.shared);
    this.terrain = new TerrainRenderer(this, this.shared);
    this.sky = new SkyRenderer(this, this.shared);
    this.parts = [this.sky, this.terrain, this.town];
    this.town.init();
    this.terrain.init();
    this.sky.init();
    this.setArtDir(U.artDir);
    U.probes.planet = () => ({ chunks: this.terrain.selected.length, cache: this.terrain.cache.size, maxDepth: Math.max(0, ...this.terrain.selected.map((s) => s.k)) });
  }

  // Art direction (src/planet/artdir.js): surface palette now; sky coefficients via the sky renderer.
  setArtDir(a) {
    if (!a || !this.shared) return;
    applyArtDir(this.shared, a);
    if (this.sky.setArtDir) this.sky.setArtDir(a);
  }

  update(ctx, view) {
    const cam = view.pos;
    const ppr = ctx.height / (2 * Math.tan((view.fov * Math.PI) / 360));
    const px = (this.T.R / Math.hypot(...cam)) * ppr;
    this.diskGain = ctx.lod.decide('planet.disk', () => logFade(px, 1.5, 3.5));
    this.enabled = this.diskGain > 0;
    if (!this.enabled) return;
    this.alt = Math.hypot(...cam) - this.T.R;
    for (const p of this.parts) p.update(ctx, view);
  }

  prepare(ctx, view) {
    if (!this.enabled) return;
    const U = this.U, cam = view.pos;
    // Near plane from altitude above the highest ground (reverse float depth keeps far precision).
    const alt = Math.max(1, this.alt - 9000);
    this.near = Math.min(Math.max(0.05, alt * 0.02), 1e5);
    super.prepare(ctx, view);
    // Photometry: solar illuminance at Veyra (lux) → pre-exposed kcd, coloured by the star's spectrum.
    const E = (STAR.luminosity * SUN_CANDELA) / (U.sunDistance * U.sunDistance);
    const col = blackbodyRGB(STAR.teff);
    const sE = E * 1e-3 * view.exposure;
    const s = this.shared, o = this.town.origin;
    s.camPlanet.value.set(cam[0], cam[1], cam[2]);
    s.sunDir.value.set(...U.sunDirPlanet);
    s.sunE.value.set(col[0] * sE, col[1] * sE, col[2] * sE);
    s.townOff.value.set(cam[0] - o[0], cam[1] - o[1], cam[2] - o[2]);
    s.lampLux.value = (25 / Math.PI) * 1e-3 * view.exposure;   // ~25 lux under a street lamp
    const additive = this.diskGain < 1;
    for (const p of this.parts) p.prepare(ctx, view, this.diskGain, additive);
  }
}
