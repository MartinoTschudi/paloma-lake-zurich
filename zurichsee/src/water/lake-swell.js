// S(x, z): how much of the full sea a place on the lake gets. One set of numbers and one formula for CPU and GPU.
//
// Four real effects, each from a textbook formula:
//   fetch    waves grow with the open water upwind (JONSWAP); effective fetch = mean over 80 degrees around the wind (Saville 1954),
//            swept over a 50 m grid of the whole lake when the wind changes. Short fetch also means shorter waves, so each FFT
//            cascade has its own growth curve (growthOf in ocean/spectrum.js).
//   depth    long waves feel the bed first: factor of Kitaigorodskii 1975 as used in the TMA spectrum, per cascade.
//   breaking no wave stands higher than about half the depth of the water.
//   lap      what is left at the edge runs up the beach as small, evenly spaced waves parallel to the shore.
// The bed and the distance to the shore come from the lake map: lakeAt() on the GPU, bed() and shore() on the CPU.
import * as THREE from 'three';
import { BOX } from '../lake/place.js';
import { SeaState, growthOf, GROWTH_LEVELS, TIME_WRAP } from '../ocean/spectrum.js';

const TAU = Math.PI * 2, G = 9.81, RAYS = 9, SPREAD = 40 * Math.PI / 180;      // rays and half angle of the effective fetch
const CELL = 50, OVER = 3;                          // m; cells by which the water's fetch is carried on under the land, so that the shore itself reads right
const BREAK = 0.5;                                  // highest wave a depth carries, share of the depth
const LAP_TURNS = 630, LAP_K = 2.4;                 // period 1200 s / 630 = 1.9 s; rad per m of distance to the shore
const LAP_SHARE = 0.16, LAP_LEAST = 0.003, LAP_MOST = 0.045;     // amplitude at the shore: share of the significant height there, m, m
const LAP_WIND = [0.21, 0.13, -0.09, 0.27];         // rad/m: two slow waves along the shore that keep the lap from coming in as one line
export const SHORE_ZONE = 26;                       // m from the shore within which the lap is looked at
const f1 = x => { const s = String(+x.toPrecision(8)); return /[.e]/.test(s) ? s : s + '.0'; };

export const lakeSwellGLSL = /* glsl */`
uniform sampler2D uLakeSwell;             // sqrt(fetch / fetch of the full sea) under the old wind (r) and the new one (g)
uniform vec4 uLakeSwellMap;               // offset, 1 / size of the map
uniform vec4 uLakeSwellGrow[${GROWTH_LEVELS}];          // amplitude of the four cascades at s = 1, 1/2, 1/4 ...
uniform vec4 uLakeSwellOmega;             // angular frequency of each cascade / sqrt(g)
uniform vec4 uLakeSwellSea;               // significant height, fetch of the full sea, share of the new wind, phase of the lap
uniform vec2 uLakeSwellLap;               // phases along the shore at the origin
float lakeFetchShare(vec2 p) { vec2 t = textureLod(uLakeSwell, p * uLakeSwellMap.zw + uLakeSwellMap.xy, 0.0).rg; return mix(t.x, t.y, uLakeSwellSea.z); }
// Factor on the amplitude of each cascade. lake: bed y, distance to the shore, share of the full wave height, fetch in m.
vec4 lakeWaves(vec2 p, out vec4 lake) {
  vec2 at = lakeAt(p); float s = lakeFetchShare(p), depth = max(-at.x, 0.0), l = min(-log2(max(s, 1e-3)), ${f1(GROWTH_LEVELS - 1.001)}); int i = int(l);
  vec4 g = mix(uLakeSwellGrow[i], uLakeSwellGrow[i + 1], l - float(i)), h = uLakeSwellOmega * sqrt(depth), r = max(2.0 - h, 0.0);
  g *= sqrt(mix(0.5 * h * h, 1.0 - 0.5 * r * r, step(1.0, h)));
  vec4 most = vec4(1.0, 1.0, 3.0, 20.0) * (${f1(BREAK)} * depth / (uLakeSwellSea.x * s + 1e-3)); most *= most; g *= sqrt(most / sqrt(1.0 + most * most));
  lake = vec4(at, s * sqrt(most.x / sqrt(1.0 + most.x * most.x)), s * s * uLakeSwellSea.y); return g;
}
float lakeSwell(vec2 p) { vec4 l; lakeWaves(p, l); return l.z; }
// The lap at the shore: height and its slope against the distance to the shore.
vec2 lakeLap(vec2 p, vec4 lake) {
  float d = -lake.x, on = (1.0 - smoothstep(0.5, 1.6, d)) * smoothstep(-0.9, -0.25, d) * (1.0 - smoothstep(${f1(SHORE_ZONE * 0.6)}, ${f1(SHORE_ZONE)}, abs(lake.y))); if (on <= 0.0) return vec2(0.0);
  float a = on * clamp(${f1(LAP_SHARE)} * uLakeSwellSea.x * sqrt(lake.w / uLakeSwellSea.y), ${f1(LAP_LEAST)}, ${f1(LAP_MOST)});
  float t = ${f1(LAP_K)} * lake.y + uLakeSwellSea.w + 1.3 * sin(${f1(LAP_WIND[0])} * p.x + ${f1(LAP_WIND[1])} * p.y + uLakeSwellLap.x) + 0.9 * sin(${f1(LAP_WIND[2])} * p.x + ${f1(LAP_WIND[3])} * p.y + uLakeSwellLap.y), c = cos(t);
  return a * vec2(c + 0.35 * (2.0 * c * c - 1.0), -${f1(LAP_K)} * sin(t) * (1.0 + 1.4 * c));
}
`;

export class LakeSwell {
  // lake: LakeMap (bed, shore). glsl, uniforms: the lake map's own lakeAt() and what it needs. box: area of the map in world metres.
  constructor(lake, { glsl = '', uniforms = {}, box = BOX, cell = CELL } = {}) {
    this.lake = lake; this.glsl = glsl + lakeSwellGLSL; this.cell = cell; this.x0 = box.x0; this.z0 = box.z0; const w = this.w = Math.ceil((box.x1 - box.x0) / cell), h = this.h = Math.ceil((box.z1 - box.z0) / cell), n = w * h;
    this.water = null; this.fetches = new Map(); this.data = new Float32Array(2 * n).fill(1); this.state = null; this.share = 1; this.origin = { x: 0, z: 0 };
    this.grow = Array.from({ length: GROWTH_LEVELS }, () => new Float64Array(4).fill(1)); this.omega = new Float64Array(4).fill(1); this.sea = { hs: 0, fetch: 1, phase: 0 }; this._from = null; this._to = null; this._L = new Float64Array(3); this._s = 1;
    const map = this.texture = new THREE.DataTexture(this.data, w, h, THREE.RGFormat, THREE.FloatType); map.internalFormat = 'RG16F'; map.minFilter = map.magFilter = THREE.LinearFilter; map.colorSpace = THREE.NoColorSpace; map.needsUpdate = true;
    this.uniforms = { ...uniforms, uLakeSwell: { value: map }, uLakeSwellMap: { value: new THREE.Vector4() }, uLakeSwellGrow: { value: this.grow.map(() => new THREE.Vector4(1, 1, 1, 1)) }, uLakeSwellOmega: { value: new THREE.Vector4(1, 1, 1, 1) }, uLakeSwellSea: { value: new THREE.Vector4(0, 1, 1, 0) }, uLakeSwellLap: { value: new THREE.Vector2() } };
    this.setOrigin(0, 0);
  }
  setOrigin(x, z) {
    this.origin.x = x; this.origin.z = z; const W = this.w * this.cell, H = this.h * this.cell; this.uniforms.uLakeSwellMap.value.set((x - this.x0) / W, (z - this.z0) / H, 1 / W, 1 / H);
    const at = (a, b) => { const v = (a * x + b * z) / TAU; return (v - Math.floor(v)) * TAU; }; this.uniforms.uLakeSwellLap.value.set(at(LAP_WIND[0], LAP_WIND[1]), at(LAP_WIND[2], LAP_WIND[3]));
  }

  // Metres of open water upwind of every cell for wind blowing towards dir. One sweep over the grid per ray, away from the wind:
  // the fetch of a cell is that of the point one step upwind plus the step, and nothing on land. About 15 ms; kept per direction.
  fetchMap(dir) {
    const key = dir.toFixed(3), hit = this.fetches.get(key); if (hit) return hit; const { w, h, cell } = this, n = w * h;
    if (!this.water) { this.water = new Uint8Array(n); for (let j = 0, o = 0; j < h; j++) for (let i = 0; i < w; i++, o++) this.water[o] = this.lake.shore(this.x0 + (i + 0.5) * cell, this.z0 + (j + 0.5) * cell) > 0 ? 1 : 0; }
    const water = this.water, sum = new Float32Array(n), one = new Float32Array(n); let all = 0;
    for (let r = 0; r < RAYS; r++) {
      const a = (r / (RAYS - 1) * 2 - 1) * SPREAD, sx = Math.sin(dir + a), sz = -Math.cos(dir + a), across = Math.abs(sx) >= Math.abs(sz), main = across ? sx : sz, side = across ? sz : sx, k = Math.cos(a) ** 2, step = cell / Math.abs(main), off = -side / Math.abs(main);
      const nm = across ? w : h, ns = across ? h : w, dm = across ? 1 : w, ds = across ? w : 1, up = main > 0 ? -1 : 1, o0 = Math.floor(off), f = off - o0; all += k;
      for (let m0 = 0; m0 < nm; m0++) { const m = main > 0 ? m0 : nm - 1 - m0, u = m + up, edge = u < 0 || u >= nm; for (let s = 0; s < ns; s++) { const o = m * dm + s * ds; if (!water[o]) { one[o] = 0; continue; } let v = 0; if (!edge) { const s0 = s + o0, s1 = s0 + 1; v = (s0 >= 0 && s0 < ns ? one[u * dm + s0 * ds] * (1 - f) : 0) + (s1 >= 0 && s1 < ns ? one[u * dm + s1 * ds] * f : 0); } one[o] = v + step; } }
      for (let i = 0; i < n; i++) sum[i] += k * one[i];
    }
    for (let i = 0; i < n; i++) sum[i] /= all;
    // Land cells take the mean of the water beside them, so that reading between two cells at an open shore does not find a lee there.
    let known = water.slice(); for (let t = 0; t < OVER; t++) { const next = known.slice(); for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) { const o = j * w + i; if (known[o]) continue; let v = 0, c = 0; for (const q of [o - 1, o + 1, o - w, o + w, o - w - 1, o - w + 1, o + w - 1, o + w + 1]) if (known[q]) { v += sum[q]; c++; } if (c) { sum[o] = v / c; next[o] = 1; } } known = next; }
    this.fetches.set(key, sum); return sum;
  }
  // state: the SeaState of the waves, which knows how far one sea has turned into the next. Call after it has been set.
  set(params, state) {
    const D = this.data, e = this.share, grown = growthOf(params), F = this.fetchMap(params.windDir), blend = !!state.from, first = !this._to; this.state = state;
    const now = { grow: this.grow.map(v => Float64Array.from(v)), omega: Float64Array.from(this.omega), hs: this.sea.hs, fetch: this.sea.fetch };
    for (let i = 0, k = 1 / params.fetch; i < F.length; i++) { const to = Math.sqrt(Math.min(1, F[i] * k)); D[2 * i] = blend && !first ? D[2 * i] + (D[2 * i + 1] - D[2 * i]) * e : to; D[2 * i + 1] = to; }
    this.texture.needsUpdate = true; this._to = { grow: grown.table, omega: grown.w.map(w => w / Math.sqrt(G)), hs: state.target.spec.stats.hs, fetch: params.fetch }; this._from = blend && !first ? now : this._to; this._mix(blend ? 0 : 1);
  }
  _mix(e) {
    const a = this._from, b = this._to, U = this.uniforms, m = (x, y) => x + (y - x) * e; this.share = e;
    for (let l = 0; l < GROWTH_LEVELS; l++) { const g = this.grow[l]; for (let c = 0; c < 4; c++) g[c] = m(a.grow[l][c], b.grow[l][c]); U.uLakeSwellGrow.value[l].set(g[0], g[1], g[2], g[3]); }
    const w = this.omega; for (let c = 0; c < 4; c++) w[c] = m(a.omega[c], b.omega[c]); U.uLakeSwellOmega.value.set(w[0], w[1], w[2], w[3]); this.sea.hs = m(a.hs, b.hs); this.sea.fetch = m(a.fetch, b.fetch);
  }
  update(time) {
    if (!this._to) return; const e = this.state ? this.state.share(time) : 1; if (e !== this.share) this._mix(e);
    const t = time / TIME_WRAP * LAP_TURNS; this.sea.phase = (t - Math.floor(t)) * TAU; this.uniforms.uLakeSwellSea.value.set(this.sea.hs, this.sea.fetch, this.share, this.sea.phase);
  }
  fetchShare(x, z) {
    const { w, h, cell, data: D } = this, u = (x - this.x0) / cell - 0.5, v = (z - this.z0) / cell - 0.5, a = Math.min(w - 1, Math.max(0, u)), b = Math.min(h - 1, Math.max(0, v)), i = Math.min(w - 2, a | 0), j = Math.min(h - 2, b | 0), f = a - i, g = b - j, o = 2 * (j * w + i), p = o + 2 * w, e = this.share;
    const at = q => D[q] + (D[q + 1] - D[q]) * e; return (at(o) * (1 - f) + at(o + 2) * f) * (1 - g) + (at(p) * (1 - f) + at(p + 2) * f) * g;
  }
  // World coordinates. out[0..3]: factor on the amplitude of each cascade. Returns the lap [height, dh/dx, dh/dz] near a shore, else null.
  waves(x, z, out) {
    const bed = this.lake.bed(x, z), shore = this.lake.shore(x, z), s = this.fetchShare(x, z), depth = Math.max(0, -bed), l = Math.min(-Math.log2(Math.max(s, 1e-3)), GROWTH_LEVELS - 1.001), i = l | 0, f = l - i, A = this.grow[i], B = this.grow[i + 1], root = Math.sqrt(depth), most = BREAK * depth / (this.sea.hs * s + 1e-3);
    for (let c = 0; c < 4; c++) { const h = this.omega[c] * root, r = Math.max(2 - h, 0), m = (most * (c < 2 ? 1 : c === 2 ? 3 : 20)) ** 2; out[c] = (A[c] + (B[c] - A[c]) * f) * Math.sqrt(h < 1 ? 0.5 * h * h : 1 - 0.5 * r * r) * Math.sqrt(m / Math.sqrt(1 + m * m)); }
    this._s = s * Math.sqrt(most * most / Math.sqrt(1 + most ** 4)); const d = -bed; if (d > 1.6 || d < -0.9 || Math.abs(shore) > SHORE_ZONE) return null;
    const on = (1 - ease(0.5, 1.6, d)) * ease(-0.9, -0.25, d) * (1 - ease(SHORE_ZONE * 0.6, SHORE_ZONE, Math.abs(shore))), a = on * Math.min(LAP_MOST, Math.max(LAP_LEAST, LAP_SHARE * this.sea.hs * s));
    const W = LAP_WIND, t = LAP_K * shore + this.sea.phase + 1.3 * Math.sin(W[0] * x + W[1] * z) + 0.9 * Math.sin(W[2] * x + W[3] * z), c = Math.cos(t), ds = -a * LAP_K * Math.sin(t) * (1 + 1.4 * c), e = 0.5, L = this._L;
    L[0] = a * (c + 0.35 * (2 * c * c - 1)); L[1] = ds * (this.lake.shore(x + e, z) - this.lake.shore(x - e, z)); L[2] = ds * (this.lake.shore(x, z + e) - this.lake.shore(x, z - e)); return L;
  }
  // Share of the full wave height at a place, 0..1: the same number as lakeSwell() in GLSL.
  at(x, z) { this.waves(x, z, SPARE); return this._s; }
  dispose() { this.texture.dispose(); this.fetches.clear(); }
}
const SPARE = new Float64Array(4), ease = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export { SeaState };
