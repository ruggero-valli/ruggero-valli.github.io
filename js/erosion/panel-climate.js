// The Climate tab, with a wind rose to set the direction that storms come from.

const DIRECTION_NAMES = [
  'north',
  'north-northeast',
  'northeast',
  'east-northeast',
  'east',
  'east-southeast',
  'southeast',
  'south-southeast',
  'south',
  'south-southwest',
  'southwest',
  'west-southwest',
  'west',
  'west-northwest',
  'northwest',
  'north-northwest',
];
const directionName = degrees => DIRECTION_NAMES[Math.round(degrees / 22.5) % 16];

// ---- wind rose ----------------------------------------------------------------------------------
const ROSE = { size: 200, rim: 74, letters: 93, step: 5 };

// Point on the rose: direction in degrees from north, distance from the middle
function onRose(degrees, radius) {
  const angle = (degrees * Math.PI) / 180;
  return [ROSE.size / 2 + radius * Math.sin(angle), ROSE.size / 2 - radius * Math.cos(angle)];
}
const roseLine = (degrees, from, to) => `M${onRose(degrees, from)}L${onRose(degrees, to)}`;

function buildWindRose() {
  const ticks = Array.from({ length: 36 }, (_, k) =>
    roseLine(k * 10, ROSE.rim - (k % 9 ? 5 : 10), ROSE.rim),
  ).join('');
  const letters = [...'NESW']
    .map((letter, k) => {
      const [x, y] = onRose(k * 90, ROSE.letters);
      return `<text x="${x}" y="${y}">${letter}</text>`;
    })
    .join('');
  const rose = byId('wind-rose');
  rose.innerHTML = `<svg viewBox="0 0 ${ROSE.size} ${ROSE.size}" aria-hidden="true">
    <circle class="rose-rim" cx="100" cy="100" r="${ROSE.rim}"/><path class="rose-ticks" d="${ticks}"/>${letters}
    <path class="rose-spread"/><path class="rose-arrow"/><path class="rose-head"/><circle class="rose-grip" r="9"/></svg>`;

  const turnTo = degrees => {
    const direction = (Math.round(degrees / ROSE.step) * ROSE.step + 360) % 360;
    if (direction === lab.settings.windFrom) return;
    changeSetting('windFrom', direction);
    updateWindRose();
  };
  let isDragging = false;
  const follow = event => {
    const [x, y] = pointerPosition(event, rose),
      { width, height } = rose.getBoundingClientRect();
    turnTo((Math.atan2(x - width / 2, height / 2 - y) * 180) / Math.PI);
  };
  rose.onpointerdown = event => {
    isDragging = true;
    rose.setPointerCapture(event.pointerId);
    follow(event);
  };
  rose.onpointermove = event => {
    if (isDragging) follow(event);
  };
  rose.onpointerup = rose.onpointercancel = () => {
    isDragging = false;
  };
  rose.onkeydown = event => {
    const turn = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[event.key];
    if (!turn) return;
    event.preventDefault();
    turnTo(lab.settings.windFrom + turn);
  };
}

function updateWindRose() {
  const { windFrom, windSpread } = lab.settings,
    rose = byId('wind-rose'),
    part = name => rose.querySelector('.rose-' + name);
  // The shaded part shows where about two thirds of all storms come from.
  const from = onRose(windFrom - windSpread, ROSE.rim),
    to = onRose(windFrom + windSpread, ROSE.rim);
  part('spread').setAttribute('d', `M100,100L${from}A${ROSE.rim},${ROSE.rim} 0 0 1 ${to}Z`);
  part('arrow').setAttribute('d', roseLine(windFrom, ROSE.rim, 18));
  const [tip, left, right] = [onRose(windFrom, 6), onRose(windFrom - 20, 26), onRose(windFrom + 20, 26)];
  part('head').setAttribute('d', `M${tip}L${left}L${right}Z`);
  const [gripX, gripY] = onRose(windFrom, ROSE.rim);
  part('grip').setAttribute('cx', gripX);
  part('grip').setAttribute('cy', gripY);
  rose.setAttribute('aria-valuenow', windFrom);
  rose.setAttribute('aria-valuetext', `from the ${directionName(windFrom)}`);
  byId('wind-text').textContent = directionName(windFrom);
}

// ---- the tab ------------------------------------------------------------------------------------
function updateClimatePanel() {
  const { settings } = lab;
  byId('air-sliders').replaceChildren(
    slider({
      id: 'temperature',
      label: 'Temperature at sea level',
      min: -5,
      max: 30,
      value: settings.temperature,
      format: v => v + ' °C',
      onChange: v => {
        changeSetting('temperature', v);
        showFlatRain();
      },
    }),
  );
  byId('storm-sliders').replaceChildren(
    slider({
      id: 'wind-spread',
      label: 'Direction varies by about',
      min: 0,
      max: 60,
      step: 5,
      value: settings.windSpread,
      format: v => (v ? `±${v}°` : 'nothing'),
      onChange: v => {
        changeSetting('windSpread', v);
        updateWindRose();
      },
    }),
    slider({
      id: 'wind-speed',
      label: 'Wind speed',
      min: 4,
      max: 25,
      value: settings.windSpeed,
      format: v => v + ' m per second',
      onChange: v => changeSetting('windSpeed', v),
    }),
    slider({
      id: 'storm-share',
      label: 'Share of the time with rain',
      min: 0.5,
      max: 15,
      step: 0.5,
      value: settings.stormShare * 100,
      format: v => v.toFixed(1) + '%',
      onChange: v => {
        changeSetting('stormShare', v / 100);
        showFlatRain();
      },
    }),
  );
  byId('lake-sliders').replaceChildren(
    slider({
      id: 'lake-evaporation',
      label: 'Evaporation from lakes',
      min: 0,
      max: 3,
      step: 0.1,
      value: settings.lakeEvaporation,
      format: v => (v ? v.toFixed(1) + ' ×' : 'off, lakes overflow'),
      onChange: v => changeSetting('lakeEvaporation', v),
    }),
  );
  updateWindRose();
  showFlatRain();
}

function showFlatRain() {
  const rain = formatNumber(Math.round(flatRain() / 10) * 10);
  byId('flat-rain').innerHTML = `Flat land by the sea gets about <b>${rain} mm</b> of rain per year.`;
}
