// The timeline, and the plots below the map: a cross section, and the rocks at the surface over time.

const timeAtRightEdge = () => Math.max(lab.goal, lab.states.length ? lastState().time : 0, 1);

// ---- timeline -----------------------------------------------------------------------------------
const TIMELINE_MARGIN = 8;

function drawTimeline() {
  const { g, width, height } = startDrawing(byId('timeline')),
    end = timeAtRightEdge();
  const states = lab.states.includes(lab.current) || isInPast() ? lab.states : [...lab.states, lab.current];
  const top = Math.max(200, ...states.map(state => state.highest), lab.current.highest);
  const xOf = time => TIMELINE_MARGIN + ((width - 2 * TIMELINE_MARGIN) * time) / end;
  const yOf = z => height - 20 - ((height - 28) * z) / top;

  tracePath(g, [
    [xOf(states[0].time), yOf(0)],
    ...states.map(state => [xOf(state.time), yOf(state.highest)]),
    [xOf(states[states.length - 1].time), yOf(0)],
  ]);
  g.fillStyle = themeColor('--line');
  g.fill();
  tracePath(
    g,
    states.map(state => [xOf(state.time), yOf(state.mean)]),
  );
  g.strokeStyle = themeColor('--mean');
  g.lineWidth = 2;
  g.stroke();

  g.fillStyle = themeColor('--soft');
  for (let my = 0; my <= end / 1e6 + 0.01; my++) {
    const x = xOf(my * 1e6);
    g.fillRect(x, height - 19, 1, 5);
    if (x + 38 < width || width > 500) g.fillText(my + ' My', Math.min(width - 34, x + 3), height - 5);
  }
  g.fillText('Highest peak', 12, 15);
  g.fillStyle = themeColor('--mean');
  g.fillText('Average height', 104, 15);

  const now = xOf(lab.current.time);
  g.fillStyle = themeColor('--hot');
  g.fillRect(now - 1.5, 4, 3, height - 22);
  g.beginPath();
  g.arc(now, height - 19, 7, 0, 7);
  g.fill();

  const node = byId('timeline'),
    million = (lab.current.time / 1e6).toFixed(2);
  node.setAttribute('aria-valuemax', end / 1e6);
  node.setAttribute('aria-valuenow', million);
  node.setAttribute('aria-valuetext', million + ' million years');
}

function connectTimeline() {
  const node = byId('timeline');
  let isDragging = false;
  const timeAt = event => {
    const [x] = pointerPosition(event, node),
      width = node.getBoundingClientRect().width - 2 * TIMELINE_MARGIN;
    return timeAtRightEdge() * Math.min(1, Math.max(0, (x - TIMELINE_MARGIN) / width));
  };
  node.onpointerdown = event => {
    isDragging = true;
    node.setPointerCapture(event.pointerId);
    goToTime(timeAt(event));
  };
  node.onpointermove = event => {
    if (isDragging) goToTime(timeAt(event));
  };
  node.onpointerup = node.onpointercancel = () => {
    isDragging = false;
  };
  node.onkeydown = event => {
    const change = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (!change || !lab.states.length) return;
    event.preventDefault();
    const last = lab.states.length - 1,
      here = lab.states.indexOf(lab.current);
    goToTime(lab.states[Math.min(last, Math.max(0, (here < 0 ? last : here) + change))].time);
  };
}

function updateFacts() {
  const { time, highest, mean, underWater } = lab.current;
  byId('facts').innerHTML =
    `<span><b>${(time / 1e6).toFixed(2)}</b> million years</span>` +
    `<span>Highest <b>${formatNumber(highest)} m</b></span><span>Average <b>${formatNumber(mean)} m</b></span>` +
    `<span>Under water <b>${formatNumber(underWater * 100, 1)}%</b></span><span>${formatNumber(currentMesh().count)} points</span>`;
}

// ---- plots --------------------------------------------------------------------------------------
const PLOT_MARGIN = { left: 52, right: 10, top: 12, bottom: 30 };

function drawPlot() {
  byId('depth-row').hidden = lab.plot !== 'section';
  if (lab.plot === 'section') drawSection();
  else drawRockShares();
}

function drawRockShares() {
  const { g, width: fullWidth, height: fullHeight } = startDrawing(byId('plot')),
    { left, right, top, bottom } = PLOT_MARGIN;
  const width = fullWidth - left - right,
    height = fullHeight - top - bottom,
    end = timeAtRightEdge();
  const states = lab.states.length > 1 ? lab.states : [lab.current, lab.current];
  const parts = [
    ...ROCKS.map(rock => [rock.name, rock.color]),
    ['Sediment', SEDIMENT_COLOR],
    ['Water', WATER_COLOR],
  ];
  const xOf = time => left + (width * time) / end,
    yOf = share => top + height * (1 - share);
  sectionFrame = null;

  let below = states.map(() => 0);
  parts.forEach(([, color], k) => {
    const above = states.map((state, i) => below[i] + state.rockShares[k]);
    tracePath(g, [
      ...states.map((state, i) => [xOf(state.time), yOf(below[i])]),
      ...states.map((state, i) => [xOf(state.time), yOf(above[i])]).reverse(),
    ]);
    g.fillStyle = toRgb(color);
    g.fill();
    below = above;
  });
  g.fillStyle = themeColor('--ink');
  for (const share of [0, 0.5, 1]) g.fillText(share * 100 + '%', 8, yOf(share) + 5);
  for (let my = 0; my <= end / 1e6 + 0.01; my++)
    g.fillText(my + ' My', Math.min(fullWidth - 34, xOf(my * 1e6)), fullHeight - 9);
  g.fillStyle = themeColor('--hot');
  g.fillRect(xOf(lab.current.time) - 1, top, 2, height);

  const shares = parts
    .map(([name], k) => [name, lab.current.rockShares[k]])
    .filter(([, share]) => share > 0.004);
  byId('plot-note').textContent =
    'Now: ' + shares.map(([name, share]) => `${name} ${formatNumber(share * 100)}%`).join(', ');
}

// ---- cross section ------------------------------------------------------------------------------
let sectionFrame = null; // where the section is on the canvas: { left, top, width, height, highest, lowest, length }
let chosenDepth = 0; // m below sea level to show, or 0 for automatic
let sectionPointer = null; // position of the pointer over the section
let isDrawingSection = false; // the person draws a new line on the map

function setSectionDepth(position) {
  // of the slider, 0 to 95
  chosenDepth = position ? Math.round(100 * 100 ** (position / 100)) : 0;
  byId('depth-text').textContent = chosenDepth
    ? formatNumber(twoDigits(chosenDepth)) + ' m deep'
    : 'automatic';
  redrawSection();
}

// Place on the map and height for a position on the canvas.
function placeInSection([px, py]) {
  const { left, top, width, height, highest, lowest } = sectionFrame,
    [[ax, ay], [bx, by]] = lab.section;
  const along = Math.min(1, Math.max(0, (px - left) / width));
  return {
    x: ax + along * (bx - ax),
    y: ay + along * (by - ay),
    z: highest - ((py - top) / height) * (highest - lowest),
  };
}

// The land along the line, one place per pixel column.
function placesAlongSection(state, columns) {
  const [[ax, ay], [bx, by]] = lab.section,
    places = [];
  for (let i = 0; i < columns; i++) {
    const along = i / (columns - 1);
    places.push(describePlace(state, ax + along * (bx - ax), ay + along * (by - ay)));
  }
  return places;
}

function heightRange(places) {
  const needsDepth = lab.tab === 'rocks';
  let highest = 30,
    lowest = 0;
  for (const place of places) {
    highest = Math.max(highest, place.height, place.waterLevel);
    lowest = Math.min(lowest, place.bedrock);
  }
  const step = highest > 400 ? 100 : 20;
  let bottom = Math.min(lowest - highest * 0.7, chosenDepth ? -chosenDepth : needsDepth ? -2500 : 0);
  if (lab.tool === 'body') bottom = Math.min(bottom, highest - (brush.depth + brush.thickness) * 1.25);
  return { highest: roundUp(highest * 1.08, step), lowest: Math.floor(bottom / step) * step };
}

function drawSection() {
  const canvas = byId('plot'),
    { g, width: fullWidth, height: fullHeight } = startDrawing(canvas);
  const { left, right, top, bottom } = PLOT_MARGIN,
    width = fullWidth - left - right,
    height = fullHeight - top - bottom;
  const [[ax, ay], [bx, by]] = lab.section,
    length = Math.hypot(bx - ax, by - ay),
    columns = Math.max(2, Math.round(width));
  const places = placesAlongSection(lab.current, columns);
  sectionFrame = { left, top, width, height, length, ...heightRange(places) };

  paintRocks(g, places);
  const toCanvas = zOf => places.map((place, i) => [left + (i * width) / columns, yInSection(zOf(place, i))]);
  tracePath(
    g,
    toCanvas(place => place.height),
  );
  g.strokeStyle = themeColor('--ink');
  g.lineWidth = 1.4;
  g.stroke();

  g.save();
  g.beginPath();
  g.rect(left, top, width, height);
  g.clip();
  if (lab.before && lab.before.mesh === lab.current.mesh) drawLayersBefore(g, columns);
  if (lab.tool === 'body') drawBodyPreview(g, places);
  if (lab.tool === 'push' && sectionPointer) drawPushPreview(g);
  g.restore();

  drawSectionScales(g, fullWidth, fullHeight);
  canvas.style.cursor = lab.tool === 'body' ? 'crosshair' : lab.tool === 'push' ? 'ns-resize' : '';
  const stretch = height / (sectionFrame.highest - sectionFrame.lowest) / (width / length);
  byId('plot-note').textContent =
    `Height in meters, ${stretch < 1.3 ? 'true to scale' : `stretched ${formatNumber(stretch)} times`}. ` +
    (lab.before
      ? 'Dashed: where the layers were before the change.'
      : 'Use “Draw a new section” to drag another line on the map.');
}

const yInSection = z => {
  const { top, height, highest, lowest } = sectionFrame;
  return top + (height * (highest - z)) / (highest - lowest);
};

// Fills the section pixel by pixel. If a layer is selected in the Rocks tab, all others are faded.
function paintRocks(g, places) {
  const { left, top, width, height, highest, lowest } = sectionFrame,
    { layers } = lab.current;
  const columns = places.length,
    rows = Math.round(height),
    image = new ImageData(columns, rows);
  const selected = lab.tab === 'rocks' && rockMode === 'layers' ? selectedLayer : null;
  places.forEach((place, i) => {
    const inClosedLake = lab.current.lakeKind[place.point] === CLOSED_LAKE;
    for (let j = 0; j < rows; j++) {
      const z = highest - ((j + 0.5) / rows) * (highest - lowest);
      let color = null,
        isFaded = selected !== null;
      if (z < place.bedrock) {
        color = ROCKS[rockAt(layers, z, place)].color;
        if (isFaded) isFaded = layerIndex(layers, z - place.uplifted - place.layerShift) !== selected;
      } else if (z < place.height) {
        color = SEDIMENT_COLOR;
      } else if (z < place.waterLevel && place.waterLevel - place.height > 1) {
        color = inClosedLake ? CLOSED_LAKE_COLOR : WATER_COLOR;
      }
      if (!color) continue;
      const at = 4 * (j * columns + i);
      image.data[at] = color[0];
      image.data[at + 1] = color[1];
      image.data[at + 2] = color[2];
      image.data[at + 3] = isFaded ? 90 : 255;
    }
  });
  const picture = document.createElement('canvas');
  picture.width = columns;
  picture.height = rows;
  picture.getContext('2d').putImageData(image, 0, 0);
  g.drawImage(picture, left, top, width, height);
}

// Dashed lines where the layers met before the last change
function drawLayersBefore(g, columns) {
  const { left, width } = sectionFrame,
    places = placesAlongSection(lab.before, columns);
  g.setLineDash([6, 4]);
  g.strokeStyle = DARK;
  g.lineWidth = 1.2;
  for (const boundary of lab.before.layers.tops) {
    let isDown = false;
    g.beginPath();
    places.forEach((place, i) => {
      const z = boundary + place.uplifted + place.layerShift,
        x = left + (i * width) / columns;
      const isHidden = z > place.bedrock; // worn away there
      if (!isHidden) g[isDown ? 'lineTo' : 'moveTo'](x, yInSection(z));
      isDown = !isHidden;
    });
    g.stroke();
  }
  g.setLineDash([]);
}

// Outline of the rock body that the brush would place: where the pointer is, or in the middle.
function drawBodyPreview(g, places) {
  const { left, width, length } = sectionFrame,
    columns = places.length;
  const pointer = sectionPointer,
    middle = pointer ? pointer[0] - left : width / 2,
    radius = (brush.radius / length) * width;
  const upper = [],
    lower = [];
  places.forEach((place, i) => {
    const x = (i * width) / columns,
      inside = ((x - middle) / radius) ** 2;
    if (inside > 1) return;
    const half = (brush.thickness / 2) * (brush.sharp ? 1 : Math.sqrt(Math.max(0, 1 - inside)));
    const reachesSurface = !pointer && !brush.depth;
    const center = pointer ? placeInSection(pointer).z : place.height - brush.depth - brush.thickness / 2;
    upper.push([left + x, yInSection(reachesSurface ? place.height : center + half)]);
    lower.push([left + x, yInSection(reachesSurface ? place.height - 2 * half : center - half)]);
  });
  if (upper.length < 2) return;
  tracePath(g, [...upper, ...lower.reverse()]);
  g.closePath();
  if (brush.rock >= 0) {
    g.fillStyle = `rgba(${ROCKS[brush.rock].color}, .75)`;
    g.fill();
  }
  g.strokeStyle = PINK;
  g.lineWidth = 2;
  g.stroke();
}

function drawPushPreview(g) {
  const [x, y] = sectionPointer,
    radius = (brush.radius / sectionFrame.length) * sectionFrame.width;
  g.strokeStyle = PINK;
  g.lineWidth = 2;
  tracePath(g, [
    [x - radius, y],
    [x + radius, y],
  ]);
  g.stroke();
  for (const side of [-1, 1]) {
    tracePath(g, [
      [x, y],
      [x, y + 22 * side],
      [x - 5, y + 15 * side],
      [x, y + 22 * side],
      [x + 5, y + 15 * side],
    ]);
    g.stroke();
  }
}

function drawSectionScales(g, fullWidth, fullHeight) {
  const { left, top, width, highest, lowest, length } = sectionFrame,
    ink = themeColor('--ink');
  const step = [20, 50, 100, 200, 500, 1000, 2000].find(s => (highest - lowest) / s < 7) || 5000;
  for (let z = Math.ceil(lowest / step) * step; z <= highest; z += step) {
    g.fillStyle = ink;
    g.fillText(formatNumber(z), 6, yInSection(z) + 5);
    g.fillStyle = '#ffffff30';
    g.fillRect(left, yInSection(z), width, 1);
  }
  g.fillStyle = ink;
  const km = length / 1e3,
    kmStep = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].find(s => km / s < (fullWidth < 500 ? 6 : 9)) || 100;
  for (let k = 0; k * kmStep <= km; k++) {
    g.fillText(
      +(k * kmStep).toFixed(1) + (k ? '' : ' km'),
      Math.min(fullWidth - 26, left + (width * k * kmStep) / km),
      fullHeight - 9,
    );
  }
  g.fillStyle = themeColor('--hot');
  g.font = '800 15px Figtree, sans-serif';
  g.fillText('A', left + 4, top + 14);
  g.fillText('B', left + width - 14, top + 14);
}

function connectPlots() {
  connectTimeline();
  for (const button of document.querySelectorAll('[data-plot]')) {
    button.onclick = () => {
      lab.plot = button.dataset.plot;
      redrawSection();
      updateButtons();
    };
  }
  byId('new-section').onclick = () => {
    isDrawingSection = !isDrawingSection;
    lab.plot = 'section';
    redrawAll();
    updateButtons();
  };
  byId('depth').oninput = () => setSectionDepth(+byId('depth').value);
}
