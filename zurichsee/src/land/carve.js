// Which triangles of a tile a picture needs. Runs once for each tile, when its mesh is made (0.1 to 1 ms), and only changes the order of the triangles or copies some of them into a second list; no corner is touched.
//  - Close to the shore (levels 0 and 1): the lake bed deeper than DEEP comes last. The water in front of it lets nothing through in the main picture: what shows of the bed is read from the picture under the surface.
//  - Far away (level 2 and up): sorted by their lowest corner, so that "all that reaches down below the eye" is one run at the front. Only that much of the far country can hide water that lies behind it.
//  - Tiles of which finer ones cover some quarters for good: a list of its own with only the triangles in the quarters that are left. Those that cross the cut come first, because only they need the pixel by pixel test.
export const DEEP = 1.2;           // m under the still water; no trough of a wave or of the wake reaches that far down
export const STEPS = Float64Array.of(1.5, 2.5, 3.5, 5, 7.5, 11, 16, 24, 40), N = STEPS.length + 1;       // m above the lake
// How many entries of a sorted list reach down below y (m).
export const below = (steps, y) => { let k = 0; while (k < STEPS.length && STEPS[k] < y) k++; return steps[k]; };

// index: the list, sorted in place. at: corners, `stride` numbers each, x y z first; x and z times kx = share of the tile, y0 + y times ky = metres above the lake.
// from: first entry of the triangles at the water (near tiles), or -1 for a tile that is sorted by height. holes: bits of the quarters without finer tiles, 0 = no second list. rim: how far a piece may reach over the cut (share of the tile), as in land.js.
// Returns {seen: entries for the main picture, steps: entries below each of STEPS (and all), low: lowest corner (m), cut: null or {index, edge: entries at the cut, steps, low, box}}.
export function carve(index, { at, stride, kx, ky = 1, y0 = 0, from = 0, holes = 0, rim = 0 }) {
  const ni = index.length, nt = ni / 3, sort = from < 0, of = new Uint8Array(nt), side = holes ? new Uint8Array(nt) : null, full = new Uint32Array(N + 1), part = new Uint32Array(N + 1), box = [9, 1e9, 9, -9, -1e9, -9]; let edge = 0, inner = 0, low = 1e9, seen = ni, deep = 0;
  for (let t = 0, i = 0; t < nt; t++, i += 3) {
    const a = index[i] * stride, b = index[i + 1] * stride, c = index[i + 2] * stride, ya = y0 + at[a + 1] * ky, yb = y0 + at[b + 1] * ky, yc = y0 + at[c + 1] * ky, y = Math.min(ya, yb, yc); let k = 0;
    if (sort) { while (k < N - 1 && y >= STEPS[k]) k++; full[k + 1]++; if (y < low) low = y; } else if (i >= from && Math.max(ya, yb, yc) < -DEEP) { k = 1; deep++; } of[t] = k;
    if (holes && (sort || !k)) {
      const xa = at[a] * kx, xb = at[b] * kx, xc = at[c] * kx, za = at[a + 2] * kx, zb = at[b + 2] * kx, zc = at[c + 2] * kx, x0 = Math.min(xa, xb, xc), x1 = Math.max(xa, xb, xc), z0 = Math.min(za, zb, zc), z1 = Math.max(za, zb, zc);
      if (!(quarters(x0 - rim, x1 + rim, z0 - rim, z1 + rim) & holes)) continue;
      if (quarters(x0, x1, z0, z1) & ~holes) { side[t] = 2; edge++; } else { side[t] = 1; inner++; part[k + 1]++; }
      if (x0 < box[0]) box[0] = x0; if (y < box[1]) box[1] = y; if (z0 < box[2]) box[2] = z0; if (x1 > box[3]) box[3] = x1; const top = Math.max(ya, yb, yc); if (top > box[4]) box[4] = top; if (z1 > box[5]) box[5] = z1;
    }
  }
  let cut = null; const T = index.constructor;
  if (edge + inner) { const list = new T(3 * (edge + inner)), next = new Uint32Array(N); for (let k = 0, s = edge; k < N; k++) { next[k] = s; s += part[k + 1]; } let e = 0; for (let t = 0; t < nt; t++) if (side[t]) { const p = 3 * (side[t] === 2 ? e++ : next[sort ? of[t] : 0]++); list[p] = index[3 * t]; list[p + 1] = index[3 * t + 1]; list[p + 2] = index[3 * t + 2]; } cut = { index: list, edge: 3 * edge, steps: Uint32Array.from(next, v => 3 * v), low: box[1], box }; }
  if (sort) { const list = new T(ni), next = new Uint32Array(N); for (let k = 0, s = 0; k < N; k++) { next[k] = s; s += full[k + 1]; } for (let t = 0; t < nt; t++) { const p = 3 * next[of[t]]++; list[p] = index[3 * t]; list[p + 1] = index[3 * t + 1]; list[p + 2] = index[3 * t + 2]; } index.set(list); return { seen, steps: Uint32Array.from(next, v => 3 * v), low, cut }; }
  if (deep) { const list = index.slice(); let a = 0, b = ni - 3 * deep; seen = b; for (let t = 0; t < nt; t++) { const p = of[t] ? b : a; if (of[t]) b += 3; else a += 3; index[p] = list[3 * t]; index[p + 1] = list[3 * t + 1]; index[p + 2] = list[3 * t + 2]; } }
  return { seen, steps: null, low, cut };
}
// Bits of the quarters that a box touches: 1 north-west, 2 north-east, 4 south-west, 8 south-east.
const quarters = (x0, x1, z0, z1) => { const x = (x0 < 0.5 ? 1 : 0) | (x1 >= 0.5 ? 2 : 0); return (z0 < 0.5 ? x : 0) | (z1 >= 0.5 ? x << 2 : 0); };
