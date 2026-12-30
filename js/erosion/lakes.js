// What the map and the page need to know about lakes. The simulation itself is in src/water_balance.c.

// Kinds of water, as in src/model.h
const DRY_LAND = 0,
  OVERFLOWING = 1,
  CLOSED_LAKE = 2,
  SALT_FLAT = 3,
  OPEN_SEA = 4;
const SECONDS_PER_YEAR = 3.156e7;
const REFERENCE_RUNOFF_M = 0.3; // discharge is stored as an area; times this it is m3 per year

const waterDepth = (state, i) => state.waterLevel[i] - state.height[i];

// Files of the first version have no list of kinds. All their lakes overflow.
const allOverflowing = state =>
  Int8Array.from(state.height, (h, i) => (state.waterLevel[i] - h > 1 ? OVERFLOWING : DRY_LAND));

// Two numbers per point for the map colors: [is closed lake, is salt flat]. Dry points on the shore
// of a closed lake count as lake, so that the two water colors do not blend there.
function lakeColorsOf(mesh, state) {
  const marks = new Float32Array(2 * mesh.count),
    { triangles } = mesh;
  const isWet = i => waterDepth(state, i) > 1;
  for (let i = 0; i < mesh.count; i++) {
    const kind = state.lakeKind[i];
    if (kind === CLOSED_LAKE && isWet(i)) marks[2 * i] = 1;
    else if (kind === SALT_FLAT || kind === CLOSED_LAKE) marks[2 * i + 1] = 1;
  }
  for (let t = 0; t < triangles.length; t += 3) {
    const corners = [triangles[t], triangles[t + 1], triangles[t + 2]];
    if (!corners.some(i => isWet(i) && marks[2 * i])) continue;
    for (const i of corners) if (!isWet(i)) marks[2 * i] = 1;
  }
  return marks;
}

// Describes the lake at a mesh point: area, depth, salt flat around it, and its water balance in m3
// per second: { area, deepest, saltArea, rain, rivers, evaporation, outflow }.
function describeLake(mesh, state, point, settings) {
  const lake =
    state.lakeKind[point] === CLOSED_LAKE
      ? describeClosedLake(mesh, state, point)
      : describeOverflowingLake(mesh, state, point, settings);
  for (const key of ['rain', 'rivers', 'evaporation', 'outflow']) lake[key] /= SECONDS_PER_YEAR;
  return lake;
}

// Nothing leaves a closed lake: all that arrives at its lowest point evaporates, from the water and
// from the flat ground at the same level.
function describeClosedLake(mesh, state, point) {
  const lowestPointOf = i => {
    for (let steps = 0; steps < mesh.count && state.mainReceiver[i] !== i; steps++) i = state.mainReceiver[i];
    return i;
  };
  const lowest = lowestPointOf(point);
  const lake = { area: 0, deepest: 0, saltArea: 0, rain: 0, outflow: 0 };
  let arriving = state.discharge[lowest] * REFERENCE_RUNOFF_M;
  for (let i = 0; i < mesh.count; i++) {
    const kind = state.lakeKind[i];
    if (kind !== CLOSED_LAKE && kind !== SALT_FLAT) continue;
    if (Math.abs(state.waterLevel[i] - state.waterLevel[point]) >= 0.02 || lowestPointOf(i) !== lowest)
      continue;
    const area = mesh.areas[i],
      depth = waterDepth(state, i);
    if (depth > 0.02) {
      lake.area += area;
      lake.deepest = Math.max(lake.deepest, depth);
    } else {
      lake.saltArea += area;
    }
    lake.rain += (area * state.rainfall[i]) / 1e3;
    arriving -= (area * state.runoff[i]) / 1e3;
  }
  lake.rivers = Math.max(0, arriving);
  lake.evaporation = lake.rivers + lake.rain;
  return lake;
}

function describeOverflowingLake(mesh, state, point, settings) {
  // Join all connected points with the same water level.
  const belongs = i =>
    state.lakeKind[i] === state.lakeKind[point] &&
    waterDepth(state, i) > 0 &&
    Math.abs(state.waterLevel[i] - state.waterLevel[point]) < 0.02;
  const parent = new Int32Array(mesh.count).map((_, i) => i);
  const setOf = i => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    for (let c = 0; c < 3; c++) {
      const a = mesh.triangles[t + c],
        b = mesh.triangles[t + ((c + 1) % 3)];
      if (belongs(a) && belongs(b)) parent[setOf(a)] = setOf(b);
    }
  }
  const set = setOf(point),
    inLake = i => belongs(i) && setOf(i) === set;

  const lake = { area: 0, deepest: 0, saltArea: 0, rain: 0, evaporation: 0, outflow: 0 };
  for (let i = 0; i < mesh.count; i++) {
    if (!inLake(i)) continue;
    const area = mesh.areas[i],
      t = Math.max(0, airTemperature(settings.temperature, state.height[i]));
    const openWater = settings.lakeEvaporation * (300 + 25 * t + 0.05 * t ** 3);
    lake.area += area;
    lake.deepest = Math.max(lake.deepest, waterDepth(state, i));
    lake.rain += (area * state.rainfall[i]) / 1e3;
    lake.evaporation += (area * Math.max(openWater, state.rainfall[i] - state.runoff[i])) / 1e3;
    const next = state.mainReceiver[i];
    if (next !== i && !inLake(next)) lake.outflow += state.discharge[i] * REFERENCE_RUNOFF_M;
  }
  lake.rivers = Math.max(0, lake.evaporation + lake.outflow - lake.rain);
  return lake;
}
