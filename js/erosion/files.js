// Saving and opening. A landscape is saved as a normal .zip with two files: project.json says what is
// where, and data.bin holds the numbers. Real heights can be read from ESRI ASCII grids.

// ---- zip ----------------------------------------------------------------------------------------
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function checksum(bytes) {
  let crc = ~0;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

const throughStream = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

const LOCAL_HEADER = 0x04034b50,
  DIRECTORY_HEADER = 0x02014b50,
  END_OF_DIRECTORY = 0x06054b50;
const DEFLATED = 8,
  STORED = 0;

// files: [[name, bytes], ...]
async function zip(files) {
  const parts = [],
    directory = [];
  let position = 0;
  for (const [name, data] of files) {
    const nameBytes = new TextEncoder().encode(name);
    const packed = await throughStream(data, new CompressionStream('deflate-raw')),
      crc = checksum(data);
    const local = new DataView(new ArrayBuffer(30)),
      entry = new DataView(new ArrayBuffer(46));
    local.setUint32(0, LOCAL_HEADER, true);
    entry.setUint32(0, DIRECTORY_HEADER, true);
    for (const [header, at] of [
      [local, 4],
      [entry, 6],
    ]) {
      // the same fields, 2 bytes apart
      header.setUint16(at, 20, true); // version needed
      header.setUint16(at + 4, DEFLATED, true);
      header.setUint32(at + 10, crc, true);
      header.setUint32(at + 14, packed.length, true);
      header.setUint32(at + 18, data.length, true);
      header.setUint16(at + 22, nameBytes.length, true);
    }
    entry.setUint16(4, 20, true);
    entry.setUint32(42, position, true);
    parts.push(local.buffer, nameBytes, packed);
    directory.push(entry.buffer, nameBytes);
    position += 30 + nameBytes.length + packed.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, END_OF_DIRECTORY, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(
    12,
    directory.reduce((sum, part) => sum + part.byteLength, 0),
    true,
  );
  end.setUint32(16, position, true);
  return new Blob([...parts, ...directory, end.buffer], { type: 'application/zip' });
}

// Returns { name: bytes } for the wanted names.
async function unzip(buffer, wanted) {
  const view = new DataView(buffer),
    result = {};
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== END_OF_DIRECTORY) end--;
  if (end < 0) throw new Error('it is not a zip file.');
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    const method = view.getUint16(at + 10, true),
      size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true),
      extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true),
      local = view.getUint32(at + 42, true);
    const name = new TextDecoder()
      .decode(new Uint8Array(buffer, at + 46, nameLength))
      .split('/')
      .pop();
    if (wanted.includes(name)) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const packed = new Uint8Array(buffer, start, size);
      result[name] =
        method === STORED
          ? packed.slice()
          : await throughStream(packed, new DecompressionStream('deflate-raw'));
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return result;
}

// ---- projects -----------------------------------------------------------------------------------
// The files use short names. Left: name in the file, right: name in the program.
const STATE_NAMES = {
  h: 'height',
  b: 'bedrock',
  rise: 'uplifted',
  lev: 'waterLevel',
  A: 'discharge',
  Q: 'sedimentFlux',
  plain: 'lakeSlope',
  Prain: 'rainfall',
  Prun: 'runoff',
  main: 'mainReceiver',
  U: 'upliftRate',
  prock: 'bodyRock',
  pbot: 'bodyBottom',
  ptop: 'bodyTop',
  base: 'layerShift',
  lake: 'lakeKind',
};
const MESH_NAMES = { P: 'points', tri: 'triangles', own: 'areas' };
// [name in the program, lowest, highest]
const SETTING_NAMES = {
  T0: ['temperature', -40, 50],
  storms: ['stormShare', 0, 1],
  wind: ['windFrom', 0, 360],
  spread: ['windSpread', 0, 90],
  speed: ['windSpeed', 1, 60],
  evap: ['lakeEvaporation', 0, 10],
  upl: ['upliftFactor', 0, 10],
  K: ['erosionFactor', 0.01, 50],
  dt: ['timeStep', 10, 1e5],
};
const FILE_VERSION = 3;
const FILE_NOTE =
  'data.bin holds little-endian arrays; each entry is [type, byte offset, length]. ' +
  'P = x,y in m; h height, b top of solid rock, rise total uplift (m); U uplift (m per year); ' +
  'base how far the layers are bent up or down; stack = heights where layers meet, and the rocks from the bottom up; ' +
  'lev water level; lake 1 overflows, 2 has no outflow, 3 dry lake bed, 4 open to the sea; tri = triangles.';
const ARRAY_TYPES = { Float32Array, Int32Array, Uint32Array, Int8Array };
const TYPE_OF_FIELD = { main: 'Int32Array', prock: 'Int8Array', lake: 'Int8Array' }; // others: Float32Array

// states: the moments to save. shown: number of the one on screen.
async function packProject({ states, shown, meshes, scenarioKey, settings, sizes, section, map }) {
  const chunks = [],
    known = new Map(); // arrays that several moments share are stored once
  let length = 0;
  const store = array => {
    if (!known.has(array)) {
      known.set(array, [array.constructor.name, length, array.length]);
      const padding = -array.byteLength & 3;
      chunks.push(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), new Uint8Array(padding));
      length += array.byteLength + padding;
    }
    return known.get(array);
  };
  const storeAll = (names, source) =>
    Object.fromEntries(Object.entries(names).map(([short, name]) => [short, store(source[name])]));

  const project = {
    app: 'Erosion Lab',
    version: FILE_VERSION,
    note: FILE_NOTE,
    scenario: scenarioKey,
    map,
    sect: section,
    at: Math.max(0, shown),
    sizes: store(sizes),
    pars: Object.fromEntries(Object.entries(SETTING_NAMES).map(([short, [name]]) => [short, settings[name]])),
    meshes: [...new Set(states.map(state => state.mesh))].map(id => ({
      id,
      n: meshes[id].count,
      ...storeAll(MESH_NAMES, meshes[id]),
    })),
    snaps: states.map(state => ({
      time: state.time,
      mesh: state.mesh,
      stack: { z: state.layers.tops, rock: state.layers.rocks },
      ...storeAll(STATE_NAMES, state),
    })),
  };
  const data = new Uint8Array(length);
  let position = 0;
  for (const chunk of chunks) {
    data.set(chunk, position);
    position += chunk.length;
  }
  return zip([
    ['project.json', new TextEncoder().encode(JSON.stringify(project))],
    ['data.bin', data],
  ]);
}

const damaged = what => {
  throw new Error(`the landscape in it is damaged (${what}).`);
};

function readSettings(stored) {
  const fromFirstRainModel = stored.storms === undefined;
  if (fromFirstRainModel) {
    // choose the storm time that gives the same rain on flat land
    const share = (+stored.P0 || 550) / flatLandRain(+stored.T0 || 0, 1);
    stored = { ...stored, storms: Math.min(0.15, Math.max(0.005, share)) };
  }
  const settings = {};
  for (const [short, [name, lowest, highest]] of Object.entries(SETTING_NAMES)) {
    const value = +(stored[short] ?? DEFAULT_SETTINGS[name]);
    if (!(value >= lowest && value <= highest)) damaged(short);
    settings[name] = value;
  }
  return { settings, fromFirstRainModel };
}

function readMap([width, depth, sides]) {
  if (!(width >= 4e3 && width <= 6e5 && depth >= 4e3 && depth <= 6e5)) damaged('map size');
  const isKnown =
    sides === 'all' || sides === 'river' || (typeof sides === 'string' && /^[wens]{1,4}$/.test(sides));
  return [width, depth, isKnown ? sides : 'we'];
}

function readLayers(stored, scenarioKey) {
  if (!stored) return scenarioKey === 'plateau' ? oldPlateauLayers() : SCENARIOS[scenarioKey].layers;
  const { z: tops, rock: rocks } = stored;
  const isGood =
    Array.isArray(tops) &&
    Array.isArray(rocks) &&
    rocks.length === tops.length + 1 &&
    tops.length <= MOST_LAYERS && // see map-view.js
    tops.every((z, k) => Number.isFinite(z) && (!k || z > tops[k - 1])) &&
    rocks.every(rock => [0, 1, 2, 3].includes(rock));
  if (!isGood) damaged('layers');
  return { tops, rocks };
}

async function openProject(buffer) {
  const files = await unzip(buffer, ['project.json', 'data.bin']),
    data = files['data.bin'];
  if (!files['project.json'] || !data) throw new Error('it is not a saved landscape.');
  const project = JSON.parse(new TextDecoder().decode(files['project.json']));
  // 'Landscape lab' is the former name, still found in older files
  if (!['Erosion Lab', 'Landscape lab'].includes(project.app)) damaged('unknown program');
  if (project.version > FILE_VERSION) throw new Error('it was saved by a newer version.');
  if (!Object.hasOwn(SCENARIOS, project.scenario)) damaged('landscape type');

  const known = new Map();
  const read = (entry, length, type) => {
    if (!Array.isArray(entry) || !ARRAY_TYPES[entry[0]]) damaged('array');
    if ((type && entry[0] !== type) || (length !== undefined && entry[2] !== length)) damaged('array');
    const key = entry.join();
    if (!known.has(key)) {
      const ArrayType = ARRAY_TYPES[entry[0]],
        end = entry[1] + entry[2] * ArrayType.BYTES_PER_ELEMENT;
      if (!(entry[1] >= 0) || end > data.byteLength) damaged('size');
      known.set(key, new ArrayType(data.buffer.slice(data.byteOffset + entry[1], data.byteOffset + end)));
    }
    return known.get(key);
  };

  const oldLayerShift = {}; // files of the first version kept it with the mesh
  const meshes = project.meshes.map(stored => {
    const count = +stored.n,
      mesh = {
        id: +stored.id,
        count,
        points: read(stored.P, 2 * count, 'Float32Array'),
        triangles: read(stored.tri, undefined, 'Uint32Array'),
        areas: read(stored.own, count),
      };
    if (stored.base) oldLayerShift[mesh.id] = read(stored.base, count);
    if (mesh.triangles.length % 3 || mesh.triangles.some(i => i >= count)) damaged('mesh');
    return mesh;
  });

  const states = project.snaps.map(stored => {
    const mesh = meshes.find(m => m.id === stored.mesh) || damaged('mesh');
    const state = { time: +stored.time, mesh: mesh.id, layers: readLayers(stored.stack, project.scenario) };
    for (const [short, name] of Object.entries(STATE_NAMES)) {
      if (stored[short])
        state[name] = read(stored[short], mesh.count, TYPE_OF_FIELD[short] || 'Float32Array');
    }
    // fields that older versions did not have
    if (!state.layerShift) state.layerShift = oldLayerShift[mesh.id];
    if (!state.bodyTop) state.bodyTop = new Float32Array(mesh.count).fill(FAR);
    if (!state.lakeKind && state.waterLevel && state.height) state.lakeKind = allOverflowing(state);
    for (const name of Object.values(STATE_NAMES)) if (!state[name]) damaged(name);
    if (state.mainReceiver.some(i => i < 0 || i >= mesh.count) || state.bodyRock.some(r => r < -1 || r > 3))
      damaged('values');
    return state;
  });
  if (!states.length) damaged('empty');

  const ends = Array.isArray(project.sect) ? project.sect.flat() : [];
  return {
    ...readSettings(project.pars),
    scenarioKey: project.scenario,
    map: readMap(project.map),
    meshes,
    states,
    shown: project.at | 0,
    sizes: read(project.sizes, undefined, 'Float32Array'),
    section: ends.length === 4 && ends.every(Number.isFinite) ? project.sect : null,
  };
}

// ---- grids of heights ---------------------------------------------------------------------------
// Writes the heights on a square grid, in the format that map programs read.
function heightsAsText(state, mesh, finder) {
  const longSide = Math.max(mapWidth, mapDepth),
    cellOfMesh = Math.sqrt((mapWidth * mapDepth) / mesh.count);
  const cell = longSide / Math.min(1000, Math.max(200, Math.ceil(longSide / cellOfMesh)));
  const columns = Math.round(mapWidth / cell),
    rows = Math.round(mapDepth / cell);
  const lines = [
    `ncols ${columns}\nnrows ${rows}\nxllcorner 0\nyllcorner 0\ncellsize ${cell}\nNODATA_value -9999\n`,
  ];
  for (let j = 0; j < rows; j++) {
    const row = [];
    for (let i = 0; i < columns; i++) {
      finder.find((i + 0.5) * cell, (rows - j - 0.5) * cell);
      row.push(finder.valueOf(state.height).toFixed(1));
    }
    lines.push(row.join(' ') + '\n');
  }
  return new Blob(lines, { type: 'text/plain' });
}

// Reads such a grid. Returns { columns, rows, heights, width, depth, lowest, highest }.
function readHeights(text) {
  const header = {};
  let at = 0;
  for (;;) {
    const end = text.indexOf('\n', at),
      line = /^\s*([a-z_]+)\s+(\S+)/i.exec(text.slice(at, end < 0 ? undefined : end));
    if (!line || end < 0) break;
    header[line[1].toLowerCase()] = +line[2];
    at = end + 1;
  }
  const { ncols: columns, nrows: rows } = header,
    missing = header.nodata_value ?? -9999;
  let cellX = header.cellsize ?? header.dx,
    cellY = header.cellsize ?? header.dy;
  if (!(columns > 1 && rows > 1 && cellX > 0 && cellY > 0)) {
    throw new Error('it needs ncols, nrows and cellsize lines, like an ESRI ASCII grid.');
  }
  if (columns * rows > 3e7) throw new Error('the grid is too large. Use at most 30 million heights.');
  if (cellX < 0.1) {
    // the grid is in degrees
    const latitude = (header.yllcorner ?? header.yllcenter ?? 0) + (rows * cellY) / 2;
    cellY *= 111320;
    cellX *= 111320 * Math.cos((latitude * Math.PI) / 180);
  }
  const width = columns * cellX,
    depth = rows * cellY;
  if (Math.min(width, depth) < 5e3 || Math.max(width, depth) > 5e5) {
    throw new Error(
      `it covers ${(width / 1e3).toFixed(1)} × ${(depth / 1e3).toFixed(1)} km. The map must be 5 to 500 km per side.`,
    );
  }

  const values = text.slice(at).trim().split(/\s+/);
  if (values.length < columns * rows)
    throw new Error(`it has ${values.length} heights instead of ${columns * rows}.`);
  const heights = new Float32Array(columns * rows);
  let lowest = Infinity,
    highest = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    const z = +values[i];
    if (!Number.isFinite(z)) throw new Error('it contains something that is not a number.');
    heights[i] = z;
    if (z === missing) continue;
    lowest = Math.min(lowest, z);
    highest = Math.max(highest, z);
  }
  if (!(highest >= lowest)) throw new Error('it has no heights.');
  const seaFloor = Math.min(0, lowest); // gaps are usually sea
  for (let i = 0; i < heights.length; i++) if (heights[i] === missing) heights[i] = seaFloor;
  return { columns, rows, heights, width, depth, lowest, highest };
}
