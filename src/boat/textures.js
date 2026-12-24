// Small repeating detail textures, computed once at load. They are textures (not noise in the shader) because mipmaps
// and anisotropic filtering then keep fine grain from shimmering at any distance, for the price of a few fetches.
// Slope channels: rg = height slope / SLOPE_RANGE, a = squared slope. The mips average both, so the shader can turn
// whatever slope the filter removed into roughness (the variance), and a grain keeps its sheen when it is too small to see.
import * as THREE from 'three';

export const SLOPE_RANGE = 2.0;
const N = 512;

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Repeating gradient noise with gx by gy cells, added to `out` with weight w
function addNoise(out, gx, gy, w, rand) {
  const g = new Float32Array(gx * gy * 2);
  for (let i = 0; i < gx * gy; i++) { const a = rand() * Math.PI * 2; g[2 * i] = Math.cos(a); g[2 * i + 1] = Math.sin(a); }
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  for (let y = 0; y < N; y++) {
    const v = (y + 0.5) / N * gy, y0 = Math.floor(v), fy = v - y0, wy = fade(fy), r0 = (y0 % gy) * gx, r1 = ((y0 + 1) % gy) * gx;
    for (let x = 0; x < N; x++) {
      const u = (x + 0.5) / N * gx, x0 = Math.floor(u), fx = u - x0, wx = fade(fx), c0 = x0 % gx, c1 = (x0 + 1) % gx;
      const a = g[2 * (r0 + c0)] * fx + g[2 * (r0 + c0) + 1] * fy, b = g[2 * (r0 + c1)] * (fx - 1) + g[2 * (r0 + c1) + 1] * fy;
      const c = g[2 * (r1 + c0)] * fx + g[2 * (r1 + c0) + 1] * (fy - 1), d = g[2 * (r1 + c1)] * (fx - 1) + g[2 * (r1 + c1) + 1] * (fy - 1);
      out[y * N + x] += w * (a + (b - a) * wx + (c + (d - c) * wx - a - (b - a) * wx) * wy);
    }
  }
}

// Repeating cell pattern: calls put(index, f1, f2, id, dx, dy) with distances in cells to the nearest and second nearest point
function cells(k, jitter, rand, put) {
  const px = new Float32Array(k * k), py = new Float32Array(k * k), id = new Float32Array(k * k);
  for (let i = 0; i < k * k; i++) { px[i] = 0.5 + (rand() - 0.5) * jitter; py[i] = 0.5 + (rand() - 0.5) * jitter; id[i] = rand(); }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = (x + 0.5) / N * k, v = (y + 0.5) / N * k, cx = Math.floor(u), cy = Math.floor(v); let f1 = 9, f2 = 9, best = 0, bx = 0, by = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const c = ((cy + j + k) % k) * k + (cx + i + k) % k, dx = cx + i + px[c] - u, dy = cy + j + py[c] - v, d = dx * dx + dy * dy;
      if (d < f1) { f2 = f1; f1 = d; best = c; bx = dx; by = dy; } else if (d < f2) f2 = d;
    }
    put(y * N + x, Math.sqrt(f1), Math.sqrt(f2), id[best], bx, by);
  }
}

function normalise(h) { let lo = Infinity, hi = -Infinity; for (const v of h) { if (v < lo) lo = v; if (v > hi) hi = v; } const s = 1 / (hi - lo || 1); for (let i = 0; i < h.length; i++) h[i] = (h[i] - lo) * s; return h; }
const byte = v => v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);

// Writes the slope of a repeating height field (height in texels) into rg and its square into a
function writeSlope(data, h, scale) {
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, sx = (h[y * N + (x + 1) % N] - h[y * N + (x + N - 1) % N]) * 0.5 * scale, sy = (h[((y + 1) % N) * N + x] - h[((y + N - 1) % N) * N + x]) * 0.5 * scale;
    data[4 * i] = byte(sx / SLOPE_RANGE * 0.5 + 0.5); data[4 * i + 1] = byte(sy / SLOPE_RANGE * 0.5 + 0.5); data[4 * i + 3] = byte((sx * sx + sy * sy) / (SLOPE_RANGE * SLOPE_RANGE));
  }
}

function texture(data, anisotropy) {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = anisotropy; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return t;
}

export function makeTextures(anisotropy = 8) {
  // grain: embossed vinyl, 26 x 26 pebbles with creases between them. b = height (creases dark)
  const grain = new Uint8Array(N * N * 4), h = new Float32Array(N * N); let r = rng(11);
  cells(26, 0.95, r, (i, f1, f2) => { const e = Math.min((f2 - f1) / 0.32, 1); h[i] = e * (2 - e) * (1 - 0.35 * f1 * f1); });
  const fine = new Float32Array(N * N); addNoise(fine, 128, 128, 0.35, r); addNoise(fine, 37, 41, 0.35, r);
  for (let i = 0; i < h.length; i++) h[i] += 0.35 * fine[i];
  writeSlope(grain, h, 6); normalise(h); for (let i = 0; i < h.length; i++) grain[4 * i + 2] = byte(h[i]);

  // noise: r = soft cloudy patches, g = fine speckle, b = hairline scratches, a = long fibres along u
  const noise = new Uint8Array(N * N * 4); r = rng(23); let f = new Float32Array(N * N);
  addNoise(f, 4, 4, 1, r); addNoise(f, 9, 8, 0.5, r); addNoise(f, 19, 18, 0.27, r); addNoise(f, 41, 40, 0.15, r); normalise(f); for (let i = 0; i < f.length; i++) noise[4 * i] = byte(f[i]);
  f = new Float32Array(N * N); addNoise(f, 128, 128, 1, r); addNoise(f, 200, 190, 0.8, r); normalise(f); for (let i = 0; i < f.length; i++) noise[4 * i + 1] = byte(f[i]);
  f = new Float32Array(N * N);
  for (let s = 0; s < 190; s++) {   // shallow arcs, as from wiping with a gritty cloth
    let x = r() * N, y = r() * N, a = r() * Math.PI * 2; const bend = (r() - 0.5) * 0.012, len = 30 + r() * 190, deep = 0.25 + 0.75 * r() ** 2;
    for (let k = 0; k < len; k++) { x += Math.cos(a); y += Math.sin(a); a += bend; const X = Math.floor(x), Y = Math.floor(y), fx = x - X, fy = y - Y, e = deep * Math.min(1, k / 12, (len - k) / 12);
      for (const [i, j, w] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) { const q = ((Y + j) & (N - 1)) * N + ((X + i) & (N - 1)); f[q] = Math.max(f[q], e * w); } }
  }
  for (let i = 0; i < f.length; i++) noise[4 * i + 2] = byte(f[i]);
  f = new Float32Array(N * N); addNoise(f, 3, 64, 1, r); addNoise(f, 5, 128, 0.8, r); addNoise(f, 9, 256, 0.7, r); normalise(f); for (let i = 0; i < f.length; i++) noise[4 * i + 3] = byte(f[i]);

  // ripple: rounded random waves, used for orange peel, cast surfaces and the sea seen in the hull. b = the bright net that ripples throw
  const ripple = new Uint8Array(N * N * 4); r = rng(37); f = new Float32Array(N * N);
  addNoise(f, 6, 6, 1, r); addNoise(f, 11, 12, 0.6, r); addNoise(f, 23, 22, 0.3, r); addNoise(f, 45, 44, 0.13, r); writeSlope(ripple, f, 16);
  cells(7, 0.9, r, (i, f1, f2) => { const e = Math.max(0, 1 - (f2 - f1) / 0.55); f[i] = e * e * e; }); for (let i = 0; i < f.length; i++) ripple[4 * i + 2] = byte(f[i]);

  // drops: beads of water, one per cell. b = how full the cell is (compare with the wanted amount), rg = slope of the bead
  const drops = new Uint8Array(N * N * 4); r = rng(41);
  cells(22, 0.7, r, (i, f1, f2, id, dx, dy) => {
    const rad = 0.12 + 0.26 * id * id, q = f1 / rad, inside = q < 1, s = inside ? 0.85 * q / Math.sqrt(1.05 - q * q) * 0.42 : 0, n = f1 > 1e-4 ? 1 / f1 : 0;
    const sx = dx * n * s, sy = dy * n * s;   // slope rises towards the middle of the bead, which lies at +dx, +dy
    drops[4 * i] = byte(sx / SLOPE_RANGE * 0.5 + 0.5); drops[4 * i + 1] = byte(sy / SLOPE_RANGE * 0.5 + 0.5);
    drops[4 * i + 2] = inside ? byte(0.2 + 0.8 * ((id * 7.31) % 1)) : 0; drops[4 * i + 3] = byte(inside ? Math.min(1, (1 - q) * rad * 9) : 0);
  });
  const all = { grain, noise, ripple, drops }; for (const k in all) all[k] = texture(all[k], anisotropy);
  return all;
}
