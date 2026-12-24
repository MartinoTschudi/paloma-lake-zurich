// The map: one sheet (shore, shallow water, names) drawn two ways, small beside the readouts and large over the picture. North is always up.
// Shore and depths come from LakeMap, which holds survey data; nothing on the map is invented. World metres in, CSS pixels out.
export const INK = { land: '#20292d', deep: '#1f5f80', middle: '#5398b0', shallow: '#b4dade', beyond: '#1c3a47', shore: '#e9f1f2', name: '#ffffff', halo: '#141b1f', boat: '#dc2a17' };
const BANDS = [2, 5];                              // m of water where the colours change: she touches in less than one, a chart warns from two
const SMALL = 20;                                  // m per CSS pixel on the small map: both shores are usually in sight
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', TAU = 2 * Math.PI;
const RANK = { start: 0, town: 1, island: 2, landmark: 3, harbour: 4 };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

const trace = rings => { const p = new Path2D(); for (const r of rings) { p.moveTo(r[0], r[1]); for (let i = 2; i < r.length; i += 2) p.lineTo(r[i], r[i + 1]); p.closePath(); } return p; };

export class Sheet {
  constructor(lake) {
    this.lake = lake; this.shore = trace(lake.outline); this.beyond = trace(lake.beyond ?? []); const b = this.box = { x0: 1e9, z0: 1e9, x1: -1e9, z1: -1e9 };
    for (const r of lake.outline) for (let i = 0; i < r.length; i += 2) { b.x0 = Math.min(b.x0, r[i]); b.x1 = Math.max(b.x1, r[i]); b.z0 = Math.min(b.z0, r[i + 1]); b.z1 = Math.max(b.z1, r[i + 1]); }
    this.bands = BANDS.map(d => lake.bands.find(b => b.depth === d)).filter(Boolean).map(b => trace(b.rings));         // everything deeper than 2 and 5 m
    this.pen = document.createElement('canvas').getContext('2d'); this.placed = new Map();
  }
  // k = pixels per metre of ctx, (cx, cz) = world point in the middle, dpr only sets the line width.
  paint(ctx, w, h, k, cx, cz, dpr) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = INK.land; ctx.fillRect(0, 0, w, h); ctx.save(); ctx.setTransform(k, 0, 0, k, w / 2 - cx * k, h / 2 - cz * k); 
    ctx.fillStyle = INK.beyond; ctx.fill(this.beyond, 'evenodd');                      // the Obersee: water she cannot reach, so without depths
    ctx.save(); ctx.clip(this.shore, 'evenodd');
    ctx.fillStyle = INK.shallow; ctx.fillRect(this.box.x0, this.box.z0, this.box.x1 - this.box.x0, this.box.z1 - this.box.z0); this.bands.forEach((b, i) => { ctx.fillStyle = i ? INK.deep : INK.middle; ctx.fill(b, 'evenodd'); }); ctx.restore();
    ctx.strokeStyle = INK.shore; ctx.lineWidth = 1.1 * dpr / k; ctx.lineJoin = 'round'; ctx.globalAlpha = 0.45; ctx.stroke(this.beyond); ctx.globalAlpha = 1; ctx.stroke(this.shore); ctx.restore();
  }
  // Names for one scale (CSS pixels per metre): the important ones first, each on the side with the least water under it, none over another. A town whose name only fits on the water or on the other bank goes without. Positions hold for every section of the map.
  // frame: world box the names have to stay inside, when all of the lake is in view.
  names(k, { starts = false, size = 13, frame = null } = {}) {
    const key = `${k.toPrecision(4)} ${starts} ${size} ${frame}`; if (this.placed.has(key)) return this.placed.get(key); const l = this.lake, all = [], out = [], boxes = [], p = this.pen, H = size + 5;
    if (starts) for (const s of l.starts) { all.push({ text: s.name, kind: 'start', x: s.x, z: s.z, id: s.id }); boxes.push([s.x * k - 9, s.z * k - 9, s.x * k + 9, s.z * k + 9]); }
    for (const q of l.places) { if (starts && l.starts.some(s => s.name.includes(q.name) && Math.hypot(s.x - q.x, s.z - q.z) * k < 90)) continue; all.push({ text: q.name, kind: q.kind, x: q.x, z: q.z }); } if (l.beyond?.length) all.push({ text: 'Obersee', kind: 'water', x: 14600, z: 6500 }); all.sort((a, b) => (RANK[a.kind] ?? 5) - (RANK[b.kind] ?? 5));
    for (const a of all) {
      p.font = `${a.kind === 'start' ? 600 : 400} ${size}px ${FONT}`; const w = Math.ceil(p.measureText(a.text).width) + 2, g = a.kind === 'start' ? 15 : a.kind === 'island' ? 6 + 140 * k : 6, x = a.x * k, z = a.z * k; let best, least = 1e9; const free = a.kind === 'start' || a.kind === 'island';
      for (const [u, v, extra] of [[g, -H / 2, 0], [-g - w, -H / 2, 0], [-w / 2, -g - H + 2, 1], [-w / 2, g - 2, 1], [g, -H, 2], [g, 0, 2], [-g - w, -H, 2], [-g - w, 0, 2]]) {
        const b = [x + u, z + v, x + u + w, z + v + H]; if (boxes.some(o => b[0] < o[2] + 5 && b[2] > o[0] - 5 && b[1] < o[3] + 1 && b[3] > o[1] - 1) || frame && (b[0] < frame[0] * k || b[1] < frame[1] * k || b[2] > frame[2] * k || b[3] > frame[3] * k)) continue;
        let wet = 0; for (let i = 0; i < 5; i++) wet += l.inside((b[0] + w * i / 4) / k, (z + v + H / 2) / k) ? 2 : 0; if (wet > 3 && !free) continue; if (wet + extra < least) { least = wet + extra; best = b; }
      }
      if (!best) continue; boxes.push(best); out.push({ ...a, u: best[0] - x, v: best[1] - z, w, h: H });
    }
    if (this.placed.size > 24) this.placed.clear(); this.placed.set(key, out); return out;
  }
}

// Where she has been in the last minutes.
export class Trail {
  constructor({ minutes = 5, spacing = 12, most = 700 } = {}) { this.life = minutes * 60000; this.spacing = spacing; this.n = most; this.x = new Float32Array(most); this.z = new Float32Array(most); this.t = new Float64Array(most); this.clear(); }
  clear() { this.head = this.count = 0; }
  // True when the line has changed.
  add(x, z, now) {
    const last = (this.head + this.n - 1) % this.n, had = this.count; while (this.count && now - this.t[(this.head + this.n - this.count) % this.n] > this.life) this.count--;
    if (this.count) { const d = Math.hypot(x - this.x[last], z - this.z[last]); if (d > 400) this.clear(); else if (d < this.spacing) return had !== this.count; }
    this.x[this.head] = x; this.z[this.head] = z; this.t[this.head] = now; this.head = (this.head + 1) % this.n; this.count = Math.min(this.count + 1, this.n); return true;
  }
  // Draws up to the boat at (bx, bz); ctx in device pixels.
  draw(ctx, w, h, k, cx, cz, bx, bz, dpr) {
    if (!this.count) return; const ox = w / 2 - cx * k, oz = h / 2 - cz * k; ctx.beginPath(); for (let i = this.count; i > 0; i--) { const j = (this.head + this.n - i) % this.n; ctx.lineTo(this.x[j] * k + ox, this.z[j] * k + oz); } ctx.lineTo(bx * k + ox, bz * k + oz);
    ctx.lineJoin = ctx.lineCap = 'round'; ctx.strokeStyle = 'rgb(20 27 31 / .55)'; ctx.lineWidth = 4 * dpr; ctx.stroke(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.75 * dpr; ctx.stroke();
  }
}

// She points where she is heading. Dark, white and red rims: clear on shallow, deep and land alike.
function arrow(ctx, x, y, heading, r) {
  const s = Math.sin(heading), c = Math.cos(heading), at = (u, v) => ctx.lineTo(x + (u * c - v * s) * r, y + (u * s + v * c) * r); ctx.beginPath(); at(0, -1); at(0.74, 0.86); at(0, 0.5); at(-0.74, 0.86); ctx.closePath(); ctx.lineJoin = 'round';
  ctx.strokeStyle = INK.halo; ctx.lineWidth = r * 0.62; ctx.stroke(); ctx.strokeStyle = '#fff'; ctx.lineWidth = r * 0.36; ctx.stroke(); ctx.fillStyle = INK.boat; ctx.fill();
}
function write(ctx, n, x, y, dpr, size, alpha = 1) {                              // x, y = the place itself, device pixels
  ctx.globalAlpha = alpha; ctx.font = `${n.kind === 'start' ? 600 : 400} ${size * dpr}px ${FONT}`; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; const u = Math.round(x + (n.u + 1) * dpr), v = Math.round(y + (n.v + n.h / 2) * dpr);
  if (n.kind !== 'start' && n.kind !== 'island' && n.kind !== 'water') { ctx.beginPath(); ctx.arc(x, y, 2.5 * dpr, 0, TAU); ctx.fillStyle = INK.name; ctx.strokeStyle = INK.halo; ctx.lineWidth = 2.5 * dpr; ctx.stroke(); ctx.fill(); }
  ctx.strokeStyle = INK.halo; ctx.lineWidth = 3.5 * dpr; ctx.strokeText(n.text, u, v); ctx.fillStyle = INK.name; ctx.fillText(n.text, u, v); ctx.globalAlpha = 1;
}
const sharp = () => Math.min(3, Math.max(1, window.devicePixelRatio || 1));

// Boat in the middle, always the same scale. The sheet is painted once for the whole lake; a redraw copies a piece of it and adds names, trail and boat.
export class SmallMap {
  constructor(canvas, sheet, trail) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d', { alpha: false }); this.sheet = sheet; this.trail = trail; this.x = this.z = this.h = 0; this.stale = true; this.draws = 0; this.size = 12; this.base = document.createElement('canvas');
    this.watch = new ResizeObserver(() => this.fit()); this.watch.observe(canvas); this.fit();
  }
  fit() { const c = this.canvas, w = c.clientWidth, h = c.clientHeight; if (!w) return; this.dpr = sharp(); const W = Math.round(w * this.dpr), H = Math.round(h * this.dpr); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } this.stale = this.old = true; }
  #paint() {
    const b = this.sheet.box, s = this.dpr > 2 ? 2 : this.dpr, k = s / SMALL, B = this.base, edge = 40, east = this.canvas.clientWidth / 2 * s, south = this.canvas.clientHeight / 2 * s; this.scale = s; B.width = Math.ceil((b.x1 - b.x0) * k + edge + east); B.height = Math.ceil((b.z1 - b.z0) * k + edge + south);      // as far as the view can reach towards the Obersee
    this.left = b.x0 - edge / k; this.top = b.z0 - edge / k;
    this.sheet.paint(B.getContext('2d', { alpha: false }), B.width, B.height, k, this.left + B.width / 2 / k, this.top + B.height / 2 / k, s); this.old = false;
  }
  // Called every frame; draws only when the picture would differ. True when it did.
  update(x, z, heading, now, grown) {
    if (!this.dpr) return false; const k = this.dpr / SMALL, moved = Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) * k; if (!this.stale && !grown && moved < 0.75 && Math.abs(wrap(heading - this.h)) < 0.03 || !this.stale && now - this.at < 66) return false;
    this.at = now; this.x = x; this.z = z; this.h = heading; this.stale = false; if (this.old) this.#paint(); this.draws++; const ctx = this.ctx, w = this.canvas.width, h = this.canvas.height, d = this.dpr, r = this.scale / d;
    ctx.fillStyle = INK.land; ctx.fillRect(0, 0, w, h); const px = Math.round((x - this.left) * this.scale / SMALL - w * r / 2), pz = Math.round((z - this.top) * this.scale / SMALL - h * r / 2), cx = this.left + (px + w * r / 2) * SMALL / this.scale, cz = this.top + (pz + h * r / 2) * SMALL / this.scale;      // whole pixels: the sheet stays crisp
    ctx.drawImage(this.base, -px / r, -pz / r, this.base.width / r, this.base.height / r); this.trail.draw(ctx, w, h, k, cx, cz, x, z, d); const bx = w / 2 + (x - cx) * k, bz = h / 2 + (z - cz) * k;
    for (const n of this.sheet.names(1 / SMALL, { size: this.size })) { const u = w / 2 + (n.x - cx) * k, v = h / 2 + (n.z - cz) * k, l = u + n.u * d, t = v + n.v * d, free = Math.min(l, t, w - l - n.w * d, h - t - n.h * d) / d; if (free < 3 || l < bx + 15 * d && l + n.w * d > bx - 15 * d && t < bz + 15 * d && t + n.h * d > bz - 15 * d) continue; write(ctx, n, u, v, d, this.size, Math.min(1, (free - 3) / 10)); }   // whole names only, fading in from the edge
    arrow(ctx, bx, bz, heading, 11 * d); return true;
  }
  dispose() { this.watch.disconnect(); this.base.width = this.base.height = 0; }
}

// The whole lake, to be dragged and zoomed. onPick(id) when one of the starting places is chosen on it.
export class LargeMap {
  constructor(canvas, sheet, trail, { onPick } = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d', { alpha: false }); this.sheet = sheet; this.trail = trail; this.onPick = onPick; this.base = document.createElement('canvas'); this.boat = { x: 0, z: 0, h: 0 }; this.open = false; this.size = 13; this.points = new Map(); this.draws = 0; this.off = [];
    this.watch = new ResizeObserver(() => this.fit()); this.watch.observe(canvas); this.frame = () => { this.raf = 0; this.draw(); };
    const add = (n, f, o) => { canvas.addEventListener(n, f, o); this.off.push(() => canvas.removeEventListener(n, f, o)); }, at = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    add('pointerdown', e => { this.points.set(e.pointerId, at(e)); canvas.setPointerCapture(e.pointerId); this.far = this.points.size > 1 ? 99 : 0; });
    add('pointermove', e => {
      const p = this.points.get(e.pointerId), q = at(e); if (!p) { canvas.style.cursor = this.hit(...q) ? 'pointer' : ''; return; } const o = this.points.size === 2 ? [...this.points].find(([id]) => id !== e.pointerId)[1] : null; this.far += Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (o) { const a = Math.hypot(p[0] - o[0], p[1] - o[1]), b = Math.hypot(q[0] - o[0], q[1] - o[1]); this.pan((q[0] - p[0]) / 2, (q[1] - p[1]) / 2); this.zoom(a / Math.max(b, 1), (q[0] + o[0]) / 2, (q[1] + o[1]) / 2); } else if (this.far > 5) this.pan(q[0] - p[0], q[1] - p[1]); this.points.set(e.pointerId, q);
    });
    const up = e => { if (!this.points.delete(e.pointerId) || e.type !== 'pointerup' || this.far > 5) return; const s = this.hit(...at(e)); if (s) { this.pick(s.id); this.onPick?.(s.id); } }; add('pointerup', up); add('pointercancel', up);
    add('wheel', e => { e.preventDefault(); this.zoom(Math.exp(clamp(e.deltaY * (e.ctrlKey ? 0.01 : e.deltaMode ? 0.05 : 0.0016), -0.5, 0.5)), ...at(e)); }, { passive: false }); add('dblclick', e => { if (!this.hit(...at(e))) this.zoom(0.5, ...at(e)); });
    add('keydown', e => { const s = 80, f = { ArrowLeft: () => this.pan(s, 0), ArrowRight: () => this.pan(-s, 0), ArrowUp: () => this.pan(0, s), ArrowDown: () => this.pan(0, -s), Equal: () => this.zoom(0.7), NumpadAdd: () => this.zoom(0.7), Minus: () => this.zoom(1 / 0.7), NumpadSubtract: () => this.zoom(1 / 0.7), Digit0: () => this.whole() }[e.code] ?? { '+': () => this.zoom(0.7), '-': () => this.zoom(1 / 0.7) }[e.key]; if (!f || e.metaKey || e.ctrlKey || e.altKey) return; f(); e.preventDefault(); e.stopPropagation(); });   // here the arrows move the map, not the boat
  }
  fit() { const c = this.canvas, w = c.clientWidth, h = c.clientHeight; if (!w || !h) return; this.dpr = sharp(); const W = Math.round(w * this.dpr), H = Math.round(h * this.dpr); if (c.width !== W || c.height !== H) { c.width = this.base.width = W; c.height = this.base.height = H; } const all = this.all; this.w = w; this.h = h; if (this.cx === undefined || this.m === all) this.whole(); else this.zoom(1); this.old = true; this.draw(); }
  get all() { const b = this.sheet.box; return this.w ? Math.max((b.x1 - b.x0) / Math.max(60, this.w - 48), (b.z1 - b.z0) / Math.max(60, this.h - 64)) : 0; }           // m per pixel that shows the whole lake
  whole() { const b = this.sheet.box; this.m = this.all; this.cx = (b.x0 + b.x1) / 2; this.cz = (b.z0 + b.z1) / 2; const u = (this.w / 2 - 6) * this.m, v = (this.h / 2 - 6) * this.m; this.frameBox = [this.cx - u, this.cz - v, this.cx + u, this.cz + v]; this.repaint(); }
  toBoat() { this.m = Math.min(this.m, 8); this.cx = this.boat.x; this.cz = this.boat.z; this.pan(0, 0); }
  pan(dx, dy) { const b = this.sheet.box; this.cx = clamp(this.cx - dx * this.m, b.x0, b.x1); this.cz = clamp(this.cz - dy * this.m, b.z0, b.z1); this.repaint(); }
  zoom(f, x = this.w / 2, y = this.h / 2) { const m = clamp(this.m * f, 2.5, Math.max(this.all, 5)), d = this.m - m; this.m = m; this.cx += (x - this.w / 2) * d; this.cz += (y - this.h / 2) * d; this.pan(0, 0); }
  hit(x, y) { let best = null, d = 24; for (const s of this.sheet.lake.starts) { const e = Math.hypot(this.w / 2 + (s.x - this.cx) / this.m - x, this.h / 2 + (s.z - this.cz) / this.m - y); if (e < d) { d = e; best = s; } } return best; }
  pick(id) { if (this.picked !== id) { this.picked = id; this.ask(); } }
  update(x, z, heading, grown) { const b = this.boat; if (!this.open) { b.x = x; b.z = z; b.h = heading; return; } if (grown || Math.max(Math.abs(x - b.x), Math.abs(z - b.z)) * this.dpr / this.m > 0.75 || Math.abs(wrap(heading - b.h)) > 0.03) { b.x = x; b.z = z; b.h = heading; this.ask(); } }
  repaint() { this.old = true; this.ask(); }
  ask() { if (this.open && !this.raf) this.raf = requestAnimationFrame(this.frame); }
  draw() {
    if (!this.open || !this.w) return; const ctx = this.ctx, w = this.canvas.width, h = this.canvas.height, d = this.dpr, k = d / this.m, b = this.boat; this.draws++; if (this.old) { this.sheet.paint(this.base.getContext('2d', { alpha: false }), w, h, k, this.cx, this.cz, d); this.old = false; } ctx.drawImage(this.base, 0, 0); this.trail.draw(ctx, w, h, k, this.cx, this.cz, b.x, b.z, d);
    const X = x => w / 2 + (x - this.cx) * k, Z = z => h / 2 + (z - this.cz) * k, names = this.sheet.names(1 / this.m, { starts: true, size: this.size, frame: this.m === this.all ? this.frameBox : null }), bx = X(b.x), bz = Z(b.z), near = 9 * d;
    for (const n of names) { const u = X(n.x), v = Z(n.z), l = u + n.u * d, t = v + n.v * d; if (l < 4 * d || t < 4 * d || l + n.w * d > w - 4 * d || t + n.h * d > h - 4 * d || l < bx + near && l + n.w * d > bx - near && t < bz + near && t + n.h * d > bz - near) continue; write(ctx, n, u, v, d, this.size); }
    for (const s of this.sheet.lake.starts) { const on = s.id === this.picked, r = (on ? 9 : 6) * d; ctx.beginPath(); ctx.arc(X(s.x), Z(s.z), r, 0, TAU); ctx.strokeStyle = INK.halo; ctx.lineWidth = 6 * d; ctx.stroke(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 3 * d; ctx.stroke(); ctx.fillStyle = on ? INK.boat : INK.halo; ctx.fill(); }
    arrow(ctx, bx, bz, b.h, 13 * d); this.#scale(ctx, h, d);
  }
  #scale(ctx, h, d) { const m = [100, 200, 500, 1000, 2000, 5000].findLast(v => v / this.m <= 130) ?? 100, w = m / this.m * d, x = 16 * d, y = h - 16 * d; for (const [c, l] of [[INK.halo, 5], ['#fff', 2]]) { ctx.beginPath(); ctx.moveTo(x, y - 6 * d); ctx.lineTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y - 6 * d); ctx.strokeStyle = c; ctx.lineWidth = l * d; ctx.lineCap = 'round'; ctx.stroke(); } write(ctx, { text: m < 1000 ? m + ' m' : m / 1000 + ' km', kind: 'island', u: 0, v: -28, h: 18 }, x, y, d, this.size); }
  dispose() { this.watch.disconnect(); cancelAnimationFrame(this.raf); for (const f of this.off) f(); this.base.width = this.base.height = 0; }
}
