// The Landscape tab: choosing a start, new maps, opening and saving, cell sizes and time step.

function connectLandscapePanel() {
  byId('scenario').append(
    ...Object.entries(SCENARIOS).map(([key, { name }]) => element('option', { value: key }, name)),
  );
  byId('scenario').onchange = startChosen;
  byId('detail').onchange = startChosen;
  byId('start-over').onclick = startChosen;
  connectNewMapForm();
  connectFileButtons();
}

// Takes over the climate and other settings of a landscape.
function chooseScenario(key) {
  lab.scenarioKey = key;
  Object.assign(lab.settings, settingsOf(key));
  byId('scenario').value = key;
}

function startChosen() {
  const key = byId('scenario').value;
  heightsForNewMap = null;
  if (key === 'blank') {
    pauseIfPlaying();
    showNewMapForm(true);
    return;
  }
  showNewMapForm(false);
  if (key !== lab.scenarioKey) chooseScenario(key);
  lab.detail = +byId('detail').value;
  startLandscape();
}

function updateLandscapePanel() {
  const { name, note, scale = 1 } = SCENARIOS[lab.scenarioKey];
  byId('scenario').value = lab.scenarioKey;
  byId('scenario-name').textContent = name;
  byId('about').textContent = note + '.';
  byId('detail').replaceChildren(
    ...CELL_SIZES.map((choice, i) =>
      element('option', { value: i }, `Cells: ${formatLength(choice.smallest * scale)}${choice.note}`),
    ),
  );
  byId('detail').value = lab.detail;
  byId('detail').hidden = lab.scenarioKey === 'blank';
  byId('time-step').replaceChildren(
    slider({
      id: 'step',
      label: 'Time step',
      min: 250,
      max: 16000,
      step: 250,
      value: lab.settings.timeStep,
      format: v => formatNumber(v) + ' years',
      onChange: v => changeSetting('timeStep', v),
    }),
  );
}

// ---- new map ------------------------------------------------------------------------------------
const SIDES = [
  ['n', 'north'],
  ['w', 'west'],
  ['e', 'east'],
  ['s', 'south'],
];
const BLANK_GROUND_HEIGHT = 25; // of the blank landscape in scenarios.js, m
let heightsForNewMap = null; // a grid read from a file
let cellSizeIsChosen = false; // the person typed a cell size, so do not suggest one

function connectNewMapForm() {
  byId('new-sides').append(
    ...SIDES.map(([letter, name]) =>
      checkBox({
        id: 'new-side-' + letter,
        label: name[0].toUpperCase() + name.slice(1),
        checked: letter === 'w' || letter === 'e',
        onChange: readNewMapForm,
      }),
    ),
  );
  for (const id of ['new-width', 'new-depth', 'new-ground', 'new-sure']) byId(id).oninput = readNewMapForm;
  byId('new-cell').oninput = () => {
    cellSizeIsChosen = !!byId('new-cell').value;
    readNewMapForm();
  };
  byId('new-sizes').onclick = event => {
    const { km } = event.target.dataset;
    if (!km || heightsForNewMap) return;
    byId('new-width').value = byId('new-depth').value = km;
    cellSizeIsChosen = false;
    readNewMapForm();
  };
  byId('create').onclick = createNewMap;
  byId('cancel').onclick = () => {
    heightsForNewMap = null;
    byId('scenario').value = lab.scenarioKey;
    showNewMapForm(false);
  };
}

function showNewMapForm(isOpen) {
  byId('new-map').hidden = !isOpen;
  byId('detail').hidden = isOpen || byId('scenario').value === 'blank';
  if (!isOpen) return;
  for (const id of ['new-width', 'new-depth', 'new-ground']) byId(id).disabled = !!heightsForNewMap;
  byId('new-title').textContent = heightsForNewMap ? 'New map from a height file' : 'New blank map';
  readNewMapForm();
  byId('new-map').scrollIntoView({ block: 'nearest' });
}

// Checks what was typed, shows the number of points, and returns the map.
function readNewMapForm() {
  const valueOf = id => parseFloat(byId(id).value);
  const width = valueOf('new-width') * 1e3,
    depth = valueOf('new-depth') * 1e3,
    ground = valueOf('new-ground');
  if (!cellSizeIsChosen && width > 0 && depth > 0)
    byId('new-cell').value = twoDigits(Math.sqrt((width * depth) / 4e4));
  const cell = valueOf('new-cell'),
    sides = SIDES.map(([letter]) => letter)
      .filter(letter => byId('new-side-' + letter).checked)
      .join('');

  const shorter = Math.min(width, depth),
    longer = Math.max(width, depth);
  const isValid =
    shorter >= 5e3 &&
    longer <= 5e5 &&
    longer <= 10 * shorter &&
    cell > 0 &&
    cell <= shorter / 10 &&
    ground >= -3000 &&
    ground <= 5000 &&
    sides !== '';
  const count = isValid ? (width * depth) / cell / cell : 0;
  const warning = isValid
    ? warnAboutPoints(count)
    : {
        level: 'bad',
        text:
          'Use 5 to 500 km per side, no side more than 10 times the other, cells no larger than a tenth of the shorter side, ' +
          'a starting height from -3,000 to 5,000 m, and at least one open side.',
      };
  byId('new-points').textContent = isValid ? `About ${formatNumber(twoDigits(count))} points.` : '';
  byId('new-warning').className = warning ? warning.level : '';
  byId('new-warning').textContent = warning ? warning.text : '';
  const isDangerous = isValid && count > 1e6 && count <= MOST_MESH_POINTS;
  byId('new-sure-row').hidden = !isDangerous;
  byId('create').disabled =
    !isValid || count > MOST_MESH_POINTS || (isDangerous && !byId('new-sure').checked);
  return { width, depth, sides, cell, groundLevel: ground - BLANK_GROUND_HEIGHT };
}

function createNewMap() {
  const newMap = { ...readNewMapForm(), heights: heightsForNewMap };
  if (lab.scenarioKey !== 'blank') chooseScenario('blank');
  heightsForNewMap = null;
  byId('new-sure').checked = false;
  showNewMapForm(false);
  startLandscape({ newMap });
}

// ---- files --------------------------------------------------------------------------------------
const fileNote = text => {
  byId('file-note').textContent = text;
};
const timeInName = () => (lab.current.time / 1e6).toFixed(2).replace('.', '-') + 'My';

function saveFile(name, content) {
  const link = element('a', { href: URL.createObjectURL(content), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60e3);
  fileNote(`Saved ${name}.`);
}

const pack = states =>
  packProject({ ...lab, states, shown: states.indexOf(lab.current), map: mapArguments() });

const saveActions = {
  async 'save-history'() {
    fileNote('Packing the history');
    const every = Math.ceil(lab.states.length / 40); // at most about 40 moments
    const states = lab.states.filter(
      (state, i) => i % every === 0 || i === lab.states.length - 1 || state === lab.current,
    );
    saveFile(`landscape-history-${timeInName()}.zip`, await pack(states));
  },
  async 'save-moment'() {
    fileNote('Packing');
    saveFile(`landscape-${timeInName()}.zip`, await pack([lab.current]));
  },
  async 'save-heights'() {
    fileNote('Making the height map');
    saveFile(
      `heights-${timeInName()}.txt`,
      heightsAsText(lab.current, currentMesh(), finderOf(currentMesh())),
    );
  },
  async 'save-picture'() {
    map.draw(lastLook);
    const canvas = element('canvas', { width: map.canvas.width, height: map.canvas.height }),
      g = canvas.getContext('2d');
    g.drawImage(map.canvas, 0, 0);
    g.drawImage(byId('overlay'), 0, 0);
    saveFile(
      `map-${currentView()}-${timeInName()}.png`,
      await new Promise(done => canvas.toBlob(done, 'image/png')),
    );
  },
};

function connectFileButtons() {
  const buttons = document.querySelectorAll('#files button');
  for (const [id, action] of Object.entries(saveActions)) {
    byId(id).onclick = async () => {
      if (!lab.current) return;
      pauseIfPlaying();
      for (const button of buttons) button.disabled = true;
      try {
        await action();
      } catch (error) {
        fileNote('Problem: ' + (error.message || error));
      }
      for (const button of buttons) button.disabled = false;
    };
  }
  byId('open').onclick = () => byId('file').click();
  byId('file').onchange = () => {
    const [file] = byId('file').files;
    byId('file').value = '';
    if (file) openFile(file);
  };
}

async function openFile(file) {
  pauseIfPlaying();
  fileNote('Reading ' + file.name);
  try {
    if (/\.zip$/i.test(file.name)) {
      const project = await openProject(await file.arrayBuffer());
      showProject(project);
      const moments = project.states.length === 1 ? 'one moment' : project.states.length + ' moments';
      fileNote(
        `Opened ${file.name}: ${moments}.` +
          (project.fromFirstRainModel
            ? ' It was saved with the older rain model. The rain now follows from storms and the shape of the land, so it will develop differently.'
            : ''),
      );
    } else {
      const grid = (heightsForNewMap = readHeights(await file.text()));
      byId('new-width').value = +(grid.width / 1e3).toFixed(3);
      byId('new-depth').value = +(grid.depth / 1e3).toFixed(3);
      cellSizeIsChosen = false;
      for (const [letter] of SIDES) byId('new-side-' + letter).checked = true;
      showTab('landscape');
      showNewMapForm(true);
      fileNote(
        `${file.name}: ${grid.columns} × ${grid.rows} heights, ${formatNumber(grid.lowest)} to ${formatNumber(grid.highest)} m. ` +
          'Choose the cell size at the top, then press Create.',
      );
    }
  } catch (error) {
    fileNote('Could not open this file: ' + (error.message || error));
  }
}

let openedFiles = 0;
function showProject(project) {
  heightsForNewMap = null;
  lab.scenarioKey = project.scenarioKey;
  byId('scenario').value = project.scenarioKey;
  showNewMapForm(false);
  Object.assign(lab.settings, project.settings);
  resetFor(...project.map);

  const idOffset = ++openedFiles * 1e6; // so that ids never clash with meshes built here
  lab.meshes = {};
  for (const mesh of project.meshes) {
    mesh.id += idOffset;
    lab.meshes[mesh.id] = mesh;
  }
  for (const state of project.states) {
    state.mesh += idOffset;
    addStatistics(state);
  }
  lab.states = project.states;
  lab.sizes = project.sizes;
  if (project.section) lab.section = project.section;

  const last = lastState(),
    shown = lab.states[project.shown] || last;
  lab.current = last;
  brush.cellSize = twoDigits(Math.sqrt((mapWidth * mapDepth) / currentMesh().count) / 2);
  lab.goal = Math.max(SCENARIOS[lab.scenarioKey].goal || DEFAULT_GOAL, last.time);
  continueFromCurrent({ wholeMap: true }); // the worker takes the last moment
  if (shown !== last) stateToShowAfterLoad = shown;
  lab.current = shown;
  updateAllControls();
  redrawAll();
}
