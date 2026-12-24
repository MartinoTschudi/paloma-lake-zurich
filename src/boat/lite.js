// The boat for slower graphics chips, and the stand-in ("proxy") that every quality uses for shadow map, hull under water and mirror image.
// Everything opaque is one mesh, one material and so one draw call: each point carries the number of its surface and of its joint.
// What changes slowly over the boat (sky light, wetness, light thrown up by the sea) is worked out per point, not per pixel; the pixel
// shader makes about 7 texture fetches at 'low' and 10 to 14 at 'medium', against about 40 in materials.js.
import * as THREE from 'three';
import { SURFACE, KIND, WEATHER, PANES, WET_STATIONS, WET_Z0, WET_Z1 } from './materials.js';
import { SLOPE_RANGE } from './textures.js';

// 'blades' is the propeller without its hub, so that it can give way to a disc when it turns too fast to see
export const JOINTS = ['static', 'wheel', 'throttle', 'foot', 'leg', 'prop', 'rod', 'needle_rpm', 'needle_temp', 'blades'];
const K = KIND, LEVEL = { proxy: 0, low: 1, medium: 2 };

// How strongly the noise colours each kind at 'low': clouds, speckle, fibres, and dust on what faces up
const MOTTLE = { [K.POLISHED]: [-0.10, -0.06, 0, 0], [K.BRUSHED]: [-0.12, -0.05, 0.10, 0], [K.VINYL]: [-0.10, -0.05, 0, 0], [K.CARPET]: [0.40, 0.70, 0, 0], [K.RUBBER]: [-0.10, 0.10, 0, 0.42], [K.CAST]: [0.15, 0.10, 0, 0.05],
  [K.ABS]: [0.05, 0.10, 0, 0.03], [K.ANTIFOUL]: [0.35, 0.30, 0.24, 0.10], [K.RUST]: [0.5, 0.3, 0, 0], [K.PLY]: [0.1, 0.05, 0.35, 0] };

function tables(level) {
  const A = [], B = [], C = [];
  for (const s of SURFACE) {
    let [r, g, b, rough, metal, kind, repeat, strength] = s;
    if (kind === K.BRUSHED) { metal = 0.86; rough += 0.09; r = r * 0.86 + 0.07; g = g * 0.86 + 0.07; b = b * 0.86 + 0.07; }   // the mean of the oxide bloom that the full shader draws spot by spot
    if (kind === K.POLISHED) rough += 0.02; if (kind === K.ANTIFOUL) { r += 0.016; g += 0.017; b += 0.017; } if (kind === K.GELCOAT || kind === K.PAINT) { repeat = 2.6; if (!level) { r = r * 0.50 + 0.006; g = g * 0.58 + 0.0145; b = b * 0.65 + 0.0115; } }   // the proxy has no shader for weathered lacquer
    A.push(new THREE.Vector4(r, g, b, rough)); B.push(new THREE.Vector4(metal, kind, repeat, strength)); C.push(new THREE.Vector4(...(MOTTLE[kind] ?? [0, 0, 0, 0])));
  }
  return { uMatA: { value: A }, uMatB: { value: B }, uMatC: { value: C } };
}

const VERT = /* glsl */`
#include <common>
#include <shadowmap_pars_vertex>
#include <clipping_planes_pars_vertex>
attribute vec4 light, broad, kind;
uniform mat4 uJoint[JOINT_COUNT], uBoatInv; uniform vec4 uMatA[ROWS], uMatB[ROWS], uMatC[ROWS]; uniform vec2 uWet[STATIONS];
uniform vec3 uBounce, uSunDirW, uSunE, uUpBoat; uniform float uSeaY;
flat varying vec4 vA, vB;
centroid varying vec4 vN, vAmb;
#if LEVEL > 0
flat varying vec4 vC; flat varying int vAxis; varying vec3 vObj; varying vec4 vWorld; centroid varying vec4 vOcc;
#else
varying vec3 vWorld; centroid varying float vGloss;
#endif
#if LEVEL > 1
varying vec4 vBoat; uniform float uSpray;
float freshDrops(vec3 b, vec3 n) { return uSpray * smoothstep(-0.6, 0.3, n.y) * (0.35 + 0.65 * smoothstep(-0.4, -2.0, b.z)); }
#endif
#ifdef ENV_VERTEX
#define ENVMAP_TYPE_CUBE_UV
#include <cube_uv_reflection_fragment>
uniform sampler2D envMap; uniform mat3 envMapRotation; uniform float envMapIntensity;
#endif
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float insideCockpit(vec3 b) { return smoothstep(0.03, -0.03, abs(b.x) - 0.74) * smoothstep(0.03, -0.03, abs(b.z + 0.1) - 1.28) * smoothstep(0.1, 0.16, b.y); }
void main() {
  int row = int(kind.x + 0.5); mat4 M = modelMatrix * uJoint[int(kind.y + 0.5)]; vec4 w = M * vec4(position, 1.0), mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
  // Ribs of a few millimetres shrink below a pixel a few metres away; from there on their average stands in for them
  float ribs = length(broad.xyz), far = smoothstep(0.985, 0.95, ribs);
  #if LEVEL > 0
  far *= smoothstep(0.7, 2.4, -mvPosition.z / projectionMatrix[1][1] * 2.0);
  #endif
  vec3 n = normalize(mat3(M) * mix(normal, broad.xyz / max(ribs, 0.05), far)); vec4 L = light; L.rgb *= mix(1.0, clamp(broad.w / max(lum(L.rgb), 0.01), 0.0, 8.0), far); L.a = mix(L.a, 0.92, far);
  vec3 b = (uBoatInv * w).xyz; float inside = insideCockpit(b), sees = clamp(lum(L.rgb) * L.a, 0.0, 1.0); vec3 bounced = L.rgb * (1.0 - L.a) * uBounce, amb = bounced;
  #ifdef ENV_VERTEX
  amb += bilinearCubeUV(envMap, envMapRotation * normalize(n + uUpBoat * inside * (1.0 - sees) * 1.5), -2.0) * envMapIntensity * sees;   // the opening a hollow sees lies towards the sky
  #endif
  // sunlight thrown up by the water
  vec3 down = vec3(uSunDirW.x, -uSunDirW.y, uSunDirW.z); float nl = max(dot(n, down) * 0.8 + 0.2 * max(-n.y, 0.0), 0.0), high = max(w.y - uSeaY, 0.0);
  float up = uSunDirW.y < 0.02 ? 0.0 : (0.02 + 0.98 * pow(1.0 - min(uSunDirW.y + 0.1, 1.0), 5.0)) * nl * sees * sees * (1.0 - inside) * exp(-high * 0.5) * RECIPROCAL_PI;
  vA = uMatA[row]; vB = uMatB[row];
  #if LEVEL > 0
  vC = uMatC[row]; vec3 a = abs(normal); vAxis = a.x > a.y && a.x > a.z ? 0 : a.y > a.z ? 1 : 2; vObj = position;
  // how far above the wet line this point lies, metres; the cockpit stays dry
  float s = clamp((b.z - (WET_FROM)) * WET_STEP, 0.0, float(STATIONS) - 1.001); int i = int(s); vec2 l = mix(uWet[i], uWet[i + 1], fract(s));
  vN = vec4(n, b.y - mix(l.x, l.y, smoothstep(-0.1, 0.1, b.x)) + 5.0 * inside); vWorld = vec4(w.xyz, inside); vOcc = vec4(bounced, sees);
  vAmb = vec4(amb, up);
  #if LEVEL > 1
  vBoat = vec4(b, freshDrops(b, n) * (1.0 - 0.9 * inside));
  #endif
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * vec4(w.xyz + n * directionalLightShadows[0].shadowNormalBias * (1.0 + smoothstep(0.985, 0.95, ribs)), 1.0);
  #endif
  #else
  // The proxy throws the shadow but does not look it up: what sees little sky is taken to be out of the sun as well
  float sun = max(dot(n, uSunDirW), 0.0) * smoothstep(0.10, 0.50, sees), below = smoothstep(0.03, -0.12, w.y - uSeaY); vec3 col = vA.rgb * (1.0 - vB.x);
  sun = mix(sun, max(uSunDirW.y, 0.0) * max(0.25 + 0.4 * n.y, 0.02) * sees, 0.75 * below);   // water scatters the sun: soft light from above, so no bright hairlines along the chamfers
  vN = vec4(n, 0.0); vAmb = vec4(col * (amb + (up + sun * RECIPROCAL_PI) * uSunE), sees); vWorld = w.xyz; vGloss = sees * smoothstep(0.55, 0.25, vA.a + (vB.y > float(COATED) - 0.5 ? -0.3 : 0.0)) * (1.0 - below);   // water leaves next to no reflection on what lies in it
  #endif
  #include <clipping_planes_vertex>
}`;

const FRAG_HEAD = /* glsl */`
#include <common>
#include <cube_uv_reflection_fragment>
#include <shadowmap_pars_fragment>
#include <clipping_planes_pars_fragment>
uniform vec3 uBounce, uSunDirW, uSunE, uSeaBody; uniform vec2 uAnchor; uniform float uSeaY, uSeaTime, uChop;
uniform sampler2D uNoise, uRipple, uGrain, uDrops;
#ifdef USE_ENVMAP
uniform sampler2D envMap; uniform mat3 envMapRotation; uniform float envMapIntensity;
vec3 skyAt(vec3 d, float rough) { return textureCubeUV(envMap, envMapRotation * d, rough).rgb * envMapIntensity; }
vec3 skyNear(vec3 d, float rough) { return bilinearCubeUV(envMap, envMapRotation * d, floor(clamp(roughnessToMip(rough), -2.0, CUBEUV_MAX_MIP) + 0.5)) * envMapIntensity; }   // one fetch, for a roughness that is even over the surface
#else
vec3 skyAt(vec3 d, float rough) { return vec3(0.0); }
vec3 skyNear(vec3 d, float rough) { return vec3(0.0); }
#endif
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec2 slopeOf(vec4 t) { return (t.xy * 255.0 - 128.0) * SLOPE_UNIT; }
// Radiance from direction d. Below the horizon the ray meets rippled water a few metres away and is reflected up into the sky
vec3 worldAt(vec3 at, vec3 d, float rough) {
  if (d.y > 0.0) return skyAt(d, rough);
  float t = max(at.y - uSeaY, 0.03) / max(-d.y, 0.015), blur = t * (0.012 + rough * 0.7); vec2 hit = at.xz + uAnchor + d.xz * min(t, 60.0);
  vec2 a = slopeOf(textureLod(uRipple, hit * 0.4 + uSeaTime * vec2(0.021, 0.034), log2(max(blur * 0.4 * 512.0, 1.0))));
  #if LEVEL > 1
  vec2 b = slopeOf(textureLod(uRipple, hit.yx * 1.25 - uSeaTime * vec2(0.09, 0.05), log2(max(blur * 1.25 * 512.0, 1.0)))); vec2 s = vec2(a.x * 0.7 + b.y * 0.5, a.y * 0.7 + b.x * 0.5) * uChop * 0.5;
  #else
  vec2 s = a * 0.45 * uChop;
  #endif
  vec3 n = normalize(vec3(-s.x, 1.0, -s.y)); float c = max(dot(-d, n), 0.0), f = 0.02 + 0.98 * pow(1.0 - c, 5.0) * (1.0 - 0.45 * smoothstep(0.3, 6.0, blur * 10.0) * uChop);
  vec3 r = reflect(d, n); r.y = abs(r.y) + 0.03; return mix(uSeaBody, skyAt(normalize(r), clamp(max(rough, 0.12 + blur * 0.4), 0.0, 1.0)), f);
}
float lobe(float nh, float a) { float a2 = a * a, d = (nh * a2 - nh) * nh + 1.0; return a2 * RECIPROCAL_PI / max(d * d, 1e-7); }
float shield(float nl, float nv, float a) { return 0.5 / max(mix(2.0 * nl * nv, nl + nv, a), 1e-3); }
`;

const FRAG = /* glsl */`
flat varying vec4 vA, vB, vC; flat varying int vAxis; centroid varying vec4 vN, vAmb, vOcc; varying vec3 vObj; varying vec4 vWorld; uniform mat3 uBoatTurn; uniform mat4 uBoatInvF;
#if LEVEL > 1
varying vec4 vBoat;
vec3 gS = vec3(0.0); float gVar = 0.0;
void relief(sampler2D s, vec2 uv, float k) { vec4 t = texture2D(s, uv); vec2 e = slopeOf(t); gS += k * (vAxis == 0 ? vec3(0.0, e.y, e.x) : vAxis == 1 ? vec3(e.y, 0.0, e.x) : vec3(e.x, e.y, 0.0)); gVar += k * k * max(t.a * SLOPE_FULL - dot(e, e), 0.0); }
PANES
#endif
float glitterNet(vec3 w) {   // ripples focus the light they throw up into a moving net, sharp near the surface
  float h = max(w.y - uSeaY, 0.0), t = h / max(uSunDirW.y, 0.12), lod = 3.0 + 2.5 * h; vec2 p = w.xz + uAnchor + uSunDirW.xz * t; p += 0.035 * sin(p.yx * vec2(9.0, 7.7) + uSeaTime * vec2(0.9, 1.1)); float net = textureLod(uRipple, p * vec2(0.75, 0.6) + uSeaTime * vec2(0.06, -0.045), lod).b;
  #if LEVEL > 1
  net *= textureLod(uRipple, p.yx * vec2(0.55, 0.7) - uSeaTime * vec2(0.035, 0.05), lod).b;
  #else
  net *= 0.28;
  #endif
  return mix(0.72 + 4.6 * net, 1.0, smoothstep(0.4, 1.6, h));
}
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
// Tent over 3 x 3 texels from four hardware-filtered taps (Ignacio Castano)
float sunShadow() {
  vec4 q = vDirectionalShadowCoord[0]; vec3 c = q.xyz / q.w; c.z += directionalLightShadows[0].shadowBias; if (any(lessThan(c, vec3(0.0))) || any(greaterThan(c, vec3(1.0)))) return 1.0;
  vec2 size = directionalLightShadows[0].shadowMapSize, uv = c.xy * size, b = floor(uv + 0.5), st = uv + 0.5 - b; b = (b - 0.5) / size;
  vec2 wu = vec2(3.0 - 2.0 * st.x, 1.0 + 2.0 * st.x), wv = vec2(3.0 - 2.0 * st.y, 1.0 + 2.0 * st.y), u = vec2((2.0 - st.x) / wu.x - 1.0, st.x / wu.y + 1.0) / size.x, v = vec2((2.0 - st.y) / wv.x - 1.0, st.y / wv.y + 1.0) / size.y;
  float s = 0.0; 
  #if defined( SHADOWMAP_TYPE_PCF )
  s = (wu.x * wv.x * texture(directionalShadowMap[0], vec3(b + vec2(u.x, v.x), c.z)) + wu.y * wv.x * texture(directionalShadowMap[0], vec3(b + vec2(u.y, v.x), c.z)) + wu.x * wv.y * texture(directionalShadowMap[0], vec3(b + vec2(u.x, v.y), c.z)) + wu.y * wv.y * texture(directionalShadowMap[0], vec3(b + vec2(u.y, v.y), c.z))) / 16.0;
  #else
  return getShadow(directionalShadowMap[0], size, 1.0, directionalLightShadows[0].shadowBias, 1.0, q);
  #endif
  return mix(1.0, s, directionalLightShadows[0].shadowIntensity);
}
#else
float sunShadow() { return 1.0; }
#endif
void main() {
  #include <clipping_planes_fragment>
  vec3 N = normalize(vN.xyz), V = normalize(cameraPosition - vWorld.xyz), at = vWorld.xyz, bounced = max(vOcc.rgb, 0.0), amb = max(vAmb.rgb, 0.0); float sees = clamp(vOcc.a, 0.0, 1.0), inside = vWorld.w, open0 = clamp(sees + lum(bounced) / max(lum(uBounce), 1e-3), 0.0, 1.0);
  vec2 uv = vAxis == 0 ? vObj.zy : vAxis == 1 ? vObj.zx + 0.37 : vObj.xy + 0.71; vec3 turn = abs(dFdx(N)) + abs(dFdy(N)); float edge = min(max(turn.x, max(turn.y, turn.z)) * 0.5, 0.3);   // what bends within a pixel is a rougher mirror
  int kind = int(vB.y + 0.5); if (kind == ANTIFOUL) uv = vec2(vObj.z + 0.5 * vObj.x, 0.85 * (abs(vObj.x) + vObj.y));   // unrolled from the keel: the rounded bottom has no edge at which the projection could change unseen
  bool coated = kind >= COATED; vec3 col = vA.rgb, through = vec3(0.0); float rough = vA.a, metal = vB.x, haze = 0.0, top = smoothstep(0.35, 0.95, N.y), dusty = clamp(N.y * 1.2, 0.0, 1.0);
  float film = smoothstep(0.02, -0.035, vN.w);
  #if LEVEL > 1
  vec4 broad = texture2D(uNoise, uv * 1.7); float run = texture2D(uNoise, vec2(vBoat.y * 0.31, (vBoat.z + vBoat.x) * 1.3)).a, side = clamp(1.0 - abs(N.y) * 1.3, 0.0, 1.0), h = vN.w - side * ((run - 0.5) * 0.05 + (broad.r - 0.5) * 0.05);
  film = smoothstep(0.02, -0.035, h); float beads = max(0.75 * exp(-max(h, 0.0) * 9.0) * smoothstep(-0.02, 0.03, h), vBoat.w), coatVar = 0.0;
  #endif
  if (kind == GELCOAT || kind == PAINT) {
    vec4 n = texture2D(uNoise, uv * 2.6);
    #if LEVEL > 1
    vec4 f = texture2D(uNoise, uv * 7.0); float fade = (0.25 + 0.75 * top) * (0.6 + 0.4 * broad.r) * (kind == PAINT ? 0.6 : 1.0), scratch = f.b * smoothstep(0.25, 0.6, n.r) + 0.6 * n.b;
    relief(uRipple, uv * (kind == PAINT ? 20.0 : 11.0), kind == PAINT ? 0.030 : 0.0042); relief(uRipple, uv * 1.3, 0.0028);
    float salt = (0.2 + 0.4 * f.r) * (0.3 + 0.7 * top), veil = 0.012 * salt + 0.12 * salt * smoothstep(0.68, 0.85, f.g), scum = exp(-pow((vBoat.y - 0.43 - 0.05 * (n.r - 0.5)) / 0.045, 2.0)) * (1.0 - inside) * 0.09 * (0.5 + 0.5 * f.r), grime = smoothstep(0.75, 0.25, open0) * (0.4 + 0.6 * n.g);
    rough = 0.045 + 0.035 * fade * n.r + 0.16 * scratch + 0.03 * salt + 0.06 * grime;
    #else
    float fade = (0.25 + 0.75 * top) * 0.8 * (kind == PAINT ? 0.6 : 1.0), scratch = 0.8 * n.b, salt = (0.2 + 0.4 * n.g) * (0.3 + 0.7 * top), veil = 0.03 * salt, scum = 0.0, grime = smoothstep(0.75, 0.25, open0) * 0.7;
    rough = 0.06 + 0.02 * fade;
    #endif
    col = weathered(col, fade); col *= 1.0 - 0.04 * n.r; col += 0.018 * scratch; col = mix(col, vec3(0.30, 0.16, 0.08), scum); col *= 1.0 - 0.15 * grime; col = mix(col, vec3(0.55, 0.52, 0.5), veil); haze = 0.35 + 0.65 * fade;
    col *= mix(vec3(1.0), vec3(0.84, 0.74, 0.72), film); rough = mix(rough, 0.03, film); haze *= 1.0 - 0.8 * film;
  } else if (kind == WOOD) {
    // the grain runs level, along the boat on the sides and across it on the panels that face aft
    vec2 v = vAxis == 0 ? vObj.zy : vAxis == 1 ? vObj.xz : vObj.xy;
    #if LEVEL > 1
    v.y += (texture2D(uNoise, v * vec2(0.30, 0.9)).r - 0.5) * 0.05;
    #endif
    float ribbon = texture2D(uNoise, v * vec2(0.35, 1.7)).a, fibre = texture2D(uNoise, v * vec2(1.2, 5.0) + 0.3).a, pores = smoothstep(0.60, 0.78, texture2D(uNoise, v * vec2(5.5, 6.5) + 0.6).a);
    col = mix(col * vec3(0.50, 0.38, 0.32), col * vec3(1.30, 1.02, 0.78), clamp(0.18 + 0.85 * ribbon + 0.45 * (fibre - 0.5), 0.0, 1.0)) * (1.0 - 0.45 * pores); col *= 1.0 + 0.30 * (ribbon - 0.5) * (1.0 - dot(V, N));
    rough = 0.17; haze = 0.25; col = mix(col, col * 0.6, smoothstep(0.3, 0.1, open0) * 0.3);
    #if LEVEL > 1
    relief(uRipple, uv * 9.0, 0.010);
    #endif
  } else if (kind == LENS) { col = vA.rgb;
  } else {
    vec4 n = texture2D(uNoise, uv * vB.z); 
    #if LEVEL > 1
    if (kind == POLISHED) { rough += 0.10 * vB.w * smoothstep(0.45, 0.8, n.r) + 0.12 * n.b - 0.02; col *= 1.0 - 0.12 * vB.w * smoothstep(0.6, 0.85, n.r) * n.g; float pit = smoothstep(0.80, 0.86, texture2D(uNoise, uv * 23.0).g) * smoothstep(0.5, 0.7, broad.r); col = mix(col, vec3(0.10, 0.075, 0.05), pit * 0.5 * vB.w); rough += pit * 0.35; }
    else if (kind == BRUSHED) { float s = texture2D(uNoise, uv * 2.6).a, bloom = 0.12 * smoothstep(0.2, 0.9, n.r * 0.5 + broad.r * 0.5) - 0.05; rough += 0.10 * (s - 0.4) + 0.10 * (n.r - 0.5) + 0.10 * n.b + bloom * 0.2; col *= 0.95 + 0.10 * (s - 0.5); metal -= bloom; relief(uRipple, uv * 16.0, 0.012); }
    else if (kind == VINYL) {
      vec4 t = texture2D(uGrain, uv * vB.z); vec2 e = slopeOf(t); float k = vB.w * 0.30, seen = 1.0 - 0.85 * smoothstep(0.0, 1.0, length(dFdx(vObj)) * vB.z * 9.0); gS += k * (vAxis == 0 ? vec3(0.0, e.y, e.x) : vAxis == 1 ? vec3(e.y, 0.0, e.x) : vec3(e.x, e.y, 0.0)); gVar += k * k * max(t.a * SLOPE_FULL - dot(e, e), 0.0);
      relief(uRipple, uv * 3.1, 0.05 * vB.w); col *= (1.0 - 0.16 * (1.0 - smoothstep(0.1, 0.55, t.b)) * seen) * mix(vec3(1.0), vec3(0.93, 0.90, 0.84), smoothstep(0.4, 0.8, broad.r) * 0.7) * (1.0 - 0.05 * n.g * n.r); col = mix(col, col * vec3(0.72, 0.66, 0.58), smoothstep(0.42, 0.12, open0) * 0.45); rough += 0.10 * (n.r - 0.5) + 0.08 * smoothstep(0.5, 0.8, broad.r);
    } else if (kind == CARPET) {
      vec4 t = texture2D(uGrain, uv * 21.0), m = texture2D(uNoise, uv * 5.0); float close = 1.0 - smoothstep(0.0, 1.0, length(dFdx(vObj)) * vB.z * 40.0); col *= mix(0.92, 0.45 + 1.05 * (n.g * 0.7 + t.b * 0.3), 0.35 + 0.65 * close) * (0.80 + 0.40 * m.r); col = mix(col, vec3(0.20, 0.17, 0.14), 0.18 * smoothstep(0.5, 0.75, broad.r)); relief(uGrain, uv * 21.0, 0.8);
    } else if (kind == RUBBER) { float dust = (0.25 + 0.30 * smoothstep(0.2, 0.9, n.r * 0.6 + broad.r * 0.4)) * smoothstep(-0.2, 0.8, N.y); col = mix(col, vec3(0.13, 0.13, 0.125), dust * 0.45); rough += 0.12 * dust + 0.10 * (n.g - 0.5); relief(uGrain, uv * 45.0, 0.10 * vB.w); }
    else if (kind == CAST) { float worn = smoothstep(0.86, 0.90, n.r * 0.75 + n.g * 0.28 + 0.06 * broad.r); col = mix(col, vec3(0.36, 0.37, 0.38), worn * 0.7); metal = worn * 0.7; rough += 0.18 * (n.r - 0.4) + 0.06; relief(uRipple, uv * 26.0, 0.07); }
    else if (kind == ABS) { float dust = smoothstep(0.35, 0.85, broad.r) * smoothstep(0.2, 0.9, N.y); col = mix(col, vec3(0.16, 0.155, 0.15), (0.4 + 0.6 * n.g) * dust * 0.03); rough += 0.04 * dust; relief(uGrain, uv * vB.z, vB.w * 0.30); }
    else if (kind == ANTIFOUL) {
      vec4 m = texture2D(uNoise, uv * 13.0); float stroke = texture2D(uNoise, uv * 2.2).a; col = vA.rgb - vec3(0.016, 0.017, 0.017); col *= 0.86 + 0.24 * stroke; col = mix(col, vec3(0.085, 0.088, 0.09), 0.16 * smoothstep(0.25, 0.85, n.r) + 0.16 * m.g + 0.10 * stroke); rough += 0.14 * (m.r - 0.5); relief(uRipple, uv * 14.0, 0.045);
      col = mix(col, vec3(0.045, 0.050, 0.034), smoothstep(0.42, 0.33, vBoat.y) * smoothstep(0.5, 0.8, n.r) * 0.2);
    } else if (kind == RUST) { col = mix(col, vec3(0.19, 0.075, 0.03), smoothstep(0.35, 0.7, n.r)); rough += 0.2 * (n.g - 0.4); relief(uRipple, uv * 40.0, 0.12); }
    else if (kind == PLY) { col *= 0.80 + 0.35 * texture2D(uNoise, uv * 6.0).a; rough += 0.12 * (n.r - 0.5); }
    else rough += vB.w * (0.5 * (n.r - 0.45) + 0.5 * n.b);
    #else
    col *= max(1.0 + dot(vC.xyz, n.rga - 0.5), 0.0); col = mix(col, vec3(0.13, 0.13, 0.125), vC.w * dusty * (0.35 + 0.5 * n.r)); if (kind == VINYL) col = mix(col, col * vec3(0.72, 0.66, 0.58), smoothstep(0.42, 0.12, open0) * 0.45);
    #endif
    if (metal < 0.5) col *= mix(1.0, kind == ANTIFOUL ? 0.45 : 0.7, film);
    rough = mix(rough, min(rough, kind == ANTIFOUL ? 0.2 : 0.12), film * 0.85);
  }
  #if LEVEL > 1
  gS *= 1.0 - 0.55 * film; gVar *= 1.0 - 0.6 * film; if (coated && film > 0.02) relief(uRipple, uv * vec2(5.0, 1.6), 0.02 * film);
  if (beads > 0.03 && kind != ANTIFOUL && kind != CARPET) {
    float sharp = 1.0 - smoothstep(0.004, 0.016, length(dFdx(vObj)) * 6.5); if (sharp > 0.01) { vec4 t = texture2D(uDrops, uv * 6.5); vec2 e = slopeOf(t); float on = t.a * step(t.b, beads) * step(0.05, t.b) * sharp; gS += on * (vAxis == 0 ? vec3(0.0, e.y, e.x) : vAxis == 1 ? vec3(e.y, 0.0, e.x) : vec3(e.x, e.y, 0.0)); rough = mix(rough, 0.05, on); if (metal < 0.5) col *= 1.0 - 0.28 * on; } else gVar += 0.004 * beads;
  }
  vec3 s = uBoatTurn * gS; N = normalize(N - (s - N * dot(s, N))); rough = sqrt(sqrt(min(pow4(max(rough, 0.045)) + gVar, 1.0)));
  #endif
  rough = clamp(rough + edge, 0.05, 1.0);

  // light: sky and bounce, the sun with its shadow, and one mirror lobe; on lacquer that lobe is the clear coat
  float nl = dot(N, uSunDirW), nv = clamp(abs(dot(N, V)), 0.02, 1.0), sh = 0.0; vec3 sun = vec3(0.0);
  if (nl > 0.0) { sh = sunShadow(); sun = uSunE * (nl * sh);
    #if LEVEL > 1
    if (sh > 0.0 && vBoat.y > 0.3 && vBoat.z > -2.0) sun *= btPanes(vBoat.xyz);
    #endif
  }
  if (vAmb.w > 0.0005) amb += uSunE * vAmb.w * (coated || kind == ANTIFOUL ? glitterNet(at) : 1.0);
  vec3 F0 = mix(vec3(0.04), col, metal), R = reflect(-V, N); vec4 k = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04); float a4 = min(k.x * k.x, exp2(-9.28 * nv)) * k.x + k.y; vec2 AB = vec2(-1.04, 1.04) * a4 + k.zw; vec3 Fe = F0 * AB.x + AB.y;
  vec3 H = normalize(V + uSunDirW); float nh = max(dot(N, H), 0.0), a = rough * rough, nlc = max(nl, 0.0), peak = min(lobe(nh, a) * shield(nlc, nv, a), 60.0); if (kind == BRUSHED) peak /= 1.0 + peak * 0.5;   // the thin bars of the frame: a milder peak, or their edges break up into dots
  vec3 Fs = F0 + (1.0 - F0) * pow(1.0 - max(dot(V, H), 0.0), 5.0), spec = sun * Fs * peak;
  // what stands in the way of the mirrored sky is lit too
  float so = clamp(pow(nv + sees, exp2(-16.0 * rough - 1.0)) - 1.0 + sees, 0.0, 1.0); vec3 hidden = min(bounced / max(1.0 - sees, 0.15) + bounced * 0.5, uBounce);
  #if LEVEL > 1
  float plain = smoothstep(0.3, 0.5, rough); vec3 seen = vec3(0.0); if (plain < 1.0) seen = worldAt(at, R, rough) * (1.0 - plain); if (plain > 0.0) seen += skyAt(normalize(mix(R, N, pow4(rough))), rough) * plain;
  #else
  vec3 seen = coated || metal > 0.5 && vA.a < 0.3 ? worldAt(at, R, rough) : skyNear(R, vA.a);
  #endif
  spec += mix(hidden, seen, so) * Fe;
  if (kind == LENS) {   // light comes through from the other side and picks up the colour on the way
    vec3 T = refract(-V, N, 1.0 / 1.49); T = normalize(mix(T, -V, 0.5) + vec3(0.0, 0.25, 0.0)); vec3 tint = col * col; through = (skyNear(T, 0.25) * 0.5 + uBounce * 0.12) * open0 * tint + uSunE * tint * 0.05 * open0; col *= 0.25;
  }
  vec3 body = col * (1.0 - metal) * (amb + sun * RECIPROCAL_PI);
  if (coated) { body *= 1.0 - Fe.g; spec += sun * haze * 0.045 * lobe(nh, 0.12) * shield(nlc, nv, 0.12) + haze * 0.03 * amb; }   // the wide, weak lobe of scratched and weathered resin
  gl_FragColor = vec4(max(body + spec + through, vec3(0.0)), 1.0);
}`;

const FRAG_PROXY = /* glsl */`
flat varying vec4 vA, vB; centroid varying vec4 vN, vAmb; varying vec3 vWorld; centroid varying float vGloss;
void main() {
  #include <clipping_planes_fragment>
  vec3 c = max(vAmb.rgb, 0.0);
  if (vGloss > 0.02) {   // lacquer and polished metal mirror the sky; one fetch
    vec3 N = normalize(vN.xyz), V = normalize(cameraPosition - vWorld), F0 = mix(vec3(0.04), vA.rgb, vB.x); float nv = clamp(dot(N, V), 0.0, 1.0);
    c += skyNear(reflect(-V, N), vB.x > 0.5 ? 0.35 : 0.1) * (F0 + (1.0 - F0) * pow(1.0 - nv, 5.0) * 0.8) * vGloss;
  }
  gl_FragColor = vec4(c, 1.0);
}`;

// The windscreen: fresnel mirror, a green tint, salt that lights up against the sun; drops at 'medium'
const FRAG_GLASS = /* glsl */`
flat varying int vAxis; centroid varying vec4 vN; varying vec3 vObj; varying vec4 vWorld; varying vec4 vBoat; uniform mat4 uBoatInvF; uniform mat3 uBoatTurn; uniform float uGlassDetail, uSpray;
void main() {
  #include <clipping_planes_fragment>
  vec3 V = normalize(cameraPosition - vWorld.xyz), N = normalize(vN.xyz) * (gl_FrontFacing ? 1.0 : -1.0); if (dot(N, V) < 0.0) N = -N; vec2 uv = vAxis == 0 ? vObj.zy : vObj.xy;
  float ci = clamp(dot(V, N), 0.02, 1.0), ct = sqrt(1.0 - (1.0 - ci * ci) / 2.3104), rs = (ci - 1.52 * ct) / (ci + 1.52 * ct), rp = (ct - 1.52 * ci) / (ct + 1.52 * ci), r1 = 0.5 * (rs * rs + rp * rp), slab = 2.0 * r1 / (1.0 + r1);   // both faces and the light that bounces between them
  vec3 pass = pow(vec3(0.955, 0.985, 0.965), vec3(1.0 / ct)), Rg = reflect(-V, N), Rb = mat3(uBoatInvF) * Rg, hit = vBoat.xyz + Rb * max(vBoat.y - 0.9, 0.0) / max(-Rb.y, 1e-3);
  float cabin = step(Rb.y, -1e-3) * smoothstep(0.80, 0.70, abs(hit.x)) * smoothstep(-1.36, -1.26, hit.z) * smoothstep(1.3, 1.1, hit.z); vec3 seat = uBounce * mix(vec3(0.020, 0.020, 0.021), vec3(0.32, 0.28, 0.22), smoothstep(-0.55, -0.35, hit.z) * 0.6);
  vec3 color = (cabin > 0.99 ? seat : mix(worldAt(vWorld.xyz, Rg, 0.05), seat, cabin)) * slab; float keep = (1.0 - slab) * lum(pass); vec3 back = (pass / lum(pass) - 1.0) * uBounce * 0.25 * keep;
  float mu = dot(-V, uSunDirW), g = 0.72, phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5) * 0.25; vec4 d3 = texture2D(uNoise, uv * 9.0);
  #if LEVEL > 1
  vec4 d1 = texture2D(uNoise, uv * 3.1);
  #else
  vec4 d1 = vec4(0.55, d3.gb, 0.0);
  #endif
  float veil = 0.10 + 0.5 * smoothstep(0.35, 0.8, d1.r), speck = smoothstep(0.70, 0.84, d3.g) * 0.035 * veil;
  #if LEVEL > 1
  vec4 d2 = texture2D(uDrops, uv * 7.0 + 0.3); speck += smoothstep(0.0, 0.25, d2.a) * smoothstep(0.75, 0.3, d2.a) * step(d2.b, 0.40) * smoothstep(0.35, 0.7, d3.r) * 0.12 * veil;
  #endif
  speck = uGlassDetail * clamp(speck + 0.004 * veil + 0.012 * d1.b, 0.0, 0.5) * (1.0 + 1.5 * smoothstep(1.2, 1.05, vBoat.y));
  color += speck * (uSunE * RECIPROCAL_PI * (phase * 0.8 + 0.12) + uBounce * 0.3); keep *= 1.0 - speck * 0.8;
  float amount = uSpray * 0.8;
  if (amount > 0.03) {   // a drop is a small wide-angle lens: it shows the scene behind it upside down, and the sun as a spark
    float sharp = 1.0 - smoothstep(0.004, 0.016, length(dFdx(vObj)) * 5.0); vec4 t = texture2D(uDrops, (vAxis == 0 ? vObj.zy : vObj.zx) * 5.0); float bead = t.a * step(t.b, amount) * step(0.05, t.b) * sharp;
    if (bead > 0.002) { vec2 e = slopeOf(t); vec3 s = uBoatTurn * (vAxis == 0 ? vec3(0.0, e.y, e.x) : vec3(e.y, 0.0, e.x)), Nw = normalize(N - (s - N * dot(s, N))), T = normalize(-V + (Nw - N) * 2.2); vec3 lens = skyNear(T, 0.2) * 0.92 + uSunE * 0.6 * smoothstep(0.985, 1.0, dot(T, uSunDirW)); color = mix(color, lens, bead * 0.9); keep *= 1.0 - bead * 0.9; back *= 1.0 - bead; }
  }
  gl_FragColor = vec4(max(color + back, vec3(0.0)), 1.0 - keep);
}`;

function defines(level) {
  const k = ['POLISHED', 'BRUSHED', 'VINYL', 'CARPET', 'RUBBER', 'CAST', 'ABS', 'ANTIFOUL', 'LENS', 'RUST', 'PLY', 'GELCOAT', 'PAINT', 'WOOD'].map(n => `#define ${n} ${K[n]}`).join('\n');
  return `${k}\n#define COATED ${K.GELCOAT}\n#define LEVEL ${level}\n#define JOINT_COUNT ${JOINTS.length}\n#define ROWS ${SURFACE.length}\n#define STATIONS ${WET_STATIONS}\n#define WET_FROM ${WET_Z0.toFixed(2)}\n#define WET_STEP ${((WET_STATIONS - 1) / (WET_Z1 - WET_Z0)).toFixed(4)}\n#define SLOPE_UNIT ${(SLOPE_RANGE / 127.5).toFixed(8)}\n#define SLOPE_FULL ${(SLOPE_RANGE * SLOPE_RANGE).toFixed(1)}\n`;
}

// A standard material whose whole shader is replaced. three.js keeps feeding it the sky's reflection map, the shadow map and the clipping planes.
function own(name, u, level, frag, extra = {}) {
  const m = new THREE.MeshStandardMaterial({ name, ...extra }), D = defines(level), t = name === 'boat_lite_glass' ? {} : tables(level);
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, u, t);
    // The sky's light is fetched per point. three.js describes the layout of its reflection map only to the pixel shader
    const h = s.envMapCubeUVHeight, mip = h ? Math.log2(h) - 2 : 0, env = h ? `#define ENV_VERTEX\n#define CUBEUV_TEXEL_WIDTH ${1 / (3 * Math.max(2 ** mip, 112))}\n#define CUBEUV_TEXEL_HEIGHT ${1 / h}\n#define CUBEUV_MAX_MIP ${mip}.0\n` : '';
    s.vertexShader = D + env + (extra.transparent ? GLASS_VERT : VERT); s.fragmentShader = D + WEATHER + FRAG_HEAD + frag;
  };
  m.customProgramCacheKey = () => name + level; return m;
}
const GLASS_VERT = /* glsl */`
#include <common>
#include <shadowmap_pars_vertex>
#include <clipping_planes_pars_vertex>
flat varying int vAxis; centroid varying vec4 vN; varying vec3 vObj; varying vec4 vWorld; varying vec4 vBoat; uniform mat4 uBoatInv;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0), mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition; vWorld = w; vObj = position; vBoat = vec4((uBoatInv * w).xyz, 0.0); vN = vec4(normalize(mat3(modelMatrix) * normal), 0.0); vAxis = abs(normal.x) > 0.6 ? 0 : 2;
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  vDirectionalShadowCoord[0] = vec4(0.0);
  #endif
  #include <clipping_planes_vertex>
}`;
export function makeLite(u, quality) {
  const level = LEVEL[quality];
  return { all: own('boat_lite', u, level, FRAG.replace('PANES', () => PANES)), glass: own('boat_lite_glass', u, level, FRAG_GLASS, { transparent: true, premultipliedAlpha: true, depthWrite: false }) };
}
export const makeProxyMaterial = u => own('boat_proxy', u, 0, FRAG_PROXY);

// For the shadow map: only the joints matter
export function makeDepthMaterial(u) {
  const m = new THREE.MeshDepthMaterial({ name: 'boat_depth', depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = s => {
    s.uniforms.uJoint = u.uJoint; s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nattribute vec4 kind; uniform mat4 uJoint[${JOINTS.length}];`).replace('#include <begin_vertex>', 'vec3 transformed = (uJoint[int(kind.y + 0.5)] * vec4(position, 1.0)).xyz;');
  };
  m.customProgramCacheKey = () => 'boat_depth'; return m;
}
