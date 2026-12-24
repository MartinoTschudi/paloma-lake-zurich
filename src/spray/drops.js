// Flight of water drops, as plain maths: used by the CPU (birth, landing) and mirrored by the vertex shader. Runs in node.
export const G = 9.81;
const RHO_AIR = 1.22, RHO_WATER = 1000, NU_AIR = 1.5e-5;

// Schiller-Naumann up to Re 1000, then the constant of a sphere. Large drops flatten, which adds about 20 %.
function dragCoefficient(re, d) {
  const cd = re < 1000 ? 24 / re * (1 + 0.15 * Math.pow(re, 0.687)) : 0.44;
  return cd * (1 + 0.2 * Math.min(1, d / 0.004));
}
export function terminalSpeed(r) { // m/s
  const d = 2 * r; let v = 1;
  for (let i = 0; i < 24; i++) v = 0.5 * (v + Math.sqrt(4 / 3 * G * d * RHO_WATER / (RHO_AIR * dragCoefficient(v * d / NU_AIR + 1e-3, d))));
  return v;
}
export function dragDeceleration(r, v) { const d = 2 * r; return 0.75 * dragCoefficient(v * d / NU_AIR + 1e-3, d) * RHO_AIR / RHO_WATER * v * v / d; }

// The shader needs v' = g − k (v − wind), which has a closed solution. Real drag grows faster than v, so k must be taken at a speed typical
// of the flight: SPEED_WEIGHT of the launch speed plus the fall. docs/dev/spray/test-drops.mjs fits the weight against the full equation.
const SPEED_WEIGHT = 0.48;
export function dragRate(r, vRel) { // 1/s
  const v = Math.max(SPEED_WEIGHT * vRel, 0.9 * terminalSpeedFast(r));
  return dragDeceleration(r, v) / v;
}
// terminalSpeed on a log grid from 10 µm to 10 mm, because births call it thousands of times a second
const TN = 64, T0 = Math.log(1e-5), T1 = Math.log(1e-2), table = new Float32Array(TN + 1);
for (let i = 0; i <= TN; i++) table[i] = terminalSpeed(Math.exp(T0 + (T1 - T0) * i / TN));
function terminalSpeedFast(r) {
  const u = Math.min(TN - 1e-3, Math.max(0, (Math.log(r) - T0) / (T1 - T0) * TN)), i = u | 0;
  return table[i] + (table[i + 1] - table[i]) * (u - i);
}

// Closed path: x(t) = x0 + u t + (v0 − u)(1 − e^−kt)/k with u = wind + g/k.
export function heightAfter(y0, vy, k, t) { const u = -G / k; return y0 + u * t + (vy - u) * (1 - Math.exp(-k * t)) / k; }
export function driftAfter(v, w, k, t) { return w * t + (v - w) * (1 - Math.exp(-k * t)) / k; }

// Time until the drop is `drop` metres below its start (negative: above). Newton from the drag-free answer; the path is concave, so the
// iteration comes from the far side and cannot jump to the rising branch. −1 if it never gets there.
export function landingTime(vy, k, drop) {
  const disc = vy * vy + 2 * G * drop; if (disc < 0) return -1;
  let t = (vy + Math.sqrt(disc)) / G * 1.05 + 1e-3; const u = -G / k;
  for (let i = 0; i < 6; i++) {
    const e = Math.exp(-k * t), y = u * t + (vy - u) * (1 - e) / k + drop, v = u + (vy - u) * e;
    if (v >= -1e-3) { t += 0.1; continue; }
    const step = y / v; t -= step; if (Math.abs(step) < 1e-4) break;
  }
  return t > 0 ? t : -1;
}

// Seeded, so a run repeats.
export class Random {
  constructor(seed = 1) { this.s = seed >>> 0 || 1; }
  next() { let t = (this.s = (this.s + 0x6D2B79F5) >>> 0); t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }
}
// Normal deviates from a table: births need five each and Math.log/cos would be most of their cost.
const NN = 4096; export const normals = new Float32Array(NN);
{ const r = new Random(977); for (let i = 0; i < NN; i += 2) { const a = Math.sqrt(-2 * Math.log(1 - r.next())), b = 6.283185307 * r.next(); normals[i] = Math.max(-3, Math.min(3, a * Math.cos(b))); normals[i + 1] = Math.max(-3, Math.min(3, a * Math.sin(b))); } }

// Smooth 2D value noise, about −1..1. Spray comes in gusts and clumps: this drives them, in metres along the hull and metres of water passed.
function hash(x, y) { let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0; h = Math.imul(h ^ h >>> 13, 1274126177); return ((h ^ h >>> 16) >>> 0) / 2147483648 - 1; }
export function noise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y); let fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
