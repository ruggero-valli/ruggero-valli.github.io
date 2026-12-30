// Builds the triangle mesh: random points, as dense as the wanted cell size, evened out in a few
// rounds (Lloyd's method), then joined into triangles. Random points keep rivers from following grid lines.

const MOST_POINTS = 3.2e6;

// Random numbers from 0 to 1 that are the same for the same seed.
const randomNumbers = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// Limits how fast cells grow: by at most 12% of the distance. Two sweeps in each direction.
function limitGrowth(sizes) {
  const straight = 0.12 * paintCell,
    diagonal = straight * Math.SQRT2;
  const result = Float32Array.from(sizes);
  const at = (x, y) =>
    x < 0 || y < 0 || x >= paintColumns || y >= paintRows ? 1e9 : result[y * paintColumns + x];
  for (let round = 0; round < 2; round++) {
    for (let y = 0; y < paintRows; y++) {
      for (let x = 0; x < paintColumns; x++) {
        result[y * paintColumns + x] = Math.min(
          at(x, y),
          at(x - 1, y) + straight,
          at(x, y - 1) + straight,
          at(x - 1, y - 1) + diagonal,
          at(x + 1, y - 1) + diagonal,
        );
      }
    }
    for (let y = paintRows - 1; y >= 0; y--) {
      for (let x = paintColumns - 1; x >= 0; x--) {
        result[y * paintColumns + x] = Math.min(
          at(x, y),
          at(x + 1, y) + straight,
          at(x, y + 1) + straight,
          at(x + 1, y + 1) + diagonal,
          at(x - 1, y + 1) + diagonal,
        );
      }
    }
  }
  return result;
}

// Returns a function (x, y) that gives the wanted cell size anywhere on the map.
function sizeFunction(sizes) {
  const limited = limitGrowth(sizes);
  return (x, y) => {
    x = Math.min(paintColumns - 1.001, Math.max(0, x / paintCell - 0.5));
    y = Math.min(paintRows - 1.001, Math.max(0, y / paintCell - 0.5));
    const i = x | 0,
      j = y | 0,
      u = x - i,
      v = y - j,
      k = j * paintColumns + i;
    return (
      (1 - v) * ((1 - u) * limited[k] + u * limited[k + 1]) +
      v * ((1 - u) * limited[k + paintColumns] + u * limited[k + paintColumns + 1])
    );
  };
}

// Points along one side of the map, spaced by the cell size there. place(t) gives [x, y].
function addSide(points, place, length, sizeAt) {
  const pieces = 4000,
    cells = [0]; // cells[i]: number of cells up to piece i
  for (let i = 0; i < pieces; i++) {
    cells.push(cells[i] + length / pieces / sizeAt(...place(((i + 0.5) * length) / pieces)));
  }
  const count = Math.round(cells[pieces]);
  let j = 0;
  for (let i = 0; i < count; i++) {
    const wanted = (i * cells[pieces]) / count;
    while (cells[j + 1] < wanted) j++;
    points.push(...place(((j + (wanted - cells[j]) / (cells[j + 1] - cells[j])) * length) / pieces));
  }
}

function scatterPoints(sizeAt, random) {
  const points = [];
  addSide(points, t => [t, 0], mapWidth, sizeAt);
  addSide(points, t => [mapWidth, t], mapDepth, sizeAt);
  addSide(points, t => [mapWidth - t, mapDepth], mapWidth, sizeAt);
  addSide(points, t => [0, mapDepth - t], mapDepth, sizeAt);
  const onSides = points.length / 2,
    step = paintCell / 2;
  for (let y = 0; y < mapDepth; y += step) {
    for (let x = 0; x < mapWidth; x += step) {
      const size = sizeAt(x + step / 2, y + step / 2);
      let count = Math.floor((step * step) / size / size + random());
      while (count-- > 0) {
        const a = x + random() * step,
          b = y + random() * step,
          margin = 0.4 * size;
        if (a > margin && b > margin && a < mapWidth - margin && b < mapDepth - margin) points.push(a, b);
      }
    }
  }
  return { points: Float64Array.from(points), onSides };
}

// Joins the points into triangles and moves each point toward the middle of its surroundings, which
// evens out the cells. Returns the triangles of the last round.
function evenOut(points, onSides, sizeAt, reportProgress) {
  const count = points.length / 2,
    rounds = count > 4e5 ? 5 : 9;
  let triangles, corners;
  for (let round = 0; round <= rounds; round++) {
    const raw = new Delaunator(points).triangles;
    const weight = new Float64Array(count),
      sumX = new Float64Array(count),
      sumY = new Float64Array(count);
    triangles = new Int32Array(raw.length);
    corners = 0;
    if (count > 2e5) {
      reportProgress(
        `Building the mesh: ${count.toLocaleString('en')} points, round ${round + 1} of ${rounds + 1}`,
      );
    }
    for (let t = 0; t < raw.length; t += 3) {
      const a = raw[t],
        b = raw[t + 1],
        c = raw[t + 2];
      const ax = points[2 * a],
        ay = points[2 * a + 1],
        bx = points[2 * b],
        by = points[2 * b + 1];
      const cx = points[2 * c],
        cy = points[2 * c + 1];
      const area = 0.5 * Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
      const x = (ax + bx + cx) / 3,
        y = (ay + by + cy) / 3,
        size = sizeAt(x, y);
      if (area < 1e-6 * size * size) continue; // three points on one side of the map
      triangles[corners++] = a;
      triangles[corners++] = b;
      triangles[corners++] = c;
      const w = area / size ** 4;
      for (const i of [a, b, c]) {
        weight[i] += w;
        sumX[i] += w * x;
        sumY[i] += w * y;
      }
    }
    if (round === rounds) break;
    for (let i = onSides; i < count; i++) {
      if (!weight[i]) continue;
      points[2 * i] = sumX[i] / weight[i];
      points[2 * i + 1] = sumY[i] / weight[i];
    }
  }
  return triangles.slice(0, corners);
}

// Numbers the points so that neighbours lie close together in memory, which makes the core faster.
function sortByPlace(points, triangles) {
  const count = points.length / 2,
    key = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    // interleave the bits of x and y (Morton order)
    const x = ((points[2 * i] / mapWidth) * 2047) | 0,
      y = ((points[2 * i + 1] / mapWidth) * 2047) | 0;
    let k = 0,
      m = 1;
    for (let bit = 0; bit < 11; bit++) {
      k += ((x >> bit) & 1) * m + ((y >> bit) & 1) * 2 * m;
      m *= 4;
    }
    key[i] = k;
  }
  const order = Uint32Array.from({ length: count }, (_, i) => i).sort((a, b) => key[a] - key[b]);
  const newNumber = new Int32Array(count),
    sorted = new Float64Array(2 * count);
  order.forEach((old, i) => {
    newNumber[old] = i;
    sorted[2 * i] = points[2 * old];
    sorted[2 * i + 1] = points[2 * old + 1];
  });
  return { points: sorted, triangles: triangles.map(i => newNumber[i]) };
}

function buildMesh(sizes, seed, reportProgress) {
  const sizeAt = sizeFunction(sizes);
  const { points, onSides } = scatterPoints(sizeAt, randomNumbers(seed));
  if (points.length / 2 > MOST_POINTS) throw new Error('This mesh has too many points for a browser.');
  return sortByPlace(points, evenOut(points, onSides, sizeAt, reportProgress));
}
