// Small helpers for the page.
const byId = id => document.getElementById(id);
const isSmallScreen = matchMedia('(max-width:700px)').matches;
const isNarrow = matchMedia('(max-width:999px)'); // the panel is below the map, not beside it

const formatNumber = (v, digits = 0) =>
  v.toLocaleString('en', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const formatLength = v =>
  v >= 1000 ? formatNumber(v / 1e3, v % 1000 ? 1 : 0) + ' km' : formatNumber(v, v < 10 ? 1 : 0) + ' m';
const formatMeters = v => formatNumber(v) + ' m';
const withSign = text => (text.startsWith('-') || text.startsWith('0') ? text : '+' + text);
const twoDigits = v => +v.toPrecision(2);
const toRgb = color => `rgb(${color})`;

// The current value of a color variable of the style sheet, as rgb(...)
const colorProbe = document.body.appendChild(document.createElement('i'));
colorProbe.hidden = true;
function themeColor(name) {
  colorProbe.style.color = `var(${name})`;
  return getComputedStyle(colorProbe).color;
}

// element('button', { class: 'main', onclick: ... }, 'text' or child, ...)
function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) node[name] = value;
    else if (value === true) node.setAttribute(name, '');
    else if (value !== false && value !== undefined) node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

// ---- controls -----------------------------------------------------------------------------------
// A slider with its label and value. format(value) gives the text, onChange(value) is called on every move.
function slider({ id, label, min, max, step = 1, value, format, onChange }) {
  const text = element('span', {}, format(value));
  const input = element('input', { type: 'range', id, min, max, step, value });
  input.oninput = () => {
    text.textContent = format(+input.value);
    onChange(+input.value);
  };
  return element('div', {}, element('label', { for: id }, label + ' ', text), input);
}

// The same for values from very small to very large. The value is rounded to two digits.
function logSlider({ id, label, min, max, value, format, onChange }) {
  const valueAt = position => Math.min(max, Math.max(min, twoDigits(min * (max / min) ** (position / 1000))));
  const start = Math.round((1000 * Math.log(Math.max(min, value) / min)) / Math.log(max / min));
  return slider({
    id,
    label,
    min: 0,
    max: 1000,
    value: Math.min(1000, start),
    format: position => format(valueAt(position)),
    onChange: position => onChange(valueAt(position)),
  });
}

// Buttons of which one is chosen. choices: [[value, label or nodes], ...]
function choiceButtons({ choices, chosen, onChoose, label, className = 'row' }) {
  const buttons = choices.map(([value, content]) =>
    element(
      'button',
      {
        'type': 'button',
        'aria-pressed': String(value === chosen),
        'data-value': value,
        'onclick': () => onChoose(value),
      },
      ...[content].flat(),
    ),
  );
  return element('div', { 'class': className, 'role': 'group', 'aria-label': label }, ...buttons);
}

const swatch = color => element('i', { class: 'swatch', style: `background:${toRgb(color)}` });
const rockChoices = () => ROCKS.map((rock, k) => [k, [swatch(rock.color), rock.name]]);

function checkBox({ id, label, checked, onChange }) {
  const input = element('input', { type: 'checkbox', id });
  input.checked = checked;
  input.onchange = () => onChange(input.checked);
  return element('label', { class: 'check' }, input, ' ' + label);
}

const hint = text => element('p', { class: 'hint' }, text);

// ---- drawing ------------------------------------------------------------------------------------
// Prepares a canvas for sharp drawing in CSS pixels, and clears it.
function startDrawing(canvas) {
  const box = canvas.getBoundingClientRect(),
    ratio = Math.min(2, devicePixelRatio || 1);
  const width = Math.round(box.width * ratio),
    height = Math.round(box.height * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const g = canvas.getContext('2d');
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, box.width, box.height);
  g.font = '13px Figtree, sans-serif';
  g.fillStyle = themeColor('--ink');
  return { g, width: box.width, height: box.height };
}

// Line through points [x, y]
function tracePath(g, points) {
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
}

const pointerPosition = (event, node) => {
  const box = node.getBoundingClientRect();
  return [event.clientX - box.left, event.clientY - box.top];
};
