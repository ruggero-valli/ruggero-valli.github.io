// The state of the page, the messages to and from the worker, and moving through time.
//
// The worker sends the land as it is after each step. The page keeps some of these states, so that
// the person can go back to any of them and continue from there.

const lab = {
  // what is simulated
  scenarioKey: 'range',
  settings: { ...DEFAULT_SETTINGS },
  detail: isSmallScreen ? 0 : 1, // number of the choice in CELL_SIZES
  sizes: null, // wanted cell sizes on the painting grid
  goal: DEFAULT_GOAL, // the simulation stops at this time, years

  // states of the land over time
  states: [],
  current: null, // the state on screen
  meshes: {},
  keepEvery: 1, // every how many steps a state is kept
  stepCount: 0,
  following: true, // show each new state as it arrives

  // what the simulation is doing
  isReady: false,
  isPlaying: false,
  playAfterStart: false,
  isWaiting: false, // a brush stroke was sent and its result is not back yet
  undoCount: 0,
  session: 0, // grows with every restart; frames of older sessions are ignored

  // what is on screen
  tab: 'landscape',
  chosenView: 'height', // see VIEWS
  showContours: true,
  showRivers: true,
  showMesh: false,
  plot: 'section', // or 'rocks': share of each rock at the surface over time
  section: [
    [25e3, 50e3],
    [175e3, 50e3],
  ],
  before: null, // state before the last change to the rocks, drawn dashed
  tool: null, // the active brush, see TOOLS
};

const currentMesh = () => lab.meshes[lab.current.mesh];
const lastState = () => lab.states[lab.states.length - 1];
const isInPast = () =>
  lab.states.length > 0 && lab.current !== lastState() && lab.current.time < lastState().time;
const mapArguments = () => [mapWidth, mapDepth, openSides];

// ---- the worker ---------------------------------------------------------------------------------
const worker = new Worker('js/erosion/worker.js');
const tell = (type, content = {}) => worker.postMessage({ type, ...content });
worker.onerror = error =>
  showBusy('The simulation could not start: ' + (error.message || 'the worker was blocked'));

// Uplift, rock bodies and layers come only when they change. The latest are kept here.
const GROUND_PARTS = ['upliftRate', 'bodyRock', 'bodyBottom', 'bodyTop', 'layerShift', 'layers'];
let latestGround = {};
let stateToShowAfterLoad = null;

const messageHandlers = {
  ready() {
    lab.isReady = true;
    if (lab.scenarioKey === 'blank') chooseScenario('range');
    startLandscape({ thenPlay: true });
  },
  progress({ text }) {
    if (!byId('busy').hidden) showBusy(text);
  },
  error({ text }) {
    lab.isPlaying = lab.isWaiting = false;
    showBusy('');
    showProblem(text);
    updateButtons();
  },
  mesh(mesh) {
    lab.meshes[mesh.id] = mesh;
    const isUsed = id => id === mesh.id || lab.states.some(state => state.mesh === id);
    for (const id of Object.keys(lab.meshes)) if (!isUsed(+id)) delete lab.meshes[id];
  },
  frame(frame) {
    for (const part of GROUND_PARTS) if (frame[part]) latestGround[part] = frame[part];
    const state = addStatistics({ ...frame, ...latestGround });
    if (frame.reason === 'step') handleStep(state);
    else handleChange(state);
  },
};
worker.onmessage = ({ data: message }) => {
  const isOld = message.session !== undefined && message.session !== lab.session;
  if (!isOld) messageHandlers[message.type](message);
};

function handleStep(state) {
  lab.stepCount++;
  const { stopped } = state.info;
  if (lab.stepCount % lab.keepEvery === 0 || stopped || !lab.states.length) {
    lab.states.push(state);
    dropSomeStates();
  }
  if (lab.following) showState(state);
  if (stopped) {
    lab.isPlaying = false;
    updateButtons();
  }
}

// A state that did not come from a time step: a new landscape, a brush stroke, other settings, ...
function handleChange(state) {
  const { reason, info } = state;
  if (reason === 'new') lab.states = [state];
  else lab.states[lab.states.length - 1] = state;
  lab.undoCount = info?.undo ?? 0;
  lab.isWaiting = false;
  if (reason === 'load' && stateToShowAfterLoad) {
    state = stateToShowAfterLoad;
    stateToShowAfterLoad = null;
  }
  showState(state);
  showBusy('');
  if (reason === 'remesh') meshWasRebuilt(info.volume);
  if (reason === 'new' && lab.playAfterStart) {
    lab.playAfterStart = false;
    play();
  }
  updateButtons();
}

// Keeps the memory in bounds: drops every second state and from then on keeps fewer.
function dropSomeStates() {
  const BYTES_PER_POINT = 45,
    limit = isSmallScreen ? 90e6 : 260e6;
  const bytes = lab.states.reduce((sum, state) => sum + state.height.length * BYTES_PER_POINT, 0);
  if (bytes < limit || lab.states.length <= 6) return;
  lab.states = lab.states.filter((state, i) => i % 2 === 0 || i === lab.states.length - 1);
  lab.keepEvery *= 2;
}

// Adds highest, mean (height of the land), underWater, thickest (sediment), and rockShares: the share of
// the surface that is made of each rock, of sediment and of water.
function addStatistics(state) {
  const { areas, count } = lab.meshes[state.mesh],
    SEDIMENT = 4,
    WATER = 5;
  const shares = [0, 0, 0, 0, 0, 0],
    place = {};
  let highest = 0,
    landVolume = 0,
    landArea = 0,
    area = 0,
    waterArea = 0,
    thickest = 0;
  for (let i = 0; i < count; i++) {
    const height = state.height[i],
      own = areas[i],
      thickness = height - state.bedrock[i];
    area += own;
    if (state.lakeKind[i] !== OPEN_SEA) {
      landVolume += height * own;
      landArea += own;
    }
    highest = Math.max(highest, height);
    thickest = Math.max(thickest, thickness);
    if (waterDepth(state, i) > 1) {
      waterArea += own;
      shares[WATER] += own;
    } else if (thickness > 2) {
      shares[SEDIMENT] += own;
    } else {
      place.uplifted = state.uplifted[i];
      place.layerShift = state.layerShift[i];
      place.bodyRock = state.bodyRock[i];
      place.bodyBottom = state.bodyBottom[i];
      place.bodyTop = state.bodyTop[i];
      shares[rockAt(state.layers, state.bedrock[i] - 0.001, place)] += own;
    }
  }
  return Object.assign(state, {
    highest,
    thickest,
    mean: landVolume / (landArea || 1),
    underWater: waterArea / area,
    rockShares: shares.map(share => share / area),
  });
}

function showState(state) {
  lab.current = state;
  redrawAll();
  updateRocksPanel();
}

// ---- playing ------------------------------------------------------------------------------------
// Tells the worker to go on from the state on screen, and drops all later states.
// wholeMap: also send map and settings, after opening a file.
function continueFromCurrent({ thenPlay = false, wholeMap = false } = {}) {
  lab.session++;
  const state = lab.current,
    { id, points, triangles } = currentMesh();
  lab.states = [...lab.states.filter(other => other.time < state.time), state];
  lab.following = true;
  lab.undoCount = 0;
  tell('load', {
    session: lab.session,
    state: { ...state, info: null },
    mesh: { id, points, triangles },
    continue: thenPlay,
    until: lab.goal,
    ...(wholeMap ? { map: mapArguments(), scenario: lab.scenarioKey, settings: lab.settings } : {}),
  });
}

function play() {
  forgetOldMesh();
  lab.before = null;
  const goal = SCENARIOS[lab.scenarioKey].goal || DEFAULT_GOAL;
  lab.goal = lab.current.time >= goal - 1 ? lab.current.time + goal / 2 : goal;
  lab.isPlaying = true;
  if (isInPast()) continueFromCurrent({ thenPlay: true });
  else tell('run', { on: true, until: lab.goal });
  lab.following = true;
  updateButtons();
}

function pause() {
  lab.isPlaying = false;
  tell('run', { on: false });
  updateButtons();
}

const pauseIfPlaying = () => {
  if (lab.isPlaying) pause();
};

// Changes by hand apply to the moment on screen: stop, and drop what came later.
function prepareChange() {
  pauseIfPlaying();
  if (isInPast()) continueFromCurrent();
}

// Shows the kept state that is closest to a time.
function goToTime(time) {
  if (!lab.states.length) return;
  pauseIfPlaying();
  lab.following = false;
  const closest = lab.states.reduce((best, state) =>
    Math.abs(state.time - time) < Math.abs(best.time - time) ? state : best,
  );
  if (closest !== lab.current) showState(closest);
  updateButtons();
}

// ---- starting a landscape -----------------------------------------------------------------------
// Cells in the finest and in the coarsest places, m. Some landscapes scale them (see `scale`).
const CELL_SIZES = [
  { smallest: 1000, largest: 2500, note: ', fastest' },
  { smallest: 500, largest: 2000, note: '' },
  { smallest: 300, largest: 2000, note: ', slow' },
  { smallest: 200, largest: 2000, note: ', very slow' },
];

// Sets the map and forgets everything about the landscape before.
function resetFor(width, depth, sides) {
  setMap(width, depth, sides);
  lab.session++;
  lab.states = [];
  lab.keepEvery = 1;
  lab.stepCount = 0;
  lab.following = true;
  lab.isPlaying = lab.isWaiting = lab.playAfterStart = false;
  lab.undoCount = 0;
  lab.before = null;
  latestGround = {};
  forgetOldMesh();
  forgetSizeStrokes();
  lab.section = [
    [mapWidth * 0.125, mapDepth / 2],
    [mapWidth * 0.875, mapDepth / 2],
  ];
  resetBrush();
  closeReadout();
  showProblem('');
  describeMap();
  resetFolds();

  const scenario = SCENARIOS[lab.scenarioKey],
    isOriginalSize = width === scenario.size[0];
  byId('stage').style.aspectRatio = Math.min(2, Math.max(1.35, mapWidth / mapDepth));
  if (scenario.view && isOriginalSize) {
    map.showRange(mapWidth * scenario.view[0], mapWidth * scenario.view[1], true);
  } else if (isSmallScreen && mapWidth > mapDepth) {
    const [from, to] = scenario.phoneView || [0.3, 0.7];
    map.showRange(mapWidth * from, mapWidth * to);
  } else {
    map.showRange();
  }
}

// Starts the chosen landscape, or a new map: { width, depth, sides, cell, groundLevel, heights }.
function startLandscape({ thenPlay = false, newMap = null } = {}) {
  const scenario = SCENARIOS[lab.scenarioKey];
  if (newMap) {
    resetFor(newMap.width, newMap.depth, newMap.sides);
    lab.sizes = new Float32Array(paintColumns * paintRows).fill(newMap.cell);
    lab.settings.timeStep = mapWidth < 15e3 ? 1000 : mapWidth < 60e3 ? 4000 : 8000;
  } else {
    resetFor(...scenario.size, scenario.sides);
    const { smallest, largest } = CELL_SIZES[lab.detail];
    lab.sizes = planCellSizes(scenario, smallest, largest);
    if (scenario.section) lab.section = scenario.section.map(end => [...end]);
  }
  lab.goal = scenario.goal || DEFAULT_GOAL;
  lab.playAfterStart = thenPlay;
  const middle = paintColumns * (paintRows >> 1) + (paintColumns >> 1);
  brush.cellSize = twoDigits(lab.sizes[middle] / 2);
  updateAllControls();
  showBusy('Building the mesh');
  tell('new', {
    session: lab.session,
    scenario: lab.scenarioKey,
    sizes: lab.sizes,
    settings: lab.settings,
    map: mapArguments(),
    heights: newMap?.heights,
    groundLevel: newMap?.groundLevel || 0,
    seed: 1,
  });
}

// ---- settings -----------------------------------------------------------------------------------
let settingsTimer = 0;
function changeSetting(name, value) {
  lab.settings[name] = value;
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(() => {
    tell('settings', { settings: lab.settings, quiet: isInPast() || !lab.current });
    redrawAll();
  }, 120);
}
