// The sky as one object: clear air, cumulus panorama, high cloud sheet, reflection map, lights and PMREM environment.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';
import { Atmosphere, AIR_GLSL, VIEW_GLSL, SUN_IRRADIANCE, SUN_RADIUS, sunTransmittance, seaLevelExtinction, mieFromHaze } from './atmosphere.js';
import { Noise } from './noise.js';
import { Clouds, CLOUD_GLSL, WEATHER_TILE, SHADE_FLOOR } from './clouds.js';

const DEG = Math.PI / 180, SHEET_TILE = 65536;   // metres covered by the cirrus texture
const LOD_BASE = 0.7 * 2 * Math.PI / 2048, LOD_SPAN = 8, LEVELS = 6;    // lobe half-width (rad, one sigma) at lod 0, octaves from there to lod 1, mips used for them
// (fewer mips than octaves: a map of a few texels could not hold a sky any more)
const f = x => { const s = String(+x.toPrecision(8)); return /[.e]/.test(s) ? s : s + '.0'; };

// ---- What the other modules paste into their shaders ------------------------------------------------------------------------
// The map looks up at the sky: zenith in the middle, horizon on the rim of the circle, half of its radius for the lowest 20 degrees. This needs no arc functions and has no seam.
const MAP_K = 0.8, HAZE_Y = 0.0032;     // HAZE_Y: sine of the elevation (0.18 deg) where the air above the sea takes its colour from
const MAP_UV = /* glsl */`vec2 skyUv(vec3 d) { return d.xz * (0.5 / (1.0 + ${f(MAP_K)} * sqrt(abs(d.y)))) + 0.5; }`;
const SKY_BASE = /* glsl */`
uniform sampler2D uSkyMap;   // the sky without the sun disc, mips blurred on the sphere; use the functions below
uniform float uSkyTop;       // mip level at lod 0 (0, or -1, -2 for the smaller maps of medium and low)
uniform vec3 uSkyBeta;       // extinction of the air at sea level, 1/m
${MAP_UV}
// Radiance without the sun disc. dir must be unit length. The lobe's one-sigma half-width is ${f(LOD_BASE)} * 2^(${LOD_SPAN} lod) radians.
// Below the horizon it mirrors: such a reflected ray meets another wave, which itself reflects sky from about that elevation.
vec3 skyRadiance(vec3 dir, float lod) { return textureLod(uSkyMap, skyUv(dir), max(lod * ${f(LEVELS)} + uSkyTop, 0.0)).rgb; }
// lod for a reflection lobe whose directions scatter by sigma radians (twice the rms slope of the facets).
float skyLod(float sigma) { return clamp(log2(max(sigma, 1e-4) * ${f(1 / LOD_BASE)}) * ${f(1 / LOD_SPAN)}, 0.0, 1.0); }
// Air in front of a point at sea level. The light it adds tends to the sky just above the horizon in the same direction, so the sea ends in it without a line.
vec3 skyHaze(vec3 color, vec3 viewDir, float dist) {
  vec3 t = exp(-uSkyBeta * dist); vec2 uv = viewDir.xz * (inversesqrt(max(dot(viewDir.xz, viewDir.xz), 1e-8)) * ${f(0.5 * Math.sqrt(1 - HAZE_Y ** 2) / (1 + MAP_K * Math.sqrt(HAZE_Y)))}) + 0.5;
  return color * t + textureLod(uSkyMap, uv, max(1.5 + uSkyTop, 0.0)).rgb * (1.0 - t);
}
`;
const SKY_SUN = /* glsl */`
uniform sampler2D uSkyShade;   // sun left under the clouds, one tile of the cloud field: r before, g after the running cross-fade
uniform vec4 uSkyShadeAt;      // origin of render space in that tile (tiles), share of g, 1 / the share that uSunColor already contains
uniform vec2 uSkyViewer;       // render space
// Cloud shadows on the sea, p in render space (m): multiply sky.sunColor by it. 1 = the same sun as on the boat, towards 0 under a cloud, and above 1 where the sun shines while the boat itself
// lies in a shadow (sunColor * skySun never exceeds the open sun). blur: size of the patch of sea in the pixel (m), so that far shadows melt instead of flickering.
float skySun(vec2 p, float blur) {
  vec2 e = p - uSkyViewer, s = textureLod(uSkyShade, p * ${f(1 / WEATHER_TILE)} + uSkyShadeAt.xy, max(log2(max(blur, 1.0) * ${f(1 / WEATHER_TILE)} * float(textureSize(uSkyShade, 0).x)), 0.0)).rg;
  return mix(mix(s.r, s.g, uSkyShadeAt.z) * uSkyShadeAt.w, 1.0, exp(-dot(e, e) * 4e-5));     // around the boat its own measured light holds
}
float skySun(vec2 p) { vec2 e = p - uSkyViewer; return skySun(p, dot(e, e) * 4e-5); }
`;
const SKY_NO_SUN = /* glsl */`
float skySun(vec2 p, float blur) { return 1.0; }
float skySun(vec2 p) { return 1.0; }
`;
// SKY_GLSL is the version for medium and high; on low there are no cloud shadows and no second sampler.
export const skyGLSL = quality => SKY_BASE + (quality === 'low' ? SKY_NO_SUN : SKY_SUN);
export const SKY_GLSL = skyGLSL('high');

// ---- Sky per direction ------------------------------------------------------------------------------------------------------
const SCENE_GLSL = AIR_GLSL + VIEW_GLSL + CLOUD_GLSL + /* glsl */`
uniform sampler2D uSheet, uAmbient; uniform vec4 uHigh; uniform vec4 uSheetMap;   // uHigh: optical depth, fibres 0..1, height (m), -; uSheetMap: cos, sin, offset
// Ice cloud as a thin sheet: single scattering with half of the forward peak left in the beam, plus a two-stream term for thick veils.
float phaseIce(float c) { return 0.07 * hg(c, 0.95) + 0.70 * hg(c, 0.62) + 0.23 * 0.0795775; }
float sheetTau(vec3 d, float pix, out float mu) {
  float t = shellAt(d.y, uHigh.z); vec2 p = d.xz * t; p = vec2(p.x * uSheetMap.x + p.y * uSheetMap.y, -p.x * uSheetMap.y + p.y * uSheetMap.x) / ${f(SHEET_TILE)};
  float k = ${f(6371e3)} / (${f(6371e3)} + uHigh.z), ch = k * k * (1.0 - d.y * d.y); mu = sqrt(max(1.0 - ch, 1e-4));
  float lod = log2(max(t * pix / sqrt(mu) * float(textureSize(uSheet, 0).x) / ${f(SHEET_TILE)}, 1.0));
  vec4 a = textureLod(uSheet, p + uSheetMap.zw, lod), b = textureLod(uSheet, (p + uSheetMap.zw) * 5.0 + 0.37, lod + 2.3);
  float patchy = smoothstep(0.40, 0.66, a.a), fib = a.r * (0.45 + 1.1 * b.r) + 0.10 * b.g * patchy;
  float cirrus = patchy * (fib * 1.7 + 0.22 * smoothstep(0.35, 0.75, a.g)), veil = 0.55 + 0.9 * smoothstep(0.25, 0.75, a.g) * (0.75 + 0.5 * b.g) - 0.25 * (a.a - 0.5) + 0.12 * (b.b - 0.5);
  return uHigh.x * mix(veil, cirrus, uHigh.y);
}
// Towards the sun the largest salt grains and droplets add a narrow, very bright aureole, or the disc would stand on the sky like a coin.
float phaseSky(float c) { return 0.95 * phaseM(c) + 0.035 * hg(c, 0.975) + 0.015 * hg(c, 0.993); }
// Everything but the sun disc; through = share of the disc that shines through all clouds.
vec3 skyScene(vec3 d, float pix, out float through) {
  float c = dot(d, uSunDir); vec2 uv = viewUv(d); vec3 mie = textureLod(uViewMie, uv, 0.0).rgb * phaseSky(c), L = max(textureLod(uViewSky, uv, 0.0).rgb + mie, vec3(0)); through = 1.0;
  if (uHigh.x > 0.001) {
    float mu, tau = sheetTau(d, pix, mu), t = shellAt(d.y, uHigh.z), mus = uSunDir.y + dot(d.xz, uSunDir.xz) * t / ${f(6371e3)}, m0 = max(mus, 0.06);
    float ts = tau * 0.55, a = 1.0 - exp(-ts / mu), a0 = 1.0 - exp(-ts / m0); vec4 E = sunTrans(RG + uHigh.z * 1e-3, mus);
    vec4 S = E * (phaseIce(c) * a * exp(-0.5 * ts / m0) + a * a0 * max(mus, 0.015) / PI / (1.0 + 0.34 * ts)) + texelFetch(uAmbient, ivec2(2, 0), 0) * (0.75 * a);
    vec3 near = max(textureLod(uViewNear, uv, 0.0).rgb + mie, vec3(0));
    L = near + textureLod(uViewTrans, uv, 0.0).rgb * toRgb(S) + (1.0 - a) * max(L - near, vec3(0)); through = exp(-tau * 0.8 / mu);
  }
  vec4 q = cumulus(d); through *= q.a; return L * ${f(SUN_IRRADIANCE)} * q.a + q.rgb;
}`;

const BACK_VS = /* glsl */`
precision highp float; in vec3 position; uniform mat4 projectionMatrix, viewMatrix; out vec3 vDir;
void main() {
  // Only the terms of the projection that oblique (mirror) near planes leave alone.
  vec3 v = vec3((position.xy + vec2(projectionMatrix[2][0], projectionMatrix[2][1])) / vec2(projectionMatrix[0][0], projectionMatrix[1][1]), -1.0);
  vDir = transpose(mat3(viewMatrix)) * v; gl_Position = vec4(position.xy, 0.0, 1.0);
}`;
const BACK_FS = /* glsl */`precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;
in vec3 vDir; out vec4 o; uniform vec3 uDisc; uniform float uOpacity, uDiscShare; ` + SCENE_GLSL + SKY_BASE + /* glsl */`
void main() {
  vec3 d = normalize(vDir); float pix = length(fwidth(d)) * 0.7071;
  if (d.y < -0.004) { o = vec4(skyRadiance(vec3(d.x, 0.004, d.z), 0.2), uOpacity); return; }     // the sea covers this; horizon colour in case it does not
  d = normalize(vec3(d.x, max(d.y, 0.0), d.z)); float through; vec3 L = skyScene(d, pix, through);
  float ang = 2.0 * asin(min(1.0, 0.5 * distance(d, uSunDir))), x = ang / ${f(SUN_RADIUS)}, edge = pix / ${f(SUN_RADIUS)};
  if (x < 1.0 + edge && vDir.y > 0.0) {   // limb darkening after Hestroffer & Magnan 1998: I = mu^alpha, stronger in the blue
    float mu = sqrt(max(1e-4, 1.0 - min(x * x, 1.0))); L += uDisc * uDiscShare * pow(vec3(mu), vec3(0.42, 0.50, 0.65)) * (through * smoothstep(1.0 + edge, 1.0 - edge, x));
  }
  o = vec4(min(L, vec3(60000)), uOpacity);
}`;

const MAP_DIR = /* glsl */`
#ifndef PI
#define PI 3.14159265359
#endif
vec3 mapDir(vec2 uv) {      // inverse of skyUv by Newton's method for sqrt(sin elevation); beyond the rim the horizon goes on
  vec2 p = uv * 2.0 - 1.0; float r = length(p), s = 0.5; if (r >= 1.0) return vec3(p.x / r, 0.0, p.y / r);
  for (int i = 0; i < 7; i++) { float w = sqrt(1.0 - s * s * s * s); s = clamp(s + (w - r * (1.0 + ${f(MAP_K)} * s)) / (2.0 * s * s * s / w + ${f(MAP_K)} * r), 0.0, 0.99995); }
  float k = 1.0 + ${f(MAP_K)} * s, c = min(r * k, 1.0); return vec3(p.x * k, sqrt(1.0 - c * c), p.y * k);
}
`;
const MAP_FS = '#define COARSE\n' + SCENE_GLSL + MAP_DIR + /* glsl */`
uniform vec2 uSize; out vec4 o;
void main() {
  vec3 L = vec3(0); float t; if (length(gl_FragCoord.xy / uSize - 0.5) > 0.5 + 3.0 / uSize.x) { o = vec4(0, 0, 0, 1); return; }
  for (int i = 0; i < 4; i++) L += skyScene(mapDir((gl_FragCoord.xy + vec2(i & 1, i >> 1) * 0.5 - 0.25) / uSize), 3.6 / uSize.x, t);   // four samples per texel: the clouds are sharper than this map
  o = vec4(L * 0.25, 1);
}`;
// Gaussian blur on the sphere, from one mip to the next. Working with directions keeps lobes round at the horizon and at the zenith.
const BLUR_FS = MAP_DIR + MAP_UV + /* glsl */`
uniform sampler2D uFrom; uniform vec2 uSize; uniform float uSigma; out vec4 o;
void main() {
  vec3 d = mapDir(gl_FragCoord.xy / uSize), a = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), b = cross(a, d);
  vec4 s = vec4(0); float w = 0.0; if (length(gl_FragCoord.xy / uSize - 0.5) > 0.5 + 2.0 / uSize.x) { o = vec4(0, 0, 0, 1); return; }
  for (int i = 0; i < 40; i++) {      // equal shares of the bell curve on a golden-angle spiral
    float r = min(uSigma * sqrt(-2.0 * log((float(i) + 0.5) / 40.0)), 1.4), p = 2.399963 * float(i), k = sin(r) / r;
    s += k * textureLod(uFrom, skyUv(cos(r) * d + sin(r) * (cos(p) * a + sin(p) * b)), 0.0); w += k;
  }
  o = s / w;
}`;
const COPY_FS = /* glsl */`uniform sampler2D uFrom, uTo; uniform float uShare; out vec4 o; void main() { ivec2 p = ivec2(gl_FragCoord.xy); o = texelFetch(uFrom, p, 0); if (uShare > 0.0) o = mix(o, texelFetch(uTo, p, 0), uShare); }`;
// Read back by the CPU: x = 0 sky irradiance on level ground, x = 1 how much sun the cumulus and the high sheet let through.
const PROBE_FS = SCENE_GLSL + SKY_BASE + /* glsl */`
uniform sampler2D uFrom; out vec4 o;   // uFrom: the sky's own map, blurred by a few degrees
void main() {
  if (gl_FragCoord.x < 1.0) { vec3 E = vec3(0); for (int i = 0; i < 256; i++) { float s = sqrt((float(i) + 0.5) / 256.0), p = 2.399963 * float(i); E += textureLod(uFrom, skyUv(vec3(s * cos(p), sqrt(1.0 - s * s), s * sin(p))), 0.0).rgb; } o = vec4(E * PI / 256.0, 1); return; }
  vec3 u = normalize(vec3(uSunDir.x, max(uSunDir.y, 0.004), uSunDir.z)), a = normalize(cross(u, vec3(0.3, 0.9, 0.2))), b = cross(a, u); float c = 0.0, h = 0.0, mu;
  for (int i = 0; i < 24; i++) { float r = 0.012 * sqrt((float(i) + 0.5) / 24.0), p = 2.399963 * float(i); vec3 d = normalize(u + (a * cos(p) + b * sin(p)) * r); d.y = max(d.y, 0.0); c += cumulus(d).a; h += uHigh.x > 0.001 ? exp(-0.55 * sheetTau(d, 0.003, mu) / mu) : 1.0; }
  o = vec4(c / 24.0, h / 24.0, 0, 1);
}`;
// Small picture for three's PMREM: sky above, below it a sea that reflects the sky by Fresnel and glows a little by itself.
const ENV_FS = SKY_BASE + /* glsl */`
uniform vec2 uSize; uniform vec3 uSeaGlow; out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize; float az = (uv.x - 0.5) * 6.2831853, el = (uv.y - 0.5) * 3.14159265; vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  vec3 L = skyRadiance(d, 0.42);
  if (d.y < 0.0) { float F = 0.02 + 0.98 * pow(1.0 - min(1.0, -d.y + 0.10), 5.0); L = mix(L * F + uSeaGlow * (1.0 - F), L, smoothstep(-0.02, 0.0, d.y)); }
  o = vec4(L, 1);
}`;

// ---- Weather ----------------------------------------------------------------------------------------------------------------
// base, cap: heights in m; ice: optical depth of the high sheet per unit of cirrus; fibres 1 = cirrus, 0 = closed veil.
const TYPES = {
  clear:    { cumulus: 0,    base: 800, cap: 900,  tall: 1.0,  grow: 1.0,  extinction: 1.0, billow: 1.0,  ice: 0.0, fibres: 1, high: 8500 },
  cumulus:  { cumulus: 1,    base: 780, cap: 1500, tall: 1.0,  grow: 1.0,  extinction: 1.0, billow: 1.0,  ice: 0.0, fibres: 1, high: 8500 },
  broken:   { cumulus: 1,    base: 900, cap: 850,  tall: 0.75, grow: 1.12, extinction: 0.9, billow: 1.0,  ice: 0.0, fibres: 1, high: 8500 },
  overcast: { cumulus: 0.06, base: 1000, cap: 420, tall: 0.6,  grow: 0.9,  extinction: 0.6, billow: 1.0,  ice: 3.2, fibres: 0, high: 5600 },
};
// Angles in radians; sunAzimuth is a heading (0 = -z, clockwise). cirrus: 0..1, optional.
export const SKIES = {
  morning:  { sunElevation: 14 * DEG,  sunAzimuth: 70 * DEG,  haze: 0.42, cloudCover: 0.12, cloudType: 'cumulus',  cirrus: 0.10 },
  noon:     { sunElevation: 55 * DEG,  sunAzimuth: 160 * DEG, haze: 0.14, cloudCover: 0.16, cloudType: 'cumulus',  cirrus: 0.0 },
  golden:   { sunElevation: 7 * DEG,   sunAzimuth: 265 * DEG, haze: 0.20, cloudCover: 0.18, cloudType: 'cumulus',  cirrus: 0.5 },
  dusk:     { sunElevation: 1.5 * DEG, sunAzimuth: 285 * DEG, haze: 0.30, cloudCover: 0.14, cloudType: 'cumulus',  cirrus: 0.6 },
  overcast: { sunElevation: 38 * DEG,  sunAzimuth: 200 * DEG, haze: 0.45, cloudCover: 0.90, cloudType: 'overcast', cirrus: 0.0 },
};
const KEYS = ['elevation', 'haze', 'cover', 'base', 'cap', 'tall', 'grow', 'extinction', 'billow', 'tau', 'fibres', 'high'];

const MAP_SIZE = { low: 256, medium: 512, high: 1024 }, FULL_MAP = 1024;
// How the renewal of the sky is spread. slots: one letter per frame, repeated: c = a piece of the cloud panorama, m = a piece of the reflection map, the environment or the light probe, . = nothing.
// No frame ever gets more than one piece, so a slow machine renews its sky more slowly instead of doing more per frame. strips: pieces of the map's first level; rest: pause between two
// panoramas (s), which wind and boat shift correctly in the meantime; prepare: time to draw a new sky unseen before a dissolve (s); probe: time between two measurements of the light (s).
const PACE = {
  low:    { slots: 'c.m.', strips: 2, rest: 6, prepare: 0.9, probe: 0.5 },
  medium: { slots: 'cm',   strips: 4, rest: 4, prepare: 1.1, probe: 0.3 },
  high:   { slots: 'cccm', strips: 8, rest: 0, prepare: 1.1, probe: 0.25 },
};
const FADE_SECONDS = 2.0, ENV_SECONDS = 6;
// A quick change would swing the sun across the sky while the clouds still wear their old light. Below this many seconds the new sky is
// therefore prepared unseen and dissolved in as a whole; slower changes really move the sun.
const DISSOLVE_BELOW = 20, START_OFF_SUN = -0.6;     // START_OFF_SUN: heading of the boat at the start, relative to the sun (rad)
const smooth = x => x * x * (3 - 2 * x), half = THREE.DataUtils.fromHalfFloat, clamp01 = x => Math.min(1, Math.max(0, x)), wrap1 = v => v - Math.floor(v);

// Hands all shader programs to the driver at once. It then compiles them side by side while other work goes on, instead of one after the other when each is first used.
function warm(renderer, materials) {
  const scene = new THREE.Scene(), g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  for (const m of materials) scene.add(new THREE.Mesh(g, m)); renderer.compile(scene, new THREE.Camera());
}

// Reads a small half-float target back, at once or without waiting for the GPU.
class Readback {
  constructor(renderer, w, h) { this.renderer = renderer; this.w = w; this.h = h; this.raw = new Uint16Array(w * h * 4); this.sync = null; this.buffer = null; }
  now(rt) { this.renderer.readRenderTargetPixels(rt, 0, 0, this.w, this.h, this.raw); return this.raw; }
  ask(rt) {
    this.drop(); const r = this.renderer, gl = r.getContext(), old = r.getRenderTarget(), face = r.getActiveCubeFace(), level = r.getActiveMipmapLevel();
    if (!this.buffer) { this.buffer = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.raw.byteLength, gl.STREAM_READ); }
    r.setRenderTarget(rt); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer); gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.HALF_FLOAT, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    r.setRenderTarget(old, face, level); this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
  }
  get busy() { return this.sync !== null; }
  poll() {      // the numbers once they are there, else null
    const gl = this.renderer.getContext(); if (!this.sync || gl.clientWaitSync(this.sync, 0, 0) === gl.TIMEOUT_EXPIRED) return null;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.raw); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); this.drop(); return this.raw;
  }
  drop() { if (this.sync) this.renderer.getContext().deleteSync(this.sync); this.sync = null; }
  dispose() { this.drop(); if (this.buffer) this.renderer.getContext().deleteBuffer(this.buffer); this.buffer = null; }
}

// One complete sky: its air, its shaders and what the CPU knows about its light. There are two, the second only for dissolves.
class Side {
  constructor(renderer, shared, own, size, levels, lin, quality) {
    this.air = new Atmosphere(renderer); this.look = {}; this.azimuth = 0; this.beam = null;     // beam: sunlight left under the high sheet as measured, null = not yet known
    this.sunDir = new THREE.Vector3(0, 1, 0); this.sunT = [1, 1, 1]; this.beta = [0, 0, 0]; this.through = [1, 1]; this.want = [1, 1]; this.irr = [0, 0, 0]; this.sky = [0, 0, 0];
    const u = this.scene = { ...this.air.uniforms, ...shared, uPanoMix: { value: 0 }, uHigh: { value: new THREE.Vector4(0, 1, 8500, 0) } };
    this.mapPass = new Pass(MAP_FS, { ...u, uSize: { value: new THREE.Vector2(size, size) } }); this.probePass = new Pass(PROBE_FS, { ...u, ...own, uFrom: { value: null } });
    this.chain = []; for (let i = 0; i < levels; i++) this.chain.push(target(size >> i, size >> i, lin));
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: BACK_VS, fragmentShader: (quality === 'low' ? '#define COARSE\n' : '') + BACK_FS, uniforms: { ...u, ...own, uDisc: { value: new THREE.Vector3() }, uOpacity: { value: 1 }, uDiscShare: { value: 1 } }, depthTest: false, depthWrite: false,
      blending: THREE.NoBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
  }
  // Sun position and everything the CPU derives from it; the air tables follow with air.render().
  light() {
    const n = this.look, az = this.azimuth, a = this.air.uniforms, mu = Math.sin(n.elevation), ce = Math.cos(n.elevation);
    this.sunDir.set(ce * Math.sin(az), mu, -ce * Math.cos(az)); a.uSunDir.value.copy(this.sunDir); a.uSunFlat.value.set(Math.sin(az), -Math.cos(az)); a.uSunMu.value = mu;
    const mie = mieFromHaze(n.haze); a.uMie.value = Math.fround(mie); a.uHighKm.value = n.high / 1000; this.scene.uHigh.value.set(n.tau, n.fibres, n.high, 0);
    // Air under clouds gets less direct sun and more diffuse light, or the horizon would glow under an overcast.
    const veil = n.tau * (0.55 + 0.35 * (1 - n.fibres)), ts = veil * 0.55, m0 = Math.max(mu, 0.06), beam = Math.exp(-ts / m0), sheetAll = 1 / (1 + 0.34 * ts), c = Math.min(1, n.cover * 1.1);
    const direct = beam * (1 - 0.85 * c), all = sheetAll * (1 - 0.1 * c - 0.3 * c * c), k = Math.min(1, n.tau * 0.8) * (1 - n.fibres * 0.8);
    a.uShade.value.set((n.base + 300) / 1000 * (1 - k) + n.high / 1000 * k, direct, Math.max(0, all - direct));
    const seen = this.beam ?? beam; a.uVeil.value.set(seen, Math.max(0, sheetAll - seen), n.high / 1000);      // the cumulus get the same sun through the streaks of cirrus as the boat does
    sunTransmittance(mu, mie, this.sunT); seaLevelExtinction(mie, this.beta);
    // True disc radiance is near 3e5, beyond half floats; it is capped with its colour kept.
    const omega = 2 * Math.PI * (1 - Math.cos(SUN_RADIUS)) * 0.8, L = this.sunT.map(t => SUN_IRRADIANCE * t / omega), top = Math.max(...L, 1e-9); this.material.uniforms.uDisc.value.fromArray(L).multiplyScalar(Math.min(1, 50000 / top));
  }
  // How strongly cloud shadows may show on the sea: not under a closed veil and not when the sun touches the horizon, where every ray passes many clouds.
  get depth() { return smooth(clamp01((this.through[1] - 0.25) / 0.35)) * smooth(clamp01((this.sunDir.y - 0.02) / 0.06)); }
  // Follows the probe gently: a cloud dims the sun within seconds, never at once. dt 0 jumps.
  settle(dt) {
    const k = dt > 0 ? 1 - Math.exp(-dt / 0.9) : 1; for (let i = 0; i < 2; i++) this.through[i] += (this.want[i] - this.through[i]) * k;
    for (let i = 0; i < 3; i++) this.sky[i] += (this.irr[i] - this.sky[i]) * k;
  }
  dispose() { this.air.dispose(); for (const t of this.chain) t.dispose(); for (const p of [this.mapPass, this.probePass, this.material]) p.dispose(); }
}

export class Sky {
  // The constructor only sets things up and starts the shader compiler; everything is drawn in the first update. Building the sky early gives the compiler time while other modules load.
  constructor(renderer, { quality = 'high' } = {}) {
    this.renderer = renderer; this.quality = quality; this.pace = PACE[quality];
    this.sunDir = new THREE.Vector3(0, 1, 0); this.sunColor = new THREE.Color(0, 0, 0); this.skyIrradiance = new THREE.Color(0, 0, 0); this.environment = null;
    this.sunShare = 1; this.glitterColor = new THREE.Color(0, 0, 0);     // plain uncovered share of the disc, and the sun weighed with it: for its mirror image. sunColor holds the root of the share, see #probeUse
    this.noise = new Noise(quality); this.clouds = new Clouds(renderer, quality, this.noise);
    const w = MAP_SIZE[quality], top = Math.log2(FULL_MAP / w); this.levels = LEVELS - top + 1; this.top = top;
    const lin = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.map = target(w, w, { ...lin, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true }); renderer.initRenderTarget(this.map); this.map.texture.generateMipmaps = false;
    this.uniforms = { uSkyMap: { value: this.map.texture }, uSkyTop: { value: -top }, uSkyBeta: { value: new THREE.Vector3() } };
    if (this.clouds.shade) Object.assign(this.uniforms, { uSkyShade: { value: this.clouds.shade[0].texture }, uSkyShadeAt: { value: new THREE.Vector4(0, 0, 1, 1) }, uSkyViewer: { value: new THREE.Vector2() } });

    this.sheetMap = new THREE.Vector4(1, 0, 0, 0);
    this.sides = [0, 1].map(() => new Side(renderer, { ...this.clouds.uniforms, uSheet: { value: this.noise.sheet.texture }, uSheetMap: { value: this.sheetMap } }, this.uniforms, w, this.levels, lin, quality)); this.cur = this.sides[0];
    this.blurPass = new Pass(BLUR_FS, { uFrom: { value: null }, uSize: { value: new THREE.Vector2() }, uSigma: { value: 0 } });
    this.copyPass = new Pass(COPY_FS, { uFrom: { value: null }, uTo: { value: null }, uShare: { value: 0 } });
    this.probe = target(2, 1); this.probeRead = new Readback(renderer, 2, 1); this.probeSide = null; this.seekRead = new Readback(renderer, this.clouds.seek.width, this.clouds.seek.height);
    this.envPass = new Pass(ENV_FS, { ...this.uniforms, uSize: { value: new THREE.Vector2(256, 128) }, uSeaGlow: { value: new THREE.Vector3() } });
    this.envMap = target(256, 128, { ...lin, wrapS: THREE.RepeatWrapping, mapping: THREE.EquirectangularReflectionMapping }); this.pmrem = new THREE.PMREMGenerator(renderer); this.envTarget = null;

    const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mesh = (side, order) => { const m = new THREE.Mesh(tri, side.material); m.frustumCulled = false; m.renderOrder = order; m.name = 'sky'; return m; };
    this.background = mesh(this.sides[0], -1000); this.incoming = mesh(this.sides[1], -999); this.incoming.visible = false; this.background.add(this.incoming);

    this.from = null; this.to = null; this.blend = 1; this.blendTime = 0; this.turn = null; this.queue = null;    // turn: a dissolve being prepared or shown
    this.viewer = [0, 0]; this.origin = [0, 0]; this.drift = [0, 0]; this.driftSpeed = [0, 0]; this.offset = [0, 0]; this.velocity = null; this.taken = [[0, 0], [0, 0]]; this.highDrift = 0; this.sheetAngle = null;
    this.shift = [0, 0]; this.shadeShift = [0, 0]; this.depths = [0, 0];     // shift: where in the endless cloud field this sky began, chosen so that the sun is free
    this.shear = new THREE.Vector2(); this.time = 0; this.front = 0; this.phase = 'begin'; this.fade = 0; this.strip = 0; this.marched = 0; this.rest = 0; this.cycle = 0; this.probeAge = 0; this.envAge = 0; this.envStep = 0; this.tick = 0; this.stale = false; this.settled = true; this.fresh = true;
    const s = this.sides[0]; warm(renderer, [...this.clouds.passes, ...this.noise.passes, ...s.air.passes, s.mapPass, s.probePass, this.blurPass, this.copyPass, this.envPass].map(p => p.material).concat(s.material)); this.pmrem.compileEquirectangularShader();
    this.set(SKIES.noon, 0);
  }

  // Any subset of {sunElevation, sunAzimuth, haze, cloudCover, cloudType, cirrus}; blendSeconds 0 redraws everything in the next update.
  set(p, blendSeconds = 0) {
    this.params = { ...this.params, ...p }; const q = this.params, t = TYPES[q.cloudType] || TYPES.cumulus, cirrus = q.cirrus ?? 0;
    const to = { elevation: q.sunElevation, haze: q.haze, cover: q.cloudCover * t.cumulus, tau: t.ice * q.cloudCover + cirrus * 0.55 };
    for (const k of ['base', 'cap', 'tall', 'grow', 'extinction', 'billow', 'fibres', 'high']) to[k] = t[k]; if (t.fibres === 0) to.fibres = 0.12 * cirrus;
    if (blendSeconds <= 0) { this.queue = this.turn = null; this.blend = 1; Object.assign(this.cur.look, to); this.cur.azimuth = q.sunAzimuth; this.fresh = true; return; }
    this.queue = { look: to, azimuth: q.sunAzimuth, seconds: blendSeconds };
  }
  #take() {
    const q = this.queue, c = this.cur; if (!q || this.fresh || this.turn?.phase === 'dissolve') return; this.queue = null;     // a running dissolve ends first
    if (q.seconds < DISSOLVE_BELOW) { this.blend = 1; this.turn = { ...q, phase: 'wait', left: q.seconds, shift: [0, 0] }; return; }
    let d = (q.azimuth - c.azimuth) % (2 * Math.PI); if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
    this.turn = null; this.from = { ...c.look, azimuth: c.azimuth }; this.to = { ...q.look, azimuth: c.azimuth + d }; this.blend = 0; this.blendTime = q.seconds;
  }
  // Where the camera is in the world (m), so that clouds pass overhead when the boat drives towards them.
  setViewer(x, z) { this.viewer[0] = x; this.viewer[1] = z; }
  // Origin of render space in the world (m, doubles): keeps the cloud shadows of skySun() in place when it moves.
  setOrigin(x, z) { this.origin[0] = x; this.origin[1] = z; }

  update(time, dt, wind) {
    this.time = time; this.tick++; const speed = wind?.speed ?? 6, dir = (wind?.dir ?? 0) + 12 * DEG;   // wind veers and strengthens above the friction layer
    const up = speed * 1.35 + 2, vx = up * Math.sin(dir), vz = -up * Math.cos(dir); this.drift[0] += vx * dt; this.drift[1] += vz * dt; this.highDrift += (up * 1.6 + 8) * dt; this.driftSpeed[0] = vx; this.driftSpeed[1] = vz;
    this.shear.set(vx * 0.02, vz * 0.02); if (this.sheetAngle === null) this.sheetAngle = Math.atan2(vz, vx) + 0.3;
    const ox = this.viewer[0] - this.drift[0], oz = this.viewer[1] - this.drift[1], v = this.velocity ??= [-vx, -vz];     // velocity: of the viewer through the cloud field, smoothed
    if (dt > 0 && !this.fresh) { const k = Math.min(1, dt * 2), a = (ox - this.offset[0]) / dt, b = (oz - this.offset[1]) / dt; if (Math.abs(a) < 80) v[0] += (a - v[0]) * k; if (Math.abs(b) < 80) v[1] += (b - v[1]) * k; }
    this.offset[0] = ox; this.offset[1] = oz;
    const ca = Math.cos(this.sheetAngle), sa = Math.sin(this.sheetAngle);
    this.sheetMap.set(ca, sa, wrap1((this.viewer[0] * ca + this.viewer[1] * sa - this.highDrift) / SHEET_TILE), wrap1((-this.viewer[0] * sa + this.viewer[1] * ca) / SHEET_TILE));

    this.#take(); const c = this.cur, blending = this.blend < 1;
    if (blending) {
      this.blend = Math.min(1, this.blend + dt / this.blendTime); const s = smooth(this.blend), a = this.from, b = this.to;
      for (const k of KEYS) c.look[k] = a[k] + (b[k] - a[k]) * s; c.azimuth = a.azimuth + (b.azimuth - a.azimuth) * s; c.light(); c.air.render(this.blend >= 1 ? -1 : this.tick % 3);     // the air tables may lag two frames behind a moving sun
    }
    this.probeAge += dt; this.envAge += dt * (blending || this.turn?.phase === 'dissolve' ? 8 : 1); this.#listen();
    if (this.fresh) this.#restart(); else if (this.turn) this.#turnOver(dt); else this.#advance(dt, blending);
    this.#moves(); this.#colours(dt);
  }

  // The cloud panorama is drawn for the middle of the time it will be on show, lead seconds ahead.
  #place(i, lead, shift) {
    const x = this.offset[0] + this.velocity[0] * lead, z = this.offset[1] + this.velocity[1] * lead; this.taken[i][0] = x; this.taken[i][1] = z; this.clouds.place(x + shift[0], z + shift[1]);
  }
  #moves() {
    const m = this.clouds.uniforms.uPanoMove.value, [a, b] = this.taken; m.set(this.offset[0] - a[0], this.offset[1] - a[1], this.offset[0] - b[0], this.offset[1] - b[1]);
  }
  // Course and speed to expect: straight on when the boat is moving, else the course it starts on.
  #forward(azimuth) {
    const x = this.velocity[0] + this.driftSpeed[0], z = this.velocity[1] + this.driftSpeed[1], v = Math.hypot(x, z); return v > 2.5 ? [x / v, z / v] : [Math.sin(azimuth + START_OFF_SUN), -Math.cos(azimuth + START_OFF_SUN)];
  }
  #seek(side) {      // asks the clouds where the sun is free and the high sheet how much light it lets through
    this.clouds.seekSun(side.air, this.offset[0], this.offset[1], this.#forward(side.azimuth), this.driftSpeed); side.probePass.uniforms.uFrom.value = side.chain[3 - this.top].texture; side.probePass.render(this.renderer, this.probe);
  }
  #found(side, shift, table, light) { const b = this.clouds.bestStart(table); shift[0] = b.x; shift[1] = b.z; this.sunFree = b.free; side.beam = half(light[5]); side.light(); }

  #restart() {
    const c = this.cur, k = this.clouds, r = this.renderer; this.fresh = false; this.#hide(); this.front = 0; this.noise.draw(r); c.beam = null; c.light(); c.air.render(0); k.begin(c.look, this.time, this.shear); k.drawWeather();
    this.#seek(c); this.probeRead.drop(); this.seekRead.drop(); const light = this.probeRead.now(this.probe); this.#found(c, this.shift, this.seekRead.now(k.seek), light);
    c.air.render(1); c.air.render(2); this.#place(0, 4, this.shift); k.drawAll(c.air, 0); c.scene.uPanoMix.value = 0; this.#moves();
    for (let s = 0; s < this.pace.strips + this.levels; s++) this.#mapPart(c, s, true); this.strip = 0; this.phase = 'begin'; this.stale = false;
    this.#probeDraw(c); this.probeRead.now(this.probe); this.#probeUse(c); c.settle(0); this.depths[0] = this.depths[1] = c.depth; this.#shade(this.shift, 1); this.#shade(this.shift, 1); this.#colours(0); this.#environment(); this.envAge = 0; this.probeAge = 0;
  }
  // Everyday work, one piece per frame: a new panorama, the fade to it, and round and round the reflection map.
  #advance(dt, blending) {
    const back = 1 - this.front, c = this.cur, k = this.clouds, rush = blending || this.stale; if (blending) this.stale = true;   // stale: the panorama on show was begun before the sky had settled
    let slot = this.pace.slots[this.tick % this.pace.slots.length]; if (this.phase === 'march') this.marched += dt;
    if (this.phase === 'begin') {
      if ((this.rest -= dt) > 0 && !rush) { if (slot === 'c' && this.pace.rest === 0) slot = 'm'; }
      else if (slot === 'c') { slot = ''; c.beam = c.through[1]; c.light(); c.air.render(2); this.cycle ||= k.jobs / 60 * this.pace.slots.length / (this.pace.slots.split('c').length - 1); k.begin(c.look, this.time + this.cycle, this.shear); this.marched = 0; this.phase = 'march'; this.settled = !blending; }
    } else if (this.phase === 'march') {
      if (slot === 'c' || rush) {
        if (slot === 'c') slot = ''; if (k.weatherDone && !k.placed) this.#place(back, 1.5 * this.cycle + FADE_SECONDS + 0.5 * this.pace.rest, this.shift);     // middle of its time on show
        if (k.run(c.air, back, rush ? 3 : 1)) { this.cycle = this.marched; this.phase = 'fade'; this.fade = 0; this.#shade(this.shift, 0); }
      }
    } else { if (slot === 'c') slot = this.quality === 'low' ? '' : 'm'; if (this.#fadeOn(dt * (rush ? 2 : 1)) && this.settled) this.stale = false; }
    if (slot === 'm') this.#sidework(c);
  }
  #fadeOn(dt) {
    const back = 1 - this.front; this.fade = Math.min(1, this.fade + dt / FADE_SECONDS); const s = smooth(this.fade); this.cur.scene.uPanoMix.value = back === 1 ? s : 1 - s; this.#shadeFade(s);
    if (this.fade < 1) return false; this.front = back; this.phase = 'begin'; this.rest = this.pace.rest; return true;
  }
  // Light probe, environment or reflection map, whichever is due. The map renews itself strip by strip, then level by level; between two rounds the sky moves by far less than one texel.
  #sidework(side) {
    if (this.probeAge > this.pace.probe && !this.probeRead.busy) { this.#probeDraw(side); this.probeRead.ask(this.probe); this.probeAge = 0; return; }
    if (this.envStep > 0 || (this.envAge > ENV_SECONDS && this.strip === 0)) { this.envAge = 0; this.#environmentStep(); return; }
    this.#round(side, true);
  }
  #round(side, show) { this.#mapPart(side, this.strip, show); this.strip = (this.strip + 1) % (this.pace.strips + this.levels); }

  // A quick change of sky, see DISSOLVE_BELOW.
  #turnOver(dt) {
    const t = this.turn, c = this.cur, n = this.#other(), k = this.clouds, back = 1 - this.front; if (t.phase !== 'dissolve') t.left -= dt;
    if (t.phase === 'wait') {       // the hidden panorama is needed: a running fade ends early, a half drawn one is thrown away
      if (this.phase === 'fade' && !this.#fadeOn(dt * 6)) return; this.phase = 'begin'; this.probeRead.drop();
      Object.assign(n.look, t.look); n.azimuth = t.azimuth; n.beam = null; n.light(); k.begin(n.look, this.time + t.seconds, this.shear); n.scene.uPanoMix.value = back; n.known = false; t.phase = 'air'; t.part = 0; return;
    }
    if (t.phase === 'air') { if (t.part < 2) { n.air.render(t.part++); return; } if (k.weatherDone) { this.#seek(n); this.probeRead.ask(this.probe); this.seekRead.ask(k.seek); t.phase = 'seek'; } else k.run(n.air, back, 2); return; }
    if (t.phase === 'seek') {
      t.light ??= this.probeRead.poll()?.slice(); t.table ??= this.seekRead.poll(); if (!t.light || !t.table) return;
      this.#found(n, t.shift, t.table, t.light); n.air.render(2); this.#place(back, this.pace.prepare + t.seconds * 0.5, t.shift); t.phase = 'march'; t.pieces = Math.max(2, Math.ceil(k.jobs * Math.max(dt, 1 / 120) / this.pace.prepare)); return;
    }
    if (t.phase === 'march') { if (k.run(n.air, back, t.pieces)) { t.phase = 'map'; t.part = 0; } return; }
    const parts = this.pace.strips + this.levels;
    if (t.phase === 'map') { for (let i = 0; i < 2 && t.part < parts; i++) this.#mapPart(n, t.part++, false); if (t.part >= parts) { this.#probeDraw(n); this.probeRead.ask(this.probe); t.phase = 'probe'; } return; }
    if (t.phase === 'probe') {
      if (!n.known) return; n.settle(0); this.strip = 0; t.phase = 'dissolve'; t.share = 0; t.length = Math.max(1.2, t.left); this.depths[0] = c.depth; this.#shade(t.shift, 0, n.depth);
      this.incoming.visible = true; n.material.blending = THREE.CustomBlending; this.incoming.material = n.material; this.background.material = c.material;
    }
    t.share = Math.min(1, t.share + dt / t.length); const s = smooth(t.share); n.material.uniforms.uOpacity.value = s; n.material.uniforms.uDiscShare.value = Math.exp(10 * (s - 1)); c.material.uniforms.uDiscShare.value = Math.exp(-10 * s);     // a disc is so bright that a hundredth of it would still look full
    this.#shadeFade(s);
    if (this.tick & 1) { this.copyPass.uniforms.uShare.value = s; for (let i = 0; i < this.levels; i++) this.#show(i, c, n); this.copyPass.uniforms.uShare.value = 0; }
    else if (this.envStep > 0 || this.envAge > ENV_SECONDS) { this.envAge = 0; this.#environmentStep(); } else this.#round(n, false);
    if (t.share >= 1) { this.cur = n; this.shift = t.shift; this.front = back; this.phase = 'begin'; this.rest = 0; this.turn = null; this.#hide(); this.strip = 0; }
  }
  #hide() { this.incoming.visible = false; const m = this.cur.material; m.blending = THREE.NoBlending; m.uniforms.uOpacity.value = m.uniforms.uDiscShare.value = 1; this.background.material = m; }
  #mapPart(side, s, show) {
    const n = this.pace.strips, w = side.chain[0].width / n, r = this.renderer;
    if (s < n) { const t = side.chain[0]; t.scissorTest = n > 1; t.scissor.set(s * w, 0, w, t.height); side.mapPass.render(r, t); return; }
    const i = s - n, c = side.chain, b = this.blurPass.uniforms, lobe = l => LOD_BASE * 2 ** (LOD_SPAN / LEVELS * (l + this.top));
    if (i > 0) { b.uFrom.value = c[i - 1].texture; b.uSize.value.set(c[i].width, c[i].height); b.uSigma.value = Math.sqrt(lobe(i) ** 2 - (i > 1 ? lobe(i - 1) ** 2 : 0)); this.blurPass.render(r, c[i]); }
    if (show) this.#show(i, side, side);
  }
  #show(i, a, b) {
    const u = this.copyPass.uniforms, t = a.chain[i], m = this.map; u.uFrom.value = t.texture; u.uTo.value = b.chain[i].texture;
    m.viewport.set(0, 0, t.width, t.height); this.copyPass.render(this.renderer, m, 0, i); m.viewport.set(0, 0, m.width, m.height);
  }
  // Cloud shadows on the sea: the new map goes beside the old one, moved to where the new cloud field has it, and is faded in together with the panorama.
  #shade(shift, fade, depth = this.cur.depth) {
    if (!this.clouds.shade) return; const a = this.shadeShift, at = this.uniforms.uSkyShadeAt.value; this.uniforms.uSkyShade.value = this.clouds.showShade(shift[0] - a[0], shift[1] - a[1], at.z, depth);
    a[0] = shift[0]; a[1] = shift[1]; this.depths[0] += (this.depths[1] - this.depths[0]) * at.z; this.depths[1] = depth; at.z = fade;
  }
  #shadeFade(s) { if (this.clouds.shade) this.uniforms.uSkyShadeAt.value.z = s; }
  // Light on the boat and the water: read back from the sky itself, without waiting for the GPU.
  #probeDraw(side) { side.probePass.uniforms.uFrom.value = side.chain[3 - this.top].texture; side.probePass.render(this.renderer, this.probe); this.probeSide = side; }
  #listen() { if (this.probeSide && this.turn?.phase !== 'seek' && this.probeRead.poll()) this.#probeUse(this.probeSide); }
  #probeUse(side) {
    const p = this.probeRead.raw; for (let i = 0; i < 3; i++) side.irr[i] = half(p[i]);
    // Light scattered forward by a cloud stays near the sun and still counts as sunlight, hence the root.
    side.want[0] = Math.max(SHADE_FLOOR, Math.sqrt(half(p[4]))); side.want[1] = half(p[5]); side.known = true;
  }
  #colours(dt) {
    const c = this.cur, t = this.turn, e = side => SUN_IRRADIANCE * side.through[0] * side.through[1]; c.settle(dt);
    let share = c.through[0], sky = c.sky, beta = c.beta, L = c.sunT.map(v => v * e(c)); this.sunDir.copy(c.sunDir); this.sunT = c.sunT;
    if (t?.phase === 'dissolve') {
      const n = this.#other(), s = smooth(t.share), mix = (a, b) => a.map((v, i) => v + (b[i] - v) * s), M = n.sunT.map(v => v * e(n)); n.settle(dt); sky = mix(sky, n.sky); beta = mix(beta, n.beta); this.sunT = mix(c.sunT, n.sunT);
      if (c.sunDir.dot(n.sunDir) > 0.9986) { L = mix(L, M); share += (n.through[0] - share) * s; this.sunDir.lerp(n.sunDir, s).normalize(); }
      else { const late = s >= 0.5, k = Math.abs(1 - 2 * s); L = (late ? M : L).map(v => v * k); if (late) { share = n.through[0]; this.sunDir.copy(n.sunDir); } }      // the light goes out at one place and comes up at the other: no shadow sweeps across the deck
    }
    this.sunColor.setRGB(...L); this.skyIrradiance.setRGB(...sky); this.uniforms.uSkyBeta.value.fromArray(beta); this.sunShare = share * share; this.glitterColor.copy(this.sunColor).multiplyScalar(share);
    if (this.clouds.shade) {
      const a = this.uniforms.uSkyShadeAt.value, S = this.shadeShift, d = this.depths[0] + (this.depths[1] - this.depths[0]) * a.z; a.x = wrap1((this.origin[0] - this.drift[0] + S[0]) / WEATHER_TILE); a.y = wrap1((this.origin[1] - this.drift[1] + S[1]) / WEATHER_TILE);
      a.w = 1 + d * (1 / share - 1); this.uniforms.uSkyViewer.value.set(this.viewer[0] - this.origin[0], this.viewer[1] - this.origin[1]);
    }
  }
  #other() { return this.cur === this.sides[0] ? this.sides[1] : this.sides[0]; }
  #environmentPicture() {
    const e = this.skyIrradiance, s = this.sunColor, m = Math.max(0, this.sunDir.y), g = this.envPass.uniforms.uSeaGlow.value;
    g.set((e.r + s.r * m) * 0.0030, (e.g + s.g * m) * 0.0095, (e.b + s.b * m) * 0.0135);     // upwelling light of clear sea water
    this.envPass.render(this.renderer, this.envMap);
  }
  #environment() {
    const auto = this.renderer.autoClear; this.#environmentPicture(); this.envTarget = this.pmrem.fromEquirectangular(this.envMap.texture, this.envTarget); this.renderer.autoClear = auto; this.environment = this.envTarget.texture; this.envStep = 0;
  }
  // The same, one roughness level per frame. It drives three's generator from inside (r186 is vendored, so its private methods are stable);
  // done in one go it costs about 5 ms. The picture changes so little between two rounds that mixing old and new levels does not show.
  #environmentStep() {
    const g = this.pmrem, r = this.renderer; if (!g._applyGGXFilter || !g._textureToCubeUV || !g._lodMeshes?.length) { this.#environment(); return; }
    const old = r.getRenderTarget(), face = r.getActiveCubeFace(), level = r.getActiveMipmapLevel(), auto = r.autoClear, i = this.envStep; r.autoClear = false;
    if (i === 0) { this.#environmentPicture(); g._textureToCubeUV(this.envMap.texture, this.envTarget); } else g._applyGGXFilter(this.envTarget, i - 1, i);
    r.autoClear = auto; r.setRenderTarget(old, face, level); this.envStep = (i + 1) % g._lodMeshes.length;
  }
  // For the test page: hands the private passes to a stopwatch.
  benchMap(T) {
    const c = this.cur, L = this.levels, n = this.pace.strips, k = this.clouds, all = this.pace.strips + L; T('map, one strip', n * 2, c.chain[0], i => this.#mapPart(c, i % n, true)); T('map, one mip (mean)', L * 4, this.map, i => this.#mapPart(c, n + i % L, true)); T('map while dissolving', 10, this.map, () => { for (let i = 0; i < L; i++) this.#show(i, c, c); });
    T('probe', 20, this.probe, () => c.probePass.render(this.renderer, this.probe)); T('environment, whole', 5, this.envTarget, () => this.#environment()); T('environment, one step (mean)', 90, this.envTarget, () => this.#environmentStep()); T('seek the sun', 10, this.probe, () => this.#seek(c)); if (k.shade) T('put shadows on show', 10, k.shade[0], () => { k.showShade(0, 0, 1, 1); });
  }
  dispose() {
    for (const d of [...this.sides, this.noise, this.clouds, this.map, this.probe, this.probeRead, this.seekRead, this.envMap, this.pmrem, this.blurPass, this.copyPass, this.envPass, this.background.geometry]) d.dispose(); this.envTarget?.dispose();
  }
}
