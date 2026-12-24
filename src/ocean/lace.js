// The static pattern of the sea, drawn once on the GPU: r foam lace, spread so that each value 0..1 covers the same
// area; g its square; b gust noise with mean 0 and variance 1. Tileable.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';

export const LACE_SIZE = 512;
const CELLS = [9, 23, 57, 131], WARP = [5, 14, 37], GUST = [3, 6, 13, 27, 54, 107], WIDTH = 256;
// Share of the pattern below each raw value, from RAW_0 to RAW_1 in 64 steps, and the statistics of the raw gust noise.
// Measured once by sorting the finished pattern; they belong to the seed and the numbers above.
const RAW_0 = -1.0183518, RAW_1 = 4.0603833, GUST_MEAN = 0.03158705, GUST_SD = 0.61423205;
const SHARE = [0, 0, 0.0001, 0.0002, 0.0004, 0.0006, 0.0011, 0.0019, 0.003, 0.0047, 0.0071, 0.0108, 0.0159, 0.0231, 0.0324, 0.045, 0.0611, 0.0811, 0.107, 0.1389, 0.1748, 0.2154, 0.2605, 0.3091, 0.3609, 0.4148, 0.4684, 0.5231, 0.5764, 0.6276, 0.6761, 0.7212,
  0.7633, 0.8009, 0.8343, 0.8632, 0.8883, 0.9095, 0.9276, 0.9424, 0.9547, 0.9643, 0.9722, 0.9782, 0.983, 0.9869, 0.9898, 0.9922, 0.994, 0.9955, 0.9965, 0.9975, 0.9981, 0.9987, 0.9991, 0.9993, 0.9996, 0.9997, 0.9998, 0.9999, 0.9999, 1, 1, 1, 1];
const f = x => { const s = String(x); return /[.e]/.test(s) ? s : s + '.0'; };

export function makeLace(renderer, anisotropy) {
  let s = 77123; const rnd = () => { s = Math.imul(s ^ (s >>> 15), 0x2C1B3C6D); s = Math.imul(s ^ (s >>> 12), 0x297A2D39); s ^= s >>> 15; return (s >>> 0) / 4294967296; };
  // Random numbers of all grids one after the other: bubble centres and sizes, then the lattices of the noises.
  const at = [], sum = (a, k) => a.reduce((x, n) => x + n * n * k, 0), total = sum(CELLS, 1) + sum(WARP, 1) + sum(GUST, 1), height = Math.ceil(total / WIDTH), v = new Float32Array(WIDTH * height * 4); let o = 0;
  for (const n of CELLS) { at.push(o); for (let i = 0; i < n * n; i++, o++) { v[4 * o] = rnd(); v[4 * o + 1] = rnd(); v[4 * o + 2] = rnd(); } }
  for (const n of WARP) { at.push(o); for (let c = 0; c < 2; c++) for (let i = 0; i < n * n; i++) v[4 * (o + i) + c] = rnd() * 2 - 1; o += n * n; }
  for (const n of GUST) { at.push(o); for (let i = 0; i < n * n; i++, o++) v[4 * o] = rnd() * 2 - 1; }
  const random = new THREE.DataTexture(v, WIDTH, height, THREE.RGBAFormat, THREE.FloatType); random.needsUpdate = true;
  const pass = new Pass(/* glsl */`uniform sampler2D uRandom; out vec4 o; const float SHARE[65] = float[65](${SHARE.map(f).join(', ')});
vec4 pick(int from, int n, ivec2 c) { c = (c + n) % n; int i = from + c.y * n + c.x; return texelFetch(uRandom, ivec2(i & ${WIDTH - 1}, i / ${WIDTH}), 0); }
vec2 noise(int from, int n, vec2 uv) {
  vec2 q = uv * float(n), c = floor(q), a = q - c, w = a * a * a * (a * (a * 6.0 - 15.0) + 10.0); ivec2 i = ivec2(c);
  return mix(mix(pick(from, n, i).xy, pick(from, n, i + ivec2(1, 0)).xy, w.x), mix(pick(from, n, i + ivec2(0, 1)).xy, pick(from, n, i + ivec2(1, 1)).xy, w.x), w.y);
}
// Distance to the wall between bubbles, normalised by cell size: 0 on a wall.
float wall(int from, int n, vec2 uv) {
  vec2 q = uv * float(n), c = floor(q); float a = 9.0, b = 9.0;
  for (int j = -1; j < 2; j++) for (int i = -1; i < 2; i++) { vec2 e = vec2(i, j); vec3 r = pick(from, n, ivec2(c + e)).xyz; float d = length(c + e + r.xy - q) - 0.25 * r.z; if (d < a) { b = a; a = d; } else b = min(b, d); }
  return max(0.0, b - a);
}
void main() {
  vec2 uv = vUv, shift = vec2(0.0), w; float low = 0.0, g = 0.0, l = 0.0;
${WARP.map((n, i) => `  w = noise(${at[4 + i]}, ${n}, vUv); shift += w * ${f(0.16 * 2.2 / n)}; low += w.x * w.y;`).join('\n')}
${GUST.map((n, i) => `  g += ${f(0.62 ** i)} * noise(${at[7 + i]}, ${n}, vUv).x;`).join('\n')}
  uv = fract(vUv + shift);
${CELLS.map((n, i) => `  l += ${f(0.8 ** i)} * exp(-5.0 * wall(${at[i]}, ${n}, uv));`).join('\n')}
  float x = clamp((l + 1.1 * low - ${f(RAW_0)}) * ${f(64 / (RAW_1 - RAW_0))}, 0.0, 63.999); int i = int(x); float r = mix(SHARE[i], SHARE[i + 1], x - float(i));
  o = vec4(r, r * r, (g - ${f(GUST_MEAN)}) * ${f(1 / GUST_SD)}, 1.0);
}`, { uRandom: { value: random } });
  const t = target(LACE_SIZE, LACE_SIZE, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true, anisotropy });
  pass.render(renderer, t); pass.dispose(); random.dispose(); return t;
}
