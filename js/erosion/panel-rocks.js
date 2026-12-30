// The Rocks tab: layers, folds, pushing layers up or down, and bodies of other rock. All of them
// show their effect at once on the map and in the cross section, which also keeps the old position
// of the layers as dashed lines.

// Small pictures for the four buttons: the same piece of ground after each kind of change
const ROCK_PICTURE = {
  layers:
    '<path class="r1" d="M0 0h72v12H0z"/><path class="r2" d="M0 12h72v12H0z"/><path class="r3" ' +
    'd="M0 24h72v12H0z"/>',
  folds:
    '<path class="r1" d="M0 0h72v36H0z"/><path class="r2" d="M0 14q9-14 18 0t18 0 18 0 18 0v22H0z"/>' +
    '<path class="r3" d="M0 26q9-14 18 0t18 0 18 0 18 0v10H0z"/>',
  push:
    '<path class="r1" d="M0 0h72v36H0z"/><path class="r2" d="M0 18h14c12 0 12-14 22-14s10 14 22 14h14v18H0z"/>' +
    '<path class="r3" d="M0 29h14c12 0 12-14 22-14s10 14 22 14h14v7H0z"/><path class="mark" ' +
    'd="M36 34V21m-4 5 4-5 4 5"/>',
  body:
    '<path class="r1" d="M0 0h72v12H0z"/><path class="r2" d="M0 12h72v12H0z"/><path class="r3" d="M0 24h72v12H0z"/>' +
    '<path class="r0" d="M20 36C20 18 26 8 36 8s16 10 16 28z"/>',
};

const ROCK_MODES = {
  layers: {
    name: 'Layers',
    tool: null,
    hint:
      'The stack of rocks under the whole map. Tap a layer to change it. The cross section shows ' +
      'where it lies.',
  },
  folds: {
    name: 'Fold and tilt',
    tool: null,
    hint:
      'Bends all layers of the map into waves, as when the crust is squeezed. This replaces the ' +
      'folds that are there, and layers you pushed.',
  },
  push: {
    name: 'Push up or down',
    tool: 'push',
    hint:
      'Moves the layers under the brush. The surface keeps its height, so other rocks may come to ' +
      'light. Drag over the map, or drag the layers up and down in the cross section.',
  },
  body: {
    name: 'Add a rock body',
    tool: 'body',
    hint:
      'Places a mass of one rock that cuts through the layers, such as a granite dome. Paint on ' +
      'the map, or right in the cross section at any depth. The outline shows its shape.',
  },
};
let rockMode = 'layers';

function connectRocksPanel() {
  byId('rock-modes').append(
    ...Object.entries(ROCK_MODES).map(([mode, { name }]) => {
      const button = element('button', {
        'type': 'button',
        'data-mode': mode,
        'onclick': () => chooseRockMode(mode),
      });
      button.innerHTML = `<svg viewBox="0 0 72 36" aria-hidden="true">${ROCK_PICTURE[mode]}</svg>${name}`;
      return button;
    }),
  );
}

function chooseRockMode(mode) {
  if (mode !== rockMode) lab.before = null;
  rockMode = mode;
  selectedLayer = null;
  for (const button of byId('rock-modes').children)
    button.setAttribute('aria-pressed', button.dataset.mode === mode);
  byId('rock-hint').textContent = ROCK_MODES[mode].hint;
  chooseTool(ROCK_MODES[mode].tool);
  shownLayers = null;
  updateRocksPanel();
  redrawAll();
}

// Shows the controls of the layers or the folds. Skipped if nothing changed, so that a slider that is
// being dragged is not replaced.
let shownLayers = null;
function updateRocksPanel() {
  if (lab.tab !== 'rocks' || !lab.current || shownLayers === lab.current.layers) return;
  shownLayers = lab.current.layers;
  const controls = { layers: layerControls, folds: foldControls }[rockMode];
  byId('rock-controls').replaceChildren(...(controls ? controls() : []));
}

// Sends new layers or folds. Changes that follow each other quickly count as one for Undo.
let lastRockChange = 0,
  rockTimer = 0;
function changeRocks(change, delay = 0) {
  clearTimeout(rockTimer);
  rockTimer = setTimeout(() => {
    if (!lab.current) return;
    prepareChange();
    const isNew = Date.now() - lastRockChange > 1500;
    if (isNew || !lab.before) lab.before = lab.current;
    lastRockChange = Date.now();
    lab.plot = 'section';
    tell('rocks', { ...change, begin: isNew });
  }, delay);
}

// ---- layers -------------------------------------------------------------------------------------
// Sets to start from: [rock, thickness] from the top down. The last one has no end. The top of the
// set is placed at the surface.
const LAYER_SETS = {
  'Mixed layers': [[2, 900], [3, 800], [2, 400], [3, 800], [1, 600], [0]],
  'Hard cap on soft rock': [[3, 300], [2, 700], [1, 500], [0]],
  'Canyon layers': [[1, 250], [2, 200], [3, 200], [2, 300], [1, 300], [3, 250], [2, 400], [1, 500], [0]],
  'Granite only': [[0]],
};
const MOST_LAYERS_BY_HAND = 40;
let selectedLayer = null; // number in layers.rocks, counted from the bottom

// Mean height of the ground as the layers see it: without uplift and folds
function meanGroundInLayers() {
  const { height, uplifted, layerShift, lakeKind } = lab.current,
    { areas } = currentMesh();
  let sum = 0,
    area = 0;
  for (let i = 0; i < areas.length; i++) {
    if (lakeKind[i] === OPEN_SEA) continue;
    sum += (height[i] - uplifted[i] - layerShift[i]) * areas[i];
    area += areas[i];
  }
  return area ? sum / area : 0;
}

function useLayerSet(set) {
  const tops = [],
    rocks = [];
  let z = Math.round(meanGroundInLayers() / 50) * 50;
  set.forEach(([rock, thickness], k) => {
    rocks.push(rock);
    if (k < set.length - 1) tops.push((z -= thickness));
  });
  setLayers({ tops: tops.reverse(), rocks: rocks.reverse() }, null);
}

function setLayers(layers, selected, { rebuild = true, delay = 0 } = {}) {
  selectedLayer = selected;
  changeRocks({ layers }, delay);
  draftLayers = layers;
  if (rebuild) byId('rock-controls').replaceChildren(...layerControls());
  else byId('layer-stack').replaceWith(layerStack());
  redrawSection();
}

// The layers as the controls show them. The simulation follows a moment later.
let draftLayers = null;

const thicknessOf = ({ tops }, k) => (k > 0 && k < tops.length ? tops[k] - tops[k - 1] : null);

function layerControls() {
  if (!draftLayers || shownLayers === lab.current.layers) draftLayers = lab.current.layers;
  const sets = Object.entries(LAYER_SETS).map(([name, set]) =>
    element('button', { type: 'button', onclick: () => useLayerSet(set) }, name),
  );
  const { tops } = draftLayers,
    first = tops.length ? tops[tops.length - 1] : 0;
  const moveAll = slider({
    id: 'stack-height',
    label: 'Top layer ends at',
    min: Math.min(-4000, first),
    max: Math.max(4000, first),
    step: 50,
    value: first,
    format: v =>
      Math.abs(v) < 25 ? 'sea level' : `${formatNumber(Math.abs(v))} m ${v > 0 ? 'above' : 'below'} the sea`,
    onChange: v => {
      const change = v - draftLayers.tops[draftLayers.tops.length - 1];
      setLayers({ ...draftLayers, tops: draftLayers.tops.map(top => top + change) }, selectedLayer, {
        rebuild: false,
        delay: 60,
      });
    },
  });
  return [
    layerStack(),
    layerEditor(),
    ...(tops.length
      ? [moveAll, hint('Moves the whole stack. Heights are as they were before uplift and folding.')]
      : []),
    element('h2', {}, 'Start from a set'),
    element('div', { class: 'row' }, ...sets),
  ];
}

// The stack as a column of bars, thicker layers taller. Tap one to edit it.
function layerStack() {
  const bars = draftLayers.rocks.map((rock, k) => {
    const thickness = thicknessOf(draftLayers, k),
      isTop = k === draftLayers.rocks.length - 1;
    const height = thickness ? Math.min(76, 32 + thickness / 25) : 38;
    const size = thickness ? `${formatNumber(thickness)} m` : isTop ? 'and above' : 'and below';
    return element(
      'button',
      {
        'type': 'button',
        'aria-pressed': String(k === selectedLayer),
        'style': `height:${height}px;background:${toRgb(ROCKS[rock].color)}`,
        'onclick': () => selectLayer(k === selectedLayer ? null : k),
      },
      ROCKS[rock].name,
      element('span', {}, size),
    );
  });
  return element(
    'div',
    { 'id': 'layer-stack', 'role': 'group', 'aria-label': 'Rock layers from the top down' },
    ...bars.reverse(),
  );
}

function selectLayer(k) {
  const scrolled = byId('layer-stack').scrollTop;
  selectedLayer = k;
  byId('rock-controls').replaceChildren(...layerControls());
  byId('layer-stack').scrollTop = scrolled;
  redrawSection();
}

function layerEditor() {
  const k = selectedLayer,
    { tops, rocks } = draftLayers;
  if (k === null || k >= rocks.length) return hint('Tap a layer to change its rock or thickness.');
  const thickness = thicknessOf(draftLayers, k),
    isFull = rocks.length >= MOST_LAYERS_BY_HAND;
  const editor = element(
    'div',
    { class: 'card' },
    choiceButtons({
      label: 'Rock of this layer',
      choices: rockChoices(),
      chosen: rocks[k],
      onChoose: rock => setLayers({ tops, rocks: rocks.map((old, i) => (i === k ? rock : old)) }, k),
    }),
  );
  if (thickness) {
    editor.append(
      logSlider({
        // the layers above stay where they are, those below move down
        id: 'thickness',
        label: 'Thickness',
        min: 10,
        max: 5000,
        value: thickness,
        format: formatMeters,
        onChange: v => {
          const change = v - thicknessOf(draftLayers, k);
          setLayers({ rocks, tops: draftLayers.tops.map((top, i) => (i < k ? top - change : top)) }, k, {
            rebuild: false,
            delay: 60,
          });
        },
      }),
    );
  }
  const button = (text, isDisabled, onclick) =>
    element('button', { type: 'button', disabled: isDisabled, onclick }, text);
  editor.append(
    element(
      'div',
      { class: 'row' },
      button('Add above', isFull, () => addLayer(k + 1)),
      button('Add below', isFull, () => addLayer(k)),
      button('Remove', rocks.length < 2, () => removeLayer(k)),
    ),
  );
  return editor;
}

// Puts a new layer at number k, 300 m thick. All layers below move down.
function addLayer(k) {
  const NEW_THICKNESS = 300,
    { tops, rocks } = draftLayers;
  const newRocks = rocks.slice(),
    beside = rocks[Math.min(k, rocks.length - 1)];
  newRocks.splice(k, 0, (beside + 1) % ROCKS.length);
  if (k === 0) return setLayers({ rocks: newRocks, tops: [(tops[0] ?? 0) - NEW_THICKNESS, ...tops] }, 0);
  if (k === rocks.length)
    return setLayers({ rocks: newRocks, tops: [...tops, (tops[tops.length - 1] ?? 0) + NEW_THICKNESS] }, k);
  const under = tops[k - 1]; // where the new layer begins to reach up
  setLayers(
    {
      rocks: newRocks,
      tops: [
        ...tops.slice(0, k - 1).map(top => top - NEW_THICKNESS),
        under - NEW_THICKNESS,
        under,
        ...tops.slice(k),
      ],
    },
    k,
  );
}

function removeLayer(k) {
  const { tops, rocks } = draftLayers,
    thickness = thicknessOf(draftLayers, k) || 0;
  const newRocks = rocks.filter((_, i) => i !== k);
  const newTops =
    k === rocks.length - 1
      ? tops.slice(0, -1)
      : tops.filter((_, i) => i !== k).map((top, i) => (i < k ? top + thickness : top));
  setLayers({ rocks: newRocks, tops: newTops }, null);
}

// ---- folds --------------------------------------------------------------------------------------
let folds = { ...FLAT_FOLDS };
const resetFolds = () => {
  folds = { ...FLAT_FOLDS, spacing: Math.min(mapWidth, Math.max(mapWidth / 50, FLAT_FOLDS.spacing)) };
  shownLayers = draftLayers = selectedLayer = null;
};

function foldControls() {
  const opposite = v => directionName((v + 180) % 360);
  const change = (name, value) => {
    folds[name] = value;
    changeRocks({ folds }, 60);
  };
  return [
    slider({
      id: 'fold-height',
      label: 'Height of the folds',
      min: 0,
      max: 2500,
      step: 50,
      value: folds.height,
      format: v => (v ? v + ' m' : 'flat'),
      onChange: v => change('height', v),
    }),
    logSlider({
      id: 'fold-spacing',
      label: 'Distance between folds',
      min: mapWidth / 50,
      max: mapWidth,
      value: folds.spacing,
      format: formatLength,
      onChange: v => change('spacing', v),
    }),
    slider({
      id: 'fold-direction',
      label: 'Squeezed from',
      min: 0,
      max: 175,
      step: 5,
      value: folds.direction,
      format: v => `${directionName(v)} and ${opposite(v)}`,
      onChange: v => change('direction', v),
    }),
    slider({
      id: 'fold-irregularity',
      label: 'Irregularity',
      min: 0,
      max: 2,
      step: 0.1,
      value: folds.irregularity,
      format: v => (v ? v.toFixed(1) + ' ×' : 'none'),
      onChange: v => change('irregularity', v),
    }),
    slider({
      id: 'tilt',
      label: 'Tilt',
      min: 0,
      max: 45,
      value: folds.tilt,
      format: v => v + '°',
      onChange: v => change('tilt', v),
    }),
    slider({
      id: 'tilt-direction',
      label: 'Tilted down toward the',
      min: 0,
      max: 315,
      step: 45,
      value: folds.tiltDirection,
      format: directionName,
      onChange: v => change('tiltDirection', v),
    }),
  ];
}

// ---- options of the two brushes -----------------------------------------------------------------
function pushOptions() {
  return [
    choiceButtons({
      label: 'Direction',
      choices: [
        [true, 'Up ▲'],
        [false, 'Down ▼'],
      ],
      chosen: brush.pushUp,
      onChoose: v => {
        brush.pushUp = v;
        showBrushOptions();
      },
    }),
    logSlider({
      id: 'push-distance',
      label: 'One stroke on the map moves them',
      min: 20,
      max: 4000,
      value: brush.pushDistance,
      format: formatMeters,
      onChange: v => {
        brush.pushDistance = v;
      },
    }),
  ];
}

function bodyOptions() {
  const depth = logSlider({
    id: 'body-depth',
    label: 'On the map: its top lies',
    min: 10,
    max: 5000,
    value: brush.depth || 10,
    format: v => (v <= 10 ? 'at the surface' : formatMeters(v) + ' deep'),
    onChange: v => {
      brush.depth = v <= 10 ? 0 : v;
      redrawSection();
    },
  });
  return [
    choiceButtons({
      label: 'Rock',
      choices: [...rockChoices(), [-1, 'Erase bodies']],
      chosen: brush.rock,
      onChoose: rock => {
        brush.rock = rock;
        showBrushOptions();
        redrawSection();
      },
    }),
    logSlider({
      id: 'body-thickness',
      label: 'Thickness',
      min: 20,
      max: 8000,
      value: brush.thickness,
      format: formatMeters,
      onChange: v => {
        brush.thickness = v;
        redrawSection();
      },
    }),
    depth,
  ];
}
