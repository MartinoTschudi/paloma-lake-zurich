// Seamless noise for the foam: eddies (curl of a potential), two smooth fields, and the equalised lace pattern.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';

export const LACE_SLOPE = 4;      // the slopes are stored as slope / this + 0.5
const rng = seed => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Periodic gradient noise, octaves of `cells`, zero mean and unit rms.
function field(n, cells, gain, random) {
  const out = new Float32Array(n * n); let amp = 1;
  for (const m of cells) { const gx = new Float32Array(m * m), gz = new Float32Array(m * m); for (let i = 0; i < m * m; i++) { const a = 2 * Math.PI * random(); gx[i] = Math.cos(a); gz[i] = Math.sin(a); }
    for (let y = 0, q = 0; y < n; y++) { const v = y * m / n, j = v | 0, fy = v - j, wy = fy * fy * fy * (fy * (fy * 6 - 15) + 10), j0 = j * m, j1 = ((j + 1) % m) * m;
      for (let x = 0; x < n; x++, q++) { const u = x * m / n, i = u | 0, fx = u - i, wx = fx * fx * fx * (fx * (fx * 6 - 15) + 10), i1 = (i + 1) % m;
        const a = gx[j0 + i] * fx + gz[j0 + i] * fy, b = gx[j0 + i1] * (fx - 1) + gz[j0 + i1] * fy, c = gx[j1 + i] * fx + gz[j1 + i] * (fy - 1), d = gx[j1 + i1] * (fx - 1) + gz[j1 + i1] * (fy - 1);
        out[q] += amp * (a + (b - a) * wx + (c - a) * wy + (a - b - c + d) * wx * wy); } }
    amp *= gain; }
  let s = 0, ss = 0; for (const v of out) { s += v; ss += v * v; } s /= n * n; const k = 1 / Math.sqrt(ss / (n * n) - s * s); for (let i = 0; i < out.length; i++) out[i] = (out[i] - s) * k; return out;
}
// xy: divergence-free unit eddies, z and w: independent smooth fields. The tile holds eddies of 1/4 to 1/16 of its size.
export function eddyTexture(seed = 1972, n = 256) {
  const r = rng(seed), psi = field(n, [4, 8, 16], 0.42, r), a = field(n, [6, 12, 24], 0.55, r), b = field(n, [5, 11, 23], 0.55, r), d = new Uint16Array(n * n * 4), half = THREE.DataUtils.toHalfFloat, cx = new Float32Array(n * n), cz = new Float32Array(n * n); let ss = 0;
  for (let y = 0, q = 0; y < n; y++) for (let x = 0; x < n; x++, q++) { cx[q] = psi[((y + 1) % n) * n + x] - psi[((y + n - 1) % n) * n + x]; cz[q] = psi[y * n + (x + n - 1) % n] - psi[y * n + (x + 1) % n]; ss += cx[q] ** 2 + cz[q] ** 2; }
  const k = 1 / Math.sqrt(ss / (n * n)); for (let i = 0; i < n * n; i++) { d[4 * i] = half(cx[i] * k); d[4 * i + 1] = half(cz[i] * k); d[4 * i + 2] = half(a[i]); d[4 * i + 3] = half(b[i]); }
  const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.HalfFloatType, THREE.UVMapping, THREE.RepeatWrapping, THREE.RepeatWrapping, THREE.LinearFilter, THREE.LinearMipmapLinearFilter); t.generateMipmaps = true; t.needsUpdate = true; return t;
}

// Lace: ageing foam opens round holes that grow until only the walls between them are left. That is the distance to the cell
// borders of a Voronoi pattern, here at three sizes and bent by eddies. Values are equalised to a uniform distribution, so
// the threshold 1 - c leaves exactly the share c of the surface white.
const LACE_FS = /* glsl */`
uniform sampler2D uEddy, uCdf; uniform float uFinal, uTile; layout(location = 0) out vec4 outColor;
uvec3 pcg(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
float cells(vec2 uv, float m, uint seed) {                                                     // 1 on the walls, 0 in the middle of a hole
  vec2 p = uv * m, b = floor(p); vec2 best = vec2(0.0); float d1 = 1e9;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec2 g = vec2(i, j), h = vec2(pcg(uvec3(uvec2(mod(b + g, m)), seed)).xy >> 8u) / 16777216.0, r = g + 0.1 + 0.8 * h - (p - b); float d = dot(r, r); if (d < d1) { d1 = d; best = r; } }
  float e = 1e9;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) { vec2 g = vec2(i, j), h = vec2(pcg(uvec3(uvec2(mod(b + g, m)), seed)).xy >> 8u) / 16777216.0, r = g + 0.1 + 0.8 * h - (p - b), k = r - best; if (dot(k, k) > 1e-5) e = min(e, dot(0.5 * (best + r), normalize(k))); }
  return exp(-e * 5.0);
}
// Froth: heaps of bubbles from hand to finger size, round on top with sharp creases between them. Height in m.
float froth(vec2 uv) {
  vec2 q = uv + 0.004 * texture(uEddy, uv.yx * 3.0 + 0.37).xy + 0.0012 * texture(uEddy, uv * 9.0 + 0.23).xy;
  vec4 e = texture(uEddy, uv * 2.0 + 0.61);
  return -(0.046 * cells(q, 23.0, 5u) + 0.022 * cells(q + 0.31, 61.0, 6u) * (1.0 + 0.4 * e.z) + 0.008 * cells(q + 0.13, 151.0, 7u) * (1.0 + 0.4 * e.w)) + 0.02 * e.z;
}
void main() {
  vec4 e1 = texture(uEddy, vUv), e2 = texture(uEddy, vUv.yx * 3.0 + 0.37), e3 = texture(uEddy, vUv * 7.0 + 0.11);
  vec2 q = vUv + 0.019 * e1.xy + 0.0065 * e2.xy + 0.0018 * e3.xy; float patchy = 0.5 + 0.22 * e1.z + 0.12 * e2.w;
  float big = cells(q, 13.0, 1u), mid = cells(q + 0.0022 * e3.yx, 31.0, 2u), small = cells(q, 74.0, 3u), tiny = cells(q, 168.0, 4u);
  // Large holes first in order of age: their walls hold longest, the finer nets inside them go first.
  float net = max(big, max(0.80 * mid + 0.10 * big, max(0.62 * small + 0.14 * mid, 0.46 * tiny + 0.2 * small)));
  float a = 1.55 * net + 0.50 * mid * small + 0.28 * small + 0.20 * tiny + 0.80 * patchy + 0.10 * e3.z;
  vec2 v = vec2(a / 3.5, 0.0);
  if (uFinal > 0.5) v.x = texture(uCdf, vec2(v.x * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).r;
  outColor = vec4(v.x, patchy, 0.0, 0.0);
  if (uFinal > 0.5) { float d = 0.0009, h = froth(vUv); outColor.zw = vec2(froth(vUv + vec2(d, 0.0)) - h, froth(vUv + vec2(0.0, d)) - h) / (d * uTile) / ${LACE_SLOPE.toFixed(1)} + 0.5; }
}`;
// A tiling texture: r lace, g large patches, b and a slope of the froth in x and z. One byte each is plenty.
export function laceTexture(renderer, eddy, n, tile, anisotropy) {
  const U = v => ({ value: v }), m = 256, small = target(m, m), pass = new Pass(LACE_FS, { uEddy: U(eddy), uCdf: U(null), uFinal: U(0), uTile: U(tile) }), px = new Uint16Array(m * m * 4), h = new Float64Array(256);
  pass.render(renderer, small); renderer.readRenderTargetPixels(small, 0, 0, m, m, px);
  for (let i = 0; i < m * m; i++) h[Math.min(255, Math.max(0, Math.round(THREE.DataUtils.fromHalfFloat(px[4 * i]) * 255)))]++;
  const lut = new Uint16Array(256 * 4); for (let i = 0, s = 0; i < 256; i++) { lut[4 * i] = THREE.DataUtils.toHalfFloat((s + 0.5 * h[i]) / (m * m)); s += h[i]; }
  const cdf = new THREE.DataTexture(lut, 256, 1, THREE.RGBAFormat, THREE.HalfFloatType, THREE.UVMapping, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, THREE.LinearFilter, THREE.LinearFilter); cdf.needsUpdate = true;
  const out = target(n, n, { type: THREE.UnsignedByteType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true, anisotropy });
  pass.uniforms.uCdf.value = cdf; pass.uniforms.uFinal.value = 1; pass.render(renderer, out); small.dispose(); cdf.dispose(); pass.dispose(); return out;
}
