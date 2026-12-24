// The same long waves as the GPU (cascades 0 and 1, everything longer than 1 m), for the boat. Runs in node.
// Copy of paloma-game/src/ocean/ocean-cpu.js; new: every cascade is scaled by the lake's factor for the place (this.swell, see
// water/lake-swell.js) and the lap at the shore is added.
//
// The surface is computed for a few fixed moments a second and joined in time by cubics through the exact heights and
// velocities (Hermite). The steps are so short against the quickest wave here (0.8 s) that this is off by less than
// 0.3 % of its height, and the work for the next moment is spread evenly over the frames before it.
// Each moment: advance the modes, six real fields per cascade by FFT on a 128² grid (twice oversampled), stored as
// coefficients of a cubic B-spline. The spline's own damping is divided out in the spectrum, which makes it accurate
// to about 0.1 % here, and it has continuous second derivatives, so the forces on the hull have no grid in them.
// Joining in time costs a little per grid point, so it is done only for the small blocks somebody asks about.
import { SeaState, cascadeBands, modeFrequencies, CPU_N, N_MAX, MIX, TIME_WRAP } from './spectrum.js';

const N = 128, MASK = N - 1, TAU = Math.PI * 2, FIELDS = 6, COLS = 2 * N_MAX;       // u-modes -32..31
const MOMENTS = [4800, 9600];                        // per 1200 s: every 0.25 s for cascade 0, every 0.125 s for the quicker cascade 1
const BLOCK = 8, SHIFT = 3, BLOCKS = N / BLOCK;      // grid points per side of a block
const HALF = N / 2, STEPS = 9;                       // slices of work per moment: for each pair of fields one along v, two along u
const bands = cascadeBands();

// Batched inverse FFT of length 128 along the first axis of [128][batch]: radix 4·4·4·2, Stockham, no bit reversal.
// Working on whole rows at once keeps memory access linear. Result is left in (ar, ai).
const TW = new Float64Array(2 * N); for (let i = 0; i < N; i++) { TW[2 * i] = Math.cos(TAU * i / N); TW[2 * i + 1] = Math.sin(TAU * i / N); }
function fftRows(ar, ai, br, bi, batch) {
  let xr = ar, xi = ai, yr = br, yi = bi;
  for (let s = 1; s < 64; s *= 4) {
    const q = N / 4;
    for (let j = 0; j < q; j++) {
      const jm = j % s, t = jm * (N / (4 * s)), o = ((j - jm) * 4 + jm) * batch, os = s * batch;
      const w1r = TW[2 * t], w1i = TW[2 * t + 1], w2r = TW[4 * t], w2i = TW[4 * t + 1], w3r = TW[6 * t], w3i = TW[6 * t + 1];
      const i0 = j * batch, i1 = i0 + q * batch, i2 = i1 + q * batch, i3 = i2 + q * batch;
      for (let b = 0; b < batch; b++) {
        const r0 = xr[i0 + b], m0 = xi[i0 + b], p1 = xr[i1 + b], n1 = xi[i1 + b], p2 = xr[i2 + b], n2 = xi[i2 + b], p3 = xr[i3 + b], n3 = xi[i3 + b];
        const r1 = p1 * w1r - n1 * w1i, m1 = p1 * w1i + n1 * w1r, r2 = p2 * w2r - n2 * w2i, m2 = p2 * w2i + n2 * w2r, r3 = p3 * w3r - n3 * w3i, m3 = p3 * w3i + n3 * w3r;
        const ar0 = r0 + r2, ai0 = m0 + m2, ar1 = r0 - r2, ai1 = m0 - m2, ar2 = r1 + r3, ai2 = m1 + m3, ar3 = r1 - r3, ai3 = m1 - m3, k = o + b;
        yr[k] = ar0 + ar2; yi[k] = ai0 + ai2; yr[k + os] = ar1 - ai3; yi[k + os] = ai1 + ar3;
        yr[k + 2 * os] = ar0 - ar2; yi[k + 2 * os] = ai0 - ai2; yr[k + 3 * os] = ar1 + ai3; yi[k + 3 * os] = ai1 - ar3;
      }
    }
    let h = xr; xr = yr; yr = h; h = xi; xi = yi; yi = h;
  }
  // Three radix-4 stages leave the data in b; the last radix-2 stage brings it back to a.
  for (let j = 0; j < 64; j++) {
    const wr = TW[2 * j], wi = TW[2 * j + 1], i0 = j * batch, i1 = i0 + 64 * batch;
    for (let b = 0; b < batch; b++) {
      const pr = xr[i1 + b], pi = xi[i1 + b], r = pr * wr - pi * wi, m = pr * wi + pi * wr, a = xr[i0 + b], c = xi[i0 + b];
      yr[i0 + b] = a + r; yi[i0 + b] = c + m; yr[i1 + b] = a - r; yi[i1 + b] = c - m;
    }
  }
}

// Work space shared by all: nothing here outlives a slice.
const f64 = n => new Float64Array(n), scratch = { br: f64(N * COLS), bi: f64(N * COLS), cr: f64(N * HALF), ci: f64(N * HALF), dr: f64(N * HALF), di: f64(N * HALF) };

// One cascade: the moments around now, the one in the making, and the surface of this very frame, block by block.
class Tile {
  constructor(c) {
    this.count = MOMENTS[c]; this.step = TIME_WRAP / this.count; this.size = bands[c].size; this.cos = Math.cos(bands[c].angle); this.sin = Math.sin(bands[c].angle);
    this.moments = [0, 1, 2].map(() => ({ key: -1, data: new Float32Array(N * N * FIELDS) }));        // Dx, h, Dz, vx, vy, vz per node, [u][v]
    this.job = { slot: null, key: -1, done: 0, r: f64(N * COLS), i: f64(N * COLS) };
    this.now = new Float32Array(N * N * FIELDS); this.stamp = new Int32Array(BLOCKS * BLOCKS).fill(-1); this.frame = 0;
    this.a = null; this.b = null; this.h = f64(8); this.at = -1; this.pairs = this._makePairs(c);
    this.turn = f64(this.count + this.count / 4); for (let i = 0; i < this.turn.length; i++) this.turn[i] = Math.cos(TAU * i / this.count);   // a quarter longer, so that it holds the sine as well
  }

  // Modes n and -n travel in opposite directions and share one Fourier coefficient, so they are handled as a pair.
  _makePairs(c) {
    const { dk, k1 } = bands[c], F = modeFrequencies(), index = [], value = [], at = (u, v) => c * CPU_N * CPU_N + (v & (CPU_N - 1)) * CPU_N + (u & (CPU_N - 1));
    const damp = n => (2 + Math.cos(TAU * n / N)) / 3;
    for (let v = 0; v < N_MAX; v++) for (let u = v ? 1 - N_MAX : 1; u < N_MAX; u++) {
      const k = Math.hypot(u, v); if (k * dk >= k1) continue;
      index.push(at(u, v) * 4, at(-u, -v) * 4, (v & MASK) * COLS + u + N_MAX, (-v & MASK) * COLS - u + N_MAX, F[at(u, v)]);
      value.push((u * this.cos - v * this.sin) / k, (u * this.sin + v * this.cos) / k, 0.5 / (damp(u) * damp(v)));
    }
    this.index = Int32Array.from(index); this.value = Float64Array.from(value); return value.length / 3;
  }

  forget(all) {                                      // the sea has changed: what lies ahead is wrong, what is past stays
    this.job.slot = null; this.job.key = -1; for (const m of this.moments) if (all || m.key !== this.at) m.key = -1;
  }

  // Makes time t (0 ≤ t < 1200) the present; dt is the time since the last frame.
  advance(t, dt, state) {
    const x = t / this.step, whole = Math.floor(x), f = x - whole, i = whole % this.count, j = (i + 1) % this.count, next = (i + 2) % this.count, d = this.step, h = this.h;
    this.at = i; this.a = this._need(i, j, state); this.b = this._need(j, i, state); this.frame++;
    const f2 = f * f, f3 = f2 * f;                   // weights of value and velocity at both ends, for the value and for the velocity
    h[0] = 2 * f3 - 3 * f2 + 1; h[1] = (f3 - 2 * f2 + f) * d; h[2] = 1 - h[0]; h[3] = (f3 - f2) * d; h[4] = 6 * (f2 - f) / d; h[5] = 3 * f2 - 4 * f + 1; h[6] = -h[4]; h[7] = 3 * f2 - 2 * f;
    if (this.job.key !== next) { if (this._find(next)) return; this._begin(next, i, j); }
    // As much of the next moment as this frame's share of the time until it is wanted.
    const until = Math.min(STEPS, Math.ceil((f + dt / d) * STEPS - 1e-6)); while (this.job.done < until) this._slice(state);
    if (this.job.done >= STEPS) this._finish();
  }
  _find(key) { for (const m of this.moments) if (m.key === key) return m; return null; }
  _begin(key, i, j) { const job = this.job; job.slot = this.moments.find(m => m.key !== i && m.key !== j); job.slot.key = -1; job.key = key; job.done = 0; }
  _finish() { const job = this.job, s = job.slot; s.key = job.key; job.slot = null; job.key = -1; return s; }
  _need(key, other, state) {                         // a moment that has to be there now: at the start, after a jump, or when frames come too slowly
    const m = this._find(key); if (m) return m;
    if (this.job.key !== key) this._begin(key, key, other); while (this.job.done < STEPS) this._slice(state); return this._finish();
  }

  // The unit of work, about 0.05 ms. Pairs of real fields travel as one complex one: (Dx, Dz), (h, vy), (vx, vz).
  _slice(state) {
    const job = this.job, step = job.done++, pair = step / 3 | 0, part = step % 3, W = scratch;
    if (part === 0) { this._modes(job, pair, state); fftRows(job.r, job.i, W.br, W.bi, COLS); return; }
    const v0 = part === 1 ? 0 : HALF, { cr, ci } = W, out = job.slot.data, p = pair === 0 ? 0 : pair === 1 ? 1 : 3, q = pair === 0 ? 2 : pair === 1 ? 4 : 5; cr.fill(0); ci.fill(0);
    for (let u = 0; u < COLS; u++) for (let v = 0, t = ((u - N_MAX) & MASK) * HALF, o = v0 * COLS + u; v < HALF; v++, t++, o += COLS) { cr[t] = job.r[o]; ci[t] = job.i[o]; }
    fftRows(cr, ci, W.dr, W.di, HALF);
    for (let u = 0, t = 0; u < N; u++) for (let v = 0, o = (u * N + v0) * FIELDS; v < HALF; v++, t++, o += FIELDS) { out[o + p] = cr[t]; out[o + q] = ci[t]; }
  }

  _modes(job, pair, state) {
    const X = this.index, V = this.value, n = this.count, turn = this.turn, key = job.key, B = state.target.modes, e = state.share(key * this.step), A = e < 1 ? state.from.modes : B, r = job.r, im = job.i, dw = TAU / TIME_WRAP, quarter = n / 4;
    const chop = e < 1 ? state.from.values[2] + (state.target.values[2] - state.from.values[2]) * e : state.target.values[2]; r.fill(0); im.fill(0);
    for (let i = 0, x = 0, y = 0; i < this.pairs; i++, x += 5, y += 3) {
      const a = X[x], b = X[x + 1], p = X[x + 2], m = X[x + 3], idx = X[x + 4], g = V[y + 2];
      // The phase is a whole number of n-ths of a turn, so there is no rounding however long the game runs.
      const at = (idx * key) % n, co = turn[at], si = turn[at < quarter ? at + n - quarter : at - quarter];
      let a0 = B[a], a1 = B[a + 1], b0 = B[b], b1 = B[b + 1]; if (e < 1) { a0 = A[a] + (a0 - A[a]) * e; a1 = A[a + 1] + (a1 - A[a + 1]) * e; b0 = A[b] + (b0 - A[b]) * e; b1 = A[b + 1] + (b1 - A[b + 1]) * e; }
      // A e^(-iωt) runs along +k, conj(B) e^(+iωt) along -k
      const ar = (a0 * co + a1 * si) * g, ai = (a1 * co - a0 * si) * g, br = (b0 * co + b1 * si) * g, bi = (b0 * si - b1 * co) * g;
      if (pair === 1) {
        const w = idx * dw, hr = ar + br, hi = ai + bi, vr = w * (ai - bi), vi = w * (br - ar);        // height and its rate of change
        r[p] = hr - vi; im[p] = hi + vr; r[m] = hr + vi; im[m] = vr - hi;
      } else {
        // horizontal displacement = i k/|k| · height, and the same for the velocities
        const w = idx * dw, hr = pair ? w * (ai - bi) : ar + br, hi = pair ? w * (br - ar) : ai + bi, ex = V[y] * chop, ez = V[y + 1] * chop;
        r[p] = -ex * hi - ez * hr; im[p] = ex * hr - ez * hi; r[m] = ez * hr - ex * hi; im[m] = -ez * hi - ex * hr;
      }
    }
  }

  // Fills one block of the present surface. U, V: any grid point in it.
  fill(U, V) {
    const bu = U >> SHIFT, bv = V >> SHIFT, a = this.a.data, b = this.b.data, o = this.now, h = this.h, h0 = h[0], h1 = h[1], h2 = h[2], h3 = h[3], h4 = h[4], h5 = h[5], h6 = h[6], h7 = h[7]; this.stamp[bu * BLOCKS + bv] = this.frame;
    for (let u = 0; u < BLOCK; u++) for (let v = 0, i = ((bu * BLOCK + u) * N + bv * BLOCK) * FIELDS; v < BLOCK; v++, i += FIELDS) for (let f = i; f < i + 3; f++) {
      const p0 = a[f], v0 = a[f + 3], p1 = b[f], v1 = b[f + 3]; o[f] = h0 * p0 + h1 * v0 + h2 * p1 + h3 * v1; o[f + 3] = h4 * p0 + h5 * v0 + h6 * p1 + h7 * v1;
    }
  }
}

export class OceanCPU {
  // params: a sea, optional. {quality} alone is accepted and ignored: the boat feels the same waves at every quality.
  constructor(params) {
    this.state = new SeaState(false); this.hs = 0; this._acc = f64(16); this._last = f64(8).fill(NaN); this._time = null; this.swell = null; this._grow = f64(4).fill(1); this._lap = f64(3); this._tiles = [0, 1].map(c => new Tile(c));
    if (params && params.windSpeed !== undefined) this.setSea(params);
  }

  setSea(params, blendSeconds = 0) {
    this.state.set(params, blendSeconds); this.hs = this.state.values[3]; const all = !this.state.from; for (const t of this._tiles) t.forget(all);
  }

  update(time) {
    const t = time - TIME_WRAP * Math.floor(time / TIME_WRAP), was = this._time; let dt = was === null ? 1 / 60 : t - was; if (dt < -TIME_WRAP / 2) dt += TIME_WRAP;
    this._time = t; if (!(dt >= 0 && dt < 0.5)) dt = 1 / 60;                                              // a jump says nothing about the frame rate
    this.state.advance(time); this.hs = this.state.values[3];
    for (const tile of this._tiles) tile.advance(t, dt, this.state);
  }

  // Sum of both cascades at the undisplaced world point (px, pz). acc: 0..5 fields, then d/dx and d/dz of Dx, h, Dz.
  _eval(px, pz, full) {
    const A = this._acc, grow = this._grow; for (let i = 0; i < 12; i++) A[i] = 0;
    if (this.swell) { const L = this.swell.waves(px, pz, grow, this._lap); if (L) { A[1] = L[0]; A[7] = L[1]; A[10] = L[2]; } }      // the factor changes over tens of metres, so its own gradient is left out
    for (let c = 0; c < 2; c++) {
      const T = this._tiles[c], size = T.size, ca = T.cos, sa = T.sin, Y = T.now, stamp = T.stamp, frame = T.frame;
      const tu = (ca * px + sa * pz) / size, tv = (ca * pz - sa * px) / size, g = MIX.g, p1 = TAU * (g[1][0] * tu + g[1][1] * tv), p2 = TAU * (g[2][0] * tu + g[2][1] * tv);
      const phi = TAU * (g[0][0] * tu + g[0][1] * tv) + MIX.a[0] * Math.sin(p1) + MIX.a[1] * Math.sin(p2), G = grow[c], wa = G * Math.cos(phi), wb = G * Math.sin(phi); if (G < 1e-4) continue;
      const c1 = MIX.a[0] * Math.cos(p1), c2 = MIX.a[1] * Math.cos(p2);
      const fu = TAU * (g[0][0] + c1 * g[1][0] + c2 * g[2][0]) / size, fv = TAU * (g[0][1] + c1 * g[1][1] + c2 * g[2][1]) / size;   // gradient of φ, tile axes
      for (let s = 0; s < 2; s++) {
        const w = s ? wb : wa, dw = s ? wa : -wb, U = (tu + (s ? MIX.shift[0] : 0)) * N, V = (tv + (s ? MIX.shift[1] : 0)) * N, iu = Math.floor(U), iv = Math.floor(V), x = U - iu, y = V - iv;
        const u0 = (iu - 1) & MASK, u3 = (iu + 2) & MASK, w0 = (iv - 1) & MASK, w3 = (iv + 2) & MASK, c0 = (u0 >> SHIFT) * BLOCKS, c3 = (u3 >> SHIFT) * BLOCKS, d0 = w0 >> SHIFT, d3 = w3 >> SHIFT;
        if (stamp[c0 + d0] !== frame) T.fill(u0, w0); if (stamp[c3 + d0] !== frame) T.fill(u3, w0); if (stamp[c0 + d3] !== frame) T.fill(u0, w3); if (stamp[c3 + d3] !== frame) T.fill(u3, w3);
        const x2 = x * x, x3 = x2 * x, y2 = y * y, y3 = y2 * y, e = N / size;
        const a0 = (1 - 3 * x + 3 * x2 - x3) / 6, a1 = (4 - 6 * x2 + 3 * x3) / 6, a2 = (1 + 3 * x + 3 * x2 - 3 * x3) / 6, a3 = x3 / 6;
        const b0 = (1 - 3 * y + 3 * y2 - y3) / 6, b1 = (4 - 6 * y2 + 3 * y3) / 6, b2 = (1 + 3 * y + 3 * y2 - 3 * y3) / 6, b3 = y3 / 6;
        const A0 = -(1 - 2 * x + x2) * 0.5 * e, A1 = (1.5 * x2 - 2 * x) * e, A2 = (0.5 + x - 1.5 * x2) * e, A3 = 0.5 * x2 * e;
        const B0 = -(1 - 2 * y + y2) * 0.5 * e, B1 = (1.5 * y2 - 2 * y) * e, B2 = (0.5 + y - 1.5 * y2) * e, B3 = 0.5 * y2 * e;
        const v0 = ((iv - 1) & MASK) * FIELDS, v1 = (iv & MASK) * FIELDS, v2 = ((iv + 1) & MASK) * FIELDS, v3 = ((iv + 2) & MASK) * FIELDS;
        for (let i = 0; i < 4; i++) {
          const wu = i === 0 ? a0 : i === 1 ? a1 : i === 2 ? a2 : a3, du = i === 0 ? A0 : i === 1 ? A1 : i === 2 ? A2 : A3, r = ((iu - 1 + i) & MASK) * N * FIELDS;
          const o0 = r + v0, o1 = r + v1, o2 = r + v2, o3 = r + v3;
          for (let f = 0; f < 3; f++) {
            const g0 = Y[o0 + f], g1 = Y[o1 + f], g2 = Y[o2 + f], g3 = Y[o3 + f], q = b0 * g0 + b1 * g1 + b2 * g2 + b3 * g3, val = wu * q;
            A[f] += w * val;
            const gu = w * du * q + dw * fu * val, gv = w * wu * (B0 * g0 + B1 * g1 + B2 * g2 + B3 * g3) + dw * fv * val;
            A[6 + f] += ca * gu - sa * gv; A[9 + f] += sa * gu + ca * gv;
          }
          if (full) for (let f = 3; f < 6; f++) A[f] += w * wu * (b0 * Y[o0 + f] + b1 * Y[o1 + f] + b2 * Y[o2 + f] + b3 * Y[o3 + f]);
        }
      }
    }
  }

  // Finds which water particle is now above (x, z): p + D(p) = (x, z), by Newton steps with the exact Jacobian. They
  // start from the answer for the point asked about before, if that was near by (the boat asks along its hull), and
  // stop at 1 mm: from there the surface is as good as flat. The remaining error is far under a tenth of a millimetre.
  _find(x, z, full) {
    const A = this._acc, L = this._last, ex = x - L[0], ez = z - L[1];
    if (ex * ex + ez * ez < 1 && this._newton(x, z, L[2] + L[4] * ex + L[5] * ez, L[3] + L[6] * ex + L[7] * ez, 3, full)) return;
    let px = x, pz = z; for (let i = 0; i < 2; i++) { this._eval(px, pz, false); px = x - A[0]; pz = z - A[2]; }      // from afar two plain steps come close
    if (!this._newton(x, z, px, pz, 5, full)) L[0] = NaN;                                                              // folded water: keep the last point, trust nothing near it
  }
  _newton(x, z, px, pz, tries, full) {
    const A = this._acc, L = this._last;
    for (let i = 0; i < tries; i++) {
      this._eval(px, pz, full);
      const a = 1 + A[6], b = A[9], c = A[8], d = 1 + A[11], det = Math.max(0.15, a * d - b * c), rx = x - px - A[0], rz = z - pz - A[2], ux = (d * rx - b * rz) / det, uz = (a * rz - c * rx) / det;
      px += ux; pz += uz;
      if (rx * rx + rz * rz < 1e-6) { for (let f = 0; f < 3; f++) A[f] += A[6 + f] * ux + A[9 + f] * uz; this.px = px; this.pz = pz; L[0] = x; L[1] = z; L[2] = px; L[3] = pz; L[4] = d / det; L[5] = -b / det; L[6] = -c / det; L[7] = a / det; return true; }
    }
    this.px = px; this.pz = pz; return false;
  }

  // World coordinates. out: h, vx, vy, vz (velocity of the water at the surface), sx, sz (slopes dh/dx, dh/dz).
  sample(x, z, out) {
    if (this._time === null) this.update(0);   // asked for before the first step
    this._find(x, z, true);
    const A = this._acc, a = 1 + A[6], b = A[9], c = A[8], d = 1 + A[11], det = Math.max(0.15, a * d - b * c);
    out.h = A[1]; out.vx = A[3]; out.vy = A[4]; out.vz = A[5];
    out.sx = (d * A[7] - c * A[10]) / det; out.sz = (a * A[10] - b * A[7]) / det;
    return out;
  }
  heightAt(x, z) { this._find(x, z, false); return this._acc[1]; }

  // Undisplaced point -> where that particle is now. For tests against the GPU.
  displacementAt(px, pz, out) { this._eval(px, pz, false); out[0] = this._acc[0]; out[1] = this._acc[1]; out[2] = this._acc[2]; return out; }
  dispose() {}
}
