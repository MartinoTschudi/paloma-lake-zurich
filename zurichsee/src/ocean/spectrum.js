// The lake's wind waves as a spectrum. Copy of paloma-game/src/ocean/spectrum.js with shorter tiles, the seas of the lake and
// growthOf(). Pure JS, no three.js: OceanCPU (also in node) and OceanGPU read the same numbers from here.
//
// Wind sea = JONSWAP peak for wind and fetch (Hasselmann 1973), whose tail hands over to the short-wave
// saturation of Elfouhaily et al. 1997 (gravity-capillary waves driven by the friction velocity).
// Swell = a narrow separate band. Directions: Donelan-Banner spreading for the wind sea, cos^2s for the swell.
// Angles are headings as in ARCHITECTURE.md: direction = (sin a, -cos a) in (x, z).

export const GRAVITY = 9.81, SURFACE_TENSION = 0.074, WATER_DENSITY = 1000;
export const TIME_WRAP = 1200;                      // s; every frequency is a multiple of 2π/TIME_WRAP
const TAU = Math.PI * 2;
const KM = 370, CM = 0.23;                          // wavenumber and speed of the slowest gravity-capillary wave

export const omegaOf = k => Math.sqrt(GRAVITY * k + SURFACE_TENSION / WATER_DENSITY * k * k * k);
export const omegaIndex = k => Math.max(1, Math.round(omegaOf(k) * TIME_WRAP / TAU));

// Tile sizes and their fixed rotation in the world. Sizes share no small common multiple and every tile has its own
// angle, so the repeats of one never line up with those of another.
// Shorter than at sea: the longest wave of a storm on this lake is about 15 m, and the boat must feel waves down to 1 m.
export const TILE_SIZE = [112, 32.3, 13.1, 3.07];
export const TILE_ANGLE = [0.31, 1.87, -0.77, 2.63];
export const CPU_N = 64, N_MAX = 32;                // cascades 0 and 1 carry |n| < 32 only: these the CPU copies
export const QUALITY = {
  // n2, n3: highest mode number used in cascades 2 and 3. Well under N/2, or bilinear filtering shows.
  // foam: size of the foam windows in texels; mixed: number of cascades drawn as two copies, see MIX.
  low: { N: 128, n2: 40, n3: 50, foam: 256, mixed: 2, anisotropy: 1 },
  medium: { N: 256, n2: 52, n3: 105, foam: 256, mixed: 3, anisotropy: 2 },
  high: { N: 512, n2: 90, n3: 205, foam: 512, mixed: 3, anisotropy: 4 },
};
export function cascadeBands(quality = 'high') {    // [k from, k to) per cascade
  const q = QUALITY[quality], d = TILE_SIZE.map(L => TAU / L);
  const e = [0, N_MAX * d[0], N_MAX * d[1], q.n2 * d[2], q.n3 * d[3]];
  return TILE_SIZE.map((L, i) => ({ size: L, angle: TILE_ANGLE[i], dk: d[i], k0: e[i], k1: e[i + 1] }));
}

// A tile that repeats would show from a height. Cascades 0..2 are therefore drawn twice from the same tile, half a
// tile apart, and mixed as cos φ · A + sin φ · B with a phase φ that wanders across the world. A and B are
// uncorrelated, so energy stays uniform, while two places one tile apart get different mixes.
// φ = 2π g0·uv + a1 sin(2π g1·uv) + a2 sin(2π g2·uv), uv in tiles. Same constants in GLSL and here.
export const MIX = {
  shift: [0.5 - 0.073, 0.5 + 0.119],
  g: [[0.2764, 0.1713], [-0.0913, 0.1327], [0.1571, 0.0619]],
  a: [1.1, 1.3],
};

// The seas themselves are in lake-seas.js.
const DEFAULTS = { windSpeed: 5, windDir: 0, fetch: 6e3, swellHeight: 0, swellPeriod: 6, swellDir: 0, choppiness: 1, seed: 1, quality: 'high' };

// ------------------------------------------------------------------------------------------------ random phases
// A hash of (seed, cascade, mode), not a stream, so a mode keeps its phase whatever the resolution. Same in GLSL.
export function phaseHash(seed, c, nu, nv) {
  let h = Math.imul(nu + 4096, 0x9E3779B1) ^ Math.imul(nv + 4096, 0x85EBCA77) ^ Math.imul(c + 1, 0xC2B2AE3D) ^ seed;
  h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B); h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35); h ^= h >>> 16;
  return h >>> 0;
}
export const PHASE_HASH_GLSL = /* glsl */`
uint oceanHash(int seed, int c, int nu, int nv) {
  uint h = uint(nu + 4096) * 0x9E3779B1u ^ uint(nv + 4096) * 0x85EBCA77u ^ uint(c + 1) * 0xC2B2AE3Du ^ uint(seed);
  h = (h ^ (h >> 16)) * 0x85EBCA6Bu; h = (h ^ (h >> 13)) * 0xC2B2AE35u; return h ^ (h >> 16);
}`;

// ------------------------------------------------------------------------------------------------ the spectrum
const sech2 = x => { const c = Math.cosh(Math.min(x, 40)); return 1 / (c * c); };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const wrapPi = a => a - TAU * Math.round(a / TAU);

const K_SHORT = N_MAX * TAU / TILE_SIZE[1];          // where cascade 2 begins
const NK = 640, K_LO = 0.004, K_HI = 6000, DLNK = Math.log(K_HI / K_LO) / (NK - 1);   // log grid for tables and integrals
const NT = 180;

// Donelan et al. 1985 near the peak, Banner 1990 above it. Banner's fit falls to 0.4 (nearly isotropic) far above the
// peak, where it was never measured; the floor keeps the crosswind/upwind slope ratio of Cox & Munk.
function spreadBeta(r) {
  if (r < 0.56) return 1.24;
  if (r < 0.95) return 2.61 * Math.pow(r, 1.3);
  if (r < 1.6) return 2.28 * Math.pow(r, -1.3);
  return Math.max(0.62, Math.pow(10, -0.4 + 0.8393 * Math.exp(-0.567 * Math.log(r * r))));
}
// Waves running against the wind are damped by it, which sech² alone does not know.
const against = t => 1 - 0.85 * smooth(1.0, 2.4, Math.abs(t));

// Integrals over direction depend on the spreading alone, so they are tabulated once for all seas: the norm, and the
// mean of cos 2θ about the wind, from which every slope variance follows.
const SHAPE_N = 192, SHAPE_0 = 0.6, SHAPE_1 = 2.6; let shapeTable = null;
function shape() {
  if (shapeTable) return shapeTable;
  const norm = new Float64Array(SHAPE_N), second = new Float64Array(SHAPE_N), ag = new Float64Array(NT), c2 = new Float64Array(NT);
  for (let j = 0; j < NT; j++) { const t = (j + 0.5) / NT * Math.PI; ag[j] = against(t); c2[j] = Math.cos(2 * t); }
  for (let i = 0; i < SHAPE_N; i++) {
    const b = SHAPE_0 + (SHAPE_1 - SHAPE_0) * i / (SHAPE_N - 1); let n = 0, c = 0;
    for (let j = 0; j < NT; j++) { const w = sech2(b * (j + 0.5) / NT * Math.PI) * ag[j]; n += w; c += w * c2[j]; }
    norm[i] = NT / (n * TAU); second[i] = c / n;
  }
  return shapeTable = { norm, second };
}
const lookup = (t, b) => { const x = Math.min(SHAPE_N - 1.001, Math.max(0, (b - SHAPE_0) / (SHAPE_1 - SHAPE_0) * (SHAPE_N - 1))), i = x | 0; return t[i] + (t[i + 1] - t[i]) * (x - i); };

const cache = [], CACHED = 48;
export function makeSpectrum(params) {
  const p = { ...DEFAULTS, ...params };
  const key = JSON.stringify([p.windSpeed, p.windDir, p.fetch, p.swellHeight, p.swellPeriod, p.swellDir, p.choppiness, p.seed]);
  const hit = cache.find(c => c.key === key); if (hit) return hit;

  const U = Math.max(0.5, p.windSpeed), g = GRAVITY;
  // Fetch-limited growth; it stops where the peak reaches the Pierson-Moskowitz frequency.
  const X = Math.min(g * p.fetch / (U * U), Math.pow(22 / 0.877, 3));
  const wp = 22 * g / U * Math.pow(X, -1 / 3), kp = wp * wp / g, hsWind = 0.0016 * Math.sqrt(X) * U * U / g;
  const age = U * wp / g;                                                        // U/cp, 0.88 = fully grown
  // Under about 2 m/s the wind cannot overcome viscosity and waves stop growing (Kahma & Donelan 1988).
  const grows = smooth(1.0, 2.8, U);
  // Friction velocity after Wu 1982. In light air ripples stand only where a gust touches down, so cascades 2 and 3 are
  // made for the gust and the gust field in ocean-gpu.js thins them out everywhere else.
  const Ur = Math.max(U, 2.4), us = Ur * Math.sqrt((0.8 + 0.065 * Ur) * 1e-3);
  const am = 0.01 * Math.max(0, us < CM ? 1 + Math.log(us / CM) : 1 + 3 * Math.log(us / CM));

  const peakPart = k => {                                                         // k³S of JONSWAP, up to its scale
    const r = Math.sqrt(k / kp), s = r < 1 ? 0.07 : 0.09;
    const jon = Math.exp(-1.25 / (r * r * r * r)) * Math.pow(3.3, Math.exp(-((r - 1) ** 2) / (2 * s * s)));
    // The f^-5 law is measured to about 3.2 fp; above that the long-wave part dies out as in Elfouhaily.
    const R = Math.sqrt(10); return r < R ? jon : jon * r / R * Math.exp(-age / R * (r - R));
  };
  const shortPart = k => {
    const c = omegaOf(k) / k;
    return 0.5 * am * CM / c * Math.exp(-0.25 * (k / KM - 1) ** 2) * Math.exp(-1.25 * (kp / k) ** 2);
  };
  const lnk = i => K_LO * Math.exp(i * DLNK);
  const peak = new Float64Array(NK), brief = new Float64Array(NK); let m = 0, long = 0, short = 0;
  for (let i = 0; i < NK; i++) { const k = lnk(i); peak[i] = peakPart(k); brief[i] = shortPart(k); m += peak[i] / (k * k) * DLNK; if (k < 5000) { long += peak[i] * DLNK; short += brief[i] * DLNK; } }
  const alpha = (hsWind / 4) ** 2 / m;                                            // half of Phillips' constant
  // Elfouhaily tuned the short waves for old seas. For a given fetch they are scaled so that the total slope variance
  // is what Cox & Munk measured from sun glitter, within the scatter of measured short-wave spectra.
  const fit = Math.min(1.7, Math.max(0.6, (0.003 + 0.00512 * Ur - alpha * long) / Math.max(short, 1e-9)));

  // Swell: Gaussian in frequency (no tail), 7 % wide.
  const ws = TAU / p.swellPeriod, SW = 0.07 * ws, sS = 22, ms0 = (p.swellHeight / 4) ** 2 / (SW * Math.sqrt(TAU));
  const swellS = k => { const w = Math.sqrt(g * k); return ms0 * Math.exp(-((w - ws) ** 2) / (2 * SW * SW)) * 0.5 * g / w; };
  let sN = 0; for (let j = 0; j < 720; j++) sN += Math.pow(Math.abs(Math.cos((j / 720 * TAU - Math.PI) / 2)), 2 * sS) * TAU / 720;
  const swell2 = sS * (sS - 1) / ((sS + 1) * (sS + 2));                          // mean of cos 2θ for this spreading

  // On the log grid: wind part as S·k³·norm (powers of k are taken out before interpolating, or the steep tail would
  // come out too high between entries), spreading, swell, and running integrals of variance and slope variance.
  const T = { S: new Float64Array(NK), beta: new Float64Array(NK), swell: new Float64Array(NK), wind: new Float64Array(NK) }, sum = [0, 1, 2, 3, 4, 5].map(() => new Float64Array(NK)), table = shape();
  for (let i = 0; i < NK; i++) {
    const k = lnk(i), b = spreadBeta(Math.sqrt(k / kp)); T.S[i] = (alpha * peak[i] + fit * brief[i]) / (k * k * k); T.beta[i] = b; T.swell[i] = swellS(k); T.wind[i] = T.S[i] * k * k * k * lookup(table.norm, b);
    const w = T.S[i] * k, c = lookup(table.second, b), q = T.swell[i] * k; sum[0][i] = w; sum[1][i] = w * c; sum[2][i] = w * k * k; sum[3][i] = w * k * k * c; sum[4][i] = q; sum[5][i] = q * k * k;
  }
  const run = sum.map(v => { const o = new Float64Array(NK); for (let i = 1; i < NK; i++) o[i] = o[i - 1] + 0.5 * (v[i - 1] + v[i]) * DLNK; return o; });
  const lnLo = Math.log(K_LO), upTo = (n, k) => { const x = Math.min(NK - 1.001, Math.max(0, (Math.log(k) - lnLo) / DLNK)), i = x | 0, f = x - i, v = sum[n]; return run[n][i] + DLNK * f * (v[i] + 0.5 * f * (v[i + 1] - v[i])); };

  // Variance density over the (kx, kz) plane, m² per (rad/m)², of the wave with wavevector k·(dx, dz).
  const ux = Math.sin(p.windDir), uz = -Math.cos(p.windDir), vx = Math.sin(p.swellDir), vz = -Math.cos(p.swellDir);
  const densityAt = (k, dx, dz) => {
    const x = Math.min(NK - 1.001, Math.max(0, (Math.log(k) - lnLo) / DLNK)), i = x | 0, f = x - i, k2 = k * k;
    const t = Math.abs(Math.atan2(ux * dz - uz * dx, ux * dx + uz * dz)), e = Math.exp(-(T.beta[i] + (T.beta[i + 1] - T.beta[i]) * f) * t), s = 2 * e / (1 + e * e);
    const wind = (k < K_SHORT ? grows : 1) * (T.wind[i] + (T.wind[i + 1] - T.wind[i]) * f) / (k2 * k2) * s * s * against(t);
    const sw = T.swell[i] + (T.swell[i + 1] - T.swell[i]) * f;
    return sw > 1e-14 ? wind + sw / k * Math.pow(Math.max(0, 0.5 + 0.5 * (vx * dx + vz * dz)), sS) / sN : wind;
  };

  const spec = {
    key, params: p, U, kp, wp, hsWind, densityAt, density: (k, heading) => densityAt(k, Math.sin(heading), -Math.cos(heading)),
    S: k => { const x = Math.min(NK - 1.001, Math.max(0, (Math.log(k) - lnLo) / DLNK)), i = x | 0; return T.S[i] * (lnk(i) / k) ** 3 + T.swell[i]; },
    // Slope variance tensor (sxx, szz, sxz in world axes) and height variance of the band k0..k1
    band(k0, k1) {
      const cut = Math.min(k1, Math.max(k0, K_SHORT)), part = n => grows * (upTo(n, cut) - upTo(n, k0)) + upTo(n, k1) - upTo(n, cut), w = part(2), c = part(3), q = upTo(5, k1) - upTo(5, k0), r = q * swell2;
      const c2 = c * Math.cos(2 * p.windDir) + r * Math.cos(2 * p.swellDir), s2 = c * Math.sin(2 * p.windDir) + r * Math.sin(2 * p.swellDir), up = c + r * Math.cos(2 * (p.swellDir - p.windDir)), all = w + q;
      return { m0: part(0) + upTo(4, k1) - upTo(4, k0), xx: 0.5 * (all - c2), zz: 0.5 * (all + c2), xz: -0.5 * s2, up: 0.5 * (all + up), cross: 0.5 * (all - up) };
    },
  };
  const all = spec.band(K_LO, 5000);
  spec.stats = { hs: 4 * Math.sqrt(all.m0), hsWind, tp: TAU / wp, lp: TAU / kp, mss: all.xx + all.zz, mssUp: all.up, mssCross: all.cross, shortFit: fit,
    coxMunk: 0.003 + 0.00512 * p.windSpeed, monahan: 3.84e-6 * Math.pow(p.windSpeed, 3.41) };
  cache.push(spec); if (cache.length > CACHED) cache.shift();
  return spec;
}

// How the waves of each cascade grow with fetch: amplitude of cascade c at s = 2^-level, s = sqrt(fetch / the fetch of the sea), against
// the full sea. Read off spectra with 1, 1/4, 1/16 ... of the fetch: the peak moves to shorter waves in short fetch, so the long
// cascades fall off fast and the ripples hardly at all. w: angular frequency that stands for each cascade, for the shallow-water limit.
export const GROWTH_LEVELS = 5;
export function growthOf(params) {
  const spec = makeSpectrum(params); if (spec.growth) return spec.growth; const w = [], table = [], bands = cascadeBands().map(b => [Math.max(b.k0, 0.006), b.k1]);
  for (let l = 0; l < GROWTH_LEVELS; l++) { const s = l ? makeSpectrum({ ...params, fetch: spec.params.fetch / 4 ** l }) : spec; table.push(bands.map(([a, b]) => { const full = spec.band(a, b).m0; return full > 1e-12 ? Math.min(1, Math.sqrt(s.band(a, b).m0 / full)) : 1; })); }
  for (const [k0, k1] of bands) { let m = 0, mw = 0; for (let i = 0, n = 24, k = k0, r = Math.pow(k1 / k0, 1 / n); i < n; i++, k *= r) { const e = spec.band(k, k * r).m0; m += e; mw += e * omegaOf(k * Math.sqrt(r)); } w.push(m > 1e-12 ? mw / m : omegaOf(Math.sqrt(k0 * k1))); }
  return spec.growth = { table, w };
}

// ------------------------------------------------------------------------------------------------ discrete modes
// Mode (nu, nv) of a tile has the world wavevector dk·(nu·(cos a, sin a) + nv·(-sin a, cos a)).
// Cascades 0 and 1 are made here for both copies: RGBA per mode = amplitude·cos φ, amplitude·sin φ, frequency index, 0.
export const MODE_FLOATS = CPU_N * CPU_N * 2 * 4;
export function makeModes(spec) {
  while (stepModes(spec));                           // both copies ask for the same sea: the result stays with it
  return spec.modes;
}
// One slice of that work, about a millisecond; true while there is more to do.
const SLICE_ROWS = 12;
export function stepModes(spec) {
  if (spec.modes) return false;
  const job = spec.job ??= { out: new Float32Array(MODE_FLOATS), c: 0, nv: -N_MAX }, out = job.out, c = job.c, seed = spec.params.seed | 0;
  const { dk, angle, k0, k1 } = cascadeBands()[c], ca = Math.cos(angle), sa = Math.sin(angle), end = Math.min(N_MAX, job.nv + SLICE_ROWS);
  for (let nv = job.nv; nv < end; nv++) for (let nu = -N_MAX; nu < N_MAX; nu++) {
    const k = dk * Math.hypot(nu, nv); if (!(nu || nv) || k >= k1) continue;
    // Average the spectrum over the mode's cell: the peak and the swell are only a few cells wide.
    const m = k < 9 * dk ? 8 : 3; let e = 0;
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      const u = nu + (i + 0.5) / m - 0.5, v = nv + (j + 0.5) / m - 0.5, l = Math.sqrt(u * u + v * v), q = dk * l; if (q < k0 || l < 0.3) continue;
      e += spec.densityAt(q, (u * ca - v * sa) / l, (u * sa + v * ca) / l);
    }
    const a = Math.sqrt(2 * e / (m * m)) * dk, ph = phaseHash(seed, c, nu, nv) / 4294967296 * TAU;
    const o = (c * CPU_N * CPU_N + (nv & (CPU_N - 1)) * CPU_N + (nu & (CPU_N - 1))) * 4;
    out[o] = a * Math.cos(ph); out[o + 1] = a * Math.sin(ph); out[o + 2] = omegaIndex(k);
  }
  job.nv = end; if (end === N_MAX) { job.nv = -N_MAX; job.c++; }
  if (job.c === 2) { spec.modes = out; spec.job = null; return false; }
  return true;
}
// Frequency index of every mode of cascades 0 and 1. The same in all seas.
let frequencies = null;
export function modeFrequencies() {
  if (frequencies) return frequencies; const out = new Float32Array(CPU_N * CPU_N * 2), b = cascadeBands();
  for (let c = 0; c < 2; c++) for (let nv = -N_MAX; nv < N_MAX; nv++) for (let nu = -N_MAX; nu < N_MAX; nu++) if (nu || nv) out[c * CPU_N * CPU_N + (nv & (CPU_N - 1)) * CPU_N + (nu & (CPU_N - 1))] = omegaIndex(b[c].dk * Math.hypot(nu, nv));
  return frequencies = out;
}
// Cascades 2 and 3 have a hundred thousand modes, so the GPU makes them from this table: sqrt(2·density)·k² over
// (ln k, heading). Taking k² out leaves a smooth function that bilinear interpolation follows to 0.1 %.
export const TABLE = { nk: 64, nt: 96, k0: 2.5, k1: 400 };
export function makeTable(spec) {
  if (spec.table) return spec.table;
  const { nk, nt, k0, k1 } = TABLE, out = new Float32Array(nk * nt);
  for (let j = 0; j < nt; j++) for (let i = 0; i < nk; i++) {
    const k = k0 * Math.pow(k1 / k0, i / (nk - 1)); out[j * nk + i] = Math.sqrt(2 * spec.density(k, j / nt * TAU)) * k * k;
  }
  return spec.table = out;
}

// Prepares a sea so that a later setSea costs nothing. One slice per call; true while there is more to do.
export function stepSea(params) {
  const spec = makeSpectrum(params); if (stepModes(spec)) return true;
  if (!spec.table) { makeTable(spec); return true; }
  return false;
}

// ------------------------------------------------------------------------------------------------ changing seas
// One sea turning into the next. Each copy of the ocean owns one of these. How far the change has come depends on the
// time alone, so both copies are always at the same point and the CPU copy can work ahead. Phases belong to the seed,
// so only amplitudes move and no crest jumps.
export class SeaState {
  constructor(short = false) { this.short = short; this.target = null; this.from = null; this.time = null; this.start = 0; this.seconds = 0; this.version = 0; this.values = new Float64Array(8); }
  set(params, seconds = 0) {
    const spec = makeSpectrum(params), p = spec.params, first = !this.target;
    const to = { spec, modes: makeModes(spec), table: this.short ? makeTable(spec) : null, values: Float64Array.of(p.windSpeed * Math.sin(p.windDir), -p.windSpeed * Math.cos(p.windDir), p.choppiness, spec.stats.hs, spec.stats.monahan, 0, 0, 0) };
    if (first || !(seconds > 0) || this.time === null) this.from = null;
    else {                                           // start from what is there now, which may itself be half way between two seas
      const e = this.share(this.time), f = this.from, t = this.target, mix = (a, b) => { if (!b || !f || e >= 1) return b; const o = b.slice(); for (let i = 0; i < o.length; i++) o[i] = a[i] + (b[i] - a[i]) * e; return o; };
      this.from = { modes: mix(f?.modes, t.modes), table: mix(f?.table, t.table), values: mix(f?.values, t.values) }; this.start = this.time; this.seconds = seconds;
    }
    this.target = to; this.version++; this.values.set(this.from ? this.from.values : to.values);
  }
  // Share of the new sea at a time: 0 the old one, 1 the new one. The time may wrap.
  share(time) {
    if (!this.from) return 1;
    let d = time - this.start; d -= TIME_WRAP * Math.round(d / TIME_WRAP); const x = Math.min(1, Math.max(0, d / this.seconds)); return x * x * (3 - 2 * x);
  }
  advance(time) {                                    // returns the share
    const e = this.share(time), f = this.from, t = this.target; this.time = time; if (!t) return 1;
    if (!f) this.values.set(t.values); else for (let i = 0; i < 8; i++) this.values[i] = f.values[i] + (t.values[i] - f.values[i]) * e;
    if (e >= 1) this.from = null;
    return e;
  }
}
