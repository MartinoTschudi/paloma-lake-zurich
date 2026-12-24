// The facade shader. Everything finer than the bare wall is made here, per pixel, from the record of the wall (facade-data.js).
//
// How it stays calm at a distance: every edge is a box filter over the pixel's own patch of wall (cover, bars), so a window two pixels wide has exactly its share of both, and where
// a pixel spans whole windows the wall turns into its true average (far). Nothing is sampled, so nothing can shimmer.
// How it gets its depth: the eye ray is followed behind the wall (reveals, frames, curtains, rooms) and from the railings back to the wall. How it gets its small shadows: the sun ray is followed the same way.
// Light: the layers gather an albedo and the cosine to the sun; both go into ONE call of landLight, the cosine by turning the normal (sunward). Mirror light of the glass is added on top.
export const VERTEX = /* glsl */`
precision highp float; precision highp int;
in vec3 position; in vec3 normal; in vec4 aUvn; in uint aFace;
LAND_VERTEX
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
out vec3 vPos, vUvn; flat out vec3 vN; flat out uint vFace;
void main() {
  vPos = landCurve((modelMatrix * vec4(position, 1.0)).xyz); vUvn = aUvn.xyz * 0.01; vN = normal; vFace = aFace; gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;
// Shadow maps: only what is solid. See-through railings and thin gutters throw no shadow there.
export const DEPTH_VERTEX = /* glsl */`
precision highp float; precision highp int;
in vec3 position; in uint aFace;
LAND_VERTEX
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
void main() { gl_Position = (aFace >> 28u) == 4u ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(landCurve((modelMatrix * vec4(position, 1.0)).xyz), 1.0); }`;
export const DEPTH_FRAGMENT = `precision mediump float; out vec4 o; void main() { o = vec4(1.0); }`;

export const FRAGMENT = /* glsl */`
in vec3 vPos, vUvn; flat in vec3 vN; flat in uint vFace;
layout(location = 0) out vec4 outColor;
uniform highp usampler2D uHouseData; uniform sampler2D uHouseNoise; uniform float uNight, uLamp;
const float PI_H = 3.14159265; const vec3 LUM = vec3(0.25, 0.62, 0.13);
const uint F_SHUTTERS = 1u, F_SURROUND = 2u, F_QUOINS = 4u, F_COURSES = 8u, F_COURSE1 = 16u, F_CORNICE = 32u, F_PIPEL = 64u, F_PIPER = 128u, F_ROUND = 256u, F_SEGMENT = 512u, F_FLOWERS = 1024u, F_FLAT = 2048u, F_RIBBON = 4096u, F_SHOPS = 8192u, F_CROSS = 16384u;
const uint B_SHUTTERS = 8u, B_BALCONY = 16u, B_HOOD = 32u, B_CLOCK = 64u;

uvec4 rec(int a) { return texelFetch(uHouseData, ivec2(a & 1023, a >> 10), 0); }
vec4 tint(uint c) { vec4 v = vec4(uvec4(c, c >> 8u, c >> 16u, c >> 24u) & 255u) / 255.0; return vec4(v.rgb * v.rgb, v.a); }
vec4 dice(uint a, uint b) { uvec4 v = uvec4(a, b, a ^ 0x9E3779B9u, b + 0x7F4A7C15u) * 1664525u + 1013904223u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; v ^= v >> 16u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; return vec4(v >> 8u) / 16777216.0; }

// ---- Exact filtering: the share of a pixel of width w around x ...
float cover(float a, float b, float x, float w) { return clamp((min(x + 0.5 * w, b) - max(x - 0.5 * w, a)) / w, 0.0, 1.0); }                                        // ... that lies between a and b
float cover(vec2 a, vec2 b, vec2 x, vec2 w) { vec2 c = clamp((min(x + 0.5 * w, b) - max(x - 0.5 * w, a)) / w, 0.0, 1.0); return c.x * c.y; }
float barsTo(float x, float T, float on) { float k = floor(x / T + 0.5); return k * on + clamp(x - k * T + 0.5 * on, 0.0, on); }
float bars(float x, float T, float on, float w) { return clamp((barsTo(x + 0.5 * w, T, on) - barsTo(x - 0.5 * w, T, on)) / w, 0.0, 1.0); }                          // ... that lies on bars of width on, centred on every multiple of T
float seen(float size, float w) { return 1.0 - smoothstep(0.35 * size, 0.9 * size, w); }                                                                            // detail of this size still shows

vec2 gDx, gDy;                                    // the pixel's patch of wall
vec4 grain(vec2 p, vec2 size) { return textureGrad(uHouseNoise, p / size, gDx / size, gDy / size); }

// ---- Layers of paint, stone and glass, from the wall outwards
vec3 gD, gS, gE, gG;                              // albedo as the sky lights it, albedo times cosine to the sun, light of its own or mirrored, mirrored sun (still without shadow)
void lay(vec3 c, float sun, float sky, float k) { gD = mix(gD, c * sky, k); gS = mix(gS, c * max(sun, 0.0), k); gE *= 1.0 - k; gG *= 1.0 - k; }
void shade(float sun, float sky) { gD *= sky; gS *= sun; }

// The normal n turned so that its cosine to the sun becomes c: about the vertical if possible, which leaves the light of the sky as it was.
vec3 sunward(vec3 n, float c) {
  float now = dot(n, uLandSun); if (now <= 0.0 || abs(now - c) < 1e-3) return n;
  float h = length(n.xz), l = length(uLandSun.xz), k = (c - n.y * uLandSun.y) / max(h * l, 1e-4);
  if (h > 0.2 && abs(k) <= 1.0) { vec2 d = uLandSun.xz / l, p = vec2(-d.y, d.x); return vec3(h * (d * k + p * (sqrt(1.0 - k * k) * (dot(p, n.xz) < 0.0 ? -1.0 : 1.0))), n.y).xzy; }
  vec3 p = normalize(n - now * uLandSun + vec3(0.0, 1e-3, 0.0)); return normalize(uLandSun * c + p * sqrt(max(1.0 - c * c, 0.0)));
}

// ---- What a window mirrors: the sky, the wooded hills across the lake, and the lake itself. The shore opposite is GENERATED, a soft band of the usual height.
vec3 across(vec3 R, float lod) {
  float ridge = 0.050 + 0.016 * sin(R.x * 6.0 + 1.0) + 0.009 * sin(R.z * 15.0 + R.x * 4.0); vec3 up = skyRadiance(normalize(vec3(R.x, max(abs(R.y), 0.012), R.z)), lod), dome = skyRadiance(vec3(0.0, 1.0, 0.0), 1.0);
  vec3 shore = dome * vec3(0.060, 0.080, 0.065) + up * 0.42, lake = dome * vec3(0.03, 0.055, 0.06) + up * mix(0.55, 0.12, smoothstep(0.0, 0.35, -R.y));
  return R.y > 0.0 ? mix(shore, up, smoothstep(ridge - 0.012, ridge + 0.012, R.y)) : mix(shore, lake, smoothstep(0.0, 0.05, -R.y));
}
// Mirror light of glass for facets that scatter by sigma (slope) around the tilt (T, up). v, s: eye and sun in the wall's own axes.
void glassLight(vec3 T, vec3 N, vec3 v, vec3 s, vec3 V, vec2 tilt, float sigma, float clear, out float F, out vec3 mirror, out vec3 sun) {
  float c = clamp(v.z, 0.0, 1.0), m = 1.0 - c; F = clear + (1.0 - clear) * m * m * m * m * m; vec3 n = normalize(N + T * tilt.x + vec3(0.0, tilt.y, 0.0)); mirror = across(reflect(-V, n), clamp(0.12 + 6.0 * sigma, 0.0, 0.6)); mirror = mix(vec3(dot(mirror, LUM)), mirror, 0.82); sun = vec3(0.0);
  if (s.z > 0.0) { vec3 h = normalize(v + s); vec2 d = h.xy / max(h.z, 0.05) - tilt; float e = dot(d, d) / (2.0 * sigma * sigma); if (e < 12.0) sun = uLandSunColor * (F * exp(-e) / (2.0 * PI_H * sigma * sigma) / (4.0 * h.z * h.z * h.z * h.z * max(c, 0.15))); }
}

// ---- Wall materials: c = colour, k = factor on the cosine to the sun
void material(uint mat, vec2 p, vec2 fp, uint seed, vec2 grid, vec4 near, vec4 wide, inout vec3 c, inout float k) {
  if (mat == 0u) { k *= 1.0 + 0.16 * (near.r - 0.5); c *= 1.0 + 0.06 * (near.g - 0.5); }
  else if (mat == 1u) {                          // brick, 25 x 6.5 cm with 1.2 cm of mortar
    float row = floor(p.y / 0.077), x = p.x + (mod(row, 2.0) < 0.5 ? 0.0 : 0.131); float j = max(bars(p.y, 0.077, 0.012, fp.y), bars(x, 0.262, 0.012, fp.x) * seen(0.077, fp.y) + 0.046 * (1.0 - seen(0.077, fp.y))); vec4 d = dice(uint(int(row) + 4096), uint(int(floor(x / 0.262)) + 4096) ^ seed); float s = seen(0.09, max(fp.x * 0.4, fp.y));
    c *= mix(vec3(1.0), mix(vec3(0.62, 0.60, 0.62), vec3(1.30, 1.22, 1.10), d.x), s * 0.85) * (1.0 + 0.35 * (wide.g - 0.5)); c = mix(c, vec3(0.30, 0.28, 0.25), 0.7 * j); k *= 1.0 - 0.25 * j;
  } else if (mat == 2u) {                        // upright boards with cover strips
    float x = p.x / 0.17, s = seen(0.17, fp.x), g = bars(p.x, 0.17, 0.05, fp.x), e = bars(p.x + 0.03 * 1.0, 0.17, 0.012, fp.x); vec4 d = dice(uint(int(floor(x + 0.5)) + 4096), seed);
    vec4 w = grain(p + d.xy * 7.0, vec2(0.35, 4.5)); c *= mix(1.0, 0.78 + 0.44 * d.x, s) * (0.86 + 0.28 * w.b); c *= 1.0 + 0.10 * g - 0.45 * e;
  } else if (mat == 3u) {                        // cut stone
    float row = floor(p.y / 0.42), x = p.x + (mod(row, 2.0) < 0.5 ? 0.0 : 0.45), j = max(bars(p.y, 0.42, 0.014, fp.y), bars(x, 0.9, 0.014, fp.x)); vec4 d = dice(uint(int(row) + 4096), uint(int(floor(x / 0.9)) + 4096) ^ seed);
    c *= mix(1.0, 0.88 + 0.24 * d.x, seen(0.42, max(fp.x * 0.5, fp.y))) * (1.0 + 0.14 * (near.g - 0.5)); c *= 1.0 - 0.4 * j;
  } else if (mat == 4u) {                        // rubble masonry: rough stones in uneven courses
    float s = seen(0.30, max(fp.x, fp.y)); if (s > 0.0) {
      vec2 q = p / vec2(0.34, 0.20) + (wide.ga - 0.5) * 1.2, id = floor(q), f = q - id; float a = 9.0, b = 9.0; vec4 best = vec4(0.5);
      for (int n = 0; n < 9; n++) { vec2 o = vec2(n % 3, n / 3) - 1.0; vec4 d = dice(uint(int(id.x + o.x) + 4096), uint(int(id.y + o.y) + 4096) ^ seed); vec2 e = o + 0.5 + (d.xy - 0.5) * 0.75 - f; float l = dot(e, e); if (l < a) { b = a; a = l; best = d; } else b = min(b, l); }
      float joint = 1.0 - smoothstep(0.02, 0.10 + 2.0 * fp.y, sqrt(b) - sqrt(a)); c *= mix(vec3(1.0), mix(vec3(0.80, 0.81, 0.82), vec3(1.16, 1.12, 1.04), best.z) * (1.0 - 0.28 * joint) + 0.05 * joint, s); k *= 1.0 + s * 0.35 * (best.w - 0.5);
    } c *= 1.0 + 0.3 * (wide.g - 0.5);
  } else if (mat == 5u) {                        // concrete or stone panels, joints on the window grid
    float j = max(bars(p.x - grid.x, 2.0 * grid.y, 0.016, fp.x), bars(p.y - 0.02, 1.45, 0.016, fp.y)); c *= (1.0 + 0.13 * (wide.g - 0.5) + 0.08 * (near.g - 0.5)) * (1.0 - 0.45 * j);
  } else if (mat == 6u) {                        // profiled sheet metal
    float s = seen(0.25, fp.x), a = sin(p.x * 25.1327); k *= 1.0 + 0.45 * a * s; c *= 1.0 - 0.10 * s * (0.5 - 0.5 * a) - 0.12 * bars(p.y, 3.1, 0.03, fp.y); c *= 0.93 + 0.14 * wide.g;
  } else if (mat == 8u) {                        // shingles
    float row = floor(p.y / 0.13), s = seen(0.13, max(fp.x, fp.y)), x = p.x / 0.09 + dice(uint(int(row) + 4096), seed).x; vec4 d = dice(uint(int(row) + 4096), uint(int(floor(x)) + 4096)); c *= mix(1.0, 0.80 + 0.40 * d.x, s) * (1.0 - 0.38 * bars(p.y, 0.13, 0.022, fp.y)) * (0.9 + 0.2 * wide.g); c *= 1.0 - 0.3 * bars(x, 1.0, 0.08, fp.x / 0.09) * s;
  }
}

// Sun that a flat bar (a.. b, standing out by P) takes from a point of the wall. The shadow is what the bar sweeps along the sun ray; n is where that ray is level with the middle of the bar.
float sweep(vec2 a, vec2 b, float P, vec2 p, vec2 sk, vec2 fp, bool upright) { float n = upright ? (0.5 * (a.x + b.x) - p.x) / (abs(sk.x) < 1e-3 ? 1e-3 : sk.x) : (0.5 * (a.y + b.y) - p.y) / (abs(sk.y) < 1e-3 ? 1e-3 : sk.y); n = clamp(n, 0.0, P); return n > 0.0 ? cover(a, b, p + n * sk, fp + 0.02 * n) : 0.0; }

struct Look { vec2 k, sk, fp; vec3 v, s, V, T, N; uint seed; float dist; };          // k: step along the wall for one metre towards the eye; sk: towards the sun

// Glass in an opening with everything behind it: curtains, the room, lamps in the evening. q: the ray at the glass, seen from the middle of the cell and the floor.
void pane(Look L, vec2 q, vec2 lo, vec2 hi, vec2 room, vec3 roomC, float lit, float cool, float curtains, float clear, float vis, float shop, vec4 h1, vec4 h2, float leaf, float k) {
  if (k < 0.002) return;
  float w = max(L.fp.x, L.fp.y), H = hi.y - lo.y, B = hi.x - lo.x; vec3 dark = roomC * 0.045, glow = vec3(0.0); bool on = h2.x < lit * uNight; vec3 lamp = mix(vec3(1.0, 0.62, 0.27), vec3(0.95, 0.90, 0.80), h2.y < cool ? 1.0 : 0.25 * h2.z) * (0.55 + 0.9 * h2.w);
#if TIER == 2
  float close = 1.0 - smoothstep(0.05, 0.16, w);
  if (close > 0.0) {                              // a real room: the ray runs on to a wall, the floor or the ceiling
    float R = shop > 0.5 ? 6.0 : 3.2 + 2.0 * h1.z; vec2 e = vec2(L.k.x < 0.0 ? 0.5 * room.x : -0.5 * room.x, L.k.y < 0.0 ? room.y - 0.25 : 0.0), t2 = (e - q) / (abs(L.k) + 1e-4) * vec2(L.k.x < 0.0 ? 1.0 : -1.0, L.k.y < 0.0 ? 1.0 : -1.0); float t = min(R, min(t2.x, t2.y));
    vec2 at = q - L.k * t; float side = t == R ? 0.55 : t == t2.x ? 0.62 : L.k.y < 0.0 ? 0.95 : 0.30; vec3 c = mix(roomC, vec3(0.85), t == t2.y && L.k.y < 0.0 ? 0.8 : 0.0) * side;
    if (t == R) { float u = (at.x / room.x + 0.5) * 3.0 + h1.w * 5.0; vec4 d = dice(uint(int(floor(u)) + 512), L.seed ^ uint(h1.x * 4096.0)); float f = fract(u), y = at.y; if (f > 0.12 && f < 0.88) c *= d.x < 0.45 && y < 0.8 + 1.4 * d.y ? mix(vec3(0.25, 0.18, 0.12), vec3(0.55, 0.5, 0.45), d.z) : d.w < 0.35 && y > 1.2 && y < 2.0 ? 0.4 + d.zxy : vec3(1.0); }      // cupboards, pictures
    vec2 l = (q - L.k * (0.45 * R)) - vec2(0.0, room.y - 0.75); float bulb = exp(-dot(l, l) * 45.0);
    dark = mix(dark, c * (0.115 / (1.0 + 0.30 * t * t) + 0.012), close); glow = mix(vec3(0.95) * roomC + 0.25, c * (0.65 + 0.9 / (1.0 + 0.2 * (t - 0.45 * R) * (t - 0.45 * R))) + bulb * 7.0, close);
  } else glow = vec3(0.95) * roomC + 0.25;
#else
  glow = roomC * 0.95 + 0.25;
#endif
  vec3 inS = vec3(0.0);
#if TIER == 0
  if (shop < 0.5 && h1.x < 0.8 * curtains) { dark = mix(dark, vec3(0.70, 0.67, 0.60) * 0.30, 0.55); inS = vec3(0.70, 0.67, 0.60) * (0.22 * vis); }
#else
  if (curtains > 0.0 && shop < 0.5) {
    vec2 c = q - L.k * 0.14; float x = c.x / max(B, 0.1) + 0.5, kind = h1.x, a = 0.0, sheer = 1.0; vec3 cloth = mix(vec3(0.74, 0.71, 0.64), mix(vec3(0.62, 0.52, 0.38), vec3(0.45, 0.50, 0.52), h1.w), h1.z * h1.z * 0.8); float wx = L.fp.x / B;
    if (kind < 0.34) { float e = 0.14 + 0.20 * h1.y; a = 1.0 - cover(e, 1.0 - e, x, wx + 0.01); } else if (kind < 0.58) { a = 0.72; sheer = 0.72; } else if (kind < 0.70) { a = cover(-1.0, lo.y + H * (0.42 + 0.2 * h1.y), c.y, L.fp.y) * 0.85; sheer = 0.85; } else if (kind < 0.80) a = cover(lo.y + H * (0.35 + 0.5 * h1.y), 99.0, c.y, L.fp.y);
    float fold = 1.0 + 0.22 * seen(0.12, L.fp.x) * sin(c.x * 62.0 + 3.0 * sin(c.x * 9.0 + h1.w * 20.0)); a *= curtains; vec3 lightC = cloth * fold; dark = mix(dark, lightC * 0.30, a); inS = lightC * (0.42 * a * vis); glow = mix(glow, cloth * vec3(1.0, 0.9, 0.75) * 0.75 * fold, a * 0.8);
  }
#endif
  if (shop > 0.5) { glow = glow * 1.4 + 0.25; dark *= 2.2;
#if TIER >= 1
    // the display behind the glass: GENERATED goods and stands
    vec2 c = q - L.k * 0.5; float u = c.x / 0.62 + h1.y * 7.0, s = seen(0.45, w), f = fract(u), fw = L.fp.x / 0.62; vec4 d = dice(uint(int(floor(u)) + 512), L.seed ^ uint(h1.w * 65535.0)); float a = d.y < 0.72 ? cover(0.08 + 0.18 * d.w, 0.94 - 0.2 * d.z, f, fw) * cover(lo.y - 0.1, lo.y + 0.25 + 1.25 * d.x * d.x, c.y, L.fp.y) : 0.0;
    vec3 goods = mix(vec3(0.48, 0.44, 0.38), 0.10 + 0.70 * d.zwx, 0.28) * (0.72 + 0.28 * bars(c.y - lo.y, 0.21, 0.15, L.fp.y));
    a = mix(0.22, a, s); goods = mix(vec3(0.38), goods, s); dark = mix(dark, goods * 0.13, a); glow = mix(glow, goods * 2.2, a); inS = goods * (0.45 * a * vis);
#endif
  }
  float F; vec3 m, sun; vec2 mid = vec2(leaf, 0.0), tilt = (h2.zw - 0.5) * 0.017 + vec2(0.0, 0.0); vec4 h3 = dice(L.seed ^ uint(h2.z * 65535.0), uint(int(leaf * 64.0) + 900)); tilt += (h3.xy - 0.5) * 0.010 + (h3.zw - 0.5) * 0.020 * (q - 0.5 * (lo + hi));          // no pane stands quite true, and each is a little bent
  glassLight(L.T, L.N, L.v, L.s, L.V, tilt, 0.0036 + 0.010 * min(w, 1.0), clear, F, m, sun); float through = (1.0 - F) * 0.86;
  gD = mix(gD, dark * through, k); gS = mix(gS, inS * through * max(L.s.z, 0.0), k); gE = mix(gE, m * F + (on ? lamp * glow * through * uLamp : vec3(0.0)), k); gG = mix(gG, min(sun, vec3(900.0)), k);
}

// Opening of a window: rectangle, or with a round or flat arch on top. Share of the pixel inside it; g widens it.
float opening(vec2 p, vec2 lo, vec2 hi, uint arch, float g, vec2 w) {
  float a = cover(lo - g, hi + g, p, w); if (arch == 0u || a == 0.0) return a; float b = 0.5 * (hi.x - lo.x), r = arch == 1u ? b : 0.16 * b, R = (b * b + r * r) / (2.0 * r), y = hi.y - R; if (p.y < y) return a; return a * clamp(0.5 - (length(p - vec2(0.0, y)) - R - g) / max(w.x, w.y), 0.0, 1.0);
}

// The outside of a wall at p (m along it, m above the foot of the house).
void wall(vec2 p, int a, Look L) {
  uvec4 r3 = rec(a + 3), c5 = rec(a + 5), c6 = rec(a + 6); vec4 r0 = uintBitsToFloat(rec(a)), r1 = uintBitsToFloat(rec(a + 1)), r2 = uintBitsToFloat(rec(a + 2)); uvec4 r4 = rec(a + 4), r7 = rec(a + 7);
  float W = r0.x, gy = r0.y, fh = r0.z, g0 = r0.w, bot = r2.y, margin = r2.z, pitch = r2.w, under = min(min(r1.x + r1.y * p.x, r1.z + r1.w * (W - p.x)), r2.x) - p.y, above = p.y - bot;
  int cols = int(r3.x & 255u), rows = int(r3.x >> 8u & 255u); uint mat = r3.x >> 16u & 15u, flags = r3.y & 65535u, seed = r3.z; vec2 size = unpackHalf2x16(r4.x), sd = unpackHalf2x16(r4.y), tb = unpackHalf2x16(r4.z), ph = unpackHalf2x16(r4.w); vec2 fp = L.fp; float w = max(fp.x, fp.y), sun0 = max(L.s.z, 0.0);
  vec4 wallC = tint(c5.x), frameC = tint(c5.y), shutC = tint(c5.z), trimC = tint(c5.w), plinthC = tint(c6.x), blindC = tint(c6.y), doorC = tint(c6.z), roomC = tint(r7.x); float weather = wallC.a, sideX = float(seed & 1023u);

  // ---- the bare wall
  vec4 wide = grain(p + sideX, vec2(9.0, 7.0)), near = grain(p + sideX, vec2(1.1)); vec3 c = wallC.rgb; float k = 1.0; bool sheet = mat == 6u;
  material(mat, p, fp, seed, vec2(margin, pitch), near, wide, c, k);
  float streak = grain(vec2(p.x + sideX + 0.4 * wide.a, p.y * 0.12), vec2(7.3, 3.0)).b, wet = weather * (0.60 * smoothstep(0.50, 0.90, streak) * smoothstep(0.25, 0.7, wide.a) * exp(-max(under - 0.2, 0.0) / 2.2) + 0.42 * exp(-max(above, 0.0) / 0.40) * (0.4 + wide.g) + 0.10 * (wide.g - 0.35));
  c *= 1.0 - max(wet, -0.05) * vec3(0.62, 0.66, 0.72); float shy = 1.0 - 0.30 * exp(-max(under, 0.0) / 0.55) - 0.22 * exp(-max(above, 0.0) / 0.5);
  gD = c * shy; gS = c * k * sun0; gE = gG = vec3(0.0);
  float detail = 1.0 - smoothstep(0.30, 0.62, max(fp.x / max(pitch, 1.0), fp.y / fh)), yy = p.y - gy;

  // ---- stone dressings
  float block = seen(0.4, w);
  if (ph.x > 0.05) { float t = cover(-99.0, ph.x, p.y, fp.y); if (t > 0.0) { vec3 q = plinthC.rgb * (1.0 + 0.25 * (near.g - 0.5) - 0.3 * weather * exp(-max(above, 0.0) / 0.3)); if ((flags & F_QUOINS) != 0u || ph.x > 1.8) q *= 1.0 - 0.32 * max(bars(p.y, 0.36, 0.014, fp.y), bars(p.x + (mod(floor(p.y / 0.36), 2.0) < 0.5 ? 0.0 : 0.4), 0.8, 0.014, fp.x)) * block; lay(q, sun0 * (1.0 + 0.1 * (near.r - 0.5)), shy, t); lay(plinthC.rgb * 1.15, max(L.s.y, 0.0) * 0.8 + 0.2 * sun0, 1.1, cover(ph.x - 0.03, ph.x, p.y, fp.y)); } }
  if ((flags & F_QUOINS) != 0u) { float row = floor(p.y / 0.36), b = (mod(row, 2.0) < 0.5 ? 0.52 : 0.34), e = min(p.x, W - p.x), t = cover(-9.0, mix(0.43, b, block), e, fp.x); if (t > 0.0) { vec4 d = dice(uint(int(row) + 512), seed); lay(trimC.rgb * (1.0 + 0.16 * (d.x - 0.5) * block + 0.12 * (near.g - 0.5)) * (1.0 - 0.38 * bars(p.y, 0.36, 0.016, fp.y)), sun0, shy, t); } }
  if (((flags & (F_COURSES | F_COURSE1)) != 0u) && yy > g0 - 1.2) { float n = max(0.0, floor((yy - g0) / fh + 0.5)), y = yy - g0 - n * fh; if ((flags & F_COURSES) != 0u ? n < float(rows) - 0.5 : n < 0.5) { float drop = clamp(0.07 * L.sk.y, 0.0, 0.9); shade(1.0 - 0.9 * cover(-0.13 - drop, -0.13, y, fp.y + 0.01), 1.0 - 0.18 * cover(-0.35, -0.13, y, fp.y)); lay(trimC.rgb * (1.0 + 0.1 * (near.g - 0.5)), sun0, shy, cover(-0.13, 0.05, y, fp.y)); lay(trimC.rgb, max(L.s.y, 0.0), 1.15, cover(0.02, 0.05, y, fp.y)); } }
  if ((flags & F_CORNICE) != 0u && r1.y < 0.05 && r1.w < 0.05) { lay(trimC.rgb, sun0, 0.80, cover(-0.1, 0.34, under, fp.y)); lay(trimC.rgb * 0.6, sun0 * 0.4, 0.6, cover(0.16, 0.20, under, fp.y) + 0.8 * cover(0.34, 0.37, under, fp.y)); }

  // ---- the grid of windows
  float fj = yy < g0 ? 0.0 : 1.0 + floor((yy - g0) / fh), y = fj < 0.5 ? yy : yy - g0 - (fj - 1.0) * fh, fi = floor((p.x - margin) / pitch), x = p.x - margin - (fi + 0.5) * pitch; int i = int(fi), j = int(fj), n = j * cols + i; bool in_ = i >= 0 && i < cols && j < rows && yy > -0.5;
  float tall = fj < 0.5 ? g0 : fh; float sill = sd.x, depth = sd.y, H = size.y, hw = 0.5 * size.x;
  if (mat == 9u && under > 0.0) {                                       // half-timbering: posts beside the windows and at the ends, beams at each floor, braces in the blank fields
    float t = max(cover(-0.10, 0.10, y, fp.y), cover(tall - 0.10, tall + 0.1, y, fp.y)); t = max(t, max(cover(-1.0, 0.16, p.x, fp.x), cover(W - 0.16, W + 1.0, p.x, fp.x))); if (in_) { t = max(t, bars(abs(x) - hw - 0.07, 99.0, 0.13, fp.x)); t = max(t, bars(y - sill + 0.05, 99.0, 0.12, fp.y)); t = max(t, bars(y - sill - H - 0.05, 99.0, 0.12, fp.y)); float side = 0.5 * pitch - hw - 0.1, f = (abs(x) - hw - 0.1) / max(side, 0.1); if (f > 0.0) t = max(t, bars((mod(fi + fj, 2.0) < 0.5 ? f : 1.0 - f) * tall - y, 99.0, 0.2, fp.y + fp.x * tall / max(side, 0.2))); }
    if (yy > g0 - 0.1 || rows < 2) lay(trimC.rgb * (0.8 + 0.4 * near.b), sun0, 0.95, t * detail + 0.28 * (1.0 - detail));
  }
  float fill = uintBitsToFloat(r7.w);
  if (detail < 1.0 && rows > 0) {                                       // too far for single windows: their average
    float area = size.x * H / (pitch * fh) * fill, t = cover(vec2(margin, gy + sill * 0.6), vec2(W - margin, gy + g0 + float(rows - 1) * fh), p, fp) * smoothstep(-0.4, 1.2, under), g = t * area; { float r = (flags & (F_SHUTTERS | F_SURROUND)) != 0u ? 1.15 : 0.15; shade(1.0 - 0.17 * r * t, 1.0 - 0.13 * r * t); } vec3 d0 = gD, s0 = gS;      // the little shadows of sills, hoods and balconies
    if ((flags & F_SHUTTERS) != 0u) lay(shutC.rgb * 0.8, sun0, 0.95, t * area * 0.9 / max(1.0 - g, 0.1)); if ((flags & F_FLAT) != 0u) shade(1.0 - 0.25 * t, 1.0 - 0.1 * t);
    float F; vec3 m, sun; vec4 h = dice(seed, uint(int(L.N.x * 40.0) + 99)); glassLight(L.T, L.N, L.v, L.s, L.V, (h.xy - 0.5) * 0.012, 0.011, 0.12, F, m, sun); lay(vec3(0.05), sun0 * 0.1, 1.0, g); lay(frameC.rgb, sun0 * 0.8, 0.85, g * (frameC.g > 0.3 ? 0.30 : 0.16)); lay(vec3(0.70, 0.67, 0.60), sun0 * 0.6, 0.35, g * 0.42 * trimC.a); lay(blindC.rgb, sun0 * 0.9, 0.9, g * 0.7 * frameC.a); vec3 warm = mix(vec3(1.0, 0.62, 0.27), vec3(0.95, 0.9, 0.8), plinthC.a);
    gE += g * 0.72 * (m * F + warm * (0.55 * float(r3.y >> 24u) / 255.0 * uNight * uLamp)); gG += g * 0.72 * sun;
    if (detail > 0.0) { d0 = gD; s0 = gS; }
    if (detail <= 0.0) return;
  }
  vec3 farD = gD, farS = gS, farE = gE, farG = gG; if (detail < 1.0) { gD = c * shy; gS = c * k * sun0; gE = gG = vec3(0.0); }
  uint cell = 0u; if (in_) { uint q = rec(a + 8 + (n >> 4))[(n >> 2) & 3]; cell = q >> uint((n & 3) * 8) & 255u; }
  uint kind = cell & 7u;

  // the slab of the balcony above: shadow of the sun, and less sky
  if (in_ && j + 1 < rows && tb.y > 0.0) {
    int m = n + cols; uint q = rec(a + 8 + (m >> 4))[(m >> 2) & 3] >> uint((m & 3) * 8); if ((q & B_BALCONY) != 0u) { float d = max(tall - 0.18 - y, 0.0), e = 1.0; if ((q & 32u) != 0u) e *= smoothstep(-0.1, 0.7, x + 0.5 * pitch); if ((q & 64u) != 0u) e *= smoothstep(-0.1, 0.7, 0.5 * pitch - x); shade(1.0, 1.0 - 0.50 * e * exp(-d / (0.7 * tb.y))); }
    if (L.s.y > 0.02 && sun0 > 0.0) { float t = (tall - 0.18 - y) / L.s.y, out_ = t * L.s.z; int ci = int(floor((p.x + t * L.s.x - margin) / pitch)); if (t > 0.0 && out_ < tb.y + 0.3 && ci >= 0 && ci < cols) { m = (j + 1) * cols + ci; q = rec(a + 8 + (m >> 4))[(m >> 2) & 3] >> uint((m & 3) * 8); if ((q & B_BALCONY) != 0u) { float dz = fp.y * L.s.z / L.s.y; gS *= smoothstep(tb.y - 0.01 - dz, tb.y + 0.01 + dz, out_); } } }
  }
  float slabSun = dot(gS, LUM) / max(dot(gD, LUM) / shy * sun0, 1e-4); slabSun = clamp(slabSun, 0.0, 1.0);

  if (kind != 0u) {
    vec4 h1 = dice(seed, uint(n)), h2 = dice(seed ^ 0xA511E9B3u, uint(n)); uint arch = (flags & F_ROUND) != 0u ? 1u : (flags & F_SEGMENT) != 0u ? 2u : 0u; float shop = 0.0, casements = float(r3.x >> 20u & 15u), nb = float(r3.x >> 24u & 15u), sw = (flags & F_SURROUND) != 0u ? tb.x : 0.0, cross_ = (flags & F_CROSS) != 0u ? 0.70 : 0.0, ribbon = 0.0, clear = mix(0.085, 0.13, blindC.a), fw = 0.045; vec3 fc = frameC.rgb; float hx = 0.0;
    vec2 lo = vec2(-hw, sill), hi = vec2(hw, sill + H);
    if (kind == 2u) { lo.y = 0.05; if (casements > 2.5) casements = 2.0; } else if (kind == 3u) { hw = 0.5 * pitch - 0.24; lo = vec2(-hw, 0.42 + 0.3 * step(0.6, h1.w)); hi = vec2(hw, ph.y); shop = 1.0; casements = hw > 1.2 ? 2.0 : 1.0; nb = 0.0; cross_ = 0.78; arch = 0u; clear = 0.09; fc = doorC.rgb; }
    else if (kind == 4u) { hw = 0.55; lo = vec2(-hw, 0.0); hi = vec2(hw, 2.12); arch = 0u; casements = 1.0; } else if (kind == 5u) { hw = min(0.5 * pitch - 0.15, 2.3); lo = vec2(-hw, 0.0); hi = vec2(hw, ph.y); arch = 0u; } else if (kind == 7u) { hw = 0.38; lo = vec2(-hw, sill + H - 0.95); hi = vec2(hw, sill + H); casements = 1.0; nb = min(nb, 1.0); arch = 0u; cross_ = 0.0; } else if ((flags & F_RIBBON) != 0u) { ribbon = 1.0; lo.x = -0.5 * pitch; hi.x = 0.5 * pitch; casements = 1.0; sw = 0.0; }
    bool clock = kind == 6u && (cell & B_CLOCK) != 0u; vec2 q0 = vec2(x, y);
    if (clock) {                                   // the clock of the church; it shows the sun's own time
      bool dark = (cell & B_HOOD) != 0u; float R = min(0.42 * tall, 0.40 * pitch), rr = length(q0 - vec2(0.0, 0.5 * tall)), e = max(fp.x, fp.y); vec2 d = (q0 - vec2(0.0, 0.5 * tall)) / R; float ring = clamp(0.5 - (rr - R) / e, 0.0, 1.0); vec3 gold = vec3(0.72, 0.50, 0.16), face = dark ? vec3(0.02, 0.03, 0.06) : vec3(0.80, 0.78, 0.72), mark = dark ? gold : vec3(0.05);
      lay(trimC.rgb, sun0, 0.95, clamp(0.5 - (rr - R * 1.10) / e, 0.0, 1.0)); lay(face, sun0, 0.95, ring); float an = atan(d.x, d.y), l = length(d), hour = atan(uLandSun.x, uLandSun.z) * -3.81972 + 13.4, eR = e / R, f = abs(fract(an * 1.909859 + 0.5) - 0.5) / 1.909859 * l; lay(mark, sun0, 1.0, ring * cover(0.74, 0.93, l, eR) * clamp(0.5 - (f - 0.035) / eR, 0.0, 1.0)); lay(gold, sun0, 1.0, ring * cover(0.95, 1.0, l, eR));
      for (int m = 0; m < 2; m++) { float t = (m == 0 ? hour / 12.0 : hour) * 6.2831853, len = m == 0 ? 0.52 : 0.80; vec2 dir = vec2(sin(t), cos(t)); float al = dot(d, dir), ac = abs(d.x * dir.y - d.y * dir.x); lay(mark, sun0, 1.0, ring * cover(-0.14, len, al, eR) * clamp(0.5 - (ac - (m == 0 ? 0.040 : 0.026)) / eR, 0.0, 1.0)); }
    } else {
      vec2 off = L.sk;                             // shift of a shadow for one metre of depth
      // water runs off the ends of the sill and leaves its marks
      float run = weather * 0.34 * smoothstep(0.35, 0.8, streak + 0.25 * near.b) * cover(-hw - 0.12, hw + 0.12, x, fp.x + 0.05) * exp(-max(lo.y - y, 0.0) / 0.55) * step(y, lo.y); shade(1.0 - run, 1.0 - run);
      // stone frame, sill and hood
      if (sw > 0.0 && kind != 5u) { lay(trimC.rgb * (1.0 + 0.12 * (near.g - 0.5)), sun0 * slabSun, 0.97, opening(q0, vec2(lo.x, max(lo.y, 0.02)), hi, arch, sw, fp)); }
      if (kind == 1u && (cell & B_HOOD) != 0u || kind == 2u && (cell & 128u) != 0u) { float y1 = hi.y + sw + 0.02; shade(1.0 - 0.95 * sweep(vec2(-hw - 0.24, y1 + 0.02), vec2(hw + 0.24, y1 + 0.13), 0.13, q0, L.sk, fp + 0.01, false), 1.0 - 0.3 * cover(vec2(-hw - 0.2, y1 - 0.3), vec2(hw + 0.2, y1), q0, fp)); lay(trimC.rgb * 1.05, sun0, 1.0, cover(vec2(-hw - 0.26, y1), vec2(hw + 0.26, y1 + 0.13), q0, fp)); lay(trimC.rgb * 0.75, sun0 * 0.6, 0.8, cover(vec2(-hw - 0.26, y1 + 0.035), vec2(hw + 0.26, y1 + 0.055), q0, fp)); }
      if (lo.y > 0.2 && ribbon < 0.5 && kind != 3u) { float o = hw + sw + 0.05; shade(1.0 - 0.95 * sweep(vec2(-o, lo.y - 0.09), vec2(o, lo.y), 0.07, q0, L.sk, fp + 0.004, false), 1.0); lay(sw > 0.0 ? trimC.rgb : mix(c, vec3(0.55), 0.35), sun0 * slabSun, 1.0, cover(vec2(-o, lo.y - 0.09), vec2(o, lo.y), q0, fp)); lay(sw > 0.0 ? trimC.rgb : vec3(0.55), max(L.s.y, 0.0) * slabSun, 1.1, cover(vec2(-o, lo.y - 0.022), vec2(o, lo.y), q0, fp)); }
      // folding shutters, open against the wall; a few are closed, or only one leaf is
      bool shut = false, one = false, leaves = (cell & B_SHUTTERS) != 0u && kind == 1u; vec3 sc = shutC.rgb * (0.90 + 0.2 * h1.w);
      if (leaves) { shut = h2.z < shutC.a; one = h2.z > 1.0 - 0.35 * shutC.a; float x0 = hw + 0.015 + sw * 0.35, x1 = x0 + min(hw, 0.5 * pitch - hw - 0.03); if (!shut) { if (!one || x < 0.0) shutter(L, vec2(abs(x), y), sign(x), vec2(x0, lo.y + 0.01), vec2(x1, hi.y - 0.01), sc, sun0 * slabSun, slabSun); } }
      // ---- the hole in the wall
      float A = shut ? 0.0 : opening(q0, lo, hi, arch, 0.0, fp); if (ribbon > 0.5) A = cover(lo.y, hi.y, y, fp.y);
      if (A > 0.002) {
#if TIER == 0
        vec2 q = q0; float B = 1.0, vis = 0.75;
#else
        vec2 q = q0 - depth * L.k; float B = opening(q, lo, hi, arch, 0.0, fp); if (ribbon > 0.5) B = cover(lo.y, hi.y, q.y, fp.y);
        if (B < 0.999) {                           // side, head or sill of the reveal, whichever the ray meets first
          vec2 e = vec2((abs(q.x) - hw) / max(abs(L.k.x) * depth, 1e-4), (q.y > hi.y ? q.y - hi.y : lo.y - q.y) / max(abs(L.k.y) * depth, 1e-4)); vec3 rc = sw > 0.0 ? trimC.rgb : c; float t = clamp(1.0 - max(e.x, e.y), 0.0, 1.0); if (ribbon > 0.5) e.x = -1.0;
          if (e.x > e.y) lay(rc, max(-sign(q.x) * L.s.x, 0.0) * slabSun, 0.80 - 0.25 * t, A); else if (q.y > hi.y || arch != 0u && q.y > lo.y) lay(rc, 0.0, 0.52 - 0.15 * t, A); else lay(rc, max(L.s.y, 0.0) * slabSun, 0.95 - 0.2 * t, A);
        }
        vec2 so = q + depth * off; float vis = sun0 > 0.0 ? opening(so, lo, hi, arch, 0.0, fp + 0.012) : 0.0; if (ribbon > 0.5) vis = cover(lo.y, hi.y, so.y, fp.y + 0.012);
#endif
        vis *= slabSun; float AB = A * B;
        if (kind == 4u || kind == 5u) {            // doors: panelled leaf, or boards of a gate
          vec3 dc = doorC.rgb; float t = kind == 5u ? max(bars(q.x, 0.16, 0.012, fp.x), cover(-0.01, 0.01, q.x, fp.x)) : 1.0 - cover(vec2(-hw + 0.12, 0.15), vec2(hw - 0.12, 0.95), q, fp) - cover(vec2(-hw + 0.12, 1.08), vec2(hw - 0.12, 1.98), q, fp); if (mat == 6u || kind == 5u && plinthC.a > 0.5) t = bars(q.y, 0.5, 0.03, fp.y);
          lay(dc * (0.85 + 0.3 * near.b), sun0 * vis, 0.8, AB); lay(dc * 0.72, sun0 * vis * 0.8, 0.7, AB * clamp(t, 0.0, 1.0) * 0.8); bool open_ = (flags & F_SHOPS) != 0u; float dy = open_ ? 0.32 : 1.16;          // shop doors are glass nearly down to the floor
          if (kind == 4u && (open_ || h1.x < 0.6)) pane(L, q, vec2(-hw, dy - 0.08), vec2(hw, 1.98), vec2(pitch, tall), roomC.rgb, open_ ? 0.75 : 0.4, 0.0, 0.0, clear, vis, 0.0, h1, h2, 0.0, AB * cover(vec2(-hw + (open_ ? 0.12 : 0.2), dy), vec2(hw - (open_ ? 0.12 : 0.2), 1.96), q, fp));
        } else if (kind == 6u && (cell & 128u) != 0u) { // sound louvres of the belfry
          float s = bars(q.y, 0.24, 0.10, fp.y); lay(mix(vec3(0.10, 0.085, 0.07), c * 0.4, 0.3), sun0 * vis * (1.0 - s), 0.75 - 0.6 * s, AB);
        } else {
          // sash, casements and glazing bars; the sashes stand a little proud of the glass
          float cw = 2.0 * hw / casements, HH = hi.y - lo.y, my = lo.y + cross_ * HH; vec2 m0 = vec2(lo.x + fw * (1.0 - 0.6 * ribbon), lo.y + 0.055), m1 = vec2(hi.x - fw * (1.0 - 0.6 * ribbon), hi.y - fw);
          float g = arch == 0u ? cover(m0, m1, q, fp) : opening(q, lo, hi, arch, -fw, fp); if (casements > 1.5) g *= 1.0 - bars(q.x - lo.x, cw, 2.0 * fw + 0.012, fp.x); if (cross_ > 0.0) g *= 1.0 - cover(my - 0.04, my + 0.04, q.y, fp.y);
          if (nb > 0.5) { float hh = cross_ > 0.0 ? my - lo.y : HH; if (q.y < lo.y + hh) g *= 1.0 - bars(q.y - lo.y, hh / (nb + 1.0), 0.030, fp.y); } if (nb > 2.5) g *= 1.0 - bars(q.x - lo.x, cw / 2.0, 0.026, fp.x);
          lay(fc, sun0 * vis, 0.82, AB);
          float leaf = floor((q.x - lo.x) / cw) + fi * 7.0; vec2 plo = lo, phi = hi;
          pane(L, q, lo, hi, vec2(pitch, tall), roomC.rgb, shop > 0.5 ? 0.75 : float(r3.y >> 24u) / 255.0, plinthC.a, trimC.a, clear, vis, shop, h1, h2, leaf, AB * g);
#if TIER == 2
          if (w < 0.03) {                          // inner edges of the sashes, seen from the side, and their shadow on the glass
            vec2 q2 = q - 0.035 * L.k; float g2 = arch == 0u ? cover(m0, m1, q2, fp) : opening(q2, lo, hi, arch, -fw, fp); if (casements > 1.5) g2 *= 1.0 - bars(q2.x - lo.x, cw, 2.0 * fw + 0.012, fp.x); lay(fc * 0.8, sun0 * vis * 0.35, 0.6, AB * g * (1.0 - g2) * (1.0 - smoothstep(0.012, 0.03, w)));
          }
#endif
          // blinds: slats or a roller in front of the glass
          if (frameC.a > 0.0 && kind != 3u && kind != 6u && h2.y < frameC.a) {
            float e = h1.y < 0.35 ? 1.0 : 0.18 + 0.75 * h1.y; vec2 qb = q0 - 0.35 * depth * L.k; float t = cover(vec2(lo.x + 0.01, hi.y - e * HH), hi - vec2(0.01, 0.0), qb, fp) * A, s = bars(qb.y, 0.075, 0.022, fp.y); if (ribbon > 0.5) t = cover(hi.y - e * HH, hi.y, qb.y, fp.y) * A * (1.0 - bars(qb.x - lo.x, 2.0 * hw, 0.05, fp.x)); if (arch != 0u) t *= opening(qb, lo, hi, arch, 0.0, fp);
            float sv = cover(lo - vec2(9.0, 0.0), hi + vec2(9.0, 0.0), qb + 0.35 * depth * off, fp + 0.01) * slabSun; lay(blindC.rgb, sun0 * sv * (1.0 - 0.45 * s), 0.85 - 0.35 * s, t); lay(blindC.rgb * 0.7, sun0 * sv, 0.7, t * cover(hi.y - e * HH, hi.y - e * HH + 0.05, qb.y, fp.y));
          }
        }
      }
      if ((flags & F_FLOWERS) != 0u && kind == 1u && !shut && !one && h1.w < 0.75) { lay(vec3(0.16, 0.10, 0.075), sun0 * slabSun, 0.9, cover(vec2(-hw + 0.04, lo.y - 0.03), vec2(hw - 0.04, lo.y + 0.12), q0, fp)); vec4 f = flowers(vec2(p.x, y), fp, r3.z, lo.y + 0.06, lo.y + 0.40); lay(f.rgb, sun0 * slabSun * 0.8, 0.8, f.a * cover(-hw + 0.02, hw - 0.02, x, fp.x)); }
      if (shut || one && x > 0.0) shutter(L, vec2(abs(x), y), 1.0, vec2(0.005, lo.y + 0.01), vec2(hw - 0.004, hi.y - 0.01), sc, sun0 * slabSun, 0.0);
    }
  }
  if (in_ && mat == 7u && (kind == 1u)) {          // glass skin: the strip in front of the floors is glass as well, backed with a dark panel
    float t = 1.0 - cover(sill, sill + H, y, fp.y), F; vec3 m, sun; vec4 h = dice(seed ^ 77u, uint(n)); glassLight(L.T, L.N, L.v, L.s, L.V, (h.xy - 0.5) * 0.012, 0.005 + 0.01 * w, 0.09, F, m, sun); t *= 1.0 - bars(x + 0.5 * pitch, pitch, 0.06, fp.x); lay(c * 0.8, sun0 * 0.7, 0.8, t); gE += m * F * t; gG += min(sun, vec3(900.0)) * t; lay(frameC.rgb, sun0, 0.9, max(bars(x + 0.5 * pitch, pitch, 0.06, fp.x), max(cover(sill - 0.05, sill, y, fp.y), cover(sill + H, sill + H + 0.05, y, fp.y))));
  }
  if ((flags & F_SHOPS) != 0u && yy < g0 && yy > g0 - 0.62 && b_shop(kind)) { lay(doorC.rgb * 1.2, sun0, 0.95, cover(g0 - 0.58, g0 - 0.18, y, fp.y) * step(margin * 0.5, p.x) * step(p.x, W - margin * 0.5)); }
  if ((flags & F_FLAT) != 0u && (cell & B_BALCONY) != 0u) {             // far tiles have no solid balconies: railing and shadow are painted on
    vec4 rc = tint(c6.w); shade(1.0 - 0.8 * cover(-0.18 - clamp(tb.y * L.sk.y, 0.0, 2.2), -0.18, y, fp.y), 1.0); lay(rc.rgb, sun0, 0.95, cover(0.0, 1.0, y, fp.y) * ((r3.x >> 28u) < 2u ? 0.35 : 0.9)); lay(vec3(0.45), sun0, 1.0, cover(-0.18, 0.0, y, fp.y));
  }
  // ---- rain pipe
  if ((flags & (F_PIPEL | F_PIPER)) != 0u) { float e = ((flags & F_QUOINS) != 0u ? 0.62 : 0.20), px = (flags & F_PIPEL) != 0u ? e : W - e, d = p.x - px; vec4 pc = tint(r7.y); shade(1.0 - 0.8 * cover(-0.045 - 0.07 * L.sk.x, 0.045 - 0.07 * L.sk.x, d, fp.x + 0.01), 1.0); float t = clamp(d / 0.045, -0.95, 0.95); lay(pc.rgb, t * L.s.x + sqrt(1.0 - t * t) * sun0, 0.95 - 0.3 * abs(t), cover(-0.045, 0.045, d, fp.x) * step(0.0, under)); lay(pc.rgb * 0.7, sun0, 0.8, cover(-0.06, 0.06, d, fp.x) * bars(p.y, 2.1, 0.04, fp.y) * step(0.0, under)); }
  if (detail < 1.0) { gD = mix(farD, gD, detail); gS = mix(farS, gS, detail); gE = mix(farE, gE, detail); gG = mix(farG, gG, detail); }
}

// ---- Railing: opaque to the rest of the scene, but it shows the wall behind it where the eye ray gets through
void railing(vec3 uvn, int a, Look L, bool side, float cosSun, vec2 fw) {
  uvec4 r3 = rec(a + 3); vec4 r0 = uintBitsToFloat(rec(a)), rc = tint(rec(a + 6).w), slabC = vec4(0.45); uint type = r3.x >> 28u; float y = mod(uvn.y - r0.y - r0.w + 0.02, r0.z) - 0.02, c = side ? uvn.z : uvn.x, w = max(fw.x, fw.y);
  if (type == 3u || type == 4u) {                   // solid parapet
    vec3 q = rc.rgb; vec4 g = grain(uvn.xy + uvn.zz, vec2(1.3)); float s = 0.0; if (type == 4u) { s = bars(y - 0.05, 0.145, 0.02, fw.y); q *= 0.8 + 0.4 * g.b; } else q *= 1.0 + 0.1 * (g.g - 0.5); gD = q * (1.0 - 0.6 * s); gS = q * cosSun * (1.0 - 0.85 * s); gE = gG = vec3(0.0); lay(q * (type == 4u ? 1.1 : 1.15), max(L.s.y, 0.0) * 0.6 + 0.4 * cosSun, 1.1, cover(0.96, 1.1, y, fw.y)); lay(q * 0.5, 0.0, 0.5, cover(-1.0, 0.035, y, fw.y) * 0.8); return;
  }
  if (L.v.z > 0.06) wall(uvn.xy - uvn.z * L.k, a, L); else { gD = vec3(0.25); gS = vec3(0.0); gE = gG = vec3(0.0); }
  float level = uvn.y - y, hitY = uvn.y - uvn.z * L.k.y, ceil_ = level + r0.z - 0.18; lay(slabC.rgb, 0.0, 0.42, cover(ceil_, ceil_ + 9.0, hitY, L.fp.y + 0.02));
  if (type == 2u) {                                 // glass in a slim rail
    float F; vec3 m, sun; vec4 h = dice(r3.z, uint(int(floor(c / 1.2)) + 64)); vec3 n = side ? L.T * (uvn.x > 0.5 * r0.x ? 1.0 : -1.0) : L.N; if (!side) { glassLight(L.T, L.N, L.v, L.s, L.V, (h.xy - 0.5) * 0.012, 0.006, 0.08, F, m, sun); } else { F = 0.1; m = across(reflect(-L.V, n), 0.2); sun = vec3(0.0); }
    float t = cover(0.06, 0.97, y, fw.y); gD *= 1.0 - 0.18 * t; gS *= 1.0 - 0.25 * t; gE = gE * (1.0 - 0.15 * t) + m * F * t; gG = gG * (1.0 - t) + min(sun, vec3(900.0)) * t; lay(vec3(0.35), cosSun, 0.95, max(cover(0.96, 1.02, y, fw.y), 0.8 * bars(c, 1.2, 0.02, fw.x))); return;
  }
  float t = max(cover(0.955, 1.02, y, fw.y), cover(0.07, 0.105, y, fw.y)); t = max(t, max(bars(c, 0.115, 0.016, fw.x), bars(c, 1.38, 0.045, fw.x)) * cover(0.0, 1.0, y, fw.y));
  if (type == 1u) { vec2 d = vec2((fract(c / 0.23) - 0.5) * 0.23, y - 0.52); float r = abs(length(d) - 0.085) - 0.011; t = max(t, mix(0.35 * cover(0.42, 0.62, y, fw.y), clamp(0.5 - r / w, 0.0, 1.0), seen(0.08, w))); t = max(t, max(cover(0.41, 0.43, y, fw.y), cover(0.61, 0.63, y, fw.y))); }
  lay(rc.rgb, cosSun, 0.9, t); if ((r3.y & F_FLOWERS) != 0u && !side) { vec4 f = flowers(uvn.xy, fw, r3.z, level + 0.68, level + 1.12); lay(f.rgb, cosSun * 0.8, 0.85, f.a); }
}

// ---- Roofs. p: m across, m up the slope
void roof(vec2 p, int a, Look L, vec3 N, float cosSun, out float rough) {
  vec4 r0 = uintBitsToFloat(rec(a)), r1 = uintBitsToFloat(rec(a + 1)); uvec4 q0 = rec(a), r2 = rec(a + 2), r3 = rec(a + 3), r4 = rec(a + 4); float W = r0.x, left = min(r1.x + r1.y * p.x, r1.z + r1.w * (W - p.x)), ridge = min(left, r0.y) - p.y; uint type = q0.w & 255u, seed = r2.z; vec2 fp = L.fp; float w = max(fp.x, fp.y); vec3 c = tint(r2.x).rgb, pipe = tint(r2.y).rgb; rough = 1.0; if (type <= 1u) c = max(mix(vec3(dot(c, LUM)), c, mix(1.95, 1.0, smoothstep(0.2, 0.6, 1.0 - c.b / max(c.r, 0.01)))), vec3(0.01)) * 0.78;      // burnt clay: the aerial photo pales it, and the picture of a sunny day does so once more
  float sx = float(seed & 1023u); vec4 wide = grain(p + sx, vec2(11.0, 8.0)), mid = grain(p + sx, vec2(2.6)), run = grain(vec2(p.x + sx, p.y * 0.10), vec2(3.7, 3.0)); float k = 1.0, sky = 1.0, north = clamp(-N.z * 1.6, 0.0, 1.0);
  if (type <= 1u) {                                // clay tiles: plain ones (crown bond) on old and steep roofs, interlocking ones elsewhere
    bool old = type == 0u; float tw = old ? 0.18 : 0.225, th = old ? 0.155 : 0.335, row = floor(p.y / th), f = fract(p.y / th), x = p.x / tw + (old || mod(row, 2.0) < 0.5 ? 0.0 : 0.5) + (old && mod(row, 2.0) < 0.5 ? 0.5 : 0.0), s = seen(th, fp.y) * seen(tw, fp.x), cx = fract(x) - 0.5; vec4 d = dice(uint(int(row) + 4096), uint(int(floor(x)) + 4096) ^ seed);
    float edge = bars(p.y, th, old ? 0.020 : 0.030, fp.y), gap = bars(x, 1.0, 0.05, fp.x / tw) * seen(tw, fp.x);
    vec3 t = mix(vec3(0.68, 0.64, 0.66), vec3(1.34, 1.22, 1.10), d.x); if (d.y > 0.93) t *= 0.62; c *= mix(vec3(1.0), t, s * (old ? 0.85 : 0.5));
    c *= 1.0 - 0.50 * edge - 0.30 * gap; k = 1.0 + s * (old ? 0.10 * (d.z - 0.5) : 0.42 * sin(cx * 6.2832) * L.s.x + 0.16 * (d.z - 0.5)) - 0.35 * edge; sky -= 0.25 * edge;
    float moss = weatherMix(wide.g, mid.g, north); c = mix(c, vec3(0.050, 0.055, 0.032) + 0.35 * c, moss * (old ? 0.72 : 0.5)); c = mix(c, vec3(0.26, 0.25, 0.20), 0.16 * smoothstep(0.62, 0.85, mid.a) * (old ? 1.0 : 0.4));
  } else if (type == 2u) {                         // slate, fibre cement
    float th = 0.20, tw = 0.30, row = floor(p.y / th), x = p.x / tw + 0.5 * mod(row, 2.0), s = seen(th, w); vec4 d = dice(uint(int(row) + 4096), uint(int(floor(x)) + 4096) ^ seed); c *= mix(1.0, 0.80 + 0.40 * d.x, s) * (1.0 - 0.38 * bars(p.y, th, 0.014, fp.y) - 0.22 * bars(x, 1.0, 0.03, fp.x / tw) * seen(tw, fp.x)); k = 1.0 + 0.12 * (d.z - 0.5) * s; c *= 0.86 + 0.28 * wide.g; c = mix(c, vec3(0.16, 0.16, 0.12), 0.35 * weatherMix(wide.g, mid.g, north)); rough = 0.62;
  } else if (type == 3u) {                         // copper, green with age, in sheets with standing seams
    float s = bars(p.x, 0.58, 0.028, fp.x), y = bars(p.y + 0.9 * mod(floor(p.x / 0.58), 2.0), 1.8, 0.02, fp.y); vec4 d = dice(uint(int(floor(p.x / 0.58)) + 512), seed); c = mix(c, vec3(0.10, 0.075, 0.05), 0.38 * smoothstep(0.55, 0.9, run.b)); c *= (0.90 + 0.2 * d.x * seen(0.58, fp.x)) * (0.85 + 0.3 * wide.g) * (1.0 - 0.30 * s - 0.15 * y); k = 1.0 + (bars(p.x - 0.014, 0.58, 0.014, fp.x) - bars(p.x + 0.014, 0.58, 0.014, fp.x)) * L.s.x; rough = 0.7;
  } else if (type == 4u) { vec4 g = grain(p, vec2(0.7)); c *= 0.75 + 0.35 * wide.g + 0.35 * (g.r - 0.5) + 0.2 * (mid.g - 0.5); }
  else if (type == 5u) { c = mix(c * 0.9, vec3(0.115, 0.125, 0.045), 0.55); c = mix(c, vec3(0.17, 0.085, 0.045), 0.6 * smoothstep(0.52, 0.74, mid.a)); c *= 0.7 + 0.6 * mid.g; k = 1.0 + 0.4 * (grain(p, vec2(0.5)).r - 0.5); }
  else { float s = bars(p.x, 0.50, 0.03, fp.x); c *= (0.92 + 0.16 * wide.g) * (1.0 - 0.18 * s) * (1.0 - 0.25 * smoothstep(0.6, 0.95, run.b)); k = 1.0 + (bars(p.x - 0.015, 0.5, 0.015, fp.x) - bars(p.x + 0.015, 0.5, 0.015, fp.x)) * 1.2 * L.s.x; rough = 0.45; }
  c *= 1.0 - 0.20 * smoothstep(0.5, 0.95, run.b); gD = c * sky; gS = c * k * cosSun; gE = gG = vec3(0.0);
  if (r0.z < 0.985) {
    // ridge and hips are covered with a row of half-round tiles; a grid above the gutter holds back the snow
    if (type <= 2u) { float d = ridge / sqrt(1.0 + (left < r0.y ? r1.y * r1.y : 0.0)), t = cover(-1.0, 0.13, d, fp.y), s = bars(p.x + p.y, 0.40, 0.02, w); lay(mix(c, tint(r2.x).rgb, 0.7) * (1.06 - 0.35 * s), cosSun, 1.05, t); lay(c * 0.45, 0.2 * cosSun, 0.6, cover(0.13, 0.155, d, fp.y) * 0.7);
      if (left > r0.y - 0.01 || p.x > 0.4 && p.x < W - 0.4) { lay(c * 0.5, 0.0, 0.7, 0.55 * cover(0.60, 0.70, p.y, fp.y) * step(0.0, ridge)); lay(pipe * 0.8, cosSun, 1.0, cover(0.70, 0.73, p.y, fp.y) * step(0.0, ridge)); } }
    // windows in the slope and solar panels
    int n = int(q0.w >> 8u & 255u); if (n > 0) { vec2 u = unpackHalf2x16(r3.x), vs = unpackHalf2x16(r3.y); float h = unpackHalf2x16(r3.z).x, i = clamp(floor((p.x - u.x) / u.y + 0.5), 0.0, float(n - 1)); vec2 q = vec2(p.x - u.x - i * u.y, p.y - vs.x); vec2 lo = vec2(-0.5 * vs.y, 0.0), hi = vec2(0.5 * vs.y, h);
      float t = cover(lo - 0.09, hi + 0.09, q, fp); if (t > 0.0) { lay(vec3(0.10, 0.10, 0.105), cosSun, 1.0, t); vec4 h2 = dice(seed ^ 3u, uint(i)); float F; vec3 m, sun; slopeGlass(L, N, h2, F, m, sun); t = cover(lo + 0.02, hi - 0.02, q, fp); gD = mix(gD, vec3(0.05), t); gS = mix(gS, vec3(0.0), t); gE = mix(gE, m * F + (h2.z < 0.2 * uNight ? vec3(1.0, 0.62, 0.27) * 0.5 * uLamp : vec3(0.0)), t); gG = mix(gG, sun, t); } }
    vec4 b = vec4(unpackHalf2x16(r4.x), unpackHalf2x16(r4.y)); if (b.z > 0.0) { float t = cover(b.xy, b.zw, p, fp); if (t > 0.0) { vec2 q = p - b.xy; float g = max(bars(q.x, (b.z - b.x) / max(1.0, floor((b.z - b.x) / 1.05)), 0.03, fp.x), bars(q.y, 1.75, 0.03, fp.y)), F; vec3 m, sun; slopeGlass(L, N, vec4(0.5), F, m, sun); lay(vec3(0.012, 0.016, 0.028), cosSun, 1.0, t); gE += m * F * 0.6 * t; gG += sun * 0.5 * t; lay(vec3(0.35), cosSun, 1.0, t * g * 0.7); } }
  }
}

// ---- Slabs, chimneys, gutters, awnings, undersides
void part(vec3 uvn, int a, Look L, float cosSun, bool under, out float rough) {
  uvec4 r = rec(a); vec3 c = tint(r.y).rgb; vec2 p = uvn.xy, fp = L.fp; vec4 g = grain(p + uvn.z, vec2(1.7)); float k = 1.0, sky = 1.0, H = uintBitsToFloat(rec(a + 1).y); rough = 1.0; uint t = r.x;
  if (t == 1u) { material(1u, p, fp, r.w, vec2(1.0), g, g, c, k); } else if (t == 2u) { c *= (0.85 + 0.3 * g.b) * (1.0 - 0.45 * bars(p.x, 0.14, 0.012, fp.x)); } else if (t == 3u) { float y = clamp(p.y / max(H, 0.05), 0.0, 1.0); c *= 0.9 + 0.2 * g.g; sky = 0.75 + 0.35 * y; k = 0.7 + 0.4 * y; rough = 0.4; } else if (t == 4u) { c = mix(c, tint(r.z).rgb, bars(p.x, 0.30, 0.15, fp.x)); c *= 0.95 + 0.1 * g.g; if (cosSun <= 0.0) { gE = vec3(0.0); } } else { c *= 0.92 + 0.16 * g.g; if (t == 5u && !under) { c *= 1.0 - 0.25 * smoothstep(0.55, 0.85, grain(vec2(p.x, 0.0), vec2(2.1, 1.0)).b); } }
  if (L.N.y < -0.5) c *= vec3(0.96, 0.91, 1.32);           // below a balcony lie paving and stone, greyer than the ground of landLight
  gD = c * sky; gS = c * k * cosSun; gE = gG = vec3(0.0);
}

void main() {
  uint kind = vFace >> 28u; int a = int(vFace & 0x0FFFFFFFu); vec3 uvn = vUvn, toCam = uLandCam - vPos; float dist = length(toCam); Look L; L.V = toCam / dist; L.dist = dist;
  gDx = dFdx(uvn.xy); gDy = dFdy(uvn.xy); L.fp = max(vec2(length(vec2(gDx.x, gDy.x)), length(vec2(gDx.y, gDy.y))), 1e-4);
  vec3 N = normalize(vN), pos = vPos; float rough = 1.0, ao = 1.0; gE = gG = vec3(0.0);
  if (kind == 0u || kind >= 4u) {
    uvec4 r3 = rec(a + 3); vec2 n2 = unpackSnorm2x16(r3.w); L.N = vec3(n2.x, 0.0, n2.y); L.T = vec3(n2.y, 0.0, -n2.x); L.v = vec3(dot(L.V, L.T), L.V.y, dot(L.V, L.N)); L.s = vec3(dot(uLandSun, L.T), uLandSun.y, dot(uLandSun, L.N)); L.k = clamp(L.v.xy / max(L.v.z, 0.04), -14.0, 14.0); L.sk = clamp(L.s.xy / max(L.s.z, 0.03), -20.0, 20.0); L.seed = r3.z; ao = float(r3.y >> 16u & 255u) / 255.0;
    if (kind == 0u) wall(uvn.xy, a, L);
    else { bool side = abs(dot(N, L.N)) < 0.5; vec2 fw = vec2(side ? length(vec2(dFdx(uvn.z), dFdy(uvn.z))) : L.fp.x, L.fp.y); if (side) { L.fp.x = max(L.fp.x, fw.x * abs(L.k.x)); L.fp = max(L.fp, dist * 0.0005); }
      railing(uvn, a, L, side, max(dot(N, uLandSun), 0.0), max(fw, vec2(1e-4))); if (kind == 4u) { pos -= L.V * (uvn.z / max(L.v.z, 0.2)); N = L.N; } }
  } else {
    float cosSun = max(dot(N, uLandSun), 0.0); L.N = N; L.T = normalize(vec3(N.z, 0.0, -N.x) + vec3(1e-5, 0.0, 0.0)); L.v = vec3(dot(L.V, L.T), 0.0, dot(L.V, N)); L.s = vec3(dot(uLandSun, L.T), 0.0, dot(uLandSun, N)); L.k = L.sk = vec2(0.0); L.seed = 0u;
    if (kind == 1u) { ao = float(rec(a).w >> 16u & 255u) / 255.0; roof(uvn.xy, a, L, N, cosSun, rough); } else { part(uvn, a, L, cosSun, kind == 3u, rough); if (kind == 3u) ao = 0.62; }
  }
  float c = dot(gS, LUM) / max(dot(gD, LUM), 1e-5); vec3 light = landLight(gD * max(c, 1.0), sunward(N, min(c, 1.0)), pos, ao, rough, L.V);
  if (max(gG.r, gG.g) > 0.01) gE += gG * (landShadow(pos, N) * skySun(pos.xz));        // skySun: the clouds
  outColor = vec4(min(landHaze(light + gE * mix(0.75, 1.0, ao), vPos), vec3(600.0)), 1.0);
}`
  // small helpers that the functions above use, kept apart so that each stands before its use
  .replace('// ---- Roofs.', () => /* glsl */`float weatherMix(float a, float b, float north) { return smoothstep(0.42 - 0.20 * north, 0.92 - 0.25 * north, 0.65 * a + 0.35 * b); }
void slopeGlass(Look L, vec3 N, vec4 h, out float F, out vec3 mirror, out vec3 sun) {        // glass lying in the roof
  float c = clamp(dot(N, L.V), 0.0, 1.0), m = 1.0 - c; F = 0.10 + 0.90 * m * m * m * m * m; vec3 n = normalize(N + (h.xyz - 0.5) * 0.02), R = reflect(-L.V, n); mirror = skyRadiance(normalize(vec3(R.x, abs(R.y) + 0.02, R.z)), 0.15); vec3 H = normalize(L.V + uLandSun); float d = 1.0 - dot(H, n) * dot(H, n); sun = dot(N, uLandSun) > 0.0 ? min(uLandSunColor * (F * exp(-d / 0.0002) * 398.0), vec3(900.0)) : vec3(0.0);
}
// ---- Roofs.`)
  .replace('// The outside of a wall at p', () => /* glsl */`// One leaf of a shutter with its slats, seen on its own side of the window (q.x counts away from the middle). throws > 0: it stands off the wall and throws a shadow on it.
void shutter(Look L, vec2 q, float side, vec2 a, vec2 b, vec3 c, float sun, float throws) {
  vec2 o = vec2(L.sk.x * side, L.sk.y), fp = L.fp; if (throws > 0.0) shade(1.0 - 0.95 * sweep(a, b, 0.045, q, o, fp + 0.003, true), 1.0 - 0.10 * cover(a - 0.05, b + 0.05, q, fp + 0.05));
  float t = cover(a, b, q, fp); if (t <= 0.0) return; float mid = 0.5 * (a.y + b.y), field = cover(a + vec2(0.055, 0.08), b - vec2(0.055, 0.08), q, fp) * (1.0 - cover(mid - 0.04, mid + 0.04, q.y, fp.y)), slat = bars(q.y, 0.052, 0.020, fp.y);
  lay(c, sun * 0.98, 0.97, t); lay(c, sun * (1.0 - 0.55 * slat), 0.92 - 0.42 * slat, t * field); lay(c * 1.25, sun, 1.0, t * (1.0 - cover(a + 0.012, b - 0.012, q, fp)) * 0.6 * seen(0.03, max(fp.x, fp.y)));
}
// Geraniums and their leaves between two heights: rgb and share of the pixel
vec4 flowers(vec2 p, vec2 w, uint seed, float y0, float y1) {
  vec4 g = grain(p, vec2(0.9)); float e = max(w.x, w.y), s = seen(0.05, e), a = cover(y0 + 0.07 * (g.a - 0.4), y1 - 0.20 * (1.0 - g.g), p.y, w.y); if (a <= 0.0) return vec4(0.0); vec2 q = p / 0.05; vec4 d = dice(uint(int(floor(q.x)) + 8192), uint(int(floor(q.y)) + 8192)); vec4 h = dice(seed, 77u); vec3 red = h.x < 0.6 ? vec3(0.42, 0.030, 0.025) : h.x < 0.85 ? vec3(0.46, 0.09, 0.16) : vec3(0.62, 0.58, 0.55);
  return vec4(mix(mix(vec3(0.035, 0.070, 0.020), red, 0.40), mix(vec3(0.030, 0.065, 0.018), red, step(d.x, 0.42)) * (0.6 + 0.8 * d.y), s), a);
}
bool b_shop(uint kind) { return kind == 3u || kind == 4u; }
// The outside of a wall at p`);
