// Clear-air part of the sky after Hillaire 2020 ("A Scalable and Production Ready Sky and Atmosphere Rendering Technique"):
// transmittance table, multiple-scattering table, then a sky-view map. Everything is carried at four wavelengths
// (630, 570, 520, 440 nm) and turned into linear sRGB at the end. Wavelengths and matrix are a least-squares fit to a 10 nm
// spectral reference over 400 sky paths; rms error 0.1 %, against 15 % when 680/550/440 nm are used directly as r, g, b.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';

export const SUN_IRRADIANCE = 20;        // contract: above the atmosphere, per channel
export const SUN_RADIUS = 0.2665 * Math.PI / 180;
const RG = 6371, RT = 6471;              // km
const HR = 8, HM = 1.0;                  // km, scale heights of air and of marine haze
const BR = [7.875e-3, 11.753e-3, 16.968e-3, 33.100e-3];   // Rayleigh, 1/km at sea level
const BO = [1.726e-3, 2.509e-3, 1.149e-3, 0.085e-3];      // ozone absorption at its peak, 1/km, 300 Dobson units
const BM = [0.909, 0.975, 1.040, 1.169];                  // haze extinction relative to 550 nm, Angstrom exponent 0.7 (sea salt mix)
const SSA = 0.97;                        // haze single-scattering albedo
const M = [                              // rows r, g, b; each sums to 1, so sunlight above the air is white
  [0.783905, 0.695068, -0.538173, 0.059201],
  [-0.033510, 0.437656, 0.673136, -0.077282],
  [-0.018410, -0.182917, 0.324376, 0.876951]];

const f = x => { const s = String(+x.toPrecision(8)); return /[.e]/.test(s) ? s : s + '.0'; };
const v4 = a => `vec4(${a.map(f).join(',')})`;

const AIR_BASE = /* glsl */`
#define PI 3.14159265359
const float RG = ${f(RG)}, RT = ${f(RT)}, HR = ${f(HR)}, HM = ${f(HM)};
const vec4 BR = ${v4(BR)}, BO = ${v4(BO)}, BM = ${v4(BM)};
const mat4x3 TO_RGB = mat4x3(${[0, 1, 2, 3].map(c => M.map(r => f(r[c])).join(',')).join(',  ')});
uniform float uMie;       // haze extinction at sea level, 550 nm, 1/km
uniform vec3 uShade;      // clouds shade the air below them: x height (km), y share of direct sun left, z share turned into diffuse light
vec3 toRgb(vec4 s) { return max(TO_RGB * s, vec3(0)); }
void air(float h, out vec4 sR, out vec4 sM, out vec4 ext) {
  float r = exp(-max(h, 0.0) / HR), m = uMie * exp(-max(h, 0.0) / HM), o = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  sR = BR * r; sM = BM * (m * ${f(SSA)}); ext = sR + BM * m + BO * o;
}
float phaseR(float c) { return 0.0596831 * (1.0 + c * c); }
float hg(float c, float g) { float d = 1.0 + g * g - 2.0 * g * c; return 0.0795775 * (1.0 - g * g) / (d * sqrt(d)); }
// Haze of sea salt: a narrow aureole on a broad forward lobe, plus the weak backward rise of real particles.
float phaseM(float c) { return 0.10 * hg(c, 0.94) + 0.83 * hg(c, 0.68) + 0.07 * hg(c, -0.35); }
float toShell(float r, float mu, float R) { return -r * mu + sqrt(max(0.0, r * r * (mu * mu - 1.0) + R * R)); }
vec2 transUv(float r, float mu) {
  float H = sqrt(RT * RT - RG * RG), rho = sqrt(max(0.0, r * r - RG * RG)), d = toShell(r, mu, RT);
  float x = (d - (RT - r)) / (rho + H - (RT - r));
  return vec2(x, rho / H) * vec2(255.0 / 256.0, 63.0 / 64.0) + vec2(0.5 / 256.0, 0.5 / 64.0);
}
`;
const AIR_SUN = /* glsl */`
uniform sampler2D uTransLut;
// Sunlight reaching height r. The disc sinks behind the horizon over its own width, so dusk has no hard step.
vec4 sunTrans(float r, float mu) {
  float mh = -sqrt(max(0.0, 1.0 - RG * RG / (r * r)));
  return texture(uTransLut, transUv(r, max(mu, mh))) * smoothstep(-${f(SUN_RADIUS)}, ${f(SUN_RADIUS)}, mu - mh);
}
`;
const AIR_SOFT = /* glsl */`
uniform sampler2D uMultiLut;
vec4 multi(float r, float mu) {
  return texture(uMultiLut, vec2(mu * 0.5 + 0.5, (r - RG) / (RT - RG)) * (31.0 / 32.0) + 0.5 / 32.0);
}
// Light scattered towards the viewer per unit sun irradiance (four wavelengths), Mie single scattering kept apart.
void airSource(float h, float mus, out vec4 other, out vec4 mie, out vec4 ext, float pr) {
  vec4 sR, sM; air(h, sR, sM, ext);
  float r = RG + h, below = 1.0 - smoothstep(uShade.x * 0.6, uShade.x * 1.2, h);
  vec4 T = sunTrans(r, mus); float direct = mix(1.0, uShade.y, below);
  vec4 soft = multi(r, mus) * mix(1.0, min(1.0, uShade.y + uShade.z), below);
  // Diffuse light under clouds bounces between them and the air until it is absorbed or down, so it keeps the colour it had at cloud height.
  if (below * uShade.z > 0.0) soft += sunTrans(RG + uShade.x, mus) * (max(mus, 0.0) * uShade.z * below / (2.0 * PI));
  mie = sM * T * direct; other = sR * T * (direct * pr) + (sR + sM) * soft;
}`;
export const AIR_GLSL = AIR_BASE + AIR_SUN + AIR_SOFT;

const TRANS_FS = AIR_BASE + /* glsl */`
out vec4 o;
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5) / vec2(255.0, 63.0);
  float H = sqrt(RT * RT - RG * RG), rho = H * uv.y, r = sqrt(rho * rho + RG * RG);
  float d = (RT - r) + uv.x * (rho + H - (RT - r)), mu = d <= 0.0 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec4 tau = vec4(0); const int N = 64;
  for (int i = 0; i < N; i++) {                     // midpoint rule, samples packed towards the dense end
    float a = float(i) / float(N), b = float(i + 1) / float(N); a *= a; b *= b; float t = d * 0.5 * (a + b);
    vec4 sR, sM, e; air(sqrt(r * r + t * t + 2.0 * r * mu * t) - RG, sR, sM, e); tau += e * d * (b - a);
  }
  o = exp(-tau);
}`;

const MULTI_FS = AIR_BASE + AIR_SUN + /* glsl */`
out vec4 o;
const float SEA_ALBEDO = 0.07;
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5) / 31.0;
  float mus = uv.x * 2.0 - 1.0, r0 = RG + clamp(uv.y, 0.0001, 0.9999) * (RT - RG);
  vec3 sun = vec3(sqrt(max(0.0, 1.0 - mus * mus)), mus, 0.0); vec4 L2 = vec4(0), F = vec4(0);
  for (int k = 0; k < 64; k++) {
    float cz = 1.0 - 2.0 * (float(k) + 0.5) / 64.0, ph = 2.399963 * float(k), sz = sqrt(1.0 - cz * cz); vec3 d = vec3(sz * cos(ph), cz, sz * sin(ph));
    float disc = r0 * r0 * (cz * cz - 1.0) + RG * RG; bool ground = cz < 0.0 && disc > 0.0;
    float tm = ground ? -r0 * cz - sqrt(disc) : toShell(r0, cz, RT); vec4 T = vec4(1);
    for (int i = 0; i < 24; i++) {
      float a = float(i) / 24.0, b = float(i + 1) / 24.0; a *= a; b *= b; float t = tm * 0.5 * (a + b), dt = tm * (b - a);
      vec3 p = vec3(0, r0, 0) + d * t; float r = length(p); vec4 sR, sM, e; air(r - RG, sR, sM, e);
      vec4 s = sR + sM, st = exp(-e * dt), k1 = (1.0 - st) / e;
      L2 += T * k1 * s * sunTrans(r, dot(p, sun) / r) * 0.0795775; F += T * k1 * s; T *= st;
    }
    if (ground) { vec3 p = vec3(0, r0, 0) + d * tm; float m = dot(p, sun) / RG; L2 += T * sunTrans(RG + 0.001, m) * max(m, 0.0) * SEA_ALBEDO / PI; }
  }
  L2 /= 64.0; F /= 64.0; o = L2 / (1.0 - min(F, vec4(0.98)));
}`;

// Sky-view map: x = angle from the sun's azimuth (the sky is symmetric about it), y = sqrt(elevation / 90 deg), which packs rows at the horizon.
export const VIEW_W = 192, VIEW_H = 128;
const VIEW_FS = AIR_GLSL + /* glsl */`
uniform float uSunMu; uniform float uHighKm;
layout(location = 0) out vec4 oSky;    // all scattering but Mie single, rgb
layout(location = 1) out vec4 oMie;    // Mie single scattering without its phase function
layout(location = 2) out vec4 oNear;   // the part of oSky in front of the high cloud layer
layout(location = 3) out vec4 oTrans;  // air transmittance up to that layer
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5) / vec2(${f(VIEW_W - 1)}, ${f(VIEW_H - 1)});
  float az = uv.x * PI, el = uv.y * uv.y * 0.5 * PI, r0 = RG + 0.004; vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  vec3 sun = vec3(sqrt(1.0 - uSunMu * uSunMu), uSunMu, 0.0); float pr = phaseR(dot(d, sun));
  float th = toShell(r0, d.y, RG + uHighKm), tm = toShell(r0, d.y, RT); vec4 T = vec4(1), S = vec4(0), Mi = vec4(0);
  // Two segments, so that the layer lies exactly on a step.
  for (int seg = 0; seg < 2; seg++) {
    float t0 = seg == 0 ? 0.0 : th, len = seg == 0 ? th : tm - th; const int N = 28;
    for (int i = 0; i < N; i++) {
      float a = float(i) / float(N), b = float(i + 1) / float(N); a *= a; b *= b; float t = t0 + len * 0.5 * (a + b), dt = len * (b - a);
      vec3 p = vec3(0, r0, 0) + d * t; float r = length(p); vec4 s, m, e; airSource(r - RG, dot(p, sun) / r, s, m, e, pr);
      vec4 st = exp(-e * dt), k = T * (1.0 - st) / e; S += k * s; Mi += k * m; T *= st;
    }
    if (seg == 0) { oNear = vec4(TO_RGB * S, 1); oTrans = vec4(toRgb(T), 1); }
  }
  oSky = vec4(TO_RGB * S, 1); oMie = vec4(TO_RGB * Mi, 1);
}`;

// Mean radiance from above (x = 0) and from below (x = 1) at the height of the cumulus, their ambient light, four wavelengths. x = 2: from above without the high sheet.
const AMBIENT_FS = AIR_GLSL + /* glsl */`
uniform float uSunMu; uniform vec3 uVeil;   // uVeil: what the high sheet does: share of direct sun left, diffuse radiance per unit of level sunlight, height (km)
out vec4 o;
void main() {
  bool up = gl_FragCoord.x < 1.0 || gl_FragCoord.x > 2.0; float r0 = RG + 1.4; vec3 sun = vec3(sqrt(1.0 - uSunMu * uSunMu), uSunMu, 0.0); vec4 sum = vec4(0); float w = 0.0;
  for (int k = 0; k < 48; k++) {
    float c = (float(k) + 0.5) / 48.0, ph = 2.399963 * float(k), s = sqrt(1.0 - c * c); vec3 d = vec3(s * cos(ph), up ? c : -c, s * sin(ph));
    float disc = r0 * r0 * (d.y * d.y - 1.0) + RG * RG; bool ground = !up && disc > 0.0;
    float tm = min(ground ? -r0 * d.y - sqrt(disc) : toShell(r0, d.y, RT), 400.0), cs = dot(d, sun); vec4 T = vec4(1), L = vec4(0);
    for (int i = 0; i < 16; i++) {
      float a = float(i) / 16.0, b = float(i + 1) / 16.0; a *= a; b *= b; float t = tm * 0.5 * (a + b), dt = tm * (b - a);
      vec3 p = vec3(0, r0, 0) + d * t; float r = length(p); vec4 q, m, e; airSource(r - RG, dot(p, sun) / r, q, m, e, phaseR(cs));
      vec4 st = exp(-e * dt); L += T * (1.0 - st) / e * (q + m * min(phaseM(cs), 1.0)); T *= st;
    }
    if (ground) L += T * sunTrans(RG + 0.001, uSunMu) * max(uSunMu, 0.0) * (0.07 / PI) * (uShade.y + uShade.z);
    sum += L;
  }
  o = sum / 48.0; if (gl_FragCoord.x < 1.0) o = o * uVeil.x + sunTrans(RG + uVeil.z, uSunMu) * (max(uSunMu, 0.0) * uVeil.y / PI);
}`;

// Lookup used by everything that needs the clear sky per pixel.
export const VIEW_GLSL = /* glsl */`
uniform sampler2D uViewSky, uViewMie, uViewNear, uViewTrans; uniform vec3 uSunDir; uniform vec2 uSunFlat;
vec2 viewUv(vec3 d) {
  float el = asin(clamp(d.y, 0.0, 1.0)), l = length(d.xz), c = l > 1e-5 ? clamp(dot(d.xz, uSunFlat) / l, -1.0, 1.0) : 0.0;
  return vec2(acos(c) / PI, sqrt(el * (2.0 / PI))) * vec2(${f((VIEW_W - 1) / VIEW_W)}, ${f((VIEW_H - 1) / VIEW_H)}) + vec2(${f(0.5 / VIEW_W)}, ${f(0.5 / VIEW_H)});
}`;

export const hazeDepth = haze => 0.035 * Math.pow(28, Math.min(1, Math.max(0, haze)));   // haze 0..1 -> optical depth 0.035 (visibility about 80 km) .. 1 (4 km)

// Uniforms every shader with AIR_GLSL or VIEW_GLSL may need.
export const AIR_KEYS = ['uMie', 'uShade', 'uTransLut', 'uMultiLut', 'uSunMu', 'uHighKm', 'uSunDir', 'uSunFlat', 'uViewSky', 'uViewMie', 'uViewNear', 'uViewTrans', 'uAmbient', 'uVeil'];

export class Atmosphere {
  constructor(renderer) {
    this.renderer = renderer;
    const lut = (w, h, o) => target(w, h, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...o });
    this.trans = lut(256, 64); this.multi = lut(32, 32); this.view = lut(VIEW_W, VIEW_H, { count: 4 }); this.ambient = target(3, 1);
    const u = this.uniforms = {
      uMie: { value: 0.1 }, uShade: { value: new THREE.Vector3(1, 1, 0) }, uTransLut: { value: this.trans.texture }, uMultiLut: { value: this.multi.texture },
      uSunMu: { value: 0.5 }, uHighKm: { value: 8 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunFlat: { value: new THREE.Vector2(0, -1) },
      uViewSky: { value: this.view.textures[0] }, uViewMie: { value: this.view.textures[1] }, uViewNear: { value: this.view.textures[2] }, uViewTrans: { value: this.view.textures[3] },
      uAmbient: { value: this.ambient.texture }, uVeil: { value: new THREE.Vector3(1, 0, 8) },
    };
    this.passes = [new Pass(TRANS_FS, u), new Pass(MULTI_FS, u), new Pass(VIEW_FS, u), new Pass(AMBIENT_FS, u)];
    this.lastMie = -1;
  }
  // All tables, or one of three parts so that a change of sky can be spread over frames: 0 air, 1 sky view, 2 light on the clouds.
  render(part = -1) {
    const r = this.renderer, [a, b, c, d] = this.passes;
    if (part < 1 && this.uniforms.uMie.value !== this.lastMie) { a.render(r, this.trans); b.render(r, this.multi); this.lastMie = this.uniforms.uMie.value; }
    if (part < 0 || part === 1) c.render(r, this.view); if (part < 0 || part === 2) d.render(r, this.ambient);
  }
  dispose() { for (const t of [this.trans, this.multi, this.view, this.ambient]) t.dispose(); for (const p of this.passes) p.dispose(); }
}

// Same air on the CPU: share of sunlight left at height h (km) for a sun at sin(elevation) = mu, as linear rgb.
const spec = [0, 0, 0, 0];
export function sunTransmittance(mu, mie, out = [0, 0, 0], h = 0.002) {
  const r = RG + h, mh = -Math.sqrt(1 - RG * RG / (r * r)), m = Math.max(mu, mh), d = -r * m + Math.sqrt(r * r * (m * m - 1) + RT * RT), N = 64;
  let tr = 0, tm = 0, to = 0;
  for (let i = 0; i < N; i++) {
    const a = (i / N) ** 2, b = ((i + 1) / N) ** 2, t = d * 0.5 * (a + b), dt = d * (b - a), y = Math.sqrt(r * r + t * t + 2 * r * m * t) - RG;
    tr += Math.exp(-y / HR) * dt; tm += Math.exp(-y / HM) * dt; to += Math.max(0, 1 - Math.abs(y - 25) / 15) * dt;
  }
  const x = Math.min(1, Math.max(0, (mu - mh + SUN_RADIUS) / (2 * SUN_RADIUS))), disc = x * x * (3 - 2 * x);
  for (let i = 0; i < 4; i++) spec[i] = Math.exp(-(BR[i] * tr + mie * BM[i] * tm + BO[i] * to)) * disc;
  for (let c = 0; c < 3; c++) out[c] = Math.max(0, M[c][0] * spec[0] + M[c][1] * spec[1] + M[c][2] * spec[2] + M[c][3] * spec[3]);
  return out;
}
// Extinction of sea-level air as three effective rgb coefficients (1/m), exact at 6 km.
export function seaLevelExtinction(mie, out = [0, 0, 0]) {
  const D = 6;
  for (let i = 0; i < 4; i++) spec[i] = Math.exp(-(BR[i] + mie * BM[i]) * D);
  for (let c = 0; c < 3; c++) out[c] = -Math.log(Math.max(1e-6, M[c][0] * spec[0] + M[c][1] * spec[1] + M[c][2] * spec[2] + M[c][3] * spec[3])) / (D * 1000);
  return out;
}
export const mieFromHaze = haze => hazeDepth(haze) / HM;
