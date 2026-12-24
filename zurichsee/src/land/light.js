// Light and air of everything on land: sun through the shadow maps and the clouds, sky by direction, light thrown back by ground and water, haze up to the Alps.
// All land materials paste landGLSL(quality) into their fragment shader and share the uniforms made here.
import * as THREE from 'three';
import { skyGLSL } from '../../../src/sky/index.js';
import { seaLevelExtinction } from '../../../src/sky/atmosphere.js';
import { EARTH, BEND } from '../lake/place.js';

const f = x => { const s = String(+x.toPrecision(8)); return /[.e]/.test(s) ? s : s + '.0'; };
const HR = 8000, HM = 1000;                    // m, scale heights of air and haze, as in the engine's sky
const LONG_R = 1 / 35, LONG_M = 1 / 100;       // one over the way through the air towards the horizon, in scale heights
export const LAND_BEND = 1 / (2 * EARTH * BEND);      // a point d metres away sinks by d^2 times this
export const ORIGIN_WRAP = 4096;               // m; patterns whose period divides this are anchored to the world by uLandOrigin

// Cascades of the static shadow maps: half = radius served (m), tall = height of what stands there (m), up = how far towards the sun casters are looked for (m), taps = samples, soft = follow the size of the sun
export const SHADE = {
  low: { size: 1024, depth16: true, maps: [{ half: 120, tall: 30, up: 700, taps: 4 }] },
  medium: { size: 1536, depth16: true, maps: [{ half: 150, tall: 34, up: 1600, taps: 5 }, { half: 1400, tall: 200, up: 5000, taps: 4 }, { half: 11000, tall: 480, up: 14000, taps: 4 }, { half: 75000, tall: 3300, up: 60000, taps: 4 }] },
  high: { size: 2048, depth16: false, maps: [{ half: 180, tall: 36, up: 2500, taps: 9, soft: true }, { half: 1500, tall: 220, up: 6000, taps: 5 }, { half: 11000, tall: 480, up: 14000, taps: 4 }, { half: 75000, tall: 3300, up: 60000, taps: 4 }] },
};
const SUN_WIDE = 0.0093;                       // rad, width of the sun's disc

const vogel = n => Array.from({ length: n }, (_, i) => { const r = Math.sqrt((i + 0.5) / n), a = 2.399963 * i; return `vec2(${f(r * Math.cos(a))}, ${f(r * Math.sin(a))})`; }).join(', ');
// One sampler (two at high). Lit points give 1. Maps not drawn yet have strength 0.
const shade = (quality, cheap = false) => {
  const Q = SHADE[quality], n = Q.maps.length, soft = !cheap && Q.maps[0].soft;
  const taps = cheap => Q.maps.map((m, i) => { const k = cheap ? Math.min(4, m.taps) : m.taps; return `const vec2 TAPS${i}[${k}] = vec2[${k}](${vogel(k)});
float landTap${i}(vec3 q, float layer, float texel, vec4 s) {
  float r = ${i === 0 ? '1.1' : '1.5'} * s.x;${soft && !cheap && i === 0 ? `
  // How far away is what stands in the way? The penumbra is as wide as the sun's disc seen across that distance.
  float d = 0.0, w = 0.0; vec2 a = q.xy * float(textureSize(uLandBlock, 0).x);
  for (int k = 0; k < 4; k++) { float z = texelFetch(uLandBlock, ivec3(a + vec2(float(k & 1), float(k >> 1)) * 3.0 - 1.5, layer), 0).r; if (z < q.z) { d += q.z - z; w += 1.0; } }
  if (w > 0.0) r = clamp(d / w * s.z, r, 14.0 * s.x);` : ''}
  float l = 0.0; vec2 h = r * vec2(1.0, s.y / s.x); for (int k = 0; k < ${k}; k++) l += texture(uLandShade, vec4(q.xy + TAPS${i}[k] * h, layer, q.z)); return l * ${f(1 / k)};
}`; }).join('\n'), tap = cheap ? taps(true) : `#ifdef LAND_MIRROR\n${taps(true)}\n#else\n${taps(false)}\n#endif`;        // the waves blur the mirror image anyway
  return /* glsl */`
uniform highp sampler2DArrayShadow uLandShade;${soft ? '\nuniform highp sampler2DArray uLandBlock;' : ''}
uniform vec4 uLandShadeX[${n}], uLandShadeY[${n}], uLandShadeZ[${n}];     // rows of the matrices from render space to the maps
uniform vec4 uLandShadeL[${n}], uLandShadeS[${n}];                        // layer, texel (m), strength, bias (depth); size of a texel (uv) x and y, depth to penumbra radius (uv), -
uniform vec4 uLandLook;                                                    // camera, and the bend of the earth
${tap}
// Shadow of terrain, houses and trees, without the clouds. N moves the point off its own surface.
float landShadow(vec3 pos, vec3 N) {
  vec3 e = pos - uLandLook.xyz; pos.y += dot(e.xz, e.xz) * uLandLook.w; float light = 1.0, left = 1.0;       // the maps know a flat earth
${Q.maps.map((m, i) => `  if (left > 0.0 && uLandShadeL[${i}].z > 0.0) {
    vec4 p = vec4(pos + N * (uLandShadeL[${i}].y * ${i === 0 ? '1.3' : '1.8'}), 1.0); vec3 q = vec3(dot(uLandShadeX[${i}], p), dot(uLandShadeY[${i}], p), dot(uLandShadeZ[${i}], p)); float in_ = left * clamp((0.5 - max(abs(q.x - 0.5), abs(q.y - 0.5))) * 24.0, 0.0, 1.0) * uLandShadeL[${i}].z;
    if (in_ > 0.0) { q.z = min(q.z - uLandShadeL[${i}].w, 0.9999); light -= in_ * (1.0 - landTap${i}(q, uLandShadeL[${i}].x, uLandShadeL[${i}].y, uLandShadeS[${i}])); left -= in_; }
  }`).join('\n')}
  return light;
}
float landShadow(vec3 pos) { return landShadow(pos, vec3(0.0)); }
`;
};
// For the water and others who only want the shadow of the land: float landShadow(vec3 pos), one sampler.
export const landShadowGLSL = quality => shade(quality, true);

// Vertex chunk. uLandEye.w is zero while shadow maps are drawn.
export const landVertexGLSL = /* glsl */`
uniform highp vec4 uLandEye;     // camera (render space), bend of the earth
vec3 landCurve(vec3 pos) { vec2 e = pos.xz - uLandEye.xz; pos.y -= dot(e, e) * uLandEye.w; return pos; }
`;

export const landGLSL = quality => skyGLSL(quality) + shade(quality) + /* glsl */`
uniform vec3 uLandCam, uLandSun, uLandSunColor, uLandSkyIrr, uLandBounce;   // camera (render space); towards the sun; irradiances; light coming back from the ground (irradiance on a face that looks down)
uniform vec3 uLandRay, uLandMie, uLandLift;        // extinction of clean air and of haze at lake level, 1/m; air the sun crosses more of down here than up high: x way in scale heights; y haze of the sky / uLandMie
#ifndef PI
#define PI 3.14159265359
#endif
float landHeight(vec3 pos) { vec2 e = pos.xz - uLandLook.xz; return max(pos.y + dot(e, e) * uLandLook.w, 0.0); }      // above the lake, on the round earth
// Sunlight gains strength and loses its red with height: that is why peaks still shine when the shore is in the dusk.
vec3 landSunAt(float h) { return uLandSunColor * exp(uLandLift.x * (uLandRay * (${f(HR)} * (1.0 - exp(h * ${f(-1 / HR)}))) + uLandMie * (uLandLift.y * ${f(HM)} * (1.0 - exp(h * ${f(-1 / HM)}))))); }
// Irradiance from the sky and the surroundings on a face with normal N. The bent direction stands for the cosine lobe, of which a wall only sees the upper half.
vec3 landSkyLight(vec3 N) {
  float up = 0.5 + 0.5 * N.y; vec3 L = skyRadiance(normalize(N + vec3(0.0, 0.55, 0.0)), 1.0) * PI; return mix(uLandSkyIrr, L, 0.5) * up + uLandBounce * (1.0 - up);
}
// What a smooth face mirrors: sky above, sunlit ground below the horizon.
vec3 landMirrorSky(vec3 R, float rough) {
  vec3 g = uLandBounce * ${f(1 / Math.PI)}; float s = max(rough * rough, 0.02); return mix(g, skyRadiance(R, skyLod(s * 1.2)), smoothstep(-0.5 * s - 0.02, 0.5 * s + 0.02, R.y));
}
// Radiance of a surface before haze. rough >= 1: no gloss. V: from the surface to the camera.
vec3 landLight(vec3 albedo, vec3 N, vec3 pos, float ao, float rough, vec3 V) {
  float nl = dot(N, uLandSun), nv = max(dot(N, V), 1e-3); vec3 sun = vec3(0.0), c;
  if (nl > 0.0) { sun = landSunAt(landHeight(pos)) * (landShadow(pos, N) * skySun(pos.xz)); float s = dot(uLandSun, V) - nl * nv, t = s > 0.0 ? max(nl, nv) : 1.0; c = sun * albedo * (nl * (0.2695 + 0.1127 * s / t)); }      // Oren-Nayar after Fujii, sigma 0.42: matt things do not darken towards their edge
  else c = vec3(0.0);
  vec3 E = landSkyLight(N), many = ao / (1.0 - albedo * (1.0 - ao)); c += E * albedo * many * ${f(1 / Math.PI)};      // light that bounces around in a corner takes on its colour
  if (rough < 1.0) {
    float a = max(rough * rough, 0.004), a2 = a * a, F = 0.04 + 0.96 * pow(1.0 - nv, 5.0) * (1.0 - 0.75 * rough); vec3 R = reflect(-V, N); c += landMirrorSky(R, rough) * (F * ao);
    if (nl > 0.0) { vec3 H = normalize(uLandSun + V); float nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0), d = nh * nh * (a2 - 1.0) + 1.0, k = 0.5 * a, G = 0.25 / ((nl * (1.0 - k) + k) * (nv * (1.0 - k) + k)); c += sun * min(a2 / (PI * d * d) * G * (0.04 + 0.96 * pow(1.0 - vh, 5.0)) * nl, 60.0); }
  }
  return c;
}
// Air between the camera and a point at any height. The light it adds is the sky's own in that direction, in the share of the whole way through the air that lies before the point: so the Alps fade
// into exactly the sky behind them, blue first. At lake level it is skyHaze.
vec3 landHaze(vec3 color, vec3 pos) {
  vec3 v = pos - uLandCam; float d = length(v), h = landHeight(pos), a = h * ${f(1 / HR)}, b = h * ${f(1 / HM)}; vec3 dir = v / max(d, 1e-3);
  vec3 tau = (uLandRay * (a > 1e-3 ? (1.0 - exp(-a)) / a : 1.0) + uLandMie * (b > 1e-3 ? (1.0 - exp(-b)) / b : 1.0)) * d;
  float up = max(dir.y, 0.0032); vec3 all = uLandRay * (${f(HR)} / sqrt(up * up + ${f(LONG_R ** 2)})) + uLandMie * (${f(HM)} / sqrt(up * up + ${f(LONG_M ** 2)}));
  vec3 L = textureLod(uSkyMap, skyUv(vec3(dir.xz * inversesqrt(max(dot(dir.xz, dir.xz), 1e-8)) * sqrt(1.0 - up * up), up).xzy), max(1.5 + uSkyTop + 12.0 * min(up, 0.12), 0.0)).rgb;
  return color * exp(-tau) + L * min((1.0 - exp(-tau)) / (1.0 - exp(-all)), vec3(1.0));
}
`;

export function makeLandUniforms(quality) {
  const n = SHADE[quality].maps.length, rows = () => Array.from({ length: n }, () => new THREE.Vector4());
  return {
    uLandCam: { value: new THREE.Vector3() }, uLandLook: { value: new THREE.Vector4(0, 2, 0, LAND_BEND) }, uLandEye: { value: new THREE.Vector4(0, 2, 0, LAND_BEND) }, uLandOrigin: { value: new THREE.Vector2() },
    uLandSun: { value: new THREE.Vector3(0, 1, 0) }, uLandSunColor: { value: new THREE.Color(0, 0, 0) }, uLandSkyIrr: { value: new THREE.Color(0, 0, 0) }, uLandBounce: { value: new THREE.Color(0, 0, 0) },
    uLandRay: { value: new THREE.Vector3().fromArray(seaLevelExtinction(0)) }, uLandMie: { value: new THREE.Vector3() }, uLandLift: { value: new THREE.Vector3() },
    uLandShade: { value: null }, uLandBlock: { value: null }, uLandShadeX: { value: rows() }, uLandShadeY: { value: rows() }, uLandShadeZ: { value: rows() }, uLandShadeL: { value: rows() }, uLandShadeS: { value: rows() },
    uSkyMap: { value: null }, uSkyTop: { value: 0 }, uSkyBeta: { value: new THREE.Vector3() },
    ...(quality === 'low' ? {} : { uSkyShade: { value: null }, uSkyShadeAt: { value: new THREE.Vector4(0, 0, 0, 1) }, uSkyViewer: { value: new THREE.Vector2() } }),
  };
}
// The sky of the engine is one over the sea: even its clearest air ends the view after 80 km. After a front one sees 150 km and more from Lake Zurich, and in summer haze still 40. So the haze between the eye and the land
// is thinner than that of the sky: by this share at the green extinction from .. to (1/m). The sky itself stays as it is.
const CLEAR = { share: 0.36, from: 4e-5, to: 16e-5 };
const GROUND = [0.150, 0.160, 0.105];          // mean albedo of gardens, streets, walls and water around a house
// Takes over the light of this frame. The materials exist before the sky does, so its uniforms are handed over value by value.
export function lightLand(u, sky, camera) {
  for (const k in sky.uniforms) if (u[k]) u[k].value = sky.uniforms[k].value;
  const p = u.uLandCam.value.setFromMatrixPosition(camera.matrixWorld), s = sky.sunColor, e = sky.skyIrradiance, mu = Math.max(0, sky.sunDir.y), b = sky.uniforms.uSkyBeta.value, r = u.uLandRay.value;
  u.uLandLook.value.set(p.x, p.y, p.z, LAND_BEND); u.uLandEye.value.set(p.x, p.y, p.z, LAND_BEND); u.uLandSun.value.copy(sky.sunDir); u.uLandSunColor.value.copy(s); u.uLandSkyIrr.value.copy(e);
  u.uLandBounce.value.setRGB((e.r + s.r * mu * 0.85) * GROUND[0], (e.g + s.g * mu * 0.85) * GROUND[1], (e.b + s.b * mu * 0.85) * GROUND[2]);
  const g = Math.max(0, b.y - r.y), t = Math.min(1, Math.max(0, (g - CLEAR.from) / (CLEAR.to - CLEAR.from))), thin = CLEAR.share + (1 - CLEAR.share) * t; u.uLandMie.value.set(Math.max(0, b.x - r.x) * thin, g * thin, Math.max(0, b.z - r.z) * thin); u.uLandLift.value.y = 1 / thin;
  u.uLandLift.value.x = 1 / (mu + 0.15 * Math.pow(Math.asin(mu) * 180 / Math.PI + 3.885, -1.253));      // way of the sun's rays through the air (Kasten 1965), in vertical thicknesses
}
export const penumbra = (range, size) => 0.5 * SUN_WIDE * range / size;      // depth difference (0..1) to penumbra radius in uv
