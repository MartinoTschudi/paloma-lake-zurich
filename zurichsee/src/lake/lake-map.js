// The lake as numbers: bed, shoreline, walls, open water upwind, places. Pure JS without a renderer, so it runs in node too.
//
// Real: the bed (Canton Zurich's depth model 2026 as 5 m means; a strip off Bäch/Freienbach and the Obersee are estimates), the shoreline with islands,
// harbours and moles (swisstopo swissTLM3D), quay or flat bank (height of the land within 3 m behind the line, swissALTI3D), the place names. Generated: heights on
// land a few metres behind the shore (they simply rise) and the openings of the Seedamm and the Quaibrücke being shut. tools/build_lake.py makes the file.
import { readHeader, readSection } from '../land/plt.js';
import { places, starts } from './places.js';

const NEAR = 35, FAR = 45;              // m from the shore: exact distance to the drawn line below NEAR, 10 m grid above FAR, a blend between
const CELL = 8, HALF = CELL * Math.SQRT1_2;     // m, cells that remember which pieces of shoreline can be the nearest; from the middle to a corner
const BLOCK = 128;                      // m, 16 x 16 such cells, kept only where somebody has asked
const BIN = 64;                         // m, cells of the raw index of the shoreline
const SOFT = 0.5;                       // m: a flat bank stops a boat this far inside the shoreline, before that she grounds. A wall stops her at the line.
const STEP0 = SOFT, STEP1 = 1.5;        // m behind the shoreline: where the land steps up from the bed. Behind the place where contact() stops the hull, so that a quay never lifts the keel
const GATE_R = 4;                       // m, half width of the barriers that shut the Seedamm and the Quaibrücke
const REACH = 6, HASH = 8, SLOTS = 1 << 16;     // m, how far away an obstacle is noticed; cell of their hash, m; its buckets
const SHIFTS = 8;                       // m from the line: farther off every bank counts as a flat one
const HILL0 = 45, HILL1 = 58;           // m behind the shore: from stored heights to the generated slope
const PATCH = 250;                      // m, side of a patch of finer bed (a tile of level 0)

export class LakeMap {
  // source: address of lake.bin, or its bytes as an ArrayBuffer.
  static async load(source = new URL('../../data/lake/lake.bin', import.meta.url).href) {
    let buffer = source; if (!(source instanceof ArrayBuffer)) { const r = await fetch(source); if (!r.ok) throw new Error(`The lake map did not load (${r.status}).`); buffer = await r.arrayBuffer(); }
    const lake = new LakeMap(); await lake._read(buffer); if (typeof document !== 'undefined') lake._Texture = (await import('./lake-texture.js')).LakeTexture; return lake;
  }

  async _read(buffer) {
    const h = this.head = readHeader(buffer), get = n => readSection(buffer, h, n), [tiles, bed, far, shore, walls, fetch, ...lines] = await Promise.all(['tiles', 'bed', 'far', 'shore', 'walls', 'fetch', 'outline', 'beyond', 'deeper2', 'deeper5', 'deeper10'].map(get));
    this.x0 = h.x0; this.z0 = h.z0; this.x1 = h.x1; this.z1 = h.z1; this.credit = h.credit; const T = h.tile, ids = new Uint16Array(tiles);
    this.nx = h.nx; this.nz = h.nz; this.tx = h.tx; this.index = new Int32Array(h.tx * h.tz).fill(-1); ids.forEach((id, k) => { this.index[id] = k * T * T; }); this.q = unpack(bed, ids.length, T, T);
    const f = this.farSize = h.sections.far; this.far = unpack(far, 1, f.nz, f.nx); this.table = new Int8Array(fetch); const e = this.tableSize = h.sections.fetch; this.fetchOf = Float32Array.from({ length: 256 }, (_, i) => e.a * Math.sinh((i - 128) / e.k));
    this._shoreline(new Int32Array(shore), h.sections.shore.rings, h.sections.shore.piece);
    const rings = (b, n) => { const v = new Int16Array(b); let at = 0; return h.sections[n].rings.map(m => { const r = new Float32Array(2 * m + 2); r.set(v.subarray(at, at + 2 * m)); r[2 * m] = r[0]; r[2 * m + 1] = r[1]; at += 2 * m; return r; }); };
    this.outline = rings(lines[0], 'outline'); this.beyond = rings(lines[1], 'beyond'); this.bands = [2, 5, 10].map((depth, i) => ({ depth, rings: rings(lines[2 + i], 'deeper' + depth) }));
    this.places = places; this.starts = starts; this.upperRing = Float64Array.from(h.upper.flat()); this.upperFrom = Math.min(...h.upper.map(p => p[0]));
    this.gateKinds = h.gates.map(g => g[2]); this.gates = Float64Array.from(h.gates.flatMap(([a, b]) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [a[0], a[1], b[0] - a[0], b[1] - a[1], 1 / (l * l)]; }));
    this.bank = new Uint8Array(walls); this.wallFrom = h.sections.walls.wall; if (this.bank.length !== this.pieces) throw new Error('lake.bin: walls and shoreline do not fit together'); this._quays(); this.patches = new Map(); this._to = { name: '', kind: '', distance: 0, bearing: 0 };
    // obstacles: each stands in every cell of the hash that it can be noticed from; the entries form chains in typed arrays, so that nothing is allocated while driving
    this.obs = { heads: new Int32Array(SLOTS).fill(-1), n: new Int32Array(4 * 4096), nodes: 0, freeNode: -1, s: new Float64Array(6 * 512), kinds: [], segs: 0, freeSeg: [], groups: new Map() };
  }

  // ---- Shoreline: nearest piece, exact ------------------------------------------------------------------------------------
  _shoreline(v, counts, PIECE) {        // PIECE: longest piece, m; the same rule as cutup() in build_lake.py
    const px = [], pz = [], next = []; let at = 0;
    for (const m of counts) { const first = px.length; for (let i = 0; i < m; i++) { const a = 2 * (at + i), b = 2 * (at + (i + 1) % m), x = v[a] / 100, z = v[a + 1] / 100, X = v[b] / 100, Z = v[b + 1] / 100, k = Math.max(1, Math.ceil(Math.hypot(X - x, Z - z) / PIECE - 1e-6)); for (let j = 0; j < k; j++) { px.push(x + (X - x) * j / k); pz.push(z + (Z - z) * j / k); next.push(px.length); } } next[next.length - 1] = first; at += m; }
    const n = this.pieces = px.length, S = this.S = new Float64Array(8 * n), N = this.next = Uint16Array.from(next), nx = new Float64Array(n), nz = new Float64Array(n); if (n > 65535) throw new Error('too many shore points');
    // The outer ring runs clockwise seen on the map (x right, z down), islands the other way round: the water is always on the same side.
    for (let i = 0; i < n; i++) { const dx = px[N[i]] - px[i], dz = pz[N[i]] - pz[i], l = Math.hypot(dx, dz); S.set([px[i], pz[i], dx, dz, 1 / (l * l)], 8 * i); nx[i] = -dz / l; nz[i] = dx / l; }
    for (let i = 0; i < n; i++) { const j = N[i]; S[8 * j + 5] = nx[i] + nx[j]; S[8 * j + 6] = nz[i] + nz[j]; }        // direction of the water at a corner: mean of the two sides, which decides the sign there
    this.give = new Float32Array(n); this.walled = new Float32Array(n);
    const w = this.bw = Math.ceil((this.x1 - this.x0) / BIN) + 2, h = this.bh = Math.ceil((this.z1 - this.z0) / BIN) + 2, count = new Int32Array(w * h + 1), list = [];
    for (let i = 0; i < n; i++) { const x = px[i], z = pz[i], X = px[N[i]], Z = pz[N[i]], a0 = this._bin(Math.min(x, X), this.x0, w), a1 = this._bin(Math.max(x, X), this.x0, w), b0 = this._bin(Math.min(z, Z), this.z0, h), b1 = this._bin(Math.max(z, Z), this.z0, h); for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) { list.push(b * w + a, i); count[b * w + a + 1]++; } }
    for (let i = 0; i < w * h; i++) count[i + 1] += count[i]; this.binAt = count; const fill = count.slice(), ids = this.binIds = new Uint16Array(list.length / 2); for (let k = 0; k < list.length; k += 2) ids[fill[list[k]]++] = list[k + 1];
    this.blockW = Math.ceil((this.x1 - this.x0) / BLOCK); this.blockH = Math.ceil((this.z1 - this.z0) / BLOCK); this.blockAt = new Int32Array(this.blockW * this.blockH).fill(-1); this.cellAt = new Int32Array(256 * 256).fill(-1); this.blocks = 0; this.pool = new Uint16Array(1 << 16); this.used = 0; this._d = new Float64Array(n); this._seen = new Uint16Array(n); this._stamp = new Uint32Array(n); this._turn = 0; this._at = 0; this.r = new Float64Array(5);   // nearest: signed distance, direction to the water; from _face(): signed distance to the bank, share of wall
  }
  // Which pieces are quays: land more than 0.5 m high within 3 m behind the line (bank: that height in dm). A point between a quay and a flat bank takes half of each.
  _quays() { const N = this.next, W = this.bank, w = new Uint8Array(this.pieces); for (let i = 0; i < this.pieces; i++) if (W[i] > this.wallFrom) w[i]++, w[N[i]]++; for (let i = 0; i < this.pieces; i++) { this.walled[i] = w[i] / 2; this.give[i] = SOFT * (1 - w[i] / 2); } }
  _bin(v, from, n) { const i = Math.floor((v - from) / BIN) + 1; return i < 0 ? 0 : i >= n ? n - 1 : i; }
  // Pieces that can be the nearest for some point of this cell. Found once, the first time somebody asks there (a few microseconds).
  _cell(i, j) {
    const b0 = (j >> 4) * this.blockW + (i >> 4); if (this.blockAt[b0] < 0) { if (256 * this.blocks + 256 > this.cellAt.length) { const c = new Int32Array(2 * this.cellAt.length).fill(-1); c.set(this.cellAt); this.cellAt = c; } this.blockAt[b0] = 256 * this.blocks++; }
    const c = this.blockAt[b0] + ((j & 15) << 4) + (i & 15), x = this.x0 + (i + 0.5) * CELL, z = this.z0 + (j + 0.5) * CELL, S = this.S, D = this._d, seen = this._seen, stamp = this._stamp, turn = ++this._turn;
    let n = 0, best = 1e9;
    for (let R = Math.abs(this._grid(x, z)) + 6 + 2 * HALF; ; R *= 2) {
      const a0 = this._bin(x - R, this.x0, this.bw), a1 = this._bin(x + R, this.x0, this.bw), b0 = this._bin(z - R, this.z0, this.bh), b1 = this._bin(z + R, this.z0, this.bh);
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) for (let k = this.binAt[b * this.bw + a], e = this.binAt[b * this.bw + a + 1]; k < e; k++) {
        const s = this.binIds[k]; if (stamp[s] === turn) continue; stamp[s] = turn; const o = 8 * s, ax = x - S[o], az = z - S[o + 1]; let t = (ax * S[o + 2] + az * S[o + 3]) * S[o + 4]; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(ax - t * S[o + 2], az - t * S[o + 3]); D[s] = d; seen[n++] = s; if (d < best) best = d;
      }
      if (best + 2 * HALF + 2 * SOFT <= R || R > 1e4) break;
    }
    if (this.used + n + 1 > this.pool.length) { const p = new Uint16Array(Math.max(2 * this.pool.length, this.used + n + 1)); p.set(this.pool); this.pool = p; }
    const at = this.used; let m = 0; for (let k = 0; k < n; k++) if (D[seen[k]] <= best + 2 * HALF + 2 * SOFT) this.pool[at + 1 + m++] = seen[k];
    this.pool[at] = m; this.used += m + 1; return this.cellAt[c] = at;
  }
  _nearest(x, z) {
    let i = ((x - this.x0) / CELL) | 0, j = ((z - this.z0) / CELL) | 0; const iw = this.blockW << 4, jh = this.blockH << 4; i = i < 0 ? 0 : i >= iw ? iw - 1 : i; j = j < 0 ? 0 : j >= jh ? jh - 1 : j;
    const bl = this.blockAt[(j >> 4) * this.blockW + (i >> 4)]; let at = bl < 0 ? -1 : this.cellAt[bl + ((j & 15) << 4) + (i & 15)]; if (at < 0) at = this._cell(i, j); const P = this.pool, S = this.S;
    let best = 1e18, bs = 0, bt = 0, bx = 0, bz = 0; this._at = at;
    for (let k = at + 1, e = at + P[at]; k <= e; k++) {
      const o = 8 * P[k], ax = x - S[o], az = z - S[o + 1]; let t = (ax * S[o + 2] + az * S[o + 3]) * S[o + 4]; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax - t * S[o + 2], ez = az - t * S[o + 3], d = ex * ex + ez * ez; if (d < best) { best = d; bs = P[k]; bt = t; bx = ex; bz = ez; }
    }
    const o = 8 * bs, nx = bt <= 0 ? S[o + 5] : bt >= 1 ? S[8 * this.next[bs] + 5] : -S[o + 3], nz = bt <= 0 ? S[o + 6] : bt >= 1 ? S[8 * this.next[bs] + 6] : S[o + 2], sign = bx * nx + bz * nz >= 0 ? 1 : -1, d = Math.sqrt(best), r = this.r;
    r[0] = sign * d; if (d > 1e-3) { r[1] = sign * bx / d; r[2] = sign * bz / d; } else { const l = 1 / Math.hypot(nx, nz); r[1] = nx * l; r[2] = nz * l; } return r[0];
  }
  // The face of the bank: every piece is moved by its own offset first and the nearest is chosen then. Taking the offset of the nearest line instead would make d jump where a quay meets a flat bank.
  _face(x, z) {
    const s = this._nearest(x, z), r = this.r; if (s > SHIFTS || s < -SHIFTS) { r[3] = s + SOFT; r[4] = 0; return; }
    const sign = s < 0 ? -1 : 1, P = this.pool, S = this.S, G = this.give, N = this.next, at = this._at; let best = 1e9, bs = 0, bt = 0, bx = 0, bz = 0, bd = 0;
    for (let k = at + 1, e = at + P[at]; k <= e; k++) {
      const i = P[k], o = 8 * i, ax = x - S[o], az = z - S[o + 1]; let t = (ax * S[o + 2] + az * S[o + 3]) * S[o + 4]; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax - t * S[o + 2], ez = az - t * S[o + 3], d = Math.sqrt(ex * ex + ez * ez), v = d + sign * (G[i] + t * (G[N[i]] - G[i])); if (v < best) { best = v; bs = i; bt = t; bx = ex; bz = ez; bd = d; }
    }
    if (bd > 1e-3) { r[1] = sign * bx / bd; r[2] = sign * bz / bd; }
    const f = (s + SHIFTS) / (SHIFTS - REACH), d = sign * best; r[3] = f < 1 ? s + SOFT + (d - s - SOFT) * f : d; r[4] = this.walled[bs] + bt * (this.walled[N[bs]] - this.walled[bs]);
  }
  _grid(x, z) {           // distance from the 10 m grid
    const f = this.farSize, n = f.nx; let u = (x - this.x0) / f.step - 0.5, v = (z - this.z0) / f.step - 0.5; u = u < 0 ? 0 : u > n - 1.001 ? n - 1.001 : u; v = v < 0 ? 0 : v > f.nz - 1.001 ? f.nz - 1.001 : v;
    const i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * n + i, F = this.far; return ((F[o] * (1 - a) + F[o + 1] * a) * (1 - b) + (F[o + n] * (1 - a) + F[o + n + 1] * a) * b) * 0.1;
  }

  // Signed distance to the shoreline in m: > 0 on the water, < 0 on land. Islands count. The Obersee behind the Seedamm is water here as well: inside() and contact() keep it apart.
  shore(x, z) { const s = this._grid(x, z), a = s < 0 ? -s : s; if (a > FAR) return s; const e = this._nearest(x, z); return a < NEAR ? e : e + (s - e) * (a - NEAR) / (FAR - NEAR); }
  // Behind the Seedamm.
  upper(x, z) { if (x < this.upperFrom) return false; const R = this.upperRing, n = R.length; let on = false; for (let i = 0, j = n - 2; i < n; j = i, i += 2) if (R[i + 1] > z !== R[j + 1] > z && x < (R[j] - R[i]) * (z - R[i + 1]) / (R[j + 1] - R[i + 1]) + R[i]) on = !on; return on; }
  inside(x, z) { return x > this.x0 && x < this.x1 && z > this.z0 && z < this.z1 && this.shore(x, z) > 0 && !this.upper(x, z); }

  // ---- Bed ----------------------------------------------------------------------------------------------------------------
  _q(i, j) { const t = this.index[(j >> 6) * this.tx + (i >> 6)]; return t < 0 ? NONE : this.q[t + ((j & 63) << 6) + (i & 63)]; }
  _hill(d) { const r = this.head.rise, y = r.at + r.slope * d; return y < r.top ? y : r.top; }
  // Height of the bed or the land over the lake level, m. Beside a quay the water keeps its depth up to the wall: cells of the other side of the shoreline do not count,
  // and the step up to the land comes 0.5 to 1.5 m behind the line.
  // Can be above 0 on the water too: about 8 ha of banks and reeds are dry at this level.
  bed(x, z) {
    if (this.patches.size) { const y = this._patch(x, z); if (y === y) return y; }
    let u = (x - this.x0) * 0.2 - 0.5, v = (z - this.z0) * 0.2 - 0.5; u = u < 0 ? 0 : u > this.nx - 1.001 ? this.nx - 1.001 : u; v = v < 0 ? 0 : v > this.nz - 1.001 ? this.nz - 1.001 : v;
    const i = u | 0, j = v | 0, a = u - i, b = v - j, t = this.index[(j >> 6) * this.tx + (i >> 6)]; let A, B, C, D;
    if (t >= 0 && (i & 63) < 63 && (j & 63) < 63) { const o = t + ((j & 63) << 6) + (i & 63), Q = this.q; A = Q[o]; B = Q[o + 1]; C = Q[o + 64]; D = Q[o + 65]; } else { A = this._q(i, j); B = this._q(i + 1, j); C = this._q(i, j + 1); D = this._q(i + 1, j + 1); }
    const wa = (1 - a) * (1 - b), wb = a * (1 - b), wc = (1 - a) * b, wd = a * b, side = (A & 1) + (B & 1) + (C & 1) + (D & 1);      // lowest bit: the cell is on the water
    if (side === 4) return metres(A) * wa + metres(B) * wb + metres(C) * wc + metres(D) * wd;
    let yw = NaN, yl = 0;
    if (side === 0) {
      const d = -this._grid(x, z), here = A !== NONE && B !== NONE && C !== NONE && D !== NONE; if (here) yl = metres(A) * wa + metres(B) * wb + metres(C) * wc + metres(D) * wd;
      if (d >= HILL0 || !here) { const h = this._hill(d), s = here ? (d - HILL0) / (HILL1 - HILL0) : 1; return s >= 1 ? h : yl + (h - yl) * s * s * (3 - 2 * s); }
      if (d > 8) return yl;
    } else {
      let ww = 0, wl = 0, sw = 0; if (A & 1) { ww += wa; sw += metres(A) * wa; } else { wl += wa; yl += metres(A) * wa; } if (B & 1) { ww += wb; sw += metres(B) * wb; } else { wl += wb; yl += metres(B) * wb; }
      if (C & 1) { ww += wc; sw += metres(C) * wc; } else { wl += wc; yl += metres(C) * wc; } if (D & 1) { ww += wd; sw += metres(D) * wd; } else { wl += wd; yl += metres(D) * wd; }
      yl = wl > 1e-6 ? yl / wl : 0.02; if (ww > 0.02) yw = sw / ww;
    }
    const s = this.shore(x, z); if (s < -STEP1) return yl;
    if (yw !== yw) { const r = this.r, go = 2.6 - s; yw = this._water(x + go * r[1], z + go * r[2]); if (yw !== yw) return s > 0 ? -0.02 : yl; }      // the line runs just past the middles of the cells: ask a little farther out
    return s > -STEP0 ? yw : yw > yl ? yl : yw + (yl - yw) * (-s - STEP0) / (STEP1 - STEP0);
  }
  _water(x, z) {          // mean of the water cells round a point, NaN without any
    const u = (x - this.x0) * 0.2 - 0.5, v = (z - this.z0) * 0.2 - 0.5, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j; if (i < 0 || j < 0 || i > this.nx - 2 || j > this.nz - 2) return NaN; let w = 0, y = 0;
    for (let k = 0; k < 4; k++) { const q = this._q(i + (k & 1), j + (k >> 1)); if (q & 1) { const e = (k & 1 ? a : 1 - a) * (k >> 1 ? b : 1 - b) + 1e-6; w += e; y += e * metres(q); } } return w > 0 ? y / w : NaN;
  }
  // Still water under a point, m; 0 on land.
  depth(x, z) { const y = this.bed(x, z); return y < 0 && this.shore(x, z) > 0 ? -y : 0; }
  // Finer heights for a square of 250 m (a tile of level 0, i = floor(x / 250), j = floor(z / 250)): n x n nodes, the first and last on the edges, m over the lake level; NaN = not known, the 5 m grid answers.
  setPatch(i, j, y) { if (!y) { this.patches.delete(j * 4096 + i); return; } const n = Math.round(Math.sqrt(y.length)); this.patches.set(j * 4096 + i, { y, n, k: (n - 1) / PATCH, x: i * PATCH, z: j * PATCH }); }
  _patch(x, z) {
    const p = this.patches.get(Math.floor(z / PATCH) * 4096 + Math.floor(x / PATCH)); if (!p) return NaN; const u = (x - p.x) * p.k, v = (z - p.z) * p.k, i = Math.min(u | 0, p.n - 2), j = Math.min(v | 0, p.n - 2), a = u - i, b = v - j, o = j * p.n + i, Y = p.y;
    return (Y[o] * (1 - a) + Y[o + 1] * a) * (1 - b) + (Y[o + p.n] * (1 - a) + Y[o + p.n + 1] * a) * b;
  }

  // ---- Solid things at the water line ----------------------------------------------------------------------------------------
  // out.d: signed distance (< 0 inside), out.nx, out.nz: unit vector away from it, out.kind: 'shore' (flat bank, 0.5 m inside the line), 'wall' (a quay, on the line; from the terrain, or set by setWalls), 'dam' (Seedamm), 'bridge' (Quaibrücke), or the kind given with an obstacle.
  // Obstacles are noticed within 6 m; where nothing is that near, d is 6, so it never promises more room than there is.
  contact(x, z, out) {
    const s = this._grid(x, z), r = this.r; let d, nx, nz, kind = 'shore';
    if (s < NEAR && s > -NEAR) { this._face(x, z); d = r[3]; nx = r[1]; nz = r[2]; if (r[4] > 0.5) kind = 'wall'; }
    else { d = this.shore(x, z) + SOFT; nx = this._grid(x + 5, z) - this._grid(x - 5, z); nz = this._grid(x, z + 5) - this._grid(x, z - 5); const l = Math.hypot(nx, nz); if (l > 1e-6) { nx /= l; nz /= l; } else { nx = 1; nz = 0; } }
    if (d > REACH) d = REACH;
    // The barriers under the bridges only push back to the lower lake: whoever is a few metres behind one is inside it.
    const G = this.gates; for (let k = 0; k < G.length; k += 5) {
      const ax = x - G[k], az = z - G[k + 1], t = (ax * G[k + 2] + az * G[k + 3]) * G[k + 4]; if (t < 0 || t > 1) continue; const l = Math.sqrt(G[k + 4]), mx = G[k + 3] * l, mz = -G[k + 2] * l, e = ax * mx + az * mz - GATE_R;
      if (e < d && e > -20) { d = e; nx = mx; nz = mz; kind = this.gateKinds[k / 5]; }
    }
    const O = this.obs; if (O.segs) {
      const cell = key(Math.floor(x / HASH), Math.floor(z / HASH)); const M = O.n, S = O.s; for (let k = O.heads[cell & (SLOTS - 1)]; k >= 0; k = M[k]) {      // k: place of the entry in n: [next entry, cell, obstacle, -]
        if (M[k + 1] !== cell) continue; const o = 6 * M[k + 2], ax = x - S[o], az = z - S[o + 1]; let t = (ax * S[o + 2] + az * S[o + 3]) * S[o + 4]; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax - t * S[o + 2], ez = az - t * S[o + 3], l = Math.sqrt(ex * ex + ez * ez), e = l - S[o + 5]; if (e >= d) continue;
        d = e; kind = O.kinds[M[k + 2]]; if (l > 1e-4) { nx = ex / l; nz = ez / l; } else { const m = Math.hypot(S[o + 2], S[o + 3]); if (m > 0) { nx = -S[o + 3] / m; nz = S[o + 2] / m; } }
      }
    }
    out.d = d; out.nx = nx; out.nz = nz; out.kind = kind; return out;
  }
  // Jetties, walls and moored boats from a tile: [{x0, z0, x1, z1, r, kind}], world metres; r = half thickness. The same key again replaces what was there.
  addObstacles(tileKey, segments) {
    this.removeObstacles(tileKey); if (!segments?.length) return; const O = this.obs, mine = [];
    for (const g of segments) {
      const n = O.freeSeg.length ? O.freeSeg.pop() : O.segs++; if (6 * n + 6 > O.s.length) O.s = grown(O.s); const dx = g.x1 - g.x0, dz = g.z1 - g.z0, q = dx * dx + dz * dz; O.s.set([g.x0, g.z0, dx, dz, q > 1e-8 ? 1 / q : 0, g.r ?? 0], 6 * n); O.kinds[n] = g.kind ?? 'wall'; mine.push(n);
      const R = REACH + (g.r ?? 0), i0 = Math.floor((Math.min(g.x0, g.x1) - R) / HASH), i1 = Math.floor((Math.max(g.x0, g.x1) + R) / HASH), j0 = Math.floor((Math.min(g.z0, g.z1) - R) / HASH), j1 = Math.floor((Math.max(g.z0, g.z1) + R) / HASH);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const cx = (i + 0.5) * HASH - g.x0, cz = (j + 0.5) * HASH - g.z0; let t = (cx * dx + cz * dz) * O.s[6 * n + 4]; t = t < 0 ? 0 : t > 1 ? 1 : t; if (Math.hypot(cx - t * dx, cz - t * dz) > R + HASH * Math.SQRT1_2) continue;
        let k = O.freeNode; if (k >= 0) O.freeNode = O.n[k]; else { k = 4 * O.nodes++; if (k >= O.n.length) O.n = grown(O.n); }
        const c = key(i, j), h = c & (SLOTS - 1), M = O.n; M[k + 1] = c; M[k + 2] = n; M[k] = O.heads[h]; O.heads[h] = k;
      }
    }
    O.groups.set(tileKey, mine);
  }
  removeObstacles(tileKey) {
    const O = this.obs, mine = O.groups.get(tileKey); if (!mine) return; O.groups.delete(tileKey);
    for (const n of mine) {
      const o = 6 * n, S = O.s, R = REACH + S[o + 5], x0 = Math.min(S[o], S[o] + S[o + 2]), x1 = Math.max(S[o], S[o] + S[o + 2]), z0 = Math.min(S[o + 1], S[o + 1] + S[o + 3]), z1 = Math.max(S[o + 1], S[o + 1] + S[o + 3]);
      for (let j = Math.floor((z0 - R) / HASH); j <= Math.floor((z1 + R) / HASH); j++) for (let i = Math.floor((x0 - R) / HASH); i <= Math.floor((x1 + R) / HASH); i++) {
        const c = key(i, j), h = c & (SLOTS - 1); const M = O.n; for (let k = O.heads[h], was = -1; k >= 0;) { const after = M[k]; if (M[k + 2] === n && M[k + 1] === c) { if (was < 0) O.heads[h] = after; else M[was] = after; M[k] = O.freeNode; O.freeNode = k; } else was = k; k = after; }
      }
      O.kinds[n] = null; O.freeSeg.push(n);
    }
    if (!O.groups.size) { O.segs = 0; O.freeSeg.length = 0; }
  }
  // Stretches of the bank that are a wall: [{x0, z0, x1, z1}], the line of their face. The shoreline within `within` m of one, running the same way, becomes solid exactly there;
  // everything else stays as the terrain tells. Call it again with the whole list to change it, with [] to forget it.
  setWalls(segments, within = 4) {
    this._quays(); const S = this.S, near = new Float32Array(this.pieces).fill(within);
    for (const g of segments) {
      const dx = g.x1 - g.x0, dz = g.z1 - g.z0, q = dx * dx + dz * dz; if (q < 1e-4) continue; const l = Math.sqrt(q), a0 = this._bin(Math.min(g.x0, g.x1) - within, this.x0, this.bw), a1 = this._bin(Math.max(g.x0, g.x1) + within, this.x0, this.bw), b0 = this._bin(Math.min(g.z0, g.z1) - within, this.z0, this.bh), b1 = this._bin(Math.max(g.z0, g.z1) + within, this.z0, this.bh);
      for (let b = b0; b <= b1; b++) for (let a = a0; a <= a1; a++) for (let k = this.binAt[b * this.bw + a]; k < this.binAt[b * this.bw + a + 1]; k++) {
        const s = this.binIds[k], o = 8 * s, along = Math.abs(S[o + 2] * dx + S[o + 3] * dz) * Math.sqrt(S[o + 4]) / l; if (along < 0.75) continue;
        for (const p of [s, this.next[s]]) {
          const x = S[8 * p], z = S[8 * p + 1]; let t = ((x - g.x0) * dx + (z - g.z0) * dz) / q; if (t < -1 / l || t > 1 + 1 / l) continue; t = Math.min(1, Math.max(0, t)); const wx = g.x0 + t * dx, wz = g.z0 + t * dz, e = Math.hypot(x - wx, z - wz);
          if (e < near[p]) { near[p] = e; this.give[p] = -this._nearest(wx, wz); this.walled[p] = 1; }
        }
      }
    }
  }

  // ---- Wind and places --------------------------------------------------------------------------------------------------------
  // Metres of open water upwind for a wind that blows TOWARDS dir (rad, like a heading). Mean of a fan of +-9 degrees, from a table for 16 winds on a 100 m grid; 0 on land.
  // Right behind a mole or a headland, which the grid is too coarse for, the shoreline itself is asked.
  fetchAt(x, z, dir) {
    if (this.shore(x, z) <= 0) return 0; const f = this.tableSize, w = f.nx, T = this.table, L = this.fetchOf; let u = (x - this.x0) / f.step - 0.5, v = (z - this.z0) / f.step - 0.5; u = u < 0 ? 0 : u > w - 1.001 ? w - 1.001 : u; v = v < 0 ? 0 : v > f.nz - 1.001 ? f.nz - 1.001 : v;
    const i = u | 0, j = v | 0, a = u - i, b = v - j; let k = dir / (Math.PI / 8); k -= Math.floor(k / 16) * 16; const k0 = Math.floor(k) & 15, c = k - Math.floor(k); let y = 0;
    for (let e = 0; e < 2; e++) { const g = e ? c : 1 - c; if (g < 1e-6) continue; const o = ((k0 + e) & 15) * w * f.nz + j * w + i; y += g * ((L[T[o] + 128] * (1 - a) + L[T[o + 1] + 128] * a) * (1 - b) + (L[T[o + w] + 128] * (1 - a) + L[T[o + w + 1] + 128] * a) * b); }
    const ux = -Math.sin(dir), uz = Math.cos(dir); let t = 0; for (let n = 0; n < 24 && t < 150; n++) { const s = this.shore(x + ux * t, z + uz * t); if (s < 0.3) break; t += s; }
    if (t < 150) { const h = t / 150, most = t / Math.max(1 - h * h, 1e-3); if (y > most) y = most; } return y > 0 ? y : 0;
  }
  // The nearest place: {name, kind, distance, bearing}. The object is used again by the next call.
  towards(x, z) { let d = Infinity, best = null; for (const p of this.places) { const e = (p.x - x) ** 2 + (p.z - z) ** 2; if (e < d) { d = e; best = p; } } const o = this._to; o.name = best.name; o.kind = best.kind; o.distance = Math.sqrt(d); o.bearing = Math.atan2(best.x - x, z - best.z); return o; }

  // ---- For shaders ------------------------------------------------------------------------------------------------------------
  // {map, fine, uniforms}: add the uniforms to a material and lakeGLSL to its shader. The same object at every call.
  texture(renderer, opts = {}) { if (!this._Texture) throw new Error('LakeMap.texture needs a browser and LakeMap.load'); if (this.tex && this.tex.renderer !== renderer) { this.tex.dispose(); this.tex = null; } return this.tex ??= new this._Texture(this, renderer, opts); }       // after a change of the picture quality the chip starts empty, and the map of the whole lake has let go of its numbers
  setOrigin(x, z) { this.tex?.setOrigin(x, z); }             // render space, like every other module
  update(x, z) { this.tex?.update(x, z); }                   // once per frame with the position of the boat: moves the fine window
  dispose() { this.tex?.dispose(); this.tex = null; }
}

const NONE = -32768;                                                  // a cell that is not stored (even: counts as land)
export const metres = q => { const h = q >> 1; return h >= -600 ? h * 0.02 : (h + 600) * 0.1 - 12; };      // heights are stored in steps of 2 cm down to 12 m of depth and 10 cm below, times two, plus the side
const key = (i, j) => (i * 73856093 ^ j * 19349663) | 0;              // two far cells with the same key would only cost a wasted look
const grown = a => { const b = new a.constructor(2 * a.length); b.set(a); return b; };
// n pictures of w x h small integers, each stored as its difference to the plane through three neighbours: low bytes first, then high bytes.
function unpack(buffer, n, h, w) {
  const b = new Uint8Array(buffer), m = n * h * w, out = new Int16Array(m); let o = 0;
  for (let t = 0; t < n; t++) for (let j = 0; j < h; j++) {
    let e = b[o] | b[m + o] << 8, left = (e >>> 1 ^ -(e & 1)) + (j ? out[o - w] : 0); out[o++] = left;
    if (j) { let above = out[o - 1 - w]; for (const end = o + w - 1; o < end; o++) { e = b[o] | b[m + o] << 8; const up = out[o - w]; left += (e >>> 1 ^ -(e & 1)) + up - above; above = up; out[o] = left; } }
    else for (const end = o + w - 1; o < end; o++) { e = b[o] | b[m + o] << 8; left += e >>> 1 ^ -(e & 1); out[o] = left; }
  }
  return out;
}

// vec2 lakeAt(vec2 p): height of the bed over the lake level and distance to the shoreline (> 0 on the water), both in m; p = render-space xz.
// The whole lake at 10 m, and round the boat a window of finer texels fixed to the world, blended over its outer fifth. Two samplers, no derivatives: works in vertex shaders too.
export const lakeGLSL = /* glsl */`
uniform sampler2D uLakeMap, uLakeFine;
uniform vec4 uLakeMapAt, uLakeFineAt;      // place of the render origin in the texture, 1 / size (xy); for the window: 1 / size, half of its width that can be used
uniform vec2 uLakeFineMid;                 // middle of the window, render space
vec2 lakeAt(vec2 p) {
  vec2 e = abs(p - uLakeFineMid); float w = 1.0 - smoothstep(0.8 * uLakeFineAt.w, uLakeFineAt.w, max(e.x, e.y));
  vec2 fine = w > 0.0 ? textureLod(uLakeFine, p * uLakeFineAt.z + uLakeFineAt.xy, 0.0).rg : vec2(0.0);
  return w < 1.0 ? mix(textureLod(uLakeMap, p * uLakeMapAt.zw + uLakeMapAt.xy, 0.0).rg, fine, w) : fine;
}
`;
