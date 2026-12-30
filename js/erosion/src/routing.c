// Which way water flows, and how much of it passes each point.
#include "model.h"

int *receiver1, *receiver2, *main_receiver, *downstream_order;
double *second_share, *flow_distance, *discharge, *local_water, *supplied_water;
double *flooded;
int *flood_parent;

static int *inflows_left;  // rivers that still have to arrive before a point can be handled
static int *visit_state;   // used by flood_sloping

// The last answer of find_receivers. Only points whose surroundings changed are worked out again.
int routing_is_cached;
static double *cached_surface, *cached_share, *cached_distance;
static int *cached_receiver1, *cached_receiver2, *cached_sink, *has_changed;

void allocate_routing(void) {
  int n = point_count;
  receiver1 = allocate_ints(n);
  receiver2 = allocate_ints(n);
  main_receiver = allocate_ints(n);
  downstream_order = allocate_ints(n);
  second_share = allocate_doubles(n);
  flow_distance = allocate_doubles(n);
  discharge = allocate_doubles(n);
  local_water = allocate_doubles(n);
  supplied_water = allocate_doubles(n);
  flooded = allocate_doubles(n);
  flood_parent = allocate_ints(n);
  inflows_left = allocate_ints(n);
  visit_state = allocate_ints(n);
  cached_surface = allocate_doubles(n);
  cached_share = allocate_doubles(n);
  cached_distance = allocate_doubles(n);
  cached_receiver1 = allocate_ints(n);
  cached_receiver2 = allocate_ints(n);
  cached_sink = allocate_ints(n);
  has_changed = allocate_ints(n);
  routing_is_cached = 0;
}

// ---- queue: a binary heap -----------------------------------------------------------------------
static QueueItem *queue;
static int queue_capacity;
int queue_length;

static bool comes_before(QueueItem a, QueueItem b) {
  return a.key < b.key || (a.key == b.key && a.tie < b.tie);
}

void queue_push(double key, int tie, int point) {
  if (queue_length == queue_capacity) {
    queue_capacity = queue_capacity ? queue_capacity * 2 : 65536;
    queue = realloc(queue, queue_capacity * sizeof(QueueItem));
  }
  QueueItem item = {key, tie, point};
  int slot = queue_length++;
  while (slot) {
    int above = (slot - 1) / 2;
    if (!comes_before(item, queue[above])) break;
    queue[slot] = queue[above];
    slot = above;
  }
  queue[slot] = item;
}

QueueItem queue_pop(void) {
  QueueItem first = queue[0], last = queue[--queue_length];
  int slot = 0;
  for (;;) {
    int child = 2 * slot + 1;
    if (child >= queue_length) break;
    if (child + 1 < queue_length && comes_before(queue[child + 1], queue[child])) child++;
    if (!comes_before(queue[child], last)) break;
    queue[slot] = queue[child];
    slot = child;
  }
  if (queue_length) queue[slot] = last;
  return first;
}

// ---- the steepest way down ----------------------------------------------------------------------
static bool surroundings_unchanged(int i) {
  if (has_changed[i]) return false;
  for (int f = fan_start[i]; f < fan_start[i + 1]; f++)
    if (has_changed[fan_first[f]] | has_changed[fan_second[f]]) return false;
  return true;
}

// Finds the steepest way down from point i. Inside a triangle it can run between two neighbours,
// which then share the water (as in the D-infinity method of Tarboton 1997). A point without a way down is its own receiver.
static void find_steepest_descent(int i, const double *surface) {
  receiver1[i] = receiver2[i] = i;
  second_share[i] = 0;
  flow_distance[i] = 1;
  if (is_outlet[i] || is_sink[i]) return;

  double steepest = 0;
  for (int f = fan_start[i]; f < fan_start[i + 1]; f++) {
    int a = fan_first[f], b = fan_second[f];
    double ax = position[2 * a] - position[2 * i], ay = position[2 * a + 1] - position[2 * i + 1];
    double bx = position[2 * b] - position[2 * i], by = position[2 * b + 1] - position[2 * i + 1];
    double distance_a = sqrt(ax * ax + ay * ay), distance_b = sqrt(bx * bx + by * by);
    double drop_a = surface[i] - surface[a], drop_b = surface[i] - surface[b];

    if (drop_a / distance_a > steepest) {
      steepest = drop_a / distance_a;
      receiver1[i] = receiver2[i] = a;
      second_share[i] = 0;
      flow_distance[i] = distance_a;
    }
    if (drop_b / distance_b > steepest) {
      steepest = drop_b / distance_b;
      receiver1[i] = receiver2[i] = b;
      second_share[i] = 0;
      flow_distance[i] = distance_b;
    }
    if (!(drop_a > 0 && drop_b > 0)) continue;

    // The slope of the triangle itself, and whether it points between a and b.
    double det = ax * by - ay * bx;
    double gx = (drop_a * by - drop_b * ay) / det, gy = (ax * drop_b - bx * drop_a) / det;
    double toward_a = (gx * by - gy * bx) / det, toward_b = (ax * gy - ay * gx) / det;
    if (!(toward_a > 0 && toward_b > 0)) continue;
    double gradient = sqrt(gx * gx + gy * gy);
    if (gradient > steepest) {
      steepest = gradient;
      double share = toward_b / (toward_a + toward_b);
      receiver1[i] = a;
      receiver2[i] = b;
      second_share[i] = share;
      double x = (1 - share) * ax + share * bx, y = (1 - share) * ay + share * by;
      flow_distance[i] = sqrt(x * x + y * y);
    }
  }
}

void find_receivers(const double *surface) {
  int n = point_count;
  if (routing_is_cached)
    for (int i = 0; i < n; i++)
      has_changed[i] = surface[i] != cached_surface[i] || is_sink[i] != cached_sink[i];

  for (int i = 0; i < n; i++) {
    if (routing_is_cached && surroundings_unchanged(i)) {
      receiver1[i] = cached_receiver1[i];
      receiver2[i] = cached_receiver2[i];
      second_share[i] = cached_share[i];
      flow_distance[i] = cached_distance[i];
    } else {
      find_steepest_descent(i, surface);
    }
  }

  size_t doubles = sizeof(double) * n, ints = sizeof(int) * n;
  memcpy(cached_surface, surface, doubles);
  memcpy(cached_share, second_share, doubles);
  memcpy(cached_distance, flow_distance, doubles);
  memcpy(cached_receiver1, receiver1, ints);
  memcpy(cached_receiver2, receiver2, ints);
  memcpy(cached_sink, is_sink, ints);
  routing_is_cached = 1;
}

// ---- filling hollows ----------------------------------------------------------------------------
// Fills every hollow level up to its lowest rim, starting from the sea and moving inland
// (priority-flood, Barnes et al. 2014).
// flood_parent[i] is then the neighbour through which the water of i gets out.
void flood_level(const double *ground, double *level) {
  queue_length = 0;
  int tie = 0;
  for (int i = 0; i < point_count; i++) {
    level[i] = ground[i];
    flood_parent[i] = -1;
    if (is_outlet[i] || is_sink[i]) {
      flood_parent[i] = i;
      if (is_sink[i]) level[i] = max_of(ground[i], closed_level[i]);
      queue_push(level[i], tie++, i);
    }
  }
  while (queue_length) {
    QueueItem q = queue_pop();
    FOR_EACH_NEIGHBOUR(q.point, j) {
      if (flood_parent[j] != -1) continue;
      flood_parent[j] = q.point;
      level[j] = max_of(ground[j], q.key);
      queue_push(level[j], tie++, j);
    }
  }
}

// The same, but the filled surface rises gently inland, with the slope of a river plain
// (lake_slope). Closed lakes stay level.
void flood_sloping(const double *ground, double *level) {
  enum { UNSEEN = 0, SEEN = 1, IN_CLOSED_LAKE = 2 };
  queue_length = 0;
  for (int i = 0; i < point_count; i++) {
    level[i] = ground[i];
    visit_state[i] = is_outlet[i];
    if (is_outlet[i]) {
      queue_push(ground[i], i, i);
    } else if (closed_level[i] > ground[i]) {
      visit_state[i] = IN_CLOSED_LAKE;
      level[i] = closed_level[i];
      queue_push(closed_level[i], i, i);
    }
  }
  while (queue_length) {
    QueueItem q = queue_pop();
    int i = q.point;
    if (q.key > level[i] && !is_outlet[i]) continue;  // a lower way was found meanwhile
    FOR_EACH_NEIGHBOUR(i, j) {
      if (is_outlet[j] || visit_state[j] == IN_CLOSED_LAKE) continue;
      double dx = position[2 * i] - position[2 * j], dy = position[2 * i + 1] - position[2 * j + 1];
      double candidate = max_of(ground[j], q.key + lake_slope[j] * sqrt(dx * dx + dy * dy));
      if (visit_state[j] == UNSEEN || candidate < level[j] - 1e-12) {
        visit_state[j] = SEEN;
        level[j] = candidate;
        queue_push(candidate, j, j);
      }
    }
  }
}

// ---- adding up the water ------------------------------------------------------------------------
// Orders all points downstream and adds up the water on the way. Returns how many points could
// be ordered: fewer than point_count means that the rivers form a loop.
int accumulate_water(void) {
  int n = point_count, done = 0;
  for (int i = 0; i < n; i++) inflows_left[i] = 0;
  for (int i = 0; i < n; i++) {
    if (receiver1[i] == i) continue;
    inflows_left[receiver1[i]]++;
    if (second_share[i] > 0) inflows_left[receiver2[i]]++;
  }
  for (int i = 0; i < n; i++) {
    discharge[i] = supplied_water[i];
    if (!inflows_left[i]) downstream_order[done++] = i;
  }
  for (int k = 0; k < done; k++) {
    int i = downstream_order[k], a = receiver1[i], b = receiver2[i];
    if (a == i) continue;
    discharge[a] += (1 - second_share[i]) * discharge[i];
    if (!--inflows_left[a]) downstream_order[done++] = a;
    if (second_share[i] > 0) {
      discharge[b] += second_share[i] * discharge[i];
      if (!--inflows_left[b]) downstream_order[done++] = b;
    }
  }
  return done;
}

static bool has_dead_end(void) {
  for (int i = 0; i < point_count; i++)
    if (receiver1[i] == i && !is_outlet[i] && !is_sink[i]) return true;
  return false;
}

// Finds directions, order and discharge for a surface. False if the rivers form a loop.
bool route_water(const double *surface) {
  find_receivers(surface);
  if (has_dead_end()) {  // flat places: leave along the way in which flooding reached them
    flood_level(surface, flooded);
    find_receivers(flooded);
    for (int i = 0; i < point_count; i++) {
      if (receiver1[i] != i || is_outlet[i] || is_sink[i]) continue;
      int next = flood_parent[i] < 0 ? i : flood_parent[i];
      receiver1[i] = receiver2[i] = next;
      flow_distance[i] = max_of(1, distance_between(i, next));
    }
  }
  bool complete = accumulate_water() == point_count;
  for (int i = 0; i < point_count; i++) discharge[i] = max_of(discharge[i], .01 * cell_area[i]);
  return complete;
}
