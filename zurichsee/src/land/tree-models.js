// Shapes of the trees, all generated: skeletons, twigs with leaves for the atlas, and the crowns built from them.
// Nothing here is measured. Heights, crown radii, kinds and colours of the real trees come with the tiles and only scale and tint these models.
const TAU = Math.PI * 2;
export const rng = seed => { let a = (seed * 2654435761) >>> 0 || 1; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; };
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = a => Math.hypot(a[0], a[1], a[2]), norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], mix = (a, b, t) => a + (b - a) * t, mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const ball = R => { for (;;) { const v = [R() * 2 - 1, R() * 2 - 1, R() * 2 - 1], l = len(v); if (l < 1 && l > 0.05) return mul(v, 1 / l); } };
const across = (d, hint) => { const s = cross(d, hint); return len(s) < 1e-3 ? norm(cross(d, [1, 0.3, 0.2])) : norm(s); };

// ---- Layers of the leaf atlas ----------------------------------------------------------------------------------------------
export const LEAF = { lime: 0, beech: 1, plane: 2, poplar: 3, willow: 4, spruce: 5, bush: 6, reed: 7, bark: 8, planeBark: 9 };
export const LEAF_LAYERS = 10;

// One twig as a list of small parts in the unit square (x -0.5..0.5, y 0..1 from the foot of the twig, z towards the viewer).
// part: shape, foot, direction, sideways, length, width, brightness (1 = mean), hue 0..1 (blue green .. yellow green), wood 0..1
class Sprig {
  constructor(seed) { this.R = rng(seed); this.parts = { leaf: [], lobed: [], needle: [], stem: [] }; }
  put(shape, p, dir, side, l, w, bright, hue, wood = 0) { this.parts[shape].push(...p, ...dir, ...side, l, w, bright, hue, wood, clamp(0.5 + p[2] * 3.2)); }
  stem(points, r0, r1, bright = 0.8) { for (let i = 0; i + 1 < points.length; i++) { const d = sub(points[i + 1], points[i]), l = len(d), t = i / (points.length - 1), u = norm(d); this.put('stem', points[i], u, across(u, [0, 0, 1]), l * 1.04, 2 * mix(r0, r1, t), bright, 0.4, 1); } }
  // Leaves in two ranks along a curved twig, blades turned towards the light (the viewer), each a little different.
  twig(from, dir, l, n, leaf, o = {}) {
    const R = this.R, pts = [from], steps = 5, bend = o.bend ?? 0.25, turn = (R() - 0.5) * bend, side0 = across(dir, [0, 0, 1]); let d = dir;
    for (let i = 0; i < steps; i++) { d = norm(add(add(d, side0, turn / steps * 2), [0, -(o.droop ?? 0) / steps, 0])); pts.push(add(pts[i], d, l / steps)); }
    this.stem(pts, o.r ?? 0.0035, 0.0012);
    for (let i = 0; i < n; i++) {
      const t = mix(o.bare ?? 0.12, 1, (i + R() * 0.6) / n), k = Math.min(steps - 1, Math.floor(t * steps)), p = mix3(pts[k], pts[k + 1], t * steps - k), u = norm(sub(pts[k + 1], pts[k])), s = across(u, [0, 0, 1]), sg = i & 1 ? 1 : -1;
      const a = mix(1.05, 0.35, t) + (R() - 0.5) * 0.7, out = norm([u[0] * Math.cos(a) + s[0] * sg * Math.sin(a), u[1] * Math.cos(a) + s[1] * sg * Math.sin(a) - (o.hang ?? 0.15), (R() - 0.42) * (o.tilt ?? 0.9)]);
      const face = norm([(R() - 0.5) * (o.roll ?? 0.9), (R() - 0.35) * (o.roll ?? 0.9), 1]), sd = norm(cross(out, face)), size = leaf.l * (0.72 + 0.5 * R()) * mix(1, 0.75, t * t);
      this.put(leaf.shape, add(p, [0, 0, (R() - 0.5) * (o.deep ?? 0.10)]), out, sd, size, size * leaf.w, 0.80 + 0.42 * R() + 0.10 * t, clamp(0.25 + 0.55 * R() + 0.2 * t));
    }
    return pts;
  }
}
// A spray that fills the card: main twig and side twigs, seen from its sunny side.
function spray(seed, leaf, o) {
  const s = new Sprig(seed), R = s.R, main = s.twig([0, 0.0, 0], norm([(R() - 0.5) * 0.15, 1, 0]), 0.93, o.main, leaf, { ...o, r: 0.006, bend: 0.3 });
  for (let i = 0; i < o.sides; i++) {
    const t = mix(0.04, 0.80, (i + 0.5 * R()) / o.sides), k = Math.floor(t * 5), p = mix3(main[k], main[k + 1], t * 5 - k), sg = i & 1 ? 1 : -1, a = mix(1.15, 0.55, t) + (R() - 0.5) * 0.35, l = mix(0.50, 0.26, t) * (0.55 + 0.6 * R());
    const d = norm([Math.sin(a) * sg, Math.cos(a), (R() - 0.5) * 0.25]), q = s.twig(p, d, l, Math.round(o.each * l / 0.4), leaf, { ...o, r: 0.0032 });
    for (let j = 0; j < (o.sub ?? 0); j++) { const m = q[1 + Math.floor(R() * 3)], b = (R() < 0.5 ? -1 : 1) * (0.6 + 0.4 * R()); s.twig(m, norm([d[0] * Math.cos(b) - d[1] * Math.sin(b), d[0] * Math.sin(b) + d[1] * Math.cos(b), 0]), l * 0.5, Math.round(o.each * 0.5), leaf, { ...o, r: 0.0022 }); }
  }
  // Gaps between the twigs, or the spray would be a green sheet
  const holes = [...Array(o.holes ?? 7)].map(() => [(R() - 0.5) * 0.9, 0.12 + 0.85 * R(), 0.035 + 0.05 * R()]);
  for (const k of ['leaf', 'lobed']) { const a = s.parts[k], b = []; for (let i = 0; i < a.length; i += 15) { const x = a[i] + a[i + 3] * a[i + 9] * 0.5, y = a[i + 1] + a[i + 4] * a[i + 9] * 0.5; if (!holes.some(h => Math.hypot(x - h[0], y - h[1]) < h[2])) for (let j = 0; j < 15; j++) b.push(a[i + j]); } s.parts[k] = b; }
  return fit(s.parts);
}
// Pulls a spray into its card, so that no leaf is cut off at the edge.
function fit(parts) {
  let x0 = 0, x1 = 0, y0 = 0, y1 = 0; const each = f => { for (const k in parts) for (let a = parts[k], i = 0; i < a.length; i += 15) f(a, i); };
  each((a, i) => { for (const t of [0, 1]) { const x = a[i] + a[i + 3] * a[i + 9] * t, y = a[i + 1] + a[i + 4] * a[i + 9] * t; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } });
  const kx = 0.485 / Math.max(-x0, x1), ky = 0.985 / (y1 - y0); each((a, i) => { a[i] *= kx; a[i + 1] = (a[i + 1] - y0) * ky; a[i + 9] *= Math.min(kx, ky); a[i + 10] *= Math.min(kx, ky); });
  each((a, i) => { if (a[i + 13] > 0) a[i + 9] *= 1.15; }); return parts;
}
function willowStrands(seed) {     // hanging shoots; the card is about three times as high as wide, so widths are stretched here. y = 0 is the top end
  const s = new Sprig(seed), R = s.R, wide = 2.6;
  for (let k = 0; k < 15; k++) {
    let x = (k + 0.5 + (R() - 0.5) * 0.9) / 15 * 0.86 - 0.43, y = R() * 0.10, z = (R() - 0.5) * 0.10; const end = 0.70 + 0.29 * R(), pts = [[x * 0.72, y, z]], n = 9; let v = (R() - 0.5) * 0.04;
    for (let i = 1; i <= n; i++) { v += (R() - 0.5) * 0.02; x += v / n; pts.push([mix(x * 0.72, x, Math.min(1, i / 3)), y + (end - y) * i / n, z]); } s.stem(pts, 0.004, 0.0015, 0.95);
    for (let i = 0; i < 46; i++) {
      const t = (i + R()) / 46, q = Math.min(n - 1, Math.floor(t * n)), p = mix3(pts[q], pts[q + 1], t * n - q), sg = i & 1 ? 1 : -1, a = 0.35 + 0.35 * R(), d = norm([Math.sin(a) * sg, Math.cos(a) / wide * 1.9, (R() - 0.5) * 0.6]), f = norm([(R() - 0.5) * 1.4, (R() - 0.5) * 0.6, 1]);
      s.put('leaf', p, d, norm(cross(d, f)), 0.052 * (0.8 + 0.5 * R()), 0.0135, 0.78 + 0.5 * R(), clamp(0.35 + 0.6 * R()));
    }
  }
  return s.parts;
}
function spruceBough(seed) {       // a flat bough from above: main axis, side twigs forward at 50 degrees, needles all round
  const s = new Sprig(seed), R = s.R;
  const needles = (pts, l, per, bright) => { const n = pts.length - 1; for (let i = 0; i < per; i++) { const t = (i + R()) / per, k = Math.min(n - 1, Math.floor(t * n)), p = mix3(pts[k], pts[k + 1], t * n - k), u = norm(sub(pts[k + 1], pts[k])), sd = across(u, [0, 0, 1]), sg = i & 1 ? 1 : -1, a = 0.75 + 0.45 * R(), d = norm([u[0] * Math.cos(a) + sd[0] * sg * Math.sin(a), u[1] * Math.cos(a) + sd[1] * sg * Math.sin(a), (R() - 0.3) * 0.8]);
    s.put('needle', add(p, [0, 0, 0.012 * R()]), d, across(d, norm([(R() - 0.5), (R() - 0.5), 1])), l * (0.8 + 0.4 * R()), 0.0062, bright * (0.75 + 0.5 * R()), clamp(0.15 + 0.4 * R() + 0.3 * t)); } };
  const main = [[0, 0, 0]]; for (let i = 1; i <= 8; i++) main.push([0.02 * Math.sin(i * 0.8), i / 8 * 0.96, 0]); s.stem(main, 0.009, 0.002, 0.7); needles(main, 0.030, 170, 1);
  for (let i = 0; i < 26; i++) {
    const t = 0.03 + 0.90 * (i + 0.4 * R()) / 26, sg = i & 1 ? 1 : -1, a = mix(1.05, 0.62, t) + (R() - 0.5) * 0.2, l = Math.min(0.47, mix(0.46, 0.10, Math.pow(t, 1.15)) * (0.8 + 0.35 * R())), p = [0.02 * Math.sin(t * 6.4), t * 0.96, (R() - 0.5) * 0.10], pts = [p]; let d = [Math.sin(a) * sg, Math.cos(a), 0];
    for (let j = 0; j < 4; j++) { d = norm(add(d, [0, -0.05, 0])); pts.push(add(pts[j], d, l / 4)); } s.stem(pts, 0.004, 0.0014, 0.7); needles(pts, 0.027, Math.round(300 * l), 0.92 + 0.2 * R());
    for (let j = 0; j < 4; j++) { const m = pts[1 + (j >> 1)], b = (j & 1 ? 1 : -1) * 0.75, e = norm([d[0] * Math.cos(b) - d[1] * Math.sin(b), d[0] * Math.sin(b) + d[1] * Math.cos(b), 0]), q = [m, add(m, e, l * 0.16), add(m, e, l * 0.32)]; s.stem(q, 0.002, 0.001, 0.7); needles(q, 0.024, Math.round(110 * l), 1.05); }
  }
  return s.parts;
}
function reedStalks(seed) {        // Phragmites: straight stalks, long leaves that hang to one side, dark brown plumes; card 1.4 times as high as wide
  const s = new Sprig(seed), R = s.R;
  for (let k = 0; k < 26; k++) {
    const x = (k + R()) / 26 * 0.90 - 0.45, z = (R() - 0.5) * 0.14, h = 0.66 + 0.30 * R(), lean = (R() - 0.5) * 0.10, pts = [0, 0.25, 0.5, 0.75, 1].map(t => [x + lean * t * t, h * t, z]); s.stem(pts, 0.0042, 0.002, 1.15);
    for (let i = 0; i < 9; i++) { const t = 0.22 + 0.72 * (i + R() * 0.7) / 9, q = Math.min(3, Math.floor(t * 4)), p = mix3(pts[q], pts[q + 1], t * 4 - q), sg = (R() < 0.22 ? -1 : 1) * (k % 6 ? 1 : -1), a = 0.20 + 0.50 * R() * R() + 0.12 * R(), d = norm([Math.sin(a) * sg, Math.cos(a), (R() - 0.5) * 0.8]), f = norm([(R() - 0.5) * 1.2, 0.35, 1]); s.put('leaf', p, d, norm(cross(d, f)), 0.17 * (0.7 + 0.6 * R()), 0.0125, 0.75 + 0.5 * R(), clamp(0.3 + 0.7 * R())); }
    if (R() < 0.32) for (let i = 0; i < 26; i++) { const t = i / 26, p = add(pts[4], [0.012 * t * Math.sign(lean || 1), 0.075 * t - 0.01, 0]), a = (R() - 0.5) * 1.7 * (1 - t * 0.5) + 0.25 * Math.sign(lean || 1), d = [Math.sin(a), Math.cos(a), 0]; s.put('needle', p, d, [d[1], -d[0], 0], 0.040 * (1.1 - t), 0.0055, 0.55 + 0.3 * R(), 0.5, 1); }
  }
  return s.parts;
}
export const SPRIGS = [
  () => spray(11, { shape: 'leaf', l: 0.092, w: 0.80 }, { main: 16, sides: 11, each: 15, sub: 2, hang: 0.25, deep: 0.16 }),
  () => spray(23, { shape: 'leaf', l: 0.076, w: 0.60 }, { main: 18, sides: 13, each: 17, sub: 2, hang: 0.05, deep: 0.10, roll: 0.7 }),
  () => spray(37, { shape: 'lobed', l: 0.108, w: 1.05 }, { main: 16, sides: 12, each: 12, sub: 1, hang: 0.40, deep: 0.18 }),
  () => spray(41, { shape: 'leaf', l: 0.062, w: 0.92 }, { main: 24, sides: 14, each: 20, sub: 2, hang: 0.30, deep: 0.16, roll: 1.4 }),
  () => willowStrands(53), () => spruceBough(61),
  () => spray(71, { shape: 'leaf', l: 0.066, w: 0.55 }, { main: 22, sides: 14, each: 22, sub: 2, hang: 0.0, deep: 0.18, roll: 1.2 }),
  () => reedStalks(83),
];
// Outlines of the parts in local coordinates: x sideways (width 1), y along (length 1), z out of the blade.
export const SHAPES = (() => {
  const make = (v, t) => ({ v: new Float32Array(v.flat()), t: new Uint16Array(t.flat()) }), droop = y => -0.22 * y * y;
  const ys = [0, 0.16, 0.42, 0.72, 1], ws = [0.02, 0.37, 0.50, 0.33, 0], leaf = [], lt = [];
  ys.forEach((y, i) => leaf.push([-ws[i], y, 0.16 * ws[i] + droop(y)], [0, y, droop(y)], [ws[i], y, 0.16 * ws[i] + droop(y)]));
  for (let i = 0; i < 4; i++) { const a = i * 3; lt.push([a, a + 1, a + 3], [a + 1, a + 4, a + 3], [a + 1, a + 2, a + 4], [a + 2, a + 5, a + 4]); }
  const lobed = [[0, 0.36, 0]], bt = [], tips = [[-0.16, 0.02], [-0.30, 0.10], [-0.24, 0.24], [-0.50, 0.42], [-0.30, 0.50], [-0.38, 0.80], [-0.13, 0.64], [0, 1.0]], ring = [[0, 0.06], ...tips, ...tips.slice(0, -1).reverse().map(p => [-p[0], p[1]])];
  for (const [x, y] of ring) lobed.push([x, y, 0.22 * Math.abs(x) - 0.20 * Math.hypot(x, y - 0.36) ** 2 * 2]); for (let i = 1; i <= ring.length; i++) bt.push([0, i, i % ring.length + 1]);
  return { leaf: make(leaf, lt), lobed: make(lobed, bt), needle: make([[-0.5, 0, 0], [0.5, 0, 0], [0.3, 0.8, 0], [0, 1, 0], [-0.3, 0.8, 0]], [[0, 1, 2], [0, 2, 4], [4, 2, 3]]), stem: make([[-0.5, 0, 0], [0, 0, 0.5], [0.5, 0, 0], [-0.5, 1, 0], [0, 1, 0.5], [0.5, 1, 0]], [[0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4]]) };
})();

// ---- Building a tree -------------------------------------------------------------------------------------------------------
// Vertex data of one level of detail. n: normal of the crown there (soft, for light), f: normal of the card or bark, t: its sideways axis.
class Shape {
  constructor() { this.p = []; this.n = []; this.f = []; this.t = []; this.uv = []; this.i = []; this.count = 0; }
  vert(p, n, ao, f, sway, t, phase, u, v, layer) { this.p.push(...p); const b = x => Math.round(clamp(x, -1, 1) * 127); this.n.push(b(n[0]), b(n[1]), b(n[2]), b(ao)); this.f.push(b(f[0]), b(f[1]), b(f[2]), b(sway)); this.t.push(b(t[0]), b(t[1]), b(t[2]), b(phase)); this.uv.push(u, v, layer); return this.count++; }
  tube(pts, radii, sides, layer, ao = 0.75, repeat = 1) {
    if (pts.length < 2) return; let s = across(norm(sub(pts[1], pts[0])), [0.1, 0.2, 1]), run = 0; const first = this.count, H = this.H;
    for (let k = 0; k < pts.length; k++) {
      const d = norm(sub(pts[Math.min(k + 1, pts.length - 1)], pts[Math.max(k - 1, 0)])); s = norm(sub(s, mul(d, dot(s, d)))); const q = cross(d, s); if (k) run += len(sub(pts[k], pts[k - 1]));
      for (let j = 0; j <= sides; j++) { const a = j / sides * TAU, n = add(mul(s, Math.cos(a)), q, Math.sin(a)), t = add(mul(s, -Math.sin(a)), q, Math.cos(a)), p = add(pts[k], n, radii[k]); this.vert(p, n, ao, n, 0.02 + 0.5 * clamp(p[1] / H) ** 2 * clamp(0.12 / (radii[k] + 0.02)), t, 0, j / sides * repeat, run / 1.6, layer); }
    }
    for (let k = 0; k + 1 < pts.length; k++) for (let j = 0; j < sides; j++) { const a = first + k * (sides + 1) + j, b = a + sides + 1; this.i.push(a, a + 1, b, a + 1, b + 1, b); }
  }
  // A leaf card from its foot along dir. fold: the middle is raised, so that it never looks flat. light(p) gives soft normal and sky share.
  card(foot, dir, face, w, l, layer, light, o = {}) {
    const f0 = norm(sub(face, mul(dir, dot(face, dir)))), s = norm(cross(dir, f0)), fold = o.fold ?? 0.16, sag = o.sag ?? 0.10, u0 = o.flip ? 1 : 0, phase = o.phase ?? 0, cols = o.flat ? 2 : 3, rows = o.rows ?? 2, id = []; const sway = o.sway ?? 0.6;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1), v = r / (rows - 1), x = (u - 0.5) * w * (o.taper ? mix(o.taper, 1, v) : 1), y = v * l, h = (0.5 - Math.abs(u - 0.5)) * 2 * fold * w - sag * l * v * v; let p = add(add(add(foot, s, x), dir, y), f0, h); if (o.shape) p = o.shape(p, u, v);
      const n = light(p), nf = o.flat ? f0 : norm(add(f0, s, (u - 0.5) * 2 * fold * 1.6)); id.push(this.vert(p, n, n[3], nf, sway * (0.35 + 0.65 * v), s, phase, u0 ? 1 - u : u, v, layer));
    }
    for (let r = 0; r + 1 < rows; r++) for (let c = 0; c + 1 < cols; c++) { const a = id[r * cols + c], b = id[r * cols + c + 1], d = id[(r + 1) * cols + c], e = id[(r + 1) * cols + c + 1]; this.i.push(a, b, d, b, e, d); }
  }
}
// Trunk and limbs that reach every clump of leaves: each clump hangs on the nearest limb that is already there and lies below it, and limbs grow thicker with what they carry.
function limbs(R, trunk, targets, o) {
  const nodes = trunk.map((p, i) => ({ p, up: i - 1, load: 0 })), chains = [];
  const order = targets.map((t, i) => i).sort((a, b) => (len(sub(targets[a], trunk[o.fork ?? 1])) - len(sub(targets[b], trunk[o.fork ?? 1]))));
  for (const i of order) {
    const t = targets[i]; let best = 0, cost = 1e9; for (let k = o.fork ?? 1; k < nodes.length; k++) { const d = sub(t, nodes[k].p), l = len(d), rise = d[1] / (l + 1e-6), c = l * (1 + (o.climb ?? 1.2) * Math.max(0, (o.rise ?? 0.25) - rise)) + 0.012 * k ** 0.5; if (l > 0.25 && c < cost) { cost = c; best = k; } }
    const a = nodes[best], d = sub(t, a.p), l = len(d), back = nodes[Math.max(a.up, 0)].p, grow = norm(add(norm(sub(a.p, back)), norm(d), 1.1)), n = Math.max(2, Math.round(l / (o.step ?? 1.1))), chain = [best]; let from = best;
    for (let k = 1; k <= n; k++) { const s = k / n, c = add(a.p, grow, l * 0.45), p = add(add(mul(a.p, (1 - s) ** 2), c, 2 * s * (1 - s)), t, s * s), w = l * (o.wild ?? 0.05) * Math.sin(s * Math.PI); nodes.push({ p: add(p, ball(R), w), up: from, load: 0 }); from = nodes.length - 1; chain.push(from); }
    chains.push(chain); for (let k = from; k >= 0; k = nodes[k].up) nodes[k].load++;
  }
  return { nodes, chains };
}
function drawLimbs(S, tree, base, twig, bark, sides, minRadius) {
  const { nodes, chains } = tree, rad = n => Math.max(twig, base * Math.pow(n.load / Math.max(1, nodes[0].load), 0.46));
  for (const c of chains) { const end = nodes[c.at(-1)]; let list = c; const r0 = rad(nodes[c[1]]); if (r0 < minRadius) continue; S.tube(list.map(k => nodes[k].p), list.map((k, i) => i === 0 ? r0 * 1.05 : k === c.at(-1) ? twig * 0.6 : rad(nodes[k])), r0 > base * 0.35 ? sides : r0 > base * 0.12 ? Math.max(4, sides - 3) : 3, bark, 0.62, r0 > base * 0.3 ? 2 : 1); void end; }
}

// Crowns of broadleaved trees: clumps in an envelope, limbs to them, twigs around each.
function broadleaf(o, detail) {
  const R = rng(o.seed), { H, R: W, foot } = o, yc = mix(foot, 1, o.belly ?? 0.42) * H, prof = y => { const t = (y / H - foot) / (1 - foot); if (t <= 0 || t >= 1) return 0; const b = o.belly ?? 0.42, q = t < b ? (b - t) / b : (t - b) / (1 - b); return W * Math.pow(1 - Math.pow(q, o.low && t < b ? o.low : o.high ?? 2.1), 0.5); };
  const lumps = [...Array(7)].map(() => ({ d: ball(R), a: (R() - 0.35) * (o.rough ?? 0.35) })), bulge = d => { let k = 1; for (const l of lumps) k += l.a * Math.max(0, dot(l.d, d)) ** 4; return k; };
  const trunk = []; let x = 0, z = 0; const top = o.leader ?? 0.72, tn = 9; for (let i = 0; i <= tn; i++) { trunk.push([x, i / tn * top * H, z]); x += (R() - 0.5) * 0.035 * H / tn * (o.wander ?? 2.5); z += (R() - 0.5) * 0.035 * H / tn * (o.wander ?? 2.5); }
  const clumps = []; let r = o.clump * W;
  for (let k = 0; k < 4000 && clumps.length < o.clumps; k++) {
    const y = mix(foot, 1, 0.03 + 0.95 * R()) * H, a = R() * TAU, inner = R() < (o.inner ?? 0.24), m = prof(y); if (R() > Math.pow(m / W, 0.8) + 0.12) continue;
    let s = inner ? 0.15 + 0.45 * Math.sqrt(R()) : 1; const d = norm([Math.cos(a), (y - yc) / H * 2, Math.sin(a)]), rr = r * (0.78 + 0.5 * R()), e = Math.max(0, m * bulge(d) - rr * 0.55) * s, p = [Math.cos(a) * e, clamp(y, (foot + 0.02) * H + rr * 0.4, H - rr * 0.75), Math.sin(a) * e];
    if (clumps.some(c => len(sub(c.p, p)) < (c.r + rr) * (o.gap ?? 0.46))) { if (k > 1500) r *= 0.9995; continue; } clumps.push({ p, r: rr, k: clumps.length });
  }
  const hh = (1 - foot) * H / 2, mid = [0, (foot + 1) / 2 * H, 0], S = new Shape(); S.H = H;
  const light = c => p => {     // soft normal: half clump, half crown; share of the sky: less inside the crown, inside the clump and underneath
    const a = norm(sub(p, c.p)), q = sub(p, mid), b = norm([q[0] / W, q[1] / hh * 0.9 + 0.12, q[2] / W]), n = norm(add(mul(a, 0.62), b, 0.60)), e = Math.max(prof(p[1]), 0.2 * W), s = clamp(Math.hypot(p[0], p[2]) / e), depth = Math.max(s, clamp((p[1] - mid[1]) / hh)), open = smooth(0.15, 1.02, depth), i = clamp(len(sub(p, c.p)) / c.r); n[3] = clamp((0.20 + 0.80 * open) * (0.50 + 0.50 * smooth(0.2, 1.05, i)) * (0.80 + 0.20 * a[1])); return n; };
  const wood = limbs(R, trunk, clumps.map(c => c.p), { fork: Math.max(1, Math.round(tn * Math.max(0.14, foot * 0.95) / top)), climb: o.climb, rise: o.rise, step: 1.3 * H / 20, wild: 0.06 }), base = o.trunk ?? H * 0.017;
  const flare = trunk.map((p, i) => base * Math.pow(Math.max(0.06, 1 - i / tn * 0.96), 0.8) * (i === 0 ? 1.35 : 1)); if (detail < 2) S.tube([[0, -0.6, 0], ...trunk], [flare[0] * 1.1, ...flare], detail ? 6 : 9, o.bark, 0.7, 3); drawLimbs(S, wood, base, 0.014 * H / 20, o.bark, detail ? 4 : 6, detail ? base * 0.16 : 0);
  const each = detail ? Math.max(4, Math.round(o.cards * 0.45)) : o.cards, grow = detail ? 1.36 : 1;
  for (const c of clumps) {
    const lt = light(c), out = norm(add(norm(sub(c.p, mid)), [0, 0.25, 0])), Q = rng(o.seed * 131 + c.k), ph = Q();
    for (let k = 0; k < each; k++) {
      const shell = k % 4 < 3, d0 = norm(add(ball(Q), out, 0.55)), l = o.card * (0.8 + 0.4 * Q()) * grow, w = l * (o.aspect ?? 0.95); let dir, face, foot0;
      if (shell) { const tan = norm(add(cross(d0, ball(Q)), [0, o.hang ?? -0.1, 0])); face = norm(add(d0, ball(Q), 0.55)); dir = norm(add(tan, d0, 0.25)); foot0 = add(add(c.p, d0, c.r * (0.40 + 0.55 * Q())), dir, -l * 0.5); }
      else { dir = norm(add(d0, [0, o.hang ?? -0.1, 0])); face = norm(add(norm(add([0, 1, 0], out, 0.8)), ball(Q), 0.6)); foot0 = add(c.p, d0, c.r * 0.35); }
      S.card(foot0, dir, face, w, l, o.leaf, lt, { flip: Q() < 0.5, phase: ph * 0.6 + Q() * 0.4, sway: o.sway ?? 0.6, flat: detail > 0 });
    }
  }
  return S;
}
// Spruce and fir: whorls of boughs that sag and lift at the tip.
function conifer(o, detail) {
  const R = rng(o.seed), { H, R: W, foot } = o, S = new Shape(); S.H = H; const base = o.trunk ?? H * 0.013, prof = t => W * Math.pow(1 - t, o.taper ?? 0.85) * (0.82 + 0.18 * smooth(0, 0.12, t)) + 0.10;
  const trunk = [...Array(9)].map((_, i) => [0.05 * Math.sin(i * 1.7) * i / 8, (i === 0 ? -0.5 : i / 8 * H * 0.99), 0.05 * Math.cos(i * 2.1) * i / 8]); S.tube(trunk, trunk.map((_, i) => base * (1 - i / 8.3) + 0.01), detail ? 5 : 8, o.bark, 0.6, 2);
  const step = (detail ? 1.45 : 1) * o.whorl, light = p => { const t = clamp((p[1] / H - foot) / (1 - foot)), rho = Math.hypot(p[0], p[2]), e = prof(t), n = norm([p[0] / (rho + 0.2), 0.50 + 0.55 * t, p[2] / (rho + 0.2)]); n[3] = clamp((0.26 + 0.74 * smooth(0.12, 0.98, rho / (e + 0.05))) * (0.78 + 0.22 * t)); return n; };
  let y = foot * H, turn = 0;
  while (y < H * 0.985) {
    const t = (y / H - foot) / (1 - foot), e = prof(t), n = detail ? 6 : Math.max(4, Math.round(mix(o.boughs, 4, t))); turn += 1.1 + R();
    for (let k = 0; k < n; k++) {
      const a = turn + (k + (R() - 0.5) * 0.5) / n * TAU, l = e * (0.72 + 0.42 * R()) * (R() < (o.gaps ?? 0.06) ? 0.5 : 1), y0 = y + (R() - 0.5) * step * 0.9, out = [Math.cos(a), 0, Math.sin(a)], pitch = mix(o.sag ?? -0.42, 0.62, Math.pow(t, 1.3)) + (R() - 0.5) * 0.16, dir = norm([out[0], pitch, out[2]]), root = [0, y0, 0], tip = add(root, dir, l), lift = l * 0.16 * (1 - t);
      const seg = Math.max(1, Math.round(l / (o.card * (detail ? 1.5 : 0.95)))), w = Math.min(o.card * (detail ? 1.5 : 1.1), 0.75 * l + 0.40), up = [0, 1, 0]; if (!detail && l > 1.1) S.tube([root, add(mix3(root, tip, 0.55), up, -lift * 0.4), add(mix3(root, tip, 0.9), up, lift * 0.3)], [0.032 * l / 3 + 0.008, 0.02 * l / 3 + 0.004, 0.006], 3, o.bark, 0.3);
      for (let s = 0; s < seg; s++) {
        const c0 = (s + 0.08) / (seg + 0.2), c1 = Math.min(1.04, (s + 1.5) / (seg + 0.2)), q0 = add(mix3(root, tip, c0), up, -lift * Math.sin(c0 * Math.PI)), q1 = add(mix3(root, tip, c1), up, -lift * Math.sin(c1 * Math.PI) + lift * 0.8 * c1 * c1), d = sub(q1, q0), L = len(d), u = norm(d), roll = (R() - 0.5) * 0.7, side = across(u, up), face = norm(add(add(up, side, roll), out, 0.35 + 0.3 * R())), ph = R(), wv = w * mix(1.05, 0.8, c1);
        S.card(q0, u, face, wv, L, o.leaf, light, { flip: R() < 0.5, phase: ph, sway: 0.35, fold: -0.28, sag: 0.05, flat: detail > 0 });
        { const h = o.curtain * (0.7 + 0.6 * R()) * (1 - 0.6 * t) * (detail ? 1.3 : 1), dn = norm(add([0, -1, 0], u, 0.35 + 0.3 * R())); S.card(add(q0, u, L * (0.25 + 0.3 * R())), dn, norm(add(cross(u, dn), out, 0.8 * (R() - 0.5))), h * 0.95, h, o.leaf, light, { flip: R() < 0.5, phase: ph, sway: 0.5, sag: 0, flat: true }); }   // twigs that hang from the bough
      }
    }
    for (let k = 0; k < 3; k++) { const a = turn * 1.7 + (k + 0.5 * R()) / 3 * TAU, out = [Math.cos(a), 0, Math.sin(a)], h = (detail ? 2.0 : 1.7) * mix(1, 0.45, t); S.card([out[0] * (0.18 * e + 0.12), y + h * 0.5, out[2] * (0.18 * e + 0.12)], norm([out[0] * 0.35, -1, out[2] * 0.35]), norm(add(out, ball(R), 0.4)), h, h, o.leaf, light, { flip: R() < 0.5, phase: R(), sway: 0.3, sag: 0, flat: true }); }      // short twigs that hide the trunk
    y += step * mix(1.05, 0.60, t);
  }
  return S;
}
// Weeping willow: a few heavy limbs, an arching dome, and curtains that hang from it almost to the ground.
function willow(o, detail) {
  const R = rng(o.seed), { H, R: W } = o, S = new Shape(); S.H = H; const trunk = [...Array(7)].map((_, i) => [0.10 * i * Math.sin(i), i === 0 ? -0.5 : i / 6 * H * 0.5, 0.08 * i * Math.cos(i * 1.4)]), arches = [], N = detail ? 60 : 150, lump = (a, s) => clamp(0.5 + 0.35 * Math.sin(a * 2.3 + s * 5) + 0.35 * Math.sin(a * 5.1 - s * 7 + 1));
  for (let k = 0; k < N; k++) { const u = (k + 0.5) / N, a = k * 2.39996 + (R() - 0.5) * 0.5, s = Math.sqrt(u) * (0.92 + 0.16 * R()); const q = 0.90 + 0.13 * Math.sin(a * 2 + 0.7) * Math.sin(a * 3 + 2.1); arches.push({ p: [Math.cos(a) * W * q * s, H * (0.97 - 0.44 * Math.pow(s, 2.1)) * (1 - 0.17 * lump(a, s)), Math.sin(a) * W * q * s], s, a, short: lump(a * 1.7 + 2, s + 1) }); }
  const light = p => { const rho = Math.hypot(p[0], p[2]), e = clamp(rho / W), dome = H * (0.97 - 0.42 * Math.pow(e, 2.3)), n = norm([p[0] / (W * 0.8), 0.35 + 0.9 * clamp((p[1] - 0.4 * H) / (0.6 * H)) * (1 - e * 0.5), p[2] / (W * 0.8)]); n[3] = clamp(0.18 + 0.82 * Math.max(smooth(0.35, 1.0, e), smooth(0.30, 0.0, (dome - p[1]) / H))); return n; };
  const main = limbs(R, trunk, arches.filter((_, i) => i % (detail ? 6 : 5) === 0).map(c => [c.p[0] * 0.8, c.p[1] - 1.3, c.p[2] * 0.8]), { fork: 3, climb: 0.8, rise: 0.3, step: 1.2, wild: 0.07 }); S.tube(trunk, trunk.map((_, i) => 0.42 * (1 - i / 9) * (i === 0 ? 1.3 : 1)), detail ? 6 : 9, o.bark, 0.55, 3); drawLimbs(S, main, 0.30, 0.02, o.bark, detail ? 4 : 6, detail ? 0.06 : 0);
  for (const c of arches) {
    const out = norm([Math.cos(c.a), 0, Math.sin(c.a)]), low = c.p[1] - H * mix(0.12, 0.05, c.s) - R() * H * 0.10, down = Math.min(low, c.p[1] - 1.2), ph = R();
    for (let j = 0; j < 2; j++) {
      const l = Math.max(1.4, (j ? 0.62 : 0.99) * down * (0.80 + 0.22 * R()) * (1 - 0.38 * c.short)), tw = (R() - 0.5) * 1.5, face = norm(add(out, across([0, 1, 0], out), tw * (j ? 1.6 : 0.8))), w = (detail ? 2.3 : 1.35) * (0.8 + 0.4 * R());
      S.card(add(c.p, ball(R), 0.5), [0, -1, 0], face, w, l, o.leaf, light, { flip: R() < 0.5, phase: ph, sway: 1.0, fold: 0.10, sag: 0, rows: detail ? 2 : 4, flat: detail > 0, taper: 0.75, shape: (p, u, v) => add(p, out, (0.95 * Math.sqrt(v) - 0.25 * v) * 0.10 * W * (1 - c.s * 0.4)) });
    }
    for (let j = 0; j < 2; j++) { const d = norm(add(out, [0, 0.35 - 0.9 * c.s, 0])), side = across([0, 1, 0], out), up = norm(add(add([0, 1, 0], out, 0.7 * c.s), side, (R() - 0.5) * 1.6)), l = (detail ? 3.0 : 2.5) * (0.8 + 0.4 * R()), q = R() - 0.5; S.card(add(add(c.p, d, -0.7), side, q), norm(add(d, side, q * 0.9)), up, detail ? 2.2 : 1.35, l, o.leaf, light, { flip: R() < 0.5, phase: ph, sway: 0.6, sag: 0, rows: detail ? 2 : 3, flat: detail > 0, taper: 0.8, shape: (p, u, v) => add(p, [0, -1, 0], l * 0.55 * v * v) }); }     // shoots that rise over the top of the arch and fall
  }
  return S;
}
// Plane trees as the city cuts them along the quays: clear stem, crooked limbs with knobs, dense shoots from every knob.
function pollard(o, detail) {
  const R = rng(o.seed), { H, R: W } = o, S = new Shape(); S.H = H; const fork = 0.36 * H, trunk = [[0, -0.4, 0], [0.02, fork * 0.35, 0], [-0.03, fork * 0.7, 0.03], [0, fork, 0]], rb = 0.030 * H; S.tube(trunk, [rb * 1.5, rb * 1.08, rb, rb * 1.12], detail ? 7 : 11, o.bark, 0.55, 2);
  const heads = [], n = 6; for (let k = 0; k < n; k++) {
    const a = (k + (R() - 0.5) * 0.5) / n * TAU, l = W * (0.52 + 0.14 * R()), rise = H * (0.13 + 0.07 * R()), e = [Math.cos(a) * l, fork + rise, Math.sin(a) * l], m = add(mix3(trunk[3], e, 0.5), [(R() - 0.5) * 0.4, -0.02 * H, (R() - 0.5) * 0.4]); S.tube([trunk[3], m, e], [rb * 0.62, rb * 0.46, rb * 0.50], detail ? 5 : 7, o.bark, 0.42); heads.push(e, add(m, [0, 0.3, 0]));
    for (const s of [-1, 1]) { const b = a + s * (0.42 + 0.2 * R()), q = [Math.cos(b) * W * (0.70 + 0.12 * R()), fork + rise + H * 0.05 * R(), Math.sin(b) * W * (0.70 + 0.12 * R())]; S.tube([e, add(mix3(e, q, 0.5), [0, 0.12, 0]), q], [rb * 0.42, rb * 0.28, rb * 0.34], detail ? 3 : 5, o.bark, 0.42); heads.push(q); }
  }
  heads.push([0, fork + 0.12 * H, 0], [W * 0.25, fork + 0.2 * H, 0.1 * W], [-W * 0.2, fork + 0.2 * H, -0.2 * W]); const y0 = fork + 0.02 * H, mid = (y0 + H) / 2, hh = (H - y0) / 2;
  const light = c => p => { const a = norm(sub(p, c)), q = [p[0] / W, (p[1] - mid) / hh, p[2] / W], b = norm([q[0], q[1] * 0.9 + 0.2, q[2]]), n = norm(add(mul(a, 0.5), b, 0.65)), e = clamp(Math.max(Math.hypot(q[0], q[2]), q[1])); n[3] = clamp((0.15 + 0.85 * smooth(0.15, 1.0, e)) * (0.62 + 0.38 * clamp(0.5 + 0.8 * q[1]))); return n; };
  heads.forEach((h, k) => {
    const Q = rng(o.seed * 77 + k), out = norm([h[0], 0.01, h[2]]), rim = Math.hypot(h[0], h[2]) / W, lt = light(add(h, [0, 0.10 * H, 0])), ph = Q(), m = detail ? 16 : o.cards;
    for (let i = 0; i < m; i++) {
      const t = i / m, d = norm(add(add([0, 0.95 - 0.75 * t * rim, 0], ball(Q), 0.95), out, 0.75 * rim)), room = (H - h[1]) * (0.55 + 0.45 * Math.sqrt(1 - Math.min(0.96, rim * rim))), l = o.card * (0.85 + 0.35 * Q()) * (detail ? 1.32 : 1), reach = room * (0.25 + 0.60 * Q()), foot = add(h, d, Math.max(0, reach - l * 0.45));
      if (!detail && i % 9 === 0) S.tube([h, add(h, d, reach * 0.4), add(add(h, d, reach * 0.75), ball(Q), 0.2)], [0.020, 0.012, 0.004], 3, o.bark, 0.3);
      const dir = norm(add(add(d, ball(Q), 0.7), [0, -0.15, 0])), face = norm(add(norm(add(d, out, 0.6)), ball(Q), 0.55)), tip = add(foot, dir, l); if (Math.min(foot[1], tip[1]) < fork * (rim < 0.45 ? 1.02 : 0.80)) continue; S.card(foot, dir, face, l, l, o.leaf, lt, { flip: Q() < 0.5, phase: ph * 0.5 + Q() * 0.5, sway: 0.5, flat: detail > 0 });
    }
  });
  return S;
}
function reeds(o, detail) {
  const R = rng(o.seed), { H, R: W } = o, S = new Shape(); S.H = H; const n = detail ? 7 : 20, light = p => { const n = norm([p[0] / W * 0.5, 0.75, p[2] / W * 0.5]); n[3] = clamp(0.14 + 0.86 * smooth(0.05, 0.75, p[1] / H)); return n; };
  for (let k = 0; k < n; k++) { const a = k * 2.39996, s = Math.sqrt((k + 0.5) / n) * W * 0.80, yaw = R() * TAU, h = H * (0.82 + 0.20 * R()), lean = norm([(R() - 0.5) * 0.16, 1, (R() - 0.5) * 0.16]); S.card([Math.cos(a) * s, -0.25, Math.sin(a) * s], lean, [Math.cos(yaw), 0, Math.sin(yaw)], h * (detail ? 0.95 : 0.66), h, LEAF.reed, light, { flip: R() < 0.5, phase: R(), sway: 0.8, fold: 0.06, sag: 0.03, flat: detail > 0 }); }
  return S;
}

// ---- The models ------------------------------------------------------------------------------------------------------------
// kind: as in the tiles. H, R: size of the model in m; foot: where the crown begins (share of the height). leafy: how far light gets into the crown, 1/m. wood: colour of the bark (linear).
export const MODELS = [
  { name: 'lime', kind: 0, H: 21, R: 6.0, foot: 0.13, belly: 0.40, clump: 0.245, clumps: 104, cards: 12, card: 1.60, leaf: LEAF.lime, bark: LEAF.bark, seed: 3, make: broadleaf, wood: [0.105, 0.088, 0.070] },
  { name: 'oak', kind: 0, H: 17, R: 7.0, foot: 0.15, belly: 0.46, clump: 0.235, clumps: 104, cards: 12, card: 1.62, rough: 0.5, high: 2.4, leader: 0.55, leaf: LEAF.beech, bark: LEAF.bark, seed: 8, make: broadleaf, climb: 0.7, wood: [0.105, 0.090, 0.075] },
  { name: 'small', kind: 0, H: 8.5, R: 3.3, foot: 0.17, belly: 0.45, clump: 0.30, clumps: 60, cards: 11, card: 1.08, leaf: LEAF.lime, bark: LEAF.bark, seed: 15, make: broadleaf, wood: [0.11, 0.09, 0.07] },
  { name: 'poplar', kind: 1, H: 27, R: 2.6, foot: 0.05, belly: 0.38, low: 3.0, high: 2.3, clump: 0.42, clumps: 96, cards: 10, card: 1.35, rough: 0.3, inner: 0.15, hang: 0.9, climb: 2.5, rise: 0.8, leader: 0.93, wander: 0.8, leaf: LEAF.poplar, bark: LEAF.bark, seed: 21, make: broadleaf, sway: 0.9, wood: [0.10, 0.088, 0.072] },
  { name: 'ash', kind: 1, H: 27, R: 4.6, foot: 0.24, belly: 0.55, clump: 0.28, clumps: 92, cards: 12, card: 1.62, rough: 0.35, leader: 0.85, wander: 1.2, climb: 1.8, rise: 0.5, leaf: LEAF.beech, bark: LEAF.bark, seed: 27, make: broadleaf, wood: [0.16, 0.15, 0.13] },
  { name: 'spruce', kind: 2, H: 27, R: 3.7, foot: 0.04, whorl: 0.52, boughs: 8, card: 1.55, curtain: 1.25, leaf: LEAF.spruce, bark: LEAF.bark, seed: 33, make: conifer, wood: [0.085, 0.062, 0.048] },
  { name: 'fir', kind: 2, H: 25, R: 3.9, foot: 0.20, whorl: 0.55, boughs: 7, card: 1.70, curtain: 1.0, sag: -0.22, taper: 0.66, gaps: 0.12, leaf: LEAF.spruce, bark: LEAF.bark, seed: 39, make: conifer, wood: [0.12, 0.105, 0.09] },
  { name: 'willow', kind: 3, H: 12.5, R: 6.6, foot: 0.06, leaf: LEAF.willow, bark: LEAF.bark, seed: 45, make: willow, wood: [0.11, 0.092, 0.07] },
  { name: 'bush', kind: 4, H: 3.0, R: 2.0, foot: -0.12, belly: 0.40, clump: 0.34, clumps: 44, cards: 10, card: 0.88, gap: 0.42, leader: 0.4, trunk: 0.05, leaf: LEAF.bush, bark: LEAF.bark, seed: 51, make: broadleaf, wood: [0.09, 0.075, 0.06] },
  { name: 'shrub', kind: 4, H: 4.2, R: 2.1, foot: -0.05, belly: 0.5, clump: 0.34, clumps: 42, cards: 10, card: 1.0, rough: 0.7, gap: 0.42, leader: 0.4, trunk: 0.06, leaf: LEAF.lime, bark: LEAF.bark, seed: 57, make: broadleaf, wood: [0.09, 0.075, 0.06] },
  { name: 'pollard', kind: 5, H: 9.0, R: 4.6, foot: 0.34, cards: 36, card: 1.22, leaf: LEAF.plane, bark: LEAF.planeBark, seed: 63, make: pollard, wood: [0.27, 0.25, 0.185] },
  { name: 'plane', kind: 5, H: 20, R: 7.6, foot: 0.18, belly: 0.48, clump: 0.245, clumps: 98, cards: 12, card: 1.95, rough: 0.45, leader: 0.6, climb: 0.7, leaf: LEAF.plane, bark: LEAF.planeBark, seed: 69, make: broadleaf, trunk: 0.52, wood: [0.27, 0.25, 0.185] },
  { name: 'reed', kind: 6, H: 2.7, R: 1.35, foot: 0, leaf: LEAF.reed, bark: LEAF.bark, seed: 75, make: reeds, wood: [0.16, 0.115, 0.07] },
  // The laser found many crowns far wider than the models above; stretched, their leaves would be as wide as plates.
  { name: 'grand', kind: 0, H: 25, R: 10.8, foot: 0.13, belly: 0.45, clump: 0.205, clumps: 170, cards: 12, card: 1.90, rough: 0.95, high: 2.0, low: 2.8, leader: 0.52, inner: 0.20, leaf: LEAF.lime, bark: LEAF.bark, seed: 87, make: broadleaf, climb: 0.6, trunk: 0.56, wood: [0.12, 0.105, 0.085] },
  { name: 'broad', kind: 2, H: 26, R: 6.3, foot: 0.05, whorl: 0.66, boughs: 9, card: 1.95, curtain: 1.45, sag: -0.30, taper: 0.74, gaps: 0.12, leaf: LEAF.spruce, bark: LEAF.bark, seed: 93, make: conifer, wood: [0.085, 0.062, 0.048] },
  { name: 'wild', kind: 0, H: 10, R: 4.3, foot: 0.02, belly: 0.50, clump: 0.27, clumps: 86, cards: 11, card: 1.18, rough: 0.95, high: 1.7, low: 2.6, leader: 0.80, wander: 6, climb: 0.9, gap: 0.45, inner: 0.20, leaf: LEAF.beech, bark: LEAF.bark, seed: 104, make: broadleaf, wood: [0.10, 0.092, 0.078] },
];
export const CONES = MODELS.map((m, i) => m.make === conifer ? i : -1).filter(i => i >= 0);      // their shadow is a cone
export const KINDS = [...Array(7)].map((_, k) => MODELS.map((m, i) => m.kind === k ? i : -1).filter(i => i >= 0));
// Which model stands for a tree: h and r in m, seed 0..255; even for trees of banks and woods, odd for planted ones (tools/build_trees.py).
export function modelFor(kind, h, r, seed) {
  switch (kind) {
    case 0: return h < 13 && !(seed & 1) ? 15 : h < 11 ? 2 : r > 8 ? 13 : h / r < 2.9 || seed % 5 === 0 ? 1 : 0;
    case 1: return h / r > 7 ? 3 : 4;
    case 2: return h / r < 4.8 ? 14 : seed % 3 === 0 ? 6 : 5;
    case 4: return seed & 1 && h > 2.5 ? 9 : 8;
    case 5: return h > 13 || h > 10 && h / r > 2.35 ? 11 : 10;
    default: return KINDS[kind]?.[0] ?? 0;
  }
}
// The crown as an ellipsoid (centre height, half height, radius in m of the model) for the light inside it, and half widths at four heights for the outline of the far pictures.
export function outline(m, S) {
  let r = 0, top = 0, low = 1e9; const p = S.p; for (let i = 0; i < S.count; i++) if (S.uv[3 * i + 2] < LEAF.bark) { r = Math.max(r, Math.hypot(p[3 * i], p[3 * i + 2])); top = Math.max(top, p[3 * i + 1]); low = Math.min(low, p[3 * i + 1]); }
  low = Math.max(0, low); return { top, low, r, centre: (top + low) / 2, half: (top - low) / 2 };
}
export const buildModel = (m, detail) => m.make(m, detail);
