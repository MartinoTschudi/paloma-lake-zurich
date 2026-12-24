// What the water shader reads. Up to four samplers:
//   uWakeNear: array, layer 0 = (dx, height, dz, -), layer 1 = (slope x, slope z, slope^2, Jacobian); inside its window it holds ALL waves of the boat
//   uWakeFar:  the same for the long waves alone, looked at only outside the near window (not at low quality)
//   uWakeFoam: array, layer 0 = foam, bubbles, calm, churn; layer 1 = drift of the foam (m), current
//   uWakeLace: the pattern of the foam
// All windows are anchored to the world: uv = p / size + offset, with the offset worked out in doubles.
import { LACE_SLOPE } from './noise.js';

export const LACE_TILE = 7.3, LACE_COS = 0.9205, LACE_SIN = 0.3907, LACE_TILE_2 = 31;      // second, wide lookup: large patches that hide the repeat of the first

const SPLIT = /* glsl */`
uniform sampler2DArray uWakeFar; uniform vec4 uWakeFarMap;
// The far grid is coarse for its shortest waves; a cubic B-spline in four fetches hides the grid in reflections.
vec4 wakeSmooth(sampler2DArray t, vec2 uv, float layer, float texel, float lod) {
  vec2 p = uv / texel - 0.5, i = floor(p), f = p - i, g = 1.0 - f;
  vec2 w0 = g * g * g / 6.0, w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f), w2 = 2.0 / 3.0 - 0.5 * g * g * (2.0 - g), w3 = f * f * f / 6.0, a = w0 + w1, b = w2 + w3;
  vec2 ua = (i - 0.5 + w1 / a) * texel, ub = (i + 1.5 + w3 / b) * texel;
  return a.y * (a.x * textureLod(t, vec3(ua, layer), lod) + b.x * textureLod(t, vec3(ub.x, ua.y, layer), lod)) + b.y * (a.x * textureLod(t, vec3(ua.x, ub.y, layer), lod) + b.x * textureLod(t, vec3(ub, layer), lod));
}`;

// q: 'low' | 'medium' | 'high'. mips: whether the near picture has smaller copies.
function build(q, mips) {
  const split = q !== 'low', high = q === 'high', tex = (s, uv, layer, g) => q === 'low' ? `textureLod(${s}, vec3(${uv}, ${layer}), wakeLod(${g}))` : `textureGrad(${s}, vec3(${uv}, ${layer}), ${g})`;
  return /* glsl */`
uniform sampler2DArray uWakeNear, uWakeFoam; uniform sampler2D uWakeLace;
uniform vec4 uWakeNearMap, uWakeFoamMap;      // offset x, z; 1 / size; size of a texel in uv
uniform vec4 uWakeCenters; uniform vec2 uWakeFoamCenter;   // render space: near x, z, far x, z
uniform vec4 uWakeLaceOff, uWakeLag; uniform vec2 uWakeBoat;
${split ? SPLIT : ''}
float wakeInside(vec2 p, vec2 c, float inv) { vec2 q = abs(p - c) * inv; return step(max(q.x, q.y), 0.495); }
// The solver may be a frame behind. A steady wake stands still as seen from the boat, so where it is now follows from how the boat has moved and turned since.
vec2 wakeNow(vec2 p) { vec2 r = p - uWakeBoat; r *= uWakeLag.z * min(1.0, 14.0 / max(length(r), 1e-3)); return p - uWakeLag.xy + vec2(r.y, -r.x); }
${split ? '' : '// Blur for a pixel longer than it is wide: between its two sides.\nfloat wakeLod(vec2 a, vec2 b) { return max(0.0, 0.25 * log2(max(dot(a, a) * dot(b, b), 1e-24))); }'}

// cell = spacing of the mesh in m: waves it cannot carry are left out, so distant wakes do not sparkle.
vec3 wakeDisplacement(vec2 p0, float cell) {
  vec2 p = wakeNow(p0);
  if (wakeInside(p, uWakeCenters.xy, uWakeNearMap.z) > 0.5) {
    vec2 uv = p * uWakeNearMap.z + uWakeNearMap.xy; vec3 d = textureLod(uWakeNear, vec3(uv, 0.0), log2(max(1.0, cell * uWakeNearMap.z / uWakeNearMap.w))).xyz;
${mips ? `    // Where the hull has just pressed a deep, steep hollow, the sideways shift of linear theory would fold the surface over itself. It is held back by the mean slope around.
    float steep = textureLod(uWakeNear, vec3(uv, 1.0), max(0.0, log2(0.75 * uWakeNearMap.z / uWakeNearMap.w))).z; d.xz *= min(1.0, 0.4 / sqrt(max(steep, 1e-6)));` : ''}
    return d;
  }
${split ? '  if (wakeInside(p, uWakeCenters.zw, uWakeFarMap.z) > 0.5) return wakeSmooth(uWakeFar, p * uWakeFarMap.z + uWakeFarMap.xy, 0.0, uWakeFarMap.w, log2(max(1.0, cell * uWakeFarMap.z / uWakeFarMap.w))).xyz;' : ''}
  return vec3(0.0);
}
vec3 wakeDisplacement(vec2 p) { return wakeDisplacement(p, 0.0); }

// Turns an amount of foam into foam: the walls of the lace stay longest. The pattern is equalised, so the amount c covers the share c;
// far away, where the pattern is finer than a pixel, the threshold widens until only that share is left. yz: slope of the froth.
vec3 wakeLace(vec2 q, vec2 dpdx, vec2 dpdy, float amount) {
  const float T1 = ${(1 / LACE_TILE).toFixed(12)};
  vec4 a = textureGrad(uWakeLace, q * T1 + uWakeLaceOff.xy, dpdx * T1, dpdy * T1); a.ba = (a.ba - 0.5) * ${LACE_SLOPE.toFixed(1)};
${split ? `  const mat2 R = mat2(${LACE_COS}, ${LACE_SIN}, -${LACE_SIN}, ${LACE_COS}); const float T2 = ${(1 / LACE_TILE_2).toFixed(12)}; float patches = textureGrad(uWakeLace, R * q * T2 + uWakeLaceOff.zw, R * dpdx * T2, R * dpdy * T2).g;` : '  float patches = a.g;'}
  float px = max(length(dpdx), length(dpdy)), c = clamp(amount, 0.0, 1.0), v = clamp(a.r + (patches - 0.5) * 0.5, 0.0, 1.0), soft = mix(0.42, 1.0, smoothstep(0.01, 0.4, px));
  float k = clamp((v - mix(1.0, -soft, c)) / soft, 0.0, 1.0); k *= k * (3.0 - 2.0 * k);
  // even dense froth is not one white sheet: it is thin between the walls
  float body = mix(mix(0.5, 0.68, c), 1.0 + 0.5 * max(0.0, amount - 0.8), smoothstep(0.05, 0.85, a.r + 0.25 * (amount - 0.8)));
  return vec3(clamp(k * mix(body, mix(0.5, 1.1, c), smoothstep(0.02, 0.5, px)), 0.0, 1.5), a.b, a.a);
}
// As wakeSurface, plus the slope variance (one direction) of the wake waves that the filter took away.
void wakeSurfaceV(vec2 p0, vec2 dpdx, vec2 dpdy, out vec2 slope, out vec4 foam, out float variance) {
  slope = vec2(0.0); foam = vec4(0.0); variance = 0.0; vec2 p = wakeNow(p0);
  if (wakeInside(p, uWakeCenters.xy, uWakeNearMap.z) > 0.5) {
    vec4 s = ${mips ? tex('uWakeNear', 'p * uWakeNearMap.z + uWakeNearMap.xy', '1.0', q === 'low' ? 'dpdx * uWakeNearMap.z / uWakeNearMap.w, dpdy * uWakeNearMap.z / uWakeNearMap.w' : 'dpdx * uWakeNearMap.z, dpdy * uWakeNearMap.z') : 'textureLod(uWakeNear, vec3(p * uWakeNearMap.z + uWakeNearMap.xy, 1.0), 0.0)'}; slope = s.xy; variance = 0.5 * max(0.0, s.z - dot(s.xy, s.xy));
${mips ? '' : '    float lost = smoothstep(0.7, 5.0, max(length(dpdx), length(dpdy)) * uWakeNearMap.z / uWakeNearMap.w); variance += 0.5 * lost * dot(slope, slope); slope *= 1.0 - lost;'}
  }${split ? ` else if (wakeInside(p, uWakeCenters.zw, uWakeFarMap.z) > 0.5) {
    vec2 uv = p * uWakeFarMap.z + uWakeFarMap.xy; vec4 s = max(length(dpdx), length(dpdy)) * uWakeFarMap.z < uWakeFarMap.w ? wakeSmooth(uWakeFar, uv, 1.0, uWakeFarMap.w, 0.0) : textureGrad(uWakeFar, vec3(uv, 1.0), dpdx * uWakeFarMap.z, dpdy * uWakeFarMap.z);
    slope = s.xy; variance = 0.5 * max(0.0, s.z - dot(s.xy, s.xy));
  }` : ''}
  if (wakeInside(p0, uWakeFoamCenter, uWakeFoamMap.z) > 0.5) {
    vec2 uv = p0 * uWakeFoamMap.z + uWakeFoamMap.xy, gx = dpdx * uWakeFoamMap.z, gy = dpdy * uWakeFoamMap.z; foam = ${tex('uWakeFoam', 'uv', '0.0', q === 'low' ? 'gx / uWakeFoamMap.w, gy / uWakeFoamMap.w' : 'gx, gy')};
    // The lace is printed on the water and carried with it, so currents and eddies pull it into streaks and tongues.
    if (foam.r > 0.004) {
${high ? `      // where the water has stretched the print, a pixel covers more or less of it
      vec2 xi = textureGrad(uWakeFoam, vec3(uv, 1.0), gx, gy).xy, sx = dpdx - (textureGrad(uWakeFoam, vec3(uv + gx, 1.0), gx, gy).xy - xi), sy = dpdy - (textureGrad(uWakeFoam, vec3(uv + gy, 1.0), gx, gy).xy - xi);
      vec3 l = wakeLace(p0 - xi, sx, sy, foam.r);` : `      vec3 l = wakeLace(p0 - textureLod(uWakeFoam, vec3(uv, 1.0), 0.0).xy, dpdx, dpdy, foam.r);`} foam.r = l.x; slope += l.yz * min(l.x, 1.0) * (0.25 + 0.75 * foam.a);
    }
  }
}
void wakeSurface(vec2 p, vec2 dpdx, vec2 dpdy, out vec2 slope, out vec4 foam) { float v; wakeSurfaceV(p, dpdx, dpdy, slope, foam, v); }
`;
}
export const NEAR_MIPS = { low: false, medium: true, high: true };
const cache = {};
export const wakeGLSL = (quality = 'high') => cache[quality] ??= build(quality, NEAR_MIPS[quality] ?? true);
export const WAKE_GLSL = wakeGLSL('high');
