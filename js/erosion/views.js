// The ways to color the map, its legend, and everything that is drawn on top of it.

const RAMPS = {
  water: [
    [255, 255, 217],
    [214, 239, 179],
    [144, 212, 185],
    [66, 182, 196],
    [30, 128, 184],
    [35, 76, 159],
    [8, 29, 88],
  ],
  height: [
    [86, 140, 98],
    [160, 184, 122],
    [226, 214, 150],
    [208, 164, 104],
    [165, 112, 78],
    [158, 136, 130],
    [250, 250, 250],
  ],
  sediment: [
    [238, 240, 236],
    [250, 232, 180],
    [240, 205, 120],
    [224, 168, 74],
    [193, 122, 44],
    [142, 78, 30],
    [84, 44, 20],
  ],
  uplift: [
    [33, 82, 155],
    [104, 157, 206],
    [196, 219, 235],
    [246, 244, 238],
    [246, 200, 170],
    [221, 113, 86],
    [158, 30, 50],
  ],
};
const roundUp = (v, step) => Math.ceil(v / step) * step;
const flatRain = () => flatLandRain(lab.settings.temperature, lab.settings.stormShare);

// values(state, mesh): one number per point. range(state): the numbers at both ends of the ramp.
const VIEWS = {
  height: {
    name: 'Height',
    mode: COLOR_BY_VALUE,
    unit: 'm',
    ramp: RAMPS.height,
    values: state => state.height,
    range: state => [0, Math.max(200, roundUp(state.highest, 250))],
  },
  rock: { name: 'Rocks', mode: COLOR_BY_ROCK },
  rain: {
    name: 'Rain',
    mode: COLOR_BY_VALUE,
    unit: 'mm per year',
    ramp: RAMPS.water,
    values: state => state.rainfall,
    range: () => [0, Math.max(500, Math.round(flatRain() / 100) * 400)],
  },
  runoff: {
    name: 'River water',
    mode: COLOR_BY_VALUE,
    unit: 'mm per year left after evaporation',
    ramp: RAMPS.water,
    values: state => state.runoff,
    range: () => [0, Math.max(300, Math.round(flatRain() / 100) * 300)],
  },
  basins: { name: 'River basins', mode: COLOR_GIVEN },
  sediment: {
    name: 'Sediment',
    mode: COLOR_BY_VALUE,
    unit: 'm thick',
    ramp: RAMPS.sediment,
    values: state => state.height.map((h, i) => h - state.bedrock[i]),
    range: state => [0, Math.max(100, roundUp(state.thickest, 100))],
  },
  uplift: {
    name: 'Uplift',
    mode: COLOR_BY_VALUE,
    unit: 'mm per year',
    ramp: RAMPS.uplift,
    values: state => state.upliftRate.map(rate => rate * 1e3 * lab.settings.upliftFactor),
    range: () => [-2, 2],
  },
  cells: {
    name: 'Cell size',
    mode: COLOR_CELL_SIZE,
    unit: 'm',
    ramp: RAMPS.water.slice().reverse(),
    values: (state, mesh) => mesh.areas.map(area => Math.sqrt(area)),
    range: () => cellSizeRange(currentMesh()),
  },
};

function cellSizeRange(mesh) {
  if (!mesh.sizeRange) {
    let smallest = Infinity,
      largest = 0;
    for (const area of mesh.areas) {
      smallest = Math.min(smallest, area);
      largest = Math.max(largest, area);
    }
    mesh.sizeRange = [twoDigits(Math.sqrt(smallest)), twoDigits(Math.sqrt(largest) * 1.01)];
  }
  return mesh.sizeRange;
}

// The view on screen: the chosen one, unless a brush or the Rocks tab needs another.
function currentView() {
  if (lab.tool === 'mesh') return 'cells';
  if (lab.tool === 'uplift') return 'uplift';
  if (lab.tab === 'rocks') return 'rock';
  if (lab.tool === 'height' && !['height', 'rock'].includes(lab.chosenView)) return 'height';
  return lab.chosenView;
}

// One color for each river basin. Small basins on the coast are grey.
const BASIN_COLORS = [
  [126, 178, 196],
  [232, 176, 112],
  [168, 196, 128],
  [204, 146, 178],
  [240, 214, 120],
  [140, 150, 204],
  [216, 128, 112],
  [120, 190, 168],
  [190, 170, 140],
  [170, 140, 200],
];
function basinColors(state, mesh) {
  const { count, areas, points } = mesh,
    mouth = new Int32Array(count).fill(-1);
  for (let i = 0; i < count; i++) {
    // follow the water to the sea, then mark the whole way
    const way = [];
    let k = i;
    while (mouth[k] < 0 && state.mainReceiver[k] !== k) {
      way.push(k);
      k = state.mainReceiver[k];
    }
    const end = mouth[k] < 0 ? k : mouth[k];
    mouth[k] = end;
    for (const j of way) mouth[j] = end;
  }
  const basinArea = new Map(),
    colorOf = new Map();
  for (let i = 0; i < count; i++) basinArea.set(mouth[i], (basinArea.get(mouth[i]) || 0) + areas[i]);
  for (const [end, area] of basinArea) {
    // by position, so that colors stay the same over time
    const y = points[2 * end + 1],
      isEast = points[2 * end] > mapWidth / 2;
    const number = (Math.round(y / 2300) * 3 + (isEast ? 5 : 0)) % BASIN_COLORS.length;
    colorOf.set(end, area < 25e6 ? [226, 228, 222] : BASIN_COLORS[number]);
  }
  const colors = new Float32Array(4 * count);
  for (let i = 0; i < count; i++) {
    const [r, g, b] = colorOf.get(mouth[i]);
    colors[4 * i] = r / 255;
    colors[4 * i + 1] = g / 255;
    colors[4 * i + 2] = b / 255;
    colors[4 * i + 3] = 1;
  }
  return colors;
}

// Height between contour lines, m. Closer views have more lines.
function contourStep() {
  const pixelsPerKm = map.scale * 1e3;
  const steps = [
    [2.5, 500],
    [6.5, 200],
    [14, 100],
    [45, 50],
    [110, 25],
    [300, 10],
  ];
  return (steps.find(([below]) => pixelsPerKm < below) || [0, 5])[1];
}

// ---- drawing everything -------------------------------------------------------------------------
const map = new MapView(byId('map'));
const redraw = { map: true, data: true, section: true }; // what has to be drawn again
const redrawMap = () => {
  redraw.map = true;
};
const redrawSection = () => {
  redraw.section = true;
};
const redrawAll = () => {
  redraw.map = redraw.data = redraw.section = true;
};
let lastLook = null;

function drawFrame() {
  requestAnimationFrame(drawFrame);
  if (!lab.current) return;
  if (redraw.map || redraw.data) {
    map.updateSize();
    map.keepOnMap();
    if (redraw.data) {
      loadViewData();
      drawTimeline();
      updateFacts();
      updateReadout();
    }
    drawMap();
    drawOverlay();
    updateLegend();
  }
  if (redraw.section) drawPlot();
  redraw.map = redraw.data = redraw.section = false;
  continueStroke();
}

function loadViewData() {
  const view = VIEWS[currentView()],
    mesh = currentMesh();
  const values = view.values ? view.values(lab.current, mesh) : null;
  map.setData(mesh, lab.current, values, view.mode === COLOR_GIVEN ? basinColors(lab.current, mesh) : null);
}

function drawMap() {
  const view = VIEWS[currentView()],
    isMeshView = view.mode === COLOR_CELL_SIZE;
  lastLook = {
    mode: view.mode,
    ramp: view.ramp,
    range: view.range && view.range(lab.current),
    layers: lab.current.layers,
    contourStep: contourStep(),
    contours: lab.showContours && !isMeshView,
    rivers: lab.showRivers && !isMeshView,
    mesh: lab.showMesh || isMeshView,
    background: themeColor('--sea')
      .match(/[\d.]+/g)
      .slice(0, 3)
      .map(v => v / 255),
  };
  map.draw(lastLook);
}

// ---- legend -------------------------------------------------------------------------------------
let legendKey = ''; // what the legend shows now, to change it only when needed
function updateLegend() {
  const key = currentView(),
    view = VIEWS[key],
    range = view.range && view.range(lab.current),
    step = contourStep();
  const newKey = [key, range, step, lab.showContours].join();
  if (newKey === legendKey) return;
  legendKey = newKey;

  const box = (color, text) => `<span><i style="background:${toRgb(color)}"></i>${text}</span>`;
  const lakes =
    box(WATER_COLOR, 'Sea or lake that overflows') + box(CLOSED_LAKE_COLOR, 'Lake without outflow');
  let html;
  if (key === 'rock') {
    html =
      ROCKS.map(rock => box(rock.color, rock.name)).join('') +
      box(SEDIMENT_COLOR, 'Sediment') +
      lakes +
      box(SALT_COLOR, 'Salt flat, dry lake bed');
  } else if (key === 'basins') {
    html = '<span>Each color is the land drained by one river. Grey: small coastal basins</span>';
  } else {
    const colors = view.ramp.map(toRgb).join();
    html =
      `<span>${formatNumber(range[0])}</span><span id="ramp" style="background:linear-gradient(90deg,${colors})"></span>` +
      `<span>${formatNumber(range[1])} ${view.unit}</span>` +
      (key === 'height' ? lakes : '');
  }
  if (lab.showContours && key !== 'cells')
    html += `<span class="soft">Lines every ${step} m, thick every ${step * 5} m</span>`;
  byId('legend').innerHTML = html;
}

// ---- on top of the map --------------------------------------------------------------------------
const DARK = '#13242e',
  PINK = '#c40f70';
const overlay = byId('overlay').getContext('2d');

function drawOverlay() {
  const { canvas } = overlay;
  if (canvas.width !== map.canvas.width || canvas.height !== map.canvas.height) {
    canvas.width = map.canvas.width;
    canvas.height = map.canvas.height;
  }
  overlay.setTransform(map.pixelRatio, 0, 0, map.pixelRatio, 0, 0);
  overlay.clearRect(0, 0, map.width, map.height);
  overlay.font = '600 13px Figtree, sans-serif';
  overlay.lineJoin = 'round';
  const view = currentView();
  if (lab.tool === 'mesh') drawSizeStrokes();
  if (view !== 'cells') drawPeaks();
  if (view === 'rain' || view === 'runoff') drawWindArrow();
  if (isDrawingSection || lab.tab === 'rocks') drawSectionLine();
  if (readoutPlace && !lab.tool) drawRing(map.toScreen(...readoutPlace), 7);
  if (lab.tool && brushPosition && !isDrawingSection) drawRing(brushPosition, brush.radius * map.scale);
  drawScaleBar();
}

function drawLabel(text, x, y, color = DARK) {
  overlay.lineWidth = 4;
  overlay.strokeStyle = '#fffffff0';
  overlay.strokeText(text, x, y);
  overlay.fillStyle = color;
  overlay.fillText(text, x, y);
}

// Draws the current path in a color with a white border, so that it is visible everywhere.
function strokeVisibly(color = PINK, width = 2) {
  overlay.strokeStyle = '#fff';
  overlay.lineWidth = width + 3;
  overlay.stroke();
  overlay.strokeStyle = color;
  overlay.lineWidth = width;
  overlay.stroke();
}

function drawRing([x, y], radius) {
  overlay.beginPath();
  overlay.arc(x, y, radius, 0, 7);
  strokeVisibly();
}

function drawSizeStrokes() {
  if (!sizeStrokes) return;
  const size = paintCell * map.scale + 0.5;
  overlay.fillStyle = '#c40f7055';
  sizeStrokes.forEach((isPainted, i) => {
    if (!isPainted) return;
    const [x, y] = map.toScreen((i % paintColumns) * paintCell, (((i / paintColumns) | 0) + 1) * paintCell);
    overlay.fillRect(x, y, size, size);
  });
}

// Marks up to eight summits that lie well apart.
function drawPeaks() {
  const { points, count } = currentMesh(),
    { height, highest } = lab.current;
  const highestInBin = new Map(),
    BIN = 24; // candidates: the highest point in each square of 24 pixels
  for (let i = 0; i < count; i++) {
    if (height[i] <= highest * 0.3 || height[i] <= 40) continue;
    const [x, y] = map.toScreen(points[2 * i], points[2 * i + 1]);
    if (x <= 8 || y <= 22 || x >= map.width - 50 || y >= map.height - 14) continue;
    const bin = ((y / BIN) | 0) * 1000 + ((x / BIN) | 0),
      known = highestInBin.get(bin);
    if (!known || height[i] > known.height) highestInBin.set(bin, { height: height[i], x, y });
  }
  const shown = [],
    apart = isSmallScreen ? 80 : 120;
  for (const peak of [...highestInBin.values()].sort((a, b) => b.height - a.height).slice(0, 400)) {
    if (shown.some(other => Math.hypot(other.x - peak.x, other.y - peak.y) <= apart)) continue;
    shown.push(peak);
    overlay.fillStyle = DARK;
    tracePath(overlay, [
      [peak.x, peak.y - 5],
      [peak.x + 5, peak.y + 4],
      [peak.x - 5, peak.y + 4],
    ]);
    overlay.fill();
    drawLabel(formatNumber(peak.height), peak.x + 7, peak.y + 5);
    if (shown.length > 7) break;
  }
}

function drawSectionLine() {
  const ends = lab.section.map(end => map.toScreen(...end));
  tracePath(overlay, ends);
  strokeVisibly();
  ends.forEach(([x, y], i) => {
    overlay.fillStyle = PINK;
    overlay.beginPath();
    overlay.arc(x, y, 5, 0, 7);
    overlay.fill();
    drawLabel('AB'[i], Math.min(map.width - 16, Math.max(4, x + 7)), y - 7, PINK);
  });
}

function drawWindArrow() {
  const angle = (lab.settings.windFrom * Math.PI) / 180,
    x = 50,
    y = 46,
    half = 24,
    head = 10;
  const dx = -Math.sin(angle),
    dy = Math.cos(angle); // the way the wind blows, on the screen
  const tip = [x + half * dx, y + half * dy];
  overlay.beginPath();
  overlay.moveTo(x - half * dx, y - half * dy);
  overlay.lineTo(...tip);
  overlay.moveTo(tip[0] - head * (dx - dy), tip[1] - head * (dy + dx));
  overlay.lineTo(...tip);
  overlay.lineTo(tip[0] - head * (dx + dy), tip[1] - head * (dy - dx));
  strokeVisibly(PINK, 3);
  drawLabel('Wind', x - 16, y + 40, PINK);
}

function drawScaleBar() {
  const lengths = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200];
  const km = lengths.find(length => length * 1e3 * map.scale > 60) || 200,
    width = km * 1e3 * map.scale;
  const x = map.width - width - 14,
    y = map.height - 14;
  tracePath(overlay, [
    [x, y],
    [x + width, y],
  ]);
  strokeVisibly(DARK, 3);
  drawLabel(formatLength(km * 1e3), x, y - 8);
}

// ---- values at one place ------------------------------------------------------------------------
let readoutPlace = null;
const finderOf = mesh => mesh.finder || (mesh.finder = new PlaceFinder(mesh.points, mesh.triangles));

function openReadout(place) {
  readoutPlace = place;
  updateReadout();
  redrawMap();
}

function closeReadout() {
  readoutPlace = null;
  byId('readout').hidden = true;
  redrawMap();
}

// Everything about one place, mixed from the mesh points around it.
function describePlace(state, x, y) {
  const mesh = lab.meshes[state.mesh],
    finder = finderOf(mesh);
  finder.find(x, y);
  const point = finder.nearestPoint(),
    place = { point };
  for (const name of [
    'height',
    'bedrock',
    'waterLevel',
    'uplifted',
    'layerShift',
    'rainfall',
    'upliftRate',
  ]) {
    place[name] = finder.valueOf(state[name]);
  }
  for (const name of ['bodyRock', 'bodyBottom', 'bodyTop']) place[name] = state[name][point];
  return place;
}

function updateReadout() {
  if (!readoutPlace) return;
  const place = describePlace(lab.current, ...readoutPlace),
    depth = place.waterLevel - place.height;
  const thickness = place.height - place.bedrock;
  const ground =
    thickness > 2
      ? `Sediment, ${formatNumber(thickness)} m thick`
      : ROCKS[rockAt(lab.current.layers, place.bedrock - 0.001, place)].name;
  const uplift = formatNumber(place.upliftRate * 1e3 * lab.settings.upliftFactor, 2);
  byId('readout').hidden = false;
  byId('readout-text').innerHTML =
    `<b>${formatNumber(place.height)} m</b> above sea level${depth > 1 ? `, under ${formatNumber(depth)} m of water` : ''}<br>` +
    `${lakeText(place.point, depth) || ground}<br>` +
    `Rain ${formatNumber(place.rainfall)} mm, uplift ${uplift} mm per year`;
}

function lakeText(point, depth) {
  const kind = lab.current.lakeKind[point],
    isWet = depth > 1;
  if (kind === OPEN_SEA && isWet) return 'Sea';
  if (kind === SALT_FLAT || (kind === CLOSED_LAKE && !isWet))
    return 'Salt flat or dry lake bed. Water that gets here evaporates';
  if (!isWet || (kind !== OVERFLOWING && kind !== CLOSED_LAKE)) return '';
  const lake = describeLake(currentMesh(), lab.current, point, lab.settings),
    overflows = kind === OVERFLOWING;
  const flow = v => (v < 0.005 ? '0' : formatNumber(v, v < 1 ? 2 : v < 10 ? 1 : 0));
  const salt = lake.saltArea > 2e6 ? `, beside ${formatNumber(lake.saltArea / 1e6)} km² of salt flat` : '';
  return (
    `Lake of ${formatNumber(lake.area / 1e6, lake.area < 1e7 ? 1 : 0)} km², up to ${formatNumber(lake.deepest)} m deep, ` +
    `${overflows ? 'overflows' : 'no outflow'}${salt}<br>` +
    `In: rivers ${flow(lake.rivers)}, rain ${flow(lake.rain)} m³ per second<br>` +
    `Out: ${overflows ? `river ${flow(lake.outflow)}, ` : ''}evaporation ${flow(lake.evaporation)}`
  );
}
