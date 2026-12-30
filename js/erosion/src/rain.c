// Climate: temperature, rain and evaporation.
//
// It rains in storms, while the air is saturated with vapour. Where such air rises, vapour
// condenses. The model has three parts:
//
//   1. How fast the air rises. The wind over the land follows mountain wave theory (Smith and
//      Barstad 2004). The land is split into waves by a Fourier transform, and for every wave
//      the rising speed is known exactly.
//   2. How drops travel. They take drop_delay seconds to form and as long to fall. In sinking
//      air they evaporate again.
//   3. How much vapour is left. What has rained out upwind is missing further on, and air that
//      has sunk behind a ridge must rise back first before it can rain again.
//
// Parts 2 and 3 follow the air along the wind. The yearly rain is the mean over nine kinds of
// storms: three directions times three wind speeds.
#include "model.h"

int climate_on = 1, vapour_budget_on = 1;
double plain_rain = 550;           // mm per year, only used without climate
double sea_temperature = 15;       // yearly mean at sea level, degrees C
double storm_share = .04;          // share of the time with rain
double wind_from = 270;            // main direction that storms come from, degrees from north
double wind_spread = 35;           // standard deviation of that direction, degrees
double wind_speed = 10;            // mean speed in storms, m/s
static double wind_variation = .4; // standard deviation of the speed / mean speed
double storm_updraft = .03;        // rising speed of storm air over flat land, m/s
double drop_delay = 1000;          // s
double stability = .005;           // buoyancy frequency of moist air, 1/s
double lake_evaporation = 1;       // 1: as measured on open water, 0: off

int grid_columns, grid_rows;
double grid_cell, *grid_rain, *grid_runoff;
static double *grid_land;               // mean height in each grid cell, sea = 0
static double *grid_sum, *grid_lift, *grid_lift_2;
static int *grid_points;                // number of mesh points in the cell
static int *grid_nearest;               // nearest cell that has points
static int *cell_of_point;

double *rainfall, *runoff;

// ---- the air column -----------------------------------------------------------------------------
#define GRAVITY 9.81
#define GAS_DRY 287.0                   // gas constant of dry air, J/kg/K
#define GAS_VAPOUR 461.5                // of water vapour
#define HEAT_CAPACITY 1005.0            // of air, J/kg/K
#define LATENT_HEAT 2.5e6               // set free by condensing vapour, J/kg
#define AIR_LEVELS 1401                 // every 10 m up to 14 km
#define LEVEL_STEP 10.0
#define COLDEST -80.0

static double air_temperature[AIR_LEVELS];
double vapour_depth;    // height of a column of sea level air that holds as much vapour, m
double condensation;    // rain per rising speed: mm/s per m/s
double vapour_scale;    // the vapour that can condense falls off with height as exp(-z / scale)

// Pressure of saturated vapour, Pa (Magnus formula).
static double saturation_pressure(double celsius) {
  return 611 * exp(17.27 * celsius / (celsius + 237.3));
}

// Cooling of rising saturated air, K per m. Condensation heats it, so it cools less than dry air.
static double moist_cooling(double mixing_ratio, double kelvin) {
  return GRAVITY * (1 + LATENT_HEAT * mixing_ratio / (GAS_DRY * kelvin)) /
         (HEAT_CAPACITY + 6.25e12 * mixing_ratio * .622 / (GAS_DRY * kelvin * kelvin));
}

static void prepare_air(void) {
  // Yearly mean temperature: air with 95% humidity at sea level, rising until it saturates.
  double pressure = 101325, celsius = sea_temperature;
  double vapour = .95 * saturation_pressure(sea_temperature);
  double mixing_ratio = .622 * vapour / (pressure - vapour);
  for (int level = 0; level < AIR_LEVELS; level++) {
    air_temperature[level] = celsius;
    double kelvin = celsius + 273.15;
    double saturated = .622 * saturation_pressure(celsius) / (pressure - saturation_pressure(celsius));
    double cooling = mixing_ratio < saturated ? GRAVITY / HEAT_CAPACITY : moist_cooling(saturated, kelvin);
    pressure -= pressure * GRAVITY * LEVEL_STEP / (GAS_DRY * kelvin);
    celsius = max_of(celsius - cooling * LEVEL_STEP, COLDEST);
  }

  // Storm air: saturated from the ground up.
  double sea_kelvin = sea_temperature + 273.15, column = 0, sea_cooling = 0;
  double sea_vapour = saturation_pressure(sea_temperature) / (GAS_VAPOUR * sea_kelvin);  // kg/m3
  pressure = 101325;
  celsius = sea_temperature;
  for (int level = 0; level < AIR_LEVELS - 1; level++) {
    double kelvin = celsius + 273.15;
    double saturated = .622 * saturation_pressure(celsius) / (pressure - saturation_pressure(celsius));
    double cooling = moist_cooling(saturated, kelvin);
    if (level == 0) sea_cooling = cooling;
    column += LEVEL_STEP * saturation_pressure(celsius) / (GAS_VAPOUR * kelvin);
    pressure -= pressure * GRAVITY * LEVEL_STEP / (GAS_DRY * kelvin);
    celsius = max_of(celsius - cooling * LEVEL_STEP, COLDEST);
  }
  double surrounding_cooling = sea_cooling - stability * stability * sea_kelvin / GRAVITY;
  vapour_depth = column / sea_vapour;
  condensation = sea_vapour * sea_cooling / surrounding_cooling;
  vapour_scale = vapour_depth * surrounding_cooling / sea_cooling;
}

static double temperature_at(double z) {
  double level = min_of(1399.999, max_of(0, z / LEVEL_STEP));
  int k = (int)level;
  return air_temperature[k] + (level - k) * (air_temperature[k + 1] - air_temperature[k]);
}

// Most water that can evaporate from land in a year, mm (Turc 1954).
static double evaporation_limit(double z) {
  double t = max_of(0, temperature_at(z));
  return 300 + 25 * t + .05 * t * t * t;
}

// Water that evaporates from land in a year, mm (Turc 1954).
static double land_evaporation(double rain_there, double z) {
  double limit = evaporation_limit(z);
  return rain_there / sqrt(max_of(1, .9 + rain_there * rain_there / (limit * limit)));
}

// ---- the land as a sum of waves -----------------------------------------------------------------
static double *wave_real, *wave_imaginary;
static int wave_columns, wave_rows;     // powers of two, larger than the grid

// Fast Fourier transform in place. count must be a power of two. direction: -1 forward, 1 back.
static void fourier(double *re, double *im, int count, int stride, int direction) {
  for (int i = 1, j = 0; i < count; i++) {  // bit reversal
    int bit = count >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i >= j) continue;
    double t = re[i * stride];
    re[i * stride] = re[j * stride];
    re[j * stride] = t;
    t = im[i * stride];
    im[i * stride] = im[j * stride];
    im[j * stride] = t;
  }
  for (int length = 2; length <= count; length <<= 1) {
    double turn_cos = cos(2 * M_PI / length), turn_sin = direction * sin(2 * M_PI / length);
    for (int start = 0; start < count; start += length) {
      double c = 1, s = 0;
      for (int k = 0; k < length / 2; k++) {
        int p = (start + k) * stride, q = (start + k + length / 2) * stride;
        double x = re[q] * c - im[q] * s, y = re[q] * s + im[q] * c;
        re[q] = re[p] - x;
        im[q] = im[p] - y;
        re[p] += x;
        im[p] += y;
        double next = c * turn_cos - s * turn_sin;
        s = c * turn_sin + s * turn_cos;
        c = next;
      }
    }
  }
}

static double smooth_step(double u) { return u * u * (3 - 2 * u); }

// Beyond the map the land runs smoothly from each edge to the opposite one, as the transform
// takes the land to repeat forever.
static void split_land_into_waves(void) {
  int columns = 1, rows = 1;
  while (columns < grid_columns + grid_columns / 5 + 8) columns <<= 1;
  while (rows < grid_rows + grid_rows / 5 + 8) rows <<= 1;
  if (columns * rows != wave_columns * wave_rows || !wave_real) {
    free(wave_real);
    free(wave_imaginary);
    wave_real = malloc(sizeof(double) * columns * rows);
    wave_imaginary = malloc(sizeof(double) * columns * rows);
  }
  wave_columns = columns;
  wave_rows = rows;

  for (int y = 0; y < grid_rows; y++) {
    double *row = wave_real + y * columns;
    for (int x = 0; x < grid_columns; x++) row[x] = grid_land[y * grid_columns + x];
    for (int x = grid_columns; x < columns; x++) {
      double u = smooth_step((x - grid_columns + 1.) / (columns - grid_columns + 1));
      row[x] = row[grid_columns - 1] * (1 - u) + row[0] * u;
    }
  }
  for (int y = grid_rows; y < rows; y++) {
    double u = smooth_step((y - grid_rows + 1.) / (rows - grid_rows + 1));
    for (int x = 0; x < columns; x++)
      wave_real[y * columns + x] =
          wave_real[(grid_rows - 1) * columns + x] * (1 - u) + wave_real[x] * u;
  }
  memset(wave_imaginary, 0, sizeof(double) * columns * rows);
  for (int y = 0; y < rows; y++)
    fourier(wave_real + y * columns, wave_imaginary + y * columns, columns, 1, -1);
  for (int x = 0; x < columns; x++)
    fourier(wave_real + x, wave_imaginary + x, rows, columns, -1);
}

// Rising speed that the wind (u, v) causes over one wave of the land, averaged over the moist
// layer: i s h / (1 - i m H), with s = u k + v l, vertical wave number m and vapour depth H.
static void lift_of_wave(double u, double v, int x, int y, double *re, double *im) {
  *re = *im = 0;
  double k = 2 * M_PI * (x <= wave_columns / 2 ? x : x - wave_columns) / (wave_columns * grid_cell);
  double l = 2 * M_PI * (y <= wave_rows / 2 ? y : y - wave_rows) / (wave_rows * grid_cell);
  double s = u * k + v * l;
  if (fabs(s) < 1e-12 || x == wave_columns / 2 || y == wave_rows / 2) return;

  double m_squared = (stability * stability - s * s) / (s * s) * (k * k + l * l);
  double below_re = 1, below_im = 0;  // 1 - i m H
  if (m_squared > 0) below_im = -(s > 0 ? 1 : -1) * sqrt(m_squared) * vapour_depth;
  else below_re = 1 + sqrt(-m_squared) * vapour_depth;  // the wave dies out with height

  double size = below_re * below_re + below_im * below_im;
  double factor_re = s * below_im / size, factor_im = s * below_re / size;
  int q = y * wave_columns + x;
  *re = wave_real[q] * factor_re - wave_imaginary[q] * factor_im;
  *im = wave_real[q] * factor_im + wave_imaginary[q] * factor_re;
}

// Rising speed of the air for two winds. One transform does both: the first result is its real
// part, the second its imaginary part.
static void find_lift(double u1, double v1, double u2, double v2) {
  static double *re, *im;
  static int allocated;
  int size = wave_columns * wave_rows;
  if (allocated != size) {
    free(re);
    free(im);
    re = malloc(sizeof(double) * size);
    im = malloc(sizeof(double) * size);
    allocated = size;
  }
  double scale = 1. / ((double)wave_columns * wave_rows);
  for (int y = 0; y < wave_rows; y++) {
    for (int x = 0; x < wave_columns; x++) {
      double re1, im1, re2, im2;
      lift_of_wave(u1, v1, x, y, &re1, &im1);
      lift_of_wave(u2, v2, x, y, &re2, &im2);
      re[y * wave_columns + x] = (re1 - im2) * scale;
      im[y * wave_columns + x] = (im1 + re2) * scale;
    }
  }
  for (int x = 0; x < wave_columns; x++) fourier(re + x, im + x, wave_rows, wave_columns, 1);
  for (int y = 0; y < grid_rows; y++) {
    fourier(re + y * wave_columns, im + y * wave_columns, wave_columns, 1, 1);
    memcpy(grid_lift + y * grid_columns, re + y * wave_columns, sizeof(double) * grid_columns);
    memcpy(grid_lift_2 + y * grid_columns, im + y * wave_columns, sizeof(double) * grid_columns);
  }
}

// ---- following the air --------------------------------------------------------------------------
double air_budget_error;  // how well the water of the air adds up

// Value between the cells of a grid. Outside, the value at the edge.
static double between_cells(const double *field, double x, double y, int columns, int rows) {
  x = min_of(columns - 1, max_of(0, x));
  y = min_of(rows - 1, max_of(0, y));
  int i = (int)x, j = (int)y;
  if (i > columns - 2) i = columns - 2;
  if (j > rows - 2) j = rows - 2;
  x -= i;
  y -= j;
  const double *row = field + j * columns + i, *next_row = field + (j + 1) * columns + i;
  return (1 - y) * ((1 - x) * row[0] + x * row[1]) + y * ((1 - x) * next_row[0] + x * next_row[1]);
}

// Follows one line of air downwind over `count` cells. Writes the rain in mm per year.
// `entering` and `leaving` add up all water, to check that none is lost.
static void follow_air(const double *land, const double *lift, double *rain_out, int count, double speed,
                       double *entering, double *leaving) {
  double dx = grid_cell;
  double drift = max_of(1, speed * drop_delay);  // way of the air while drops form, m
  double kept = exp(-dx / drift), made = drift / dx * (1 - kept);
  double yearly = storm_share * SECONDS_PER_YEAR * condensation;
  double full_flux = yearly * speed * vapour_scale;  // vapour carried by saturated air, mm x m per year
  bool budget = vapour_budget_on;

  double vapour = budget ? exp(-land[0] / vapour_scale) : 1;  // what is left, as a share of full_flux
  double cloud = vapour * yearly * storm_updraft * drift;     // small drops
  double falling = cloud;                                     // large drops on their way down
  double dry_drop = 0;  // how far the air has sunk below the height where it was last saturated, m
  *entering += full_flux * vapour + cloud + falling;

  for (int i = 0; i < count; i++) {
    double w = lift[i];
    double rise = max_of(w, 0) * dx / speed;             // m within this cell
    double without_rain = budget ? min_of(dry_drop, rise) : 0;
    dry_drop = max_of(0, dry_drop - rise - storm_updraft * dx / speed) + max_of(-w, 0) * dx / speed;

    // Rising air loses vapour. While it only climbs back, the dryness of the cloud fills up first.
    double new_vapour = vapour * exp(-(rise - without_rain) / vapour_scale);
    double condensed = budget ? full_flux * (vapour - new_vapour) : yearly * max_of(w, 0) * dx;
    double refill = min_of(max_of(0, -cloud), full_flux * vapour * without_rain / vapour_scale);
    if (!budget) new_vapour = vapour;
    cloud += refill;
    new_vapour -= refill / full_flux;

    // Rain over flat land comes from the storm's own updraft. Sinking air turns cloud into vapour.
    // If there is not enough cloud the balance drops below zero, and must be filled up later.
    double background = yearly * storm_updraft * (vapour + new_vapour) / 2 * dx;
    double evaporated = w < 0 ? -w * yearly * vapour * dx : 0;
    *entering += background;
    new_vapour += budget * evaporated / full_flux;

    double source = condensed + background - evaporated;
    double new_cloud = source * made + cloud * kept;
    double formed = cloud + source - new_cloud;
    cloud = new_cloud;
    double new_falling = formed * made + falling * kept;
    double fallen = falling + formed - new_falling;
    falling = new_falling;

    if (fallen < 0) {  // evaporation that found no water: take it back
      new_vapour += budget * fallen / full_flux;
      if (!budget) *entering -= fallen;
      fallen = 0;
    }
    vapour = max_of(0, new_vapour);
    rain_out[i] = fallen / dx;
    *leaving += fallen;
  }
  *leaving += full_flux * vapour + cloud + falling;
}

// Adds the rain of one kind of storm to grid_rain. The grid is turned into the wind first.
static void add_storm(double from, double speed, double share, const double *lift) {
  double angle = from * M_PI / 180, u = -sin(angle), v = -cos(angle);
  int length = (int)ceil(grid_columns * fabs(u) + grid_rows * fabs(v) - 1e-6);
  int width = (int)ceil(grid_columns * fabs(v) + grid_rows * fabs(u) - 1e-6);
  double *land_turned = malloc(sizeof(double) * length * width * 3);
  double *rain_turned = land_turned + length * width, *lift_turned = rain_turned + length * width;
  double center_x = (grid_columns - 1) / 2., center_y = (grid_rows - 1) / 2.;
  double center_along = (length - 1) / 2., center_across = (width - 1) / 2.;

  for (int j = 0; j < width; j++) {
    for (int i = 0; i < length; i++) {
      double along = i - center_along, across = j - center_across;
      double x = along * u - across * v + center_x, y = along * v + across * u + center_y;
      bool outside = x < -.5 || y < -.5 || x > grid_columns - .5 || y > grid_rows - .5;
      int q = j * length + i;
      land_turned[q] = between_cells(grid_land, x, y, grid_columns, grid_rows);
      lift_turned[q] = outside ? 0 : between_cells(lift, x, y, grid_columns, grid_rows);
    }
  }

  double entering = 0, leaving = 0;
  for (int j = 0; j < width; j++) {
    int q = j * length;
    follow_air(land_turned + q, lift_turned + q, rain_turned + q, length, speed, &entering, &leaving);
  }
  air_budget_error = fabs(entering - leaving) / entering;

  for (int y = 0; y < grid_rows; y++) {
    for (int x = 0; x < grid_columns; x++) {
      double along = (x - center_x) * u + (y - center_y) * v + center_along;
      double across = -(x - center_x) * v + (y - center_y) * u + center_across;
      grid_rain[y * grid_columns + x] += share * between_cells(rain_turned, along, across, length, width);
    }
  }
  free(land_turned);
}

// Averages over all storms: three directions (normal distribution) times three speeds
// (log-normal). Three values with these weights stand for the whole distribution.
static void add_all_storms(void) {
  static const double offset[3] = {-1.7320508, 0, 1.7320508}, weight[3] = {1 / 6., 2 / 3., 1 / 6.};
  struct { double from, speed, share; } storms[9];
  double variance = log(1 + wind_variation * wind_variation), deviation = sqrt(variance);
  bool one_direction = wind_spread <= 0;
  int count = 0;
  for (int d = 0; d < 3; d++) {
    if (one_direction && d != 1) continue;
    for (int s = 0; s < 3; s++) {
      storms[count].from = wind_from + wind_spread * offset[d];
      storms[count].speed = max_of(1, wind_speed * exp(deviation * offset[s] - variance / 2));
      storms[count++].share = (one_direction ? 1 : weight[d]) * weight[s];
    }
  }
  for (int k = 0; k < count; k += 2) {  // in pairs, see find_lift
    int other = k + 1 < count ? k + 1 : k;
    double angle1 = storms[k].from * M_PI / 180, angle2 = storms[other].from * M_PI / 180;
    double speed1 = storms[k].speed, speed2 = storms[other].speed;
    find_lift(-sin(angle1) * speed1, -cos(angle1) * speed1, -sin(angle2) * speed2, -cos(angle2) * speed2);
    add_storm(storms[k].from, speed1, storms[k].share, grid_lift);
    if (other != k) add_storm(storms[other].from, speed2, storms[other].share, grid_lift_2);
  }
}

// ---- between mesh and grid ----------------------------------------------------------------------
void allocate_rain_grid(double cell) {
  grid_cell = cell;
  grid_columns = (int)round(map_width / cell);
  grid_rows = (int)round(map_height / cell);
  size_t cells = (size_t)grid_columns * grid_rows;
  grid_rain = allocate_doubles(cells);
  grid_runoff = allocate_doubles(cells);
  grid_land = allocate_doubles(cells);
  grid_sum = allocate_doubles(cells);
  grid_lift = allocate_doubles(cells);
  grid_lift_2 = allocate_doubles(cells);
  grid_points = allocate_ints(cells);
  grid_nearest = allocate_ints(cells);
  cell_of_point = allocate_ints(point_count);
  rainfall = allocate_doubles(point_count);
  runoff = allocate_doubles(point_count);
  local_water = allocate_doubles(point_count);
}

// The nearest grid cell that holds mesh points, searched in growing squares.
static int nearest_filled_cell(int x, int y) {
  int here = y * grid_columns + x, nearest = here;
  if (grid_points[here]) return here;
  double best = NOWHERE;
  for (int radius = 1; radius <= grid_columns && best > 1e29; radius++) {
    for (int dy = -radius; dy <= radius; dy++) {
      for (int dx = -radius; dx <= radius; dx++) {
        int cx = x + dx, cy = y + dy;
        if (cx < 0 || cy < 0 || cx >= grid_columns || cy >= grid_rows) continue;
        if (!grid_points[cy * grid_columns + cx]) continue;
        double distance = dx * dx + dy * dy;
        if (distance < best) {
          best = distance;
          nearest = cy * grid_columns + cx;
        }
      }
    }
  }
  return nearest;
}

void sort_points_into_grid(void) {
  int cells = grid_columns * grid_rows;
  for (int q = 0; q < cells; q++) grid_points[q] = 0;
  for (int i = 0; i < point_count; i++) {
    int x = (int)(position[2 * i] / grid_cell), y = (int)(position[2 * i + 1] / grid_cell);
    if (x > grid_columns - 1) x = grid_columns - 1;
    if (y > grid_rows - 1) y = grid_rows - 1;
    cell_of_point[i] = y * grid_columns + x;
    grid_points[cell_of_point[i]]++;
  }
  for (int y = 0; y < grid_rows; y++)
    for (int x = 0; x < grid_columns; x++) grid_nearest[y * grid_columns + x] = nearest_filled_cell(x, y);
}

static void average_land(void) {
  int cells = grid_columns * grid_rows;
  for (int q = 0; q < cells; q++) grid_sum[q] = 0;
  for (int i = 0; i < point_count; i++) grid_sum[cell_of_point[i]] += height[i];
  for (int q = 0; q < cells; q++)
    if (grid_points[q]) grid_sum[q] /= grid_points[q];
  for (int q = 0; q < cells; q++) grid_land[q] = max_of(0, grid_sum[grid_nearest[q]]);
}

// Brings rain and runoff to the mesh points, and works out what lakes there would lose.
static void share_out_water(void) {
  for (int i = 0; i < point_count; i++) {
    double x = position[2 * i] / grid_cell - .5, y = position[2 * i + 1] / grid_cell - .5;
    int column = (int)min_of(grid_columns - 2, max_of(0, floor(x)));
    int row = (int)min_of(grid_rows - 2, max_of(0, floor(y)));
    x -= column;
    y -= row;
    int q = row * grid_columns + column, above = q + grid_columns;
    const double *p = grid_rain, *r = grid_runoff;
    rainfall[i] = max_of(0, (1 - y) * ((1 - x) * p[q] + x * p[q + 1]) + y * ((1 - x) * p[above] + x * p[above + 1]));
    runoff[i] = max_of(5, (1 - y) * ((1 - x) * r[q] + x * r[q + 1]) + y * ((1 - x) * r[above] + x * r[above + 1]));
    local_water[i] = cell_area[i] * runoff[i] / REFERENCE_RUNOFF;

    double from_lake = lake_evaporation * evaporation_limit(height[i]), from_land = rainfall[i] - runoff[i];
    lake_loss[i] = cell_area[i] * max_of(0, from_lake - from_land) / REFERENCE_RUNOFF;
  }
}

// Works out rain, runoff and lake evaporation for the land as it is now.
EXPORTED(rain) void rain(void) {
  int cells = grid_columns * grid_rows;
  if (!climate_on) {
    for (int i = 0; i < point_count; i++) {
      local_water[i] = cell_area[i];
      rainfall[i] = plain_rain;
      runoff[i] = REFERENCE_RUNOFF;
      lake_loss[i] = 0;
    }
    for (int q = 0; q < cells; q++) {
      grid_rain[q] = plain_rain;
      grid_runoff[q] = REFERENCE_RUNOFF;
    }
    return;
  }
  prepare_air();
  average_land();
  split_land_into_waves();
  for (int q = 0; q < cells; q++) grid_rain[q] = 0;
  add_all_storms();
  for (int q = 0; q < cells; q++) grid_runoff[q] = grid_rain[q] - land_evaporation(grid_rain[q], grid_land[q]);
  share_out_water();
}
