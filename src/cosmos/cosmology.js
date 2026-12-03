// Background cosmology (flat ΛCDM).
export const COSMOLOGY = { omegaM: 0.31, omegaL: 0.69, h: 0.68, boxMpc: 200 };

// Linear growth factor D(a) for flat ΛCDM (Carroll, Press & Turner 1992 fit), normalised D(1) = 1.
export function growth(a) {
  const f = (aa) => {
    const om = COSMOLOGY.omegaM / (COSMOLOGY.omegaM + COSMOLOGY.omegaL * aa * aa * aa);
    const ol = 1 - om;
    return (2.5 * aa * om) / (Math.pow(om, 4 / 7) - ol + (1 + om / 2) * (1 + ol / 70));
  };
  return f(a) / f(1);
}

