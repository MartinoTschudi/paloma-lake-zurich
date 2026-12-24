// Cumulus: a weather map says where convection cells stand and how high they reach, 3D noise carves the cauliflower out of them,
// and a panorama is ray marched one narrow strip per frame. Two panoramas are kept; each is moved along with wind and boat
// (reprojection at the distance of the clouds), so the slow cross-fade between them only has to hide a little evolution.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';
import { AIR_GLSL, AIR_KEYS } from './atmosphere.js';
import { SHAPE_TILE, DETAIL_TILE } from './noise.js';

export const WEATHER_TILE = 49152;     // metres; a multiple of both noise tiles, so one wrapped offset serves all three
const EARTH = 6.371e6, WEATHER_RES = 1024;
export const SHADE_FLOOR = 0.04;       // sunlight left under the thickest cloud
const f = x => { const s = String(x); return /[.e]/.test(s) ? s : s + '.0'; };

const WEATHER_FS = /* glsl */`
uniform float uTime, uProb, uGrow, uCap, uTall; out vec4 o;
const float W = ${f(WEATHER_TILE)};
uvec3 pcg3(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 rnd(ivec2 c, int n, uint s) { c = ((c % n) + n) % n; return vec3(pcg3(uvec3(c, s))) * (1.0 / 4294967296.0); }
float vn(vec2 p, int n, uint s) {
  p *= float(n); ivec2 c = ivec2(floor(p)); vec2 q = p - vec2(c), w = q * q * q * (q * (q * 6.0 - 15.0) + 10.0);
  return mix(mix(rnd(c, n, s).x, rnd(c + ivec2(1, 0), n, s).x, w.x), mix(rnd(c + ivec2(0, 1), n, s).x, rnd(c + ivec2(1, 1), n, s).x, w.x), w.y);
}
float towers(vec2 p, int n, uint s) { p *= float(n); ivec2 c = ivec2(floor(p)); float d = 9.0; for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { ivec2 g = ivec2(i, j); vec2 r = vec2(g) + rnd(c + g, n, s).xy - (p - vec2(c)); d = min(d, dot(r, r)); } return min(d, 1.0); }
void main() {
  vec2 p = gl_FragCoord.xy / ${f(WEATHER_RES)};
  vec2 wrp = vec2(vn(p, 41, 1u), vn(p, 41, 2u)) - 0.5, wr2 = vec2(vn(p, 113, 3u), vn(p, 113, 4u)) - 0.5;
  vec2 q = p * W + wrp * 620.0 + wr2 * 420.0; float mx = 0.0, R = 0.0, H = 0.0, A = 0.0;
  const int N[3] = int[3](16, 32, 64); const vec2 RR[3] = vec2[3](vec2(0.11, 0.24), vec2(0.13, 0.27), vec2(0.12, 0.28));
  for (int s = 0; s < 3; s++) {
    float a = W / float(N[s]); ivec2 c = ivec2(floor(q / a));
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      ivec2 k = c + ivec2(i, j); vec3 h = rnd(k, N[s], uint(10 + s)); vec2 at = (vec2(k) + 0.5 + 0.78 * (h.xy - 0.5)) * a; float d = length(q - at), r = a * (RR[s].x + RR[s].y * pow(h.z, 1.4)) * uGrow;
      if (d > 1.6 * r) continue; vec3 g = rnd(k, N[s], uint(20 + s)); if (g.x > uProb * 1.75) continue;     // most cells end here
      // Convection gathers in patches of some 10 km with clear lanes between them.
      float group = smoothstep(0.22, 0.74, vn(at / W, 5, 31u) * 0.6 + vn(at / W, 11, 32u) * 0.4);
      if (g.x > uProb * mix(0.25 + 1.5 * group, 1.0, smoothstep(0.8, 1.5, uProb))) continue;
      float life = sin(uTime * 6.2832 / mix(900.0, 2100.0, g.y) + 6.2832 * h.z * 7.0);   // cells swell and decay over a quarter to half an hour
      r *= 0.88 + 0.12 * life; float e = 1.0 - d * d / (r * r);
      float w = exp(7.0 * max(e, -1.5)); mx += w; R += w * r; H += w * min(r * mix(0.85, 1.6, g.z) * uTall * (0.85 + 0.15 * life), uCap * mix(0.65, 1.1, g.z)); A += w * (0.5 + 0.5 * life);
    }
  }
  if (mx <= 0.0) { o = vec4(-1.5, 400.0, 200.0, 0.5); return; }
  // Single thermals push up through the common cloud as towers of different height.
  float t1 = sqrt(1.0 - towers(q / W, 96, 41u)), t2 = sqrt(1.0 - towers(q / W, 192, 42u));
  o = vec4(max(log(mx) / 7.0, -1.5), R / mx, H / mx * (0.16 + 0.62 * t1 + 0.38 * t2), A / mx);
}`;

// Shared by march and shadow rays. Lengths in metres, q.y = height above the cloud base.
// Weather texel: r = 1 at the middle of a cell and 0 at its rim, g = radius, b = height of its top, a = vigour (0 dissolving: thin and torn, 1 growing).
const DENSITY_GLSL = /* glsl */`
uniform sampler2D uWeather; uniform sampler3D uShape, uDetail; uniform vec3 uCloudOff; uniform vec2 uShear; uniform vec4 uCloud; // base height, top height, extinction scale, billow strength
const float W = ${f(WEATHER_TILE)};
const float MEAN = 0.70;               // average of the billow noise
float sat(float x) { return clamp(x, 0.0, 1.0); }
vec4 weather(vec3 q) { return textureLod(uWeather, (q.xz + uCloudOff.xz - uShear * q.y) / W, 0.0); }
// Distance inside the smooth cell, negative outside. Exact near its edge, which is where it matters.
float body(vec3 q, vec4 w) { float h = q.y / w.z; return 0.5 * min(w.y, 1.3 * w.z) * (w.x - h * h); }
const float REACH = 260.0;             // furthest a billow can push the surface outwards
float gRelief;                         // written by surface(): how far the medium billows stand out (m), below 0 in the creases between them
float surface(vec3 q, vec4 w, float s, float lod, float fine) {   // lod counts from the 32 m voxels of uShape
  // Billow heights follow wavelength^0.65, which is what the measured fractal dimension of cloud edges (about 1.35) asks for.
  float size = clamp(w.y / 520.0, 0.3, 1.0) * uCloud.w, up = smoothstep(0.0, 260.0, q.y), big = 0.6 + 0.4 * up;
  vec3 p = vec3(q.x + uCloudOff.x, q.y - uCloudOff.y, q.z + uCloudOff.z);
  vec4 n = textureLod(uShape, p / ${f(SHAPE_TILE)}, max(lod, 0.0));
  s += size * ((w.w - 1.0) * 50.0 + (n.r - 0.5) * 420.0 + big * ((n.g - MEAN) * 250.0 + (n.b - MEAN) * 152.0)) + sqrt(size) * (0.6 + 0.4 * up) * (n.a - MEAN) * 105.0;
  gRelief = big * ((n.g - MEAN) * 100.0 + (n.b - MEAN) * 152.0) + (n.a - MEAN) * 105.0; float e = 0.0;
  if (fine > 0.0 && lod < -0.4 && min(s, q.y) > -80.0 && min(s, q.y) < 110.0) {
    vec4 d = textureLod(uDetail, p / ${f(DETAIL_TILE)}, max(lod + 3.0, 0.0)) - MEAN; e = d.r * 66.0 + d.g * 42.0 + d.b * 27.0;
    if (lod < -3.0) { d = textureLod(uDetail, p * ${f(5.37 / DETAIL_TILE)}, max(lod + 5.4, 0.0)) - MEAN; e += (d.r * 17.0 + d.g * 10.0) * sat(-3.0 - lod); }   // clouds closer than about 4 km
    s += fine * (1.6 - 0.6 * w.w) * mix(-1.1 * e, e, smoothstep(0.1, 0.6, up));   // billows above, their negative (shreds and tendrils) around the base
  }
  float base = q.y * 0.9 - (n.b - MEAN) * 48.0 - (n.a - MEAN) * 40.0 - fine * 0.45 * e, m = max(36.0 - abs(s - base), 0.0);   // condensation level: flat on the whole, a little ragged, round at its rim
  return min(s, base) - m * m / 144.0;
}
// Liquid water grows with height above the base (adiabatic ascent), 0.03 /m just above it to 0.14 /m in the towers.
float water(vec4 w, float y) { return uCloud.z * mix(0.35, 1.0, w.w) * (0.03 + 0.07 * sqrt(min(y / 400.0, 2.5))); }
float extinction(float s, vec4 w, float y, float soft) { return smoothstep(0.0, soft, s) * water(w, y); }
// Mean over a stretch of len metres with s at its middle: the surface lies somewhere in it, so long steps give soft shadows instead of hard steps.
float stretch(float s, vec4 w, float y, float len) { return smoothstep(-0.4 * len, 0.4 * len + 30.0, s) * water(w, max(y, 0.0)); }
`;

export const PANO_GLSL = /* glsl */`
// Panorama rows: denser towards the horizon, where clouds are small and the camera looks.
const float PK = 0.28;
float panoRow(float el) { float e = el * (2.0 / PI); return (sqrt(PK * PK + 4.0 * (1.0 - PK) * e) - PK) / (2.0 * (1.0 - PK)); }
float panoEl(float v) { return (PK * v + (1.0 - PK) * v * v) * 0.5 * PI; }
float shellAt(float dy, float h) { return 2.0 * h / (dy + sqrt(dy * dy + 2.0 * (1.0 - dy * dy) * h / ${f(EARTH)})); }
`;

const MARCH_FS = AIR_GLSL + PANO_GLSL + DENSITY_GLSL + /* glsl */`
uniform vec2 uPano, uTile; uniform vec3 uSunDir; uniform sampler2D uAmbient; uniform vec3 uVeil; uniform float uFineSteps; uniform bool uFar; out vec4 o;   // uFar: draw the distance map instead of the picture
const float INV2R = ${f(0.5 / EARTH)};
// Sunlight scattered towards the viewer inside a cloud, per unit irradiance. ts, tb: optical depth towards and away from the sun, mu:
// cosine between the sun and the nearest surface's normal. The many-times scattered part is the closed diffusion solution for a layer of that thickness (droplets: g = 0.85, no
// absorption), so thin rims stay dark ("powder"), thick clouds turn white where the sun hits them and their bases grey, not black.
// Constants fitted to a Monte Carlo slab (optical depth 3 to 50, sun 12 to 60 deg, all view angles, rms error 28 %), then adjusted by eye.
float cloudSource(float c, float ts, float tb, float mu, float open) {
  float a = 0.15 * ts, b = 0.15 * tb, L = a + b + 1e-4, T = (5.0 - exp(-L)) / (4.0 + 3.0 * L), J = 2.0 * (1.0 - T) + 3.0 * (1.0 - exp(-a)) - 3.0 * T * a;
  float up = max(mu, 0.0), slant = mix(0.20 + 0.80 * up * (0.5 + 0.5 * up), (0.48 + 0.27 * up) / (1.0 + 0.08 * a), smoothstep(0.3, 0.7, a / L));   // sunlit side; shadow side, where
  // a cloud, unlike a slab, has also lost light through its flanks (this second part is judged by eye, the slab would give 0.14 + 0.87 mu)
  return 0.70 * hg(c, 0.53) * exp(-0.17 * ts) + (0.22 * hg(c, 0.90) + 0.05 * hg(c, 0.975)) * exp(-0.255 * ts) + 0.0795775 * 1.6 * J * slant * open * (1.0 + 0.19 * c);
}
// Cosine between the sun and the surface's normal, from the larger billows only, because light diffuses past the small ones: how fast one gets out of the cloud towards the sun.
float facing(vec3 q, vec4 w, float lod) {
  const float E = 60.0; lod = max(lod, 1.2); float s = surface(q, w, body(q, w), lod, 0.0); vec3 p = q + uSunDir * E; w = weather(p); float g = (s - surface(p, w, body(p, w), lod, 0.0)) / E; return g / sqrt(0.6 + g * g);     // 0.6: mean square of the slope across, which is not worth two more looks
}
// Cloud on the far side from the sun, rough: the smooth shape, moved near q by as much (off) as the billows move it there. The ray ends at the flat base, and its samples close up as the base comes nearer; leaving some out there would draw belts round the cloud.
float depthBehind(vec3 q, float off) {
  float tau = 0.0, end = min(900.0, q.y / max(uSunDir.y, 0.02)), a = 0.0;
  for (int j = 1; j <= 4; j++) { float b = end * float(j * j) / 16.0, m = 0.5 * (a + b); vec3 p = q - uSunDir * m; vec4 w = weather(p); tau += stretch(body(p, w) + off * exp(-m / 220.0), w, p.y, b - a) * (b - a); a = b; }
  return tau;
}
// Cloud between q and the sun. Without the finest billows: they are thinner than the way light diffuses, and showing their shadows looks like frost.
float shadowTau(vec3 q, float lod) {
  float tau = 0.0, a = 0.0, len = lod < -1.5 ? 16.0 : 44.0;
  for (int j = 0; j < 8; j++) {
    float m = a + len * 0.5; vec3 p = q + uSunDir * m; p.y += m * m * INV2R * (1.0 - uSunDir.y * uSunDir.y); if (p.y - 0.4 * len * uSunDir.y > uCloud.y) break;
    if (p.y > 0.0) { vec4 w = weather(p); float s = body(p, w); if (s > -REACH - 0.4 * len) { if (s < REACH) s = surface(p, w, s, lod + float(j) * 0.6, 0.0); tau += stretch(s, w, p.y, len) * len; } }
    if (tau > 40.0) break; a += len; len *= 1.8;
  }
  return tau;
}
void main() {
  vec2 at = gl_FragCoord.xy + uTile; at.y = clamp(at.y, 0.5, uPano.y - 0.5); vec2 uv = at / uPano; float az = uv.x * 2.0 * PI, el = panoEl(uv.y);
  vec3 dir = vec3(cos(el) * sin(az), sin(el), -cos(el) * cos(az));     // u runs clockwise from -z, as headings do
  float t = shellAt(dir.y, uCloud.x), end = min(shellAt(dir.y, uCloud.x + uCloud.y), 65000.0), pix = max(2.0 * PI / uPano.x, 0.0006);
  float flat2 = (1.0 - dir.y * dir.y) * INV2R, c = dot(dir, uSunDir);
  float grain = fract(52.9829189 * fract(dot(at, vec2(0.06711056, 0.00583715)))); t += grain * 3.0;
  float T = 1.0, dist = 0.0, wsum = 0.0, kOld = 0.0, tOld = t, tSun = -1e3, behind = 0.0, face = 0.0, ts = 0.0, open = 1.0; vec2 F = vec2(0), G = vec2(0);   // F: sun as it is at base and at top height; G: ambient from above, from below
  for (int i = 0; i < 260; i++) {
    if (t > end || T < 0.02) break;
    vec3 q = vec3(dir.x * t, t * dir.y + t * t * flat2 - uCloud.x, dir.z * t); q.y = max(q.y, 0.0);
    vec4 w = weather(q); float s = body(q, w), fineStep = max(uFineSteps, t * pix * (1.8 + t * 1.2e-4)) * (0.95 + 0.1 * fract(grain + float(i) * 0.618)), k = 0.0, dt;
    // Over a cloud's footprint a neighbouring tower may be closer than s says; outside, the footprint's edge is the nearest thing.
    float longest = max(36.0 + 0.0055 * t, min(w.y * (sqrt(max(1.0 - w.x, 1.0)) - 1.0) - 120.0, 110.0 + 0.012 * t));
    if (s < -REACH) dt = clamp(-s - REACH, fineStep, longest);
    else {
      float lod = log2(max(t * pix / ${f(SHAPE_TILE / 128)}, 1e-3)); s = surface(q, w, s, lod, 1.0);
      if (s <= 0.0) dt = clamp(-s * 0.3, fineStep, longest);
      else { float soft = max(16.0, t * pix * 1.6); k = extinction(s, w, q.y, soft); dt = clamp(s * 0.35, fineStep, fineStep + (1.0 - T) * 60.0); }
      float a = 1.0 - exp(-0.5 * (k + kOld) * (t - tOld));       // trapezoid over the last step: single samples would draw contour lines
      if (a > 0.0005 && !uFar) {
        float hu = sat(q.y / uCloud.y); open = 0.62 + 0.50 * smoothstep(-70.0, 45.0, gRelief);      // creases see little of the sky and less of the sun's light going round in the cloud
        if (t - tSun > 1.0 + uFineSteps * (2.0 + 10.0 * (1.0 - T))) { ts = shadowTau(q, lod); behind = depthBehind(q, s - body(q, w)); face = facing(q, w, lod); tSun = t; }     // all three together: a coarser rhythm for one of them shows as a glassy shell
        F += T * a * cloudSource(c, ts, behind, face, open) * vec2(1.0 - hu, hu);
        // Sky light: inside a layer lit from both sides the radiance runs linearly from one to the other (diffusion again).
        float mean = 0.15 * 0.10 * uCloud.z, above = mean * max(w.z * sqrt(sat(w.x)) - q.y, 0.0) + 0.667, below = mean * q.y + 0.667;
        G += T * a * open * vec2(below, above) / (above + below);
      }
      wsum += T * a; dist += T * a * t; T *= 1.0 - a;
    }
    kOld = k; tOld = t; t += dt;
  }
  if (uFar) {
    float ref = shellAt(dir.y, uCloud.x), none = shellAt(dir.y, uCloud.x + mix(0.32 * uCloud.y, 120.0, smoothstep(0.05, 0.4, dir.y)));   // near the horizon one sees flanks, higher up bases
    o = vec4(dist / ref, wsum, none / ref, 1); return;
  }
  if (wsum < 1e-4) { o = vec4(0, 0, 0, 1); return; }
  dist /= wsum; T = max(0.0, (T - 0.02) / 0.98);
  float D = dist * 1e-3, r0 = RG + 0.004; vec3 p = vec3(0, r0, 0) + dir * D; float r = length(p), mus = dot(p, uSunDir) / r;
  vec4 E0 = sunTrans(RG + uCloud.x * 1e-3, mus), E1 = sunTrans(RG + (uCloud.x + uCloud.y) * 1e-3, mus);
  vec4 L = (E0 * F.x + E1 * F.y) * uVeil.x + texelFetch(uAmbient, ivec2(0), 0) * G.x + texelFetch(uAmbient, ivec2(1, 0), 0) * G.y;
  // Air between here and the cloud: light it adds and light it takes.
  vec4 A = vec4(1), S = vec4(0); float pr = phaseR(c), pm = min(phaseM(c), 4.0);
  for (int i = 0; i < 8; i++) {
    float dt = D / 8.0; p = vec3(0, r0, 0) + dir * dt * (float(i) + 0.5); r = length(p); vec4 so, m, e; airSource(r - RG, dot(p, uSunDir) / r, so, m, e, pr);
    vec4 st = exp(-e * dt); S += A * (1.0 - st) / e * (so + m * pm); A *= st;
  }
  o = vec4(toRgb(L * A + S * (1.0 - T)) * ${f(20)}, T);
}`;

// Looks up at the sun from many places on the sea at once: for the map of cloud shadows, and to find a stretch of sea where the sun is free.
const SUN_FS = '#define PI 3.14159265359\n' + PANO_GLSL + DENSITY_GLSL + /* glsl */`
uniform vec3 uSunDir; uniform float uMapSize, uSteps, uMargin; uniform bool uSeek; uniform vec2 uAt, uFwd, uDrift; out vec4 o;
void main() {
  vec2 c = floor(gl_FragCoord.xy), F; vec3 d = vec3(uSunDir.x, max(uSunDir.y, 0.012), uSunDir.z);
  if (uSeek) {      // one column per candidate, spread evenly over the cloud field; the first is the place as it is
    F = uAt + fract(c.x * vec2(0.7548777, 0.5698403)) * W;
    if (c.y < 40.0) { float t = mod(c.y, 10.0) * 10.0, v = floor(c.y * 0.1) * 6.0; F += t * (v * uFwd - uDrift); }       // the next 90 s at 0, 6, 12 and 18 m/s
    else { float a = c.y * 2.4, r = c.y < 44.0 ? 0.10 : 0.24; d = normalize(vec3(d.x, min(d.y, 0.3 * length(d.xz)), d.z)); vec3 u = normalize(cross(d, vec3(0, 1, 0))), v = cross(u, d); d = normalize(d + r * (cos(a) * u + sin(a) * v)); d.y = max(d.y, 0.03); }      // and the sky around the sun, or below it when it is high: that is what the first look shows
  } else F = gl_FragCoord.xy / uMapSize * W;
  float t = shellAt(d.y, uCloud.x), dt = (shellAt(d.y, uCloud.x + uCloud.y) - t) / uSteps, tau = 0.0, flat2 = (1.0 - d.y * d.y) * ${f(0.5 / EARTH)}; t += 0.5 * dt;
  for (int i = 0; i < 160; i++) {
    if (float(i) >= uSteps || tau > 7.0) break;
    vec3 q = vec3(F.x + d.x * t, max(t * d.y + t * t * flat2 - uCloud.x, 0.0), F.y + d.z * t); vec4 w = weather(q); float s = body(q, w);
    if (s > -REACH) { if (s < REACH) s = surface(q, w, s, 1.0, 0.0); s += uMargin; if (s > 0.0) tau += extinction(s, w, q.y, 40.0) * dt; }
    t += dt;
  }
  o = vec4(exp(-tau));
}`;
// Both shadow maps in one texture, so that the water needs a single read: r what was shown so far (moved to where the new cloud field has it), g the new one.
const SHADE_FS = /* glsl */`
uniform sampler2D uNew, uOld; uniform vec2 uMoved; uniform float uFade, uDepth; out vec4 o;
void main() {
  vec2 p = vUv, h = 0.6 / vec2(textureSize(uNew, 0)); float s = 0.25 * (textureLod(uNew, p + h, 0.0).r + textureLod(uNew, p - h, 0.0).r + textureLod(uNew, p + vec2(h.x, -h.y), 0.0).r + textureLod(uNew, p + vec2(-h.x, h.y), 0.0).r);
  vec2 a = textureLod(uOld, p - uMoved, 0.0).rg; o = vec4(mix(a.r, a.g, uFade), mix(1.0, max(sqrt(s), ${f(SHADE_FLOOR)}), uDepth), 0, 1);     // the root as for the boat, see Sky
}`;

// Hands the distance of a cloud on to the sky around it, or its outline would be stretched; only sky far from any cloud keeps the general guess.
const FILL_FS = /* glsl */`
uniform sampler2D uRaw; out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), n = textureSize(uRaw, 0); vec2 s = vec2(texelFetch(uRaw, c, 0).b, 1.0) * 1e-4;
  for (int j = -4; j <= 4; j++) for (int i = -4; i <= 4; i++) { ivec2 k = c + ivec2(i, j); k.x = (k.x + n.x) % n.x; if (k.y < 0 || k.y >= n.y) continue; s += exp(-float(i * i + j * j) * 0.7) * texelFetch(uRaw, k, 0).rg; }
  o = vec4(s.x / s.y);
}`;

// Reads both panoramas where the cloud seen in direction d stood when each was taken.
export const CLOUD_GLSL = PANO_GLSL + /* glsl */`
uniform sampler2DArray uPanoA, uPanoB; uniform sampler2D uFarA, uFarB; uniform vec2 uPanoH; uniform vec3 uPanoSize; uniform vec4 uPanoMove; uniform float uPanoMix;   // uPanoSize: columns, rows, layers
// The rows lie in layers with a margin of two rows above and below, so filtering never needs a second layer.
vec3 panoLayer(float row) { float n = uPanoSize.y / uPanoSize.z, l = clamp(floor(row / n), 0.0, uPanoSize.z - 1.0); return vec3(l, l * n - 2.0, 1.0 / (n + 4.0)); }   // layer, its first row, 1 / its height
#ifdef COARSE
vec4 panoTap(sampler2DArray s, vec2 uv) { float row = uv.y * uPanoSize.y; vec3 k = panoLayer(row); return textureLod(s, vec3(uv.x, (row - k.y) * k.z, k.x), 0.0); }
#else
vec4 panoTap(sampler2DArray s, vec2 uv) {   // Catmull-Rom in five bilinear reads: the panorama is coarser than the screen and bilinear shows it
  vec2 p = uv * uPanoSize.xy; vec3 k = panoLayer(p.y); p.y -= k.y; vec2 i = vec2(1.0 / uPanoSize.x, k.z); vec4 q = textureLod(s, vec3(p * i, k.x), 0.0); if (q.a > 0.9998) return q;
  vec2 c = floor(p - 0.5) + 0.5, f = p - c, w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, a = (c - 1.0) * i, b = (c + w2 / w12) * i, d = (c + 2.0) * i;
  vec4 r = textureLod(s, vec3(b.x, a.y, k.x), 0.0) * (w12.x * w0.y) + textureLod(s, vec3(a.x, b.y, k.x), 0.0) * (w0.x * w12.y) + textureLod(s, vec3(b, k.x), 0.0) * (w12.x * w12.y) + textureLod(s, vec3(d.x, b.y, k.x), 0.0) * (w3.x * w12.y) + textureLod(s, vec3(b.x, d.y, k.x), 0.0) * (w12.x * w3.y);
  float g = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y; r /= g; return vec4(max(r.rgb, vec3(0)), clamp(r.a, 0.0, 1.0));
}
#endif
vec2 panoAt(vec3 p) { return vec2(atan(p.x, -p.z) * (0.5 / PI), panoRow(asin(clamp(p.y, 0.0, 1.0)))); }
vec2 panoUv(vec3 d, vec2 move, float h, sampler2D far) {   // far: distance of the cloud over that of the base height, so that near and far clouds, tops and bases each shift by their own parallax
  float t = shellAt(max(d.y, 0.0), h); vec3 m = vec3(move.x, 0, move.y); return panoAt(normalize(d * (t * textureLod(far, panoAt(normalize(d * t + m)), 0.0).r) + m));
}
vec4 cumulus(vec3 d) {
  vec4 a = uPanoMix < 1.0 ? panoTap(uPanoA, panoUv(d, uPanoMove.xy, uPanoH.x, uFarA)) : vec4(0), b = uPanoMix > 0.0 ? panoTap(uPanoB, panoUv(d, uPanoMove.zw, uPanoH.y, uFarB)) : vec4(0);
  return mix(a, b, uPanoMix);
}`;

// Panorama, layers it is stored in, rows in one strip, finest step (m), cloud shadow map (0: none). Strips run round the whole horizon: compact tiles are either all sky or all cloud, so they keep few
// GPU cores busy, cost twice as much in sum and vary fourfold. Layers, because a tile-based GPU loads and stores all of a target for every pass, however small the scissor: that cost more than the clouds.
const SIZE = {
  low:    { w: 2048, h: 512,  layers: 4, rows: 6, step: 14, shade: 0 },
  medium: { w: 4096, h: 768,  layers: 8, rows: 4, step: 8,  shade: 256 },
  high:   { w: 6144, h: 1024, layers: 8, rows: 4, step: 4,  shade: 512 },
};
const FAR_W = 384, FAR_H = 64;   // distance map: coarse on purpose, a sharp step in it would tear the picture
const PARTS = { weather: 8, far: 4, shade: 8 };      // frames over which each of the small maps is spread
const SEEK_W = 64, SEEK_H = 48;  // candidates for a free sun, looks per candidate
const half = THREE.DataUtils.fromHalfFloat, linear = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }, repeat = { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping };

export class Clouds {
  constructor(renderer, quality, noise) {
    this.renderer = renderer; const { w, h, layers, rows, step, shade } = this.size = SIZE[quality]; this.w = w; this.h = h; this.tall = h / layers + 4;      // tall: rows of a layer with its margins
    const pano = () => new THREE.WebGLArrayRenderTarget(w, this.tall, layers, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, ...linear, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping, depthBuffer: false, generateMipmaps: false, colorSpace: THREE.NoColorSpace });
    this.pano = [pano(), pano()];
    this.weather = target(WEATHER_RES, WEATHER_RES, { ...linear, ...repeat });
    this.weatherPass = new Pass(WEATHER_FS, { uTime: { value: 0 }, uProb: { value: 0 }, uGrow: { value: 1 }, uCap: { value: 1500 }, uTall: { value: 1 } });
    this.air = Object.fromEntries(AIR_KEYS.map(k => [k, { value: null }]));     // whose sun and air the clouds are lit by; set for every strip
    const field = { uWeather: { value: this.weather.texture }, uShape: { value: noise.shape.texture }, uDetail: { value: noise.detail.texture }, uShear: { value: new THREE.Vector2() }, uCloud: { value: new THREE.Vector4(800, 1600, 1, 1) } };
    this.marchPass = new Pass(MARCH_FS, { ...this.air, ...field, uCloudOff: { value: new THREE.Vector3() }, uPano: { value: new THREE.Vector2(w, h) }, uTile: { value: new THREE.Vector2() }, uFineSteps: { value: step }, uFar: { value: false } });
    this.farPass = new Pass(MARCH_FS, { ...this.marchPass.uniforms, uPano: { value: new THREE.Vector2(FAR_W, FAR_H) }, uTile: { value: new THREE.Vector2() }, uFar: { value: true } });
    this.far = [0, 1].map(() => target(FAR_W, FAR_H, { ...linear, wrapS: THREE.RepeatWrapping })); this.farRaw = target(FAR_W, FAR_H); this.fillPass = new Pass(FILL_FS, { uRaw: { value: this.farRaw.texture } });
    this.sunPass = new Pass(SUN_FS, { ...field, uSunDir: this.air.uSunDir, uCloudOff: { value: new THREE.Vector3() }, uMapSize: { value: Math.max(1, shade) }, uSteps: { value: 32 }, uMargin: { value: 0 }, uSeek: { value: false }, uAt: { value: new THREE.Vector2() }, uFwd: { value: new THREE.Vector2() }, uDrift: { value: new THREE.Vector2() } });
    this.seek = target(SEEK_W, SEEK_H); this.passes = [this.weatherPass, this.marchPass, this.farPass, this.fillPass, this.sunPass];
    this.uniforms = {     // for whoever pastes CLOUD_GLSL, together with uPanoMix
      uPanoA: { value: this.pano[0].texture }, uPanoB: { value: this.pano[1].texture }, uFarA: { value: this.far[0].texture }, uFarB: { value: this.far[1].texture }, uPanoSize: { value: new THREE.Vector3(w, h, layers) },
      uPanoMove: { value: new THREE.Vector4() }, uPanoH: { value: new THREE.Vector2(900, 900) },   // height of the cloud base in each
    };
    if (shade) {
      const map = o => target(shade, shade, { type: THREE.UnsignedByteType, ...linear, ...repeat, ...o }); this.shadeRaw = map({ format: THREE.RedFormat }); this.shade = [0, 1].map(() => map({ format: THREE.RGFormat, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true }));
      this.shadePass = new Pass(SHADE_FS, { uNew: { value: this.shadeRaw.texture }, uOld: { value: null }, uMoved: { value: new THREE.Vector2() }, uFade: { value: 1 }, uDepth: { value: 1 } }); this.passes.push(this.shadePass);
    }
    this.strips = layers * this.tall / rows; this.jobs = PARTS.weather + this.strips + PARTS.far + (shade ? PARTS.shade : 0); this.next = 0; this.shown = 0;
  }
  // Freezes the state the next panorama is drawn from. look: {cover (share of the sky above 5 deg that a viewer sees covered, measured within 0.03 up to 0.7; it saturates near 0.8), base, cap, tall, grow, extinction, billow}
  begin(look, time, shear) {
    const c = Math.min(0.98, Math.max(0, look.cover)), need = -Math.log(1 - c) / 0.62;
    const wu = this.weatherPass.uniforms; wu.uTime.value = time; wu.uProb.value = need; wu.uGrow.value = look.grow * Math.sqrt(Math.min(2.2, Math.max(1, need))); wu.uCap.value = look.cap; wu.uTall.value = look.tall;
    const m = this.marchPass.uniforms; m.uShear.value.copy(shear); m.uCloud.value.set(look.base, c < 0.004 ? 0 : look.cap * 1.1 + 260, look.extinction, look.billow); m.uCloudOff.value.y = this.sunPass.uniforms.uCloudOff.value.y = (time * 0.7) % SHAPE_TILE;
    this.next = 0; this.placed = false;
  }
  // x, z: place in the cloud field above the viewer (m, doubles). Must be known before the first strip, that is once the weather map is done.
  place(x, z) { const wrap = v => v - Math.floor(v / WEATHER_TILE) * WEATHER_TILE, o = this.marchPass.uniforms.uCloudOff.value; o.x = wrap(x); o.z = wrap(z); this.placed = true; }
  get weatherDone() { return this.next >= PARTS.weather; }
  #light(air) { for (const k of AIR_KEYS) this.air[k].value = air.uniforms[k].value; }
  #part(pass, rt, i, n, layer = 0) { rt.scissorTest = n > 1; rt.scissor.set(0, rt.height / n * i, rt.width, rt.height / n); pass.render(this.renderer, rt, layer); }
  // The work for one panorama in small jobs of about equal cost, never more than one or two per frame: weather map, strips, distance map, shadow map. It waits for place() after the weather map. True when all is done.
  run(air, index, count) {
    this.#light(air);
    for (; count > 0 && this.next < this.jobs && (this.placed || !this.weatherDone); count--) {
      let i = this.next++; if (i < PARTS.weather) { this.#part(this.weatherPass, this.weather, i, PARTS.weather); continue; }
      if ((i -= PARTS.weather) < this.strips) { this.#strip(index, i); continue; }
      if ((i -= this.strips) < PARTS.far) { this.#part(this.farPass, this.farRaw, i, PARTS.far); if (i === PARTS.far - 1) this.#fill(index); continue; }
      this.#sunAhead(false); this.#part(this.sunPass, this.shadeRaw, i - PARTS.far, PARTS.shade);
    }
    return this.next >= this.jobs;
  }
  #strip(index, i) { const n = this.tall / this.size.rows; this.#rows(index, Math.floor(i / n), i % n, n); }
  #rows(index, layer, i, n) { this.marchPass.uniforms.uTile.value.set(0, layer * this.h / this.size.layers - 2); this.#part(this.marchPass, this.pano[index], i, n, layer); }
  #fill(index) { this.fillPass.render(this.renderer, this.far[index]); this.uniforms.uPanoH.value.setComponent(index, this.marchPass.uniforms.uCloud.value.x); }
  drawWeather() { this.#part(this.weatherPass, this.weather, 0, 1); this.next = PARTS.weather; }
  drawAll(air, index) {      // at once, after drawWeather
    this.#light(air); for (let l = 0; l < this.size.layers; l++) this.#rows(index, l, 0, 1); this.#part(this.farPass, this.farRaw, 0, 1); this.#fill(index);
    if (this.size.shade) { this.#sunAhead(false); this.#part(this.sunPass, this.shadeRaw, 0, 1); } this.next = this.jobs;
  }
  #sunAhead(seek) {      // steps of 100 to 300 m through the layer, more of them when the sun is low
    const u = this.sunPass.uniforms, slant = u.uCloud.value.y / Math.max(this.air.uSunDir.value.y, 0.02), n = Math.round(slant / (seek ? 100 : 160)); u.uSeek.value = seek; u.uMargin.value = seek ? 60 : 0; u.uSteps.value = Math.min(seek ? 160 : 64, Math.max(12, n));
  }
  // Puts the new shadow map on show beside the old one. moved: how far the new cloud field was shifted against the old one (m); fade: how far the old pair had been faded; depth 0 leaves the sea unshaded.
  showShade(movedX, movedZ, fade, depth) {
    const u = this.shadePass.uniforms, back = 1 - this.shown; u.uOld.value = this.shade[this.shown].texture; u.uMoved.value.set(movedX / WEATHER_TILE, movedZ / WEATHER_TILE); u.uFade.value = fade; u.uDepth.value = depth;
    this.shadePass.render(this.renderer, this.shade[back]); this.shown = back; return this.shade[back].texture;
  }
  // Where should the cloud field start, so that the sun is free now and for a while? Draws a small table for bestStart; x, z as for place, forward: unit heading of the boat, drift: speed of the clouds (m/s)
  seekSun(air, x, z, forward, drift) {
    this.#light(air); this.#sunAhead(true); const u = this.sunPass.uniforms, wrap = v => v - Math.floor(v / WEATHER_TILE) * WEATHER_TILE;
    u.uAt.value.set(wrap(x), wrap(z)); u.uFwd.value.fromArray(forward); u.uDrift.value.fromArray(drift); this.sunPass.render(this.renderer, this.seek); return this.seek;
  }
  // raw: the table as RGBA half floats. Returns the shift (m) and how free the sun is there (1 = all the time). Among good places it prefers one with some cloud near the sun, for the silver rims.
  bestStart(raw) {
    const at = (i, j) => half(raw[(j * SEEK_W + i) * 4]); let best = 0, top = -1, free = 0;
    for (let i = 0; i < SEEK_W; i++) {
      let low = 1, sum = 0, w = 0, near = 0; for (let j = 0; j < 40; j++) { const t = j % 10, k = (1.5 - t / 10) * (j < 20 ? 1.4 : 1), v = at(i, j); low = Math.min(low, v); sum += k * v; w += k; } for (let j = 40; j < SEEK_H; j++) near += (1 - at(i, j)) / (SEEK_H - 40);
      const mean = sum / w, score = mean + (low > 0.93 ? 1 : 0) - 0.5 * Math.abs(near - 0.4) - (at(i, 0) < 0.9 ? 0.5 : 0); if (score > top) { top = score; best = i; free = low; }
    }
    const f = v => (v - Math.floor(v)) * WEATHER_TILE; return { x: f(best * 0.7548777), z: f(best * 0.5698403), free };
  }
  dispose() { for (const t of [...this.pano, ...this.far, this.farRaw, this.weather, this.seek, this.shadeRaw, ...(this.shade ?? [])]) t?.dispose(); for (const p of this.passes) p.dispose(); }
}
