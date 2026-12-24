// GLSL of the spray. Two programs: the connected sheets that leave the hull, and the free particles (drops, torn clusters, mist).
// Output is premultiplied: colour = light scattered toward the eye, alpha = share of the background hidden. Pieces are not sorted; since all
// of them are the same water under the same light, a wrong order changes almost nothing.

// Nothing of the spray is ever drawn inside the boat: every fragment is tested against the measured hull in the pose of this very picture.
// Up to the rail the hull's own width at that height counts, above it the outline of the rail, so nothing rains into the cockpit either.
const INSIDE = /* glsl */`
uniform highp sampler2D uHullMap; uniform vec4 uHullBox;          // half width over station and height; z0, z1, y0, y1 of the map
float outside(vec3 c) {                                          // c in boat axes; 0 inside, 1 outside
  if (abs(c.z) > 2.42 || c.y > 3.0 || abs(c.x) > 1.1) return 1.0;
  vec2 n = vec2(textureSize(uHullMap, 0)), t = vec2((c.z - uHullBox.x) / (uHullBox.y - uHullBox.x), (clamp(c.y, 0.12, 0.90) - uHullBox.z) / (uHullBox.w - uHullBox.z));
  float w = textureLod(uHullMap, (t * (n - 1.0) + 0.5) / n, 0.0).r; return w <= 0.0 ? 1.0 : max(smoothstep(0.0, 0.03, abs(c.x) - w), smoothstep(2.4, 3.0, c.y));
}
`;
const COMMON = /* glsl */`
#define PI 3.14159265
uniform float uTime; uniform vec3 uWind, uSunDir, uSunE, uSkyE, uBoatPos, uBoatVel; uniform mat3 uToBoat; uniform vec2 uRes; uniform sampler2D uPhase;
// v' = g − k (v − wind), solved
vec3 flight(vec3 p, vec3 v, float k, float t) { vec3 u = uWind; u.y -= 9.81 / k; return p + u * t + (v - u) * (1.0 - exp(-k * t)) / k; }
vec3 flightVel(vec3 v, float k, float t) { vec3 u = uWind; u.y -= 9.81 / k; return u + (v - u) * exp(-k * t); }
// The hull, taken as an ellipsoid, shades the spray on its far side.
float boatShade(vec3 p) {
  vec3 c = uToBoat * (p - uBoatPos) - vec3(0.0, 0.42, 0.05), s = uToBoat * uSunDir; const vec3 R = vec3(1.0, 0.62, 2.55); c /= R; s = normalize(s / R);
  float b = dot(c, s), d = sqrt(max(dot(c, c) - b * b, 0.0)); return b > 0.0 ? 1.0 : mix(smoothstep(0.78, 1.12, d), 1.0, smoothstep(-0.7, 0.0, b) * step(1.0, dot(c, c)));
}
${INSIDE}vec3 toBoat(vec3 p) { return uToBoat * (p - uBoatPos); }
vec3 phase(vec3 dir) { float a = acos(clamp(dot(dir, uSunDir), -1.0, 1.0)) / PI; return textureLod(uPhase, vec2(a, 0.5), 0.0).rgb; }
float hash1(float n) { return fract(sin(n) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); float n = i.x + i.y * 57.0; return mix(mix(hash1(n), hash1(n + 1.0), f.x), mix(hash1(n + 57.0), hash1(n + 58.0), f.x), f.y) * 2.0 - 1.0; }
`;
const FRAG = /* glsl */`
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uDepth; uniform vec4 uDepthK; uniform vec2 uDepthRes; uniform float uHasDepth;
// Distance along the view axis from this fragment to the opaque scene behind it
float gap(float viewZ) { if (uHasDepth < 0.5) return 1e3; float d = texture(uDepth, gl_FragCoord.xy / uDepthRes).r; return uDepthK.x / (d * uDepthK.z + uDepthK.w + uDepthK.y) - viewZ; }
`;

export const PARTICLE_VS = /* glsl */`
precision highp float; precision highp int; precision highp sampler2D;
in vec2 position; in vec4 aBirth, aVel, aMisc; // xyz + birth time | velocity + drag rate | size, kind + seed, strength, water height
uniform mat4 viewMatrix, projectionMatrix, uViewTail; uniform vec3 cameraPosition; uniform float uShutter;
${COMMON}
out vec4 vUv; out vec4 vCap;             // atlas position, place in the pattern of the sheet | drop streak in pixels: along, across, half length, radius
out vec3 vSingle, vMany, vShadeDir;      // sunlight scattered once, light scattered many times, sun direction in the sprite
out vec4 vA;                             // strength, age 0..1, height over the water, view depth
out vec3 vBoat;                          // place in boat axes
flat out int vKind; flat out float vSeed;  // kinds: 0 drop, 1 torn piece, 2 mist, 3 loose group of drops
void main() {
  float age = uTime - aBirth.w; int kind = int(aMisc.y); float seed = fract(aMisc.y), size = aMisc.x; vKind = kind; vSeed = seed;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vUv = vec4(0.0); vCap = vec4(0.0); vSingle = vMany = vShadeDir = vBoat = vec3(0.0); vA = vec4(0.0);
  float life = kind == 0 ? 3.0 : kind != 2 ? mix(0.45, 1.15, hash1(seed * 91.7)) : mix(1.3, 4.2, hash1(seed * 37.3));
  float s2 = hash1(seed * 713.1), s3 = hash1(seed * 217.9);
  // Drops tear off the sheet a little after it leaves the hull; before that they are part of it.
  float start = kind == 0 ? 0.16 * s2 * s2 : 0.0;
  if (age <= start || age >= life) return;
  vec3 p = flight(aBirth.xyz, aVel.xyz, aVel.w, age), v = flightVel(aVel.xyz, aVel.w, age);
  float over = p.y - aMisc.w; if (over < (kind == 0 ? -0.01 : -size)) return; vec3 inBoat = toBoat(p); if (outside(inBoat) < 0.99 || kind == 0 && outside(toBoat(p - v * uShutter)) < 0.99) return;
  if (kind == 2) { float a = age * 1.3; p += vec3(sin(a * 1.7 + seed * 40.0), 0.6 * sin(a * 1.1 + s2 * 50.0), cos(a * 1.5 + s3 * 60.0)) * 0.10 * a; }
  vec3 ray = p - cameraPosition; float dist = length(ray); ray /= dist;
  vec3 c = (viewMatrix * vec4(p, 1.0)).xyz; float z = -c.z; if (z < 0.12) return;
  float shade = boatShade(p), focal = projectionMatrix[1][1] * 0.5 * uRes.y; vec3 ph = phase(ray);
  vA.w = z;
  if (kind == 0) {
    // One drop, drawn as the streak it leaves while the shutter is open, in pixels. A drop thinner than a pixel is drawn a pixel wide and fainter.
    vec3 c0 = (uViewTail * vec4(p - v * uShutter, 1.0)).xyz; if (c0.z > -0.1) return;
    vec2 a = c.xy / z * focal, b = c0.xy / -c0.z * focal * vec2(1.0, 1.0), d = b - a; float L = length(d); vec2 ax = L > 1e-3 ? d / L : vec2(1.0, 0.0); L = min(L, 260.0);
    float r = size * focal / z, w = max(r, 0.6), pad = w + 0.8;
    vec2 q = position * vec2(L * 0.5 + pad, pad), mid = a + ax * L * 0.5, px = mid + ax * q.x + vec2(-ax.y, ax.x) * q.y;
    vec3 e = vec3(px / focal * z, -z); gl_Position = projectionMatrix * vec4(e, 1.0);
    vCap = vec4(q, L * 0.5, w);
    // Light is spread over the streak. The square root instead of the full loss stands for the many smaller drops that fly with each drawn one.
    float smear = sqrt(2.0 * w / (2.0 * w + L));
    vA.x = aMisc.z * min(1.0, r / w) * smear * smoothstep(0.35, 1.3, z) * (1.0 - smoothstep(0.0016, 0.004, r / uRes.y)) * smoothstep(-0.01, 0.02, over); vA.y = age; if (vA.x < 0.012) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    float twinkle = 0.35 + 1.5 * pow(0.5 + 0.5 * sin(age * mix(20.0, 90.0, s3) + seed * 90.0), 3.0);
    vSingle = uSunE * shade * ph * twinkle * 1.4; vMany = 0.255 * (uSunE * shade * 0.42 * twinkle + uSkyE * 0.75);
    return;
  }
  // Billboards: long axis along the flight seen from the boat, because pieces of a sheet trail back along the jet that made them. No two are alike:
  // each is turned, stretched and mirrored by chance, and filled with its own cut-out of the sheet's pattern.
  vec3 rel = v - uBoatVel * 0.85; float rl = length(rel) + 1e-3, s4 = hash1(seed * 541.3), s5 = hash1(seed * 129.7); vec3 cr = c / length(c);
  vec3 ax = mat3(viewMatrix) * (rel / rl); ax -= cr * dot(ax, cr); float al = length(ax); ax = al > 1e-3 ? ax / al : vec3(1.0, 0.0, 0.0);
  float grow, len, wid, turn, b = age / life;
  if (kind != 2) { grow = size * (0.6 + 1.5 * (1.0 - exp(-age * 3.5))); wid = grow * mix(0.36, 0.80, s2); len = grow * mix(0.6, 0.85 + 0.9 * s3, al); turn = (s4 - 0.5) * 1.1; }
  else { grow = size * (0.5 + 1.0 * sqrt(age)); wid = grow * 0.75; len = grow; turn = seed * 6.283 + age * (s2 - 0.5) * 0.5; }
  // Close to the lens a few pieces would cover the picture and cost most of the frame. Each fades out at its own size on screen, so that
  // together they never cover more than a few layers however near the camera is.
  float pixels = grow * focal / z, limit = uRes.y * 0.045 / sqrt(max(s5, 0.012)), near = smoothstep(0.25 + grow * 0.5, 0.9 + grow * 2.2, dist) * (1.0 - smoothstep(limit * 0.75, limit, pixels)); if (near < 0.01) return;
  vec3 up = cross(cr, ax); ax = ax * cos(turn) + up * sin(turn); vec3 side = cross(cr, ax);
  vec2 flip = vec2(s4 > 0.5 ? 1.0 : -1.0, s3 > 0.5 ? 1.0 : -1.0), crop = kind != 2 ? vec2(0.94, 0.86) : vec2(0.97); wid *= crop.y; len *= crop.x;  // the rim of a tile is empty: do not pay for it
  vec3 off = ax * position.x * len + side * position.y * wid;
  gl_Position = projectionMatrix * vec4(c + off, 1.0);
  int tile = int(hash1(seed * 331.7) * 15.999);
  vUv = vec4((vec2(tile & 3, tile >> 2) + 0.5 + position * flip * crop * 0.5) * 0.25, vec2(s4, s5) * 7.0 + position.yx * vec2(wid, len) * mix(0.35, 0.6, s2));
  vec3 sv = mat3(viewMatrix) * uSunDir; vShadeDir = vec3(dot(sv, ax) * wid / len * flip.x, dot(sv, side) * flip.y, 0.0) * 0.045;
  vA.x = aMisc.z * near * (kind != 2 ? smoothstep(0.05, 0.22, age) : smoothstep(0.02, 0.35, age)) * (size * size * (kind != 2 ? 2.6 : 2.2)) / (grow * grow + size * size); if (vA.x < 0.008) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vA.y = b; vA.z = over + dot(viewMatrix[1].xyz, off); vBoat = inBoat + uToBoat * (off * mat3(viewMatrix));
  vSingle = uSunE * shade * ph; vMany = 0.255 * vec3(1.0);
  vec3 hull = (uToBoat * (p - uBoatPos) - vec3(0.0, 0.4, 0.0)) / vec3(1.5, 1.2, 3.1); vCap = vec4(shade, dot(hull, hull) < 1.0 ? 1.0 : 0.0, 0.0, grow);
}`;

export const PARTICLE_FS = /* glsl */`${FRAG}${INSIDE}in vec3 vBoat;
uniform sampler2D uAtlas, uSheet; uniform vec3 uSunE, uSkyE;
in vec4 vUv; in vec4 vCap, vA; in vec3 vSingle, vMany, vShadeDir; flat in int vKind; flat in float vSeed;
out vec4 outColor;
void main() {
  if (vKind == 0) {
    float d = length(vec2(max(abs(vCap.x) - vCap.z, 0.0), vCap.y)) - vCap.w;
    // A falling drop trembles and flashes, so its streak is uneven, with soft ends
    float along = vCap.x / (vCap.z + vCap.w), beat = 0.62 + 0.38 * sin(along * mix(2.0, 9.0, fract(vSeed * 57.3)) + vSeed * 80.0);
    float a = clamp(0.5 - d, 0.0, 1.0) * (1.0 - smoothstep(0.35, 1.0, abs(along)) * min(1.0, vCap.z * 0.4)) * beat * vA.x * smoothstep(0.0, 0.05, gap(vA.w)); if (a < 0.002) discard;
    outColor = vec4((vSingle + vMany) * a, a); return;
  }
  vec4 t = texture(uAtlas, vUv.xy); if (max(t.a, t.b) < 0.02) discard;
  float b = vA.y, tau, relief, dense; vec4 s = texture(uAtlas, vUv.xy + vShadeDir.xy);
  if (vKind != 2) {
    // The atlas gives the outline, the sheet's own pattern the water in it.
    vec4 q = texture(uSheet, vUv.zw); vec2 px = fwidth(vUv.zw) * float(textureSize(uSheet, 0).x); float soft = 0.10 + 0.10 * max(0.0, log2(max(px.x, px.y))), env = min(1.0, t.a * 1.5), out1 = (1.0 - env) * 0.8, n = q.r - out1, d = q.g - out1;
    float th = 1.0 - exp(-2.2 * b), net = smoothstep(th, th + soft + 0.12, n), td = mix(0.10, 0.60, b), dr = smoothstep(td, td + soft + 0.08, d);
    tau = vKind == 3 ? vA.x * (dr * 1.8 + env * env * 0.08) : vA.x * (net * 1.5 * (1.0 - smoothstep(0.05, 0.35, b)) + dr * mix(0.9, 1.7, min(1.0, 3.0 * b)) + env * env * q.b * 0.4 * (1.0 - b));
    // From afar the pattern averages out. What is left must be the thin haze of its drops, not the even shape of the piece.
    float far = clamp((soft - 0.10) / 0.26, 0.0, 1.0); tau *= mix(1.0, 0.26 * t.a * (0.35 + 1.3 * q.b), far);
    relief = clamp(0.80 + 0.8 * (t.a - s.a) + 0.5 * (q.b - 0.4), 0.5, 1.2); dense = 1.0 - exp(-1.4 * vA.x * (0.35 + env));
  } else {
    float th = b * 0.75; tau = vA.x * max(t.b - th, 0.0) / (1.0 - th * 0.8) * (1.0 - b); relief = clamp(0.65 + 0.8 * (t.b - s.b), 0.2, 1.2); dense = 0.3;
  }
  tau *= smoothstep(-0.02, vKind != 2 ? 0.07 : 0.35, vA.z); if (vCap.y > 0.5) tau *= smoothstep(0.0, 0.25 * vCap.w + 0.02, gap(vA.w)) * outside(vBoat);
  float a = 1.0 - exp(-tau); if (a < 0.006) discard;
  vec3 col = vSingle * mix(1.0, 0.45, dense) * relief + 0.255 * (uSunE * vCap.x * dense * relief + uSkyE * (0.45 + 0.4 * dense) * (0.6 + 0.4 * relief));
  outColor = vec4(col * a, a);
}`;

// The sheet: rows are moments of leaving the hull (row 0 = now, still attached), columns are places along the line where the hull tears the
// water. Every vertex flies like a drop, so the surface between them is the water that left between two moments and two places.
// Layers: 0 the sheet itself, 1 the fine white cloud around it, which brakes sooner, 2 big drops that outrun it.
export const SHEET_VS = /* glsl */`
precision highp float; precision highp int; precision highp sampler2D;
in vec2 aGrid;                 // row (0 = newest), column
in vec2 aLayer;                // chain, layer
uniform mat4 viewMatrix, projectionMatrix; uniform vec3 cameraPosition; uniform sampler2D uRows, uSheet; uniform int uHead, uRowCount, uCols; uniform vec3 uDragA, uDragB; uniform float uTear, uStep;
${COMMON}
out vec4 vMat;                 // place along the hull, length of jet passed (m), age, thickness (m)
out vec4 vP;                   // view depth, height over water, gust, shade
out vec3 vSingle, vNormal, vRay, vBoat; out vec2 vSunUv; flat out int vLayer;
ivec2 at(int k, int j) { return ivec2((int(aLayer.x) * uCols + clamp(j, 0, uCols - 1)) * 3, (uHead - clamp(k, 0, uRowCount - 1) + uRowCount) % uRowCount); }
vec4 place(int k, int j, int layer) {                                                           // position and time of leaving, without the noise
  ivec2 i = at(k, j); vec4 a = texelFetch(uRows, i, 0), b = texelFetch(uRows, i + ivec2(1, 0), 0); float age = max(uTime - a.w, 0.0), sp = length(b.xyz - uWind); return vec4(flight(a.xyz, b.xyz, uDragA[layer] * pow(sp + 0.5, uDragB[layer]), age), a.w); }
void main() {
  int j = int(aGrid.y), layer = int(aLayer.y); vLayer = layer; float L = float(layer);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vMat = vP = vec4(0.0); vSingle = vNormal = vRay = vBoat = vec3(0.0); vSunUv = vec2(0.0);
  int k = clamp(int(aGrid.x), 0, min(uRowCount - 1, int(ceil(uTear * (layer == 0 ? 2.5 : layer == 1 ? 1.6 : 2.2) / uStep)) + 1)); ivec2 i = at(k, j); vec4 a = texelFetch(uRows, i, 0), b = texelFetch(uRows, i + ivec2(1, 0), 0), m = texelFetch(uRows, i + ivec2(2, 0), 0); float age = uTime - a.w;   // rows that are gone are folded together, so they cost no pixels
  if (age > 2.0 || age < -0.001 && k > 0) return;
  float sp = length(b.xyz - uWind), drag = uDragA[layer] * pow(sp + 0.5, uDragB[layer]); age = max(age, 0.0);
  // finer water is thrown higher and more unevenly
  vec4 n1 = textureLod(uSheet, m.yz * vec2(0.11, 0.0625) + L * 0.37, 3.0) - 0.5, n2 = textureLod(uSheet, m.yz * vec2(0.31, 0.1875) + L * 0.23 + 0.5, 3.0) - 0.5; vec3 v = b.xyz;
  v *= 1.0 + 0.16 * n1.b + (layer == 2 ? 0.10 + 0.2 * n2.b : 0.0); v.y += sp * ((layer == 1 ? 0.035 : 0.0) + (0.14 + 0.05 * L) * n1.b + 0.10 * n2.b);
  vec3 p = flight(a.xyz, v, drag, age); p += vec3(n2.b, 0.6 * n2.a, n1.a) * min(age, 0.5) * (layer == 0 ? 0.35 : 0.6);
  vec4 s0 = place(k, j - 1, layer), s1 = place(k, j + 1, layer);
  float dj = texelFetch(uRows, at(k, j + 1) + ivec2(2, 0), 0).y - texelFetch(uRows, at(k, j - 1) + ivec2(2, 0), 0).y;
  vec3 ds = (s1.xyz - s0.xyz) / max(abs(dj), 0.02), dt = flightVel(b.xyz, drag, age) - uBoatVel; vec3 n = cross(ds, dt); float area = length(n);
  // Volume is kept: the sheet thins as its cells stretch.
  float h = b.w / max(area, 0.6); vBoat = toBoat(p);
  vec4 e = viewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * e;
  vRay = p - cameraPosition; vec3 ray = normalize(vRay); float shade = boatShade(p);
  // Pulled apart, as at the stern in a tight turn, the film tears sooner. Without this its pattern would only be stretched, into large straight-edged holes.
  float pull = layer == 2 ? 1.0 : clamp(length(ds) * 0.4, 1.0, 2.5);
  vMat = vec4(m.yz, age * pull, h); vP = vec4(-e.z, k == 0 ? 1.0 : p.y - m.x, m.w, shade);
  vSingle = uSunE * shade * phase(ray); vNormal = area > 1e-5 ? n / area : vec3(0.0, 1.0, 0.0); vSunUv = vec2(dot(normalize(ds + 1e-5), uSunDir), dot(normalize(dt + 1e-5), uSunDir));
}`;

export const SHEET_FS = /* glsl */`${FRAG}${INSIDE}#define PI 3.14159265
uniform sampler2D uSheet; uniform vec3 uSunE, uSkyE, uSunDir; uniform float uTear; // seconds until the sheet is torn
in vec4 vMat, vP; in vec3 vSingle, vNormal, vRay, vBoat; in vec2 vSunUv; flat in int vLayer;
out vec4 outColor;
void main() {
  float h = vMat.w; if (h < 1e-5) discard; h *= outside(vBoat); if (h < 1e-5) discard;
  float age = vMat.z, b = age / uTear;
  vec2 uv = vMat.xy * 0.5 * (vLayer == 1 ? vec2(0.8, 0.7) : vec2(1.0)) + vec2(0.37, 0.61) * float(vLayer);
  vec2 g = fwidth(uv) * float(textureSize(uSheet, 0).x); float lod = max(0.0, log2(max(g.x, g.y))), soft = 0.10 + 0.10 * lod;
  vec4 t = texture(uSheet, uv); float clump = vLayer == 0 ? texture(uSheet, uv * vec2(0.5, 0.25) + vec2(0.19, 0.43)).b * 0.6 + t.b * 0.4 : t.b, gust = exp(3.0 * (clump - 0.5) + 0.5 * vP.z), tau, white;
  if (lod < 0.01 && max(g.x, g.y) < 0.6) { vec4 f = textureGrad(uSheet, uv * 3.7 + 0.31, dFdx(uv) * 3.7, dFdy(uv) * 3.7); float n = smoothstep(0.6, 0.2, max(g.x, g.y)); t = mix(t, clamp(vec4(t.r + 0.55 * (f.r - 0.5), max(t.g * (0.5 + f.a), f.g * 0.9), t.b + 0.5 * (f.b - 0.5), t.a + 0.5 * (f.a - 0.5)), 0.0, 1.0), n); }     // near the lens the drawn pattern alone would look like paint
  if (vLayer == 0) {
    // Glassy where it leaves the hull, white as soon as it crumples and breaks into drops: the same water, but in ever finer pieces.
    white = smoothstep(0.0, 1.0, (age - 0.015) / 0.10 + 1.2 * (t.a - 0.5) + 0.8 * (clump - 0.5));
    float thick = h * gust * mix(0.45 + 1.1 * t.a, 1.0, min(1.0, b)); tau = 0.75 * thick / mix(5.0e-3, 0.55e-3, white);
    // Holes open first where it is thin, grow into a net and leave threads and drops.
    float th = 0.95 * (1.0 - exp(-0.9 * b)) - 0.10 + 0.22 * exp(-thick / 1.2e-3) - 0.35 * (clump - 0.5), net = smoothstep(th, th + soft, t.r), td = mix(0.75, 0.25, min(1.0, b * 0.8)); tau *= max(net, 0.75 * smoothstep(td, td + soft, t.g) * min(1.0, 2.0 * b));
  } else if (vLayer == 1) {
    white = 1.0; tau = 0.10 * h * gust / 0.5e-3 * (0.12 + 1.2 * t.b * t.b * t.a + 1.7 * t.g) * smoothstep(0.02, 0.12, age) * exp(-0.8 * b) * smoothstep(1.6, 1.0, b);
  } else {
    white = 1.0; float c = 1.0 - exp(-400.0 * h * gust), th = mix(0.85, 0.35, c); tau = 0.9 * smoothstep(th, th + soft, t.g) * smoothstep(0.03, 0.12, age);
  }
  vec3 V = normalize(vRay), N0 = normalize(vNormal);
  // Torn spray is a layer some centimetres thick, not a skin: seen edge-on it must not draw a line.
  tau *= smoothstep(-0.03, 0.05, vP.y) * smoothstep(0.4, 2.2, vP.x) * mix(1.0, smoothstep(0.02, 0.35, abs(dot(N0, V))), clamp(b * 2.0, 0.0, 1.0)) * smoothstep(2.5, 1.4, b);
  if (tau < 0.006) discard; if (age > 0.01) tau *= smoothstep(0.0, 0.05, gap(vP.x));
  float a = 1.0 - exp(-tau); if (a < 0.006) discard;
  float relief = 0.85; if (vLayer == 0) { vec4 s = texture(uSheet, uv + normalize(vSunUv + 1e-4) * 0.018); relief = clamp(0.80 + dot(t - s, vec4(0.5, 0.0, 0.8, 0.6)), 0.15, 1.3); }
  float dense = (1.0 - exp(-0.8 * tau)) * white;
  vec3 N = normalize(N0 + 0.55 * (vec3(t.a, t.r, t.b) - 0.5)); if (dot(N, V) > 0.0) N = -N;
  float lit = 0.60 + 0.40 * abs(dot(N, uSunDir));
  vec3 col = vSingle * mix(1.0, 0.45, dense) * relief + 0.255 * (uSunE * vP.w * dense * relief * lit + uSkyE * (0.45 + 0.45 * dense) * (0.55 + 0.45 * relief));
  if (vLayer == 0 && white < 1.0) { // mirror light on the unbroken film
    float F = 0.02 + 0.98 * pow(1.0 - abs(dot(N, V)), 5.0); vec3 H = normalize(uSunDir - V); float sp = pow(max(dot(N, H), 0.0), 220.0) * 18.0;
    col = mix(col * 0.6 + F * uSkyE / PI + (0.02 + F) * sp * uSunE * vP.w * 0.3, col, white); a = max(a, (1.0 - white) * min(1.0, F * 1.5) * min(1.0, tau * 8.0));
  }
  outColor = vec4(col * a, a);
}`;
