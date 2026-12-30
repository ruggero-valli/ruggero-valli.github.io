// The starting landscapes, and the shapes from which they are built.

// ---- building blocks ----------------------------------------------------------------------------
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
// 0 below `from`, 1 above `to`, smooth in between
const smoothStep = (from, to, v) => {
  v = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return v * v * (3 - 2 * v);
};
const bell = (distance, width) => Math.exp(-((distance / width) ** 2));

// Irregular but smooth surfaces with values around -1 to 1, each a sum of 14 waves.
// x and y: waves per meter times 2 pi.
const WAVES = {
  broad: {
    x: [
      -3.9420453e-5, -0.000167860184, 4.9247888e-5, -0.000143613021, 2.7398855e-5, -8.428249e-6, 3.66294e-7,
      -2.0371332e-5, -0.000124374157, 5.8879813e-5, 0.000146192209, -1.9476787e-5, -9.4040133e-5,
      -2.6052536e-5,
    ],
    y: [
      0.00011351811, 5.0490659e-5, 5.5187312e-5, 0.000100108808, 9.1001243e-5, 0.00010872111, -0.000159862292,
      0.000105319961, 1.1606263e-5, -7.161329e-6, -3.5917477e-5, -0.000121929829, -2.4919653e-5,
      0.000152721208,
    ],
    phase: [
      1.009406341105, 6.09422110538, 3.242554554211, 0.728005113884, 3.91750167117, 4.88004393237,
      3.851613334429, 5.763551461052, 0.248769380925, 3.321224292448, 2.886092470406, 0.391753959623,
      4.029583729417, 5.35725012316,
    ],
  },
  medium: {
    x: [
      -0.00011773027, -9.3802435e-5, 0.000232304894, -4.1277469e-5, -0.000152981317, 8.4931165e-5,
      -6.7590976e-5, -9.3943163e-5, 0.000105140277, 3.3217968e-5, -7.8791115e-5, 9.9596329e-5,
      -0.000162570881, -7.2651271e-5,
    ],
    y: [
      6.2065612e-5, -0.000103982312, -4.8205533e-5, -9.2291355e-5, 0.000123948421, 0.000204143727,
      9.8177117e-5, -6.542373e-6, -8.564224e-5, -0.000205025473, 0.000172629556, -5.1365698e-5, 3.0049858e-5,
      -0.000196963584,
    ],
    phase: [
      0.673603385298, 0.656866550306, 1.268621907727, 5.557161194658, 4.271381386452, 5.335909190857,
      4.049112498086, 2.55438121982, 3.245756519336, 3.728715591405, 5.416847055827, 2.75320488102,
      5.606109949419, 3.856097250138,
    ],
  },
  fine: {
    x: [
      0.000376991286, 0.000263491198, -0.000282243487, -0.000275031708, -8.3515405e-5, 0.000289579924,
      -0.000302122963, -2.4808616e-5, 0.000135259912, 0.0005005323, -0.000177976728, 0.000175320319,
      4.7086209e-5, 0.000423505211,
    ],
    y: [
      -0.00028239575, -0.000391773894, 0.000226397387, 1.2064477e-5, -0.000168300922, 0.000116345671,
      -0.000110050971, 0.000182945511, -0.000127576543, 0.00021367271, -0.000373225685, -0.000186489253,
      0.000328162109, -0.000326598076,
    ],
    phase: [
      5.480165749679, 0.116347109995, 4.445325753588, 0.007537834286, 3.16272907253, 2.743660006359,
      1.277075233518, 2.041674850074, 5.065600322332, 1.988327106006, 0.936437038261, 4.388880274457,
      2.81828570352, 5.019884870945,
    ],
  },
};
const sumOfWaves = waves => (x, y) => {
  let sum = 0;
  for (let i = 0; i < waves.x.length; i++) sum += Math.sin(waves.x[i] * x + waves.y[i] * y + waves.phase[i]);
  return sum / Math.sqrt(waves.x.length / 2);
};
const broadWaves = sumOfWaves(WAVES.broad);
const mediumWaves = sumOfWaves(WAVES.medium);
const fineWaves = sumOfWaves(WAVES.fine);

// Repeats the given layers [rock, thickness] from `bottom` up to `top`, over a deep base of `deepRock`.
function repeatLayers(pattern, top, bottom = -9000, deepRock = 0) {
  const tops = [bottom],
    rocks = [deepRock];
  let z = bottom;
  for (let k = 0; z < top; k++) {
    const [rock, thickness] = pattern[k % pattern.length];
    rocks.push(rock);
    z += thickness;
    if (z < top) tops.push(z);
  }
  return { tops, rocks };
}

const FOLDED_PILE = { tops: [-2600, -2000, -1200, -800, 0, 900], rocks: [0, 1, 3, 2, 3, 2, 1] };

// The layers of the canyon in files of the first version, which did not store them.
function oldPlateauLayers() {
  const tops = [],
    rocks = [2];
  let z = -8000;
  while (z < 8000) {
    for (const [rock, thickness] of [
      [2, 300],
      [3, 200],
      [1, 300],
    ]) {
      tops.push(z);
      rocks.push(rock);
      z += thickness;
    }
  }
  return { tops, rocks };
}

// ---- shapes of single landscapes ----------------------------------------------------------------
// Mountain range: folds that run from south to north, 14 km apart
function rangeFolds(x, y) {
  const phase = (2 * Math.PI * (x + 2500 * broadWaves(x, y))) / 14e3;
  const size = 900 * Math.min(1.8, Math.max(0.2, 1 + 0.35 * mediumWaves(x, y)));
  return size * Math.sin(phase + 0.5 * Math.sin(phase));
}

// Basins and ranges: blocks between sharp faults, each tilted: the edge at the fault rises, the far
// edge sinks. Along the fault the movement comes and goes, so that ranges end.
const BLOCK_WIDTH = 27e3;
const faultPosition = (k, y) =>
  k * BLOCK_WIDTH + 3800 * Math.sin(y / 17e3 + 2.3 * k) + 2200 * Math.sin(y / 8.5e3 + 4.1 * k);
function blockUplift(x, y) {
  let k = Math.floor(x / BLOCK_WIDTH) + 1;
  while (faultPosition(k, y) > x) k--;
  const fault = faultPosition(k, y);
  const across = (x - fault) / (faultPosition(k + 1, y) - fault); // 0 at this fault, 1 at the next
  const along = 0.6 + 0.4 * Math.sin(2 * Math.PI * (y / 88e3 + 0.37 * k + 0.13 * Math.sin(k * 2.1)));
  return along * (across < 0.04 ? (across / 0.04) * 1.5 - 0.5 : 1 - (1.5 * (across - 0.04)) / 0.96) - 0.04;
}

// Old mountains: long folds that run slightly oblique to the map
function obliqueFolds(x, y) {
  const angle = (14 * Math.PI) / 180;
  const u = x * Math.cos(angle) - y * Math.sin(angle),
    v = x * Math.sin(angle) + y * Math.cos(angle);
  const phase = (2 * Math.PI * (u + 1500 * Math.sin((2 * Math.PI * v) / 70e3))) / 17e3;
  return (
    850 * (1 + 0.5 * Math.sin(2 * Math.PI * (v / 62e3 + u / 41e3))) * Math.sin(phase) +
    500 * Math.sin((2 * Math.PI * v) / 95e3)
  );
}

// Canyon plateau: the bends in which the river starts to flow, as y for a given x
function canyonPath(x) {
  x = Math.min(x, 100e3);
  return (
    25e3 +
    smoothStep(0, 14e3, Math.min(x, 100e3 - x)) *
      (6500 * Math.sin(x / 11.5e3 + 0.4) + 2200 * Math.sin(x / 4.3e3)) +
    60e3
  );
}

// Island: 0 in the middle, 1 near the coast, growing outward
function islandDistance(x, y) {
  const u = (x - 60e3) / 34e3,
    v = (y - 40e3 + 5e3 * Math.sin(x / 17e3)) / 19e3;
  return Math.sqrt(u * u + v * v) - 0.2 * broadWaves(x * 1.1, y * 1.1) - 0.1 * fineWaves(x * 0.5, y * 0.5);
}

// ---- the landscapes -----------------------------------------------------------------------------
// Settings that the sliders change
const DEFAULT_SETTINGS = {
  temperature: 12, // yearly mean at sea level, degrees C
  stormShare: 0.045, // share of the time with rain
  windFrom: 270, // main direction from which storms come, degrees from north
  windSpread: 35, // how much that direction varies, degrees
  windSpeed: 10, // in storms, m/s
  lakeEvaporation: 0, // 0: lakes only overflow, 1: as measured on open water
  upliftFactor: 1, // multiplies the uplift of the map
  erosionFactor: 1, // multiplies how fast rivers cut
  timeStep: 8000, // years
};

// Every landscape has:
//   name, note     what the person reads
//   size, sides    in m, and which sides are open to the sea
//   layers, shape  rock layers, and how far folds move them up or down at (x, y)
//   uplift         m per year at (x, y)
//   height         at the start; r is a random number from 0 to 1, cell the size of the cell
//   settings       where they differ from DEFAULT_SETTINGS
//   goal           years after which it stops
// and for the mesh and the first view:
//   scale          cell size compared with the other landscapes
//   fine           distance in m from the area with the smallest cells
//   growth         how fast cells grow with that distance, m per km
//   coarse         largest cells, m
//   view           part of the width to show first; phoneView: the same on a phone
//   section        ends of the cross section
const SCENARIOS = {
  range: {
    name: 'Mountain range',
    note: 'Folded layers over granite, sinking plains on both sides',
    size: [200e3, 100e3],
    layers: FOLDED_PILE,
    shape: (x, y) => (0.25 + 0.75 * bell(x - 100e3, 38e3)) * rangeFolds(x, y),
    uplift: (x, y) => {
      const d = Math.abs(x - 100e3 + 3000 * broadWaves(0, y));
      const nearCoast = Math.min(1, Math.max(0, (100e3 - Math.abs(x - 100e3)) / 25e3));
      return 1e-3 * bell(d, 21e3) - 0.27e-3 * bell(d - 48e3, 20e3) * nearCoast;
    },
    height: (x, y, r) => Math.max(0, 30 + 15 * fineWaves(x, y) + 10 * r),
    fine: x => Math.abs(x - 100e3) - 35e3,
  },

  blocks: {
    name: 'Basins and ranges',
    note:
      'A dry land breaks into tilted blocks. Closed lakes and salt flats form in the valleys ' +
      'between them',
    size: [160e3, 90e3],
    layers: { tops: [-900, -300, 500], rocks: [0, 1, 3, 2] },
    shape: (x, y) => 250 * broadWaves(x, y),
    uplift: (x, y) => 0.8e-3 * blockUplift(x, y) * smoothStep(0, 14e3, Math.min(x, 160e3 - x)),
    height: (x, y, r) => (180 + 15 * fineWaves(x, y)) * smoothStep(0, 12e3, Math.min(x, 160e3 - x)) + 8 * r,
    settings: { temperature: 16, stormShare: 0.025, lakeEvaporation: 1 },
    goal: 3e6,
  },

  plateau: {
    name: 'Canyon plateau',
    note:
      'A high plateau of flat layers. One river from the mountains in the east crosses it and cuts ' +
      'a long, deep canyon',
    size: [380e3, 170e3],
    sides: 'w',
    layers: repeatLayers(
      [
        [2, 330],
        [3, 220],
        [2, 260],
        [1, 300],
      ],
      4000,
      -110,
    ),
    shape: (x, y) => {
      const fromRiver = Math.max(0, Math.abs(y - canyonPath(x)) - 14e3);
      return (
        0.0015 * Math.min(x, 110e3) +
        125 +
        0.003 * fromRiver * (1 - smoothStep(108e3, 135e3, x)) +
        2600 * smoothStep(112e3, 150e3, x)
      );
    },
    uplift: x => 0.05e-3 + 0.1e-3 * smoothStep(115e3, 150e3, x),
    height: (x, y, r) => {
      const fromRiver = Math.abs(y - canyonPath(x));
      const fromGate = Math.hypot(x - 110e3, y - 85e3); // where the river leaves the mountains
      const inMountains = smoothStep(108e3, 135e3, x);
      const plateau =
        1485 +
        0.0015 * Math.min(x, 112e3) +
        (1 - inMountains) * (130 * smoothStep(0, 14e3, fromRiver) + 0.003 * Math.max(0, fromRiver - 14e3)) +
        40 * (1 - smoothStep(0, 9e3, x)) * smoothStep(3e3, 9e3, fromRiver) +
        15 * smoothStep(500, 2500, fromRiver);
      const mountains =
        inMountains *
        smoothStep(3e3, 30e3, fromGate) *
        (250 + 0.0045 * fromGate + 60 * broadWaves(x * 0.5, y * 0.5) + 120 * r);
      const frontRidge =
        500 * Math.exp(-(((x - 122e3) / 7e3) ** 2)) * smoothStep(4e3, 14e3, Math.abs(y - 85e3));
      return plateau * smoothStep(0, 3e3, Math.hypot(x, y - 85e3)) + mountains + frontRidge + r;
    },
    settings: { temperature: 10, stormShare: 0.025, windSpeed: 12, erosionFactor: 0.25, timeStep: 4000 },
    goal: 2e6,
    scale: 0.5,
    fine: (x, y) => Math.max(Math.abs(y - canyonPath(x)) - 12e3, x - 103e3),
    growth: 120,
    coarse: 8000,
    view: [0, 0.33],
    section: [
      [45e3, 65e3],
      [45e3, 105e3],
    ],
  },

  island: {
    name: 'Mountainous island',
    note: 'Short, steep rivers, a wet side and a dry side, sea all around',
    size: [120e3, 80e3],
    sides: 'wens',
    layers: { tops: [-1500, -500, 300], rocks: [0, 1, 2, 3] },
    shape: (x, y) => 900 * (1 - islandDistance(x, y)) + 0.5 * rangeFolds(x, y),
    uplift: (x, y) => {
      const d = islandDistance(x, y);
      return 1.1e-3 * Math.exp(-((d / 0.62) ** 2)) - 0.1e-3 * smoothStep(0.8, 1.3, d);
    },
    height: (x, y, r) => {
      const d = islandDistance(x, y);
      const land = d < 0.8 ? (120 * (0.8 - d)) / 0.8 + 10 * r : -900 * smoothStep(0.8, 1.7, d);
      return land * smoothStep(0, 4e3, Math.min(x, y, 120e3 - x, 80e3 - y));
    },
    settings: { temperature: 20, stormShare: 0.05, erosionFactor: 0.5, timeStep: 4000 },
    goal: 3e6,
    scale: 0.5,
    fine: (x, y) => (islandDistance(x, y) - 1.3) * 25e3,
    growth: 250,
    coarse: 8000,
    phoneView: [0.15, 0.85],
  },

  old: {
    name: 'Old mountains',
    note: 'A high folded range that hardly rises any more. It wears down to long ridges of hard rock',
    size: [200e3, 100e3],
    layers: repeatLayers(
      [
        [2, 900],
        [3, 350],
        [2, 600],
        [1, 450],
      ],
      9000,
      -5000,
    ),
    shape: obliqueFolds,
    uplift: x => 0.03e-3 * Math.exp(-(((x - 100e3) / 60e3) ** 4)),
    height: (x, y, r) => {
      const d = Math.abs(x - 100e3 + 5e3 * broadWaves(0, y));
      return 2600 * Math.exp(-((d / 52e3) ** 4)) * (1 + 0.1 * fineWaves(x, y)) + 30 + 40 * r;
    },
    settings: { temperature: 10, stormShare: 0.06, erosionFactor: 0.25, timeStep: 16000 },
    goal: 10e6,
  },

  blank: {
    name: 'Blank plain',
    note: 'Flat ground, flat rock layers and no uplift. Everything is up to you',
    size: [200e3, 100e3],
    layers: FOLDED_PILE,
    shape: () => 0,
    uplift: () => 0,
    height: (x, y, r, cell) =>
      25 + 8 * Math.min(1, mapWidth / 40e3) * fineWaves(x, y) + Math.min(6, 0.012 * cell) * r,
  },
};
const DEFAULT_GOAL = 4e6;
const settingsOf = key => ({ ...DEFAULT_SETTINGS, ...SCENARIOS[key].settings });

// Wanted cell size at every place of the painting grid. `smallest` is used in the fine area.
function planCellSizes(scenario, smallest, largest) {
  const sizes = new Float32Array(paintColumns * paintRows);
  for (let i = 0; i < sizes.length; i++) {
    const x = ((i % paintColumns) + 0.5) * paintCell,
      y = (((i / paintColumns) | 0) + 0.5) * paintCell;
    const away = scenario.fine ? Math.max(0, scenario.fine(x, y) / 1e3) : 0; // km
    const size = Math.min(scenario.coarse || largest, smallest + (scenario.growth || 60) * away);
    sizes[i] = size * (scenario.scale || 1);
  }
  return sizes;
}

// ---- folds and tilt made with the sliders -------------------------------------------------------
const FLAT_FOLDS = { height: 0, spacing: 14e3, direction: 90, irregularity: 1, tilt: 0, tiltDirection: 90 };

// Returns a function of (x, y): how far the layers are moved up (+) or down (-) there.
function foldSurface({ height, spacing, direction, irregularity, tilt, tiltDirection }) {
  const across = (direction * Math.PI) / 180,
    down = (tiltDirection * Math.PI) / 180;
  const steepness = Math.tan((tilt * Math.PI) / 180);
  const broadScale = 45e3 / (3.2 * spacing),
    mediumScale = 30e3 / (2.2 * spacing);
  return (x, y) => {
    let shift = -steepness * ((x - mapWidth / 2) * Math.sin(down) + (y - mapDepth / 2) * Math.cos(down));
    if (height > 0) {
      const bend = 0.18 * spacing * irregularity * broadWaves(x * broadScale, y * broadScale);
      const phase = (2 * Math.PI * (x * Math.sin(across) + y * Math.cos(across) + bend)) / spacing;
      const size = clamp(1 + 0.35 * irregularity * mediumWaves(x * mediumScale, y * mediumScale), 0.2, 1.8);
      shift += height * size * Math.sin(phase + 0.5 * Math.sin(phase));
    }
    return shift;
  };
}
