// Lakes that lose water by evaporation: how much water stays in each, and how high does it stand?
//
// The method resembles Fill-Spill-Merge (Barnes et al. 2020, 2021), with evaporation added.
// Every hollow of the land is described by a tree. The leaves are the single hollows. Where two
// neighbouring hollows are both full to the pass between them, they become one larger hollow, the
// parent of both. Water is poured in at the lowest point of each leaf:
//
//   1. A hollow keeps as much water as can evaporate from its surface when it is full.
//   2. What is left spills over the pass into the neighbour.
//   3. If the neighbour is full too, the two merge, and filling goes on in the parent.
//   4. What finds no place in the end reaches the sea.
//
// A hollow that never fills up is a closed lake. Its level is where evaporation equals inflow.
// Hollow number 0 stands for the sea.
#include "model.h"

double water_budget_error;
int *is_sink, *lake_kind;
double *closed_level, *water_level, *lake_loss, *known_supply, *erosion_supply;

typedef enum {
  FILLING = 0,        // has room for more water
  FULL = 1,           // overflows
  CLOSED = -1,        // final: a lake without outflow
  CLOSED_LEVELLED = -2  // the same, and the height that its sediment reaches is known
} HollowState;

typedef struct {
  // shape of the tree
  int parent, child_a, child_b;  // -1 or 0 if there is none
  int root;                      // the largest hollow around this one
  int lowest;                    // the lowest mesh point
  int spills_into;               // hollow behind the pass (0: the sea)
  bool opens_to_sea;             // lies below sea level and is connected to the sea
  double spill_height;           // height of the pass

  // measured over the points that are under water when the hollow is full
  double full_loss;              // water that evaporates, as an area
  double area;                   // m2
  double height_sum;             // sum of ground height x area

  // state while filling
  HollowState state;
  int active;                    // the hollow into which this one has merged (union-find)
  double water;                  // water that it keeps, as an area
  double sediment;               // volume that arrives within the step, m3
  bool gets_buried;              // sediment fills it within the step, so nothing can evaporate
  double level;                  // of a closed lake
  double reached;                // helper: height handled so far, later the level incl. sediment
} Hollow;

static Hollow *hollows, *hollows_when_empty;
static int hollow_count, single_count;  // all hollows, and those that are leaves
static int *leaf_of_point;              // the leaf that the water of a point runs into
static int *smallest_hollow;            // the smallest hollow that floods the point, or 0
static int *lowest_point;               // lowest point of each leaf
static int *merged_set, *top_of_set;    // union-find while the tree is built

// Routing on the bare ground, kept for further tries within one step.
static int *ground_receiver1, *ground_receiver2, *ground_order;
static double *ground_share, *ground_discharge;
static double *arriving_sediment;

typedef struct {
  double height;
  int first, second;
} SortedItem;
static SortedItem *items;
static int item_capacity;

void allocate_water_balance(void) {
  int n = point_count;
  is_sink = allocate_ints(n);
  lake_kind = allocate_ints(n);
  closed_level = allocate_doubles(n);
  water_level = allocate_doubles(n);
  lake_loss = allocate_doubles(n);
  known_supply = allocate_doubles(n);
  erosion_supply = allocate_doubles(n);
  arriving_sediment = allocate_doubles(n);
  hollows = allocate(sizeof(Hollow) * (2 * (size_t)n + 2));
  hollows_when_empty = allocate(sizeof(Hollow) * (2 * (size_t)n + 2));
  leaf_of_point = allocate_ints(n);
  smallest_hollow = allocate_ints(n);
  lowest_point = allocate_ints(n + 1);
  merged_set = allocate_ints(2 * n + 2);
  top_of_set = allocate_ints(2 * n + 2);
  ground_receiver1 = allocate_ints(n);
  ground_receiver2 = allocate_ints(n);
  ground_order = allocate_ints(n);
  ground_share = allocate_doubles(n);
  ground_discharge = allocate_doubles(n);
}

bool is_lowest_of_hollow(int point) { return lowest_point[leaf_of_point[point]] == point; }

static void add_item(int *count, double height, int first, int second) {
  if (*count == item_capacity) {
    item_capacity = item_capacity ? 2 * item_capacity : 4096;
    items = realloc(items, item_capacity * sizeof(SortedItem));
  }
  items[(*count)++] = (SortedItem){height, first, second};
}

static int by_height(const void *x, const void *y) {
  double a = ((const SortedItem *)x)->height, b = ((const SortedItem *)y)->height;
  return a < b ? -1 : a > b;
}

static int set_of(int x) {
  while (merged_set[x] != x) {
    merged_set[x] = merged_set[merged_set[x]];
    x = merged_set[x];
  }
  return x;
}

static int active_hollow(int x) {
  while (hollows[x].active != x) {
    hollows[x].active = hollows[hollows[x].active].active;
    x = hollows[x].active;
  }
  return x;
}

static bool drains_to_sea(int hollow) { return hollows[hollows[hollow].root].opens_to_sea; }

// ---- 1. the tree of hollows ---------------------------------------------------------------------
// Numbers the hollows and notes for every point into which one its water runs.
static void find_single_hollows(const double *ground) {
  int n = point_count;
  find_receivers(ground);
  accumulate_water();
  memcpy(ground_receiver1, receiver1, sizeof(int) * n);
  memcpy(ground_receiver2, receiver2, sizeof(int) * n);
  memcpy(ground_order, downstream_order, sizeof(int) * n);
  memcpy(ground_share, second_share, sizeof(double) * n);
  memcpy(ground_discharge, discharge, sizeof(double) * n);

  single_count = 0;
  for (int i = 0; i < n; i++) {
    if (receiver1[i] != i) continue;
    if (is_outlet[i]) {
      leaf_of_point[i] = 0;
    } else {
      lowest_point[++single_count] = i;
      leaf_of_point[i] = single_count;
    }
  }
  if (!single_count) return;
  for (int k = n - 1; k >= 0; k--) {  // from the sea upstream
    int i = downstream_order[k];
    if (receiver1[i] != i) leaf_of_point[i] = leaf_of_point[receiver1[i]];
  }
}

// Joins the hollows two by two, from the lowest pass to the highest.
static void build_tree(const double *ground) {
  int passes = 0;
  for (int i = 0; i < point_count; i++)
    FOR_EACH_NEIGHBOUR(i, j)
      if (j < i && leaf_of_point[i] != leaf_of_point[j])
        add_item(&passes, max_of(ground[i], ground[j]), leaf_of_point[i], leaf_of_point[j]);
  qsort(items, passes, sizeof(SortedItem), by_height);

  hollow_count = single_count + 1;
  for (int d = 0; d < hollow_count; d++) {
    merged_set[d] = top_of_set[d] = d;
    hollows[d] = (Hollow){.parent = -1, .lowest = lowest_point[d], .spill_height = NOWHERE};
  }

  for (int p = 0; p < passes; p++) {
    int a = items[p].first, b = items[p].second;  // the leaves on both sides of the pass
    int set_a = set_of(a), set_b = set_of(b), sea = set_of(0);
    if (set_a == set_b) continue;
    if (set_b != sea && set_a == sea) {  // if one side is the sea, let it be b
      int t = a;
      a = b;
      b = t;
      t = set_a;
      set_a = set_b;
      set_b = t;
    }
    int top_a = top_of_set[set_a];
    hollows[top_a].spill_height = items[p].height;
    hollows[top_a].spills_into = b;

    if (set_b == sea) {
      merged_set[set_a] = sea;
      int behind = 0;
      if (b) {
        behind = b;
        while (hollows[behind].parent >= 0) behind = hollows[behind].parent;
      }
      hollows[top_a].opens_to_sea = items[p].height < .01 && (b == 0 || hollows[behind].opens_to_sea);
    } else {
      int top_b = top_of_set[set_b], joined = hollow_count++;
      hollows[top_b].spill_height = items[p].height;
      hollows[top_b].spills_into = a;
      hollows[top_a].parent = hollows[top_b].parent = joined;
      int low_a = hollows[top_a].lowest, low_b = hollows[top_b].lowest;
      hollows[joined] = (Hollow){.parent = -1,
                                 .child_a = top_a,
                                 .child_b = top_b,
                                 .spill_height = NOWHERE,
                                 .lowest = ground[low_a] < ground[low_b] ? low_a : low_b};
      merged_set[set_b] = set_a;
      top_of_set[set_a] = joined;
    }
  }

  for (int d = hollow_count - 1; d > 0; d--)
    hollows[d].root = hollows[d].parent < 0 ? d : hollows[hollows[d].parent].root;
  hollows[0].root = 0;
}

// Finds the smallest hollow that floods each point, and adds the point to it.
static void measure_hollows(const double *ground) {
  for (int k = point_count - 1; k >= 0; k--) {
    int i = downstream_order[k], d = leaf_of_point[i], next = receiver1[i];
    smallest_hollow[i] = 0;
    if (!d || ground[i] >= hollows[hollows[d].root].spill_height) continue;
    if (next != i && smallest_hollow[next]) d = smallest_hollow[next];
    while (hollows[d].spill_height <= ground[i]) d = hollows[d].parent;
    smallest_hollow[i] = d;
    hollows[d].full_loss += lake_loss[i];
    hollows[d].area += cell_area[i];
    hollows[d].height_sum += cell_area[i] * ground[i];
  }
}

// ---- 2. pouring in the water --------------------------------------------------------------------
// Sediment that rivers bring to each point, estimated from the erosion of the last step.
static void estimate_sediment(void) {
  int n = point_count;
  for (int i = 0; i < n; i++) arriving_sediment[i] = erosion_supply[i];
  for (int k = 0; k < n; k++) {
    int i = ground_order[k];
    if (ground_receiver1[i] == i) continue;
    double load = max_of(0, arriving_sediment[i]);
    arriving_sediment[ground_receiver1[i]] += (1 - ground_share[i]) * load;
    arriving_sediment[ground_receiver2[i]] += ground_share[i] * load;
  }
}

// Adds the parts to the wholes, and finds hollows that sediment fills within the step.
static void prepare_filling(double dt) {
  for (int d = 0; d < hollow_count; d++) {
    Hollow *hollow = &hollows[d];
    hollow->water = hollow->sediment = 0;
    hollow->state = FILLING;
    hollow->active = d;
  }
  for (int d = 1; d < hollow_count; d++) {
    Hollow *hollow = &hollows[d];
    if (d > single_count) {
      const Hollow *a = &hollows[hollow->child_a], *b = &hollows[hollow->child_b];
      hollow->full_loss += a->full_loss + b->full_loss;
      hollow->area += a->area + b->area;
      hollow->height_sum += a->height_sum + b->height_sum;
      hollow->sediment = a->sediment + b->sediment;
    } else {
      int point = lowest_point[d];
      hollow->sediment = max_of(known_supply[point], arriving_sediment[point]) * dt;
    }
  }
  for (int d = 0; d < hollow_count; d++) {
    const Hollow *hollow = &hollows[d];
    double room = hollow->spill_height * hollow->area - hollow->height_sum;
    hollows[d].gets_buried = d && hollow->sediment > room;
  }
}

// Pours the water of every leaf in, and lets it spill and merge until all of it has a place.
static void pour_water(void) {
  double total = 0, to_sea = 0;
  for (int leaf = 1; leaf <= single_count; leaf++) {
    double water = ground_discharge[lowest_point[leaf]];
    total += water;
    if (drains_to_sea(leaf)) {
      to_sea += water;
      continue;
    }
    int d = active_hollow(leaf);
    for (;;) {
      Hollow *hollow = &hollows[d];
      if (hollow->state == FILLING) {
        double capacity = hollow->gets_buried ? 0 : hollow->full_loss;
        hollow->water += water;
        if (hollow->water < capacity) break;  // all of it evaporates here
        water = hollow->water - capacity;
        hollow->water = capacity;
        hollow->state = FULL;
      }
      int parent = hollow->parent, target = hollow->spills_into;
      if (parent < 0) {  // no larger hollow around it: the water leaves over the pass
        if (!target || drains_to_sea(target)) {
          to_sea += water;
          break;
        }
        d = active_hollow(target);
        continue;
      }
      int sibling = hollows[parent].child_a == d ? hollows[parent].child_b : hollows[parent].child_a;
      if (hollows[sibling].state != FILLING) {  // both are full: go on in the larger one
        hollow->active = hollows[sibling].active = parent;
        hollows[parent].water = hollow->water + hollows[sibling].water;
        d = parent;
      } else {
        d = active_hollow(target);
      }
    }
  }

  double kept = 0;
  for (int d = 1; d < hollow_count; d++) {
    hollows[d].level = -NOWHERE;
    if (hollows[d].active == d && !drains_to_sea(d)) kept += hollows[d].water;
  }
  water_budget_error = total > 0 ? fabs(total - to_sea - kept) / total : 0;
}

// ---- 3. how high the closed lakes stand ---------------------------------------------------------
// Goes through the points of each closed lake from the bottom up, until evaporation uses up the
// water. The lake also has to leave room for the sediment of this step.
static void level_closed_lakes(const double *ground) {
  const double UNDECIDED = NOWHERE, NO_WATER = -1e29;
  int count = 0;
  for (int i = 0; i < point_count; i++) {
    if (!smallest_hollow[i]) continue;
    int d = smallest_hollow[i], active = active_hollow(leaf_of_point[i]);
    if (d == active && hollows[active].state == FILLING && !drains_to_sea(active))
      add_item(&count, ground[i], d, i);
  }
  qsort(items, count, sizeof(SortedItem), by_height);

  // Start from what is under water for certain: the full hollows inside this one, if any.
  for (int d = 1; d < hollow_count; d++) {
    Hollow *lake = &hollows[d];
    bool in_use = d <= single_count || hollows[lake->child_a].active != lake->child_a;
    if (lake->active != d || lake->state != FILLING || drains_to_sea(d) || !in_use) continue;
    lake->level = UNDECIDED;
    if (lake->child_a) {
      const Hollow *a = &hollows[lake->child_a], *b = &hollows[lake->child_b];
      lake->height_sum = a->height_sum + b->height_sum;
      lake->area = a->area + b->area;
      lake->full_loss = a->full_loss + b->full_loss;
      lake->reached = a->spill_height;
      if (lake->water < lake->full_loss) lake->level = NO_WATER;
    } else {
      lake->height_sum = lake->area = lake->full_loss = 0;
      lake->reached = ground[lowest_point[d]];
    }
    lake->sediment *= 1.3;  // some reserve, since the supply is an estimate
    lake->state = CLOSED;
  }

  // For closed lakes spill_height now becomes the height up to which sediment fills them.
  for (int k = 0; k < count; k++) {
    Hollow *lake = &hollows[items[k].first];
    int i = items[k].second;
    double z = items[k].height;
    if (lake->level > 1e29 && lake->full_loss + lake_loss[i] > lake->water) {
      double part = min_of(1, max_of(0, (lake->water - lake->full_loss) / lake_loss[i]));
      lake->level = lake->reached + (z - lake->reached) * part;
    }
    if (lake->state == CLOSED && z * lake->area - lake->height_sum >= lake->sediment && lake->area > 0) {
      lake->state = CLOSED_LEVELLED;
      lake->spill_height = min_of(lake->spill_height, (lake->sediment + lake->height_sum) / lake->area);
    }
    lake->full_loss += lake_loss[i];
    if (lake->state == CLOSED) {
      lake->area += cell_area[i];
      lake->height_sum += cell_area[i] * z;
    }
    lake->reached = z;
  }

  for (int d = 1; d < hollow_count; d++) {
    Hollow *lake = &hollows[d];
    if (lake->state != CLOSED && lake->state != CLOSED_LEVELLED) continue;
    if (lake->level > 1e29) lake->level = lake->reached;
    if (lake->state == CLOSED) {
      double filled = lake->area > 0 ? (lake->sediment + lake->height_sum) / lake->area : NOWHERE;
      lake->spill_height = min_of(lake->spill_height, filled);
    }
    lake->reached = max_of(lake->level, lake->spill_height);
    is_sink[lake->lowest] = 1;
    closed_level[lake->lowest] = max_of(lake->reached, ground[lake->lowest] + 1e-6);
  }
}

// ---- 4. the result for every point --------------------------------------------------------------
static void mark_points(const double *ground) {
  for (int i = 0; i < point_count; i++) {
    if (!leaf_of_point[i]) continue;
    int d = active_hollow(leaf_of_point[i]);
    const Hollow *lake = &hollows[d];

    if (lake->state == CLOSED || lake->state == CLOSED_LEVELLED) {
      if (ground[i] < lake->reached) closed_level[i] = max_of(closed_level[i], lake->reached);
      double salt_reaches = lake->level < -1e28 ? lake->reached : lake->level + 3;
      if (ground[i] < lake->level) {
        water_level[i] = lake->level;
        lake_kind[i] = CLOSED_LAKE;
      } else if (smallest_hollow[i] && ground[i] < salt_reaches) {
        lake_kind[i] = SALT_FLAT;
      }
      continue;
    }

    int around = d;
    while (hollows[around].parent >= 0) around = hollows[around].parent;
    if (hollows[around].opens_to_sea) {
      if (ground[i] < hollows[around].spill_height) {
        water_level[i] = hollows[around].spill_height;
        lake_kind[i] = OPEN_SEA;
      }
    } else if (ground[i] < lake->spill_height) {
      water_level[i] = lake->spill_height;
      lake_kind[i] = OVERFLOWING;
      if (!lake->gets_buried) supplied_water[i] -= lake_loss[i];
    }
  }
}

// Works out all lakes. Sets is_sink, closed_level, supplied_water, water_level and lake_kind.
// With same_ground the ground has not changed since the last call, which saves half of the work.
void balance_lakes(const double *ground, double dt, bool same_ground) {
  for (int i = 0; i < point_count; i++) {
    is_sink[i] = 0;
    closed_level[i] = -NOWHERE;
    supplied_water[i] = local_water[i];
    lake_kind[i] = DRY_LAND;
    water_level[i] = ground[i];
  }
  if (!same_ground) find_single_hollows(ground);
  if (!single_count) return;

  estimate_sediment();
  if (!same_ground) {
    build_tree(ground);
    measure_hollows(ground);
    memcpy(hollows_when_empty, hollows, sizeof(Hollow) * hollow_count);
  } else {
    memcpy(hollows, hollows_when_empty, sizeof(Hollow) * hollow_count);
  }
  prepare_filling(dt);
  pour_water();
  level_closed_lakes(ground);
  mark_points(ground);
}
