// Puts the page together: tabs, buttons, messages to the person. Loaded last.

// ---- messages -----------------------------------------------------------------------------------
function showBusy(text) {
  byId('busy').hidden = !text;
  if (text) byId('busy').textContent = text;
}

function showProblem(text) {
  byId('problem').hidden = !text;
  byId('problem').textContent = text && 'Problem: ' + text;
}

// ---- tabs ---------------------------------------------------------------------------------------
function showTab(tab) {
  if (tab !== lab.tab) {
    lab.before = null;
    lab.tab = tab;
    if (lab.tool) chooseTool(null);
  }
  for (const button of byId('tabs').children) {
    const isShown = button.dataset.tab === tab;
    button.setAttribute('aria-selected', isShown);
    button.tabIndex = isShown ? 0 : -1;
    byId('tab-' + button.dataset.tab).hidden = !isShown;
  }
  const home = document.querySelector(`#tab-${tab} .brush-home`);
  if (home) home.append(byId('brush'));
  if (tab === 'rocks') {
    lab.plot = 'section';
    chooseRockMode('layers'); // never open with a brush in hand
  }
  placePlots();
  redrawAll();
  updateButtons();
}

// On a narrow screen the cross section moves into the Rocks tab, next to the controls that change it.
function placePlots() {
  const isInRocksTab = lab.tab === 'rocks' && isNarrow.matches;
  if (isInRocksTab) byId('rock-section').append(byId('plots'));
  else byId('left').append(byId('plots'));
}

function connectTabs() {
  const tabs = byId('tabs');
  tabs.onclick = event => {
    if (event.target.dataset.tab) showTab(event.target.dataset.tab);
  };
  tabs.onkeydown = event => {
    const change = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!change) return;
    const buttons = [...tabs.children],
      here = buttons.indexOf(document.activeElement);
    const next = buttons[(here + change + buttons.length) % buttons.length];
    showTab(next.dataset.tab);
    next.focus();
  };
  isNarrow.addEventListener('change', () => {
    placePlots();
    redrawAll();
  });
}

// ---- buttons ------------------------------------------------------------------------------------
// Brings all buttons in line with the state of the page.
function updateButtons() {
  const press = (button, isOn) => button.setAttribute('aria-pressed', isOn);
  const { isPlaying, current, tool } = lab,
    isPast = isInPast();
  byId('play').disabled = byId('play-on-map').disabled = !current;
  byId('play').textContent = isPlaying ? 'Pause' : isPast ? 'Play from here' : 'Play';
  byId('play-on-map').textContent = isPlaying ? '❚❚' : '▶';
  byId('play-on-map').setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');

  const meshUndo = sizeUndoList.length ? 'Undo stroke' : oldMesh && !isPast ? 'Undo rebuild' : '';
  byId('undo').textContent = tool === 'mesh' && meshUndo ? meshUndo : 'Undo';
  byId('undo').disabled = tool === 'mesh' ? !meshUndo : !lab.undoCount || isPast;
  byId('clear-sizes').hidden = tool !== 'mesh' || !sizeStrokes;
  byId('rebuild').hidden = tool !== 'mesh';
  byId('rebuild').disabled = !sizeStrokes || plannedPoints() > MOST_MESH_POINTS;
  byId('brush').hidden = lab.tab === 'landscape' && tool !== 'mesh';

  for (const button of document.querySelectorAll('[data-tool]')) press(button, button.dataset.tool === tool);
  for (const button of byId('views').children) press(button, button.dataset.view === lab.chosenView);
  for (const button of document.querySelectorAll('[data-plot]'))
    button.setAttribute('aria-selected', button.dataset.plot === lab.plot);
  press(byId('show-contours'), lab.showContours);
  press(byId('show-rivers'), lab.showRivers);
  press(byId('show-mesh'), lab.showMesh);
  press(byId('new-section'), isDrawingSection);
  byId('new-section').textContent = isDrawingSection ? 'Drag on the map' : 'Draw a new section';
}

function connectButtons() {
  byId('play').onclick = byId('play-on-map').onclick = () => (lab.isPlaying ? pause() : play());
  byId('undo').onclick = undo;
  byId('clear-sizes').onclick = clearSizeStrokes;
  byId('rebuild').onclick = rebuildMesh;
  byId('stop-painting').onclick = () => (lab.tab === 'rocks' ? chooseRockMode('layers') : chooseTool(null));
  for (const button of document.querySelectorAll('[data-tool]')) {
    button.onclick = () => chooseTool(lab.tool === button.dataset.tool ? null : button.dataset.tool);
  }
  byId('views').append(
    ...Object.entries(VIEWS).map(([key, { name }]) =>
      element(
        'button',
        {
          'type': 'button',
          'data-view': key,
          'onclick': () => {
            lab.chosenView = key;
            redrawAll();
            updateButtons();
          },
        },
        name,
      ),
    ),
  );
  for (const [id, name] of [
    ['show-contours', 'showContours'],
    ['show-rivers', 'showRivers'],
    ['show-mesh', 'showMesh'],
  ]) {
    byId(id).onclick = () => {
      lab[name] = !lab[name];
      redrawMap();
      updateButtons();
    };
  }
}

// Writes all settings into the controls, after a new landscape or an opened file.
function updateAllControls() {
  updateLandscapePanel();
  updateClimatePanel();
  updateLandPanel();
  showBrushOptions();
  updateRocksPanel();
  updateButtons();
}

// ---- start --------------------------------------------------------------------------------------
function start() {
  connectTabs();
  connectButtons();
  connectMap();
  connectPlots();
  connectSection();
  connectLandscapePanel();
  connectLandPanel();
  connectRocksPanel();
  buildWindRose();
  updateAllControls();
  showTab('landscape');
  new ResizeObserver(redrawAll).observe(byId('stage'));
  tell('init');
  requestAnimationFrame(drawFrame);
}
start();
