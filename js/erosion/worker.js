// Background worker: owns the simulation. It gets messages from the page (see `handlers`), and sends
// back meshes and frames. A frame holds the state of the land at one moment.
importScripts('world.js', 'scenarios.js', 'mesh.js', 'delaunator.min.js', 'core.js');

// ---- the core -----------------------------------------------------------------------------------
// Arrays of the core and their numbers in ptr() of src/memory.c
const CORE_ARRAYS = {
  points: 0,
  triangles: 1,
  height: 2,
  bedrock: 3,
  uplifted: 4,
  upliftRate: 5,
  layerShift: 6,
  sedimentFlux: 7,
  lakeSlope: 8,
  waterLevel: 9,
  discharge: 10,
  rainfall: 11,
  runoff: 12,
  bodyBottom: 13,
  bodyRock: 14,
  mainReceiver: 15,
  isOutlet: 16,
  areas: 17,
  bodyTop: 23,
  lakeKind: 24,
};
const INTEGER_ARRAYS = new Set(['triangles', 'bodyRock', 'mainReceiver', 'isOutlet', 'lakeKind']);

// Settings of the core and their numbers in set() of src/memory.c
const CORE_SETTINGS = {
  temperature: 4,
  windSpeed: 5,
  stormShare: 6,
  windFrom: 7,
  windSpread: 8,
  lakeEvaporation: 13,
};
const SET_ROCK_ERODIBILITY = 1,
  SET_TIME = 10,
  SET_CLIMATE_ON = 11,
  GET_TIME = 1;
const ROCK_ERODIBILITY = 5e-6;

let core,
  pointCount = 0,
  triangleCount = 0;

async function loadCore() {
  const text = atob(CORE_WASM),
    bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  const systemCalls = new Proxy({}, { get: () => () => 0 }); // the core never needs the system
  const module = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1: systemCalls });
  core = module.instance.exports;
  if (core._initialize) core._initialize();
}

// A view into the memory of the core. Valid until the core allocates again.
function coreArray(name) {
  const length = name === 'points' ? 2 * pointCount : name === 'triangles' ? 3 * triangleCount : pointCount;
  const ArrayType = INTEGER_ARRAYS.has(name) ? Int32Array : Float64Array;
  return new ArrayType(core.memory.buffer, core.ptr(CORE_ARRAYS[name]), length);
}

// ---- state --------------------------------------------------------------------------------------
let session = 0; // counts restarts, so that the page can ignore old frames
let scenario = null;
let settings = { ...DEFAULT_SETTINGS };
let layers = FOLDED_PILE;
let mesh = null,
  lastMeshId = 0;
let upliftMap = null; // as painted, m per year, before upliftFactor
let running = false,
  stepIsPlanned = false,
  runUntil = Infinity;
let undoList = [],
  strokeStart = null;
// Uplift, rock bodies and layers change rarely. Frames carry them only after a change.
let groundVersion = 0,
  sentGroundVersion = -1;

const send = (message, transfer) => postMessage(message, transfer);

// ---- setting up ---------------------------------------------------------------------------------
function sendLayers() {
  layers.rocks.forEach((rock, k) => core.layer(k, layers.tops[k] || 0, rock, layers.tops.length));
}

function sendSettings() {
  for (const name in CORE_SETTINGS) core.set(CORE_SETTINGS[name], settings[name]);
  core.set(SET_ROCK_ERODIBILITY, ROCK_ERODIBILITY * settings.erosionFactor);
  core.set(SET_CLIMATE_ON, 1);
  if (upliftMap) {
    const rate = coreArray('upliftRate');
    for (let i = 0; i < pointCount; i++) rate[i] = upliftMap[i] * settings.upliftFactor;
  }
}

function markOutlets() {
  const { points } = mesh,
    isOutlet = coreArray('isOutlet');
  for (let i = 0; i < pointCount; i++) isOutlet[i] = isAtSea(points[2 * i], points[2 * i + 1]) ? 1 : 0;
}

// Hands a mesh to the core. All arrays of the core start again from zero.
function useMesh(newMesh) {
  mesh = newMesh;
  mesh.id = mesh.id || ++lastMeshId;
  pointCount = mesh.points.length / 2;
  triangleCount = mesh.triangles.length / 3;
  core.init(pointCount, triangleCount, mapWidth, mapDepth, rainCell);
  coreArray('points').set(mesh.points);
  coreArray('triangles').set(mesh.triangles);
  core.connect_mesh();
  const shift = coreArray('layerShift');
  for (let i = 0; i < pointCount; i++) shift[i] = scenario.shape(mesh.points[2 * i], mesh.points[2 * i + 1]);
  markOutlets();
  sendLayers();
  sendSettings();
  undoList = [];
}

// Where a side of the map was closed, its points are still at sea level: give them the height of the
// land beside them.
function raiseClosedSides() {
  const { points, triangles } = mesh;
  const height = coreArray('height'),
    bedrock = coreArray('bedrock'),
    isOutlet = coreArray('isOutlet');
  const isOnSide = i =>
    points[2 * i] <= 0 ||
    points[2 * i + 1] <= 0 ||
    points[2 * i] >= mapWidth ||
    points[2 * i + 1] >= mapDepth;
  const low = new Set();
  for (let i = 0; i < pointCount; i++) {
    if (!isOutlet[i] && height[i] === 0 && bedrock[i] === 0 && isOnSide(i)) low.add(i);
  }
  for (let round = 0; round < 3 && low.size; round++) {
    const neighbourOf = new Map();
    triangles.forEach((i, k) => {
      if (!low.has(i)) return;
      const first = k - (k % 3);
      for (let c = 0; c < 3; c++) {
        const j = triangles[first + c];
        if (!low.has(j) && !isOutlet[j]) neighbourOf.set(i, j);
      }
    });
    for (const [i, j] of neighbourOf) {
      height[i] = height[j];
      bedrock[i] = bedrock[j];
      low.delete(i);
    }
  }
}

function updateWater() {
  core.rain();
  core.refresh();
}

// ---- sending the state --------------------------------------------------------------------------
const FRAME_FIELDS = [
  'height',
  'bedrock',
  'uplifted',
  'waterLevel',
  'discharge',
  'sedimentFlux',
  'lakeSlope',
  'rainfall',
  'runoff',
];
const compact = name => Float32Array.from(coreArray(name));

function sendMesh() {
  const message = {
    type: 'mesh',
    session,
    id: mesh.id,
    count: pointCount,
    points: Float32Array.from(mesh.points),
    triangles: Uint32Array.from(mesh.triangles),
    areas: compact('areas'),
  };
  send(message, [message.points.buffer, message.triangles.buffer, message.areas.buffer]);
}

// Pairs [point on an open side, its neighbour inland]
let shorePairs = null,
  shoreMesh = null;
function findShorePairs() {
  if (shoreMesh === mesh) return;
  shoreMesh = mesh;
  shorePairs = new Map();
  const isOutlet = coreArray('isOutlet'),
    t = mesh.triangles;
  for (let k = 0; k < t.length; k += 3) {
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++)
        if (isOutlet[t[k + a]] && !isOutlet[t[k + b]]) shorePairs.set(t[k + a], t[k + b]);
    }
  }
  for (let k = 0; k < t.length; k += 3) {
    // corners of the map have no neighbour inland
    for (let c = 0; c < 3; c++) {
      const i = t[k + c],
        j = t[k + ((c + 1) % 3)];
      if (isOutlet[i] && !shorePairs.has(i) && shorePairs.has(j)) shorePairs.set(i, shorePairs.get(j));
      if (isOutlet[j] && !shorePairs.has(j) && shorePairs.has(i)) shorePairs.set(j, shorePairs.get(i));
    }
  }
}

// The model keeps open sides at sea level. Where open sea lies beside them, the frame shows the sea
// floor there instead of a rim of land.
function lowerSidesToSeaFloor(frame) {
  const OPEN_SEA = 4;
  findShorePairs();
  for (const [i, j] of shorePairs) {
    if (frame.lakeKind[j] !== OPEN_SEA || frame.waterLevel[j] - frame.height[j] <= 1) continue;
    frame.height[i] = frame.height[j];
    frame.bedrock[i] = frame.bedrock[j];
    frame.lakeKind[i] = OPEN_SEA;
  }
}

function sendFrame(reason, info) {
  const frame = { type: 'frame', session, reason, mesh: mesh.id, time: core.get(GET_TIME), info };
  for (const name of FRAME_FIELDS) frame[name] = compact(name);
  frame.mainReceiver = Int32Array.from(coreArray('mainReceiver'));
  frame.lakeKind = Int8Array.from(coreArray('lakeKind'));
  lowerSidesToSeaFloor(frame);
  const transfer = [...FRAME_FIELDS, 'mainReceiver', 'lakeKind'].map(name => frame[name].buffer);
  if (sentGroundVersion !== groundVersion) {
    sentGroundVersion = groundVersion;
    frame.upliftRate = Float32Array.from(upliftMap);
    frame.bodyRock = Int8Array.from(coreArray('bodyRock'));
    for (const name of ['bodyBottom', 'bodyTop', 'layerShift']) frame[name] = compact(name);
    frame.layers = layers;
  }
  send(frame, transfer);
}

// ---- running ------------------------------------------------------------------------------------
function takeStep() {
  stepIsPlanned = false;
  if (!running) return;
  core.rain();
  const tolerance = Math.max(0.004, 2e-6 * settings.timeStep),
    mostSweeps = 40;
  const sweeps = core.step(settings.timeStep, tolerance, mostSweeps);
  if (sweeps < 0) {
    running = false;
    send({
      type: 'error',
      text: 'The rivers formed a loop. Go back a little on the timeline and try again.',
    });
    return;
  }
  if (core.get(GET_TIME) >= runUntil - 1) running = false;
  sendFrame('step', { passes: sweeps, stopped: !running });
  if (running) planStep();
}

// One step at a time, so that messages from the page are handled in between.
function planStep() {
  if (!running || stepIsPlanned) return;
  stepIsPlanned = true;
  setTimeout(takeStep, 0);
}

// ---- changes by hand ----------------------------------------------------------------------------
// The state of the ground, enough to go on from it
const GROUND_FIELDS = [
  'height',
  'bedrock',
  'uplifted',
  'bodyBottom',
  'bodyTop',
  'layerShift',
  'sedimentFlux',
  'lakeSlope',
  'bodyRock',
];

function saveGround() {
  const saved = { layers, upliftMap: upliftMap.slice() };
  for (const name of GROUND_FIELDS) saved[name] = coreArray(name).slice();
  return saved;
}

function restoreGround(saved) {
  layers = saved.layers;
  upliftMap = saved.upliftMap;
  sendLayers();
  for (const name of GROUND_FIELDS) coreArray(name).set(saved[name]);
}

function rememberForUndo() {
  undoList.push(saveGround());
  const tooMany = () => undoList.length > 12 || undoList.length * pointCount * 60 > 3e8;
  while (undoList.length > 1 && tooMany()) undoList.shift();
}

const changedFrame = last => sendFrame('paint', { undo: undoList.length, last });

// Brushes. Each gets the point, the strength of the brush there (1 in the middle, 0 at the rim), and
// `inside` = (distance / radius) squared.
const brushes = {
  height(stroke, i, strength) {
    const change = stroke.amount * strength,
      height = coreArray('height'),
      bedrock = coreArray('bedrock');
    height[i] += change;
    if (change > 0) {
      bedrock[i] += change;
      coreArray('uplifted')[i] += change;
    } else {
      bedrock[i] = Math.min(bedrock[i], height[i]);
    }
  },

  uplift(stroke, i, strength) {
    upliftMap[i] = Math.max(-3e-3, Math.min(5e-3, upliftMap[i] + stroke.amount * strength));
  },

  // Moves the layers by `amount` in the middle of the stroke, however long the brush stays there.
  push(stroke, i, strength) {
    const { reach, shift } = strokeStart;
    reach[i] = Math.max(reach[i], strength);
    coreArray('layerShift')[i] = shift[i] + stroke.amount * reach[i];
  },

  // Places a body of rock. In the cross section `z` is the height of its middle. On the map it lies
  // `depth` meters below the surface; at depth 0 it reaches the surface.
  body(stroke, i, strength, inside) {
    const bodyRock = coreArray('bodyRock'),
      bodyBottom = coreArray('bodyBottom'),
      bodyTop = coreArray('bodyTop');
    if (stroke.rock < 0) {
      // back to the layers
      bodyRock[i] = -1;
      bodyTop[i] = FAR;
      return;
    }
    const height = coreArray('height')[i],
      uplifted = coreArray('uplifted')[i];
    const rounding = stroke.sharp ? 1 : Math.sqrt(Math.max(0.02, 1 - inside));
    let bottom, top;
    if (stroke.z === undefined && !(stroke.depth > 0)) {
      top = FAR;
      bottom = height - uplifted - stroke.thickness * rounding;
      coreArray('bedrock')[i] = height; // replaces the sediment on top
    } else {
      const middle = (stroke.z ?? height - stroke.depth - stroke.thickness / 2) - uplifted;
      top = middle + (stroke.thickness / 2) * rounding;
      bottom = middle - (stroke.thickness / 2) * rounding;
    }
    if (bodyRock[i] === stroke.rock && bottom <= bodyTop[i] && top >= bodyBottom[i]) {
      // join with the body there
      bottom = Math.min(bottom, bodyBottom[i]);
      top = Math.max(top, bodyTop[i]);
    }
    bodyRock[i] = stroke.rock;
    bodyBottom[i] = bottom;
    bodyTop[i] = top;
  },
};

function applyBrush(stroke) {
  const { points } = mesh,
    isOutlet = coreArray('isOutlet'),
    brush = brushes[stroke.tool];
  const apply = (i, strength, inside) => {
    if (stroke.tool === 'uplift' || !isOutlet[i]) brush(stroke, i, strength, inside);
  };
  let touched = 0,
    nearest = 0,
    nearestDistance = Infinity;
  for (let i = 0; i < pointCount; i++) {
    const dx = points[2 * i] - stroke.x,
      dy = points[2 * i + 1] - stroke.y,
      distance = dx * dx + dy * dy;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = i;
    }
    const inside = distance / (stroke.radius * stroke.radius);
    if (inside > 1) continue;
    touched++;
    apply(i, stroke.sharp ? 1 : (1 - inside) ** 2, inside);
  }
  if (!touched) apply(nearest, 1, 0); // a brush smaller than a cell still changes one point
  if (stroke.tool === 'uplift') sendSettings();
  groundVersion++;
}

// ---- messages from the page ---------------------------------------------------------------------
// Returns a function (x, y) for heights given on a square grid (rows from north to south).
function heightFunction({ columns, rows, heights: z }) {
  return (x, y) => {
    const u = Math.min(columns - 1.001, Math.max(0, (x / mapWidth) * columns - 0.5));
    const v = Math.min(rows - 1.001, Math.max(0, (1 - y / mapDepth) * rows - 0.5));
    const i = u | 0,
      j = v | 0,
      p = u - i,
      q = v - j,
      k = j * columns + i;
    return (
      (1 - q) * ((1 - p) * z[k] + p * z[k + 1]) + q * ((1 - p) * z[k + columns] + p * z[k + columns + 1])
    );
  };
}

const reportProgress = text => send({ type: 'progress', text });

const handlers = {
  async init() {
    await loadCore();
    send({ type: 'ready' });
  },

  // Starts a landscape. `heights`: a grid from a file. `groundLevel`: added to the start height.
  new(message) {
    running = false;
    setMap(...message.map);
    scenario = SCENARIOS[message.scenario];
    layers = scenario.layers;
    Object.assign(settings, message.settings);
    useMesh(buildMesh(message.sizes, message.seed || 1, reportProgress));

    const { points } = mesh,
      areas = coreArray('areas'),
      isOutlet = coreArray('isOutlet');
    const height = coreArray('height'),
      bedrock = coreArray('bedrock');
    const random = randomNumbers(7),
      fromFile = message.heights && heightFunction(message.heights);
    upliftMap = new Float64Array(pointCount);
    for (let i = 0; i < pointCount; i++) {
      const x = points[2 * i],
        y = points[2 * i + 1];
      if (fromFile) height[i] = fromFile(x, y);
      else if (!isOutlet[i]) {
        height[i] = Math.max(
          -1e4,
          scenario.height(x, y, random(), Math.sqrt(areas[i])) + (message.groundLevel || 0),
        );
      }
      bedrock[i] = height[i];
      upliftMap[i] = scenario.uplift(x, y);
    }
    sendSettings();
    groundVersion++;
    updateWater();
    sendMesh();
    sendFrame('new');
  },

  run(message) {
    running = message.on;
    runUntil = message.until || Infinity;
    planStep();
  },

  // quiet: the page shows an older moment, so no new frame is wanted
  settings(message) {
    Object.assign(settings, message.settings);
    sendSettings();
    if (running || message.quiet) return;
    updateWater();
    sendFrame('settings');
  },

  // Goes back to a moment, or opens a file (then with map, scenario and settings).
  load(message) {
    running = false;
    const { state } = message;
    if (message.map) {
      setMap(...message.map);
      scenario = SCENARIOS[message.scenario];
      Object.assign(settings, message.settings);
      mesh = null;
    }
    upliftMap = Float64Array.from(state.upliftRate);
    if (!mesh || mesh.id !== state.mesh) {
      const { id, points, triangles } = message.mesh;
      useMesh({ id, points: Float64Array.from(points), triangles: Int32Array.from(triangles) });
    }
    layers = state.layers;
    sendLayers();
    for (const name of GROUND_FIELDS) coreArray(name).set(state[name]);
    const height = coreArray('height'),
      bedrock = coreArray('bedrock'),
      isOutlet = coreArray('isOutlet');
    for (let i = 0; i < pointCount; i++) {
      if (isOutlet[i]) height[i] = 0;
      bedrock[i] = isOutlet[i] ? 0 : Math.min(bedrock[i], height[i]);
    }
    raiseClosedSides();
    core.set(SET_TIME, state.time);
    undoList = [];
    sendSettings();
    groundVersion++;
    updateWater();
    sendFrame('load');
    if (message.continue) handlers.run({ on: true, until: message.until });
  },

  paint(stroke) {
    running = false;
    if (stroke.begin) {
      rememberForUndo();
      strokeStart = { shift: coreArray('layerShift').slice(), reach: new Float32Array(pointCount) };
    }
    applyBrush(stroke);
    if (stroke.last) updateWater();
    changedFrame(stroke.last);
  },

  // New rock layers, or new folds
  rocks(message) {
    running = false;
    if (message.begin) rememberForUndo();
    if (message.layers) {
      layers = message.layers;
      sendLayers();
    }
    if (message.folds) {
      const shiftAt = foldSurface(message.folds),
        shift = coreArray('layerShift');
      for (let i = 0; i < pointCount; i++) shift[i] = shiftAt(mesh.points[2 * i], mesh.points[2 * i + 1]);
    }
    groundVersion++;
    changedFrame(true);
  },

  sides(message) {
    running = false;
    setMap(...message.map);
    markOutlets();
    shoreMesh = null;
    const height = coreArray('height'),
      bedrock = coreArray('bedrock'),
      isOutlet = coreArray('isOutlet');
    for (let i = 0; i < pointCount; i++) if (isOutlet[i]) height[i] = bedrock[i] = 0;
    raiseClosedSides();
    undoList = [];
    updateWater();
    changedFrame(true);
  },

  undo() {
    if (!undoList.length) return;
    restoreGround(undoList.pop());
    sendSettings();
    groundVersion++;
    updateWater();
    changedFrame(true);
  },

  // Builds a new mesh for the same land.
  remesh(message) {
    running = false;
    const old = saveGround(),
      oldAreas = coreArray('areas').slice(),
      time = core.get(GET_TIME);
    const finder = new PlaceFinder(mesh.points, mesh.triangles);
    const volume = (height, areas) => height.reduce((sum, h, i) => sum + h * areas[i], 0);
    const volumeBefore = volume(old.height, oldAreas);

    const newMesh = buildMesh(message.sizes, message.seed || 2, reportProgress);
    upliftMap = null;
    useMesh(newMesh);
    upliftMap = new Float64Array(pointCount);
    const now = {};
    for (const name of GROUND_FIELDS) now[name] = coreArray(name);
    for (let i = 0; i < pointCount; i++) {
      finder.find(mesh.points[2 * i], mesh.points[2 * i + 1]);
      for (const name of ['height', 'uplifted', 'layerShift']) now[name][i] = finder.valueOf(old[name]);
      now.bedrock[i] = Math.min(now.height[i], finder.valueOf(old.bedrock));
      upliftMap[i] = finder.valueOf(old.upliftMap);
      const nearest = finder.nearestPoint();
      for (const name of ['bodyRock', 'bodyBottom', 'bodyTop', 'sedimentFlux', 'lakeSlope'])
        now[name][i] = old[name][nearest];
    }
    core.set(SET_TIME, time);
    sendSettings();
    groundVersion++;
    updateWater();
    sendMesh();
    sendFrame('remesh', { volume: volume(coreArray('height'), coreArray('areas')) / volumeBefore - 1 });
  },
};

onmessage = async ({ data: message }) => {
  if (message.session) session = message.session;
  try {
    await handlers[message.type](message);
  } catch (error) {
    running = false;
    send({ type: 'error', text: String((error && error.message) || error) });
  }
};
