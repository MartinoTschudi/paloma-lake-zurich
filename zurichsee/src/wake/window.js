// Copy of paloma-game/src/wake/window.js for the lake. New: a picture of the shore per window (uShore); waves that reach the land are
// taken out there, or they would run under it and come up again behind an island or a mole.
//
// Periodic windows of the linear free-surface solver, side by side in one texture.
//
// State per grid point: surface height h, surface potential phi and the horizontal displacement D of the last step.
// A step is a kick (the boat's pressure, turbulence, sponge and breaking act in real space) followed by an exact drift:
// every wave number turns by its own omega dt, so dispersion has no error at any time step. h and phi are real, so they
// travel as one complex field h + i phi through a single transform.
// Because the drift is exact the two halves of a step may lie in two frames: kick and forward transform in one, drift and
// inverse transform in the next. Each frame then does half the work and the result still stands at the right time.
import { FFT } from '../../../src/wake/fft.js';
import { Program, ROUND_HALF, STORE, fract } from '../../../src/wake/gpu.js';

const G = 9.81, SIGMA_RHO = 7.4e-5;      // surface tension over density, m^3/s^2
export const POSES = 6;                   // places along the boat's way at which the hull presses on the water in one step

// Kick. `rel` is the position relative to the window's centre: the window is anchored to the world and wraps around,
// so a texel keeps its place in the sea and only its distance to the moving centre changes.
const SOURCE_FS = /* glsl */`
uniform sampler2D uS, uP, uLow; uniform sampler2DArray uNear, uFoam; uniform sampler2D uNoise;
#ifdef SHORE
uniform sampler2D uShore;            // distance to the shore, m, on this window
#endif
uniform ivec4 uAt; uniform vec4 uWin, uC; uniform vec2 uSponge;            // At: corner in the texture, n; Win: size, dt, kick, texel; C: centre in uv
uniform vec4 uPose[${POSES}]; uniform vec4 uGrid; uniform ivec2 uCells; uniform vec4 uBlur; uniform float uLowHalf;
uniform vec4 uNearMap; uniform vec4 uFoamMap; uniform vec4 uChurn, uChurnOff;
layout(location = 0) out vec4 outColor;
float cell(ivec2 i) { return i.x < 0 || i.y < 0 || i.x >= uCells.x || i.y >= uCells.y ? 0.0 : texelFetch(uP, i, 0).r; }
#ifndef FAR
// Pressure (x) and footprint (y) of the hull, blurred to what the grid carries: 5 x 5 points under a Gaussian.
vec2 press(vec2 b) {
  vec2 s = vec2(0.0); vec2 lo = (b - uGrid.xy + uBlur.x * 2.0) * uGrid.zw, hi = (b - uGrid.xy - uBlur.x * 2.0) * uGrid.zw; if (min(lo.x, lo.y) < 0.0 || hi.x > float(uCells.x) || hi.y > float(uCells.y)) return s;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    vec2 g = (b + vec2(i, j) * uBlur.x - uGrid.xy) * uGrid.zw - 0.5, f = fract(g); ivec2 k = ivec2(floor(g));
    vec4 v = vec4(cell(k), cell(k + ivec2(1, 0)), cell(k + ivec2(0, 1)), cell(k + 1)), w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y); float W = (i == 0 ? uBlur.y : abs(i) == 1 ? uBlur.z : uBlur.w) * (j == 0 ? uBlur.y : abs(j) == 1 ? uBlur.z : uBlur.w);
    s += W * vec2(dot(v, w), dot(step(1.0, v), w)); }
  return s;
}
#endif
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) - uAt.xy; int N = uAt.z; vec4 s = texelFetch(uS, uAt.xy + c, 0);
  vec2 uv = (vec2(c) + 0.5) / float(N), q = uv - uC.xy; q -= floor(q + 0.5); vec2 rel = q * uWin.x; float dt = uWin.y, foot = 0.0, p = 0.0;
  // The state lives on the particles at rest; the hull presses on them where they are now.
  vec2 x = rel + s.zw; float reach = distance(x, uPose[${POSES - 1}].xy);
#ifdef FAR
  if (reach < uLowHalf * 1.5) {
    // both windows must see the hull at the same place, or their shares of the pressure would not add up; the near picture holds both
    vec2 inNear = abs(rel - uNearMap.zw) * uNearMap.y; if (max(inNear.x, inNear.y) < 0.42) x = rel + textureLod(uNear, vec3(rel * uNearMap.y + uC.zw, 0.0), 0.0).xz;
#else
  if (reach < ${'REACH'}) {
#ifdef NEAR
    x = rel + texelFetch(uNear, ivec3(c, 0), 0).xz;
#endif
#endif
    for (int i = 0; i < ${POSES}; i++) {
      vec2 d = x - uPose[i].xy, b = vec2(d.x * uPose[i].z + d.y * uPose[i].w, d.y * uPose[i].z - d.x * uPose[i].w);
#ifndef FAR
      vec2 f = press(b); p += f.x; foot += f.y;
#endif
#if defined(FAR) || defined(SPLIT)
      vec2 t = b / (2.0 * uLowHalf) + 0.5, a = step(vec2(0.0), t) * step(t, vec2(1.0)); p ${'SIGN'}= textureLod(uLow, t, 0.0).r * a.x * a.y;
#endif
    }
    p /= ${POSES.toFixed(1)}; foot /= ${POSES.toFixed(1)};
  }
  vec2 a = s.xy;
#ifdef NEAR
  // Breaking: where the surface folds or gets too steep, an eddy viscosity as in a spilling breaker takes the energy out.
  vec4 sl = texelFetch(uNear, ivec3(c, 1), 0); float brk = max(smoothstep(0.66, 0.36, sl.w), smoothstep(0.42, 0.75, length(sl.xy)));
  vec2 fq = rel * uFoamMap.z + uFoamMap.xy; vec2 fo = textureLod(uFoam, vec3(fq, 0.0), 0.0).ba;                             // calmed water, churn
  float churn = fo.y * fo.y, nu = 0.16 * brk + 0.0025 * churn + 0.0005 * fo.x;                                             // m^2/s
  if (nu > 2e-5) {
    float m = min(nu * dt / (uWin.w * uWin.w), 0.2); ivec2 M = ivec2(N - 1);
    #define T(i, j) texelFetch(uS, uAt.xy + ((c + ivec2(i, j)) & M), 0).xy
    a += m * (T(1, 0) + T(-1, 0) + T(0, 1) + T(0, -1) - 4.0 * a);
  }
  // One cell a step carries far too little on a fine grid, so the breaker itself reaches over a fixed distance whatever the grid.
  if (brk > 0.01) { int r = clamp(int(0.13 / uWin.w + 0.5), 1, 8); ivec2 M = ivec2(N - 1); float m = 0.2 * brk * min(1.0, dt * 60.0); a += m * (T(r, 0) + T(-r, 0) + T(0, r) + T(0, -r) - 4.0 * a); }
  // Boils: the turbulence of propeller and transom presses on the surface from below, zero on average, eddies 0.1 to 0.6 m.
  if (churn > 1e-3) {
    vec2 xi = textureLod(uFoam, vec3(fq, 1.0), 0.0).xy; vec4 e1 = textureLod(uNoise, (rel - xi) * uChurn.x + uChurnOff.xy, 0.0), e2 = textureLod(uNoise, ((rel - xi) * uChurn.y).yx + uChurnOff.zw, 0.0);
    a.y -= dt * churn * uChurn.z * 0.7 * (e1.z + e2.w) * (1.0 - min(foot, 1.0));
  }
#endif
  a.y -= p * uWin.z;
#ifdef GHOST
  // The boat's own near field only: the water forgets as soon as it leaves the hull.
  vec2 d = x - uPose[${POSES - 1}].xy, b = abs(vec2(d.x * uPose[${POSES - 1}].z + d.y * uPose[${POSES - 1}].w, d.y * uPose[${POSES - 1}].z - d.x * uPose[${POSES - 1}].w)) - vec2(1.0, 2.5);
  float away = length(max(b, 0.0)); a *= exp(-dt * (0.12 + uSponge.y * smoothstep(0.8, 6.0, away)));
#else
  vec2 e = smoothstep(vec2(uSponge.x), vec2(1.0), abs(q) * 2.0); a *= exp(-dt * uSponge.y * (e.x + e.y));
#endif
#ifdef SHORE
  a *= exp(-dt * 14.0 * smoothstep(0.8, -1.5, textureLod(uShore, uv, 0.0).r));
#endif
  outColor = store(vec4(a, 0.0, 0.0));
}`;

// Drift in Fourier space. z = h + i phi; H and Phi come apart through the value at -k. Also makes the horizontal
// displacement D = i k/|k| h, which in linear theory is exactly how far the particles have moved.
const DRIFT_FS = /* glsl */`
uniform sampler2D uZ; uniform ivec4 uAt; uniform vec4 uK; uniform float uDt;      // K: step of the wave number, viscosity, cut, longest
layout(location = 0) out vec4 outColor;
void main() {
  int N = uAt.z; ivec2 c = ivec2(gl_FragCoord.xy) - uAt.xy, h = ivec2(N / 2);
  if (c == ivec2(0) || c.x == h.x || c.y == h.y) { outColor = vec4(0.0); return; }        // no mean level, no lone Nyquist waves
  vec2 k = vec2(c - ivec2(greaterThan(c, h)) * N) * uK.x; float K = length(k), w = sqrt(${G} * K + ${SIGMA_RHO} * K * K * K);
  vec2 z = texelFetch(uZ, uAt.xy + c, 0).xy, m = texelFetch(uZ, uAt.xy + ((N - c) & (N - 1)), 0).xy;
  vec2 H = 0.5 * vec2(z.x + m.x, z.y - m.y), P = 0.5 * vec2(z.y + m.y, m.x - z.x);
  float t = w * uDt, cs = cos(t), sn = sin(t), f = K / uK.z; f *= f; f *= f;
  // Eddy viscosity and a wall before the grid ends. Waves too long for the near window belong to the far one, so here they are braked;
  // only their motion is, so that water pressed down by a boat at rest still finds its true level.
  float damp = exp(-uDt * (2.0 * uK.y * K * K + 14.0 * f * f)), brake = uK.w > 0.0 ? exp(-uDt * 3.0 * (1.0 - smoothstep(0.5 * uK.w, uK.w, K))) : 1.0;
  vec2 H1 = (H * cs + P * (K / w * sn)) * damp, P1 = (P * cs - H * (w / K * sn)) * damp * brake;
  vec2 d = vec2(-k.y, k.x) / K;
  outColor = store(vec4(H1.x - P1.y, H1.y + P1.x, d.x * H1.x - d.y * H1.y, d.x * H1.y + d.y * H1.x));
}`;

// What the water shader and the other passes see. Layer 0: dx, height, dz. Layer 1: slope x, slope z, slope^2, Jacobian.
// Slope of the surface as it stands in the world: the particles have moved, so divide by how far they spread (Jacobian).
// The near picture holds the long waves of the far window as well, so inside it one look is enough. They are read through a cubic
// B-spline, because their grid is coarse and its cells would show in reflections.
const OUT_FS = /* glsl */`
uniform sampler2D uS; uniform sampler2DArray uFar; uniform ivec4 uAt; uniform vec2 uC; uniform float uInv; uniform vec4 uFarMap;
layout(location = 0) out vec4 outDisp; layout(location = 1) out vec4 outSlope;
#ifdef SPLIT
vec4 smooth4(vec2 uv, float layer) {
  float n = uFarMap.w; vec2 p = uv * n - 0.5, i = floor(p), f = p - i, g = 1.0 - f;
  vec2 w0 = g * g * g / 6.0, w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f), w2 = 2.0 / 3.0 - 0.5 * g * g * (2.0 - g), w3 = f * f * f / 6.0, a = w0 + w1, b = w2 + w3, ua = (i - 0.5 + w1 / a) / n, ub = (i + 1.5 + w3 / b) / n;
  return a.y * (a.x * textureLod(uFar, vec3(ua, layer), 0.0) + b.x * textureLod(uFar, vec3(ub.x, ua.y, layer), 0.0)) + b.y * (a.x * textureLod(uFar, vec3(ua.x, ub.y, layer), 0.0) + b.x * textureLod(uFar, vec3(ub, layer), 0.0));
}
#endif
void main() {
  int N = uAt.z; ivec2 c = ivec2(gl_FragCoord.xy), M = ivec2(N - 1); vec2 q = (vec2(c) + 0.5) / float(N) - uC; q -= floor(q + 0.5); vec2 e = smoothstep(vec2(0.97), vec2(0.84), abs(q) * 2.0); float mask = e.x * e.y;
  #define T(x, y) texelFetch(uS, uAt.xy + ((c + ivec2(x, y)) & M), 0).xzw
  vec3 s = T(0, 0), dx = (8.0 * (T(1, 0) - T(-1, 0)) - T(2, 0) + T(-2, 0)) * uInv, dz = (8.0 * (T(0, 1) - T(0, -1)) - T(0, 2) + T(0, -2)) * uInv;
  float a = 1.0 + dx.y, d = 1.0 + dz.z, J = a * d - dx.z * dz.y, j = max(J, 0.3); vec2 g = vec2(dx.x * d - dz.x * dx.z, dz.x * a - dx.x * dz.y) / j;
  g /= sqrt(1.0 + dot(g, g) * 0.35);                                                       // water does not stand steeper than it can
  vec3 disp = s.yxz * mask; g *= mask; J = 1.0 + (J - 1.0) * mask;
#ifdef SPLIT
  vec2 fu = q * uFarMap.z + uFarMap.xy; disp += smooth4(fu, 0.0).xyz; vec4 fs = smooth4(fu, 1.0); g += fs.xy; J += fs.w - 1.0;
#endif
  outDisp = vec4(disp, 0.0); outSlope = vec4(g, dot(g, g), J);
}`;

const CLEAR_FS = 'layout(location = 0) out vec4 a; void main() { a = vec4(0.0); }';
const CALM_FS = 'layout(location = 0) out vec4 a; layout(location = 1) out vec4 b; void main() { a = vec4(0.0); b = vec4(0.0, 0.0, 0.0, 1.0); }';

export class Windows {
  // spec: {near: {size, radices, levels}, far or null, ghost: {size, radices}}; cross: [long, short]; full: 32-bit targets can be drawn into
  constructor(gpu, spec, { full = true, half = [true, true], cross, anisotropy = 1, shore = false }) {
    this.shore = shore;
    this.gpu = gpu; this.split = !!spec.far; const list = this.list = []; let x = 0;
    for (const kind of ['near', 'far', 'ghost']) { const s = spec[kind]; if (!s) continue; const n = s.radices.reduce((a, b) => a * b, 1), w = this[kind] = { kind, size: s.size, n, dx: s.size / n, radices: s.radices, x: 0, y: 0, center: { x: 0, z: 0 } };
      if (kind === 'near') x = n; else if (kind === 'far') { w.x = x; w.y = 0; } else { w.x = x; w.y = this.far && this.far.n + n <= this.near.n ? this.far.n : 0; if (this.far && !w.y) w.x += this.far.n; } list.push(w); }
    const W = Math.max(...list.map(w => w.x + w.n)), H = Math.max(...list.map(w => w.y + w.n)); this.w = W; this.h = H; if (!full) half = [true, true];
    this.s = gpu.target(W, H, full ? 'RGBA32F' : 'RGBA16F'); const a = half[0] ? 'RG16F' : 'RG32F', b = half[1] ? 'RGBA16F' : 'RGBA32F'; this.a = gpu.target(W, H, a); this.b = gpu.target(W, H, a); this.t = gpu.target(W, H, b); this.u = gpu.target(W, H, b);
    this.fft = new FFT(gpu, list, half); const nu = half[0] || half[1] ? (full ? 1e-3 : 3e-3) : 6e-4, store = half[0] ? ROUND_HALF : STORE, S = ['uS', 'uP', 'uLow', 'uNear', 'uFoam', 'uNoise', 'uShore'];
    for (const w of list) {
      const long = w.kind === 'near' && spec.far ? 2 * Math.PI / (1.5 * cross[0]) : -1; w.k = [2 * Math.PI / w.size, nu, Math.PI / w.dx, long]; w.sigma = (w.kind === 'ghost' ? 0.6 : 0.85) * w.dx; const e = d => Math.exp(-0.5 * (0.9 * d) ** 2), sum = e(0) + 2 * e(1) + 2 * e(2); w.blur = [0.9 * w.sigma, e(0) / sum, e(1) / sum, e(2) / sum]; w.poses = new Float32Array(4 * POSES);
      w.source = new Program(gpu, `${shore ? '#define SHORE\n' : ''}#define ${w.kind.toUpperCase()}\n${spec.far && w.kind === 'near' ? '#define SPLIT\n' : ''}${store}` + SOURCE_FS.replace('REACH', spec.far && w.kind === 'near' ? 'uLowHalf * 1.5' : '6.0').replace('SIGN', w.kind === 'far' ? '+' : '-'), S);
      if (w.kind !== 'ghost') { w.out = gpu.array(w.n, 2, spec[w.kind].levels, anisotropy); w.output = new Program(gpu, (spec.far && w.kind === 'near' ? '#define SPLIT\n' : '') + OUT_FS, ['uS', 'uFar']); }
    }
    this.driftPass = new Program(gpu, (half[1] ? ROUND_HALF : STORE) + DRIFT_FS, ['uZ']); this.clearPass = new Program(gpu, CLEAR_FS); this.calmPass = new Program(gpu, CALM_FS);
  }
  clear() { const g = this.gpu; g.into(this.s.frame, 0, 0, this.w, this.h); this.clearPass.use(); g.draw(); for (const w of this.list) if (w.out) { g.into(w.out.frame, 0, 0, w.n, w.n); this.calmPass.use(); g.draw(); g.mips(w.out); } }

  // First half of a step. kick: seconds of pressure; dt: seconds of friction; leave: speed at which water leaves the windows, m/s. Poses and centres must be set.
  kick(dt, kick, leave, maps, foam, noise, extra) {
    const g = this.gpu, gl = g.gl, near = this.near; g.bind(0, this.s.tex); g.bind(1, maps.p.tex); if (maps.low) g.bind(2, maps.low.tex); g.bind(3, near.out.tex, true); g.bind(4, foam.tex, true); g.bind(5, noise);
    for (const w of this.list) {
      if (this.shore) g.bind(6, w.shoreTex); const p = w.source.use(), c = w.center, width = 0.5 * w.size * 0.4; if (w === near) g.into(this.a.frame, w.x, w.y, w.n, w.n); else gl.viewport(w.x, w.y, w.n, w.n);
      p.i4('uAt', w.x, w.y, w.n, 0).f4('uWin', w.size, dt, kick / 1000, w.dx).f2('uSponge', 0.6, w.kind === 'ghost' ? 1.5 + leave : 14 * (leave + 1.5) / width).v4('uPose', w.poses).f('uLowHalf', maps.half);
      const o = near.center; p.f4('uC', fract(c.x / w.size), fract(c.z / w.size), fract(c.x / near.size), fract(c.z / near.size));
      if (w.kind === 'far') p.f4('uNearMap', 0, 1 / near.size, o.x - c.x, o.z - c.z);
      else { p.f4('uGrid', ...maps.grid).f4('uBlur', ...w.blur); gl.uniform2i(p.loc('uCells'), maps.cells[0], maps.cells[1]); }
      if (w === near) p.f4('uFoamMap', extra.foam[0], extra.foam[1], extra.foam[2], 0).v4('uChurn', extra.churn).v4('uChurnOff', extra.churnOff);
      g.draw();
    }
    this.z = this.fft.run(this.a, this.b, -1, 2);
  }
  // Second half: turn every wave by the time since the state was last whole, and go back to real space.
  drift(dt) {
    const g = this.gpu, p = this.driftPass; g.bind(0, this.z.tex); g.into(this.t.frame, 0, 0, this.w, this.h); p.use().f('uDt', dt);
    for (const w of this.list) { g.gl.viewport(w.x, w.y, w.n, w.n); p.i4('uAt', w.x, w.y, w.n, 0).f4('uK', ...w.k); g.draw(); }
    this.fft.run(this.t, this.u, 1, 4, this.s); this.output();
  }
  output() {
    const g = this.gpu; for (const w of this.split ? [this.far, this.near] : [this.near]) {
      const p = w.output.use(), c = w.center, f = this.far; g.into(w.out.frame, 0, 0, w.n, w.n); g.bind(0, this.s.tex); if (w !== f && f) g.bind(1, f.out.tex, true);
      p.i4('uAt', w.x, w.y, w.n, 0).f2('uC', fract(c.x / w.size), fract(c.z / w.size)).f('uInv', 1 / (12 * w.dx)); if (w !== f && f) p.f4('uFarMap', fract(c.x / f.size), fract(c.z / f.size), w.size / f.size, f.n); g.draw(); if (w === f) g.mips(w.out); }
    g.mips(this.near.out);
  }
  dispose() { for (const w of this.list) w.out?.target.dispose(); }
}
