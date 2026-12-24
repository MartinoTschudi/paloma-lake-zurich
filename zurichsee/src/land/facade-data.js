// From the bare walls of the 'houses' section to what the facade shader needs. Runs on the main thread or in the tile worker (no three.js, plain typed arrays).
// REAL: every wall, roof, dormer and chimney, its size, the colours, floors and class. GENERATED: which window, door, shutter or balcony sits where (facade-styles.js).
//
// Each connected flat piece (a wall, a slope of a roof) becomes one record in an RGBA32UI texture; its vertices carry only the address. So a window grid knows the length and the
// outline of its own wall, no window is ever cut, and a vertex stays at 28 bytes. After the record of a wall come its cells, one byte each, 16 to a texel (facade-styles.js: CELL, BIT).
import { KIND, MAT, PART, RAIL, CELL, BIT, MARK, F, random, pack, styleOf, roofOf, chimneyOf } from './facade-styles.js';
import { houseArrays } from './plt.js';
import { toWorld } from '../lake/place.js';

export const DATA_WIDTH = 1024;                      // texels
const ROW = 20, WALL_TEXELS = 8;
const CLEAR = 0.14, END = 0.28;                      // m between a window and the eaves; and the end of the wall
const PARTY_GAP = 2.2;                               // m: a wall this close to the next house has no windows
const SLAB = 0.18, RAIL_H = 1.0, GUTTER = 0.12, BOARD = 0.2;     // m
// Middle of the lower lake from the Limmat to Rapperswil, read off the map: says which side of a house looks at the water.
const LAKE = [[2683450, 1246650], [2683900, 1244800], [2685300, 1241300], [2687500, 1238400], [2689900, 1235700], [2695200, 1233000], [2698000, 1231000], [2702500, 1230200], [2704200, 1230400]].map(p => toWorld(...p));

const floats = new Float32Array(1), bits = new Uint32Array(floats.buffer);
const fb = v => { floats[0] = v; return bits[0]; };
function half(v) { floats[0] = v; const x = bits[0], s = x >>> 16 & 0x8000, e = (x >>> 23 & 255) - 112, m = x >>> 13 & 1023; return e <= 0 ? s : e > 30 ? s | 0x7BFF : s | e << 10 | m; }
const half2 = (a, b) => (half(a) | half(b) << 16) >>> 0;
const sn = v => Math.round(Math.max(-1, Math.min(1, v)) * 32767) & 0xFFFF;

class Grow { constructor(T, n) { this.T = T; this.a = new T(n); this.n = 0; } room(k) { if (this.n + k > this.a.length) { const b = new this.T(Math.max(this.a.length * 2, this.n + k)); b.set(this.a); this.a = b; } } get used() { return this.a.subarray(0, this.n); } }

// Does the line from (px, py) along (dx, dy) touch a rectangle?
function crosses(px, py, dx, dy, x0, y0, x1, y1) {
  let a = 0, c = 1; for (let s = 0; s < 4; s++) { const p = s === 0 ? -dx : s === 1 ? dx : s === 2 ? -dy : dy, q = s === 0 ? px - x0 : s === 1 ? x1 - px : s === 2 ? py - y0 : y1 - py; if (Math.abs(p) < 1e-9) { if (q < 0) return false; } else { const t = q / p; if (p < 0) { if (t > a) a = t; } else if (t < c) c = t; if (a > c) return false; } } return true;
}
// Which way the water is from a point of the world, as a unit vector.
export function towardsLake(x, z) {
  let best = 1e18, bx = 0, bz = 1; for (let i = 1; i < LAKE.length; i++) { const [ax, az] = LAKE[i - 1], [cx, cz] = LAKE[i], dx = cx - ax, dz = cz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz))), px = ax + t * dx - x, pz = az + t * dz - z, d = px * px + pz * pz; if (d < best) { best = d; bx = px; bz = pz; } }
  const l = Math.hypot(bx, bz) || 1; return [bx / l, bz / l];
}

// h: arrays of the section (houseArrays in plt.js). tile: {level, i, j, size, y0, y1}. quality: 'low' leaves out the added solid parts except balconies.
export function prepareHouses(h, tile, { quality = 'high', baseY = tile.y0 } = {}) {
  const nv = h.x.length, ni = h.index.length, rim = h.head?.margin ?? tile.margin ?? 0, sx = (tile.size + 2 * rim) / 65535, sy = (tile.y1 - tile.y0) / 65535, nb = h.table.length / ROW | 0, level = tile.level ?? 0, solid = level <= 1, fine = level === 0 && quality !== 'low';
  const T = new DataView(h.table.buffer, h.table.byteOffset, h.table.byteLength), wx = (tile.i ?? 0) * tile.size + tile.size / 2, wz = (tile.j ?? 0) * tile.size + tile.size / 2, lake = tile.toLake ?? towardsLake(wx, wz);

  // ---- 1. Vertices that belong together: shared by the index, or equal in every attribute. Then each flat piece is one set.
  const root = new Uint32Array(nv); for (let i = 0; i < nv; i++) root[i] = i;
  const find = i => { while (root[i] !== i) { root[i] = root[root[i]]; i = root[i]; } return i; };
  const same = new Uint32Array(nv); { let size = 1; while (size < nv * 2) size *= 2; const slots = new Int32Array(size).fill(-1);
    for (let i = 0; i < nv; i++) { let k = Math.imul(h.x[i] | h.z[i] << 16, 0x9E3779B1) ^ Math.imul(h.y[i] | h.b[i] << 16, 0x85EBCA77) ^ Math.imul(h.u[i] | h.v[i] << 16, 0xC2B2AE3D) ^ (h.n[2 * i] & 255 | (h.n[2 * i + 1] & 255) << 8 | h.s[i] << 16); k ^= k >>> 15; k &= size - 1;
      for (;;) { const j = slots[k]; if (j < 0) { slots[k] = i; same[i] = i; break; } if (h.x[j] === h.x[i] && h.z[j] === h.z[i] && h.y[j] === h.y[i] && h.b[j] === h.b[i] && h.u[j] === h.u[i] && h.v[j] === h.v[i] && h.s[j] === h.s[i] && h.n[2 * j] === h.n[2 * i] && h.n[2 * j + 1] === h.n[2 * i + 1]) { same[i] = j; root[i] = j; break; } k = k + 1 & size - 1; } } }
  for (let t = 0; t < ni; t += 3) { const a = find(h.index[t]), b = find(h.index[t + 1]), c = find(h.index[t + 2]); root[b] = a; root[find(c)] = a; }
  const piece = new Int32Array(nv).fill(-1), count = []; let np = 0; for (let t = 0; t < ni; t += 3) { const r = find(h.index[t]); if (piece[r] < 0) { piece[r] = np++; count.push(0); } count[piece[r]]++; }
  const start = new Uint32Array(np + 1); for (let p = 0; p < np; p++) start[p + 1] = start[p] + count[p]; const fill = start.slice(), tris = new Uint32Array(ni / 3); for (let t = 0; t < ni; t += 3) tris[fill[piece[find(h.index[t])]]++] = t;

  // ---- 2. The buildings of the table
  const buildings = []; for (let b = 0; b < nb; b++) { const o = b * ROW, a = h.table, look = T.getUint16(o + 8, true) * 65537; buildings.push({ id: b, look, mat: a[o + 16], cover: a[o + 17], mark: a[o + 18],      // the spare bytes: wall and roof material + 1, special parts (MARK)
     cls: Math.min(11, a[o]), floors: Math.max(1, a[o + 1]), wall: [a[o + 2], a[o + 3], a[o + 4]], roof: [a[o + 5], a[o + 6], a[o + 7]], seed: look + b * 7919 >>> 0, eaves: T.getUint16(o + 10, true) / 100, flags: a[o + 12], ao: a[o + 13], foot: T.getUint16(o + 14, true) * sy, walls: [], roofs: [], soffit: false }); }

  // ---- 3. The pieces: plane, own coordinates, outline
  const index = new Uint32Array(ni), pieces = new Array(np); let turned = 0;
  for (let p = 0; p < np; p++) {
    const t0 = start[p], t1 = start[p + 1], first = h.index[tris[t0]], b = buildings[h.b[first]], s = h.s[first]; let nx = 0, ny = 0, nz = 0, u0 = 1e9, u1 = 0, v0 = 1e9, v1 = 0, y0 = 1e9, y1 = 0;
    const ox = h.n[2 * first] / 127, oz = h.n[2 * first + 1] / 127, oy = 1 - Math.abs(ox) - Math.abs(oz), f = Math.max(-oy, 0), qx = ox + (ox >= 0 ? -f : f), qz = oz + (oz >= 0 ? -f : f);     // the stored normal, octahedral
    for (let k = t0; k < t1; k++) { const t = tris[k]; let a = h.index[t], c = h.index[t + 1], d = h.index[t + 2]; const ax = h.x[a] * sx - rim, ay = h.y[a] * sy, az = h.z[a] * sx - rim, e1 = h.x[c] * sx - rim - ax, e2 = h.y[c] * sy - ay, e3 = h.z[c] * sx - rim - az, g1 = h.x[d] * sx - rim - ax, g2 = h.y[d] * sy - ay, g3 = h.z[d] * sx - rim - az; let cx = e2 * g3 - e3 * g2, cy = e3 * g1 - e1 * g3, cz = e1 * g2 - e2 * g1;
      if (cx * qx + cy * oy + cz * qz < 0) { cx = -cx; cy = -cy; cz = -cz; const w = c; c = d; d = w; turned++; }      // every triangle turned counter-clockwise from outside, so that back faces can be culled
      index[t] = a; index[t + 1] = c; index[t + 2] = d; nx += cx; ny += cy; nz += cz;
      for (let q = 0; q < 3; q++) { const i = index[t + q], u = h.u[i] / 100, v = h.v[i] / 100, y = h.y[i] * sy; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    const l = Math.hypot(nx, ny, nz); if (l > 1e-6) { nx /= l; ny /= l; nz /= l; } else { const m = Math.hypot(qx, oy, qz) || 1; nx = qx / m; ny = oy / m; nz = qz / m; }
    const o = pieces[p] = { b, s, t0, t1, nx, ny, nz, u0, W: u1 - u0, v0, v1, y0, y1, at: 0, kind: s === 0 && Math.abs(ny) < 0.25 && b ? KIND.wall : s === 1 ? KIND.roof : s === 3 ? KIND.soffit : KIND.other };
    if (!b) continue; if (o.kind === KIND.wall) { const k = Math.hypot(nx, nz); o.nx = nx / k; o.nz = nz / k; o.ny = 0; b.walls.push(o); } else if (o.kind === KIND.roof) b.roofs.push(o); else if (o.kind === KIND.soffit) b.soffit = true;
  }

  // Outline of a piece in its own coordinates: edges that only one of its triangles has. hgt(i): second coordinate of a vertex.
  const outline = (o, hgt) => {
    const keys = [], ends = []; for (let k = o.t0; k < o.t1; k++) { const t = tris[k]; for (let q = 0; q < 3; q++) { const a = index[t + q], c = index[t + (q + 1) % 3], A = same[a], C = same[c], key = A < C ? A * 4294967 + C : C * 4294967 + A, at = keys.indexOf(key); if (at < 0) { keys.push(key); ends.push(a, c); } else ends[2 * at] = -1; } }
    const e = []; for (let k = 0; k < keys.length; k++) { const a = ends[2 * k], c = ends[2 * k + 1]; if (a >= 0) e.push(h.u[a] / 100 - o.u0, hgt(a), h.u[c] / 100 - o.u0, hgt(c), a, c); } return e;
  };
  // Upper edge as the lowest of three lines: from the left end, from the right end, and level. True for eaves, gables, half hips and slopes.
  const profile = (o, e, low) => {
    let hL = -1e9, hR = -1e9, hP = -1e9; const W = o.W, near = Math.min(0.06, W * 0.1); for (let k = 0; k < e.length; k += 6) for (let q = 0; q < 4; q += 2) { const u = e[k + q], y = e[k + q + 1]; if (y > hP) hP = y; if (u < near && y > hL) hL = y; if (u > W - near && y > hR) hR = y; }
    if (hL < -1e8) hL = low; if (hR < -1e8) hR = low; let sL = -50, sR = -50; for (let k = 0; k < e.length; k += 6) for (let q = 0; q < 4; q += 2) { const u = e[k + q], y = e[k + q + 1]; if (u > near) sL = Math.max(sL, (y - hL) / u); if (u < W - near) sR = Math.max(sR, (y - hR) / (W - u)); }
    o.hL = hL; o.hR = hR; o.hP = hP; o.sL = Math.min(50, sL); o.sR = Math.min(50, sR);
  };
  const top = (o, u) => Math.min(o.hL + o.sL * u, o.hR + o.sR * (o.W - u), o.hP);

  // ---- 4. Walls, sorted into squares, to find those that touch or nearly touch the next house
  const CELLS = 12, squares = new Map(); for (const b of buildings) for (const o of b.walls) { const i = index[tris[o.t0]], u = h.u[i] / 100 - o.u0; o.tx = o.nz; o.tz = -o.nx; o.ox = h.x[i] * sx - rim - o.tx * u; o.oz = h.z[i] * sx - rim - o.tz * u; for (let d = 0, n = Math.ceil(o.W / CELLS) + 1; d < n; d++) { const u = o.W * d / Math.max(1, n - 1), k = Math.floor((o.ox + o.tx * u) / CELLS) * 4096 + Math.floor((o.oz + o.tz * u) / CELLS); let l = squares.get(k); if (!l) squares.set(k, l = []); if (l[l.length - 1] !== o) l.push(o); } }
  // Walls of other houses that stand right in front of this one or were built against it. Few walls have any.
  const facing = o => {
    const out = [], ex = o.ox + o.tx * o.W, ez = o.oz + o.tz * o.W, i0 = Math.floor(Math.min(o.ox, ex) / CELLS) - 1, i1 = Math.floor(Math.max(o.ox, ex) / CELLS) + 1, j0 = Math.floor(Math.min(o.oz, ez) / CELLS) - 1, j1 = Math.floor(Math.max(o.oz, ez) / CELLS) + 1;
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const l = squares.get(i * 4096 + j); if (l) for (let k = 0; k < l.length; k++) { const w = l[k]; if (w.b === o.b || w.nx * o.nx + w.nz * o.nz > -0.85 || out.includes(w)) continue; const d0 = (o.ox - w.ox) * w.nx + (o.oz - w.oz) * w.nz, d1 = (ex - w.ox) * w.nx + (ez - w.oz) * w.nz; if (Math.min(d0, d1) < PARTY_GAP && Math.max(d0, d1) > -0.5) out.push(w); } }
    return out;
  };
  // Up to which height a wall is covered by the next house at the place u; -1e9 = free.
  const covered = (o, u) => {
    let y = -1e9; if (level >= 3) return y; const l = o.facing ??= facing(o); for (let k = 0; k < l.length; k++) { const w = l[k]; if (w.y1 <= y) continue; const dx = o.ox + o.tx * u - w.ox, dz = o.oz + o.tz * u - w.oz, d = dx * w.nx + dz * w.nz, q = dx * w.tx + dz * w.tz; if (d < PARTY_GAP && d > -0.5 && q > -0.2 && q < w.W + 0.2) y = w.y1; } return y;
  };

  const data = new Grow(Uint32Array, 4 * DATA_WIDTH), V = { pos: new Grow(Float32Array, nv * 3 + 3000), nor: new Grow(Int8Array, nv * 4 + 4000), uv: new Grow(Int16Array, nv * 4 + 4000), face: new Grow(Uint32Array, nv + 1000), idx: new Grow(Uint32Array, ni + 3000) };
  data.n = 4;                              // the first texel stays empty: address 0 = nothing
  const texels = n => { data.room(n * 4); const at = data.n; data.n += n * 4; return at; };

  // Vertices of the section. A vertex can only belong to one piece, since the pieces are made of connected vertices.
  V.pos.n = nv * 3; V.nor.n = nv * 4; V.uv.n = nv * 4; V.face.n = nv; V.idx.n = ni; V.idx.a.set(index);
  const i8 = v => Math.round(Math.max(-1, Math.min(1, v)) * 127), cm = v => Math.max(-32000, Math.min(32000, Math.round(v * 100)));
  const write = (o, hgt) => { for (let k = o.t0; k < o.t1; k++) for (let q = 0; q < 3; q++) { const i = index[tris[k] + q]; V.pos.a[3 * i] = h.x[i] * sx - rim; V.pos.a[3 * i + 1] = h.y[i] * sy + baseY; V.pos.a[3 * i + 2] = h.z[i] * sx - rim; V.nor.a[4 * i] = i8(o.nx); V.nor.a[4 * i + 1] = i8(o.ny); V.nor.a[4 * i + 2] = i8(o.nz); V.uv.a[4 * i] = cm(h.u[i] / 100 - o.u0); V.uv.a[4 * i + 1] = cm(hgt(i)); V.uv.a[4 * i + 2] = 0; V.face.a[i] = (o.kind << 28 | o.at / 4) >>> 0; } };
  // A new flat quad a b c d, counter-clockwise from outside; q = [u, v, n] of each corner.
  const quad = (kind, at, n, a, b, c, d, qa, qb, qc, qd) => { const i = V.face.n; for (const g of ['pos', 'nor', 'uv', 'face', 'idx']) V[g].room(20); let k = 0; for (const p of [a, b, c, d]) { const q = [qa, qb, qc, qd][k++]; V.pos.a.set(p, V.pos.n); V.pos.n += 3; V.nor.a[V.nor.n++] = i8(n[0]); V.nor.a[V.nor.n++] = i8(n[1]); V.nor.a[V.nor.n++] = i8(n[2]); V.nor.a[V.nor.n++] = 0; V.uv.a[V.uv.n++] = cm(q[0]); V.uv.a[V.uv.n++] = cm(q[1]); V.uv.a[V.uv.n++] = cm(q[2]); V.uv.a[V.uv.n++] = 0; V.face.a[V.face.n++] = (kind << 28 | at / 4) >>> 0; }
    const I = V.idx; I.a[I.n++] = i; I.a[I.n++] = i + 1; I.a[I.n++] = i + 2; I.a[I.n++] = i; I.a[I.n++] = i + 2; I.a[I.n++] = i + 3; };
  const partRecord = (part, rgb, rgb2, seed, W, H) => { const at = texels(2), d = data.a; d[at] = part; d[at + 1] = pack(rgb); d[at + 2] = pack(rgb2); d[at + 3] = seed; d[at + 4] = fb(W); d[at + 5] = fb(H); return at; };

  // A cloth wound out over a window or a balcony: sloping top and underside, and the strip that hangs down in front. ya: height at the wall, q0..q1: how far it reaches out, fall: how much lower it ends.
  const awning = (o, rec, P, x0, x1, ya, q0, q1, fall) => { const yb = ya - fall, l = Math.hypot(q1 - q0, fall), n1 = [o.nx * fall / l, (q1 - q0) / l, o.nz * fall / l], n2 = n1.map(v => -v);
    quad(KIND.other, rec, n1, P(x0, yb, q1), P(x1, yb, q1), P(x1, ya, q0), P(x0, ya, q0), [x0, 0, q1], [x1, 0, q1], [x1, l, q0], [x0, l, q0]); quad(KIND.other, rec, n2, P(x0, ya, q0), P(x1, ya, q0), P(x1, yb, q1), P(x0, yb, q1), [x0, l, q0], [x1, l, q0], [x1, 0, q1], [x0, 0, q1]);
    quad(KIND.other, rec, [o.nx, 0, o.nz], P(x0, yb - 0.17, q1), P(x1, yb - 0.17, q1), P(x1, yb, q1), P(x0, yb, q1), [x0, -0.17, q1], [x1, -0.17, q1], [x1, 0, q1], [x0, 0, q1]); };

  // ---- 5. Walls
  const stats = { walls: 0, windows: 0, balconies: 0, party: 0, turned };
  for (const b of buildings) {
    if (!b.walls.length && !b.roofs.length) continue; const r = random(b.look), S = styleOf(b, r), hg = i => h.y[i] * sy - b.foot; let best = 0;
    let highest = 0; for (const o of b.walls) highest = Math.max(highest, o.y1 - b.foot); const eaves = b.eaves > 1.5 ? Math.min(b.eaves, highest) : highest;
    // floors that fit the real height of the eaves
    const groundH = S.flags & F.shops ? Math.min(S.groundH, eaves * 0.6) : 0; let n = Math.max(1, b.floors), base = S.base, fh; { const rest = eaves - base - 0.1 - (groundH ? groundH : 0); let k = groundH ? n - 1 : n; if (k > 0 || rest > S.minFh) { k = Math.max(1, k); while (k > 1 && rest / k < S.minFh) k--; while (rest / k > S.maxFh) k++; fh = Math.max(2.2, rest / k); n = k + (groundH ? 1 : 0); } else { fh = Math.max(2.2, groundH || rest); n = 1; } } const g0 = groundH || fh;
    for (const o of b.walls) { o.bot = o.y0 - b.foot; o.high = o.y1 - b.foot; o.score = o.bot < fh * 0.6 || o.bot < eaves * 0.6 && o.W > 5 ? o.W * (0.3 + Math.max(0, o.nx * lake[0] + o.nz * lake[1])) * (o.bot < fh * 0.6 ? 1 : 0.8) : 0;      // a front can also stand above a lower part of the house
      if (o.score > best) best = o.score; }
    const pipeSide = r() < 0.5;
    const paint = [pack(S.wall, S.weather * 255), pack(S.frame, S.blinds * 255), pack(S.shutter, S.closed * 255), pack(S.trim, S.curtains * 255), pack(S.plinth, S.cool * 255), pack(S.blind, S.pane * 255), pack(S.door, eaves > 0 ? Math.min(255, eaves * 4) : 0), pack(S.rail), pack(S.room), pack(S.pipe)];      // four colours a texel, in the fourth byte a share
    for (const o of b.walls) {
      stats.walls++; const e = outline(o, hg); profile(o, e, o.bot); const W = o.W, H = o.high - o.bot, front = o.score > best * 0.55 && o.score > 0; let flags = S.flags, mat = S.mat, gy = base, FH = fh, G0 = g0, rows = 0, cols = 0, margin = 0, pitch = 2, w = S.w, wh = S.h, sill = S.sill, bars = S.bars, casements = S.casements, plinthH = S.plinthH, head = 0, kinds = null, tower = false;
      let end = END, square = true; const inRun = i => balcony.every >= 999 || (i - balcony.c0 % balcony.every) % balcony.every !== 0;     // does this cell carry on the balcony to its left?
       for (let k = 0; k < e.length; k += 6) { const du = Math.abs(e[k] - e[k + 2]), dy = Math.abs(e[k + 1] - e[k + 3]); if (du > 0.03 && dy > 0.03) { square = false; break; } } if (e.length > 24 && square) square = false;
      const inside = (x, y) => { let c = false; for (let k = 0; k < e.length; k += 6) { const x0 = e[k], y0 = e[k + 1], x1 = e[k + 2], y1 = e[k + 3]; if (y0 > y !== y1 > y && x < (x1 - x0) * (y - y0) / (y1 - y0) + x0) c = !c; } return c; };
      // Does a rectangle lie inside the wall, clear of its edges?
      const fits = (x0, x1, y0, y1) => { if (x0 < end || x1 > W - end || y0 < o.bot + 0.02 || y1 > o.high - CLEAR) return false; if (square) return true; y0 = Math.max(y0 - 0.05, o.bot + 0.01); y1 += CLEAR; x0 -= 0.1; x1 += 0.1; if (!inside((x0 + x1) / 2, (y0 + y1) / 2)) return false;
        for (let k = 0; k < e.length; k += 6) if (crosses(e[k], e[k + 1], e[k + 2] - e[k], e[k + 3] - e[k + 1], x0, y0, x1, y1)) return false; return true; };

      const dormer = o.bot > Math.max(1.8, eaves - 0.7) && H < 4.8, small = W < 1.25 || H < 1.3; const half_ = o.y0 + Math.max(H * (b.cls === 1 || b.look & 65536 ? 0.4 : 0.6), Math.min(7.5, H * 0.75)), party = !small && covered(o, W / 2) > half_ && (W < 5 || covered(o, W * 0.15) > half_ && covered(o, W * 0.85) > half_);       // a fire wall stays blank above a lower neighbour too
       if (party) stats.party++;
      if (small || party || b.mark & 4) { rows = 0; flags &= F.quoins * 0; if (party && mat === MAT.curtain) mat = MAT.concrete; }
      else if (b.cls === 5 && b.flags & 2 && o.high > 0.62 * highest && (W < 14 && H > 1.7 * W && o.bot < 6 || W < 10 && H > 1.1 * W && o.bot < 0.6 * highest)) {          // church tower: belfry openings on top, the clock below them, then slits
        tower = true; cols = 1; margin = 0.6; pitch = W - 1.2; FH = G0 = b.mark & MARK.bigClock ? W * 0.95 : Math.min(5.5, W * 0.95); const t = Math.min(top(o, 0.3), top(o, W - 0.3)); rows = Math.max(1, Math.floor((t - o.bot - 0.6) / FH)); gy = t - 0.35 - rows * FH; w = Math.min(1.7, W * 0.3); wh = Math.min(5.5, FH) * 0.62; sill = FH * 0.2;
      } else if (dormer) {                      // a window that fills the front of the dormer
        end = 0.12; margin = 0.1; cols = Math.max(1, Math.round((W - 0.2) / 1.7)); rows = 1; pitch = (W - 2 * margin) / cols; gy = o.bot; FH = G0 = Math.max(1.3, H); w = Math.min(w, pitch - 0.34); const e1 = Math.max(0, margin + pitch / 2 - w / 2 - 0.12), t = Math.min(top(o, e1), top(o, W - e1)) - o.bot; sill = Math.min(0.3, t * 0.16); wh = Math.min(wh, t - sill - 0.2); flags &= ~(F.shutters | F.quoins | F.courses | F.course1 | F.cornice | F.shops | F.ribbon | F.crossbar | F.surround); plinthH = 0; if (casements > 2) casements = 2; if (w < 0.45 || wh < 0.5) rows = 0;
      }
      else {
        const want = S.flags & F.shutters ? Math.max(S.pitch, 2 * w + 0.4) : S.pitch; if (S.flags & F.church) { const t = Math.min(o.high, Math.max(eaves, Math.min(top(o, W * 0.3), top(o, W * 0.5), top(o, W * 0.7))));       // the eaves of a church with buttresses and annexes say little
          FH = G0 = Math.max(3, t - base); sill = FH * 0.24; wh = FH * 0.60; w = Math.min(w, wh * 0.45); }
        margin = flags & F.quoins ? S.gap + 0.15 : S.gap; if (flags & F.ribbon) margin = 0.25; if (W < 2 * margin + w) margin = Math.max(END + 0.02, (W - w) / 2 - 0.02);
        cols = Math.max(1, Math.min(200, Math.round((W - 2 * margin) / want))); while (cols > 1 && (W - 2 * margin) / cols < w + (flags & F.ribbon ? 0 : 0.35)) cols--; pitch = (W - 2 * margin) / cols; if (flags & F.ribbon) w = pitch; if (pitch < w + 0.1 && !(flags & F.ribbon)) w = pitch - 0.1; if (cols === 1 && pitch > 7) { margin += (pitch - 5) / 2; pitch = 5; }
        if (S.flags & F.church && !square && W > 7) {                                       // between the buttresses: look for the spacing that puts most windows on free wall
          const count = (m, p, c) => { let k = 0; for (let i = 0; i < c; i++) { const x = m + p * (i + 0.5); if (fits(x - w / 2 - 0.2, x + w / 2 + 0.2, gy + sill, gy + sill + wh)) k++; } return k; }; let most = count(margin, pitch, cols);
          for (let p = 2.8; p < 8; p += 0.2) for (let s = 0; s < 6; s++) { const m = 0.3 + s / 6 * p, c = Math.floor((W - m) / p); if (c < 1 || c <= most) continue; const k = count(m, p, c); if (k > most) { most = k; margin = m; pitch = p; cols = c; } }
        }
        rows = Math.max(1, Math.min(40, 1 + Math.ceil(Math.max(0, o.high - base - g0) / fh))); if (b.flags & 4 || b.cls === 3) rows = Math.min(rows, Math.max(n, 1 + Math.floor((o.high - base - g0 + 0.2) / fh)));
        if (S.mat === MAT.curtain) { wh = fh - sill - 0.08; } wh = Math.min(wh, (S.flags & F.church ? FH : fh) - sill - 0.26); if (wh < 0.7) { sill = Math.max(0.1, sill - (0.7 - wh)); wh = 0.7; } if (W < 2.2 || w < 0.5) { w = Math.min(w, W - 2 * END - 0.05); if (w < 0.4) rows = 0; }
      }
      if (flags & F.shutters && (pitch < 2 * w + 0.12 && margin + pitch / 2 < w + END || pitch < 2 * w + 0.06)) { if (pitch <= 1.9 * w) flags &= ~F.shutters; }        // if it is only a little tight, the shutters are drawn narrower
      if (flags & F.shops && !(W > 4.5 && o.bot < 1)) flags &= ~F.shops; if (flags & (F.pipeL | F.pipeR)) flags &= ~(F.pipeL | F.pipeR);
      if (!small && !tower && !dormer && o.bot < 2 && W > 3.5 && b.cls !== 3 && mat !== MAT.curtain && r() < (W > 8 ? 0.75 : 0.25) && !(b.flags & 4 && r() < 0.6)) flags |= pipeSide ? F.pipeL : F.pipeR;
      if (S.rustic && !dormer && !small && !tower && o.bot < 1 && rows > 1) plinthH = gy + G0 - 0.13;                       // ground floor of cut stone
      head = flags & F.shops ? G0 - 0.75 : b.cls === 4 ? Math.min(3.8, G0 - 0.5) : Math.min(b.cls === 7 ? 2.9 : 2.25, G0 - 0.3);

      // ---- the cells
      const nc = rows * cols; o.at = texels(WALL_TEXELS + (nc + 15 >> 4)); const d = data.a, cells = new Uint8Array(d.buffer, (o.at + WALL_TEXELS * 4) * 4, nc);
      const floorY = j => j === 0 ? gy : gy + G0 + (j - 1) * FH, xc = i => margin + (i + 0.5) * pitch; let balcony = null;
      if (rows && !small && !party && !(b.mark & 4)) {
        const type = new Uint8Array(cols), closeBy = new Float32Array(cols), gable = !square, pBlank = front ? S.blank : S.sideBlank; for (let i = 0; i < cols; i++) { const x = r(), y = r(); type[i] = x < pBlank && cols > 1 ? 0 : y < S.small ? 2 : 1; closeBy[i] = W > 5 ? covered(o, xc(i)) - b.foot : -1e9; }
        if (gable || b.cls === 1 || b.cls === 8 || b.cls === 11) for (let i = 0; i < cols >> 1; i++) type[cols - 1 - i] = type[i];             // gables and old fronts are symmetrical
        if (front && cols > 1 && !type.some(t => t === 1)) type[0] = type[cols - 1] = 1; if (tower) type[0] = 1;
        const B = S.balcony; if (B && front && !dormer && rows > 1 && r() < B.p) { const k = Math.min(B.cols, cols), c0 = B.cols >= 9 ? 0 : gable || b.cls === 1 || b.cls === 8 || r() < 0.3 ? cols - k >> 1 : Math.floor(r() * (cols - k + 1)), few = r() < 0.5 ? 1 : 2; balcony = { c0, c1: c0 + k - 1, j0: 1, j1: B.floors === 'all' ? 99 : B.floors === 'first' ? 1 : few, every: B.floors === 'all' && k <= 2 && cols > 3 * k && r() < 0.7 ? Math.max(k + 1, Math.round(cols / Math.round(cols / (k * 2 + 0.6)))) : 999 }; }
        const inBalcony = (i, j) => { if (!balcony || j < balcony.j0 || j > balcony.j1 || i < balcony.c0 % balcony.every && balcony.every < 999) return false; if (balcony.every < 999) return (i - balcony.c0 % balcony.every) % balcony.every < balcony.c1 - balcony.c0 + 1; return i >= balcony.c0 && i <= balcony.c1; };
        const doorAt = !front || S.gate ? -1 : flags & F.shops ? Math.floor(r() * cols) : r() < 0.5 ? cols >> 1 : -1, gates = S.gate && (front || b.cls === 4 && r() < 0.4) && r() < S.gate + (front && b.cls === 7 ? 1 : 0) ? (b.cls === 4 ? 1 + Math.floor(r() * Math.max(1, cols / 3)) : 1) : 0, gateAt = Math.max(0, Math.floor((cols - gates) * (b.cls === 7 ? 0.5 : r()))), hoodRow = S.hood ? (b.floors > 2 || r() < 0.5 ? 1 : 0) : -1, tight = pitch < 2 * w + 0.06 ? pitch / 2 - 0.03 : w;
        if (level >= 3) { for (let k = 0; k < nc; k++) if (type[k % cols] && floorY(k / cols | 0) + sill + wh < top(o, xc(k % cols)) - 0.2) { cells[k] = CELL.window; stats.windows++; } }      // from 3.5 km on only the share of the windows shows
        else for (let j = 0; j < rows; j++) { const y = floorY(j), attic = y > eaves - 0.9; for (let i = 0; i < cols; i++) {
          const x = xc(i); let c = 0, bit = 0; if (closeBy[i] > y + 0.5) continue;
          if (tower) { const t = b.mark & MARK.bigClock ? [1, 0][rows - 1 - j] ?? rows - 1 - j : rows - 1 - j; if (t === 0) { c = CELL.church; bit = BIT.louvre; } else if (t === 1) { c = CELL.church; bit = BIT.clock | (b.look & 131072 || b.mark & MARK.bigClock ? BIT.hood : 0); }      // hood = dark face with gold; the great clock sits right under the roof
          else if (t % 2 === 1 && j > 0) c = CELL.small; }
          else if (S.flags & F.church) { c = j === 0 && !dormer ? CELL.church : dormer ? CELL.window : 0; if (c && !fits(x - w / 2 - 0.2, x + w / 2 + 0.2, y + sill, y + sill + wh)) c = 0; }
          else if (j === 0 && gates && i >= gateAt && i < gateAt + gates && o.bot < 1) { const g = Math.min(pitch / 2 - 0.15, 2.3); c = fits(x - g, x + g, Math.max(y, o.bot + 0.03), y + head) ? CELL.gate : 0; }
          else if (j === 0 && flags & F.shops) { c = i === doorAt ? CELL.door : CELL.shop; if (!fits(x - pitch / 2 + 0.2, x + pitch / 2 - 0.2, y + 0.3, y + head)) c = 0; }
          else if (j === 0 && i === doorAt && o.bot < 1) c = CELL.door;
          else if (type[i] === 0 && !inBalcony(i, j)) c = 0;
          else if (inBalcony(i, j) && fits(x - w / 2 - 0.05, x + w / 2 + 0.05, y + 0.05, y + sill + wh)) { c = CELL.french; bit = BIT.balcony | (S.hood && j === 1 ? BIT.louvre : 0); }
          else { c = type[i] === 2 ? CELL.small : CELL.window; const k = c === CELL.small ? 0.38 : w / 2, e0 = flags & F.surround ? S.trimW : dormer ? 0 : 0.05; let y0 = y + sill, y1 = y + sill + wh;
            if (!fits(x - k - e0, x + k + e0, y0 - 0.06, y1)) { if (attic && c === CELL.window && fits(x - 0.38 - e0, x + 0.38 + e0, y1 - 0.95, y1)) c = CELL.small; else c = 0; }
            if (c === CELL.window && flags & F.shutters && fits(x - k - tight / 2 - 0.02, x + k + tight / 2 + 0.02, y0, y1)) bit |= BIT.shutters; if (c === CELL.window && j === hoodRow) bit |= BIT.hood; }
          cells[j * cols + i] = c | bit; if (c) stats.windows++;
        } }
        for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) if (cells[j * cols + i] & BIT.balcony) { if (!i || !(cells[j * cols + i - 1] & BIT.balcony) || !inRun(i)) cells[j * cols + i] |= BIT.first; if (i === cols - 1 || !(cells[j * cols + i + 1] & BIT.balcony) || !inRun(i + 1)) cells[j * cols + i] |= BIT.last; }
        if (S.flags & F.ribbon) for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) if (!cells[j * cols + i] && closeBy[i] < floorY(j) + 0.5 && !(j === 0 && flags & F.shops)) { const y = floorY(j); if (y > o.bot - 0.2 && y + sill + wh < top(o, xc(i)) - 0.1) cells[j * cols + i] = CELL.window; }
      }
      const depth = balcony ? Math.min(S.balcony.depth, dormer ? 0 : 2.6) : 0; if (balcony && !solid) flags |= F.flatBalconies;
      d[o.at] = fb(W); d[o.at + 1] = fb(gy); d[o.at + 2] = fb(FH); d[o.at + 3] = fb(G0);
      d[o.at + 4] = fb(o.hL); d[o.at + 5] = fb(o.sL); d[o.at + 6] = fb(o.hR); d[o.at + 7] = fb(o.sR);
      d[o.at + 8] = fb(o.hP); d[o.at + 9] = fb(o.bot); d[o.at + 10] = fb(margin); d[o.at + 11] = fb(pitch);
      d[o.at + 12] = (cols | rows << 8 | mat << 16 | casements << 20 | bars << 24 | (S.balcony?.rail ?? 0) << 28) >>> 0; d[o.at + 13] = (flags & 0xFFFF | b.ao << 16 | Math.round(S.lit * 255) << 24) >>> 0; d[o.at + 14] = b.seed + Math.imul(stats.walls, 0x9E3779B1) >>> 0; d[o.at + 15] = (sn(o.nx) | sn(o.nz) << 16) >>> 0;
      d[o.at + 16] = half2(w, wh); d[o.at + 17] = half2(sill, S.depth); d[o.at + 18] = half2(S.trimW, depth); d[o.at + 19] = half2(plinthH, head);
      for (let k = 0; k < 10; k++) d[o.at + 20 + k] = paint[k]; d[o.at + 30] = nc; { let k = 0; const one = 1 / Math.max(0.3, w * wh), little = Math.min(1, 0.72 * one), big = Math.min(3, (pitch - 0.4) * Math.max(0, head - 0.5) * one); for (let i = 0; i < nc; i++) { const c = cells[i] & 7; if (c) k += c === CELL.small ? little : c === CELL.shop || c === CELL.gate ? big : 1; } d[o.at + 31] = fb(nc ? k / nc : 0); }      // share of the wall's grid that is window, in windows of the usual size
      write(o, hg);

      if (S.cloth && fine && flags & F.shops && !party) {                    // cloth awnings over the shop windows
        const P = (u, y, q) => [o.ox + o.tx * u + o.nx * q, y + b.foot + baseY, o.oz + o.tz * u + o.nz * q]; let rec = 0; for (let i = 0; i < cols; i++) if ((cells[i] & 7) === CELL.shop && r() < 0.8) { rec ||= partRecord(PART.awning, S.awning, r() < 0.6 ? [236, 232, 220] : S.awning, b.seed, 1, 1); awning(o, rec, P, margin + i * pitch + 0.1, margin + (i + 1) * pitch - 0.1, gy + head + 0.12, 0.05, 1.25, 0.62); } }
      // ---- balconies: solid slabs and railings, so that they stand out from the wall, hide what is behind them and throw real shadows
      if (balcony && solid) {
        const P = (u, y, q) => [o.ox + o.tx * u + o.nx * q, y + b.foot + baseY, o.oz + o.tz * u + o.nz * q], N = [o.nx, 0, o.nz], L = [-o.tx, 0, -o.tz], R = [o.tx, 0, o.tz], U = [0, 1, 0], D = [0, -1, 0]; let slab = 0, cloth = 0; const see = S.balcony.rail === RAIL.panel || S.balcony.rail === RAIL.boards ? KIND.parapet : KIND.rail;
        for (let j = 1; j < rows; j++) for (let i = 0; i < cols; i++) {
          if (!(cells[j * cols + i] & BIT.balcony) || !(cells[j * cols + i] & BIT.first)) continue; let k = i; while (!(cells[j * cols + k] & BIT.last)) k++;
          const x0 = Math.max(0.12, margin + i * pitch + Math.min(0.12, pitch * 0.05)), x1 = Math.min(W - 0.12, margin + (k + 1) * pitch - Math.min(0.12, pitch * 0.05)), y = floorY(j), y0 = y - SLAB, yr = y + RAIL_H, D0 = depth; stats.balconies++;
          slab ||= partRecord(PART.slab, S.balcony.stone ? S.trim : [186, 184, 178], S.trim, b.seed, 1, SLAB);
          quad(KIND.other, slab, N, P(x0, y0, D0), P(x1, y0, D0), P(x1, y, D0), P(x0, y, D0), [x0, 0, D0], [x1, 0, D0], [x1, SLAB, D0], [x0, SLAB, D0]); quad(KIND.other, slab, D, P(x0, y0, 0), P(x1, y0, 0), P(x1, y0, D0), P(x0, y0, D0), [x0, 0, 0], [x1, 0, 0], [x1, D0, D0], [x0, D0, D0]);
          quad(KIND.other, slab, L, P(x0, y0, 0), P(x0, y0, D0), P(x0, y, D0), P(x0, y, 0), [0, 0, 0], [D0, 0, D0], [D0, SLAB, D0], [0, SLAB, 0]); quad(KIND.other, slab, R, P(x1, y0, D0), P(x1, y0, 0), P(x1, y, 0), P(x1, y, D0), [D0, 0, D0], [0, 0, 0], [0, SLAB, 0], [D0, SLAB, D0]);
          quad(KIND.other, slab, U, P(x0, y, D0), P(x1, y, D0), P(x1, y, 0), P(x0, y, 0), [x0, D0, D0], [x1, D0, D0], [x1, 0, 0], [x0, 0, 0]);
          quad(see, o.at, N, P(x0, y, D0), P(x1, y, D0), P(x1, yr, D0), P(x0, yr, D0), [x0, y, D0], [x1, y, D0], [x1, yr, D0], [x0, yr, D0]);
          quad(see, o.at, L, P(x0, y, 0), P(x0, y, D0), P(x0, yr, D0), P(x0, yr, 0), [x0, y, 0], [x0, y, D0], [x0, yr, D0], [x0, yr, 0]); quad(see, o.at, R, P(x1, y, D0), P(x1, y, 0), P(x1, yr, 0), P(x1, yr, D0), [x1, y, D0], [x1, y, 0], [x1, yr, 0], [x1, yr, D0]);
          if (S.balcony.awnings && fine && r() < S.balcony.awnings) {                              // a cloth awning wound out over the balcony
            cloth ||= partRecord(PART.awning, S.awning, [236, 232, 220], b.seed, 1, 1); awning(o, cloth, P, x0, x1, y + FH - 0.42, 0.12, D0 * (0.75 + 0.3 * r()), 0.55);
          }
        }
      }
    }

    // ---- 6. Roofs
    const hv = i => h.v[i] / 100, open = fine ? new Map() : null; let trim = 0;
    for (const o of b.roofs) {
      const vg = i => hv(i) - o.v0, e = outline(o, vg), flat = o.ny > 0.985; profile(o, e, 0); const V1 = o.v1 - o.v0, type = roofOf(b, Math.acos(Math.min(1, o.ny)), random(b.look ^ 0x51ED27)), at = o.at = texels(5), d = data.a; let sky = 0, su = 0, sp = 0, sv = 0, sw = 0.78, sh = 1.18, sun = [0, 0, 0, 0];
      const under = (x0, x1, y1) => top(o, x0) > y1 && top(o, x1) > y1 && x0 > 0.5 && x1 < o.W - 0.5;
      if (!flat && level < 2 && [0, 1, 2, 8].includes(b.cls) && V1 > 3.2 && o.W > 5) {
        const south = o.nz > 0.2 || Math.abs(o.nx) > 0.8;
        if (south && r() < (b.cls === 1 ? 0.04 : 0.2)) { const w = Math.min(o.W - 2.4, 3 + 7 * r()), l = Math.min(V1 - 1.6, 1.75 * (1 + Math.floor(r() * 3))), x = (o.W - w) / 2, y = (V1 - l) * 0.6; if (w > 2 && l > 1.5 && under(x, x + w, y + l + 0.3)) sun = [x, y, x + w, y + l]; }     // solar panels
        if (!sun[2] && r() < 0.5) { sky = 1 + Math.floor(r() * Math.min(4, o.W / 3.2)); sp = Math.min(3.6, (o.W - 2) / sky); su = o.W / 2 - sp * (sky - 1) / 2; sv = Math.min(V1 - 1.9, 1.3 + 1.2 * r()); while (sky > 0 && !under(su - 0.6, su + (sky - 1) * sp + 0.6, sv + sh + 0.4)) { sky--; su = o.W / 2 - sp * (sky - 1) / 2; } }
      }
      d[at] = fb(o.W); d[at + 1] = fb(o.hP); d[at + 2] = fb(o.ny); d[at + 3] = (type | sky << 8 | b.ao << 16 | b.cls << 24) >>> 0;
      d[at + 4] = fb(o.hL); d[at + 5] = fb(o.sL); d[at + 6] = fb(o.hR); d[at + 7] = fb(o.sR);
      d[at + 8] = pack(b.roof, 0, 0.95); d[at + 9] = pack(S.pipe); d[at + 10] = b.seed; d[at + 11] = 0;
      d[at + 12] = half2(su, sp); d[at + 13] = half2(sv, sw); d[at + 14] = half2(sh, 0); d[at + 15] = 0; d[at + 16] = half2(sun[0], sun[1]); d[at + 17] = half2(sun[2], sun[3]); d[at + 18] = 0; d[at + 19] = 0;
      write(o, vg);
      if ((fine || solid && quality === 'high') && !b.soffit && !flat) {                // the model may have paper-thin roofs: they get an underside, or one would look through the eaves
        const n = V.face.n, m = (o.t1 - o.t0) * 3; for (const g of ['pos', 'nor', 'uv', 'face', 'idx']) V[g].room(m * 4); const rec = partRecord(PART.boards, [150, 128, 104], [150, 128, 104], b.seed, 1, 1); for (let k = o.t0; k < o.t1; k++) for (let q = 2; q >= 0; q--) { const i = index[tris[k] + q]; V.pos.a[V.pos.n++] = h.x[i] * sx - rim; V.pos.a[V.pos.n++] = h.y[i] * sy + baseY - 0.16; V.pos.a[V.pos.n++] = h.z[i] * sx - rim; V.nor.a[V.nor.n++] = i8(-o.nx); V.nor.a[V.nor.n++] = i8(-o.ny); V.nor.a[V.nor.n++] = i8(-o.nz); V.nor.n++; V.uv.a[V.uv.n++] = cm(h.u[i] / 100 - o.u0); V.uv.a[V.uv.n++] = cm(vg(i)); V.uv.n += 2; V.face.a[V.face.n++] = (KIND.soffit << 28 | rec / 4) >>> 0; } for (let k = 0; k < m; k++) V.idx.a[V.idx.n++] = n + k;
      }
      if (open) for (let k = 0; k < e.length; k += 6) { const a = e[k + 4], c = e[k + 5], A = h.x[a] + h.z[a] * 65536 + h.y[a] * 4294967296, C = h.x[c] + h.z[c] * 65536 + h.y[c] * 4294967296, key = A < C ? A + '_' + C : C + '_' + A; if (open.has(key)) open.set(key, null); else open.set(key, { o, a, c, v: Math.max(e[k + 1], e[k + 3]) }); }
    }
    // Edges of the roof that no other slope shares: gutters along the eaves, boards up the gables, a metal edge round flat roofs
    if (open) for (const q of open.values()) {
      if (!q) continue; const { o, a, c } = q, ax = h.x[a] * sx - rim, az = h.z[a] * sx - rim, ay = h.y[a] * sy + baseY, cx = h.x[c] * sx - rim, cz = h.z[c] * sx - rim, cy = h.y[c] * sy + baseY, l = Math.hypot(cx - ax, cz - az); if (l < 0.4) continue;
      const tx = (cx - ax) / l, tz = (cz - az) / l, nx = -tz, nz = tx, level2 = Math.abs(ay - cy) < 0.06, flat = o.ny > 0.985;     // the edge runs counter-clockwise from outside, so its right side is out
      const eave = level2 && !flat && q.v < 0.05, slim = o.W < 4 || o.v1 - o.v0 < 2.2 ? 0.55 : 1, w = eave ? GUTTER * slim : 0.03, g = eave ? GUTTER * slim : BOARD * slim, up = eave ? -0.01 : 0.02; trim ||= partRecord(PART.metal, S.pipe, S.pipe, b.seed, 1, GUTTER); const rec = trim, ex = nx * w, ez = nz * w, N = [nx, 0, nz];
      quad(KIND.other, rec, N, [ax + ex, ay - g, az + ez], [cx + ex, cy - g, cz + ez], [cx + ex, cy + up, cz + ez], [ax + ex, ay + up, az + ez], [0, 0, 0], [l, 0, 0], [l, g, 0], [0, g, 0]);
      if (eave) quad(KIND.other, rec, [0, -1, 0], [ax, ay - g, az], [cx, cy - g, cz], [cx + ex, cy - g, cz + ez], [ax + ex, ay - g, az + ez], [0, 0, 0], [l, 0, 0], [l, w, 0], [0, w, 0]);
    }
  }

  // ---- 7. Chimneys, solid balconies of the model, undersides
  const parts = new Map(); for (const o of pieces) {
    if (o.kind === KIND.wall && o.b || o.kind === KIND.roof && o.b) continue; const b = o.b ?? { id: -1, wall: [180, 176, 168], roof: [120, 90, 70], seed: 1, foot: 0, eaves: 3 }, chimney = o.kind === KIND.other && o.y0 - b.foot > b.eaves - 0.5, key = b.id * 4 + (o.kind === KIND.soffit ? 0 : chimney ? 1 : 2);
    if (o.kind === KIND.wall || o.kind === KIND.roof) o.kind = KIND.other; let at = parts.get(key); if (!at) { const r = random(b.seed ^ 0x2F6B), c = chimney ? chimneyOf(b, r) : { part: PART.plain, rgb: b.wall }, u = r() < 0.5 ? [138, 112, 86] : [206, 202, 192]; at = o.kind === KIND.soffit ? partRecord(PART.boards, u, u, b.seed, 1, 1) : partRecord(c.part, c.rgb, c.rgb, b.seed, 1, 1); parts.set(key, at); }
    o.at = at; write(o, i => (h.v[i] / 100));
  }

  const rowsOut = Math.max(1, Math.ceil(data.n / 4 / DATA_WIDTH)), out = new Uint32Array(rowsOut * DATA_WIDTH * 4); out.set(data.a.subarray(0, data.n));
  const nvOut = V.face.n, pos = V.pos.used.slice(), box = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < box[k]) box[k] = v; if (v > box[k + 3]) box[k + 3] = v; }
  return { facade: true, nv: nvOut, ni: V.idx.n, position: pos, normal: V.nor.used.slice(), uvn: V.uv.used.slice(), face: V.face.used.slice(), index: nvOut > 65535 ? V.idx.used.slice() : new Uint16Array(V.idx.used), data: out, rows: rowsOut, box, stats };
}
// Buffers to hand over when this ran in a worker.
export const transferables = p => [p.position.buffer, p.normal.buffer, p.uvn.buffer, p.face.buffer, p.index.buffer, p.data.buffer];
// For the tile worker: the inflated section and its header entry in, [result, buffers to hand over] out. tile: {level, i, j, size, y0, y1}, as in the header of the file.
export function prepareSection(buffer, head, tile, quality) { const a = houseArrays(buffer, head); a.head = head; const p = prepareHouses(a, tile, { quality }); return [p, transferables(p)]; }
