// Ground, quay walls, lake bed, woods seen from afar and jetties.
// Real: shape and photo (from the tiles). Generated: everything finer than a pixel of the photo (0.24 m): grass, gravel, asphalt, stone blocks, pebbles, planks, crowns. It is fixed to the world and takes its mean colour from the photo.
import * as THREE from 'three';
import { Pass, target } from '../../../src/gpu/pass.js';

const SIZE = { low: 256, medium: 512, high: 1024 };                 // px of a detail picture
const REACH = { low: [14, 30], medium: [40, 80], high: [60, 130] };       // m over which the detail fades out
const PHOTO_GAIN = [0.60, 0.60, 0.60];       // aerial photos are printed brighter than the ground really is: sunlit grass 0.10 instead of 0.17
export const KIND = { photo: 0, bed: 1, stone: 2, canopy: 3, grass: 4, paved: 5, reed: 6, wood: 7, water: 8, bank: 9, rail: 10 };       // 8 calm water that is no part of the lake (Limmat, canals, ponds); 9 the line where a natural bank meets the lake; 10 handrails of bridges
const LAYER = { grass: 0, gravel: 1, asphalt: 2, blocks: 3, pebbles: 4, crowns: 5, rock: 6 }, LAYERS = 7;
const PERIOD = [2, 2, 2, 4, 4, 64, 8];       // m covered by each picture; all divide the wrap of uLandOrigin, also after the scales used below (7/32, 5/16, 7/8), or patterns would jump with the origin
const STEEPEST = 2.5;                        // slope stored as 1

const NOISE = /* glsl */`
float hash(ivec2 p, int per, int s) { p = ((p % per) + per) % per; uint q = uint(p.x + s * 7919) * 1597334677u ^ uint(p.y + s * 104729) * 3812015801u; q = (q ^ (q >> 15)) * 2246822519u; q = (q ^ (q >> 13)) * 3266489917u; q ^= q >> 16; return float(q & 0xffffffu) / 16777215.0; }
float vn(vec2 p, int per, int s) { ivec2 i = ivec2(floor(p)); vec2 f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); return mix(mix(hash(i, per, s), hash(i + ivec2(1, 0), per, s), f.x), mix(hash(i + ivec2(0, 1), per, s), hash(i + ivec2(1, 1), per, s), f.x), f.y); }
float fb(vec2 uv, int per, int n, int s) { float a = 0.5, v = 0.0, w = 0.0; for (int i = 0; i < n; i++) { v += a * vn(uv * float(per), per, s + i); w += a; a *= 0.55; per *= 2; } return v / w; }
// nearest and second nearest of one jittered point per cell; id of the nearest and the way to it
vec4 cells(vec2 uv, int per, int s, float jit, out vec2 to) { vec2 p = uv * float(per); ivec2 i = ivec2(floor(p)); vec2 f = fract(p); float a = 9.0, b = 9.0, id = 0.0; to = vec2(0); for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 c = i + ivec2(x, y); vec2 d = vec2(x, y) + 0.5 + jit * (vec2(hash(c, per, s), hash(c, per, s + 1)) - 0.5) - f; float l = dot(d, d); if (l < a) { b = a; a = l; id = hash(c, per, s + 2); to = d; } else if (l < b) b = l; } return vec4(sqrt(a), sqrt(b), id, 0); }
`;
// First pass: height (m), brightness, open sky 0..1. Second pass: slopes, and brightness divided by its mean.
const SHAPE_FS = NOISE + /* glsl */`
uniform int uLayer; uniform float uPeriod; out vec4 o;
void main() {
  vec2 uv = vUv, to; float h = 0.0, c = 1.0, a = 1.0;
  if (uLayer == 0) {        // blades lying over each other, the upper ones lighter
    h = 0.0; c = 0.42; for (int k = 0; k < 22; k++) { int per = 34; vec2 p = uv * float(per) + vec2(0.37, 0.71) * float(k); ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 q = i + ivec2(x, y); float t = hash(q, per, 40 + k) * 6.2832, L = 0.55 + 0.75 * hash(q, per, 70 + k); vec2 d = f - vec2(x, y) - vec2(hash(q, per, 100 + k), hash(q, per, 130 + k)), e = vec2(cos(t), sin(t)); float u = dot(d, e) / L, v = dot(d, vec2(-e.y, e.x)) + 0.22 * u * u * (hash(q, per, 160 + k) - 0.5), w = 0.052 * (1.0 - u * u); if (abs(u) < 1.0 && abs(v) < w) { float top = float(k) / 22.0 * 0.05 + 0.02 * (0.5 + 0.5 * u); if (top > h) { h = top; c = mix(0.5, 1.25, float(k) / 22.0) * (0.75 + 0.5 * hash(q, per, 190 + k)) * (0.85 + 0.3 * (0.5 + 0.5 * u)) * (1.0 - 0.25 * step(0.0, v)); } } } }
    a = 0.45 + 0.55 * smoothstep(0.0, 0.05, h); c *= 0.8 + 0.4 * fb(uv, 6, 3, 5); h *= 0.55;
  } else if (uLayer == 1) {  // gravel: stones of three sizes, fine earth between
    c = 0.8 + 0.3 * fb(uv, 64, 3, 1); h = 0.004 * fb(uv, 40, 4, 2); a = 0.7; for (int k = 0; k < 3; k++) { int per = k == 0 ? 150 : k == 1 ? 92 : 50; vec4 q = cells(uv + 0.004 * vec2(fb(uv, 90, 2, 3), fb(uv, 90, 2, 4)), per, 10 + 5 * k, 0.8, to); float cell = uPeriod / float(per), r = (0.30 + 0.22 * fract(q.z * 7.0)), in_ = 1.0 - q.x / r; if (in_ > 0.0 && fract(q.z * 31.0) < (k == 2 ? 0.22 : 0.75)) { float dome = sqrt(max(0.0, 1.0 - pow(q.x / r, 2.6))) * cell * 0.36; if (dome > h) { h = dome; c = 0.72 + 0.7 * fract(q.z * 13.0); a = 0.45 + 0.55 * smoothstep(0.0, 0.35, in_); } } }
  } else if (uLayer == 2) {  // asphalt
    vec4 q = cells(uv, 220, 3, 0.9, to); float grain = q.z; c = 0.84 + 0.32 * grain * smoothstep(0.5, 0.2, q.x) + 0.24 * (fb(uv, 5, 4, 9) - 0.5); h = 0.0018 * smoothstep(0.55, 0.15, q.x); vec4 k = cells(uv + 0.05 * vec2(fb(uv, 12, 4, 6), fb(uv, 12, 4, 7)), 2, 21, 0.9, to); float crack = smoothstep(0.012, 0.004, k.y - k.x) * smoothstep(0.45, 0.6, fb(uv, 4, 2, 30)); c *= 1.0 - 0.45 * crack; h -= 0.003 * crack;
  } else if (uLayer == 3) {  // quay wall: courses of hewn blocks with mortar joints
    // courses of unequal height, joints a finger wide and set back, chipped edges, faces with pits, veins and coarse grain
    vec2 w = uv * uPeriod; w += 0.010 * (vec2(fb(uv, 20, 4, 1), fb(uv, 20, 4, 2)) - 0.5); float Y = w.y * 3.0 + 0.30 * sin(w.y * 4.712389) + 0.14 * sin(w.y * 7.853982 + 1.0), tall = 1.0 / (3.0 + 1.41 * cos(w.y * 4.712389) + 1.10 * cos(w.y * 7.853982 + 1.0)), row = floor(Y), y = fract(Y); int r = int(mod(row, 12.0));
    float n = 5.0 + floor(hash(ivec2(r, 0), 12, 5) * 3.99), p = w.x / uPeriod * n + hash(ivec2(r, 1), 12, 6), i = floor(p), e0 = i + 0.42 * (hash(ivec2(int(mod(i, n)), r), 97, 7) - 0.5), e1 = i + 1.0 + 0.42 * (hash(ivec2(int(mod(i + 1.0, n)), r), 97, 7) - 0.5); if (p < e0) { e1 = e0; i -= 1.0; e0 = i + 0.42 * (hash(ivec2(int(mod(i, n)), r), 97, 7) - 0.5); } else if (p > e1) { e0 = e1; i += 1.0; e1 = i + 1.0 + 0.42 * (hash(ivec2(int(mod(i + 1.0, n)), r), 97, 7) - 0.5); }
    ivec2 me = ivec2(int(mod(i, n)), r); float id = hash(me, 97, 8), k = uPeriod / n, chip = pow(fb(uv, 56, 4, 11), 3.0), edge = min(min(p - e0, e1 - p) * k, min(y, 1.0 - y) * tall) - 0.005 - 0.035 * chip, face = fb(uv, 26, 6, 13) - 0.5, pit = smoothstep(0.62, 0.78, fb(uv, 110, 2, 19)), vein = smoothstep(0.035, 0.0, abs(fb(uv + 0.31 * id, 7, 5, 23) - 0.5)) * step(0.45, hash(me, 97, 10)), grain = vn(uv * 420.0, 420, 29);
    float in_ = smoothstep(-0.003, 0.007, edge); h = 0.013 * in_ + (0.018 * face - 0.0025 * pit + 0.0009 * grain + 0.010 * (hash(me, 97, 9) - 0.5)) * in_;
    float stone = 0.70 + 0.46 * id + 0.75 * face - 0.22 * pit - 0.16 * vein + 0.34 * (grain - 0.5) + 0.30 * (fb(uv + id, 9, 3, 15) - 0.5); c = mix(0.40 + 0.30 * fb(uv, 70, 3, 17), max(stone, 0.2), in_); a = 0.35 + 0.65 * smoothstep(-0.004, 0.016, edge) - 0.15 * pit;
  } else if (uLayer == 4) {  // lake bed near the shore: rounded stones in fine sand
    float sand = fb(uv, 90, 3, 1); c = 0.95 + 0.2 * (sand - 0.5) + 0.3 * (fb(uv, 6, 4, 2) - 0.5); h = 0.006 * fb(uv, 14, 4, 3); for (int k = 0; k < 4; k++) { int per = k == 0 ? 80 : k == 1 ? 40 : k == 2 ? 20 : 9; vec4 q = cells(uv + 0.006 * (vec2(fb(uv, 60, 3, 4), fb(uv, 60, 3, 5)) - 0.5), per, 10 + 5 * k, 0.75, to); float cell = uPeriod / float(per), r = 0.26 + 0.24 * fract(q.z * 7.0), in_ = 1.0 - q.x / r; if (in_ > 0.0 && fract(q.z * 31.0) < (k == 3 ? 0.35 : k == 2 ? 0.5 : 0.6)) { float dome = pow(max(0.0, 1.0 - pow(q.x / r, 2.4)), 0.55) * cell * 0.24; if (dome > h) { h = dome; float g = fract(q.z * 13.0); c = (0.45 + 0.95 * g * g) * (0.85 + 0.3 * fb(uv, 120, 2, 6)); a = 0.4 + 0.6 * smoothstep(0.0, 0.4, in_); } } else if (in_ > -0.35) a = min(a, 0.7 - in_); }
    a = min(a, 1.0);
  } else if (uLayer == 5) {  // crowns of a wood from above: domes with clumps of leaves, dark gaps
    vec2 v = uv + 0.012 * (vec2(fb(uv, 16, 3, 1), fb(uv, 16, 3, 2)) - 0.5); h = 0.0; c = 0.35; a = 0.12; for (int k = 0; k < 2; k++) { int per = k == 0 ? 10 : 15; vec4 q = cells(v, per, 7 + 5 * k, 0.85, to); float cell = uPeriod / float(per), r = 0.52 + 0.22 * fract(q.z * 7.0), x = q.x / r, dome = sqrt(max(0.0, 1.0 - x * x)) * cell * 0.62 + (k == 0 ? 0.0 : -0.8) + 2.2 * (fract(q.z * 23.0) - 0.5); if (x < 1.0 && dome > h) { h = dome; c = 0.75 + 0.5 * fract(q.z * 13.0); a = 1.0 - 0.75 * x * x; } }
    float leaf = fb(uv, 56, 4, 31); h += 1.5 * leaf; c *= 0.55 + 0.9 * leaf; a *= 0.55 + 0.65 * leaf; a = min(a, 1.0);
  } else {                    // rock and earth on steep ground
    float r = 0.0, s = 1.0; for (int k = 0; k < 5; k++) { r += s * abs(2.0 * vn(uv * float(6 << k), 6 << k, 3 + k) - 1.0); s *= 0.52; } h = 0.35 * (1.6 - r); c = 0.75 + 0.35 * fb(uv, 12, 5, 11) + 0.18 * (1.6 - r); a = clamp(0.55 + 0.45 * (1.6 - r), 0.0, 1.0);
  }
  o = vec4(h, c, a, 1.0);
}`;
const PACK_FS = /* glsl */`
uniform sampler2D uFrom; uniform float uPeriod; out vec4 o;
void main() { ivec2 p = ivec2(gl_FragCoord.xy), n = textureSize(uFrom, 0), m = n - 1; vec4 c = texelFetch(uFrom, p, 0); float k = float(n.x) / uPeriod * 0.5;
  vec2 s = vec2(texelFetch(uFrom, (p + ivec2(1, 0)) & m, 0).r - texelFetch(uFrom, (p + ivec2(m.x, 0)) & m, 0).r, texelFetch(uFrom, (p + ivec2(0, 1)) & m, 0).r - texelFetch(uFrom, (p + ivec2(0, m.x)) & m, 0).r) * k;
  o = vec4(0.5 * c.g / textureLod(uFrom, vec2(0.5), 20.0).g, s / ${STEEPEST.toFixed(1)} * 0.5 + 0.5, c.b); }`;

// One array of tileable pictures for all detail: brightness (0.5 = as the photo says), slope x and z, open sky.
class Detail {
  constructor(renderer, quality) {
    const n = SIZE[quality], tmp = target(n, n, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping });
    this.out = new THREE.WebGLArrayRenderTarget(n, n, LAYERS, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, depthBuffer: false, generateMipmaps: true, anisotropy: quality === 'low' ? 1 : 4 }); renderer.initRenderTarget(this.out); this.out.texture.generateMipmaps = false;
    const a = new Pass(SHAPE_FS, { uLayer: { value: 0 }, uPeriod: { value: 1 } }), b = new Pass(PACK_FS, { uFrom: { value: tmp.texture }, uPeriod: { value: 1 } });
    for (let i = 0; i < LAYERS; i++) { a.uniforms.uLayer.value = i; a.uniforms.uPeriod.value = b.uniforms.uPeriod.value = PERIOD[i]; a.render(renderer, tmp); this.out.texture.generateMipmaps = i === LAYERS - 1; b.render(renderer, this.out, i); }
    a.dispose(); b.dispose(); tmp.dispose(); this.bytes = n * n * 4 * LAYERS * 4 / 3; this.texture = this.out.texture;
  }
  dispose() { this.out.dispose(); }
}

const HEAD = 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler2DArrayShadow;\n';
// Numbers of a tile, carried by normalMatrix (see land.js): [0] size m, y0, rise; [1] layer of the photo, ...
const GROUND_VS = vertexGlsl => HEAD + vertexGlsl + /* glsl */`
in vec4 aPlace, aLook; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; uniform mat3 normalMatrix;
out vec3 vPos; out vec2 vUv; out vec3 vN; out vec4 vA; out vec3 vB; out vec4 vC; flat out float vLayer, vSize; out float vAxis;
void main() {
  vec3 tile = normalMatrix[0]; vec2 n = (aLook.xy - 256.0 * step(127.5, aLook.xy)) / 127.0; int k = int(aLook.w + 0.5); vN = vec3(n.x, sqrt(max(0.0, 1.0 - dot(n, n))), n.y);
  vec3 p = vec3(aPlace.x * tile.x, tile.y + aPlace.y * tile.z, aPlace.z * tile.x); vUv = aPlace.xz; vLayer = normalMatrix[1].x; vSize = tile.x; vC = vec4(aLook.z / 255.0, p.y, k == 9, k == 8 ? 1.0 : k == 10 ? 2.0 : 0.0); vAxis = aPlace.w * 3.14159265;
  vA = vec4(k == 1, k == 2, k == 3, k == 4); vB = vec3(k == 5, k == 6, k == 7);
  vPos = landCurve((modelMatrix * vec4(p, 1.0)).xyz); gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;
const GROUND_FS = (glsl, quality) => HEAD + glsl + /* glsl */`
#define TIER ${{ low: 0, medium: 1, high: 2 }[quality]}
in vec3 vPos; in vec2 vUv; in vec3 vN; in vec4 vA; in vec3 vB; in vec4 vC; flat in float vLayer, vSize; in float vAxis; layout(location = 0) out vec4 outColor;
uniform sampler2DArray uLandPhotos, uLandDetail; uniform vec3 uPhotoGain; uniform vec4 uLandOrigin2; uniform vec2 uReach, uLandOrigin; uniform float uSrgb;
vec3 light(vec3 c) { return uSrgb > 0.5 ? pow(c, vec3(2.2)) : c; }
vec4 detail(vec2 p, float layer, float period, vec2 dx, vec2 dy) { return textureGrad(uLandDetail, vec3(p / period, layer), dx / period, dy / period); }
vec2 slope(vec4 t) { return (t.gb - 0.5) * ${(2 * STEEPEST).toFixed(1)}; }
#if TIER > 0
// Smooth enlargement (cubic B-spline from four reads): close by, the photo's pixels are 0.24 m wide and its blocks 1 m.
vec3 enlarge(vec2 uv, float layer) {
  vec2 n = vec2(textureSize(uLandPhotos, 0).xy), p = uv * n - 0.5, i = floor(p), f = p - i, g = 1.0 - f, w0 = g * g * g / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3, a = w0 + w1, b = w2 + w3, s = (i + 0.5 - 1.0 + w1 / a) / n, t = (i + 0.5 + 1.0 + w3 / b) / n;
  return (textureLod(uLandPhotos, vec3(s, layer), 0.0).rgb * a.x + textureLod(uLandPhotos, vec3(t.x, s.y, layer), 0.0).rgb * b.x) * a.y + (textureLod(uLandPhotos, vec3(s.x, t.y, layer), 0.0).rgb * a.x + textureLod(uLandPhotos, vec3(t, layer), 0.0).rgb * b.x) * b.y;
}
#endif
void main() {
  vec3 N = normalize(vN), toCam = uLandCam - vPos; float dist = length(toCam), ao = vC.x, alt = vC.y, rough = 1.0; vec3 V = toCam / dist; if (dot(N, V) < 0.0 && !gl_FrontFacing) N = -N;
  #ifndef LAND_MIRROR
  if (vC.w > 1.5 && dist > 70.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) < smoothstep(70.0, 220.0, dist)) discard;      // handrails go before they are thinner than a pixel
#endif
  if (vC.w > 0.5 && vC.w < 1.5) {        // calm dark water: sky and, low down, the houses on its banks mirrored
    vec2 q = vPos.xz + uLandOrigin; vec3 n = normalize(vec3(0.012 * sin(q.x * 2.1 + 1.7 * sin(q.y * 0.9)) + 0.010 * sin(q.y * 3.3 + q.x * 1.2), 1.0, 0.012 * sin(q.y * 1.9 + 1.5 * sin(q.x * 1.1))) * vec3(1.0, 1.0, 1.0)); float F = 0.02 + 0.98 * pow(1.0 - max(dot(n, V), 0.0), 5.0); vec3 R = reflect(-V, n); R.y = abs(R.y);
    vec3 sky_ = landMirrorSky(R, 0.12), near_ = (uLandSkyIrr + uLandSunColor * 0.25) * vec3(0.040, 0.042, 0.038); outColor = vec4(landHaze(landLight(vec3(0.014, 0.024, 0.017), n, vPos, ao, 1.0, V) + mix(near_, sky_, smoothstep(0.10, 0.42, R.y)) * F, vPos), 1.0); return;
  }
  float bed = vA.x, stone = vA.y, canopy = vA.z, wood = vB.z, steep = smoothstep(0.30, 0.62, 1.0 - abs(N.y)); float cliff = steep * step(canopy + bed + wood, 0.5) * (1.0 - stone);
  vec3 photo = light(texture(uLandPhotos, vec3(vUv, vLayer)).rgb), far = light(textureLod(uLandPhotos, vec3(vUv, vLayer), 5.0).rgb), albedo;
  vec2 w = vPos.xz + uLandOrigin; vec2 dx = dFdx(vPos.xz), dy = dFdy(vPos.xz);
#if TIER > 0 && !defined(LAND_MIRROR)
  float px = length(max(abs(dx), abs(dy))); if (dist < 90.0) photo = mix(light(enlarge(vUv, vLayer)), photo, smoothstep(50.0, 90.0, dist));
#endif
  photo *= uPhotoGain; far *= uPhotoGain;
  float town = max(step(alt, 2.6), smoothstep(0.42, 0.37, far.g / (far.r + far.g + far.b + 1e-4))) * cliff; stone = max(stone, town); cliff -= town;        // steep places by the water and between streets are walls, not rock
  albedo = mix(photo, far, max(cliff, stone * 0.75)); float fine = 0.0;
#ifndef LAND_MIRROR
  fine = 1.0 - smoothstep(uReach.x, uReach.y, dist);
#endif
  // What the photo shows: the greener, the more it is grass; grey and bright is paved
  float sum = photo.r + photo.g + photo.b + 1e-4, green = max(smoothstep(0.350, 0.400, photo.g / sum), max(vA.w, vB.y)) * (1.0 - vB.x), grey = (1.0 - green) * smoothstep(0.075, 0.03, (max(photo.r, max(photo.g, photo.b)) - min(photo.r, min(photo.g, photo.b))) / sum * 1.3) ; grey = max(grey, vB.x);
  float shoreline = (1.0 - stone) * (1.0 - bed) * (1.0 - wood) * smoothstep(0.25, 0.75, vC.z + 0.22 * (sin(w.x * 0.9 + 1.3 * sin(w.y * 0.37)) * sin(w.y * 1.1))) * smoothstep(0.9, 0.4, alt); green *= 1.0 - shoreline; grey *= 1.0 - shoreline;
  if (canopy > 0.01) {        // a wood from the side: crowns with dark gaps, on its edge too
    photo = mix(photo, light(textureLod(uLandPhotos, vec3(clamp(vUv - vN.xz * (7.0 / vSize), 0.002, 0.998), vLayer), 1.0).rgb) * uPhotoGain, smoothstep(0.95, 0.75, N.y));       // the edge of a wood takes the colour of its crowns, not of the meadow in front
    vec3 a = abs(N); a = pow(a, vec3(3.0)); a /= a.x + a.y + a.z; float y = vPos.y; vec4 t = detail(w, ${LAYER.crowns}.0, 64.0, dx, dy) * a.y; vec2 s = slope(t + vec4(0, 0.5, 0.5, 0) * (1.0 - a.y)); vec3 n = vec3(s.x, 0, s.y);
    if (a.x > 0.15) { vec4 q = detail(vec2(w.y, y * 1.3), ${LAYER.crowns}.0, 64.0, vec2(dx.y, dFdx(y)), vec2(dy.y, dFdy(y))); t += q * a.x; s = slope(q) * a.x; n += vec3(0, s.y, s.x); } if (a.z > 0.15) { vec4 q = detail(vec2(w.x, y * 1.3), ${LAYER.crowns}.0, 64.0, vec2(dx.x, dFdx(y)), vec2(dy.x, dFdy(y))); t += q * a.z; s = slope(q) * a.z; n += vec3(s.x, s.y, 0); }
    t /= a.y + (a.x > 0.15 ? a.x : 0.0) + (a.z > 0.15 ? a.z : 0.0); vec3 lum = vec3(0.3, 0.6, 0.1); float near_ = clamp(dot(photo, lum) / max(dot(far, lum), 1e-4), 0.45, 2.0);        // a photo from above shows the lit tops; from the lake one sees the sides, darker and with deeper gaps
    albedo = mix(albedo, far * pow(near_, 1.5) * 0.84 * mix(0.76, 1.0, smoothstep(0.25, 0.80, N.y)) * mix(1.0, 2.0 * t.r, 0.75), canopy); N = normalize(N - n * (0.75 * canopy)); ao *= mix(1.0, t.a, 0.85 * canopy);
  }
  if (stone > 0.01 || bed > 0.01 || cliff > 0.01 || wood > 0.01) {
    float still = alt;                                   // height above the still water
    if (stone > 0.01) {
      // Blocks lie along the wall: of eight compass directions the one that fits it best, so that joints stay level and nothing is stretched by more than 8 %
      vec3 col = mix(vec3(0.215, 0.212, 0.198), vec3(dot(far, vec3(0.3, 0.6, 0.1))) * vec3(1.02, 1.0, 0.95), 0.35); float up = smoothstep(0.55, 0.8, N.y), k = 1.0; vec2 t2 = vec2(0);
#ifndef LAND_MIRROR
      vec2 h = abs(N.xz); bool slant = min(h.x, h.y) > 0.4142 * max(h.x, h.y); vec2 T = slant ? (N.x * N.z > 0.0 ? vec2(0.70710678, -0.70710678) : vec2(0.70710678)) : h.x > h.y ? vec2(0, 1) : vec2(1, 0); float along = slant ? (N.x * N.z > 0.0 ? dot(vPos.xz, T) + uLandOrigin2.y : dot(vPos.xz, T) + uLandOrigin2.x) : dot(w, T);
      vec2 q = up > 0.5 ? w : vec2(along, vPos.y), qx = up > 0.5 ? dx : vec2(dot(dx, T), dFdx(vPos.y)), qy = up > 0.5 ? dy : vec2(dot(dy, T), dFdy(vPos.y)); vec4 b = detail(q, ${LAYER.blocks}.0, 4.0, qx, qy); k = mix(1.0, 2.0 * b.r, 0.80); t2 = slope(b); ao *= mix(1.0, b.a, 0.9);
      N = normalize(N - (up > 0.5 ? vec3(t2.x, 0, t2.y) : vec3(T.x * t2.x, t2.y, T.y * t2.x)) * 0.75 * stone);
      vec4 g = detail(w * 0.3125 + vec2(0, vPos.y * 0.9), ${LAYER.rock}.0, 8.0, dx * 0.3125, dy * 0.3125 + vec2(0, 0.001)); float patchy = 2.0 * g.r - 1.0; vec4 run = detail(vec2(along * 0.875, vPos.y * 0.055), 6.0, 8.0, qx * vec2(0.875, 0.055), qy * vec2(0.875, 0.055)); float streak = smoothstep(0.50, 0.68, run.r) * (1.0 - up);        // rain draws dark lines down the wall
#else
      float patchy = 0.0, streak = 0.0;
#endif
      // From the top: lichen and rain streaks, a pale dried line, dark wet stone, green algae below the water line
      float wet = smoothstep(0.34, 0.16, still + 0.14 * patchy), algae = smoothstep(0.24, 0.02, still + 0.12 * patchy), pale = smoothstep(0.26, 0.36, still) * smoothstep(0.62, 0.42, still + 0.10 * patchy) * (1.0 - up);
      col *= k * (1.0 + 0.22 * patchy) * mix(vec3(0.97, 0.99, 1.0), vec3(1.05, 1.01, 0.94), smoothstep(0.7, 1.3, k)); col = mix(col, vec3(0.34, 0.325, 0.285) * k, 0.40 * pale); col *= 1.0 - 0.38 * streak * (1.0 - 0.5 * pale);
      col = mix(col, vec3(0.105, 0.115, 0.055) * k, 0.38 * smoothstep(0.05, 0.40, patchy) * (1.0 - wet)); col *= mix(vec3(1.0), vec3(0.36, 0.36, 0.33), wet); col = mix(col, vec3(0.022, 0.032, 0.010) * (0.5 + 0.9 * k), 0.90 * algae); rough = mix(rough, mix(0.85, 0.28, wet), stone); albedo = mix(albedo, col, stone);
    }
    if (bed > 0.01) {        // stones and sand by the shore, pale lake marl further out, mud in the depth
      float deep = -still; vec3 col = photo;        // sand, marl and weed as the photo shows them, put together by tools/ground_photo.py
#ifndef LAND_MIRROR
      if (dist < 160.0) {
        vec4 a = detail(w, ${LAYER.pebbles}.0, 4.0, dx, dy), r = detail(w * 0.21875, ${LAYER.rock}.0, 8.0, dx * 0.21875, dy * 0.21875); float stones = smoothstep(4.0, 0.6, deep + 2.0 * (r.r - 0.5)); vec2 s = slope(a) * stones; float rip = w.x * 0.8 + w.y * 0.6 + 0.9 * (r.g - 0.5) * 4.0 + 0.6 * r.b;     // ripples left by the waves, 0.12 m apart
        float ripple = (1.0 - stones) * smoothstep(5.0, 1.0, deep) * smoothstep(0.05, 0.02, length(dx) + length(dy)); s += vec2(0.8, 0.6) * (0.28 * ripple * cos(rip * 52.0)); col *= mix(1.0, 2.0 * a.r, stones) * (0.75 + 0.5 * r.r); ao *= mix(1.0, a.a, stones);  N = normalize(N - vec3(s.x, 0, s.y) * 0.8 * bed);
      }
#endif
      albedo = mix(albedo, col, bed);
    }
    if (wood > 0.01) {        // planks across the jetty, grey from the weather, 0.14 m wide with gaps; round posts darker towards the water
      vec3 col = vec3(0.215, 0.190, 0.155);
#ifndef LAND_MIRROR
      vec2 A = vec2(cos(vAxis), sin(vAxis)); vec2 own = vUv * vSize; float u = dot(own, A), v = dot(own, vec2(-A.y, A.x)), fw = fwidth(u) + 1e-5, i = floor(u / 0.14), e = abs(fract(u / 0.14) - 0.5) * 0.14; vec4 g = detail(abs(N.y) > 0.5 ? vec2(u * 6.0, v * 0.6 + i * 0.37) : vec2(w.x + w.y, vPos.y * 0.4) * vec2(5.0, 1.0), ${LAYER.rock}.0, 8.0, dx * 2.0, dy * 2.0);
      float gap = abs(N.y) > 0.5 ? smoothstep(0.0655 - fw, 0.0655 + fw, e) * clamp(0.02 / fw, 0.0, 1.0) : 0.0; col *= (0.62 + 0.76 * g.r) * (0.86 + 0.28 * fract(sin(i * 12.9898) * 43758.5453)); col *= 1.0 - 0.85 * gap; ao *= 1.0 - 0.5 * gap;
#endif
      float wet = smoothstep(0.30, 0.05, still); col = mix(col, vec3(0.045, 0.048, 0.028), 0.85 * wet); rough = mix(0.8, 0.35, wet); albedo = mix(albedo, col, wood);
    }
    if (cliff > 0.01 && canopy < 0.5) {      // steep earth and rock: seen from the side instead of a stretched photo
      vec3 a = abs(N); vec2 q = a.x > a.z ? vec2(w.y, vPos.y) : vec2(w.x, vPos.y), qx = a.x > a.z ? vec2(dx.y, dFdx(vPos.y)) : vec2(dx.x, dFdx(vPos.y)), qy = a.x > a.z ? vec2(dy.y, dFdy(vPos.y)) : vec2(dy.x, dFdy(vPos.y)); vec4 t = detail(q, ${LAYER.rock}.0, 8.0, qx, qy); albedo = mix(albedo, albedo * 2.0 * t.r, cliff); ao *= mix(1.0, t.a, cliff); vec2 s = slope(t) * 0.6 * cliff; N = normalize(N - (a.x > a.z ? vec3(0, s.y, s.x) : vec3(s.x, s.y, 0)));
    }
  }
  if (vC.w > 1.5) { albedo = vec3(0.115, 0.125, 0.120); rough = 0.55; }
  float flat_ = step(vC.w, 1.5) * (1.0 - stone) * (1.0 - bed) * (1.0 - canopy) * (1.0 - wood) * (1.0 - cliff);
  if (fine * flat_ > 0.01) {
    float k = fine * flat_, soil = max(0.0, 1.0 - green - grey); vec2 s = vec2(0); float m = 1.0, o = 1.0, g2 = detail(w * 0.21875, ${LAYER.rock}.0, 8.0, dx * 0.21875, dy * 0.21875).r, beach = grey * smoothstep(1.5, 0.7, alt) * (1.0 - vB.x); vec4 t; soil += beach; grey -= beach;        // pale and low by the water is gravel, not asphalt; g2: patches a few metres wide
    if (green > 0.05) { t = detail(w, ${LAYER.grass}.0, 2.0, dx, dy); m += green * ((2.0 * t.r) * (0.80 + 0.40 * g2) - 1.0); s += green * 0.55 * slope(t); o -= green * (1.0 - t.a) * 0.6; albedo = mix(albedo, albedo * mix(vec3(1.18, 1.03, 0.62), vec3(0.90, 1.0, 1.02), smoothstep(0.42, 0.58, g2)), 0.6 * green * k); }
    if (soil > 0.05) { t = detail(w, ${LAYER.gravel}.0, 2.0, dx, dy); vec4 big = detail(w * 0.3125, ${LAYER.gravel}.0, 2.0, dx * 0.3125, dy * 0.3125); m += soil * (mix(2.0 * t.r, 2.0 * big.r, 0.45) * max(0.45, 1.0 + 1.9 * (g2 - 0.5)) - 1.0); s += soil * 0.35 * slope(big); s += soil * 0.7 * slope(t); o -= soil * (1.0 - t.a) * 0.7; }
    if (grey > 0.05) { t = detail(w, ${LAYER.asphalt}.0, 2.0, dx, dy); m += grey * (2.0 * t.r * (1.0 + 0.5 * (g2 - 0.5)) - 1.0); s += grey * 0.7 * slope(t); }
    albedo *= mix(1.0, m, k); ao *= mix(1.0, o, k); N = normalize(N - vec3(s.x, 0, s.y) * k);
  }
  if (shoreline > 0.01) { float wet = shoreline * smoothstep(0.20, 0.05, alt); albedo = mix(albedo, mix(albedo, vec3(0.235, 0.215, 0.165), 0.65), shoreline * step(alt, 1.4)); albedo *= 1.0 - 0.5 * wet; rough = min(rough, mix(1.0, 0.42, wet)); }
  // Skirts close the cracks between tiles: upright faces that carry the normals of the ground. They hang below it and would lie in its shadow, a dark line; so they are lit as if they were on top.
  vec3 gn = cross(dFdx(vPos), dFdy(vPos)); float skirt = step(abs(gn.y), 0.2 * length(gn)) * step(0.55, vN.y);
  outColor = vec4(landHaze(landLight(clamp(albedo, 0.0, 0.9), N, vPos + vec3(0.0, 2.0 * skirt, 0.0), ao, rough, V), vPos), 1.0);
}`;

const DEPTH_FS = HEAD + 'layout(location = 0) out vec4 o; void main() { o = vec4(1.0); }';
const DEPTH_VS = vertexGlsl => HEAD + vertexGlsl + /* glsl */`
in vec4 aPlace; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; uniform mat3 normalMatrix;
void main() { vec3 t = normalMatrix[0]; gl_Position = projectionMatrix * viewMatrix * vec4(landCurve((modelMatrix * vec4(aPlace.x * t.x, t.y + aPlace.y * t.z, aPlace.z * t.x, 1.0)).xyz), 1.0); }`;

export function makeGround(shared) {
  const { quality, uniforms, glsl, vertexGlsl, renderer } = shared, detail = new Detail(renderer, quality), own = { uLandDetail: { value: detail.texture }, uPhotoGain: { value: new THREE.Vector3(...PHOTO_GAIN) }, uReach: { value: new THREE.Vector2(...REACH[quality]) } };
  const material = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, name: 'land ground', vertexShader: GROUND_VS(vertexGlsl), fragmentShader: GROUND_FS(glsl, quality), uniforms: { ...uniforms, ...own }, side: THREE.DoubleSide });
  const depthMaterial = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, name: 'land ground depth', vertexShader: DEPTH_VS(vertexGlsl), fragmentShader: DEPTH_FS, uniforms, side: THREE.DoubleSide });
  return { material, depthMaterial, detail, own, dispose() { material.dispose(); depthMaterial.dispose(); detail.dispose(); } };
}
