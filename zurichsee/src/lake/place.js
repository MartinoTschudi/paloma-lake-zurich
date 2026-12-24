// Where the lake sits in the world of the game, and the way back to Swiss and global coordinates.
export const E0 = 2692000, N0 = 1236000;          // LV95 of the world origin, m
export const LEVEL = 405.90;                      // mean lake level, m above sea (LN02): y = 0
export const EARTH = 6371000, BEND = 1.15;        // m; light follows the earth's curve a little, so far hills sink less
export const BOX = { x0: -9400, x1: 12600, z0: -11100, z1: 8500 };   // around the lower lake
export const toWorld = (E, N) => [E - E0, N0 - N];
export const toLV95 = (x, z) => [E0 + x, N0 - z];
// swisstopo's approximate formulas, good to about a metre.
export function lv95ToWgs84(E, N) {
  const y = (E - 2600000) / 1e6, x = (N - 1200000) / 1e6;
  const lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y * y * y;
  const lat = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x * x * x;
  return [lat * 100 / 36, lon * 100 / 36];
}
export function wgs84ToLv95(lat, lon) {
  const p = (lat * 3600 - 169028.66) / 10000, l = (lon * 3600 - 26782.5) / 10000;
  return [2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l * l * l, 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p * p * p];
}
export const worldToWgs84 = (x, z) => lv95ToWgs84(...toLV95(x, z));
