// Brushes, and everything that happens when the person touches the map or the cross section.

const brush = {
  radius: 8e3, // m
  sharp: false, // full strength up to the rim
  raise: 300, // brush 'height': m per second
  uplift: 0.5, // brush 'uplift': mm per year
  pushUp: true, // brush 'push': direction and distance
  pushDistance: 500,
  rock: 0, // brush 'body': kind of rock, or -1 to erase
  thickness: 1500,
  depth: 0, // of the top of the body below the surface
  cellSize: 300, // brush 'mesh'
};

const TOOLS = {
  height: {
    name: 'Height',
    hint: 'Hold and drag on the map. Raising lifts the rock with its layers. Lowering digs into it.',
  },
  uplift: {
    name: 'Uplift',
    hint: 'Paint how fast the ground rises or sinks from now on. Red rises, blue sinks.',
  },
  push: { name: 'Push layers', hint: '' }, // the Rocks tab explains these two
  body: { name: 'Rock body', hint: '' },
  mesh: {
    name: 'Cell size',
    hint:
      'Paint where you want smaller or larger cells, then rebuild the mesh. Smaller cells show ' +
      'more detail but take longer.',
  },
};

const largestRaise = () => (mapWidth < 15e3 ? 100 : mapWidth < 60e3 ? 300 : 800);

function resetBrush() {
  brush.radius = mapWidth * 0.04;
  brush.raise = Math.sign(brush.raise || 1) * largestRaise() * 0.4;
}

// Starts a tool, or stops painting with null.
function chooseTool(tool) {
  lab.tool = tool;
  brushPosition = sectionPointer = null;
  if (tool) closeReadout();
  byId('stage').style.cursor = tool ? 'crosshair' : 'grab';
  byId('painting').hidden = !tool;
  if (tool) byId('painting-name').textContent = 'Painting: ' + TOOLS[tool].name;
  if (tool !== 'mesh') brushNote(tool ? TOOLS[tool].hint : '');
  else estimatePoints(TOOLS.mesh.hint);
  showBrushOptions();
  redrawAll();
  updateButtons();
}

const brushNote = (text, points) => {
  byId('brush-note').textContent = text;
  const warning = points && warnAboutPoints(points);
  if (warning) byId('brush-note').append(element('b', { class: warning.level }, ' ' + warning.text));
};

// ---- sliders for the active tool ----------------------------------------------------------------
function showBrushOptions() {
  const options = byId('brush-options'),
    { tool } = lab;
  options.replaceChildren();
  if (!tool) return;
  if (tool === 'height') {
    const most = largestRaise();
    options.append(
      slider({
        id: 'raise',
        label: 'Raise or lower',
        min: -most,
        max: most,
        step: most / 80 < 2 ? 5 : 10,
        value: brush.raise,
        format: v => withSign(v + ' m per second'),
        onChange: v => {
          brush.raise = v;
        },
      }),
    );
  }
  if (tool === 'uplift') {
    options.append(
      slider({
        id: 'add-uplift',
        label: 'Add uplift',
        min: -1,
        max: 1,
        step: 0.05,
        value: brush.uplift,
        format: v => withSign(v.toFixed(2) + ' mm per year'),
        onChange: v => {
          brush.uplift = v;
        },
      }),
    );
  }
  if (tool === 'push') options.append(...pushOptions());
  if (tool === 'body') options.append(...bodyOptions());
  if (tool === 'mesh') {
    options.append(
      logSlider({
        id: 'cell-size',
        label: 'Cell size',
        min: Math.max(1, mapWidth / 5000),
        max: mapWidth / 40,
        value: brush.cellSize,
        format: formatLength,
        onChange: v => {
          brush.cellSize = v;
        },
      }),
    );
  }
  options.append(
    logSlider({
      id: 'radius',
      label: 'Brush radius',
      min: mapWidth / 1000,
      max: mapWidth * 0.25,
      value: brush.radius,
      format: formatLength,
      onChange: v => {
        brush.radius = v;
        redrawMap();
        redrawSection();
      },
    }),
  );
  if (tool !== 'mesh') {
    options.append(
      checkBox({
        id: 'sharp',
        label: tool === 'body' ? 'Steep walls instead of a rounded shape' : 'Sharp edge, like a fault',
        checked: brush.sharp,
        onChange: v => {
          brush.sharp = v;
          redrawSection();
        },
      }),
    );
  }
}

// ---- strokes ------------------------------------------------------------------------------------
// A stroke goes to the worker in small parts. The next part is sent only when the last one is done.
let stroke = null; // { inSection, position, start, hasBegun }
let brushPosition = null; // of the pointer over the map, for the ring

function beginStroke(position, inSection = false) {
  prepareChange();
  stroke = { inSection, position, start: inSection ? placeInSection(position) : null, hasBegun: false };
  if (lab.tool === 'push' || lab.tool === 'body') {
    lab.before = lab.current;
    if (!inSection) moveSectionTo(map.toMap(...position));
  }
}

// Lets the cross section run through the place that is being painted.
function moveSectionTo([x, y]) {
  const half = Math.min(mapWidth, Math.max(brush.radius * 10, mapWidth * 0.3)) / 2;
  const middle = Math.min(mapWidth - half, Math.max(half, x));
  lab.section = [
    [middle - half, y],
    [middle + half, y],
  ];
  redrawAll();
}

function strokeAmount(part, isLast) {
  const SECONDS_PER_PART = 0.12;
  switch (lab.tool) {
    case 'height':
      return isLast ? 0 : brush.raise * SECONDS_PER_PART;
    case 'uplift':
      return isLast ? 0 : brush.uplift * 1e-3 * SECONDS_PER_PART;
    // In the section the layers follow the pointer. On the map one stroke moves them by a fixed distance.
    case 'push':
      return part.inSection
        ? placeInSection(part.position).z - part.start.z
        : brush.pushDistance * (brush.pushUp ? 1 : -1);
    default:
      return 0;
  }
}

function sendStrokePart(part, isLast = false) {
  let x, y, z;
  if (part.inSection) {
    const place = placeInSection(part.position),
      follows = lab.tool === 'push' ? part.start : place;
    ({ x, y } = follows);
    if (lab.tool === 'body') ({ z } = place);
  } else {
    [x, y] = map.toMap(...part.position);
  }
  lab.isWaiting = true;
  tell('paint', {
    tool: part.tool,
    x,
    y,
    z,
    radius: brush.radius,
    sharp: brush.sharp,
    amount: strokeAmount(part, isLast),
    rock: brush.rock,
    thickness: brush.thickness,
    depth: brush.depth,
    begin: !part.hasBegun,
    last: isLast,
  });
  part.hasBegun = true;
}

// Called on every frame: painting goes on while the pointer is held still.
function continueStroke() {
  if (!stroke || lab.isWaiting) return;
  stroke.tool = lab.tool;
  sendStrokePart(stroke);
}

function endStroke() {
  if (!stroke) return;
  const part = stroke;
  part.tool = lab.tool;
  stroke = null;
  const finish = () => {
    if (lab.isWaiting) return setTimeout(finish, 15);
    if (part.hasBegun) return sendStrokePart(part, true);
    sendStrokePart(part);
    setTimeout(finish, 15);
  };
  finish();
}

// ---- the map: moving, zooming, painting ---------------------------------------------------------
const pointers = new Map(); // positions of all fingers or mouse buttons that are down
let gesture = null; // what a single pointer does: 'section', 'sizes', 'paint', or { from, hasMoved }

function connectMap() {
  const stage = byId('stage');
  stage.addEventListener('pointerdown', event => {
    if (!lab.current || !byId('busy').hidden || event.target.closest('button')) return;
    stage.setPointerCapture(event.pointerId);
    const position = pointerPosition(event, stage);
    pointers.set(event.pointerId, position);
    if (pointers.size === 2) {
      // two fingers move and zoom the map
      endStroke();
      gesture = null;
    } else if (isDrawingSection) {
      const place = map.toMap(...position);
      lab.section = [place, place];
      gesture = 'section';
    } else if (lab.tool === 'mesh') {
      beginSizeStroke();
      paintSizes(position);
      gesture = 'sizes';
    } else if (lab.tool) {
      beginStroke(position);
      gesture = 'paint';
    } else {
      gesture = { from: position, hasMoved: false };
    }
  });

  stage.addEventListener('pointermove', event => {
    if (!lab.current) return;
    const position = pointerPosition(event, stage),
      before = pointers.get(event.pointerId);
    brushPosition = position;
    redrawMap();
    if (!before) return;
    if (pointers.size === 2) pinch(event.pointerId, before, position);
    else if (gesture === 'section') {
      lab.section[1] = map.toMap(...position);
      redrawSection();
    } else if (gesture === 'sizes') paintSizes(position);
    else if (gesture === 'paint') {
      if (stroke) stroke.position = position;
    } else if (gesture) {
      const { from } = gesture;
      if (Math.hypot(position[0] - from[0], position[1] - from[1]) > 5) gesture.hasMoved = true;
      if (gesture.hasMoved) map.moveBy(position[0] - before[0], position[1] - before[1]);
    }
    pointers.set(event.pointerId, position);
  });

  const lift = event => {
    if (!pointers.delete(event.pointerId)) return;
    endStroke();
    if (gesture === 'section') finishSectionLine();
    else if (gesture?.from && !gesture.hasMoved) tapMap(pointerPosition(event, stage));
    gesture = null;
  };
  stage.addEventListener('pointerup', lift);
  stage.addEventListener('pointercancel', lift);
  stage.addEventListener('pointerleave', () => {
    if (pointers.size) return;
    brushPosition = null;
    redrawMap();
  });
  stage.addEventListener(
    'wheel',
    event => {
      if (!lab.current) return;
      event.preventDefault();
      map.zoom(Math.exp(-event.deltaY * 0.0015), ...pointerPosition(event, stage));
      redrawMap();
    },
    { passive: false },
  );

  const zoomBy = factor => () => {
    map.zoom(factor);
    redrawMap();
  };
  byId('zoom-in').onclick = zoomBy(1.6);
  byId('zoom-out').onclick = zoomBy(1 / 1.6);
  byId('zoom-all').onclick = () => {
    map.showRange();
    redrawMap();
  };
  byId('readout-close').onclick = closeReadout;
}

function pinch(pointerId, before, position) {
  const [, other] = [...pointers.entries()].find(([id]) => id !== pointerId);
  const distance = p => Math.hypot(p[0] - other[0], p[1] - other[1]);
  map.moveBy((position[0] - before[0]) / 2, (position[1] - before[1]) / 2);
  map.zoom(
    distance(position) / Math.max(20, distance(before)),
    (position[0] + other[0]) / 2,
    (position[1] + other[1]) / 2,
  );
}

function finishSectionLine() {
  isDrawingSection = false;
  const [[ax, ay], [bx, by]] = lab.section;
  if (Math.hypot(bx - ax, by - ay) < mapWidth * 0.01)
    lab.section = [
      [mapWidth * 0.125, ay],
      [mapWidth * 0.875, ay],
    ];
  redrawAll();
  updateButtons();
}

// Shows the values at a place. A second tap at the same place closes them.
function tapMap(position) {
  const marked = readoutPlace && map.toScreen(...readoutPlace);
  if (marked && Math.hypot(marked[0] - position[0], marked[1] - position[1]) < 24) closeReadout();
  else openReadout(map.toMap(...position));
}

// ---- painting in the cross section --------------------------------------------------------------
function connectSection() {
  const canvas = byId('plot');
  const canPaint = () =>
    sectionFrame && lab.plot === 'section' && (lab.tool === 'body' || lab.tool === 'push');
  canvas.style.touchAction = 'pan-y';
  canvas.addEventListener(
    'touchstart',
    event => {
      if (canPaint()) event.preventDefault();
    },
    { passive: false },
  );

  canvas.onpointerdown = event => {
    if (!canPaint() || !byId('busy').hidden) return;
    const position = pointerPosition(event, canvas);
    if (position[0] < sectionFrame.left || position[1] > sectionFrame.top + sectionFrame.height) return;
    canvas.setPointerCapture(event.pointerId);
    beginStroke(position, true);
    sectionPointer = position;
  };
  canvas.onpointermove = event => {
    if (!canPaint()) return;
    const position = pointerPosition(event, canvas);
    if (stroke?.inSection) stroke.position = position;
    const isPushing = stroke?.inSection && lab.tool === 'push'; // the mark stays above the layers it moves
    sectionPointer = isPushing ? [sectionPointer[0], position[1]] : position;
    redrawSection();
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    if (stroke?.inSection) endStroke();
  };
  canvas.onpointerleave = () => {
    if (stroke) return;
    sectionPointer = null;
    redrawSection();
  };
}

// ---- undo ---------------------------------------------------------------------------------------
function undo() {
  if (lab.tool === 'mesh') return undoMesh();
  lab.before = null;
  tell('undo');
}

// ---- cell sizes ---------------------------------------------------------------------------------
const MOST_MESH_POINTS = 3e6;
let sizeStrokes = null; // which cells of the painting grid were painted, or null
let sizesBeforeStrokes = null;
let sizeUndoList = [];
let oldMesh = null; // mesh and state before the last rebuild, to go back to it

function warnAboutPoints(count) {
  if (count > MOST_MESH_POINTS)
    return { level: 'bad', text: 'Too many points: a browser can handle at most 3 million.' };
  if (count > 1e6)
    return {
      level: 'bad',
      text:
        'Danger: over a million points. This can freeze or crash the page, and will be very slow ' +
        'even on a fast computer. Save your work first.',
    };
  if (count > 2e5)
    return {
      level: 'care',
      text: 'Warning: over 200,000 points. This will run slowly, and may be too much for a phone.',
    };
  return null;
}

const plannedPoints = () => lab.sizes.reduce((sum, size) => sum + (paintCell * paintCell) / size ** 2, 0);

function estimatePoints(textWithoutStrokes) {
  if (!sizeStrokes) return brushNote(textWithoutStrokes);
  const planned = plannedPoints(),
    rounded = formatNumber(Math.round(planned / 1000) * 1000);
  brushNote(`About ${rounded} points after rebuilding, ${formatNumber(currentMesh().count)} now.`, planned);
}

function forgetSizeStrokes() {
  sizeStrokes = null;
  sizeUndoList = [];
}
const forgetOldMesh = () => {
  oldMesh = null;
};

function rememberSizes() {
  sizeUndoList.push({ sizes: lab.sizes.slice(), strokes: sizeStrokes && sizeStrokes.slice() });
  if (sizeUndoList.length > 20) sizeUndoList.shift();
}

function beginSizeStroke() {
  rememberSizes();
  if (!sizeStrokes) sizesBeforeStrokes = lab.sizes.slice();
}

function paintSizes(position) {
  const [x, y] = map.toMap(...position),
    radius = Math.max(0.71, brush.radius / paintCell),
    u = x / paintCell,
    v = y / paintCell;
  sizeStrokes = sizeStrokes || new Uint8Array(paintColumns * paintRows);
  for (let j = Math.max(0, (v - radius) | 0); j < Math.min(paintRows, v + radius + 1); j++) {
    for (let i = Math.max(0, (u - radius) | 0); i < Math.min(paintColumns, u + radius + 1); i++) {
      if (Math.hypot(i + 0.5 - u, j + 0.5 - v) >= radius) continue;
      lab.sizes[j * paintColumns + i] = brush.cellSize;
      sizeStrokes[j * paintColumns + i] = 1;
    }
  }
  sizesChanged();
}

function sizesChanged() {
  estimatePoints(TOOLS.mesh.hint);
  redrawMap();
  updateButtons();
}

function clearSizeStrokes() {
  rememberSizes();
  if (sizesBeforeStrokes) lab.sizes = sizesBeforeStrokes.slice();
  sizeStrokes = null;
  sizesChanged();
}

function rebuildMesh() {
  prepareChange();
  oldMesh = { state: lab.current, mesh: currentMesh(), sizes: lab.sizes.slice(), strokes: sizeStrokes };
  sizeUndoList = [];
  showBusy('Building the new mesh');
  tell('remesh', { sizes: lab.sizes, seed: 1 + (Math.floor(lab.current.time / 1000) % 1000) });
}

function meshWasRebuilt(volumeChange) {
  sizeStrokes = null;
  brushNote(
    `New mesh with ${formatNumber(currentMesh().count)} points. The total volume changed by ${Math.abs(volumeChange * 100).toFixed(2)}%.`,
  );
}

function undoMesh() {
  if (sizeUndoList.length) {
    ({ sizes: lab.sizes, strokes: sizeStrokes } = sizeUndoList.pop());
    sizesChanged();
  } else if (oldMesh) {
    ({ sizes: lab.sizes, strokes: sizeStrokes } = oldMesh);
    lab.meshes[oldMesh.mesh.id] = oldMesh.mesh;
    lab.current = lab.states[lab.states.length - 1] = oldMesh.state;
    oldMesh = null;
    continueFromCurrent();
    brushNote('Back to the mesh from before.');
  }
}
