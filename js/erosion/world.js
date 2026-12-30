// Shared by the page and the background worker: size of the map, rocks, colors, climate formulas,
// and a way to look up any place in the triangle mesh.
//
// Lengths are in meters, x runs from west to east, y from south to north.

// ---- the map ------------------------------------------------------------------------------------
let mapWidth = 200e3,
  mapDepth = 100e3;
let openSides = 'we'; // sides open to the sea: letters n, e, s, w
// Cell sizes of the mesh are painted on a square grid with about 400 columns.
let paintCell = 500,
  paintColumns = 400,
  paintRows = 200;
let rainCell = 1000; // cell size of the grid on which the rain is worked out

function setMap(width, depth, sides) {
  mapWidth = width;
  paintCell = Math.max(width, depth) / 400;
  paintColumns = Math.max(8, Math.round(width / paintCell));
  paintCell = mapWidth / paintColumns;
  paintRows = Math.max(8, Math.round(depth / paintCell));
  mapDepth = paintRows * paintCell;
  openSides = sides === 'all' ? 'wens' : sides || 'we';
  const wanted = Math.min(2500, Math.max(500, Math.max(width, depth) / 200));
  rainCell = mapWidth / Math.max(4, Math.round(mapWidth / wanted));
}

function isAtSea(x, y) {
  if (openSides === 'river') {
    // only in old files: a gap in the middle of the west side
    return x <= 0 && Math.abs(y - mapDepth / 2) < Math.min(1500, mapDepth * 0.03);
  }
  return (
    (x <= 0 && openSides.includes('w')) ||
    (x >= mapWidth && openSides.includes('e')) ||
    (y >= mapDepth && openSides.includes('n')) ||
    (y <= 0 && openSides.includes('s'))
  );
}

// ---- rocks --------------------------------------------------------------------------------------
// The order is the same as in src/rock.c, which holds their hardness and steepest slopes.
const ROCKS = [
  { name: 'Granite', color: [201, 143, 143], note: 'hard' },
  { name: 'Sandstone', color: [217, 160, 91], note: 'medium' },
  { name: 'Marl', color: [143, 168, 138], note: 'soft, slides easily' },
  { name: 'Limestone', color: [185, 195, 207], note: 'hard, stands in cliffs' },
];
const SEDIMENT_COLOR = [240, 216, 150];
const WATER_COLOR = [74, 163, 223];
const CLOSED_LAKE_COLOR = [38, 166, 146];
const SALT_COLOR = [242, 235, 226];

const FAR = 1e30; // the top of a painted rock body that reaches the surface

// Rock layers are kept as { tops, rocks } from the bottom up: rocks[k] reaches up to tops[k], and
// the last rock has no top. Heights are measured before any uplift or folding.
function layerIndex(layers, z) {
  let low = 0,
    high = layers.tops.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (layers.tops[middle] < z) low = middle + 1;
    else high = middle;
  }
  return low;
}

// The rock at height z. `place` holds the values of one spot: uplifted, layerShift, and the
// painted body there (bodyRock, bodyBottom, bodyTop).
function rockAt(layers, z, place) {
  const inRock = z - place.uplifted;
  if (place.bodyRock >= 0 && inRock > place.bodyBottom && inRock <= place.bodyTop) return place.bodyRock;
  return layers.rocks[layerIndex(layers, inRock - place.layerShift)];
}

// ---- climate ------------------------------------------------------------------------------------
const saturationPressure = celsius => 611 * Math.exp((17.27 * celsius) / (celsius + 237.3));

// Cooling of rising saturated air, K per m. The same formula as moist_cooling() in src/rain.c.
const moistCooling = (mixingRatio, kelvin) =>
  (9.81 * (1 + (2.5e6 * mixingRatio) / (287 * kelvin))) /
  (1005 + (6.25e12 * mixingRatio * 0.622) / (287 * kelvin * kelvin));

// Rain on flat land at sea level, mm per year: vapor that condenses in air rising at 3 cm/s,
// times the share of the time with storms.
function flatLandRain(temperature, stormShare) {
  const kelvin = temperature + 273.15,
    pressure = saturationPressure(temperature);
  const cooling = moistCooling((0.622 * pressure) / (101325 - pressure), kelvin);
  const surrounding = cooling - (0.005 ** 2 * kelvin) / 9.81;
  return (((stormShare * 3.156e7 * 0.03 * pressure) / (461.5 * kelvin)) * cooling) / surrounding;
}

// Yearly mean temperature at height z. The same profile as in prepare_air() in src/rain.c.
let profileTemperature = null,
  temperatureProfile = null;
function airTemperature(seaTemperature, z) {
  if (profileTemperature !== seaTemperature) {
    profileTemperature = seaTemperature;
    temperatureProfile = [];
    const vapor = 0.95 * saturationPressure(seaTemperature);
    const mixingRatio = (0.622 * vapor) / (101325 - vapor);
    let pressure = 101325,
      celsius = seaTemperature;
    for (let level = 0; level <= 1400; level++) {
      temperatureProfile.push(celsius);
      const kelvin = celsius + 273.15,
        saturation = saturationPressure(celsius);
      const saturated = (0.622 * saturation) / (pressure - saturation);
      const cooling = mixingRatio < saturated ? 9.81 / 1005 : moistCooling(saturated, kelvin);
      pressure -= (pressure * 9.81 * 10) / (287 * kelvin);
      celsius = Math.max(-80, celsius - cooling * 10);
    }
  }
  return temperatureProfile[Math.min(1400, Math.max(0, Math.round(z / 10)))];
}

// ---- looking up places in the mesh --------------------------------------------------------------
// find(x, y) picks the triangle that holds a place. Then valueOf(field) gives the value there, mixed
// from the three corners, and nearestPoint() the closest corner.
class PlaceFinder {
  constructor(points, triangles) {
    this.points = points;
    this.triangles = triangles;
    this.weights = [0, 0, 0];
    this.triangle = 0;

    // Sort the triangles into square bins, so that few have to be tried.
    const triangleSize = Math.sqrt((mapWidth * mapDepth) / (triangles.length / 3));
    this.binSize = Math.max(mapWidth / 900, triangleSize * 1.5);
    this.binColumns = Math.ceil(mapWidth / this.binSize);
    this.binRows = Math.ceil(mapDepth / this.binSize);
    const bins = this.binColumns * this.binRows;
    this.binStart = new Int32Array(bins + 1);
    this.forEachBin(bin => this.binStart[bin + 1]++);
    for (let bin = 0; bin < bins; bin++) this.binStart[bin + 1] += this.binStart[bin];
    const nextFree = this.binStart.slice();
    this.binned = new Int32Array(this.binStart[bins]);
    this.forEachBin((bin, t) => {
      this.binned[nextFree[bin]++] = t;
    });
  }

  // Calls action(bin, t) for all bins that triangle t (index of its first corner) may touch.
  forEachBin(action) {
    const { points: p, triangles, binSize, binColumns, binRows } = this;
    for (let t = 0; t < triangles.length; t += 3) {
      const a = triangles[t] * 2,
        b = triangles[t + 1] * 2,
        c = triangles[t + 2] * 2;
      const x0 = (Math.min(p[a], p[b], p[c]) / binSize) | 0;
      const x1 = Math.min(binColumns - 1, (Math.max(p[a], p[b], p[c]) / binSize) | 0);
      const y0 = (Math.min(p[a + 1], p[b + 1], p[c + 1]) / binSize) | 0;
      const y1 = Math.min(binRows - 1, (Math.max(p[a + 1], p[b + 1], p[c + 1]) / binSize) | 0);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) action(y * binColumns + x, t);
    }
  }

  find(x, y) {
    x = Math.min(mapWidth, Math.max(0, x));
    y = Math.min(mapDepth, Math.max(0, y));
    const { points: p, triangles, binSize, binColumns, binRows, weights } = this;
    const bin =
      Math.min(binRows - 1, (y / binSize) | 0) * binColumns + Math.min(binColumns - 1, (x / binSize) | 0);
    let best = -1e9;
    this.triangle = -1;
    for (let k = this.binStart[bin]; k < this.binStart[bin + 1]; k++) {
      const t = this.binned[k];
      const a = triangles[t] * 2,
        b = triangles[t + 1] * 2,
        c = triangles[t + 2] * 2;
      const abx = p[b] - p[a],
        aby = p[b + 1] - p[a + 1],
        acx = p[c] - p[a],
        acy = p[c + 1] - p[a + 1];
      const area = abx * acy - aby * acx;
      const u = ((x - p[a]) * acy - (y - p[a + 1]) * acx) / area;
      const v = (abx * (y - p[a + 1]) - aby * (x - p[a])) / area;
      const inside = Math.min(u, v, 1 - u - v); // negative outside the triangle
      if (inside > best) {
        best = inside;
        this.triangle = t;
        weights[0] = 1 - u - v;
        weights[1] = u;
        weights[2] = v;
        if (inside >= 0) break;
      }
    }
    return this.triangle >= 0;
  }

  valueOf(field) {
    const { triangle: t, triangles, weights: w } = this;
    return w[0] * field[triangles[t]] + w[1] * field[triangles[t + 1]] + w[2] * field[triangles[t + 2]];
  }

  nearestPoint() {
    const w = this.weights;
    const corner = w[0] >= w[1] && w[0] >= w[2] ? 0 : w[1] >= w[2] ? 1 : 2;
    return this.triangles[this.triangle + corner];
  }
}
