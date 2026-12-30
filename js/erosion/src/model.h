// Erosion Lab, simulation core: declarations shared by all files of this folder.
//
// The model follows the height of the land on an irregular triangle mesh:
//
//     d(height)/dt = uplift - K sqrt(Q) S + G Qs / Q
//
//   Q   water that flows through a point        S   slope down to the next point
//   Qs  sediment carried by that water          K   how easily rivers cut the rock
//                                               G   how readily sediment settles
//
// This is the stream power law with a deposition term (Davy and Lague 2009; Yuan et al. 2019).
// Full references for all files are in ../README.md.
//
// Files
//   memory.c         arrays, mesh, and the functions called from outside
//   routing.c        which way water flows, and how much of it passes each point
//   water_balance.c  lakes that lose water by evaporation: how high do they stand?
//   rock.c           which rock lies at a given height, and how steep it can stand
//   erosion.c        one time step: rivers, landslides, sediment, lakes filling up
//   rain.c           temperature, rain, evaporation
//
// Units: m, years. Water amounts are written as an area: the area of land that would supply
// the same water with a runoff of REFERENCE_RUNOFF. All arrays have one entry per mesh point
// unless stated otherwise.
#ifndef MODEL_H
#define MODEL_H

#include <math.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

// Marks the functions that JavaScript (WebAssembly) and Python can call.
#ifdef __wasm__
#define EXPORTED(name) __attribute__((export_name(#name)))
#else
#define EXPORTED(name) __attribute__((visibility("default")))
#endif

#define MAX_LAYERS 256
#define ROCK_KINDS 4
#define SECONDS_PER_YEAR 3.156e7
#define REFERENCE_RUNOFF 300.0  // mm per year
#define NOWHERE 1e30            // a height that is never reached

static inline double max_of(double a, double b) { return a > b ? a : b; }
static inline double min_of(double a, double b) { return a < b ? a : b; }

// ---- mesh ---------------------------------------------------------------------------------------
extern int point_count, triangle_count;
extern double map_width, map_height;
extern double *position;   // x and y of every point, in m (2 numbers per point)
extern int *triangles;     // 3 points per triangle
extern double *cell_area;  // land that belongs to a point, m2
extern int *is_outlet;     // 1 where the point lies on a side open to the sea

// The triangles around point i are entries fan_start[i] to fan_start[i + 1] - 1 of
// fan_first and fan_second, which hold the two other corners.
extern int *fan_start, *fan_first, *fan_second;

// Runs the statement for every neighbour j of point i. Inner neighbours come up twice,
// once for each triangle they share with i.
#define FOR_EACH_NEIGHBOUR(i, j)                                                  \
  for (int fan_ = fan_start[i]; fan_ < fan_start[(i) + 1]; fan_++)                \
    for (int side_ = 0, j;                                                        \
         side_ < 2 && ((j = side_ ? fan_second[fan_] : fan_first[fan_]), 1); side_++)

double distance_between(int i, int j);

// ---- the land -----------------------------------------------------------------------------------
extern double *height;         // of the ground, m above sea level
extern double *bedrock;        // height of the top of the solid rock; loose sediment lies above it
extern double *uplift_rate;    // m per year
extern double *uplifted;       // how far the rock has been lifted since the start, m
extern double *layer_shift;    // how far folds and faults move the layers up or down, m
extern int *body_rock;         // kind of rock of a painted body, or -1
extern double *body_bottom, *body_top;  // where that body begins and ends (height minus uplift)
extern double model_time;      // years

// Rock layers from the bottom up: layer k reaches up to layer_top[k], the last one has no top.
extern double layer_top[MAX_LAYERS];
extern int layer_rock[MAX_LAYERS + 1];
extern int layer_boundaries;   // number of boundaries = number of layers - 1

// ---- water --------------------------------------------------------------------------------------
extern double *rainfall, *runoff;      // mm per year
extern double *local_water;        // runoff of the point's own cell, as an area
extern double *supplied_water;     // the same, less what a lake there loses to the air
extern double *lake_loss;          // extra evaporation if the cell were a lake, as an area
extern double *discharge;          // all water that passes the point, as an area
extern double *water_level;        // height of the lake or sea surface, or of the ground
enum LakeKind { DRY_LAND = 0, OVERFLOWING = 1, CLOSED_LAKE = 2, SALT_FLAT = 3, OPEN_SEA = 4 };
extern int *lake_kind;

// Water leaves a point toward one or two neighbours: `second_share` of it goes to receiver2.
extern int *receiver1, *receiver2, *main_receiver;
extern double *second_share;
extern double *flow_distance;      // length of the way down, m
extern int *downstream_order;      // all points, each before those it drains to

// Points where water ends because it evaporates there, and the level that the lake reaches.
extern int *is_sink;
extern double *closed_level;       // level of the closed lake over a point, or -1e30

// ---- sediment -----------------------------------------------------------------------------------
extern double *sediment_flux;      // sediment that arrives at a point, m3 per year
extern double *lake_slope;         // slope of the river plain that forms where a lake fills up
extern double *erosion_supply;     // sediment set free at a point in the last step, m3 per year
extern double *known_supply;       // sediment known to reach a closed lake (kept between tries)

// ---- settings -----------------------------------------------------------------------------------
extern double deposition;          // G
extern double rock_erodibility;    // K for rock of hardness 1
extern double loose_erodibility;   // K for loose sediment
extern double rock_softness[ROCK_KINDS];   // factor on K
extern double rock_steepness[ROCK_KINDS];  // steepest stable slope (tangent of the angle)
extern double loose_steepness;

// ---- a queue that always returns the smallest key first -----------------------------------------
typedef struct {
  double key;
  int tie;    // decides between equal keys, so that results never depend on chance
  int point;
} QueueItem;
extern int queue_length;
void queue_push(double key, int tie, int point);
QueueItem queue_pop(void);

// ---- routing.c ----------------------------------------------------------------------------------
extern double *flooded;            // land with all hollows filled level
extern int *flood_parent;          // the next point on the way out of a hollow
extern int routing_is_cached;
void find_receivers(const double *surface);
void flood_level(const double *ground, double *level);
void flood_sloping(const double *ground, double *level);
int accumulate_water(void);
bool route_water(const double *surface);

// ---- water_balance.c ----------------------------------------------------------------------------
extern double water_budget_error;
void balance_lakes(const double *ground, double dt, bool same_ground);
bool is_lowest_of_hollow(int point);

// ---- rock.c -------------------------------------------------------------------------------------
int rock_below(int point, double z, double *bottom);
double highest_stable(int point, double foot, double distance);

// ---- erosion.c ----------------------------------------------------------------------------------
extern double sediment_outflow, volume_error;
extern int restarts, halvings;

// ---- rain.c -------------------------------------------------------------------------------------
extern int grid_columns, grid_rows;        // the rain is worked out on a square grid
extern double grid_cell;
extern double *grid_rain, *grid_runoff;
extern int climate_on;
extern double plain_rain;                  // used when the climate is off
extern double sea_temperature, wind_speed, wind_from, wind_spread, storm_share, storm_updraft;
extern double drop_delay, stability, lake_evaporation;
extern double vapour_depth, condensation, vapour_scale, air_budget_error;
extern int vapour_budget_on;
void allocate_rain_grid(double cell);
void sort_points_into_grid(void);

// ---- memory.c -----------------------------------------------------------------------------------
void *allocate(size_t bytes);              // zeroed, and freed by the next init()
double *allocate_doubles(size_t count);
int *allocate_ints(size_t count);
void allocate_routing(void);
void allocate_water_balance(void);
void allocate_erosion(void);

#endif
