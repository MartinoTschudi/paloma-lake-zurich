// Moored boats, passenger ships, buoys and posts. Place, heading, length and kind come from the tiles; shapes, colours and details are generated from the seed and copy no real boat.
// As with the trees, each tile holds light shapes for all its things, and what is near the camera is drawn in finer ones from a pool filled every frame.
import * as THREE from 'three';
import { THINGS, PART, thingFor } from './thing-models.js';

const N = THINGS.length, HEAD = 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler2DShadow; precision highp sampler2DArrayShadow; precision highp sampler3D;\n';
const TIERS = { low: { reach: 0.45, most: 96 }, medium: { reach: 0.75, most: 192 }, high: { reach: 1, most: 384 } };      // share of the distances in THINGS; instances per shape and level
const BAND = 0.14;                               // share of a distance over which two levels cross-fade
const SHIP = 2.5;                                 // the length of a ship (kind 3) counts in quarters of a metre in the tile, that of the others in tenths
const FLOAT_NEAR = 40, FLOAT_FAR = 70, FLOATING = 96, FLOAT_SURE = 30;      // m, m, count, m: within these the real water height lifts a boat (three samples each), fading out; the nearest get it whatever the count
const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const PIXELS = /* glsl */`
float ditherOf(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;
// Everything that both the pool and the tiles do with a vertex.
const SHAPE_VS = /* glsl */`
in vec4 position; in vec4 aN; in float aPart;         // place and, for rods and lines, their signed radius (then aN is the direction); normal and openness (hull: height between keel 0 and rail 1); material
uniform mat4 viewMatrix, projectionMatrix; uniform float uTime, uPixel; uniform vec3 uWind; uniform vec4 uThing[${N}];     // uThing: size of the model, distance up to which the pool draws it, afloat 0..1, furthest distance
out vec4 vN; out vec3 vPos, vLocal; out float vRod; flat out vec3 vFace; flat out vec4 vA, vB; flat out int vPart; out float vThin;
float r1(float s, float k) { return fract(sin(s * 91.7 + k * 47.3) * 4375.85); }
vec3 pick(float r) { return r < 0.60 ? vec3(0.74, 0.74, 0.71) : r < 0.70 ? vec3(0.020, 0.034, 0.080) : r < 0.77 ? vec3(0.62, 0.56, 0.43) : r < 0.83 ? vec3(0.24, 0.028, 0.026) : r < 0.89 ? vec3(0.46, 0.48, 0.50) : r < 0.94 ? vec3(0.018, 0.085, 0.050) : vec3(0.16, 0.30, 0.44); }
vec3 cloth(float r) { return r < 0.26 ? vec3(0.024, 0.040, 0.095) : r < 0.40 ? vec3(0.050, 0.085, 0.165) : r < 0.64 ? vec3(0.25, 0.26, 0.265) : r < 0.82 ? vec3(0.46, 0.42, 0.335) : r < 0.90 ? vec3(0.032, 0.070, 0.052) : vec3(0.105, 0.155, 0.235); }
// albedo and roughness of a material on the thing with this seed
bool shipOf(int m) { return m == 5 || m > 8; }
vec4 paint(int part, float s, int m) {
  vec3 c = vec3(0.70, 0.69, 0.65); float g = 0.5; bool ship = shipOf(m), timber = m == 3 && r1(s, 5.0) < 0.55;
  if (part == ${PART.hull}) { c = ship ? vec3(0.76) : timber ? mix(vec3(0.27, 0.125, 0.045), vec3(0.19, 0.12, 0.07), r1(s, 6.0)) : pick(r1(s, 1.0)); g = timber ? 0.42 : 0.24; }
  else if (part == ${PART.deck}) { if (!ship && r1(s, 2.0) < 0.22) { c = vec3(0.31, 0.20, 0.115); g = 0.7; } else g = 0.42; }
  else if (part == ${PART.inside}) { c = timber ? vec3(0.24, 0.13, 0.06) : mix(vec3(0.55, 0.53, 0.49), vec3(0.34, 0.33, 0.32), r1(s, 3.0)); g = 0.6; }
  else if (part == ${PART.glass} || part == ${PART.pane}) { c = vec3(0.012, 0.016, 0.018); g = 0.06; }
  else if (part == ${PART.windows}) { c = vec3(0.012, 0.016, 0.018); g = 0.08; }
  else if (part == ${PART.metal}) { c = vec3(0.46, 0.47, 0.48); g = 0.34; }
  else if (part == ${PART.canvas}) { c = cloth(r1(s, 4.0)); g = 1.0; }
  else if (part == ${PART.sail}) { c = r1(s, 7.0) < 0.5 ? vec3(0.68, 0.68, 0.65) : cloth(r1(s, 4.0)); g = 1.0; }
  else if (part == ${PART.wood}) { c = timber || m != 3 ? vec3(0.205, 0.115, 0.058) : vec3(0.31, 0.225, 0.145); g = 0.45; }
  else if (part == ${PART.black}) { c = ship || r1(s, 8.0) < 0.7 ? vec3(0.018) : vec3(0.42, 0.43, 0.44); g = 0.36; }
  else if (part == ${PART.fender}) { c = r1(s, 9.0) < 0.6 ? vec3(0.66) : vec3(0.025, 0.042, 0.115); g = 0.5; }
  else if (part == ${PART.rope}) { c = vec3(0.42, 0.39, 0.33); g = 1.0; }
  else if (part == ${PART.seat}) { float r = r1(s, 10.0); c = r < 0.55 ? vec3(0.60, 0.58, 0.53) : r < 0.75 ? vec3(0.03, 0.05, 0.13) : r < 0.88 ? vec3(0.22, 0.05, 0.035) : vec3(0.20, 0.13, 0.08); g = 0.55; }
  else if (part == ${PART.white}) { c = vec3(0.76, 0.76, 0.74); g = 0.35; }
  else if (part == ${PART.buoy}) { c = m == 6 && r1(s, 11.0) < 0.55 ? vec3(0.70, 0.70, 0.67) : vec3(0.74, 0.44, 0.022); g = 0.45; }
  else if (part == ${PART.strake}) { float r = r1(s, 16.0); c = ship ? vec3(0.022, 0.045, 0.11) : timber || r < 0.3 ? vec3(0.17, 0.095, 0.045) : r < 0.55 ? vec3(0.045) : r < 0.75 ? vec3(0.46, 0.47, 0.48) : vec3(0.68, 0.68, 0.65); g = 0.45; }
  else if (part == ${PART.pile}) { c = mix(vec3(0.17, 0.135, 0.10), vec3(0.23, 0.21, 0.185), r1(s, 12.0)); g = 1.0; }
  else if (part == ${PART.roof}) { c = m == 9 && r1(s, 17.0) < 0.7 ? vec3(0.66, 0.66, 0.64) : vec3(0.27, 0.46, 0.31); g = 0.6; }      // the pale green upper decks of the ships on the lake, as on the photo
  else if (part == ${PART.road}) { c = vec3(0.075, 0.078, 0.082); g = 0.9; }
  return vec4(c * (0.90 + 0.18 * r1(s, 13.0)), g);
}
// Boats at their moorings are never still: they heave, nod and roll a little, each in its own time.
void shape(vec3 foot, float head, vec2 scale, float seed, int m, vec3 lift, vec3 eye) {
  float len = uThing[m].x * scale.x, afloat = uThing[m].z, A = (0.006 + 0.0045 * uWind.z) * afloat / (1.0 + 0.02 * len * len * 0.1), a = seed * 40.0, w = 3.4 / sqrt(1.0 + 0.30 * len);
  float heave = lift.x + A * (0.7 * sin(uTime * w + a) + 0.3 * sin(uTime * w * 1.7 + a * 3.0)), nod = lift.y + A * 2.2 / (len + 1.0) * sin(uTime * w * 1.15 + a * 2.0), roll = lift.z + A * 5.0 / (len + 1.0) * sin(uTime * w * 1.4 + a * 5.0) + (m < 5 ? (r1(seed, 14.0) - 0.5) * 0.03 : 0.0);
  float c = cos(head), s = sin(head); mat3 turn = mat3(c, 0, s, 0, 1, 0, -s, 0, c), tip = mat3(1, 0, 0, 0, 1, nod, 0, -nod, 1) * mat3(1, roll, 0, -roll, 1, 0, 0, 0, 1); turn = turn * tip;
  vec3 k = vec3(scale.x, scale.y, scale.x), p = turn * (position.xyz * k) + foot + vec3(0, heave, 0), n = normalize(turn * (abs(position.w) > 0.0 ? aN.xyz * k : aN.xyz / k)); vThin = 1.0; vRod = 0.0; vFace = vec3(0);
  if (position.w != 0.0) {
    vec3 to = eye - p; float d = length(to), r = abs(position.w) * scale.x, least = 0.55 * uPixel * d, side = sign(position.w);
    if (r < least) { vThin = r / least; r = least; } vec3 across = cross(n, to); across *= inversesqrt(max(dot(across, across), 1e-8)); p += across * (side * r); vRod = side; vFace = normalize(cross(across, n)); if (dot(vFace, to) < 0.0) vFace = -vFace; n = across;
#ifdef LAND_MIRROR
    if (abs(position.w) < 0.03) p = vec3(0, -1e5, 0);
#endif
  }
  vPart = int(aPart + 0.5); vN = vec4(n, aN.w); vLocal = position.xyz; vA = paint(vPart, seed, m); vB = vec4(seed, float(m), r1(seed, 15.0), scale.x); vPos = p;
}
`;
const SHADE_FS = glsl => HEAD + glsl + PIXELS + /* glsl */`
in vec4 vN; in vec3 vPos, vLocal; in float vRod, vThin; flat in vec3 vFace; flat in vec4 vA, vB; flat in int vPart; layout(location = 0) out vec4 outColor;
float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p) { vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + 1.0), f.x), f.y); }
float band(float x, float a, float b, float w) { return smoothstep(a - w, a + w, x) * smoothstep(b + w, b - w, x); }
void shadeThing(vec2 keep) {
  float dith = ditherOf(gl_FragCoord.xy); if (dith < keep.x || dith >= keep.y) discard; float a = vThin;
#ifndef LAND_MIRROR
  if (a < 0.97) { a = floor(a * 4.0 + ditherOf(gl_FragCoord.yx + 17.0)) * 0.25; if (a <= 0.0) discard; }      // thinner than a pixel: covers only its share of the samples
#else
  if (a < 0.4) discard; a = 1.0;
#endif
  vec3 V = normalize(uLandCam - vPos), N = normalize(vN.xyz), c = vA.rgb; float rough = vA.a, ao = vN.w, px = length(uLandCam - vPos) * 0.0006, y = vLocal.y;
  if (vRod != 0.0 || abs(dot(vFace, vFace)) > 0.5) { float u = clamp(vRod, -1.0, 1.0); N = normalize(vN.xyz * u + vFace * sqrt(1.0 - u * u)); } if (dot(N, V) < 0.0) N = -N;
  if (vPart == ${PART.hull}) {
    float w = max(fwidth(y), 0.002); if (vB.y == 5.0 || vB.y > 8.5) { c = mix(c, vec3(0.022, 0.05, 0.13), band(ao, 0.80, 0.87, max(fwidth(ao), 0.004))); }
    else { if (vB.z > 0.45) c = mix(c, fract(vB.x * 37.0) < 0.5 ? vec3(0.03, 0.06, 0.18) : vec3(0.32, 0.03, 0.03), band(ao, 0.86, 0.915, max(fwidth(ao), 0.004)) * step(0.3, dot(c, vec3(0.33)))); }
    c = mix(c, fract(vB.x * 53.0) < 0.5 ? vec3(0.018, 0.028, 0.060) : vec3(0.105, 0.024, 0.020), 1.0 - smoothstep(0.035 - w, 0.035 + w, y)); c = mix(c * vec3(0.72, 0.72, 0.58), c, smoothstep(0.03, 0.22, y + 0.05 * vn(vLocal.xz * 9.0)));      // bottom paint, and a film of algae above the water
    ao = mix(0.75, 1.0, smoothstep(0.0, 0.3, y)); rough = mix(0.5, rough, smoothstep(0.0, 0.1, y));
  } else if (vPart == ${PART.windows}) {
    float u = fwidth(vLocal.x) > fwidth(vLocal.z) ? vLocal.x : vLocal.z, z = u / 1.55, x = abs(fract(z) - 0.5), w = fwidth(z), bar = smoothstep(0.462 - w, 0.462 + w, x) * (1.0 - smoothstep(0.3, 1.0, w)); c = mix(c, vec3(0.62), bar); rough = mix(rough, 0.4, bar);
  } else if (vPart == ${PART.pile}) {
    float g = vn(vec2(atan(vN.x, vN.z) * 9.0, y * 1.3 + vB.x * 60.0)); c *= 0.62 + 0.75 * g; float wet = smoothstep(0.45, 0.12, y + 0.14 * vn(vec2(vB.x * 90.0 + vN.x * 2.0, vN.z * 2.0))); c = mix(c, c * vec3(0.26, 0.29, 0.20), wet); rough = mix(1.0, 0.45, wet); if (y > 1.72) c *= 1.25;
  } else if (vPart == ${PART.deck}) {
    if (vA.r < 0.45 && vA.r > vA.b * 1.6) { float s = abs(fract(vLocal.x / 0.055) - 0.5), w = fwidth(vLocal.x / 0.055); c *= 1.0 - 0.72 * smoothstep(0.42 - w, 0.42 + w, s) * (1.0 - smoothstep(0.3, 0.9, w)); c *= 0.82 + 0.36 * vn(vec2(floor(vLocal.x / 0.055) * 7.0, vLocal.z * 2.0)); }
    else c *= 0.93 + 0.10 * vn(vLocal.xz * 2.5 + vB.x * 30.0);
  } else if (vPart == ${PART.canvas}) {
    float f = vn(vec2(vLocal.z * 3.0 + vB.x * 50.0, vLocal.x * 1.2)) - 0.5; N = normalize(N + vec3(0.15 * (vn(vLocal.zx * 5.0) - 0.5), 0.0, 0.5 * f)); c *= 0.90 + 0.25 * f; if (vB.y == 4.0) { float s = abs(fract(vLocal.z / 1.05) - 0.5) * 1.05, w = max(fwidth(vLocal.z), 0.003); c *= 1.0 - 0.25 * smoothstep(0.012 + w, 0.012, s); }
  } else if (vPart == ${PART.road}) { float s = min(abs(abs(vLocal.x) - 1.35), abs(abs(vLocal.x) - 4.0)), w = max(fwidth(vLocal.x), 0.004); c = mix(c * (0.85 + 0.3 * vn(vLocal.xz * 0.8)), vec3(0.55), smoothstep(0.06 + w, 0.06 - w, s) * min(1.0, 0.12 / w));
  } else if (vPart == ${PART.metal} || vPart == ${PART.white}) c *= 0.96;
  vec3 L = landLight(c, N, vPos, ao, rough, V);
#ifndef LAND_MIRROR
  if (vPart == ${PART.pane}) { float f = 1.0 - abs(dot(N, V)); a *= floor((0.38 + 0.55 * f * f * f * f) * 4.0 + ditherOf(gl_FragCoord.yx + 5.0)) * 0.25; if (a <= 0.0) discard; }      // windscreens: the samples that are left out show what is behind
#endif
  if (vPart == ${PART.metal}) { vec3 R = reflect(-V, N); L += landMirrorSky(R, 0.4) * vec3(0.30, 0.305, 0.31) * ao; }     // aluminium and steel
  outColor = vec4(landHaze(L, vPos), a);
}
`;
const nearShaders = (glsl, vg) => ({
  vertexShader: HEAD + vg + SHAPE_VS + /* glsl */`
in vec4 iPlace, iSize, iLook; uniform vec3 uLandCam; flat out vec2 vKeep;      // place (render space) and heading; scale along, scale up, dither from, to; seed, model, lift; nod, roll
in vec2 iTip;
void main() { shape(iPlace.xyz, iPlace.w, iSize.xy, iLook.x, int(iLook.y + 0.5), vec3(iLook.z, iTip), uLandCam); vKeep = iSize.zw; vPos = landCurve(vPos); gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0); }`,
  fragmentShader: SHADE_FS(glsl) + 'flat in vec2 vKeep; void main() { shadeThing(vKeep); }',
});
const FAR_IN = /* glsl */`
in vec4 aPlace; uniform mat4 modelMatrix; flat out vec2 vKeep;      // x, z in the tile, heading and length, seed and model; the size of the tile comes in aTile
in float aTile;
void unpack(out vec3 foot, out float head, out vec2 scale, out float seed, out int m) {
  vec4 q = floor(aPlace * 65535.0 + 0.5); foot = (modelMatrix * vec4(aPlace.x * aTile, 0.0, aPlace.y * aTile, 1.0)).xyz; head = floor(q.z / 256.0) * ${(2 * Math.PI / 256).toFixed(9)}; seed = floor(q.w / 256.0) / 255.0; m = int(mod(q.w, 256.0)); float len = mod(q.z, 256.0) * (m == 5 || m > 8 ? ${(0.1 * SHIP).toFixed(3)} : 0.1);
  float k = uThing[m].z > 0.0 ? len / uThing[m].x : 1.0; scale = uThing[m].z > 0.0 ? vec2(k, pow(k, 0.75)) : vec2(1.0, len / uThing[m].x);
}
`;
const farShaders = (glsl, vg) => ({
  vertexShader: HEAD + vg + SHAPE_VS + FAR_IN + /* glsl */`
uniform vec3 uLandCam; uniform vec3 uNear;
void main() {
  vec3 foot; float head, seed; vec2 scale; int m; unpack(foot, head, scale, seed, m); float d = distance(foot.xz, uNear.xy), end = uThing[m].y, share = smoothstep(end * ${(1 - BAND).toFixed(3)}, end, d), gone = 1.0 - smoothstep(uThing[m].w * 0.9, uThing[m].w, d);
#ifdef LAND_MIRROR
  share = 1.0;
#endif
  if (share <= 0.0 || gone <= 0.0) { gl_Position = vec4(2, 2, 2, 1); return; } shape(foot, head, scale, seed, m, vec3(0), uLandCam); vKeep = vec2(0.0, min(share, gone)); vPos = landCurve(vPos); gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`,
  fragmentShader: SHADE_FS(glsl) + 'flat in vec2 vKeep; void main() { shadeThing(vKeep); }',
});
const depthShaders = vg => ({
  vertexShader: HEAD + vg + SHAPE_VS + FAR_IN + /* glsl */`
void main() { vec3 foot; float head, seed; vec2 scale; int m; unpack(foot, head, scale, seed, m); if (position.w != 0.0 && abs(position.w) < 0.04) { gl_Position = vec4(2, 2, 2, 1); return; } vec3 back = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]); shape(foot, head, scale, seed, m, vec3(0), foot + back * 60.0); gl_Position = projectionMatrix * viewMatrix * vec4(landCurve(vPos), 1.0); }`,
  fragmentShader: HEAD + 'layout(location = 0) out vec4 o; void main() { o = vec4(1); }',
});

function geometry(K) {
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(K.p), 4)); g.setAttribute('aN', new THREE.BufferAttribute(new Int8Array(K.n), 4, true)); g.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(K.a), 1)); g.setIndex(new THREE.BufferAttribute(new Uint16Array(K.i), 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9); return g;
}
export function readThings(section, tile) {
  if (section.x) return section; const b = section.buffer ?? section, n = section.nq ?? tile?.nq, out = {}; let at = 0; for (const [k, T] of [['x', Uint16Array], ['z', Uint16Array], ['heading', Uint8Array], ['len', Uint8Array], ['kind', Uint8Array], ['seed', Uint8Array]]) { at = (at + 3) & ~3; out[k] = new T(b, at, n); at += n * T.BYTES_PER_ELEMENT; } return out;
}
const DEFAULT = [58, 85, 44, 0, 6, 18, 62];      // length in 0.1 m where the tile gives none, by kind

class Pool {
  constructor(things, m, detail, most) {
    this.count = 0; this.most = THINGS[m].kind === 3 ? 12 : most; const g = this.geometry = geometry(THINGS[m].make(detail)), b = this.buffer = new THREE.InstancedInterleavedBuffer(this.data = new Float32Array(this.most * 14), 14).setUsage(THREE.DynamicDrawUsage); [['iPlace', 4, 0], ['iSize', 4, 4], ['iLook', 4, 8], ['iTip', 2, 12]].forEach(([k, n, o]) => g.setAttribute(k, new THREE.InterleavedBufferAttribute(b, n, o)));
    const o = this.mesh = new THREE.Mesh(g, things.near); o.name = `${THINGS[m].name} ${detail}`; o.frustumCulled = false; o.visible = false; o.renderOrder = -505; o.matrixAutoUpdate = o.matrixWorldAutoUpdate = false;
  }
  show() { const n = this.count; this.mesh.visible = n > 0; this.geometry.instanceCount = n; if (n) { this.buffer.clearUpdateRanges(); this.buffer.addUpdateRange(0, n * 14); this.buffer.needsUpdate = true; } }
}

export class Things {
  constructor(shared) {
    const q = this.quality = shared.quality ?? 'high', t = this.tier = TIERS[q], t0 = performance.now(); this.shared = shared; this.harbours = new Set(); this.time = 0; this.stats = { near: 0, all: 0, ms: 0 };
    const own = this.uniforms = { uTime: { value: 0 }, uWind: { value: new THREE.Vector3(0, -1, 3) }, uPixel: { value: 0.0005 }, uNear: { value: new THREE.Vector3() }, uThing: { value: THINGS.map(o => new THREE.Vector4(o.size, o.reach[1] * t.reach, o.kind === 5 ? 0 : o.kind === 3 ? 0.15 : 1, o.far)) } }, uniforms = { ...shared.uniforms, ...own }, vg = shared.vertexGlsl ?? 'vec3 landCurve(vec3 p) { return p; }\n';
    const make = (s, o = {}) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, ...s, uniforms, side: THREE.DoubleSide, alphaToCoverage: true, ...o }); this.near = make(nearShaders(shared.glsl, vg)); this.material = this.far = make(farShaders(shared.glsl, vg)); this.depthMaterial = make(depthShaders(vg), { alphaToCoverage: false });
    this.light = THINGS.map(o => o.make(2)); this.object = new THREE.Group(); this.object.name = 'things near'; this.pools = THINGS.map((o, m) => [new Pool(this, m, q === 'low' ? 1 : 0, t.most), new Pool(this, m, 1, t.most)]); for (const p of this.pools.flat()) this.object.add(p.mesh); this.startup = +(performance.now() - t0).toFixed(1);
  }
  // section: arrays of thingArrays() or the raw section; tile: {size, x0, z0, ...}. A group of one mesh per shape that the tile holds, local to its north-west corner, y above the lake.
  build(section, tile) {
    const d = readThings(section, tile), n = d.x.length; if (!n) return null; const S = tile.size, group = new THREE.Group(), of = new Uint8Array(n), count = new Uint32Array(N), len = new Uint8Array(n); group.name = 'things';
    for (let i = 0; i < n; i++) { len[i] = d.kind[i] === 3 ? Math.max(d.len[i], 1) : d.len[i] || DEFAULT[d.kind[i]] || 60; if (d.kind[i] === 3 && !d.len[i]) len[i] = 184; of[i] = thingFor(d.kind[i], len[i] / 10, d.seed[i]); count[of[i]]++; }
    const h = { mesh: group, x0: tile.x0 ?? 0, z0: tile.z0 ?? 0, size: S, level: tile.level ?? 0, n, x: new Float32Array(n), z: new Float32Array(n), head: new Float32Array(n), len: new Float32Array(n), model: of, seed: Float32Array.from(d.seed, v => v / 255), first: null };
    for (let i = 0; i < n; i++) { h.x[i] = d.x[i] / 65535 * S; h.z[i] = d.z[i] / 65535 * S; h.head[i] = d.heading[i] / 256 * 2 * Math.PI; h.len[i] = len[i] / 10 * (d.kind[i] === 3 ? SHIP : 1); }
    for (let m = 0; m < N; m++) if (count[m]) {
      const P = new Uint16Array(count[m] * 4); let j = 0; for (let i = 0; i < n; i++) if (of[i] === m) { P.set([d.x[i], d.z[i], d.heading[i] << 8 | len[i], d.seed[i] << 8 | m], 4 * j++); }
      const g = geometry(this.light[m]), nv = g.attributes.position.count; g.setAttribute('aPlace', new THREE.InstancedBufferAttribute(P, 4, true)); g.setAttribute('aTile', new THREE.BufferAttribute(new Float32Array(nv).fill(S), 1)); g.instanceCount = count[m]; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(S / 2, 4, S / 2), S * 0.72 + 25);
      const o = new THREE.Mesh(g, this.far); o.name = `things ${THINGS[m].name}`; if (m === 6) o.userData.shadow = false; group.add(o); if (!h.first) { h.first = o; g.addEventListener('dispose', () => this.harbours.delete(h)); }
    }
    this.harbours.add(h); return group;
  }
  update(dt, camera, shared = this.shared) {
    const t0 = performance.now(), T = this.tier.reach, u = this.uniforms, e = camera.matrixWorld.elements, cx = e[12], cz = e[14], wind = shared.wind, level = shared.heightAt; this.time += dt; u.uTime.value = this.time % 3600; if (wind) u.uWind.value.set(Math.sin(wind.dir), -Math.cos(wind.dir), wind.speed); u.uNear.value.set(cx, cz, 0);
    u.uPixel.value = 2 / camera.projectionMatrix.elements[5] / Math.max(1, shared.renderer?.domElement?.height ?? 1000); let fx = -e[8], fz = -e[10]; const f = Math.hypot(fx, fz) || 1; fx /= f; fz /= f; const wide = Math.atan(1 / camera.projectionMatrix.elements[0]) * 1.08 + 0.05, cosX = Math.abs(e[9]) > 0.6 || wide > 1.5 ? -2 : Math.cos(wide);
    for (const p of this.pools) p[0].count = p[1].count = 0; let near = 0, all = 0, floating = 0;
    if (!this.object.parent) for (const h of this.harbours) if (h.mesh.parent) { let p = h.mesh; while (p.parent) p = p.parent; p.add(this.object); break; }
    const mask = this.object.children[0].layers;
    for (const h of this.harbours) {
      if (!h.mesh.parent || !shown(h.mesh)) continue; all += h.n; const o = h.mesh.matrixWorld.elements, x0 = o[12], z0 = o[14], S = h.size, far = 700 * T; if (mask.mask !== h.first.layers.mask) for (const c of this.object.children) c.layers.mask = h.first.layers.mask;
      if (cx < x0 - far || cz < z0 - far || cx > x0 + S + far || cz > z0 + S + far) continue; let finer = null; if (h.level) for (const k of this.harbours) if (k.level < h.level && k.x0 >= h.x0 && k.z0 >= h.z0 && k.x0 < h.x0 + S && k.z0 < h.z0 + S && k.mesh.parent && shown(k.mesh)) (finer ??= []).push(k);
      for (let i = 0; i < h.n; i++) {
        const m = h.model[i], x = x0 + h.x[i], z = z0 + h.z[i], dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz, M = THINGS[m], end = M.reach[1] * T; if (d2 >= end * end) continue; const d = Math.sqrt(d2), len = h.len[i], half = M.kind >= 4 && M.kind < 6 ? 1 : len; if (d > half + 3 && dx * fx + dz * fz < cosX * d - half) continue;
        if (finer) { let skip = false; for (const k of finer) if (h.x[i] + h.x0 >= k.x0 && h.z[i] + h.z0 >= k.z0 && h.x[i] + h.x0 < k.x0 + k.size && h.z[i] + h.z0 < k.z0 + k.size) skip = true; if (skip) continue; }
        const afloat = M.kind !== 5, s = afloat ? len / M.size : 1, fine = M.reach[0] * T, out = smooth(end * (1 - BAND), end, d), mid = smooth(fine * (1 - BAND), fine, d); let lift = 0, nod = 0, roll = 0;
        if (level && afloat && d < FLOAT_FAR && (floating < FLOATING || d < FLOAT_SURE)) {      // the boat lies on the plane through three points of the water
          floating++; const k = 1 - smooth(FLOAT_NEAR, FLOAT_FAR, d), sx = Math.sin(h.head[i]), cz_ = -Math.cos(h.head[i]), wx = h.x0 + h.x[i], wz = h.z0 + h.z[i], a = Math.min(0.36 * len, 6), b = Math.min(0.13 * len, 2), bow = level(wx + sx * a, wz + cz_ * a), st = level(wx - sx * a - cz_ * b, wz - cz_ * a + sx * b), pt = level(wx - sx * a + cz_ * b, wz - cz_ * a - sx * b), aft = (st + pt) / 2; lift = k * (bow + aft) / 2; nod = k * clamp((bow - aft) / (2 * a), -0.2, 0.2) * 0.8; roll = k * clamp((st - pt) / (2 * b), -0.25, 0.25) * 0.6;
        }
        for (let lod = 0; lod < 2; lod++) { const from = lod ? out : mid, to = lod ? mid : 1; if (to <= from) continue; const p = this.pools[m][lod]; if (p.count >= p.most) continue; const D = p.data; let b = 14 * p.count++; D[b++] = x; D[b++] = 0; D[b++] = z; D[b++] = h.head[i]; D[b++] = s; D[b++] = afloat ? Math.pow(s, 0.75) : len / M.size; D[b++] = from; D[b++] = to; D[b++] = h.seed[i]; D[b++] = m; D[b++] = lift; D[b++] = 0; D[b++] = nod; D[b++] = roll; near++; }
      }
    }
    for (const p of this.pools) { p[0].show(); p[1].show(); } const st = this.stats; st.near = near; st.all = all; st.ms = performance.now() - t0;
  }
  dispose() { this.harbours.clear(); for (const p of this.pools.flat()) p.geometry.dispose(); this.object.removeFromParent(); for (const m of [this.near, this.far, this.depthMaterial]) m.dispose(); }
}
const shown = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
export const makeThings = shared => new Things(shared);
