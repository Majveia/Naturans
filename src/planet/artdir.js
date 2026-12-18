// Planet art directions for look-dev (pure data). One planet, ten original looks, each grounded in a
// physical story: what the atmosphere is made of, what pigments life evolved under a cool G8 star
// (Ilvane, 5450 K, redder than the Sun), what the rocks and the sea are. The renderer reads the
// active direction through `artUniforms()`; the critic cuts ten to three, the owner picks one
// (DECISIONS.md), and that one becomes Veyra's look before other planets get theirs.
//
// Units: albedos are linear sRGB reflectances (0–1, natural surfaces 0.03–0.45, fresh snow ~0.8);
// `rayleigh` scales Earth-like Rayleigh coefficients (column mass × composition); `mie` is the sea-level
// aerosol scattering coefficient (1/m) and `mieH` its scale height (m); `absorb` is an extra ozone-like
// absorption tint (1/m at sea level, per channel) that colours twilight; `cloud.cover` is a fraction.

export const ARTDIRS = [
  {
    id: 'basalt-gold', name: 'Basalt & Gold',
    idea: 'Flood-basalt escarpments under dry golden grass; a slate sea; clean blue air with a faint salt haze.',
    sky: { rayleigh: 0.8, mie: 18e-6, mieH: 1400, g: 0.78, absorb: [0, 0, 0] },
    sea: { deep: [0.004, 0.014, 0.02], shallow: [0.03, 0.07, 0.07], rough: 0.09 },
    land: { veg: [0.16, 0.14, 0.07], vegDry: [0.26, 0.21, 0.11], scrub: [0.07, 0.09, 0.05], rock: [0.09, 0.085, 0.08], sand: [0.32, 0.28, 0.21], snow: [0.78, 0.8, 0.84] },
    cloud: { cover: 0.42, kind: 'cumulus', tint: [1, 1, 1] },
    lights: [1.0, 0.72, 0.45],
  },
  {
    id: 'black-canopy', name: 'Black Canopy',
    idea: 'Under a redder star, leaves evolved to absorb everything: near-black forests over pale limestone coasts; a deep, thin indigo sky.',
    sky: { rayleigh: 0.62, mie: 9e-6, mieH: 1200, g: 0.8, absorb: [0, 0, 0] },
    sea: { deep: [0.003, 0.01, 0.025], shallow: [0.05, 0.12, 0.13], rough: 0.08 },
    land: { veg: [0.025, 0.026, 0.03], vegDry: [0.06, 0.055, 0.05], scrub: [0.035, 0.035, 0.04], rock: [0.38, 0.36, 0.32], sand: [0.52, 0.5, 0.45], snow: [0.8, 0.82, 0.86] },
    cloud: { cover: 0.35, kind: 'cumulus', tint: [1, 1, 1] },
    lights: [0.86, 0.9, 1.0],
  },
  {
    id: 'rust-veldt', name: 'Rust Veldt',
    idea: 'Iron-oxide soils and olive-black scrub; fine dust keeps the sky apricot at the horizon; a teal, sediment-rich sea.',
    sky: { rayleigh: 0.75, mie: 42e-6, mieH: 2200, g: 0.72, absorb: [0, 0.4e-6, 1.1e-6] },
    sea: { deep: [0.006, 0.02, 0.02], shallow: [0.06, 0.11, 0.09], rough: 0.1 },
    land: { veg: [0.09, 0.08, 0.04], vegDry: [0.33, 0.2, 0.11], scrub: [0.06, 0.055, 0.035], rock: [0.24, 0.12, 0.07], sand: [0.42, 0.26, 0.16], snow: [0.74, 0.7, 0.68] },
    cloud: { cover: 0.22, kind: 'cirrus', tint: [1, 0.96, 0.92] },
    lights: [1.0, 0.62, 0.32],
  },
  {
    id: 'violet-moor', name: 'Violet Moor',
    idea: 'Retinal-pigment heath reflects violet and absorbs green; peat bogs and granite tors; silver overcast and a grey-green sea.',
    sky: { rayleigh: 0.85, mie: 24e-6, mieH: 1600, g: 0.76, absorb: [0, 0, 0] },
    sea: { deep: [0.006, 0.014, 0.012], shallow: [0.05, 0.08, 0.06], rough: 0.12 },
    land: { veg: [0.12, 0.05, 0.14], vegDry: [0.18, 0.1, 0.17], scrub: [0.06, 0.035, 0.06], rock: [0.16, 0.15, 0.15], sand: [0.28, 0.26, 0.22], snow: [0.8, 0.8, 0.84] },
    cloud: { cover: 0.68, kind: 'stratus', tint: [0.96, 0.97, 1] },
    lights: [0.78, 0.86, 1.0],
  },
  {
    id: 'salt-archipelago', name: 'Salt Archipelago',
    idea: 'A shallow-sea world: white salt pans, turquoise lagoons over carbonate sand, pink halophile flats, a high cerulean sky.',
    sky: { rayleigh: 0.9, mie: 14e-6, mieH: 1000, g: 0.8, absorb: [0, 0, 0] },
    sea: { deep: [0.004, 0.02, 0.04], shallow: [0.1, 0.32, 0.32], rough: 0.07 },
    land: { veg: [0.3, 0.16, 0.17], vegDry: [0.42, 0.34, 0.3], scrub: [0.12, 0.1, 0.07], rock: [0.3, 0.28, 0.25], sand: [0.62, 0.6, 0.55], snow: [0.82, 0.83, 0.86] },
    cloud: { cover: 0.3, kind: 'cumulus', tint: [1, 1, 1] },
    lights: [1.0, 0.85, 0.7],
  },
  {
    id: 'sulphur-coast', name: 'Sulphur Coast',
    idea: 'An active volcanic margin: ochre and sulphur-yellow tuffs, black lava deltas, sulphate haze that whitens the sky and reddens dusk.',
    sky: { rayleigh: 0.8, mie: 55e-6, mieH: 3000, g: 0.7, absorb: [0, 0.2e-6, 0.9e-6] },
    sea: { deep: [0.008, 0.016, 0.012], shallow: [0.08, 0.1, 0.06], rough: 0.11 },
    land: { veg: [0.08, 0.09, 0.04], vegDry: [0.36, 0.3, 0.1], scrub: [0.05, 0.05, 0.03], rock: [0.05, 0.048, 0.046], sand: [0.44, 0.36, 0.14], snow: [0.7, 0.7, 0.66] },
    cloud: { cover: 0.5, kind: 'stratus', tint: [1, 0.97, 0.9] },
    lights: [1.0, 0.55, 0.25],
  },
  {
    id: 'glass-tundra', name: 'Glass Tundra',
    idea: 'A cold epoch: obsidian flows, blue-white lichen fields, sea ice in leads of cyan water; a low sun and long shadows.',
    sky: { rayleigh: 0.95, mie: 8e-6, mieH: 900, g: 0.82, absorb: [0, 0, 0] },
    sea: { deep: [0.002, 0.012, 0.02], shallow: [0.04, 0.16, 0.2], rough: 0.06 },
    land: { veg: [0.36, 0.4, 0.42], vegDry: [0.5, 0.52, 0.54], scrub: [0.12, 0.14, 0.15], rock: [0.03, 0.03, 0.035], sand: [0.4, 0.4, 0.42], snow: [0.84, 0.86, 0.9] },
    cloud: { cover: 0.4, kind: 'cirrus', tint: [0.95, 0.98, 1] },
    lights: [0.7, 0.85, 1.0],
  },
  {
    id: 'kelp-twilight', name: 'Kelp Twilight',
    idea: 'Ocean almost everywhere; rafts of amber floating kelp form drifting islands; marine stratocumulus decks and a dark navy sea.',
    sky: { rayleigh: 0.82, mie: 30e-6, mieH: 1100, g: 0.78, absorb: [0, 0, 0] },
    sea: { deep: [0.002, 0.006, 0.016], shallow: [0.02, 0.06, 0.08], rough: 0.13 },
    land: { veg: [0.2, 0.13, 0.04], vegDry: [0.28, 0.2, 0.08], scrub: [0.1, 0.07, 0.03], rock: [0.11, 0.1, 0.09], sand: [0.3, 0.27, 0.22], snow: [0.8, 0.8, 0.82] },
    cloud: { cover: 0.72, kind: 'stratus', tint: [1, 1, 1] },
    lights: [1.0, 0.78, 0.5],
  },
  {
    id: 'copper-steppe', name: 'Copper Steppe',
    idea: 'Terracotta plateaus and blue-green copper-mineral grasses; dry continental air; a rose band at every dusk.',
    sky: { rayleigh: 0.72, mie: 20e-6, mieH: 1800, g: 0.76, absorb: [0, 0.25e-6, 0.5e-6] },
    sea: { deep: [0.004, 0.016, 0.02], shallow: [0.05, 0.12, 0.11], rough: 0.1 },
    land: { veg: [0.07, 0.15, 0.13], vegDry: [0.18, 0.22, 0.17], scrub: [0.04, 0.07, 0.06], rock: [0.3, 0.16, 0.1], sand: [0.45, 0.32, 0.22], snow: [0.78, 0.76, 0.78] },
    cloud: { cover: 0.28, kind: 'cumulus', tint: [1, 0.98, 0.96] },
    lights: [0.6, 1.0, 0.82],
  },
  {
    id: 'moss-fjord', name: 'Moss Fjord',
    idea: 'Glacier-cut granite fjords under deep green moss; heavy weather rolling in from the sea; mirror-calm inlets.',
    sky: { rayleigh: 0.88, mie: 26e-6, mieH: 1300, g: 0.77, absorb: [0, 0, 0] },
    sea: { deep: [0.003, 0.012, 0.012], shallow: [0.03, 0.08, 0.07], rough: 0.05 },
    land: { veg: [0.04, 0.09, 0.035], vegDry: [0.1, 0.13, 0.06], scrub: [0.03, 0.05, 0.025], rock: [0.2, 0.2, 0.21], sand: [0.3, 0.29, 0.26], snow: [0.82, 0.84, 0.88] },
    cloud: { cover: 0.62, kind: 'cumulus', tint: [0.94, 0.95, 0.97] },
    lights: [1.0, 0.88, 0.62],
  },
];

export const DEFAULT_ARTDIR = 'basalt-gold';

export function artDir(id) {
  return ARTDIRS.find((a) => a.id === id) || ARTDIRS.find((a) => a.id === DEFAULT_ARTDIR);
}
