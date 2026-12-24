// The torn-water patterns, drawn once by the GPU at start.
// Every channel is an ORDER, not an opacity: the shader keeps what lies above a threshold that rises with age, so a film opens holes, the holes
// grow into a net of ligaments, the net breaks into beads. That is how a real sheet dies, and it needs no animation frames.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';

const NOISE = /* glsl */`
uint mixbits(uint h) { h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16; return h; }
vec3 hash3(ivec2 p, int s) { uint h = mixbits(uint(p.x) * 0x9E3779B1u ^ mixbits(uint(p.y) * 0x85EBCA77u ^ uint(s) * 0xC2B2AE3Du)); return vec3(h & 1023u, (h >> 10) & 1023u, (h >> 20) & 1023u) / 1023.0; }
ivec2 wrap(ivec2 p, ivec2 n) { return ivec2(p.x - n.x * int(floor(float(p.x) / float(n.x))), p.y - n.y * int(floor(float(p.y) / float(n.y)))); }
// All noises repeat after n cells, so the sheet texture tiles.
float vnoise(vec2 p, ivec2 n, int s) {
  ivec2 i = ivec2(floor(p)); vec2 f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash3(wrap(i, n), s).x, hash3(wrap(i + ivec2(1, 0), n), s).x, f.x), mix(hash3(wrap(i + ivec2(0, 1), n), s).x, hash3(wrap(i + ivec2(1, 1), n), s).x, f.x), f.y);
}
float fbm(vec2 uv, ivec2 n, int s, int oct) { float a = 0.5, r = 0.0, w = 0.0; for (int i = 0; i < oct; i++) { r += a * vnoise(uv * vec2(n), n, s + i * 17); w += a; a *= 0.55; n *= 2; } return r / w; }
// distances to the three nearest cell points, and the hash of the nearest
vec4 cells(vec2 uv, ivec2 n, int s) {
  vec2 p = uv * vec2(n); ivec2 i = ivec2(floor(p)); vec2 f = fract(p); float a = 9.0, b = 9.0, c = 9.0, id = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { ivec2 o = ivec2(x, y); vec3 h = hash3(wrap(i + o, n), s); vec2 d = vec2(o) + h.xy - f; float l = dot(d, d);
    if (l < a) { c = b; b = a; a = l; id = h.z; } else if (l < b) { c = b; b = l; } else if (l < c) c = l; }
  return vec4(sqrt(a), sqrt(b), sqrt(c), id);
}
// Net of ligaments: high where cells meet, highest where three meet (there the beads stay). Holes open at different times.
float net(vec2 uv, ivec2 n, int s) {
  vec4 c = cells(uv, n, s); float edge = 1.0 - smoothstep(0.0, 0.62, c.y - c.x), node = 1.0 - smoothstep(0.0, 0.55, c.z - c.x);
  return 0.16 * c.w + 0.62 * edge * edge + 0.22 * node;
}
// Drops of many sizes. hash decides which vanish first; small ones are far more numerous.
float drops(vec2 uv, ivec2 n, int s, float fill, float stretch) {
  vec2 p = uv * vec2(n); ivec2 i = ivec2(floor(p)); vec2 f = fract(p); float r = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 o = ivec2(x, y); vec3 h = hash3(wrap(i + o, n), s), g = hash3(wrap(i + o, n), s + 91); if (h.z > fill) continue;
    vec2 d = vec2(o) + 0.15 + 0.7 * h.xy - f; float rad = 0.10 + 0.30 * g.x * g.x; d.y /= 1.0 + stretch * g.y;
    r = max(r, (1.0 - smoothstep(rad * 0.55, rad, length(d))) * (0.4 + 0.6 * g.z)); }
  return r;
}`;

// u runs along the hull, v along the jet. One tile is SHEET_TILE metres.
const SHEET_FS = /* glsl */`${NOISE}
out vec4 outColor;
void main() {
  vec2 uv = vUv;
  vec2 w = vec2(fbm(uv, ivec2(5, 3), 1, 5), fbm(uv, ivec2(5, 3), 2, 5)) - 0.5;
  vec2 q = uv + w * vec2(0.09, 0.16); vec2 fine = vec2(vnoise(uv * vec2(60.0, 40.0), ivec2(60, 40), 5), vnoise(uv * vec2(60.0, 40.0), ivec2(60, 40), 6)) - 0.5; q += fine * 0.008;
  float a = net(q, ivec2(15, 5), 3), b = net(q + 0.37, ivec2(34, 13), 4), c = net(q + 0.71, ivec2(80, 34), 7);
  float bead = vnoise(uv * vec2(120.0, 90.0), ivec2(120, 90), 8);
  float film = 0.46 * a + 0.32 * b + 0.22 * c + 0.14 * (bead - 0.5);
  // streaks, not dots: the sheet moves 5 to 15 cm while the shutter is open
  vec2 qs = uv + w * vec2(0.05, 0.03);
  float d = max(max(drops(qs, ivec2(60, 14), 11, 0.30, 1.6), 0.96 * drops(qs + 0.13, ivec2(110, 22), 12, 0.45, 1.2)), max(0.9 * drops(qs + 0.41, ivec2(180, 34), 13, 0.55, 0.8), 0.8 * drops(qs + 0.77, ivec2(260, 60), 14, 0.55, 0.5)));
  float clump = fbm(uv + w * 0.12, ivec2(9, 4), 21, 6);
  float ridge = fbm(vec2(q.x, uv.y), ivec2(64, 6), 31, 4);
  outColor = vec4(clamp((film - 0.12) * 1.75, 0.0, 1.0), d, clamp((clump - 0.5) * 2.1 + 0.5, 0.0, 1.0), clamp((ridge - 0.5) * 2.0 + 0.5, 0.0, 1.0));
}`;

// 4 x 4 outlines of torn pieces (a) and wisps of mist (b). +u is the direction of flight.
const ATLAS_FS = /* glsl */`${NOISE}
out vec4 outColor;
void main() {
  vec2 g = vUv * 4.0; ivec2 cell = ivec2(floor(g)); vec2 t = fract(g), p = t * 2.0 - 1.0; int id = cell.x + cell.y * 4, s = 100 + id * 53; vec3 h = hash3(cell, 9), h2 = hash3(cell, 10);
  const ivec2 N = ivec2(4096);  // far beyond the tile: no repeat inside
  vec2 at = t + vec2(cell) * 7.0 + 3.0;
  vec2 w = vec2(fbm(at / 4096.0, ivec2(4096) * 3, s, 5), fbm(at / 4096.0, ivec2(4096) * 3, s + 1, 5)) - 0.5;
  // Outline: a spindle whose ends dissolve into fingers of different lengths, never a disc or a slab
  float head = mix(-0.05, 0.30, h.x), wide = mix(0.62, 0.95, h.y), ey = (p.y + 0.25 * w.y) / wide;
  float f1 = fbm(vec2(3.7, at.y * 5.0) / 4096.0, ivec2(4096), s + 2, 4), f2 = fbm(vec2(9.1, at.y * 6.0) / 4096.0, ivec2(4096), s + 15, 4);
  float reach = p.x > head ? (1.0 - head) * clamp(1.9 * f1 - 0.25, 0.12, 0.96) : (1.0 + head) * clamp(2.1 * f2 - 0.22, 0.15, 0.97), x = abs(p.x - head) / reach;
  float body = max(1.0 - x * x, 0.0) * max(1.0 - ey * ey, 0.0) - 0.02 - 0.3 * max(max(x, abs(ey)) - 1.0, 0.0), tongues = fbm(vec2(at.x * 0.8, at.y * 4.0) / 4096.0, ivec2(4096), s + 16, 5);
  float frame = smoothstep(0.92, 0.70, abs(p.x)) * smoothstep(0.84, 0.60, abs(p.y));
  float env = clamp(body * 1.3 + (tongues - 0.5) * 1.2 * step(0.0, body), 0.0, 1.0) * frame;
  // mist: warped wisps with holes
  vec2 m = at + w * 0.9; float wisps = fbm((m + 40.0) / 4096.0, ivec2(3) * 4096, s + 11, 7), veil = fbm((m * vec2(0.8, 2.2) + 60.0) / 4096.0, ivec2(3) * 4096, s + 12, 6);
  float r = length(p + w * 0.8); float mist = clamp((wisps - 0.42) * 2.6 + (veil - 0.5) * 1.5 + 0.45 - r * 0.9, 0.0, 1.0) * smoothstep(1.0, 0.55, max(abs(p.x), abs(p.y)));
  outColor = vec4(0.0, 0.0, mist * mist * (3.0 - 2.0 * mist), env * (0.5 + 0.5 * tongues));
}`;

export const SHEET_TILE = 2; // metres
function draw(renderer, fs, size, wrap, anisotropy) {
  const t = target(size, size, { type: THREE.UnsignedByteType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: wrap, wrapT: wrap, generateMipmaps: true, anisotropy: Math.min(anisotropy, renderer.capabilities.getMaxAnisotropy()) });
  const p = new Pass(fs); p.render(renderer, t); p.dispose(); return t;
}
export function makeTextures(renderer, quality) {
  const size = quality === 'high' ? 1024 : 512;
  return { atlas: draw(renderer, ATLAS_FS, size, THREE.ClampToEdgeWrapping, 1), sheet: draw(renderer, SHEET_FS, quality === 'low' ? 512 : 1024, THREE.RepeatWrapping, 2) };
}
