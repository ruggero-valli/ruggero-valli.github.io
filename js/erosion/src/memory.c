// Arrays, the mesh, and the small functions through which the app sets and reads values.
#include "model.h"

int point_count, triangle_count;
double map_width, map_height;
double *position, *cell_area;
int *triangles, *is_outlet, *fan_start, *fan_first, *fan_second;

double *height, *bedrock, *uplift_rate, *uplifted, *layer_shift, *body_bottom, *body_top;
int *body_rock;
double model_time;

double deposition = .5, rock_erodibility = 5e-6, loose_erodibility = 2.5e-5;

// ---- memory -------------------------------------------------------------------------------------
#define MAX_BLOCKS 256
static void *blocks[MAX_BLOCKS];
static int block_count;

void *allocate(size_t bytes) { return blocks[block_count++] = calloc(bytes + 64, 1); }
double *allocate_doubles(size_t count) { return allocate(count * sizeof(double)); }
int *allocate_ints(size_t count) { return allocate(count * sizeof(int)); }

// Starts a new map. Afterwards the caller fills `position` and `triangles` and calls connect_mesh().
EXPORTED(init) void init(int points, int triangle_total, double width, double depth, double rain_cell) {
  while (block_count) free(blocks[--block_count]);
  point_count = points;
  triangle_count = triangle_total;
  map_width = width;
  map_height = depth;
  model_time = 0;

  size_t n = points, corners = 3 * (size_t)triangle_total;
  position = allocate_doubles(2 * n);
  triangles = allocate_ints(corners);
  fan_start = allocate_ints(n + 2);
  fan_first = allocate_ints(corners);
  fan_second = allocate_ints(corners);
  cell_area = allocate_doubles(n);
  is_outlet = allocate_ints(n);

  height = allocate_doubles(n);
  bedrock = allocate_doubles(n);
  uplift_rate = allocate_doubles(n);
  uplifted = allocate_doubles(n);
  layer_shift = allocate_doubles(n);
  body_rock = allocate_ints(n);
  body_bottom = allocate_doubles(n);
  body_top = allocate_doubles(n);

  allocate_routing();
  allocate_water_balance();
  allocate_erosion();
  allocate_rain_grid(rain_cell);

  for (int i = 0; i < points; i++) {
    body_rock[i] = -1;
    body_top[i] = NOWHERE;
    lake_slope[i] = .003;
  }
}

// ---- mesh ---------------------------------------------------------------------------------------
double distance_between(int i, int j) {
  return hypot(position[2 * i] - position[2 * j], position[2 * i + 1] - position[2 * j + 1]);
}

// Lists the triangles around every point and gives each point a third of their area.
EXPORTED(connect_mesh) void connect_mesh(void) {
  int n = point_count;
  for (int i = 0; i <= n; i++) fan_start[i] = 0;
  for (int c = 0; c < 3 * triangle_count; c++) fan_start[triangles[c] + 1]++;
  for (int i = 0; i < n; i++) fan_start[i + 1] += fan_start[i];

  int *next_free = malloc(sizeof(int) * (n + 1));
  memcpy(next_free, fan_start, sizeof(int) * n);
  for (int corner = 0; corner < 3; corner++) {
    for (int t = 0; t < triangle_count; t++) {
      int i = triangles[3 * t + corner];
      fan_first[next_free[i]] = triangles[3 * t + (corner + 1) % 3];
      fan_second[next_free[i]++] = triangles[3 * t + (corner + 2) % 3];
    }
  }
  free(next_free);

  for (int i = 0; i < n; i++) cell_area[i] = 0;
  for (int t = 0; t < triangle_count; t++) {
    int a = triangles[3 * t], b = triangles[3 * t + 1], c = triangles[3 * t + 2];
    const double *pa = position + 2 * a, *pb = position + 2 * b, *pc = position + 2 * c;
    double third = fabs((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])) / 6;
    cell_area[a] += third;
    cell_area[b] += third;
    cell_area[c] += third;
  }
  sort_points_into_grid();
}

// ---- access from outside ------------------------------------------------------------------------
// Address of an array. The numbers are the same as in ../worker.js (CORE_ARRAYS).
EXPORTED(ptr) void *ptr(int number) {
  void *arrays[] = {
    position, triangles, height, bedrock, uplifted, uplift_rate, layer_shift,       //  0 to  6
    sediment_flux, lake_slope, water_level, discharge, rainfall, runoff,                //  7 to 12
    body_bottom, body_rock, main_receiver, is_outlet, cell_area,                    // 13 to 17
    grid_rain, grid_runoff, fan_start, fan_first, fan_second,                       // 18 to 22
    body_top, lake_kind, lake_loss,                                                 // 23 to 25
  };
  return arrays[number];
}

// Sets one layer, counted from the bottom. `boundaries` is the number of layers minus one.
EXPORTED(layer) void layer(int k, double top, int rock, int boundaries) {
  layer_boundaries = boundaries;
  if (k < boundaries) layer_top[k] = top;
  layer_rock[k] = rock;
}

// Changes one setting. The numbers are the same as in ../worker.js (CORE_SETTINGS).
EXPORTED(set) void set(int number, double value) {
  switch (number) {
    case 0: deposition = value; break;
    case 1: rock_erodibility = value; break;
    case 2: loose_erodibility = value; break;
    case 3: plain_rain = value; break;
    case 4: sea_temperature = value; break;
    case 5: wind_speed = value; break;
    case 6: storm_share = value; break;
    case 7: wind_from = value; break;
    case 8: wind_spread = value; break;
    case 10: model_time = value; break;
    case 11: climate_on = value > 0; break;
    case 12: storm_updraft = value; break;
    case 13: lake_evaporation = value; break;
    case 14: drop_delay = value; break;
    case 15: stability = value; break;
    case 16: vapour_budget_on = value > 0; break;
  }
}

// Reads one number about the last step or the climate.
EXPORTED(get) double get(int number) {
  switch (number) {
    case 0: return volume_error;         // rock and sediment that got lost, as a share
    case 1: return model_time;
    case 2: return sediment_outflow;     // m3 per year to the sea
    case 3: return vapour_depth;
    case 5: return restarts;
    case 6: return halvings;
    case 7: return air_budget_error;
    case 8: return condensation;
    case 9: return vapour_scale;
    case 10: return storm_share * SECONDS_PER_YEAR * condensation * storm_updraft;  // flat land, mm
    default: return water_budget_error;
  }
}
