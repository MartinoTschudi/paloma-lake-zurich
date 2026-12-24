// The boat's surfaces. The model's ~35 named materials are drawn by three shaders, so the whole boat costs a dozen draw calls:
//   coat   smooth lacquer over colour: gelcoat, red paint, varnished mahogany (MeshPhysicalMaterial with clearcoat)
//   base   everything else that is opaque: metals, rubber, vinyl, carpet, plastics, antifouling, lamp lenses (MeshStandardMaterial)
//   glass  the windscreen
// A per-vertex number picks a row of the tables below. Detail comes from repeating textures (textures.js) laid on in object space.
import * as THREE from 'three';
import { makeTextures, SLOPE_RANGE } from './textures.js';

// CAD colours; sRGB hex as in the part sources
const lin = h => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };   // Color() converts sRGB hex to linear
const PLAIN = 0, POLISHED = 1, BRUSHED = 2, VINYL = 3, CARPET = 4, RUBBER = 5, CAST = 6, ABS = 7, ANTIFOUL = 8, LENS = 9, RUST = 10, DIAL = 11, PLY = 12;
const GELCOAT = 0, PAINT = 1, WOOD = 2;

// name: [colour, roughness, metalness, kind, repeats per metre, strength]
const BASE = {
  antifoul: [0x17181b, 0.62, 0, ANTIFOUL, 3, 1], rubber: [0x26272a, 0.6, 0, RUBBER, 9, 0.5], rubber_panel: [0x34363b, 0.58, 0, RUBBER, 9, 0.45],
  // bare aluminium is brighter than its CAD colour; half a century of salt has dulled it
  alloy: [0xcfd2d6, 0.3, 1, BRUSHED, 7, 1], plastic: [0x1f2023, 0.42, 0, PLAIN, 14, 0.25], instrument: [0x141517, 0.3, 0, PLAIN, 14, 0.15],
  nylon: [0xe6e4dc, 0.36, 0, PLAIN, 12, 0.2], letters: [0xf7f7f4, 0.28, 0, PLAIN, 6, 0.1], dash: [0x242529, 0.5, 0, ABS, 34, 0.55],
  wood_dark: [0x3a2a24, 0.5, 0, PLY, 4, 0.5], steel: [0xb9b8b2, 0.28, 1, POLISHED, 9, 1], vinyl_black: [0x18181a, 0.46, 0, VINYL, 21, 0.5],
  vinyl_brown: [0x4a332a, 0.48, 0, VINYL, 21, 0.55], vinyl_cream: [0xe3dbc6, 0.44, 0, VINYL, 19, 0.42], vinyl_white: [0xeeece5, 0.42, 0, VINYL, 19, 0.38],
  piping: [0x80392f, 0.38, 0, VINYL, 40, 0.15], carpet: [0x564b47, 0.95, 0, CARPET, 16, 1],
  chrome: [0xc4c6c6, 0.07, 1, POLISHED, 7, 0.5], gauge_green: [0x2f7f68, 0.4, 0, DIAL, 10, 0], gauge_marks: [0xece5cf, 0.45, 0, DIAL, 10, 0],
  needle: [0xe0452f, 0.38, 0, DIAL, 10, 0], blue: [0x2a7fd4, 0.3, 0, PLAIN, 14, 0.1], drive: [0x25272c, 0.4, 0, CAST, 12, 1], propeller: [0x1b1c1f, 0.42, 0, CAST, 12, 1],
  rust: [0x6d5446, 0.75, 0.25, RUST, 14, 1], wheel_rim: [0x222326, 0.42, 0, VINYL, 44, 0.28],
  lens_clear: [0xe9eeee, 0.05, 0, LENS, 10, 0], lens_red: [0xb0121c, 0.05, 0, LENS, 10, 0], lens_green: [0x0c7a4a, 0.05, 0, LENS, 10, 0],
};
const COAT = {
  gelcoat: [0xc41b0a, 0.34, 0, GELCOAT, 11, 1], brown_gelcoat: [0x3a2925, 0.36, 0, GELCOAT, 11, 1], red_paint: [0xc41b0a, 0.42, 0, PAINT, 20, 1],
  wood: [0x80573f, 0.5, 0, WOOD, 1, 1], wood_light: [0xb27d49, 0.5, 0, WOOD, 1, 1],
};
export const FAMILY = {};   // material name in the GLB -> {family, id}
Object.keys(BASE).forEach((n, id) => { FAMILY[n] = { family: 'base', id }; });
Object.keys(COAT).forEach((n, id) => { FAMILY[n] = { family: 'coat', id }; });
FAMILY.glass = { family: 'glass', id: 0 };
// The same surfaces in one list, for the shaders that draw them all in one go (lite.js): r, g, b, roughness, metalness, kind, repeats, strength
export const KIND = { PLAIN, POLISHED, BRUSHED, VINYL, CARPET, RUBBER, CAST, ABS, ANTIFOUL, LENS, RUST, DIAL, PLY, GELCOAT: 20 + GELCOAT, PAINT: 20 + PAINT, WOOD: 20 + WOOD };
export const ROW = {}, SURFACE = [];
for (const [t, first] of [[BASE, 0], [COAT, 20]]) for (const n in t) { const [c, r, m, k, s, a] = t[n]; ROW[n] = SURFACE.length; SURFACE.push([...lin(c), r, m, first + k, s, a]); }
const table = t => { const A = [], B = []; for (const n in t) { const [c, r, m, k, s, a] = t[n]; A.push(new THREE.Vector4(...lin(c), r)); B.push(new THREE.Vector4(m, k, s, a)); } return [A, B]; };

export const WET_STATIONS = 24;   // samples of the wet line along the hull, bow to stern
export const WET_Z0 = -2.5, WET_Z1 = 2.3;

export function makeUniforms(anisotropy) {
  const t = makeTextures(anisotropy);
  return {
    uGrain: { value: t.grain }, uNoise: { value: t.noise }, uRipple: { value: t.ripple }, uDrops: { value: t.drops },
    uBounce: { value: new THREE.Vector3(1, 1, 1) },    // radiance a white surface of the boat would have: what bounced light is worth
    uSunDirW: { value: new THREE.Vector3(0, 1, 0) }, uSunE: { value: new THREE.Vector3() },   // sun irradiance facing the sun
    uSeaBody: { value: new THREE.Vector3(0.004, 0.02, 0.025) },    // light coming up out of the water
    uSeaY: { value: 0 }, uAnchor: { value: new THREE.Vector2() }, uSeaTime: { value: 0 }, uChop: { value: 0.6 },
    uBoatInv: { value: new THREE.Matrix4() }, uBoatTurn: { value: new THREE.Matrix3() }, uUpBoat: { value: new THREE.Vector3(0, 1, 0) },
    uWet: { value: Array.from({ length: WET_STATIONS }, () => new THREE.Vector2(0.4, 0.4)) },   // height of the wet line in boat axes: x port, y starboard
    uSpray: { value: 0 },     // 0..1 fresh drops on deck, fittings and windscreen
    uGlassDetail: { value: 1 },
  };
}

const VERT_PARS = /* glsl */`
attribute vec4 light, broad; attribute float kind;
centroid varying vec4 vLight, vBroad; varying vec3 vObj, vBoat, vWorld; centroid varying vec3 vObjN; varying float vKind;
uniform mat4 uBoatInv;
`;
const VERT_MAIN = /* glsl */`
vLight = light; vBroad = broad; vKind = kind; vObj = position; vObjN = normal;
vWorld = (modelMatrix * vec4(position, 1.0)).xyz; vBoat = (uBoatInv * vec4(vWorld, 1.0)).xyz;
`;

// Ribs a few millimetres high cannot be told apart in the shadow map; looked up as they are they come out as moire. The ribbed parts
// ask for the shadow at a point just above their ribs instead
const VERT_SHADOW = /* glsl */`
float ribs = length(broad.xyz); transformedNormal = mix(transformedNormal, normalMatrix * broad.xyz * (2.0 / max(ribs, 0.05)), smoothstep(0.985, 0.95, ribs));
`;

const COMMON = /* glsl */`
#define STATIONS ${WET_STATIONS}
centroid varying vec4 vLight, vBroad; varying vec3 vObj, vBoat, vWorld; centroid varying vec3 vObjN; varying float vKind;
uniform sampler2D uGrain, uNoise, uRipple, uDrops;
uniform vec3 uBounce, uSunDirW, uSunE, uSeaBody, uUpBoat; uniform vec2 uAnchor; uniform float uSeaY, uSeaTime, uChop, uSpray;
uniform vec2 uWet[STATIONS];
vec4 gLight; float gFar = 0.0;    // baked light; how far details of a few millimetres have shrunk below a pixel
vec3 gSlope = vec3(0.0); float gVar = 0.0;    // slope of the fine relief in object space, and the variance of what filtering removed
vec3 gCoatSlope = vec3(0.0); float gCoatVar = 0.0;
vec2 btSlope(vec4 t) { return (t.xy * 255.0 - 128.0) * (${SLOPE_RANGE.toFixed(1)} / 127.5); }
float btLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// Lays a texture on from the three axes and blends by the direction the surface faces
vec4 btTri(sampler2D s, vec3 p, vec3 dx, vec3 dy, vec3 w) {
  vec4 c = vec4(0.0);
  if (w.x > 0.02) c += w.x * textureGrad(s, p.zy, dx.zy, dy.zy);
  if (w.y > 0.02) c += w.y * textureGrad(s, p.zx + 0.37, dx.zx, dy.zx);
  if (w.z > 0.02) c += w.z * textureGrad(s, p.xy + 0.71, dx.xy, dy.xy);
  return c;
}
void btRelief(sampler2D s, vec3 p, vec3 dx, vec3 dy, vec3 w, float k, inout vec3 g, inout float v) {
  const float R2 = ${(SLOPE_RANGE * SLOPE_RANGE).toFixed(1)}; vec4 t; vec2 e;
  if (w.x > 0.02) { t = textureGrad(s, p.zy, dx.zy, dy.zy); e = btSlope(t); g += w.x * k * vec3(0.0, e.y, e.x); v += w.x * k * k * max(t.a * R2 - dot(e, e), 0.0); }
  if (w.y > 0.02) { t = textureGrad(s, p.zx + 0.37, dx.zx, dy.zx); e = btSlope(t); g += w.y * k * vec3(e.y, 0.0, e.x); v += w.y * k * k * max(t.a * R2 - dot(e, e), 0.0); }
  if (w.z > 0.02) { t = textureGrad(s, p.xy + 0.71, dx.xy, dy.xy); e = btSlope(t); g += w.z * k * vec3(e.x, e.y, 0.0); v += w.z * k * k * max(t.a * R2 - dot(e, e), 0.0); }
}
// Beads of water. amount 0..1; returns how much of the spot is covered
float btBeads(vec3 p, vec3 dx, vec3 dy, vec3 w, float amount, inout vec3 g, inout float v) {
  float cover = 0.0; vec4 t; vec2 e; float on, f = max(length(dx), length(dy)), sharp = 1.0 - smoothstep(0.004, 0.016, f); vec3 g0 = g;
  if (sharp < 0.01) { v += 0.004 * amount; return 0.0; }    // drops smaller than a pixel only roughen the reflection
  if (w.x > 0.02) { t = textureGrad(uDrops, p.zy, dx.zy, dy.zy); e = btSlope(t); on = t.a * step(t.b, amount) * step(0.05, t.b); cover += w.x * on; g += w.x * on * vec3(0.0, e.y, e.x); }
  if (w.y > 0.02) { t = textureGrad(uDrops, p.zx, dx.zx, dy.zx); e = btSlope(t); on = t.a * step(t.b, amount) * step(0.05, t.b); cover += w.y * on; g += w.y * on * vec3(e.y, 0.0, e.x); }
  if (w.z > 0.02) { t = textureGrad(uDrops, p.xy, dx.xy, dy.xy); e = btSlope(t); on = t.a * step(t.b, amount) * step(0.05, t.b); cover += w.z * on; g += w.z * on * vec3(e.x, e.y, 0.0); }
  g = mix(g0, g, sharp); v += 0.004 * amount * (1.0 - sharp); return cover * sharp;
}
// The cockpit: its surfaces lie below the wet line but stay dry, and what they see of the outside is above them
float btInside(vec3 b) { return smoothstep(0.03, -0.03, abs(b.x) - 0.74) * smoothstep(0.03, -0.03, abs(b.z + 0.1) - 1.28) * smoothstep(0.1, 0.16, b.y); }
// x: film of water 0..1, y: how many beads
vec2 btWater(vec3 b, vec3 n) {
  float s = clamp((b.z - (${WET_Z0.toFixed(1)})) * ${((WET_STATIONS - 1) / (WET_Z1 - WET_Z0)).toFixed(4)}, 0.0, float(STATIONS) - 1.001); int i = int(s);
  vec2 l = mix(uWet[i], uWet[i + 1], fract(s)); float line = mix(l.x, l.y, smoothstep(-0.1, 0.1, b.x));
  // runs: narrow vertical tongues left behind while the water drains
  float side = clamp(1.0 - abs(n.y) * 1.3, 0.0, 1.0), run = texture2D(uNoise, vec2(b.y * 0.31, (b.z + b.x) * 1.3)).a, broad = texture2D(uNoise, vec2(b.z * 0.5, b.y * 0.2)).r;
  float h = b.y - line - side * ((run - 0.5) * 0.05 + (broad - 0.5) * 0.05), dry = 1.0 - btInside(b);
  return vec2(smoothstep(0.02, -0.035, h), 0.75 * exp(-max(h, 0.0) * 9.0) * smoothstep(-0.02, 0.03, h)) * dry;
}
`;

export const PANES = /* glsl */`
// Share of sunlight left after the four windscreen panes: 1 where the ray to the sun misses them
vec3 btPanes(vec3 b) {
  vec3 s = mat3(uBoatInvF) * uSunDirW; float m = 0.0; vec3 p;
  for (int i = 0; i < 2; i++) { float sx = i == 0 ? 1.0 : -1.0; vec3 q = vec3(sx * b.x, b.y, b.z), d = vec3(sx * s.x, s.y, s.z);
    float k = (1.6294 - dot(q, vec3(-0.2229, 0.7619, -0.6081))) / dot(d, vec3(-0.2229, 0.7619, -0.6081)); p = q + d * k;
    if (k > 0.02) { float u = p.x, e = mix(-0.75, -0.695, clamp((p.y - 1.046) / 0.36, 0.0, 1.0)); m += smoothstep(-0.004, 0.004, u - e) * smoothstep(0.004, -0.004, u + 0.018) * smoothstep(-0.004, 0.004, p.y - (1.046 + (u + 0.747) * 0.0687)) * smoothstep(0.004, -0.004, p.y - (1.404 + (u + 0.708) * 0.078)); }
    k = (-0.875 - dot(q, vec3(0.9943, -0.1066, -0.0033))) / dot(d, vec3(0.9943, -0.1066, -0.0033)); p = q + d * k;
    if (k > 0.02) { float top = min(1.057 + (p.z + 1.032) * 0.861, 1.372 - (p.z + 0.556) * 0.869); m += smoothstep(-0.004, 0.004, p.y - 1.06) * smoothstep(0.004, -0.004, p.y - top); }
  }
  return pow(vec3(0.84, 0.9, 0.87), vec3(m));
}
`;

// Light: baked visibility and bounce, the sea seen in polished parts, sun reflected up off the water, the tint of the windscreen's shadow
const LIGHT_PARS = /* glsl */`
#ifdef USE_ENVMAP
vec3 btSky(vec3 d, float rough) { return textureCubeUV(envMap, envMapRotation * d, rough).rgb * envMapIntensity; }
#else
vec3 btSky(vec3 d, float rough) { return vec3(0.0); }
#endif
// Radiance from direction d. Below the horizon the ray meets rippled water a few metres away and is reflected up into the sky
vec3 btWorld(vec3 d, float rough) {
  if (d.y > 0.0) return btSky(d, rough);
  float t = max(vWorld.y - uSeaY, 0.03) / max(-d.y, 0.015); vec2 hit = vWorld.xz + uAnchor + d.xz * min(t, 60.0);
  float blur = t * (0.012 + rough * 0.7);    // the ray's footprint on the water: ripples smaller than this only widen the reflection
  vec2 a = btSlope(textureLod(uRipple, hit * 0.4 + uSeaTime * vec2(0.021, 0.034), log2(max(blur * 0.4 * 512.0, 1.0)))), b = btSlope(textureLod(uRipple, hit.yx * 1.25 - uSeaTime * vec2(0.09, 0.05), log2(max(blur * 1.25 * 512.0, 1.0))));
  vec3 n = normalize(vec3(-(a.x * 0.7 + b.y * 0.5) * uChop * 0.5, 1.0, -(a.y * 0.7 + b.x * 0.5) * uChop * 0.5)); float c = max(dot(-d, n), 0.0);
  float f = 0.02 + 0.98 * pow(1.0 - c, 5.0) * (1.0 - 0.45 * smoothstep(0.3, 6.0, blur * 10.0) * uChop); vec3 r = reflect(d, n); r.y = abs(r.y) + 0.03;
  return mix(uSeaBody, btSky(normalize(r), clamp(max(rough, 0.12 + blur * 0.4), 0.0, 1.0)), f);
}
// Sunlight thrown up by the water: a mirrored beam, so on a wall it keeps its strength however low the sun stands, and a low sun is mirrored
// best (the slopes of the waves are worth about 0.1 of its height). Ripples focus it into a moving net that is sharp near the surface and fades out higher up
vec3 btGlitterLight(vec3 n, float open) {
  vec3 l = vec3(uSunDirW.x, -uSunDirW.y, uSunDirW.z); float nl = dot(n, l) * 0.8 + 0.2 * max(-n.y, 0.0); if (nl <= 0.0 || uSunDirW.y < 0.02) return vec3(0.0);
  float f = 0.02 + 0.98 * pow(1.0 - min(uSunDirW.y + 0.1, 1.0), 5.0), h = max(vWorld.y - uSeaY, 0.0), t = h / max(uSunDirW.y, 0.12); vec2 p = vWorld.xz + uAnchor + l.xz * t;
  vec2 w = btSlope(texture2D(uRipple, p * 0.9 + uSeaTime * vec2(0.05, 0.02))) * 0.16; float lod = 3.0 + 2.5 * h;
  float net = textureLod(uRipple, p * vec2(0.75, 0.6) + w + uSeaTime * vec2(0.06, -0.045), lod).b * textureLod(uRipple, p.yx * vec2(0.55, 0.7) - w.yx - uSeaTime * vec2(0.035, 0.05), lod).b;
  return uSunE * f * nl * open * mix(0.6 + 6.5 * net, 1.0, smoothstep(0.4, 1.6, h)) * exp(-h * 0.5);
}
${'PANES'}`.replace('PANES', () => 'uniform mat4 uBoatInvF;\n' + PANES);

const LIGHT_MAPS = /* glsl */`
#if defined( USE_ENVMAP )
{
  vec3 Nw = inverseTransformDirection(geometryNormal, viewMatrix), Vw = inverseTransformDirection(geometryViewDir, viewMatrix);
  float sees = clamp(btLum(gLight.rgb) * gLight.a, 0.0, 1.0), inside = btInside(vBoat); vec3 bounced = gLight.rgb * (1.0 - gLight.a) * uBounce;
  // the part of the surroundings a hollow sees lies towards its opening, not evenly around its normal
  vec3 open = normalize(Nw + uUpBoat * inside * (1.0 - sees) * 1.5);
  iblIrradiance += PI * (btSky(open, 1.0) * sees + bounced);
  reflectedLight.directDiffuse += btGlitterLight(Nw, sees * sees * (1.0 - inside)) * BRDF_Lambert(material.diffuseContribution);
  float nv = saturate(dot(geometryNormal, geometryViewDir)); vec3 hidden = bounced / max(1.0 - sees, 0.15) + bounced * 0.5;   // what stands in the way is lit too
  vec3 R = reflect(-Vw, Nw); R = normalize(mix(R, Nw, pow4(material.roughness)));
  // smooth parts see the sea itself, rough ones the blurred surroundings; between the two a gradual change, or the oxide on the alloy looks like camouflage
  float plain = smoothstep(0.3, 0.5, material.roughness); vec3 around = vec3(0.0); if (plain < 1.0) around = btWorld(R, material.roughness) * (1.0 - plain); if (plain > 0.0) around += btSky(R, material.roughness) * plain;
  radiance += mix(min(hidden, uBounce), around, computeSpecularOcclusion(nv, sees, material.roughness));
  #ifdef USE_CLEARCOAT
    vec3 Nc = inverseTransformDirection(geometryClearcoatNormal, viewMatrix), Rc = reflect(-Vw, Nc);
    clearcoatRadiance += mix(min(hidden, uBounce), btWorld(Rc, material.clearcoatRoughness), computeSpecularOcclusion(saturate(dot(geometryClearcoatNormal, geometryViewDir)), sees, material.clearcoatRoughness));
  #endif
}
#endif
`;

const SETUP = /* glsl */`
vec3 Dx = dFdx(vObj), Dy = dFdy(vObj);
float farLen = clamp(length(vBroad.xyz), 0.05, 1.0); gFar = smoothstep(0.0007, 0.0024, max(length(Dx), length(Dy))) * smoothstep(0.04, 0.10, 1.0 - farLen * farLen);
gLight = clamp(vLight, 0.0, 1.0); gLight.rgb *= mix(1.0, clamp(vBroad.w / max(btLum(gLight.rgb), 0.01), 0.0, 8.0), gFar); gLight.a = mix(gLight.a, 0.92, gFar); gVar = gCoatVar = min(gFar * (1.0 - farLen) / farLen, 0.4);
vec3 On = normalize(mix(normalize(vObjN), vBroad.xyz / farLen, gFar)), W = pow(abs(On), vec3(6.0)); W /= W.x + W.y + W.z;
float upward = inverseTransformDirection(normalize(normalMatrix * On), viewMatrix).y;
vec2 Wa = btWater(vBoat, On); float open0 = btLum(gLight.rgb);
#define TRI(s, k) btTri(s, vObj * (k), Dx * (k), Dy * (k), W)
`;

const BASE_MAIN = /* glsl */`
${SETUP}
int id = int(vKind + 0.5); vec4 A = uMatA[id], B = uMatB[id]; int kindOf = int(B.y + 0.5);
vec3 col = A.rgb; float rough = A.a, metal = B.x, K = B.w; vec3 through = vec3(0.0);
vec4 broad = TRI(uNoise, 1.7);
if (kindOf == ${POLISHED}) {
  vec4 n = TRI(uNoise, B.z); rough += 0.10 * K * smoothstep(0.45, 0.8, n.r) + 0.12 * n.b; col *= 1.0 - 0.12 * K * smoothstep(0.6, 0.85, n.r) * n.g;
  float pit = smoothstep(0.80, 0.86, TRI(uNoise, 23.0).g) * smoothstep(0.5, 0.7, broad.r); col = mix(col, vec3(0.10, 0.075, 0.05), pit * 0.5 * K); rough += pit * 0.35;
} else if (kindOf == ${BRUSHED}) {
  vec4 n = TRI(uNoise, B.z); float s = TRI(uNoise, 2.6).a; rough += 0.10 * (s - 0.4) + 0.10 * n.r + 0.10 * n.b;
  col *= 0.90 + 0.10 * s; float bloom = 0.10 + 0.12 * smoothstep(0.2, 0.9, n.r * 0.5 + broad.r * 0.5) + 0.10 * smoothstep(0.75, 0.95, n.g * 0.6 + n.r * 0.5); metal = mix(metal, 0.45, bloom); col = mix(col, vec3(0.45, 0.455, 0.45), bloom * 0.5); rough += bloom * 0.22;
  btRelief(uRipple, vObj * 16.0, Dx * 16.0, Dy * 16.0, W, 0.012, gSlope, gVar);
} else if (kindOf == ${VINYL}) {
  btRelief(uGrain, vObj * B.z, Dx * B.z, Dy * B.z, W, K * 0.30, gSlope, gVar); btRelief(uRipple, vObj * 3.1, Dx * 3.1, Dy * 3.1, W, 0.05 * K, gSlope, gVar);
  float g = TRI(uGrain, B.z).b, seen = 1.0 - 0.85 * smoothstep(0.0, 1.0, length(Dx) * B.z * 9.0); vec4 n = TRI(uNoise, 5.0);
  col *= 1.0 - 0.16 * (1.0 - smoothstep(0.1, 0.55, g)) * seen; col *= mix(vec3(1.0), vec3(0.93, 0.90, 0.84), smoothstep(0.4, 0.8, broad.r) * 0.7); col *= 1.0 - 0.05 * n.g * n.r;
  col = mix(col, col * vec3(0.72, 0.66, 0.58), smoothstep(0.42, 0.12, open0) * 0.45); rough += 0.10 * (n.r - 0.5) + 0.08 * smoothstep(0.5, 0.8, broad.r);
} else if (kindOf == ${CARPET}) {
  vec4 n = TRI(uNoise, B.z), m = TRI(uNoise, 5.0), t = TRI(uGrain, 21.0); float tuft = n.g * 0.7 + t.b * 0.3; float near = 1.0 - smoothstep(0.0, 1.0, length(Dx) * B.z * 40.0);
  col *= mix(0.92, 0.45 + 1.05 * tuft, 0.35 + 0.65 * near) * (0.80 + 0.40 * m.r); col = mix(col, vec3(0.20, 0.17, 0.14), 0.18 * smoothstep(0.5, 0.75, broad.r));
  btRelief(uGrain, vObj * 21.0, Dx * 21.0, Dy * 21.0, W, 0.8, gSlope, gVar);
} else if (kindOf == ${RUBBER}) {
  vec4 n = TRI(uNoise, B.z); float dust = clamp(0.25 + 0.30 * smoothstep(0.2, 0.9, n.r * 0.6 + broad.r * 0.4), 0.0, 1.0) * smoothstep(-0.2, 0.8, upward);
  col = mix(col, vec3(0.13, 0.13, 0.125), dust * 0.45); rough += 0.12 * dust + 0.10 * (n.g - 0.5); btRelief(uGrain, vObj * 45.0, Dx * 45.0, Dy * 45.0, W, 0.10 * K, gSlope, gVar);
} else if (kindOf == ${CAST}) {
  vec4 n = TRI(uNoise, B.z), m = TRI(uNoise, 4.0); btRelief(uRipple, vObj * 26.0, Dx * 26.0, Dy * 26.0, W, 0.07, gSlope, gVar); rough += 0.18 * (n.r - 0.4) + 0.1 * m.b;
  float worn = smoothstep(0.86, 0.90, n.r * 0.75 + n.g * 0.28 + 0.06 * broad.r); col = mix(col, vec3(0.36, 0.37, 0.38), worn * 0.7); metal = worn * 0.7;
  float scale = 0.15 + 0.25 * m.r * n.g; col = mix(col, vec3(0.20, 0.20, 0.19), scale * 0.09); rough += scale * 0.3;
} else if (kindOf == ${ABS}) {
  btRelief(uGrain, vObj * B.z, Dx * B.z, Dy * B.z, W, K * 0.30, gSlope, gVar); vec4 n = TRI(uNoise, 4.0); float dust = smoothstep(0.35, 0.85, n.r) * smoothstep(0.2, 0.9, upward);
  col = mix(col, vec3(0.16, 0.155, 0.15), (0.4 + 0.6 * n.g) * dust * 0.03); rough += 0.04 * dust + 0.05 * (n.g - 0.5);
} else if (kindOf == ${ANTIFOUL}) {
  vec4 n = TRI(uNoise, B.z), m = TRI(uNoise, 13.0); float stroke = TRI(uNoise, 2.2).a;    // rolled and brushed on, chalky when dry
  col *= 0.86 + 0.24 * stroke; col = mix(col, vec3(0.085, 0.088, 0.09), 0.16 * smoothstep(0.25, 0.85, n.r) + 0.16 * m.g + 0.10 * stroke); rough += 0.14 * (m.r - 0.5);
  btRelief(uRipple, vObj * 14.0, Dx * 14.0, Dy * 14.0, W, 0.045, gSlope, gVar);
  float slime = smoothstep(0.42, 0.33, vBoat.y) * smoothstep(0.5, 0.8, n.r); col = mix(col, vec3(0.045, 0.050, 0.034), slime * 0.2);
} else if (kindOf == ${RUST}) {
  vec4 n = TRI(uNoise, B.z); col = mix(col, vec3(0.19, 0.075, 0.03), smoothstep(0.35, 0.7, n.r)); rough += 0.2 * (n.g - 0.4); btRelief(uRipple, vObj * 40.0, Dx * 40.0, Dy * 40.0, W, 0.12, gSlope, gVar);
} else if (kindOf == ${PLY}) {
  vec4 n = TRI(uNoise, B.z); float g = TRI(uNoise, 6.0).a; col *= 0.80 + 0.35 * g; rough += 0.12 * (n.r - 0.5); btRelief(uRipple, vObj * 24.0, Dx * 24.0, Dy * 24.0, W, 0.03, gSlope, gVar);
} else if (kindOf == ${LENS}) {
  rough += 0.05 * smoothstep(0.5, 0.8, TRI(uNoise, 9.0).r);
} else { vec4 n = TRI(uNoise, B.z); rough += K * (0.5 * (n.r - 0.45) + 0.5 * n.b); btRelief(uGrain, vObj * 50.0, Dx * 50.0, Dy * 50.0, W, 0.06 * K, gSlope, gVar); }
// water
float film = Wa.x, beads = max(Wa.y, uSpray * smoothstep(-0.6, 0.3, upward) * (0.35 + 0.65 * smoothstep(-0.4, -2.0, vBoat.z)) * (1.0 - 0.9 * btInside(vBoat))), on = 0.0; if (kindOf == ${ANTIFOUL} || kindOf == ${CARPET}) beads = 0.0;   // these soak it up
if (metal < 0.5 && kindOf != ${LENS} && kindOf != ${DIAL}) col *= mix(1.0, kindOf == ${ANTIFOUL} ? 0.45 : 0.7, film);
rough = mix(rough, min(rough, kindOf == ${ANTIFOUL} ? 0.2 : 0.12), film * 0.85); gSlope *= 1.0 - 0.6 * film; gVar *= 1.0 - 0.6 * film;
if (beads > 0.03) { on = btBeads(vObj * 6.5, Dx * 6.5, Dy * 6.5, W, beads, gSlope, gVar); rough = mix(rough, 0.08, on); if (metal < 0.5) col *= 1.0 - 0.3 * on; }
diffuseColor.rgb = col;
`;

// Fifty years have taken some brilliance out of the pigment everywhere (measured against photographs of the boat: a deeper red, a little
// more green and blue, so that in full sun it keeps its form instead of running into the end of the scale); the sun has bleached the surfaces that face up and left them a touch chalky
export const WEATHER = /* glsl */`
vec3 weathered(vec3 c, float fade) { c = c * 0.50 + vec3(0.002, 0.0125, 0.0095); return mix(c, c * vec3(1.02, 1.6, 1.9) + vec3(0.035, 0.018, 0.014), 0.22 * fade); }
`;

const COAT_MAIN = /* glsl */`
${SETUP}
int id = int(vKind + 0.5); vec4 A = uMatA[id], B = uMatB[id]; int kindOf = int(B.y + 0.5);
vec3 col = A.rgb; float rough = A.a, coat = 1.0, coatRough = 0.03, haze = 0.5; vec4 broad = TRI(uNoise, 0.9);
if (kindOf == ${WOOD}) {
  // veneer: the grain runs level, along the boat on the sides and across it on the panels that face aft
  float side = step(abs(On.z) + abs(On.y), abs(On.x)); vec2 v = side > 0.5 ? vObj.zy : (abs(On.y) > abs(On.z) ? vObj.xz : vObj.xy), vx = side > 0.5 ? Dx.zy : (abs(On.y) > abs(On.z) ? Dx.xz : Dx.xy), vy = side > 0.5 ? Dy.zy : (abs(On.y) > abs(On.z) ? Dy.xz : Dy.xy);
  v.y += (textureGrad(uNoise, v * vec2(0.30, 0.9), vx * vec2(0.30, 0.9), vy * vec2(0.30, 0.9)).r - 0.5) * 0.05;   // growth rings wander
  float ribbon = textureGrad(uNoise, v * vec2(0.35, 1.7), vx * vec2(0.35, 1.7), vy * vec2(0.35, 1.7)).a, fibre = textureGrad(uNoise, v * vec2(1.2, 5.0) + 0.3, vx * vec2(1.2, 5.0), vy * vec2(1.2, 5.0)).a;
  float pores = smoothstep(0.60, 0.78, textureGrad(uNoise, v * vec2(5.5, 6.5) + 0.6, vx * vec2(5.5, 6.5), vy * vec2(5.5, 6.5)).a);
  vec3 deep = col * vec3(0.50, 0.38, 0.32), warm = col * vec3(1.30, 1.02, 0.78);
  col = mix(deep, warm, clamp(0.18 + 0.85 * ribbon + 0.45 * (fibre - 0.5) + 0.25 * (broad.r - 0.5), 0.0, 1.0)); col *= 1.0 - 0.45 * pores;
  // light on fibres that dip in and out of the surface: the bands trade places as you move
  vec3 Vv = normalize(vViewPosition); float tilt = dot(Vv, normalize(vNormal)); col *= 1.0 + 0.30 * (ribbon - 0.5) * (1.0 - tilt);
  coatRough = 0.13 + 0.09 * smoothstep(0.4, 0.8, TRI(uNoise, 3.0).r); haze = 0.25; btRelief(uRipple, vObj * 9.0, Dx * 9.0, Dy * 9.0, W, 0.010, gCoatSlope, gCoatVar); gCoatVar += 0.004 * pores;
  col = mix(col, col * 0.6, smoothstep(0.3, 0.1, open0) * 0.3);
} else {
  vec4 n = TRI(uNoise, 2.6), f = TRI(uNoise, 7.0); float top = smoothstep(0.35, 0.95, upward);
  float fade = clamp((0.25 + 0.75 * top) * (0.6 + 0.4 * broad.r), 0.0, 1.0) * (kindOf == ${PAINT} ? 0.6 : 1.0);
  col = weathered(col, fade); col *= 1.0 - 0.04 * n.r;
  float scratch = f.b * smoothstep(0.25, 0.6, n.r) + 0.6 * TRI(uNoise, 3.3).b; coatRough += 0.015 + 0.035 * fade * n.r + 0.16 * scratch; col += 0.018 * scratch; haze = 0.35 + 0.65 * fade;
  // orange peel of the sprayed mould, and the slow waves every hand-laid panel has
  btRelief(uRipple, vObj * B.z, Dx * B.z, Dy * B.z, W, kindOf == ${PAINT} ? 0.030 : 0.0042, gCoatSlope, gCoatVar); btRelief(uRipple, vObj * 1.3, Dx * 1.3, Dy * 1.3, W, 0.0028, gCoatSlope, gCoatVar);
  // scum line: what the water leaves behind just above where the boat floats
  float line = exp(-pow((vBoat.y - 0.43 - 0.05 * (n.r - 0.5)) / 0.045, 2.0)) * (1.0 - btInside(vBoat)); col = mix(col, vec3(0.30, 0.16, 0.08), 0.09 * line * (0.5 + 0.5 * f.r)); coatRough += 0.08 * line * f.r;
  // dirt settles where the light does not reach
  float grime = smoothstep(0.75, 0.25, open0) * (0.4 + 0.6 * n.g); col *= 1.0 - 0.15 * grime; coatRough += 0.06 * grime;
  // dried salt: a faint veil with paler specks
  float salt = (0.2 + 0.4 * f.r) * (0.3 + 0.7 * top); col = mix(col, vec3(0.55, 0.52, 0.5), 0.012 * salt + 0.12 * salt * smoothstep(0.68, 0.85, f.g)); coatRough += 0.03 * salt;
}
float film = Wa.x, beads = max(Wa.y, uSpray * smoothstep(-0.6, 0.3, upward) * (0.35 + 0.65 * smoothstep(-0.4, -2.0, vBoat.z)) * (1.0 - 0.9 * btInside(vBoat))), on = 0.0;
col *= mix(vec3(1.0), vec3(0.84, 0.74, 0.72), film); coatRough = mix(coatRough, 0.02, film); haze *= 1.0 - 0.8 * film;    // water fills the scratches, so the colour deepens and the haze goes
gCoatSlope *= 1.0 - 0.5 * film; if (film > 0.02) btRelief(uRipple, vObj * vec3(5.0, 1.6, 5.0), Dx * vec3(5.0, 1.6, 5.0), Dy * vec3(5.0, 1.6, 5.0), W, 0.02 * film, gCoatSlope, gCoatVar);
if (beads > 0.03) { on = btBeads(vObj * 6.5, Dx * 6.5, Dy * 6.5, W, beads, gCoatSlope, gCoatVar); coatRough = mix(coatRough, 0.03, on); col *= 1.0 - 0.25 * on; }
diffuseColor.rgb = col;
`;

const TILT = /* glsl */`
vec3 btTilt(vec3 n, vec3 slope, mat3 nm) { vec3 s = nm * slope; return normalize(n - (s - n * dot(s, n))); }
`;

function patch(shader, u, defs) {
  Object.assign(shader.uniforms, u, defs.uniforms);
  shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\n' + VERT_PARS).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + VERT_MAIN).replace('#include <shadowmap_vertex>', VERT_SHADOW + '#include <shadowmap_vertex>').replace('#include <normal_pars_vertex>', 'centroid varying vec3 vNormal;');
  let f = shader.fragmentShader;
  const sub = (a, b) => { if (!f.includes(a)) throw new Error('boat material: shader chunk not found: ' + a); f = f.replace(a, b); };
  sub('#include <common>', '#include <common>\n' + (defs.pars || '') + COMMON); sub('#include <normal_pars_fragment>', 'centroid varying vec3 vNormal;');
  sub('void main() {', SHADOW + LIGHT_PARS + TILT + 'uniform mat3 normalMatrix;\nvoid main() {');
  for (const [a, b] of defs.edits) sub(a, b);
  shader.fragmentShader = f;
}
// The shadow map's texels are 3 mm wide, but where the sun grazes the topsides each one is drawn out to centimetres. A tent over 5 x 5
// texels from nine hardware-filtered taps (after Ignacio Castano) turns the steps into the soft edge that a sun of half a degree gives
const SHADOW = /* glsl */`
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF )
float btShadow(sampler2DShadow m, vec2 size, float strength, float bias, float radius, vec4 c) {
  c.xyz /= c.w; c.z += bias; if (any(lessThan(c.xyz, vec3(0.0))) || any(greaterThan(c.xyz, vec3(1.0)))) return 1.0;
  vec2 uv = c.xy * size, b = floor(uv + 0.5), st = uv + 0.5 - b; b = (b - 0.5) / size;
  vec3 wu = vec3(4.0 - 3.0 * st.x, 7.0, 1.0 + 3.0 * st.x), wv = vec3(4.0 - 3.0 * st.y, 7.0, 1.0 + 3.0 * st.y);
  vec3 u = vec3((3.0 - 2.0 * st.x) / wu.x - 2.0, (3.0 + st.x) / wu.y, st.x / wu.z + 2.0) / size.x, v = vec3((3.0 - 2.0 * st.y) / wv.x - 2.0, (3.0 + st.y) / wv.y, st.y / wv.z + 2.0) / size.y; float s = 0.0;
  for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) s += wu[i] * wv[j] * texture(m, vec3(b + vec2(u[i], v[j]), c.z));
  return mix(1.0, s / 144.0, strength);
}
#define BT_SHADOW btShadow
#else
#define BT_SHADOW getShadow
#endif
`;
const LIGHTS = () => THREE.ShaderChunk.lights_fragment_begin.replace('getShadow( directionalShadowMap', 'BT_SHADOW( directionalShadowMap').replace(/(\t\tgetDirectionalLightInfo\([^;]*;)/, '$1\n\t\tdirectLight.color *= paneTint;');

// Ribs smaller than a pixel would sparkle and make moire; there the average over 20 mm stands in for the surface itself
const FAR = `#include <normal_fragment_begin>
normal = normalize(mix(normal, normalize(normalMatrix * vBroad.xyz + 1e-6 * normal) * faceDirection, gFar)); nonPerturbedNormal = normal; `;

// The full shaders, for 'high'. The lower qualities use lite.js
export function makeMaterials(u) {
  const [bA, bB] = table(BASE), [cA, cB] = table(COAT); u.uBoatInvF = u.uBoatInv;
  const base = new THREE.MeshStandardMaterial({ name: 'boat_base' }), coat = new THREE.MeshPhysicalMaterial({ name: 'boat_coat', clearcoat: 1, clearcoatRoughness: 0.03 });
  base.onBeforeCompile = s => patch(s, u, {
    uniforms: { uMatA: { value: bA }, uMatB: { value: bB } }, pars: `uniform vec4 uMatA[${bA.length}], uMatB[${bB.length}];\n`,
    edits: [
      ['#include <color_fragment>', BASE_MAIN],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = sqrt(sqrt(min(pow4(clamp(rough, 0.03, 1.0)) + gVar, 1.0)));'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = metal;'],
      ['#include <normal_fragment_begin>', FAR],
      ['#include <normal_fragment_maps>', 'normal = btTilt(normal, gSlope * faceDirection, normalMatrix);'],
      ['#include <lights_fragment_begin>', 'vec3 paneTint = btPanes(vBoat);\n' + LIGHTS()],
      ['#include <lights_fragment_maps>', LIGHT_MAPS + /* glsl */`
#ifdef USE_ENVMAP
if (kindOf == ${LENS}) {   // clear or coloured plastic: light comes through from the other side and picks up the colour on the way
  vec3 Vw = inverseTransformDirection(geometryViewDir, viewMatrix), Nw = inverseTransformDirection(geometryNormal, viewMatrix); vec3 T = refract(-Vw, Nw, 1.0 / 1.49); T = refract(T, normalize(mix(Nw, T, 0.35)), 1.1); if (dot(T, T) < 0.01) T = reflect(-Vw, Nw);
  float s = btLum(gLight.rgb); vec3 tint = A.rgb * A.rgb; through = (btSky(normalize(T + vec3(0.0, 0.25, 0.0)), 0.25) * 0.5 + uBounce * 0.12) * s * mix(tint, vec3(btLum(tint)), 0.0) + uSunE * tint * 0.05 * s;
  reflectedLight.directDiffuse *= 0.25; iblIrradiance *= 0.25; totalEmissiveRadiance += through;
}
#endif`],
      ['#include <aomap_fragment>', ''], ['#include <opaque_fragment>', 'outgoingLight = max(outgoingLight, vec3(0.0));\n#include <opaque_fragment>'],
    ],
  });
  coat.onBeforeCompile = s => patch(s, u, {
    uniforms: { uMatA: { value: cA }, uMatB: { value: cB } }, pars: `uniform vec4 uMatA[${cA.length}], uMatB[${cB.length}];\n` + WEATHER,
    edits: [
      ['#include <color_fragment>', COAT_MAIN],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = rough;'],
      ['#include <metalnessmap_fragment>', 'float metalnessFactor = 0.0;'],
      ['#include <normal_fragment_begin>', FAR],
      ['#include <clearcoat_normal_fragment_begin>', 'vec3 clearcoatNormal = btTilt(nonPerturbedNormal, gCoatSlope * faceDirection, normalMatrix);'],
      ['#include <lights_physical_fragment>', /* glsl */`#include <lights_physical_fragment>
material.clearcoat = coat; material.clearcoatRoughness = clamp(sqrt(sqrt(pow4(max(coatRough, 0.045)) + gCoatVar)) + geometryRoughness, 0.0525, 1.0);
material.specularColor *= haze; material.specularColorBlended *= haze; material.specularF90 *= haze;   // the wide, weak lobe of scratched and weathered resin`],
      ['#include <lights_fragment_begin>', 'vec3 paneTint = btPanes(vBoat);\n' + LIGHTS()],
      ['#include <lights_fragment_maps>', LIGHT_MAPS],
      ['#include <aomap_fragment>', ''], ['#include <opaque_fragment>', 'outgoingLight = max(outgoingLight, vec3(0.0));\n#include <opaque_fragment>'],
    ],
  });
  base.customProgramCacheKey = () => 'paloma-base'; coat.customProgramCacheKey = () => 'paloma-coat';
  return { base, coat, glass: makeGlass(u) };
}

// Toughened glass, one face per pane is enough: the pane's two surfaces reflect as one slab
function makeGlass(u) {
  const m = new THREE.MeshStandardMaterial({ name: 'boat_glass', transparent: true, premultipliedAlpha: true, depthWrite: false, roughness: 0.03, metalness: 0 });
  m.onBeforeCompile = s => patch(s, u, {
    uniforms: {}, pars: 'uniform float uGlassDetail;\n',
    edits: [
      ['#include <color_fragment>', /* glsl */`
${SETUP}
diffuseColor.rgb = vec3(0.0); float bead = 0.0; float amount = uSpray * 0.8;
if (amount > 0.03) bead = btBeads(vObj * 5.0, Dx * 5.0, Dy * 5.0, W, amount, gSlope, gVar);`],
      ['#include <normal_fragment_maps>', 'vec3 flatN = normal; normal = btTilt(normal, gSlope * faceDirection, normalMatrix);'],
      ['#include <lights_fragment_maps>', ''],
      ['#include <aomap_fragment>', ''],
      ['#include <opaque_fragment>', /* glsl */`
vec3 Vw = inverseTransformDirection(geometryViewDir, viewMatrix), Nf = inverseTransformDirection(flatN, viewMatrix), Nw = inverseTransformDirection(normal, viewMatrix);
// exact Fresnel for n = 1.52; both faces and the light that bounces between them: 2r / (1 + r)
float ci = clamp(dot(Vw, Nf), 0.02, 1.0), ct = sqrt(1.0 - (1.0 - ci * ci) / 2.3104), rs = (ci - 1.52 * ct) / (ci + 1.52 * ct), rp = (ct - 1.52 * ci) / (ct + 1.52 * ci), r1 = 0.5 * (rs * rs + rp * rp), slab = 2.0 * r1 / (1.0 + r1);
vec3 pass = pow(vec3(0.955, 0.985, 0.965), vec3(1.0 / ct)); // iron in the glass: green, more so along a slanting path
vec3 Rg = reflect(-Vw, Nf), Rb = mat3(uBoatInvF) * Rg, hit = vBoat + Rb * max(vBoat.y - 0.9, 0.0) / max(-Rb.y, 1e-3);
// the sloping panes mirror the dash and the seats towards the driver, not the sea that lies beyond them
float cabin = step(Rb.y, -1e-3) * smoothstep(0.80, 0.70, abs(hit.x)) * smoothstep(-1.36, -1.26, hit.z) * smoothstep(1.3, 1.1, hit.z); vec3 seat = uBounce * mix(vec3(0.020, 0.020, 0.021), vec3(0.32, 0.28, 0.22), smoothstep(-0.55, -0.35, hit.z) * 0.6);
vec3 refl = mix(btWorld(Rg, 0.02), seat, cabin) * slab;
vec3 sunL = uSunDirW; float nl = max(dot(Nf, sunL), 0.0);
vec3 color3 = refl + reflectedLight.directSpecular * (slab / 0.04) * (1.0 - bead);
float keep = (1.0 - slab) * btLum(pass); vec3 tintBack = (pass / btLum(pass) - 1.0) * uBounce * 0.25 * keep;   // blending can only darken evenly; this shifts it towards green
// dried salt and dust: each speck scatters sunlight, mostly onwards, so the pane lights up against the sun
vec2 q = abs(Nf.x) > 0.6 ? vObj.zy : vObj.xy; vec4 d1 = texture2D(uNoise, q * 3.1), d2 = texture2D(uDrops, q * 7.0 + 0.3), d3 = texture2D(uNoise, q * 9.0);
float ring = smoothstep(0.0, 0.25, d2.a) * smoothstep(0.75, 0.3, d2.a) * step(d2.b, 0.40) * smoothstep(0.35, 0.7, d3.r), fine = smoothstep(0.70, 0.84, d3.g), veil = 0.10 + 0.5 * smoothstep(0.35, 0.8, d1.r);
float speck = uGlassDetail * clamp((ring * 0.12 + fine * 0.035) * veil + 0.004 * veil + 0.012 * d1.b, 0.0, 0.5); float lift = smoothstep(1.2, 1.05, vBoat.y); speck *= 1.0 + 1.5 * lift;
float mu = dot(-Vw, sunL), g = 0.72, phase = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5) * 0.25; vec3 shade = vec3(1.0);
#if NUM_DIR_LIGHTS > 0 && defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
shade *= receiveShadow ? getShadow(directionalShadowMap[0], directionalLightShadows[0].shadowMapSize, directionalLightShadows[0].shadowIntensity, directionalLightShadows[0].shadowBias, directionalLightShadows[0].shadowRadius, vDirectionalShadowCoord[0]) : 1.0;
#endif
color3 += speck * (uSunE * shade * RECIPROCAL_PI * (phase * 0.8 + 0.12) + btSky(Vw * -1.0, 1.0) * 0.35 + btSky(Vw, 1.0) * 0.15); keep *= 1.0 - speck * 0.8;
// a drop is a small wide-angle lens: it shows the scene behind it upside down, and the sun as a spark
if (bead > 0.002) { vec3 T = normalize(-Vw + (Nw - Nf) * 2.2); vec3 lens = btWorld(T, 0.05) * 0.92 + uSunE * shade * 0.6 * smoothstep(0.985, 1.0, dot(T, sunL)); color3 = mix(color3, lens, bead * 0.9); keep *= 1.0 - bead * 0.9; tintBack *= 1.0 - bead; }
gl_FragColor = vec4(max(color3 + tintBack, vec3(0.0)), 1.0 - keep);`],
      ['#include <premultiplied_alpha_fragment>', ''],
    ],
  });
  m.customProgramCacheKey = () => 'paloma-glass'; return m;
}

// The turning propeller, once the eye can no longer follow the blades: how much of each ring they cover, lit softly
export function makePropDisc() {
  return new THREE.ShaderMaterial({
    name: 'boat_prop_disc', transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uFade: { value: 0 }, uLight: { value: new THREE.Vector3(1, 1, 1) } },
    vertexShader: 'varying vec2 p; void main() { p = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */`varying vec2 p; uniform float uFade; uniform vec3 uLight;
void main() { float r = length(p) / 0.1637; if (r > 1.0) discard; float cover = 0.62 * smoothstep(0.22, 0.34, r) * smoothstep(1.0, 0.93, r) * mix(1.0, 0.8, r), edge = smoothstep(0.80, 0.9, r) * smoothstep(1.0, 0.94, r);
gl_FragColor = vec4(uLight * (0.018 + 0.02 * edge + 0.008 * sin(r * 70.0) * r), cover * uFade); }`,
  });
}
