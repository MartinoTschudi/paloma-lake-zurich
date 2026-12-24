// The visible surface of the lake. Started from paloma-game/src/water/water.js: one mesh that follows the camera, lit as a rough
// dielectric with real slope statistics. New here: the waves obey the lake (LakeSwell), every facet looks for land and boat in the mirror
// image before it looks into the sky (LakeMirror), the bed shows through the water it is seen through (LakeBed), and the edge is a thin film.
import * as THREE from 'three';
import * as Ocean from '../ocean/index.js';
import * as Wake from '../wake/index.js';
import * as Air from '../../../src/sky/index.js';
import { BEND } from '../lake/place.js';
import { SHORE_ZONE } from './lake-swell.js';
import { lakeMirrorGLSL } from './lake-mirror.js';
import { LAKE_WATER, INDEX } from './optics.js';

// Most rings outwards, spokes across the view, ring spacing near the camera as a share of the distance. The chip shades whole blocks of 2 x 2 pixels
// per triangle, so narrow cells make it pay twice for a pixel; and the wake is known every 9 cm only.
const GRID = { low: [200, 150, 0.045], medium: [360, 260, 0.024], high: [520, 320, 0.017] };
const FAR = 1.5;                                      // pixels between two rings far out. With 3.5 the streaks of calm water there fell into dashes
const R_MAX = 24000, EARTH = 6371000 * BEND;          // m; no shore of the lower lake is further away. The land sinks by the same radius.
const FILM = 0.022;                                   // m by which the mesh stands higher close to a shore: the strip that the lap keeps wet
const f1 = x => { const s = String(+x.toPrecision(8)); return /[.e]/.test(s) ? s : s + '.0'; }, v3 = a => `vec3(${a.map(f1).join(', ')})`;

const VS = /* glsl */`
in vec2 position;            // number of the ring, number of the spoke
uniform mat4 projectionMatrix, viewMatrix, uBoatInv;
uniform vec2 uCenter; uniform float uYaw, uHalf, uAngStep; uniform vec4 uRings; uniform vec3 uRingsOut;
out vec2 vP; out vec2 vW; out vec3 vPos; out vec4 vShore;                  // vShore: slope of the lap (x, z), its height, height of the wet film
${'OCEAN'}
${'WAKE'}
void main() {
  // Rings are spaced r (a + b r): in proportion to the distance near by, FAR pixels apart far out. Finer ones would cost and not show.
  // Beyond uRingsOut.y^2 metres they are closer again, r = square of an even step: a longer one would cut through the bulge of the earth and lower the far shore line.
  float e = uRings.z * exp(uRings.w * (position.x - 1.0)), j = position.x - uRingsOut.x, o = uRingsOut.y + uRingsOut.z * j, r = position.x < 0.5 ? 0.0 : j > 0.0 ? o * o : uRings.x * e / max(1.0 - uRings.y * e, 1e-6), a = uYaw + (position.y * SPOKE - 1.0) * uHalf;
  vec2 p = uCenter + r * vec2(sin(a), -cos(a));
  float cell = max(r * max(uRings.x + uRings.y * r, uAngStep), 0.004);
  vec3 d = oceanDisplacement(p, cell, 0.0); vW = p + d.xz; vec3 k = wakeDisplacement(vW, cell);   // the wake belongs to the place where the water is now
  d += k * smoothstep(-1.0, 1.0, vLake.y); vShore = vec4(0.0);
  if (abs(vLake.y) < ${f1(SHORE_ZONE)} && cell < 1.2) {
    vec2 l = lakeLap(p, vLake); l *= 1.0 - smoothstep(0.5, 1.2, cell); vShore.xy = l.y * vec2(lakeAt(p + vec2(0.5, 0.0)).y - lakeAt(p - vec2(0.5, 0.0)).y, lakeAt(p + vec2(0.0, 0.5)).y - lakeAt(p - vec2(0.0, 0.5)).y); vShore.z = l.x;
    vec3 b = (uBoatInv * vec4(p.x, d.y, p.y, 1.0)).xyz; vShore.w = ${f1(FILM)} * (1.0 - smoothstep(5.0, 16.0, vLake.y)) * smoothstep(0.5, 2.5, length(max(abs(b.xz) - vec2(0.85, 2.35), 0.0))); d.y += l.x + vShore.w;
  }
  vP = p; vPos = vec3(p.x + d.x, d.y - r * r / ${f1(2 * EARTH)}, p.y + d.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

const FS = /* glsl */`
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;
in vec2 vP; in vec2 vW; in vec3 vPos; in vec4 vShore; layout(location = 0) out vec4 outColor;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCam, uSunDir, uSunColor, uGlitter, uSkyIrr, uBody, uExtinction, uBedColor; uniform mat3 uBedRays; uniform mat4 uBedMat;
uniform mat4 uBoatInv; uniform vec4 uHullBox;          // z0, z1, y0, y1 of the half-beam map
uniform sampler2D uHull, uScene, uFoamTex;
uniform vec2 uRes; uniform vec4 uFoamOff; uniform float uTime, uPixel, uCrest, uBlur;
${'OCEAN'}
${'WAKE'}
${'SKY'}
${'MIRROR'}
${'SHADOW'}
const float PI = 3.14159265, RAIL = 0.90;      // RAIL: height above the keel up to which the hull map is whole, m

// half width of the outside of the hull at a station and height: 0 where there is no boat
float hullHalf(float z, float y) {
  vec2 t = vec2((z - uHullBox.x) / (uHullBox.y - uHullBox.x), (y - uHullBox.z) / (uHullBox.w - uHullBox.z));
  if (any(lessThan(t, vec2(0.0))) || any(greaterThan(t, vec2(1.0)))) return 0.0;
  vec2 n = vec2(textureSize(uHull, 0)); return textureLod(uHull, (t * (n - 1.0) + 0.5) / n, 0.0).r;
}
// how much of the sun the hull hides from a point on the water
float hullShadow(vec3 b, vec3 l) {
  if (l.y < 0.02 || max(abs(b.x), abs(b.z) - 2.0) > 14.0) return 1.0;
  // Most rays towards the sun never cross the box around the hull: those are lit, and the eight looks below are saved.
  float s = 0.0, top = (1.02 - b.y) / l.y; vec2 e = vec2(HULL_WIDE + 0.02 + 0.012 * max(top, 0.0), 0.5 * (uHullBox.y - uHullBox.x)), o = vec2(b.x, b.z - 0.5 * (uHullBox.x + uHullBox.y)), d = l.xz + step(abs(l.xz), vec2(1e-5)) * 2e-5, t0 = min((-e - o) / d, (e - o) / d), t1 = max((-e - o) / d, (e - o) / d);
  if (max(max(t0.x, t0.y), 0.0) > min(min(t1.x, t1.y), top)) return 1.0;
  const int N = TIER == 0 ? 4 : 8; for (int i = 0; i < N; i++) { float t = top * (float(i) + 0.4) / float(N); vec3 q = b + l * t; float h = hullHalf(q.z, q.y); if (h > 0.0) s = max(s, smoothstep(-0.02 - 0.01 * t, 0.03 + 0.012 * t, h - abs(q.x))); }
  return 1.0 - s;
}
float fresnel(float c) { c = clamp(c, 0.0, 1.0); float g = sqrt(0.7956 + c * c), a = (g - c) / (g + c), b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0); return 0.5 * a * a * (1.0 + b * b); }

// What the facets inside one pixel mirror: their slopes are normally distributed and each counts by the area it turns to the eye.
// That is why a rough lake is darker than the sky at the horizon and mirrors a higher part of it. Each direction looks for land first.
// Between the few directions taken here the land is blurred along the vertical, so its image is one long streak and not three copies.
vec3 reflected(vec3 V, float dist, vec2 m, vec3 var, out float F) {
  vec2 u = normalize(V.xz + vec2(1e-5)), w = vec2(-u.y, u.x);
  float su = sqrt(max(1e-8, var.x * u.x * u.x + var.y * u.y * u.y + 2.0 * var.z * u.x * u.y));
  float sw = sqrt(max(1e-8, var.x * w.x * w.x + var.y * w.y * w.y + 2.0 * var.z * w.x * w.y));
  // A mean tilt that faces away from the eye cannot be seen: the mesh and the finer tilt disagree there. It is turned back to where part of it shows.
  float vh = length(V.xz); m -= u * max(dot(m, u) - (V.y / max(vh, 1e-3) - 0.45 * su - 0.02), 0.0);
  vec3 L = vec3(0.0); float W = 0.0, reach = mirrorReach(vPos, dist); F = 0.0;
  float aside = 2.0 * sw * max(V.y, 0.01) * uMirrorInfo.x * reach / (reach + dist);            // blur across, in widths of the mirror picture
#if TIER == 0
  // One look, along the mean of the facets that the eye can see: seen flat, those that lean towards it count more.
  float k = min(su * vh / max(V.y - vh * dot(m, u), 0.25 * su * vh + 1e-3), 1.25); vec2 s = m - u * su * k;
  vec3 n = normalize(vec3(-s.x, 1.0, -s.y)), R = reflect(-V, n); float dark = R.y < 0.0 ? 0.85 : 1.0; R.y = abs(R.y) + 0.003; F = fresnel(max(dot(n, V), 0.02));
  vec3 q = mirrorAt(vPos + R * reach), h = mirrorAt(vPos + (R + vec3(0.0, su, 0.0)) * reach);
  aside = max(aside, 0.5 * length(vec2(dFdx(q.x), dFdy(q.x)))); vec4 land = mirrorLand(q, length(vec2(1.6 * abs(h.y - q.y), 0.5 * length(vec2(dFdx(q.y), dFdy(q.y))))), aside); return F * dark * (land.rgb + (1.0 - land.a) * skyRadiance(normalize(R), skyLod(2.0 * sqrt(sw * (sw + 0.6 * su)))));
#else
#if TIER == 1
  const int N = 2; const float X = 0.8, REST = 0.6;
#else
  const int N = 3; const float X = 1.4142, REST = 0.5774;                                      // spread of the looks and what is left to the blur of each: together one sigma
#endif
  float lod = skyLod(2.0 * sqrt(sw * sw + 0.12 * su * su)); vec3 dir[N], at[N]; float f[N], v[N];
  for (int i = 0; i < N; i++) {
#if TIER == 1
    float x = i == 0 ? X : -X, g = 0.5;
#else
    float x = i == 0 ? 0.0 : i == 1 ? X : -X, g = i == 0 ? 0.6666667 : 0.1666667;
#endif
    vec2 s = m + u * su * x; vec3 n = normalize(vec3(-s.x, 1.0, -s.y)); float c = dot(n, V), second = 1.0; v[i] = g * max(c, 0.0) / n.y;
    vec3 R = reflect(-V, n); if (R.y < 0.0) { second = 0.85; R.y = -R.y; }                     // light that met a second wave on its way
    R.y += 0.003; f[i] = fresnel(c) * second; dir[i] = R; at[i] = mirrorAt(vPos + R * reach);
  }
  // Where the surface is curved, one pixel sees a wide piece of the shore: without this the windows of a facade turn into a hatching.
  vec2 wx = dFdx(at[0].xy), wy = dFdy(at[0].xy); aside = max(aside, 0.5 * length(vec2(wx.x, wy.x))); float tall = 0.5 * length(vec2(wx.y, wy.y));
#if TIER == 1
  float up = abs(at[0].y - at[1].y) * (REST / (2.0 * X));
#else
  float up = min(max(abs(at[1].y - at[0].y), abs(at[2].y - at[0].y)), 0.5) * (REST / X);
#endif
  up = length(vec2(up, min(tall, 0.1)));
  for (int i = 0; i < N; i++) if (v[i] > 0.0) {
    vec4 land = mirrorLand(at[i], up, aside); vec3 c = land.rgb; if (land.a < 0.995) c += (1.0 - land.a) * skyRadiance(normalize(dir[i]), lod);
    L += v[i] * f[i] * c; F += v[i] * f[i]; W += v[i];
  }
  W = max(W, 1e-4); F /= W; return L / W;
#endif
}
float lambda(float c, float s2) { float a = max(c, 1e-3) / sqrt(max(1e-6, (1.0 - c * c) * 2.0 * s2)); return a > 1.6 ? 0.0 : (1.0 - 1.259 * a + 0.396 * a * a) / (3.535 * a + 2.181 * a * a); }
// the sun mirrored by the same distribution of facets
vec3 glitter(vec3 V, vec3 N, vec2 m, vec3 var) {
  vec3 H = normalize(V + uSunDir); if (H.y <= 0.0 || uSunDir.y < -0.02) return vec3(0.0);
  vec3 c = var + vec3(1.2e-4, 1.2e-4, 0.0); float det = max(c.x * c.y - c.z * c.z, 1e-9); vec2 d = -H.xz / H.y - m;
  float e = (c.y * d.x * d.x - 2.0 * c.z * d.x * d.y + c.x * d.y * d.y) / det; if (e > 60.0) return vec3(0.0);
  float P = exp(-0.5 * e) / (2.0 * PI * sqrt(det)), s2 = 0.5 * (c.x + c.y), cv = max(dot(N, V), 0.02), cl = max(dot(N, uSunDir), 0.0);
  return uGlitter * fresnel(dot(V, H)) * P / (4.0 * H.y * H.y * H.y * H.y * cv * (1.0 + lambda(cv, s2) + lambda(cl, s2)));
}
// Light that leaves the wet bed and gets out through the surface (0.60: the rest is thrown back down, and the beam spreads by n² on its way out), times the film of algae and mud that covers sand and stones in this
// lake from a metre down: chosen, so that the shallows are olive to bottle green as at Rapperswil and not turquoise like the sea. len: m of water between bed and eye.
vec3 bedFilm(float len) { return mix(vec3(0.52, 0.52, 0.47), vec3(0.46, 0.30, 0.33), smoothstep(0.2, 2.6, len)); }
float bedY(vec2 uv) { ivec2 n = textureSize(uScene, 0); return texelFetch(uScene, clamp(ivec2(uv * vec2(n)), ivec2(0), n - 1), 0).a; }
vec2 bedPlace(vec3 p) { vec4 c = uBedMat * vec4(p, 1.0); return c.xy / c.w * 0.5 + 0.5; }

void main() {
  if (vLake.y < -14.0 && vLake.x > 0.35) discard;                         // under the land. The strip before that stays: the land hides it, and no gap can open at a wall
  vec3 toCam = uCam - vPos; float dist = length(toCam); vec3 V = toCam / dist;
  // The patch of water under one pixel, from distance and angle. Screen derivatives would jump between the many tiny triangles and make the water grainy.
  vec2 along = normalize(V.xz + vec2(1e-6)); float wide = dist * uPixel; vec2 dx = vec2(-along.y, along.x) * wide, dy = along * wide / max(V.y, 0.012);
  // No water inside the boat. The bottom ends at 2.14 m amidships; aft of that only the two pods carry on, with the open drive well between them.
  // Water higher than the rail is cut along the rail: it may stand beside her, never in the cockpit.
  vec3 b = (uBoatInv * vec4(vPos, 1.0)).xyz; float bx = abs(b.x); if (bx < hullHalf(b.z, min(b.y, RAIL)) - 0.004 && b.z < (bx < 0.33 ? 2.14 : 2.34)) discard;
  vec2 q = max(abs(b.xz) - vec2(0.85, 2.35), 0.0); float hullDist = length(q), land = smoothstep(-0.6, 0.8, vLake.y);

  vec2 ws, os; vec4 wf; vec3 var; float of, wv;
  wakeSurfaceV(vW, dx, dy, ws, wf, wv); ws *= land; wf *= land; oceanSurface(vP, dx, dy, wf.b, os, var, of); var += vec3(wv, wv, 0.0);
  vec2 m = ws + os + vShore.xy; vec3 N = normalize(vec3(-m.x, 1.0, -m.y));
  float hs = hullShadow(b, mat3(uBoatInv) * uSunDir), ls = landShadow(vPos), shade = hs * ls, sunUp = max(uSunDir.y, 0.0), open = 1.0 - 0.45 * exp(-2.5 * hullDist);
  float cs = skySun(vPos.xz, 0.5 * length(dy)); vec3 sunE = uSunColor * cs;      // shadows of the clouds, against the sun that the boat gets

  // mirrored land, sky, boat and sun
  float F; vec3 sky = reflected(V, dist, m, var, F);
  if (uMirrorInfo.w > 0.5 && hullDist < 25.0) {
    vec3 R = reflect(-V, N); R.y = abs(R.y); vec4 r = mirrorBoat(vPos + R * (hullDist + 0.35), clamp(log2(1.0 + 360.0 * sqrt(var.x + var.y) * (hullDist + 0.3) / max(dist, 1.0)), 0.0, 5.0));
    r *= 1.0 - smoothstep(0.30, 0.75, length(ws)); sky = sky * (1.0 - r.a) + r.rgb * F;
  }
  vec3 spec = sky + glitter(V, N, m, var) * (shade * cs * cs);

  // Light that went into the water and came back: red is lost first. Deep water sends back its own blue-green, shallow water shows the bed.
  float sunIn = sunUp * (1.0 - fresnel(max(dot(N, uSunDir), 0.05))), bub = clamp(wf.g, 0.0, 1.0);
  vec3 down = sunE * sunIn * mix(0.35, 1.0, hs) * mix(0.12, 1.0, ls) + uSkyIrr * 0.93 * open, deep = uBody * down / PI, K = uExtinction + bub * vec3(2.5);
  float top = vPos.y - vShore.w + dist * dist * ${f1(0.5 / EARTH)}, depth = max(top - vLake.x, 0.0); vec3 T = refract(-V, N, ${f1(1 / INDEX)}); T.y = min(T.y, -0.3);
  float lit = 1.15 + 0.1 * sunUp; vec3 body = deep + ((uBedColor * bedFilm(depth * (1.0 - 1.0 / T.y)) * down / PI) * exp(-K * depth * lit) - deep) * exp(-K * depth * (-1.0 / T.y)); body = mix(body, deep, smoothstep(12.0, 18.0, depth));   // by the depth of the map, as far as one sees
  // Sunlight that comes through a wave to the eye: only where the water in between is thin, near the top of a steep crest.
  float through = pow(clamp(dot(-V, normalize(vec3(uSunDir.x, uSunDir.y * 0.3, uSunDir.z))), 0.0, 1.0), 3.0), high = top / max(uCrest, 0.12), lean = clamp(-2.2 * dot(m, normalize(V.xz + 1e-5)) - 0.12, 0.0, 1.0);
  body += sunE * vec3(0.010, 0.060, 0.044) * (through * lean * 0.7 * smoothstep(0.25, 1.35, high) * mix(shade, 1.0, 0.1) * smoothstep(0.0, 0.12, uSunDir.y + 0.06));

  float cover = 1.0, wet = 0.0, level = vPos.y - vShore.w;
  if (hullDist < 4.0 || dist < 260.0 && depth < 14.0) {
    vec2 suv = bedPlace(vPos); float y0 = bedY(suv), under = level - y0; bool none = y0 < -1000.0;                 // what stands right behind the surface here
    // The edge. The mesh stands a little too high near the shore: where the ground behind it is above the water but below the mesh, it is land that the lap keeps wet.
    if (vLake.y < 40.0 && !none) { float px = 0.1 * wide / max(V.y, 0.1); cover = smoothstep(-0.002 - px, 0.012 + px, under); wet = vShore.w > 1e-4 ? (1.0 - cover) * smoothstep(-vShore.w, -0.3 * vShore.w, under) : 0.0; }
    vec2 uv = suv; float len = 0.0, seen = 0.0;
    if (hullDist < 4.0 && !none) {      // the hull first: it stands close behind the surface
      vec2 bend = (viewMatrix * vec4(N.x, 0.0, N.z, 0.0)).xy * 0.22 / max(dist, 0.6) * projectionMatrix[1][1]; vec3 e = uBedRays * vec3(suv * 2.0 - 1.0, 1.0); float back = (y0 - uCam.y) / min(e.y, -1e-3) - dot(vPos - uCam, e) / dot(e, e);
      uv = suv + bend * clamp(back, 0.0, 1.0); float y = bedY(uv); if (y > level) { uv = suv; y = y0; }
      e = uBedRays * vec3(uv * 2.0 - 1.0, 1.0); vec3 P = uCam + e * ((y - uCam.y) / min(e.y, -1e-3)), h = (uBoatInv * vec4(P, 1.0)).xyz; len = max(dot(P - vPos, -V), 0.0) * 1.1; seen = abs(h.x) < 1.15 && abs(h.z) < 3.3 && h.y > -0.7 && h.y < 1.2 ? 1.0 : 0.0;
    }
    // The refracted ray meets the bed where the map says it lies; the picture then tells the real depth there, and one more step corrects it.
    if (seen == 0.0 && depth < 14.0) {
      float v = depth; seen = 1.0;
      for (int i = 0; i < (TIER == 0 ? 1 : 2); i++) { uv = bedPlace(vPos + T * (v / -T.y)); float y = bedY(uv), n = level - y; if (n > 30.0) { seen = 0.0; break; }
        if (hullDist < 16.0 && y > max(level - 1.6, vLake.x + min(0.25, 0.5 * depth))) { vec3 e = uBedRays * vec3(uv * 2.0 - 1.0, 1.0), h = (uBoatInv * vec4(uCam + e * ((y - uCam.y) / min(e.y, -1e-3)), 1.0)).xyz; if (abs(h.x) < 1.25 && abs(h.z) < 3.4 && h.y > -0.9 && h.y < 1.8) { seen = 0.0; break; } }   // the boat hides that piece of bed in the picture: the colour by the map stands in. What lies as deep as the bed is the bed, also between the stern and the foot
        if (n < 0.0) { uv = suv; n = max(under, 0.0); } v = n; }
      len = v / -T.y; vec2 e = min(uv, 1.0 - uv); seen *= smoothstep(0.0, 0.06, e.y) * smoothstep(0.0, 0.015, e.x) * smoothstep(14.0, 9.0, depth);
    }
    if (seen > 0.0) {
      float lod = log2(max(uBlur * len * len / (dist + len) * float(textureSize(uScene, 0).y) * 0.4 * projectionMatrix[1][1], 1.0));
      vec3 c = textureLod(uScene, uv, lod).rgb * bedFilm(len); body = mix(body, deep + (c - deep) * exp(-K * len), seen * smoothstep(260.0, 180.0, dist));
    }
  }
  vec3 color = spec + body * (1.0 - F);

  // Foam: a rough white scatterer on top. Both modules hand over finished foam, lace included; here it only gets its single bubbles,
  // which show within a few metres: thin foam is a glassy film with holes, thick foam is solid white.
  float wk = min(wf.r, 1.0), k = 1.0 - (1.0 - clamp(of, 0.0, 1.0)) * (1.0 - wk);
  if (vShore.z > 0.012 && depth < 0.30) k = max(k, wakeLace(vW, dx, dy, 0.75 * smoothstep(0.012, 0.05, vShore.z) * smoothstep(0.30, 0.06, depth)).x);          // the lap breaks in the last centimetres
  if (k > 0.003) {
    float px = length(dx) + length(dy), thick = clamp(0.8 * k * k + max(wf.r - 0.7, 0.0), 0.0, 1.0), n1 = 1.0 - smoothstep(0.012, 0.11, px), n2 = TIER == 0 ? 0.0 : 1.0 - smoothstep(0.004, 0.035, px), froth = 0.5;
    if (n1 > 0.0) {
      // Two scales of bubbles eat into the rims and leave pinholes in the middle, so no edge is ever a clean curve.
      const mat2 R1 = mat2(0.8, 0.6, -0.6, 0.8); vec4 t = textureGrad(uFoamTex, vP / 0.9 + uFoamOff.zw, dx / 0.9, dy / 0.9), q = n2 > 0.0 ? textureGrad(uFoamTex, R1 * (vP / 0.3 + 3.0 * uFoamOff.zw), R1 * dx / 0.3, R1 * dy / 0.3) : vec4(0.5);
      float n = (t.r - 0.5) * n1 + 0.8 * (q.r - 0.5) * n2, rim = 4.0 * k * (1.0 - k); froth = clamp(0.5 + 0.5 * n + 0.35 * (q.g - 0.5) * n2 + 0.25 * (t.g - 0.5) * n1, 0.0, 1.0);
      k = clamp(k + n * mix(0.30, 1.15, rim), 0.0, 1.0); k = mix(k, smoothstep(0.10, 0.80, k), n1);
    }
    vec3 fn = normalize(vec3(-m.x - (froth - 0.5) * 0.9, 1.3, -m.y)); float sunF = clamp((dot(fn, uSunDir) + 0.25) / 1.25, 0.0, 1.0);
    float back = 0.35 * pow(clamp(dot(-V, uSunDir), 0.0, 1.0), 4.0);                    // light that shines through the froth towards the eye
    vec3 albedo = mix(vec3(0.60, 0.69, 0.70), vec3(0.87, 0.88, 0.885), thick) * (0.70 + 0.55 * froth);
    vec3 glow = albedo / PI * (sunE * (sunF * mix(1.0, sunUp * 0.5 + 0.5, 0.5) + back) * mix(0.12, 1.0, shade) + uSkyIrr * open);
    color = mix(color, glow, 0.97 * k);
  }
  color = skyHaze(color, -V, dist);
  // Blended over the land behind it: a whole surface almost everywhere, thinning out at the edge, and a dark gleam where the ground is only wet.
  outColor = vec4(min(color, vec3(600.0)) * cover + wet * 0.30 * spec, cover + wet * 0.40);
}`;

export class WaterSurface {
  // swell: LakeSwell; mirror: LakeMirror; bed: LakeBed; landShadow: {glsl, uniforms} with float landShadow(vec3 pos), at most 3 samplers
  constructor({ quality = 'high', ocean, wake, sky, hull, foamTexture, swell = null, mirror, bed, landShadow = null }) {
    this.mirror = mirror; const [nr, na, near] = GRID[quality]; this.nr = nr; this.na = na; this.near = near;
    const pos = new Uint16Array((nr + 1) * (na + 1) * 2), idx = new ((nr + 1) * (na + 1) < 65535 ? Uint16Array : Uint32Array)(nr * na * 6); let k = 0;
    for (let i = 0; i <= nr; i++) for (let j = 0; j <= na; j++) { pos[k++] = i; pos[k++] = j; }
    k = 0; for (let i = 0; i < nr; i++) for (let j = 0; j < na; j++) { const a = i * (na + 1) + j, b = a + na + 1; idx[k++] = a; idx[k++] = a + 1; idx[k++] = b; idx[k++] = b; idx[k++] = a + 1; idx[k++] = b + 1; }
    const g = new THREE.BufferGeometry(), sent = function () { this.array = null; }; g.setAttribute('position', new THREE.BufferAttribute(pos, 2).onUpload(sent)); g.setIndex(new THREE.BufferAttribute(idx, 1).onUpload(sent)); g.boundingSphere = new THREE.Sphere();      // 4 MB that only the chip needs
    const h = hull.halfBeam, wide = Math.max(...h.rows.map(q => Math.max(...q))), half = new Uint16Array(h.nz * h.ny); for (let y = 0; y < h.ny; y++) for (let z = 0; z < h.nz; z++) half[y * h.nz + z] = THREE.DataUtils.toHalfFloat(h.rows[y][z]);
    const map = new THREE.DataTexture(half, h.nz, h.ny, THREE.RedFormat, THREE.HalfFloatType); map.minFilter = map.magFilter = THREE.LinearFilter; map.needsUpdate = true; this.hullMap = map;
    const U = v => ({ value: v }), parts = stage => ({ OCEAN: Ocean.oceanGLSL(quality, stage, swell), WAKE: Wake.wakeGLSL(quality), SKY: Air.skyGLSL(quality), MIRROR: lakeMirrorGLSL(quality), SHADOW: landShadow?.glsl ?? 'float landShadow(vec3 pos) { return 1.0; }' });
    const fill = (s, stage) => { const p = parts(stage); return `#define TIER ${{ low: 0, medium: 1, high: 2 }[quality]}\n` + s.replace(/^(OCEAN|WAKE|SKY|MIRROR|SHADOW)$/gm, (_, n) => p[n]).replace('HULL_WIDE', f1(wide)).replace('SPOKE', f1(2 / na)); };
    this.uniforms = {
      ...ocean.uniforms, ...wake.uniforms, ...sky.uniforms, ...swell?.uniforms, ...mirror.uniforms, ...bed.uniforms, ...landShadow?.uniforms,
      uCenter: U(new THREE.Vector2()), uYaw: U(0), uHalf: U(1), uRings: U(new THREE.Vector4()), uRingsOut: U(new THREE.Vector3()), uAngStep: U(0),
      uCam: U(new THREE.Vector3()), uSunDir: U(new THREE.Vector3(0, 1, 0)), uSunColor: U(new THREE.Color()), uGlitter: U(new THREE.Color()), uSkyIrr: U(new THREE.Color()),
      uBody: U(new THREE.Vector3(...LAKE_WATER.body)), uExtinction: U(new THREE.Vector3(...LAKE_WATER.absorb)), uBedColor: U(new THREE.Vector3(...LAKE_WATER.bed)), uBlur: U(LAKE_WATER.blur),
      uBoatInv: U(new THREE.Matrix4()), uHullBox: U(new THREE.Vector4(h.z0, h.z1, h.y0, h.y1)), uHull: U(map), uFoamTex: U(foamTexture), uFoamOff: U(new THREE.Vector4()),
      uRes: U(new THREE.Vector2()), uTime: U(0), uPixel: U(0.001), uCrest: U(0.1),       // uCrest: half the significant wave height
    };
    this.material = new THREE.RawShaderMaterial({ name: 'lake', glslVersion: THREE.GLSL3, vertexShader: 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;\n' + fill(VS, 'vertex'), fragmentShader: fill(FS, 'fragment'), uniforms: this.uniforms, side: THREE.DoubleSide,
      // Blended although it stays among the opaque things (transparent: false), so that glass and spray still come after it.
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.renderOrder = 10; this.mesh.matrixAutoUpdate = false; this.mesh.name = 'lake';
    this._v = new THREE.Vector3();
  }
  setOrigin(x, z) { const f = v => v - Math.floor(v); this.uniforms.uFoamOff.value.set(0, 0, f(x / 0.9), f(z / 0.9)); }
  // Spokes cover what the camera sees plus a margin, on angles fixed to the world so that turning the head moves no vertex.
  update(camera, sky, boatMatrix, time) {
    const u = this.uniforms, c = camera.position, v = this._v; u.uCam.value.copy(c); u.uCenter.value.set(c.x, c.z); u.uTime.value = time; u.uPixel.value = 2 * Math.tan(camera.fov * Math.PI / 360) / Math.max(1, u.uRes.value.y);
    let half = Math.PI, down = 1, widest = 0; v.set(0, 0, -1).applyQuaternion(camera.quaternion); const yaw = Math.atan2(v.x, -v.z);
    for (let i = 0; i < 4; i++) { v.set(i & 1 ? 1 : -1, i & 2 ? 1 : -1, 0.5).unproject(camera).sub(c).normalize(); down = Math.min(down, v.y); let d = Math.atan2(v.x, -v.z) - yaw; d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); widest = Math.max(widest, d); }
    // Straight down inside the picture, or nearly: the fan has to be a full circle.
    v.set(0, 0, -1).applyQuaternion(camera.quaternion); const t = Math.tan(camera.fov * Math.PI / 360), below = Math.acos(Math.min(1, Math.max(-1, -v.y))) < Math.atan(t * Math.hypot(1, camera.aspect)) + 0.12;
    // The margin: waves and wake push the water sideways by up to half a metre and more in a sea, which is most of an angle where the edge of the picture meets the nearest water.
    const h = Math.max(0.3, c.y), high = u.uCrest.value, nearest = down < -0.01 ? Math.max(0.3, h - 0.3 - 2 * high) * Math.sqrt(1 - down * down) / -down : 1e3;
    if (!below && down > -0.93 && widest < 2.4) half = Math.min(Math.PI, widest + Math.min(0.22 + 0.5 / Math.max(1, c.y), 0.05 + (0.5 + 2 * high) / nearest));
    half = Math.ceil(half / 0.1) * 0.1; if (half > 2.9) half = Math.PI;                      // whole steps, so the spokes stay put
    const step = 2 * half / this.na; u.uYaw.value = half === Math.PI ? 0 : Math.round(yaw / step) * step; u.uHalf.value = half; u.uAngStep.value = step;
    const a = this.near, b = FAR * u.uPixel.value / Math.max(h, 4), r0 = Math.min(2, 0.12 * h + 0.05), c0 = r0 / (a + b * r0);
    const C = 0.8 * u.uPixel.value * EARTH, rc = Math.min(Math.cbrt(C / (b * b)), 0.5 * R_MAX), more = Math.ceil(2 * (Math.sqrt(R_MAX) - Math.sqrt(rc)) / Math.sqrt(C)), S = Math.log(rc / (a + b * rc) / c0) / a, inner = Math.min(this.nr - more, Math.ceil(S) + 1), rings = inner + more;      // a tenth of a pixel of the bulge may be missing
    u.uRings.value.set(a, b, c0, a * S / (inner - 1)); u.uRingsOut.value.set(inner, Math.sqrt(rc), (Math.sqrt(R_MAX) - Math.sqrt(rc)) / more); this.mesh.geometry.setDrawRange(0, rings * this.na * 6);
    u.uSunDir.value.copy(sky.sunDir); u.uSunColor.value.copy(sky.sunColor); u.uGlitter.value.copy(sky.glitterColor); u.uSkyIrr.value.copy(sky.skyIrradiance);
    u.uBoatInv.value.copy(boatMatrix).invert(); this.mirror.setBoat(boatMatrix);
  }
  dispose() { this.mesh.geometry.dispose(); this.material.dispose(); this.hullMap.dispose(); }
}
