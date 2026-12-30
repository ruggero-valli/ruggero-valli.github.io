// The rock column: layers that can be folded and lifted, and painted bodies that cut through them.
#include "model.h"

double layer_top[MAX_LAYERS];
int layer_rock[MAX_LAYERS + 1];
int layer_boundaries;

// Order of the rocks as in ../world.js: granite, sandstone, marl, limestone.
double rock_softness[ROCK_KINDS] = {.5, 1., 3., .4};
double rock_steepness[ROCK_KINDS];
double loose_steepness;

// Number of the layer that holds height z, measured in the unmoved stack.
static int layer_at(double z) {
  int low = 0, high = layer_boundaries;
  while (low < high) {
    int middle = (low + high) / 2;
    if (layer_top[middle] < z) low = middle + 1;
    else high = middle;
  }
  return low;
}

// The rock just under height z, and through `bottom` the height at which it ends.
int rock_below(int i, double z, double *bottom) {
  bool has_body = body_rock[i] >= 0;
  double in_rock = z - uplifted[i] - 1e-9;  // height as seen by the rock: it moves with the uplift
  if (has_body && in_rock > body_bottom[i] && in_rock <= body_top[i]) {
    *bottom = body_bottom[i] + uplifted[i];
    return body_rock[i];
  }
  double shift = uplifted[i] + layer_shift[i];
  int k = layer_at(z - shift - 1e-9);
  *bottom = k > 0 ? layer_top[k - 1] + shift : -NOWHERE;
  if (has_body && in_rock > body_top[i]) *bottom = max_of(*bottom, body_top[i] + uplifted[i]);
  return layer_rock[k];
}

// The highest point that can stand `distance` away from a valley floor at height `foot`.
// Every layer in between stands at its own steepest angle.
double highest_stable(int i, double foot, double distance) {
  bool has_body = body_rock[i] >= 0;
  double z = foot, shift = uplifted[i] + layer_shift[i];
  for (int round = 0; round < 600; round++) {
    double top = NOWHERE, steepness;
    double in_rock = z - uplifted[i] + 1e-9;
    if (has_body && in_rock >= body_bottom[i] && in_rock < body_top[i]) {
      steepness = rock_steepness[body_rock[i]];
      top = body_top[i] + uplifted[i];
    } else {
      int k = layer_at(z - shift + 1e-9);
      steepness = rock_steepness[layer_rock[k]];
      if (k < layer_boundaries) top = layer_top[k] + shift;
      if (has_body && in_rock < body_bottom[i]) top = min_of(top, body_bottom[i] + uplifted[i]);
    }
    if (z + steepness * distance <= top) return z + steepness * distance;
    distance -= (top - z) / steepness;
    z = top;
  }
  return z;
}
