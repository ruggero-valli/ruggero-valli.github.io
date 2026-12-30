// The Land tab: uplift, erosion, open sides, and the brushes for height and uplift.

function connectLandPanel() {
  byId('open-sides').append(
    ...SIDES.map(([letter, name]) =>
      element(
        'button',
        { 'type': 'button', 'data-side': letter, 'onclick': () => toggleSide(letter) },
        name[0].toUpperCase() + name.slice(1),
      ),
    ),
  );
}

function updateLandPanel() {
  const { settings } = lab;
  byId('land-sliders').replaceChildren(
    slider({
      id: 'uplift-factor',
      label: 'Speed of uplift',
      min: 0,
      max: 3,
      step: 0.1,
      value: settings.upliftFactor,
      format: v => (v ? `${v.toFixed(1)} × as painted` : 'off'),
      onChange: v => changeSetting('upliftFactor', v),
    }),
    slider({
      id: 'erosion-factor',
      label: 'Speed of river erosion',
      min: 0.1,
      max: 4,
      step: 0.05,
      value: settings.erosionFactor,
      format: v => `${+v.toFixed(2)} × normal`,
      onChange: v => changeSetting('erosionFactor', v),
    }),
  );
}

const SIDES_HINT = 'Rivers can leave the map only through open sides.';

// The sides open to the sea. Old canyon files have only a gap in the west.
const sidesNow = () => (openSides === 'river' ? 'w' : openSides);

function toggleSide(letter) {
  if (!lab.current) return;
  const now = sidesNow(),
    next = now.includes(letter) ? now.replace(letter, '') : now + letter;
  byId('sides-hint').textContent = next
    ? SIDES_HINT
    : 'At least one side has to stay open, or water could never leave.';
  if (!next) return;
  prepareChange();
  setMap(mapWidth, mapDepth, next);
  describeMap();
  tell('sides', { map: mapArguments() });
}

// Shows size and open sides of the map in words, and on the buttons.
function describeMap() {
  const digits = mapWidth < 2e4 ? 1 : 0,
    names = SIDES.filter(([letter]) => sidesNow().includes(letter)).map(([, name]) => name);
  const last = names.pop(),
    list = names.length ? `${names.join(', ')} and ${last}` : last;
  byId('map-size').textContent =
    `${formatNumber(mapWidth / 1e3, digits)} × ${formatNumber(mapDepth / 1e3, digits)} km map, open to the sea in the ${list}.`;
  for (const button of byId('open-sides').children) {
    button.setAttribute('aria-pressed', sidesNow().includes(button.dataset.side));
  }
  byId('sides-hint').textContent = SIDES_HINT;
}
