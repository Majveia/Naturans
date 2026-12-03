// Look-dev shots: one planet (Veyra), ten art directions (src/planet/artdir.js), two views each:
//   t ∈ [0, 1): orbit, 3.2 R from the centre, the town's hemisphere in afternoon light with the
//               terminator in frame;
//   t ∈ [1, 2): an oblique aerial of the coast from 1.8 km over the sea south-west of the town, looking at
//               the escarpment with the sun low in the west (side light).
// Same epoch, sun elevation and exposure for every variant so the comparison is about the look only.
import { DAY } from '../sim/nbody.js';
import { ARTDIRS } from '../planet/artdir.js';
import { qlook, norm } from '../world/frames.js';
import { TOWN_SITE } from '../surface/town-layout.js';

const deg = Math.PI / 180;
const SYS_DAYS = 0.42 * 365.25;
const SUN_ELEV = 24 * deg;

function spinFor(U) {
  if (U.lookdevSpin === undefined) U.lookdevSpin = U.solveSpinForSunElevation(SYS_DAYS * DAY, SUN_ELEV);
  return U.lookdevSpin;
}

function orbitPose(U) {
  const T = U.terrain;
  const town = T.townDir;
  const sun = U.sunDirPlanet;
  // Swing from the town towards the subsolar side so the lit hemisphere fills most of the disk and the
  // terminator crosses the far limb.
  const dir = norm([town[0] + 0.55 * sun[0], town[1] + 0.55 * sun[1], town[2] + 0.55 * sun[2]]);
  const pos = dir.map((c) => c * 3.2 * T.R);
  // Look at the centre with the planet's north up.
  return { frame: U.frames.planet, pos, q: qlook([-dir[0], -dir[1], -dir[2]], [0, 0, 1]), fov: 40 };
}

function coastPose(U) {
  const T = U.terrain;
  const r = 6000, az = 250 * deg;
  // Town-local z is above the plateau datum (TOWN_SITE.plateau m above sea level).
  const pos = T.townLocalToPlanet(r * Math.cos(az), r * Math.sin(az), 1800 - TOWN_SITE.plateau);
  const target = T.townLocalToPlanet(0, 300, 0);
  const look = [target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]];
  const up = norm(pos);
  return { frame: U.frames.planet, pos, q: qlook(look, up), fov: 50 };
}

function lookdev(id) {
  return (U) => {
    const spin = spinFor(U);
    return {
      duration: 2,
      stills: [0.5, 1.5],
      timing: [],
      pop: null,
      setup: (UU) => UU.setArtDir && UU.setArtDir(id),
      clock: [{ t: 0, sysDays: SYS_DAYS, spin, ev: -4.0 }, { t: 2, sysDays: SYS_DAYS, spin, ev: -4.0 }],
      rig: { pose: (t, UU) => (t < 1 ? orbitPose(UU) : coastPose(UU)) },
    };
  };
}

export const LOOKDEV_SHOTS = Object.fromEntries(ARTDIRS.map((a) => [`lookdev-${a.id}`, lookdev(a.id)]));
export const LOOKDEV_SET = ARTDIRS.map((a) => `lookdev-${a.id}`);
