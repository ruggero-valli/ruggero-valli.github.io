// One time step: uplift, rivers cutting, landslides, sediment that settles, lakes that fill up.
//
// The step is implicit, which keeps it stable for long steps (Braun and Willett 2013; with
// sediment, Yuan et al. 2019). Two sweeps are repeated until the
// heights stop changing:
//
//   erode_upstream()   from the sea to the sources: new heights, for the sediment load of the
//                      last sweep
//   carry_downstream() from the sources to the sea: the sediment that these heights set free
#include "model.h"

double *sediment_flux, *lake_slope;
double sediment_outflow, volume_error;
int restarts, halvings;

// ---- working arrays, one entry per point --------------------------------------------------------
static double *start_height;    // at the start of the step, after uplift
static double *new_height;
static double *last_height;     // new_height of the sweep before
static double *base_level;      // surface that water from upstream runs down to: ground or lake
static double *filled;          // land with sloping water surfaces in all hollows
static double *expected_flux;   // sediment load assumed in erode_upstream
static double *inlet_distance;  // way through a lake from the nearest river mouth, m
static int *is_wet;             // 1 where the point lies in a lake
static int *lake_of_point;      // number of the lake, or -1
static int *pond_of_point;      // number of the pond (small lake that fills up at once), or -1

// ---- one entry per lake -------------------------------------------------------------------------
// The points of lake k are entries lake_start[k] to lake_start[k + 1] - 1 of lake_points. The last
// of them is the outlet, or the lowest point if nothing flows out.
static int *lake_start, *lake_points, *lake_outlet;
static double *lake_surface;    // height of the water
static double *lake_room;       // volume that sediment can fill, m3
static double *lake_supply;     // sediment that arrives, m3 per year
static double *lake_load;       // the same, added up during carry_downstream
static double *lake_water;      // water that arrives
static int *union_parent, *number_of_set, *pond_of_lake;
// With evaporation one sheet of water can have several outlets. Sediment that finds no room
// leaves by the one with the most water.
static int *extra_exit;         // that outlet, or -1
static double *extra_load;      // sediment that leaves there

// ---- one entry per pond -------------------------------------------------------------------------
static double *pond_room;       // volume to fill, m3
static double *pond_share;      // share of the arriving sediment that stays
static double *pond_filled;     // sediment that has stayed, m3 per year
static double *pond_arrived;    // sediment that has arrived, m3 per year

#define FAN_STEEPNESS .05       // slope of a delta front under water
#define NARROW_CHANNEL .943     // rivers along mesh edges count as a little shorter (from tests)
#define MAX_TRIES 12

static double exit_damping;     // how much of a change of extra_load is taken over
static bool needs_restart;      // a lake turned out to fill up: repeat with what is known now

void allocate_erosion(void) {
  int n = point_count;
  double **doubles[] = {
    &sediment_flux, &lake_slope, &start_height, &new_height, &last_height, &base_level, &filled,
    &expected_flux, &inlet_distance, &lake_surface, &lake_room, &lake_supply, &lake_load,
    &lake_water, &extra_load, &pond_room, &pond_share, &pond_filled, &pond_arrived,
  };
  int **ints[] = {
    &is_wet, &lake_of_point, &pond_of_point, &lake_points, &lake_outlet, &union_parent,
    &number_of_set, &pond_of_lake, &extra_exit,
  };
  for (size_t k = 0; k < sizeof(doubles) / sizeof(*doubles); k++) *doubles[k] = allocate_doubles(n);
  for (size_t k = 0; k < sizeof(ints) / sizeof(*ints); k++) *ints[k] = allocate_ints(n);
  lake_start = allocate_ints(n + 2);

  const double degrees[ROCK_KINDS] = {40, 50, 24, 68};
  for (int k = 0; k < ROCK_KINDS; k++) rock_steepness[k] = tan(degrees[k] * M_PI / 180);
  loose_steepness = tan(30 * M_PI / 180);
}

// ---- lakes as groups of points ------------------------------------------------------------------
static int set_of(int x) {
  while (union_parent[x] != x) {
    union_parent[x] = union_parent[union_parent[x]];
    x = union_parent[x];
  }
  return x;
}

// Joins neighbouring wet points to lakes and lists their points. Returns the number of lakes.
static int group_lakes(void) {
  int n = point_count, count = 0;
  for (int i = 0; i < n; i++) union_parent[i] = i;
  for (int i = 0; i < n; i++) {
    if (!is_wet[i]) continue;
    FOR_EACH_NEIGHBOUR(i, j) {
      if (j >= i || !is_wet[j]) continue;
      int a = set_of(i), b = set_of(j);
      if (a != b) union_parent[a > b ? a : b] = a > b ? b : a;
    }
  }

  // Number the lakes in downstream order. The point met last is where the water leaves.
  for (int i = 0; i < n; i++) lake_of_point[i] = number_of_set[i] = -1;
  for (int k = 0; k < n; k++) {
    int i = downstream_order[k];
    if (!is_wet[i]) continue;
    int set = set_of(i);
    if (number_of_set[set] < 0) number_of_set[set] = count++;
    lake_of_point[i] = number_of_set[set];
    lake_outlet[number_of_set[set]] = i;
  }

  for (int k = 0; k <= count; k++) lake_start[k] = 0;
  for (int i = 0; i < n; i++)
    if (lake_of_point[i] >= 0) lake_start[lake_of_point[i] + 1]++;
  for (int k = 0; k < count; k++) lake_start[k + 1] += lake_start[k];
  int *next_free = union_parent;  // no longer needed above
  for (int k = 0; k < count; k++) next_free[k] = lake_start[k];
  for (int i = 0; i < n; i++) {
    int k = lake_of_point[i];
    if (k >= 0 && lake_outlet[k] != i) lake_points[next_free[k]++] = i;
  }
  for (int k = 0; k < count; k++) lake_points[lake_start[k + 1] - 1] = lake_outlet[k];
  return count;
}

// Lake k fills with sediment within this step, so it cannot evaporate much water. Notes how much
// sediment arrives, so that the next try lets the water flow on. False if it is not worth a try.
static bool note_buried_lake(int k, double supply) {
  double evaporated = 0, largest_river = 0;
  for (int c = lake_start[k]; c < lake_start[k + 1]; c++) {
    int i = lake_points[c];
    evaporated += local_water[i] - supplied_water[i];
    largest_river = max_of(largest_river, discharge[i]);
  }
  if (evaporated < .1 * largest_river) return false;

  bool noted = false;
  for (int c = lake_start[k]; c < lake_start[k + 1]; c++) {
    int i = lake_points[c];
    if (supplied_water[i] < local_water[i] && is_lowest_of_hollow(i)) {
      noted = true;
      known_supply[i] = max_of(2 * known_supply[i], 1.2 * supply);
    }
  }
  if (noted) needs_restart = true;
  return noted;
}

// ---- sweep 1: rivers and landslides -------------------------------------------------------------
// New height of a point after the river has cut for the whole step. It first removes the loose
// sediment, then the solid rock, layer by layer.
static double cut_down(int i, double foot, double settling, double river_power, double dt) {
  double thickness = start_height[i] - bedrock[i];
  if (start_height[i] + settling * dt <= foot) return start_height[i] + settling * dt;

  double z = start_height[i], time_left = dt, bottom;
  double loose_rate = loose_erodibility * river_power;
  int kind = rock_below(i, bedrock[i], &bottom);
  bool sediment_grows =
      settling > rock_erodibility * rock_softness[kind] * river_power * (start_height[i] - foot);
  if (thickness > 0 || sediment_grows) {
    z = (start_height[i] + loose_rate * dt * foot + settling * dt) / (1 + loose_rate * dt);
    time_left = 0;
    if (z < bedrock[i]) {
      double removal = loose_rate * (bedrock[i] - foot) - settling;
      time_left = removal > 0 ? dt - min_of(dt, thickness / removal) : 0;
      z = bedrock[i];
    }
  }
  for (int layer = 0; time_left > 0 && layer < 300; layer++) {
    kind = rock_below(i, z, &bottom);
    double rate = rock_erodibility * rock_softness[kind] * river_power;
    double goal = (z + rate * time_left * foot + settling * time_left) / (1 + rate * time_left);
    if (goal >= bottom) {
      z = goal;
      break;
    }
    time_left -= (z - bottom) / (rate * (bottom - foot) - settling);
    z = bottom;
  }
  return z;
}

static void erode_upstream(double dt) {
  for (int k = point_count - 1; k >= 0; k--) {
    int i = downstream_order[k], a = receiver1[i], b = receiver2[i];
    if (a == i && !is_sink[i]) {
      base_level[i] = new_height[i] = start_height[i];
      continue;
    }
    if (is_wet[i]) {  // lakes are handled in carry_downstream
      new_height[i] = start_height[i];
      base_level[i] = filled[i];
      continue;
    }
    double share = second_share[i];
    double foot = (1 - share) * base_level[a] + share * base_level[b];
    double settling = expected_flux[i] / cell_area[i] *
                      (1 - exp(-deposition * cell_area[i] / max_of(discharge[i], cell_area[i])));
    double length = share == 0 ? flow_distance[i] * NARROW_CHANNEL : flow_distance[i];
    double river_power = sqrt(discharge[i]) / length;
    double z = cut_down(i, foot, settling, river_power, dt);

    // Landslides: nothing stands steeper than its material allows.
    z = min_of(z, highest_stable(i, foot, flow_distance[i]));
    if (z > bedrock[i])
      z = max_of(min_of(bedrock[i], z), min_of(z, foot + loose_steepness * flow_distance[i]));

    new_height[i] = z;
    base_level[i] = max_of(z, min_of(base_level[a], base_level[b]));
  }
}

// ---- sweep 2: where the sediment goes -----------------------------------------------------------
// Height of a delta that has grown `reach` meters into a lake, at a point `distance` meters from
// the river mouth: a gentle plain up to the front, then a steep slope under water.
static double delta_height(double limit, double surface, double reach, double distance, double slope) {
  return min_of(limit, surface + (reach - distance) * (distance < reach ? slope : FAN_STEEPNESS));
}

// Lets a delta grow into lake k until it holds `volume`. Returns the volume it really took.
static double grow_delta(int k, double volume) {
  int from = lake_start[k], to = lake_start[k + 1];
  double surface = lake_surface[k], slope = lake_slope[lake_points[to - 1]], deepest = surface;
  for (int c = from; c < to; c++) deepest = min_of(deepest, start_height[lake_points[c]]);

  double low = -(surface - deepest) / FAN_STEEPNESS - 1, high = 2e6;
  for (int round = 0; round < 100; round++) {
    double reach = .5 * (low + high), holds = 0;
    if (high - low < 1e-9 * (1 + fabs(low))) break;
    for (int c = from; c < to; c++) {
      int i = lake_points[c];
      double z = delta_height(base_level[i], surface, reach, inlet_distance[i], slope);
      holds += max_of(0, z - start_height[i]) * cell_area[i];
    }
    if (holds > volume) high = reach;
    else low = reach;
  }

  double taken = 0;
  for (int c = from; c < to; c++) {
    int i = lake_points[c];
    double z = delta_height(base_level[i], surface, low, inlet_distance[i], slope);
    new_height[i] = start_height[i] + max_of(0, z - start_height[i]);
    taken += (new_height[i] - start_height[i]) * cell_area[i];
  }
  return taken;
}

// Settles the sediment of a whole lake. `outlet` is its last point. Returns the sediment that
// flows on from there.
static double settle_in_lake(int k, int outlet, double dt) {
  int from = lake_start[k], to = lake_start[k + 1];
  double volume = lake_load[k] * dt, room = 0, leaving;
  for (int c = from; c < to; c++) {
    int i = lake_points[c];
    room += max_of(0, base_level[i] - start_height[i]) * cell_area[i];
  }

  if (volume >= room) {  // the lake fills up
    for (int c = from; c < to; c++) {
      int i = lake_points[c];
      new_height[i] = max_of(start_height[i], base_level[i]);
    }
    leaving = (volume - room) / dt;
    if (!is_sink[outlet] && leaving * dt > 2 * cell_area[outlet]) note_buried_lake(k, lake_load[k]);
  } else {
    leaving = max_of(0, volume - grow_delta(k, volume)) / dt;
  }

  if (extra_exit[k] >= 0) {
    double change = leaving - extra_load[k];
    extra_load[k] += exit_damping * change;
    leaving = max_of(0, change);
    if (change < 0) new_height[outlet] += change * dt / cell_area[outlet];
  }

  if (is_sink[outlet]) {  // nothing leaves a closed lake: spread the rest over its floor
    double area = 0;
    for (int c = from; c < to; c++) area += cell_area[lake_points[c]];
    double rise = leaving * dt / area;
    if (rise > 2) {
      needs_restart = true;
      known_supply[outlet] = max_of(2 * known_supply[outlet], 1.2 * lake_load[k]);
    }
    for (int c = from; c < to; c++) new_height[lake_points[c]] += rise;
    return 0;
  }
  return leaving;
}

// Ponds that fill up within the step keep their share of the sediment that enters them.
static double settle_in_pond(int pond, double load, double dt) {
  pond_arrived[pond] += load;
  double kept = min_of(load * pond_share[pond], pond_room[pond] / dt - pond_filled[pond]);
  pond_filled[pond] += kept;
  return load - kept;
}

// Returns the sediment that reaches the sea, m3 per year.
static double carry_downstream(double dt, int lakes, int ponds) {
  double to_sea = 0;
  needs_restart = false;
  for (int i = 0; i < point_count; i++) sediment_flux[i] = 0;
  for (int k = 0; k < lakes; k++) lake_load[k] = 0;
  for (int k = 0; k < ponds; k++) pond_filled[k] = pond_arrived[k] = 0;

  for (int o = 0; o < point_count; o++) {
    int i = downstream_order[o], next = receiver1[i];
    double load;
    if (next == i && !is_sink[i]) {
      to_sea += sediment_flux[i];
      continue;
    }
    if (is_wet[i]) {
      int k = lake_of_point[i];
      lake_load[k] += sediment_flux[i];
      if (extra_exit[k] == i) sediment_flux[next] += extra_load[k];
      if (lake_points[lake_start[k + 1] - 1] != i) continue;  // wait for the last point
      load = settle_in_lake(k, i, dt);
      if (is_sink[i]) continue;
    } else {
      load = sediment_flux[i] + (start_height[i] - new_height[i]) * cell_area[i] / dt;
      if (load < 0) {  // more settled than there was: correct the height
        new_height[i] = start_height[i] + sediment_flux[i] * dt / cell_area[i];
        load = 0;
      }
      if (pond_of_point[i] < 0 && pond_of_point[next] >= 0)
        load = settle_in_pond(pond_of_point[next], load, dt);
    }
    sediment_flux[next] += (1 - second_share[i]) * load;
    if (second_share[i] > 0) sediment_flux[receiver2[i]] += second_share[i] * load;
  }

  for (int k = 0; k < ponds; k++) {
    pond_share[k] = pond_arrived[k] > 0 ? min_of(1, pond_room[k] / dt / pond_arrived[k]) : 1;
    double missing = pond_room[k] / dt - pond_filled[k];
    if (missing > 0) to_sea -= missing;
  }
  return to_sea;
}

// ---- getting ready for the sweeps ---------------------------------------------------------------
// Lakes that receive far more sediment than they can hold are filled at once and become ponds.
// Returns false if the step has to start again, because such a lake was thought to evaporate.
static bool fill_ponds(double dt, int tries, int *lakes, int *ponds) {
  int n = point_count;
  double *has_sink = lake_load;  // borrowed: 1 if the lake is closed
  bool start_again = false;
  for (int k = 0; k < *lakes; k++) lake_room[k] = lake_supply[k] = has_sink[k] = 0;
  for (int i = 0; i < n; i++)
    if (is_sink[i] && lake_of_point[i] >= 0) has_sink[lake_of_point[i]] = 1;
  for (int i = 0; i < n; i++) {
    if (is_wet[i]) lake_room[lake_of_point[i]] += (filled[i] - start_height[i]) * cell_area[i];
    else if (is_wet[receiver1[i]]) lake_supply[lake_of_point[receiver1[i]]] += sediment_flux[i];
  }
  for (int k = 0; k < *lakes; k++) {
    pond_of_lake[k] = -1;
    if (has_sink[k] || lake_supply[k] * dt <= 1.5 * lake_room[k]) continue;
    pond_room[*ponds] = lake_room[k];
    pond_share[*ponds] = min_of(1, lake_room[k] / dt / max_of(lake_supply[k], 1e-9));
    pond_of_lake[k] = (*ponds)++;
    if (tries < MAX_TRIES) start_again |= note_buried_lake(k, lake_supply[k]);
  }
  if (start_again) return false;

  if (*ponds) {
    for (int i = 0; i < n; i++)
      if (is_wet[i] && pond_of_lake[lake_of_point[i]] >= 0)
        pond_of_point[i] = pond_of_lake[lake_of_point[i]];
    for (int i = 0; i < n; i++) {
      if (pond_of_point[i] < 0) continue;
      start_height[i] = filled[i];
      is_wet[i] = 0;
    }
    *lakes = group_lakes();
  }
  return true;
}

// Finds for every lake its level, what flows in, the slope of its deltas, and how far each of
// its points is from the river mouths.
static void describe_lakes(int lakes) {
  int n = point_count;
  double *deepest = lake_room, *inflow = lake_load;  // borrowed
  flood_level(start_height, flooded);
  for (int k = 0; k < lakes; k++) {
    lake_surface[k] = inflow[k] = lake_water[k] = 0;
    deepest[k] = -1;
  }
  for (int i = 0; i < n; i++) {
    if (!is_wet[i]) continue;
    int k = lake_of_point[i];
    if (flooded[i] - start_height[i] >= deepest[k]) {
      deepest[k] = flooded[i] - start_height[i];
      lake_surface[k] = flooded[i];
    }
    lake_water[k] += max_of(0, supplied_water[i]);
  }
  for (int i = 0; i < n; i++) {
    if (is_wet[i] || !is_wet[receiver1[i]]) continue;
    int k = lake_of_point[receiver1[i]];
    inflow[k] += sediment_flux[i];
    lake_water[k] += discharge[i];
  }

  // A plain is as steep as its rivers need to carry the sediment on. It changes slowly.
  for (int i = 0; i < n; i++) {
    if (!is_wet[i]) continue;
    int k = lake_of_point[i];
    double needed = deposition * inflow[k] / (loose_erodibility * pow(max_of(lake_water[k], 1), 1.5));
    double slope = min_of(.05, max_of(1e-4, needed));
    lake_slope[i] += .1 * (slope - lake_slope[i]);
  }

  // Shortest way through the water from the mouths of all rivers that bring over 2% of the sediment.
  for (int i = 0; i < n; i++) inlet_distance[i] = NOWHERE;
  queue_length = 0;
  for (int i = 0; i < n; i++) {
    int mouth = receiver1[i];
    if (is_wet[i] || !is_wet[mouth] || !(sediment_flux[i] > .02 * inflow[lake_of_point[mouth]])) continue;
    if (inlet_distance[mouth] > 0) {
      inlet_distance[mouth] = 0;
      queue_push(0, mouth, mouth);
    }
  }
  while (queue_length) {
    QueueItem q = queue_pop();
    int i = q.point;
    if (q.key > inlet_distance[i]) continue;
    FOR_EACH_NEIGHBOUR(i, j) {
      if (!is_wet[j]) continue;
      double distance = q.key + distance_between(i, j);
      if (distance < inlet_distance[j]) {
        inlet_distance[j] = distance;
        queue_push(distance, j, j);
      }
    }
  }
  for (int i = 0; i < n; i++)
    if (inlet_distance[i] > 1e29) inlet_distance[i] = 0;
}

static void find_extra_exits(double dt, int lakes) {
  for (int i = 0; i < point_count; i++) {
    if (!is_wet[i] || is_wet[receiver1[i]] || is_sink[i]) continue;
    int k = lake_of_point[i], exit = extra_exit[k];
    if (exit < 0 || discharge[i] > discharge[exit]) extra_exit[k] = i;
  }
  for (int k = 0; k < lakes; k++) {
    int outlet = lake_outlet[k];
    if (is_sink[outlet] || extra_exit[k] == outlet) extra_exit[k] = -1;
    double room = 0;
    for (int c = lake_start[k]; c < lake_start[k + 1]; c++) {
      int i = lake_points[c];
      room += max_of(0, filled[i] - start_height[i]) * cell_area[i];
    }
    extra_load[k] = max_of(0, lake_load[k] - room / dt);  // lake_load still holds the inflow
  }
}

// ---- the whole step -----------------------------------------------------------------------------
static bool any_evaporation(void) {
  for (int i = 0; i < point_count; i++)
    if (lake_loss[i] > 0) return true;
  return false;
}

static double total_volume(void) {
  double volume = 0;
  for (int i = 0; i < point_count; i++) volume += height[i] * cell_area[i];
  return volume;
}

static double lift_land(double dt) {
  double volume = 0;
  for (int i = 0; i < point_count; i++) {
    double lift = is_outlet[i] ? 0 : uplift_rate[i] * dt;
    height[i] += lift;
    bedrock[i] += lift;
    uplifted[i] += lift;
    start_height[i] = height[i];
    volume += height[i] * cell_area[i];
  }
  return volume;
}

// What each point has set free. Points under water count as zero.
static void note_erosion_supply(double dt) {
  for (int i = 0; i < point_count; i++)
    erosion_supply[i] = filled[i] > start_height[i] + 1e-9
                            ? 0
                            : (start_height[i] - new_height[i]) * cell_area[i] / dt;
}

typedef enum { READY, START_AGAIN, RIVERS_FORM_A_LOOP } Preparation;

static Preparation prepare_sweeps(double dt, int tries, bool evaporating, int *lakes, int *ponds) {
  int n = point_count;
  if (evaporating) {
    balance_lakes(start_height, dt, tries > 0);
  } else {
    for (int i = 0; i < n; i++) {
      is_sink[i] = 0;
      closed_level[i] = -NOWHERE;
      supplied_water[i] = local_water[i];
    }
  }
  flood_sloping(start_height, filled);
  for (int i = 0; i < n; i++) is_wet[i] = filled[i] > start_height[i] + 1e-9;
  if (!route_water(filled)) return RIVERS_FORM_A_LOOP;

  *lakes = group_lakes();
  *ponds = 0;
  for (int i = 0; i < n; i++) pond_of_point[i] = -1;
  if (*lakes && !fill_ponds(dt, tries, lakes, ponds)) return START_AGAIN;
  for (int i = 0; i < n; i++) inlet_distance[i] = 0;
  if (*lakes) describe_lakes(*lakes);
  for (int k = 0; k < *lakes; k++) extra_exit[k] = -1;
  if (evaporating && *lakes) find_extra_exits(dt, *lakes);
  return READY;
}

// Smaller corrections the longer it takes, so that the sweeps cannot swing back and forth.
static double damping(int sweep) { return sweep < 4 ? 1 : sweep < 8 ? .5 : sweep < 16 ? .25 : .1; }

// Repeats both sweeps until no height changes by more than `tolerance`. Returns the number of
// sweeps (max_sweeps + 1 if it did not settle), or 0 if the step has to start again.
static int run_sweeps(double dt, double tolerance, int max_sweeps, int lakes, int ponds, int *tries) {
  int n = point_count, sweep;
  for (int i = 0; i < n; i++) {
    new_height[i] = base_level[i] = last_height[i] = start_height[i];
    expected_flux[i] = sediment_flux[i];
  }
  sediment_outflow = 0;
  for (sweep = 1; sweep <= max_sweeps; sweep++) {
    erode_upstream(dt);
    exit_damping = damping(sweep);
    sediment_outflow = carry_downstream(dt, lakes, ponds);

    double change = 0;
    for (int i = 0; i < n; i++) change = max_of(change, fabs(new_height[i] - last_height[i]));
    bool good_moment = sweep == 1 || change < tolerance || sweep == max_sweeps;
    if (needs_restart && good_moment && (*tries)++ < MAX_TRIES) {
      note_erosion_supply(dt);
      return 0;
    }
    if (change < tolerance) break;
    double part = damping(sweep);
    for (int i = 0; i < n; i++) {
      expected_flux[i] = (1 - part) * expected_flux[i] + part * sediment_flux[i];
      last_height[i] = new_height[i];
    }
  }
  return sweep;
}

static void find_main_receivers(void) {
  for (int i = 0; i < point_count; i++)
    main_receiver[i] = second_share[i] > .5 ? receiver2[i] : receiver1[i];
}

// Takes one step. Returns the number of sweeps, or -1 if the rivers form a loop.
static int single_step(double dt, double tolerance, int max_sweeps) {
  int n = point_count, tries = 0, lakes, ponds, sweeps;
  bool evaporating = any_evaporation();
  double volume_before = lift_land(dt);
  for (int i = 0; i < n; i++) known_supply[i] = 0;

  for (;;) {
    if (tries)
      for (int i = 0; i < n; i++) start_height[i] = height[i];
    Preparation state = prepare_sweeps(dt, tries, evaporating, &lakes, &ponds);
    if (state == RIVERS_FORM_A_LOOP) return -1;
    if (state == START_AGAIN) {
      tries++;
      continue;
    }
    sweeps = run_sweeps(dt, tolerance, max_sweeps, lakes, ponds, &tries);
    if (sweeps) break;
  }

  for (int i = 0; i < n; i++) {
    height[i] = new_height[i];
    bedrock[i] = min_of(bedrock[i], height[i]);
  }
  volume_error = fabs((total_volume() - volume_before) / dt + sediment_outflow) /
                 max_of(fabs(sediment_outflow), 1);
  find_main_receivers();
  note_erosion_supply(dt);

  // Lakes on the new land, for the map. The discharge of the step itself is kept.
  double *kept_discharge = last_height;
  memcpy(kept_discharge, discharge, sizeof(double) * n);
  for (int i = 0; i < n; i++) known_supply[i] = 0;
  balance_lakes(height, dt, false);
  memcpy(discharge, kept_discharge, sizeof(double) * n);

  restarts = tries;
  model_time += dt;
  return sweeps;
}

// A point that rose far above all its neighbours: a sign that a lake did not settle.
static bool has_lone_spike(const double *height_before) {
  for (int i = 0; i < point_count; i++) {
    if (!(height[i] - height_before[i] > 40)) continue;
    double highest_neighbour = -NOWHERE;
    FOR_EACH_NEIGHBOUR(i, j) highest_neighbour = max_of(highest_neighbour, height[j]);
    if (height[i] > highest_neighbour + 40) return true;
  }
  return false;
}

// Takes a step. If it does not settle or leaves a spike, it is repeated as two shorter ones.
// Only lakes that evaporate need this.
static int step_or_halve(double dt, double tolerance, int max_sweeps, int depth) {
  if (!any_evaporation() || depth >= 5) return single_step(dt, tolerance, max_sweeps);

  double *state[] = {height, bedrock, uplifted, sediment_flux, lake_slope, erosion_supply};
  enum { STATES = sizeof(state) / sizeof(*state) };
  size_t n = point_count;
  double *saved = malloc(sizeof(double) * STATES * n), saved_time = model_time;
  for (int k = 0; k < STATES; k++) memcpy(saved + k * n, state[k], sizeof(double) * n);

  int sweeps = single_step(dt, tolerance, max_sweeps);
  if (sweeps >= 0 && (sweeps > max_sweeps || has_lone_spike(saved))) {
    for (int k = 0; k < STATES; k++) memcpy(state[k], saved + k * n, sizeof(double) * n);
    model_time = saved_time;
    halvings++;
    tolerance = max_of(.004, tolerance / 2);
    sweeps = step_or_halve(dt / 2, tolerance, max_sweeps, depth + 1);
    double first_outflow = sediment_outflow, first_error = volume_error;
    if (sweeps >= 0) {
      int more = step_or_halve(dt / 2, tolerance, max_sweeps, depth + 1);
      sweeps = more < 0 ? more : sweeps + more;
      sediment_outflow = (first_outflow + sediment_outflow) / 2;
      volume_error = max_of(first_error, volume_error);
    }
  }
  free(saved);
  return sweeps;
}

// Moves the land dt years ahead. Call rain() before. Returns the number of sweeps, or -1.
EXPORTED(step) int step(double dt, double tolerance, int max_sweeps) {
  halvings = 0;
  return step_or_halve(dt, tolerance, max_sweeps, 0);
}

// Updates rivers and lakes without moving time, for example after painting.
EXPORTED(refresh) void refresh(void) {
  balance_lakes(height, 1, false);
  flood_sloping(height, filled);
  route_water(filled);
  find_main_receivers();
}
