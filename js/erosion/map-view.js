// Draws the map on the graphics card: colors, shading, contour lines and rivers.

// How the land is colored
const COLOR_BY_ROCK = 0,
  COLOR_BY_VALUE = 1,
  COLOR_GIVEN = 2,
  COLOR_CELL_SIZE = 3;
const MOST_LAYERS = 80; // that the shader below can draw

const SHADER_START = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

const LAND_VERTEX_SHADER = `
in vec2 position;
in vec4 heights;     // ground, bedrock, uplifted, water level
in vec4 details;     // layer shift, value to show, rock of the painted body, its bottom
in vec4 gradient;    // slope in x and y, top of the painted body, unused
in vec4 givenColor;
in vec2 lakeColors;  // closed lake, salt flat
uniform vec4 camera; // center x, y and scale x, y
out vec4 vHeights;
out vec2 vSlope;
out vec2 vLake;
out vec4 vColor;
out float vShift, vValue;
flat out vec3 vBody; // rock, bottom, top
void main() {
  vHeights = heights;
  vSlope = gradient.xy;
  vLake = lakeColors;
  vColor = givenColor;
  vShift = details.x;
  vValue = details.y;
  vBody = vec3(details.zw, gradient.z);
  gl_Position = vec4((position - camera.xy) * camera.zw, 0, 1);
}`;

const LAND_FRAGMENT_SHADER = `
in vec4 vHeights;
in vec2 vSlope;
in vec2 vLake;
in vec4 vColor;
in float vShift, vValue;
flat in vec3 vBody;
out vec4 result;
uniform int mode, boundaries;
uniform float layerTops[${MOST_LAYERS}];
uniform int layerRocks[${MOST_LAYERS + 1}];
uniform vec3 rockColors[4];
uniform vec3 sediment, water, closedLake, salt;
uniform vec3 ramp[7];
uniform vec2 range;
uniform float contourStep, exaggeration, contourStrength;

vec3 rockColor(float bedrock, float uplifted) {
  float inRock = bedrock - uplifted;
  if (vBody.x > -.5 && inRock > vBody.y - .01 && inRock <= vBody.z) return rockColors[int(vBody.x + .5)];
  float z = inRock - vShift - .001;
  int layer = 0;
  for (int k = 0; k < boundaries; k++) if (layerTops[k] < z) layer = k + 1;
  return rockColors[layerRocks[layer]];
}

void main() {
  float ground = vHeights.x, bedrock = vHeights.y, uplifted = vHeights.z, waterLevel = vHeights.w;
  vec3 color;
  if (mode == ${COLOR_BY_ROCK}) {
    color = ground - bedrock > 2. ? sediment : rockColor(bedrock, uplifted);
    color = mix(.78 * color + .2, salt, vLake.y * .85);
  } else if (mode == ${COLOR_GIVEN}) {
    color = vColor.rgb;
  } else {
    float t = clamp((vValue - range.x) / (range.y - range.x), 0., 1.) * 6.;
    int k = int(min(t, 5.));
    color = mix(ramp[k], ramp[k + 1], t - float(k));
  }

  float depth = waterLevel - ground;
  bool isWater = depth > 1.;
  if (isWater && mode != ${COLOR_CELL_SIZE}) {
    vec3 shallow = vLake.x > .5 ? closedLake : water;
    color = mix(shallow, shallow * .55, clamp(depth / 400., 0., 1.));
  } else {                                  // light from the northwest, and a little from the northeast
    vec3 normal = normalize(vec3(-vSlope * exaggeration, 1.));
    float light = .72 * max(0., dot(normal, normalize(vec3(-.6, .6, .72)))) +
                  .28 * max(0., dot(normal, normalize(vec3(.35, .8, .9))));
    color *= .34 + .92 * light;
  }

  if (contourStrength > 0. && !isWater && abs(ground) > contourStep * .5) {
    float f = ground / contourStep, pixel = fwidth(f);
    float toLine = abs(fract(f - .5) - .5) / pixel;
    float toThickLine = abs(fract(f / 5. - .5) - .5) / (pixel / 5.);
    float thin = (1. - smoothstep(.35, 1.1, toLine)) * .5 * (1. - smoothstep(.12, .4, pixel));
    float thick = (1. - smoothstep(.8, 1.7, toThickLine)) * .85 * (1. - smoothstep(.7, 2., pixel));
    color = mix(color, vec3(.19, .11, .05), max(thin, thick));
  }
  result = vec4(color, 1.);
}`;

// Each river piece is a rectangle, wider where more water flows.
const RIVER_VERTEX_SHADER = `
in vec2 corner;      // along 0 to 1, across -1 to 1
in vec4 ends;
in float discharge;
uniform vec4 camera;
uniform vec2 halfSize;
uniform float smallest;
void main() {
  vec2 a = (ends.xy - camera.xy) * camera.zw, b = (ends.zw - camera.xy) * camera.zw;
  vec2 along = (b - a) * halfSize;
  along /= max(length(along), 1e-6);
  bool isShown = discharge >= smallest;
  float width = isShown ? clamp(1.1 + 1.25 * log(discharge / smallest) / 2.3, 1.1, 5.) : 0.;
  vec2 offset = vec2(-along.y, along.x) * corner.y * width * .5 + along * (corner.x * 2. - 1.) * width * .4;
  gl_Position = vec4(mix(a, b, corner.x) + offset / halfSize, 0, isShown ? 1. : 0.);
}`;
const RIVER_FRAGMENT_SHADER = `
out vec4 result;
uniform vec3 color;
void main() { result = vec4(color, 1.); }`;

const EDGE_VERTEX_SHADER = `
in vec2 position;
uniform vec4 camera;
void main() { gl_Position = vec4((position - camera.xy) * camera.zw, 0, 1); }`;
const EDGE_FRAGMENT_SHADER = `
out vec4 result;
void main() { result = vec4(.05, .1, .13, .45); }`;

class MapView {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true }));
    if (!gl) throw new Error('This browser has no WebGL 2, which the map needs.');
    this.landProgram = this.compile(LAND_VERTEX_SHADER, LAND_FRAGMENT_SHADER);
    this.riverProgram = this.compile(RIVER_VERTEX_SHADER, RIVER_FRAGMENT_SHADER);
    this.edgeProgram = this.compile(EDGE_VERTEX_SHADER, EDGE_FRAGMENT_SHADER);
    this.buffers = {};
    for (const name of [
      'position',
      'heights',
      'details',
      'gradient',
      'givenColor',
      'lakeColors',
      'triangles',
      'edges',
      'ends',
      'discharge',
      'corner',
    ])
      this.buffers[name] = gl.createBuffer();
    this.upload('corner', new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]));
    // center of the view (m), and pixels per meter
    this.centerX = mapWidth / 2;
    this.centerY = mapDepth / 2;
    this.scale = 1;
    this.meshId = -1;
    this.cornerCount = 0;
    this.riverCount = 0;
  }

  compile(vertexSource, fragmentSource) {
    const { gl } = this,
      program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertexSource],
      [gl.FRAGMENT_SHADER, fragmentSource],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, SHADER_START + source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    const uniforms = {},
      attributes = {};
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(program, i);
      uniforms[name.replace('[0]', '')] = gl.getUniformLocation(program, name);
    }
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES); i++) {
      const { name } = gl.getActiveAttrib(program, i);
      attributes[name] = gl.getAttribLocation(program, name);
    }
    return { program, uniforms, attributes };
  }

  // ---- view: size, moving, zooming
  updateSize() {
    const box = this.canvas.getBoundingClientRect(),
      ratio = Math.min(2, devicePixelRatio || 1);
    const width = Math.round(box.width * ratio),
      height = Math.round(box.height * ratio);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.width = box.width;
    this.height = box.height;
    this.pixelRatio = ratio;
    this.wholeMapScale = Math.min(this.width / mapWidth, this.height / mapDepth);
  }

  // Shows the map from x0 to x1. With fillWidth the view is filled, even if the top is cut off.
  showRange(x0 = 0, x1 = mapWidth, fillWidth = false) {
    this.updateSize();
    this.centerX = (x0 + x1) / 2;
    this.centerY = mapDepth / 2;
    const widthScale = this.width / (x1 - x0);
    this.scale = fillWidth ? widthScale : Math.min(widthScale, this.height / mapDepth);
  }

  keepOnMap() {
    this.scale = Math.min(this.wholeMapScale * 150, Math.max(this.wholeMapScale, this.scale));
    const halfWidth = this.width / 2 / this.scale,
      halfDepth = this.height / 2 / this.scale;
    const within = (center, half, size) =>
      half * 2 >= size ? size / 2 : Math.min(size - half, Math.max(half, center));
    this.centerX = within(this.centerX, halfWidth, mapWidth);
    this.centerY = within(this.centerY, halfDepth, mapDepth);
  }

  toMap(x, y) {
    return [
      this.centerX + (x - this.width / 2) / this.scale,
      this.centerY - (y - this.height / 2) / this.scale,
    ];
  }

  toScreen(x, y) {
    return [
      (x - this.centerX) * this.scale + this.width / 2,
      (this.centerY - y) * this.scale + this.height / 2,
    ];
  }

  moveBy(dx, dy) {
    this.centerX -= dx / this.scale;
    this.centerY += dy / this.scale;
  }

  // Zooms so that the place at (x, y) on the screen stays where it is.
  zoom(factor, x = this.width / 2, y = this.height / 2) {
    const [beforeX, beforeY] = this.toMap(x, y);
    this.scale *= factor;
    this.keepOnMap();
    const [afterX, afterY] = this.toMap(x, y);
    this.centerX += beforeX - afterX;
    this.centerY += beforeY - afterY;
    this.keepOnMap();
  }

  // ---- data
  upload(name, data, isIndex) {
    const { gl } = this,
      target = isIndex ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
    gl.bindBuffer(target, this.buffers[name]);
    gl.bufferData(target, data, gl.DYNAMIC_DRAW);
  }

  // Loads a state of the land. values: one number per point to show as color. colors: 4 numbers per
  // point (COLOR_GIVEN).
  setData(mesh, state, values, colors) {
    if (this.meshId !== mesh.id) {
      this.meshId = mesh.id;
      this.triangles = mesh.triangles;
      this.cornerCount = mesh.triangles.length;
      this.hasEdges = false;
      this.upload('position', mesh.points);
      this.upload('triangles', mesh.triangles, true);
    }
    const n = mesh.count,
      gradient = slopesAtPoints(mesh, state.height);
    const heights = new Float32Array(4 * n),
      details = new Float32Array(4 * n);
    for (let i = 0; i < n; i++) {
      gradient[4 * i + 2] = state.bodyTop[i];
      heights[4 * i] = state.height[i];
      heights[4 * i + 1] = state.bedrock[i];
      heights[4 * i + 2] = state.uplifted[i];
      heights[4 * i + 3] = state.waterLevel[i];
      details[4 * i] = state.layerShift[i];
      details[4 * i + 1] = values ? values[i] : 0;
      details[4 * i + 2] = state.bodyRock[i];
      details[4 * i + 3] = state.bodyBottom[i];
    }
    this.upload('gradient', gradient);
    this.upload('heights', heights);
    this.upload('details', details);
    this.upload('lakeColors', lakeColorsOf(mesh, state));
    if (colors) this.upload('givenColor', colors);
    this.setRivers(mesh, state);
  }

  setRivers({ points, count }, state) {
    const ends = [],
      discharge = [],
      isWet = i => waterDepth(state, i) > 1;
    for (let i = 0; i < count; i++) {
      const next = state.mainReceiver[i];
      if (next === i || state.discharge[i] < mapWidth * mapDepth * 1e-4) continue;
      if (isWet(i) && (isWet(next) || state.mainReceiver[next] === next)) continue; // under water
      ends.push(points[2 * i], points[2 * i + 1], points[2 * next], points[2 * next + 1]);
      discharge.push(state.discharge[i]);
    }
    this.riverCount = discharge.length;
    this.upload('ends', new Float32Array(ends));
    this.upload('discharge', new Float32Array(discharge));
  }

  // ---- drawing
  start({ program }) {
    const { gl } = this;
    for (let i = 0; i < 6; i++) {
      gl.disableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 0);
    }
    gl.useProgram(program);
  }

  // Connects an attribute of the shader with the buffer of the same name.
  connect({ attributes }, name, numbers, perInstance = false) {
    const { gl } = this,
      location = attributes[name];
    if (location === undefined) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[name]);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, numbers, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(location, perInstance ? 1 : 0);
  }

  // look: { mode, layers, ramp, range, contourStep, contours, rivers, mesh, background }
  draw(look) {
    const { gl } = this;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(...look.background, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.cornerCount) return;
    const camera = [
      this.centerX,
      this.centerY,
      (2 * this.scale) / this.width,
      (2 * this.scale) / this.height,
    ];
    this.drawLand(look, camera);
    if (look.mesh) this.drawEdges(camera);
    if (look.rivers && this.riverCount) this.drawRivers(camera);
  }

  drawLand(look, camera) {
    const { gl, landProgram } = this,
      { uniforms: u } = landProgram;
    this.start(landProgram);
    this.connect(landProgram, 'position', 2);
    this.connect(landProgram, 'heights', 4);
    this.connect(landProgram, 'details', 4);
    this.connect(landProgram, 'gradient', 4);
    this.connect(landProgram, 'lakeColors', 2);
    if (look.mode === COLOR_GIVEN) this.connect(landProgram, 'givenColor', 4);

    const { tops, rocks } = look.layers,
      color = rgb => rgb.map(v => v / 255),
      grey = Array(7).fill([200, 200, 200]);
    gl.uniform4fv(u.camera, camera);
    gl.uniform1i(u.mode, look.mode);
    gl.uniform1i(u.boundaries, tops.length);
    gl.uniform1fv(
      u.layerTops,
      Float32Array.from({ length: MOST_LAYERS }, (_, k) => tops[k] ?? 1e9),
    );
    gl.uniform1iv(
      u.layerRocks,
      Int32Array.from({ length: MOST_LAYERS + 1 }, (_, k) => rocks[k] ?? 0),
    );
    gl.uniform3fv(
      u.rockColors,
      ROCKS.flatMap(rock => color(rock.color)),
    );
    gl.uniform3fv(u.sediment, color(SEDIMENT_COLOR));
    gl.uniform3fv(u.water, color(WATER_COLOR));
    gl.uniform3fv(u.closedLake, color(CLOSED_LAKE_COLOR));
    gl.uniform3fv(u.salt, color(SALT_COLOR));
    gl.uniform3fv(u.ramp, (look.ramp || grey).flatMap(color));
    gl.uniform2fv(u.range, look.range || [0, 1]);
    gl.uniform1f(u.contourStep, look.contourStep);
    gl.uniform1f(u.exaggeration, 1.5);
    gl.uniform1f(u.contourStrength, look.contours ? 1 : 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.triangles);
    gl.drawElements(gl.TRIANGLES, this.cornerCount, gl.UNSIGNED_INT, 0);
  }

  drawEdges(camera) {
    const { gl, edgeProgram, triangles } = this;
    if (!this.hasEdges) {
      const edges = new Uint32Array(triangles.length * 2);
      let k = 0;
      for (let t = 0; t < triangles.length; t += 3) {
        for (let c = 0; c < 3; c++) {
          edges[k++] = triangles[t + c];
          edges[k++] = triangles[t + ((c + 1) % 3)];
        }
      }
      this.upload('edges', edges, true);
      this.hasEdges = true;
    }
    this.start(edgeProgram);
    this.connect(edgeProgram, 'position', 2);
    gl.uniform4fv(edgeProgram.uniforms.camera, camera);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.edges);
    gl.drawElements(gl.LINES, this.cornerCount * 2, gl.UNSIGNED_INT, 0);
    gl.disable(gl.BLEND);
  }

  drawRivers(camera) {
    const { gl, riverProgram } = this,
      { uniforms: u } = riverProgram;
    this.start(riverProgram);
    this.connect(riverProgram, 'corner', 2);
    this.connect(riverProgram, 'ends', 4, true);
    this.connect(riverProgram, 'discharge', 1, true);
    gl.uniform4fv(u.camera, camera);
    gl.uniform2f(u.halfSize, this.width / 2, this.height / 2);
    // Closer views show smaller rivers.
    gl.uniform1f(u.smallest, Math.max(mapWidth * mapDepth * 1e-4, 6e7 * (0.004 / this.scale) ** 1.3));
    gl.uniform3f(u.color, 0.04, 0.24, 0.6);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.riverCount);
  }
}

// Slope at every point: the mean of the triangles around it. 4 numbers per point, the first two are
// the slope to the east and to the north.
function slopesAtPoints({ points: p, triangles, count }, height) {
  const slopes = new Float32Array(4 * count),
    weight = new Float32Array(count);
  for (let t = 0; t < triangles.length; t += 3) {
    const a = triangles[t],
      b = triangles[t + 1],
      c = triangles[t + 2];
    const abx = p[2 * b] - p[2 * a],
      aby = p[2 * b + 1] - p[2 * a + 1];
    const acx = p[2 * c] - p[2 * a],
      acy = p[2 * c + 1] - p[2 * a + 1];
    const area = abx * acy - acx * aby,
      sign = area > 0 ? 1 : -1;
    const riseB = height[b] - height[a],
      riseC = height[c] - height[a];
    const east = (riseB * acy - riseC * aby) * sign,
      north = (abx * riseC - acx * riseB) * sign;
    for (const i of [a, b, c]) {
      slopes[4 * i] += east;
      slopes[4 * i + 1] += north;
      weight[i] += Math.abs(area);
    }
  }
  for (let i = 0; i < count; i++) {
    slopes[4 * i] /= weight[i];
    slopes[4 * i + 1] /= weight[i];
  }
  return slopes;
}
