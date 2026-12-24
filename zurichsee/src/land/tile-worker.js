// Fetches one tile, inflates and unpacks it, takes the sunlight and shadows out of its photo, packs the photo for the GPU and arranges the vertices, all away from the page.
// tileCore() must not use anything outside itself but unpackMesh(): stream.js can also start it from a blob (its source text) or run it on the page, where a module worker may not start.
import { unpackMesh } from './unpack.js';
export function tileCore() {
  // ---- container, the same as in plt.js ----
  const header = buffer => { const v = new DataView(buffer); if (buffer.byteLength < 8 || v.getUint32(0, false) !== 0x504C5431) throw new Error('not a tile'); const n = v.getUint32(4, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, n))); h.base = 8 + n; return h; };
  const section = async (buffer, h, name) => { const s = h.sections[name]; if (!s) return null; const raw = buffer.slice(h.base + s.offset, h.base + s.offset + s.length); const b = s.comp ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream(s.comp))).arrayBuffer() : raw; return s.mesh ? unpackMesh(b, { a: s.mesh }) : b; };

  // ---- photo ---- (whole numbers and flat loops throughout: ten times as fast as the obvious way of writing it)
  const LIN = new Int32Array(256), SRGB = new Uint8Array(4097);                 // sRGB to light, 0..65535, and back from 0..4096
  for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = Math.round(65535 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); }
  for (let i = 0; i <= 4096; i++) { const c = i / 4096; SRGB[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)); }
  let canvas = null, ctx = null;
  async function pixels(blob, size) {
    const img = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    if (!canvas || canvas.width !== size) { if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(size, size); else { canvas = document.createElement('canvas'); canvas.width = canvas.height = size; } ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false }); ctx.imageSmoothingQuality = 'high'; }
    ctx.drawImage(img, 0, 0, size, size); img.close?.(); return new Uint8Array(ctx.getImageData(0, 0, size, size).data.buffer);
  }
  // Half the size, averaged as light, not as numbers.
  function halve(src, n) {
    const m = n >> 1, w = n << 2, out = new Uint8Array(m * m * 4);
    for (let y = 0, o = 0; y < m; y++) { let a = (y << 1) * w; for (let x = 0; x < m; x++, a += 8, o += 4) { const b = a + w; out[o] = SRGB[(LIN[src[a]] + LIN[src[a + 4]] + LIN[src[b]] + LIN[src[b + 4]] + 32) >> 6]; out[o + 1] = SRGB[(LIN[src[a + 1]] + LIN[src[a + 5]] + LIN[src[b + 1]] + LIN[src[b + 5]] + 32) >> 6]; out[o + 2] = SRGB[(LIN[src[a + 2]] + LIN[src[a + 6]] + LIN[src[b + 2]] + LIN[src[b + 6]] + 32) >> 6]; out[o + 3] = 255; } }
    return out;
  }
  // The photo was taken in full sun, so its shadows would be drawn twice. Places much darker and bluer than what lies round them (about 1/32 of the picture) are lifted most of the way back.
  function relight(px, n) {
    const m = 32, c = n / m, L = new Float32Array(m * m * 4), row = new Float32Array(4 * m), k = m / n, S = 1 / 65535;
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) { let r = 0, g = 0, b = 0, q = 0; for (let y = 1; y < c; y += 3) for (let x = 1; x < c; x += 3) { const p = ((j * c + y) * n + i * c + x) << 2; r += LIN[px[p]]; g += LIN[px[p + 1]]; b += LIN[px[p + 2]]; q++; } const o = 4 * (j * m + i), f = S / q; L[o] = r * f; L[o + 1] = g * f; L[o + 2] = b * f; L[o + 3] = 0.25 * L[o] + 0.65 * L[o + 1] + 0.1 * L[o + 2] + 1e-4; }
    for (let y = 0, o = 0; y < n; y++) {
      const v = Math.min(m - 1.001, Math.max(0, (y + 0.5) * k - 0.5)), j = v | 0, fy = v - j; for (let i = 0; i < 4 * m; i++) row[i] = L[4 * j * m + i] * (1 - fy) + L[4 * (j + 1) * m + i] * fy;
      for (let x = 0; x < n; x++, o += 4) {
        const u = Math.min(m - 1.001, Math.max(0, (x + 0.5) * k - 0.5)), i = (u | 0) << 2, fx = u - (u | 0), near = row[i + 3] + (row[i + 7] - row[i + 3]) * fx, r = LIN[px[o]] * S, g = LIN[px[o + 1]] * S, b = LIN[px[o + 2]] * S, l = 0.25 * r + 0.65 * g + 0.10 * b + 1e-4; if (l > 0.62 * near) continue;
        const R = row[i] + (row[i + 4] - row[i]) * fx, G = row[i + 1] + (row[i + 5] - row[i + 1]) * fx, B = row[i + 2] + (row[i + 6] - row[i + 2]) * fx, blue = (b / (g + 1e-4)) / (B / (G + 1e-4)) - 0.95; if (blue <= 0) continue;        // shade is lit by the sky and so is bluer than its surroundings; dark trees are not
        const t = Math.min(1, (0.62 - l / near) / 0.40) * Math.min(1, blue * 3.0) * 0.85, f = 1 + (Math.min(3.2, 0.85 * near / l) - 1) * t, h = t * 0.75, a = f * (1 - h) * 4096, q = 0.85 * h * 4096;
        px[o] = SRGB[Math.min(4096, r * a + R * q) | 0]; px[o + 1] = SRGB[Math.min(4096, g * a + G * q) | 0]; px[o + 2] = SRGB[Math.min(4096, b * a + B * q) | 0];
      }
    }
  }
  const C5 = new Uint16Array(256), C6 = new Uint16Array(256), BLOCK = new Int32Array(48), LIGHT = new Int32Array(16), CODE = new Uint8Array([1, 3, 2, 0]);
  for (let i = 0; i < 256; i++) { C5[i] = Math.round(i * 31 / 255); C6[i] = Math.round(i * 63 / 255); }
  const small = (px, n) => { if (n >= 4) return px; const o = new Uint8Array(64); for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) for (let c = 0; c < 4; c++) o[(y * 4 + x) * 4 + c] = px[(Math.min(y, n - 1) * n + Math.min(x, n - 1)) * 4 + c]; return o; };
  // BC1: the two colours are the ends of that diagonal of the colour box that follows the colours, drawn in by a sixteenth. 42 dB on the photos, 14 ms for 1024 x 1024.
  function bc1(px, w, out, at) {
    const o16 = new Uint16Array(out.buffer, out.byteOffset), o32 = new Uint32Array(out.buffer, out.byteOffset); let o = at >> 1;
    for (let y = 0; y < w; y += 4) for (let x = 0; x < w; x += 4, o += 4) {
      let r0 = 255, g0 = 255, b0 = 255, r1 = 0, g1 = 0, b1 = 0;
      for (let j = 0, k = 0; j < 4; j++) { let p = ((y + j) * w + x) << 2; for (let i = 0; i < 4; i++, k += 3, p += 4) { const r = px[p] | 0, g = px[p + 1] | 0, b = px[p + 2] | 0; BLOCK[k] = r; BLOCK[k + 1] = g; BLOCK[k + 2] = b; if (r < r0) r0 = r; if (r > r1) r1 = r; if (g < g0) g0 = g; if (g > g1) g1 = g; if (b < b0) b0 = b; if (b > b1) b1 = b; } }
      const mr = (r0 + r1) >> 1, mg = (g0 + g1) >> 1, mb = (b0 + b1) >> 1; let cr = 0, cb = 0; for (let k = 0; k < 48; k += 3) { const g = (BLOCK[k + 1] - mg) | 0; cr = (cr + Math.imul(BLOCK[k] - mr, g)) | 0; cb = (cb + Math.imul(BLOCK[k + 2] - mb, g)) | 0; }
      const ir = (r1 - r0) >> 4, ig = (g1 - g0) >> 4, ib = (b1 - b0) >> 4; r0 += ir; r1 -= ir; g0 += ig; g1 -= ig; b0 += ib; b1 -= ib; let t = 0; if (cr < 0) { t = r0; r0 = r1; r1 = t; } if (cb < 0) { t = b0; b0 = b1; b1 = t; }
      let hi = (C5[r1] << 11) | (C6[g1] << 5) | C5[b1], lo = (C5[r0] << 11) | (C6[g0] << 5) | C5[b0], bits = 0;
      if (hi !== lo) {
        const dr = r1 - r0, dg = g1 - g0, db = b1 - b0, s = 3 * 65536 / Math.max(1, dr * dr + dg * dg + db * db), e = 32768 - (r0 * dr + g0 * dg + b0 * db) * s;
        for (let k = 45; k >= 0; k -= 3) { let q = ((Math.imul(BLOCK[k], dr) + Math.imul(BLOCK[k + 1], dg) + Math.imul(BLOCK[k + 2], db)) * s + e) >> 16; q = q < 0 ? 0 : q > 3 ? 3 : q; bits = (bits << 2) | CODE[q]; }
        if (hi < lo) { t = hi; hi = lo; lo = t; bits ^= 0x55555555; }        // the first colour must be the larger number, or the block would hold black
      }
      o16[o] = hi; o16[o + 1] = lo; o32[(o >> 1) + 1] = bits;
    }
  }
  // ETC1 blocks (every ETC2 chip reads them): two halves, each with its mean colour and one of eight tables of brightness steps.
  const STEP = new Int32Array([2, 8, 5, 17, 9, 29, 13, 42, 18, 60, 24, 80, 33, 106, 47, 183]), HALF = [0, 1].map(f => Uint8Array.from({ length: 16 }, (_, k) => f ? k >> 3 : (k & 3) >> 1)), M = new Int32Array(6), D = new Int32Array(6);
  function etc1(px, w, out, at) {
    let o = at;
    for (let y = 0; y < w; y += 4) for (let x = 0; x < w; x += 4, o += 8) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0;       // brightness of the four quarters
      for (let j = 0, k = 0; j < 4; j++) { let p = ((y + j) * w + x) << 2; for (let i = 0; i < 4; i++, k++, p += 4) { const r = BLOCK[3 * k] = px[p], g = BLOCK[3 * k + 1] = px[p + 1], b = BLOCK[3 * k + 2] = px[p + 2], l = LIGHT[k] = (77 * r + 151 * g + 28 * b) >> 8; if (j < 2) { if (i < 2) s0 += l; else s1 += l; } else if (i < 2) s2 += l; else s3 += l; } }
      const flip = Math.abs(s0 + s1 - s2 - s3) > Math.abs(s0 + s2 - s1 - s3) ? 1 : 0, H = HALF[flip]; M.fill(0); for (let k = 0; k < 16; k++) { const q = 3 * H[k]; M[q] += BLOCK[3 * k]; M[q + 1] += BLOCK[3 * k + 1]; M[q + 2] += BLOCK[3 * k + 2]; }
      let diff = 1; for (let c = 0; c < 6; c++) D[c] = C5[(M[c] + 4) >> 3]; for (let c = 0; c < 3; c++) { const d = D[3 + c] - D[c]; if (d < -4 || d > 3) diff = 0; }
      for (let c = 0; c < 3; c++) if (diff) { out[o + c] = (D[c] << 3) | ((D[3 + c] - D[c]) & 7); M[c] = (D[c] << 3) | (D[c] >> 2); M[3 + c] = (D[3 + c] << 3) | (D[3 + c] >> 2); } else { const a = ((M[c] >> 3) + 8) / 17 | 0, b = ((M[3 + c] >> 3) + 8) / 17 | 0; out[o + c] = (a << 4) | b; M[c] = a * 17; M[3 + c] = b * 17; }
      let hi = 0, lo = 0, tables = 0;
      for (let s = 0; s < 2; s++) {
        const m = (77 * M[3 * s] + 151 * M[3 * s + 1] + 28 * M[3 * s + 2]) >> 8; let top = 0; for (let k = 0; k < 16; k++) if (H[k] === s) { const d = Math.abs(LIGHT[k] - m); if (d > top) top = d; }
        let t = 0; while (t < 7 && STEP[2 * t + 1] * 5 < top * 4) t++; tables |= t << (s ? 2 : 5); const mid = (STEP[2 * t] + STEP[2 * t + 1]) >> 1;
        for (let k = 0; k < 16; k++) if (H[k] === s) { const d = LIGHT[k] - m, bit = ((k & 3) << 2) + (k >> 2); if (d > mid || d < -mid) lo |= 1 << bit; if (d < 0) hi |= 1 << bit; }
      }
      out[o + 3] = tables | (diff << 1) | flip; out[o + 4] = hi >> 8; out[o + 5] = hi & 255; out[o + 6] = lo >> 8; out[o + 7] = lo & 255;
    }
  }
  function rgb565(px, w, out, at) { const o = new Uint16Array(out.buffer, out.byteOffset + at, w * w); for (let i = 0, p = 0; i < o.length; i++, p += 4) o[i] = ((px[p] >> 3) << 11) | ((px[p + 1] >> 2) << 5) | (px[p + 2] >> 3); }
  const CODEC = { bc1, etc1, rgb565 }, bytes = (codec, n) => codec === 'rgb565' ? n * n * 2 : Math.max(1, (n + 3) >> 2) ** 2 * 8;
  async function photo(blob, size, codec, level, clean = false) {        // clean: tools/ground_photo.py has taken sun, shadows, crowns and roofs out already
    let px = await pixels(blob, size); if (level <= 2 && !clean) relight(px, size); let total = 0; for (let n = size; n >= 1; n >>= 1) total += (bytes(codec, n) + 7) & ~7;
    const data = new Uint8Array(total), levels = []; let at = 0;
    for (let n = size; n >= 1; n >>= 1) { if (codec === 'rgb565') rgb565(px, n, data, at); else CODEC[codec](small(px, n), Math.max(n, 4), data, at); const length = bytes(codec, n); levels.push({ at, length, n }); at += (length + 7) & ~7; if (n > 1) px = halve(px, n); }
    return { data, levels, size };
  }

  // ---- meshes ----
  // Planar arrays to two streams of 8 and 4 bytes a corner; triangles that reach under water come last, so that the under-water picture can draw them alone.
  function mesh(buffer, s, h) {
    const { nv, ni } = s; let at = 0; const take = (T, n) => { at = (at + 3) & ~3; const a = new T(buffer, at, n); at += n * T.BYTES_PER_ELEMENT; return a; };
    const x = take(Uint16Array, nv), z = take(Uint16Array, nv), y = take(Uint16Array, nv), n = take(Uint8Array, 2 * nv), ao = take(Uint8Array, nv), kind = take(Uint8Array, nv), index = take(nv > 65535 ? Uint32Array : Uint16Array, ni);
    const place = new Uint16Array(4 * nv), look = new Uint8Array(4 * nv); let lo = 65535, hi = 0;
    for (let i = 0, k = 0; i < nv; i++, k += 4) { place[k] = x[i]; place[k + 1] = y[i]; place[k + 2] = z[i]; look[k] = n[2 * i]; look[k + 1] = n[2 * i + 1]; look[k + 2] = ao[i]; look[k + 3] = kind[i]; if (y[i] < lo) lo = y[i]; if (y[i] > hi) hi = y[i]; }
    const level = (0.35 - h.y0) / (h.y1 - h.y0) * 65535, out = new index.constructor(ni); let a = 0, b = ni;
    for (let i = 0; i < ni; i += 3) { const p = index[i], q = index[i + 1], r = index[i + 2]; const skirt = kind[p] !== 2 && (x[q] - x[p]) * (z[r] - z[p]) === (x[r] - x[p]) * (z[q] - z[p]) && Math.max(y[p], y[q], y[r]) > level;
      if (!skirt && (y[p] < level || y[q] < level || y[r] < level)) { b -= 3; out[b] = p; out[b + 1] = q; out[b + 2] = r; } else { out[a++] = p; out[a++] = q; out[a++] = r; } }
    return { nv, ni, dry: a, place, look, index: out, y0: h.y0 + lo / 65535 * (h.y1 - h.y0), y1: h.y0 + hi / 65535 * (h.y1 - h.y0), x, y, z, kind };
  }
  // Where walls and jetties stand in the water: their cut with a level plane, as segments in world metres (x0, z0, x1, z1, kind) for the contact with the boat.
  function cut(m, h, wanted, at, out) {
    const kx = h.size / 65535, ky = (h.y1 - h.y0) / 65535, X = h.i * h.size, Z = h.j * h.size, w = (at - h.y0) / ky, q = [0, 0, 0, 0];
    for (let i = 0; i < m.ni; i += 3) {
      const t = [m.index[i], m.index[i + 1], m.index[i + 2]]; if (wanted >= 0 && m.kind[t[0]] !== wanted) continue; let n = 0;
      for (let e = 0; e < 3 && n < 4; e++) { const a = t[e], b = t[(e + 1) % 3], ya = m.y[a] - w, yb = m.y[b] - w; if (ya < 0 === yb < 0) continue; const f = ya / (ya - yb); q[n++] = X + (m.x[a] + (m.x[b] - m.x[a]) * f) * kx; q[n++] = Z + (m.z[a] + (m.z[b] - m.z[a]) * f) * kx; }
      if (n === 4 && Math.abs(q[0] - q[2]) + Math.abs(q[1] - q[3]) > 0.05) out.push(q[0], q[1], q[2], q[3], m.kind[t[0]]);
    }
  }
  // Jetties: kind 5 there means wood (7 for ground.js), and every plank must know which way its jetty runs. Pieces are found by shared corners; their direction is that of the outline of the deck.
  function planks(m, h) {
    const nv = m.x.length, root = new Int32Array(nv), seen = new Map(), find = a => { while (root[a] !== a) a = root[a] = root[root[a]]; return a; }, kx = h.size / 65535, at = new Int32Array(nv);
    for (let i = 0; i < nv; i++) { root[i] = i; const k = m.x[i] * 65536 + m.z[i]; if (seen.has(k)) root[find(i)] = find(seen.get(k)); else seen.set(k, i); at[i] = seen.get(k); }
    const edges = new Map(); for (let i = 0; i < m.ni; i += 3) { const t = [m.index[i], m.index[i + 1], m.index[i + 2]]; root[find(t[1])] = find(t[0]); root[find(t[2])] = find(t[0]); const u = (m.look[4 * t[0]] << 24 >> 24) / 127, v = (m.look[4 * t[0] + 1] << 24 >> 24) / 127; if (u * u + v * v > 0.5) continue; for (let e = 0; e < 3; e++) { const a = at[t[e]], b = at[t[(e + 1) % 3]], k = Math.min(a, b) * nv + Math.max(a, b); edges.set(k, (edges.get(k) ?? 0) + 1); } }
    const sums = new Map(); for (const [k, n] of edges) { if (n !== 1) continue; const a = Math.floor(k / nv), b = k % nv, dx = (m.x[a] - m.x[b]) * kx, dz = (m.z[a] - m.z[b]) * kx, l = Math.hypot(dx, dz), w = Math.atan2(dz, dx), c = find(a), o = sums.get(c) ?? [0, 0, 0, 0]; o[0] += l * Math.cos(4 * w); o[1] += l * Math.sin(4 * w); o[2] += l * Math.cos(2 * w); o[3] += l * Math.sin(2 * w); sums.set(c, o); }
    for (let i = 0; i < nv; i++) { if (m.look[4 * i + 3] !== 5) continue; m.look[4 * i + 3] = 7; const o = sums.get(find(i)); if (!o) continue; let w = Math.atan2(o[1], o[0]) / 4; if (o[2] * Math.cos(2 * w) + o[3] * Math.sin(2 * w) < 0) w += Math.PI / 2; m.place[4 * i + 3] = Math.round(((w / Math.PI) % 1 + 1) % 1 * 65535); }
  }
  const slim = m => { delete m.x; delete m.y; delete m.z; delete m.kind; return m; };

  // Many tiles share one file (tools/pack_tiles.py): job.from and job.length say which piece. A server that does not know ranges sends the whole file; then the piece is cut out here.
  async function read({ url, from, length }) {
    const r = await fetch(url, length ? { headers: { Range: `bytes=${from}-${from + length - 1}` } } : {}); if (!r.ok) throw new Error('HTTP ' + r.status);
    const b = await r.arrayBuffer(); if (!length || r.status === 206 && b.byteLength === length) return b; if (r.status !== 200 || b.byteLength < from + length) throw new Error('a piece of the map is missing'); return b.slice(from, from + length);
  }
  // help: {houses(raw, head, tile, quality) -> [section, buffers]}: makes the houses ready to draw here instead of on the page.
  async function tile(job, given, help = null) {
    let buffer = given; const t0 = performance.now(); if (!buffer) buffer = await read(job);
    const t1 = performance.now(), h = header(buffer), s = h.sections, out = { head: { level: h.level, i: h.i, j: h.j, size: h.size, y0: h.y0, y1: h.y1 }, bytes: buffer.byteLength, sections: {} }, move = [];
    const [g, p, ...rest] = await Promise.all(['ground', 'piers', 'houses', 'trees', 'things'].map(n => section(buffer, h, n))), cuts = [];
    if (g) { const m = mesh(g, s.ground, h); if (h.level === 0) cut(m, h, 2, 0.15, cuts); out.ground = slim(m); move.push(m.place.buffer, m.look.buffer, m.index.buffer); }
    if (p) { const m = mesh(p, s.piers, h); if (h.level === 0) for (const y of [0.1, 0.45]) cut(m, h, -1, y, cuts); planks(m, h); out.piers = slim(m); move.push(m.place.buffer, m.look.buffer, m.index.buffer); }
    ['houses', 'trees', 'things'].forEach((n, i) => { if (!rest[i]) return; if (n === 'houses' && help?.houses && job.quality) try { const [p, more] = help.houses(rest[i], s[n], h, job.quality); out.sections[n] = { head: s[n], ready: p }; move.push(...more); return; } catch { /* the page will do it */ } out.sections[n] = { head: s[n], buffer: rest[i] }; move.push(rest[i]); });
    if (cuts.length) { out.cuts = new Float64Array(cuts); move.push(out.cuts.buffer); } const t2 = performance.now();
    if (s.photo) { const q = s.photo; out.photo = await photo(new Blob([new Uint8Array(buffer, h.base + q.offset, q.length)], { type: q.type || 'image/webp' }), job.size, job.codec, h.level, !!q.clean); move.push(out.photo.data.buffer); }
    out.ms = [t1 - t0, t2 - t1, performance.now() - t2]; return [out, move];
  }
  return { tile, read, photo, CODEC, halve, relight };
}
// The other end of stream.js: one job at a time comes in, its result goes out.
export function tileServe(self, core, help = null) {
  self.onmessage = async e => {
    const { id, job, buffer } = e.data;
    try { const [out, move] = await core.tile(job, buffer, await help); self.postMessage({ id, out }, move); }
    catch (x) { self.postMessage({ id, error: String(x?.message || x), network: x instanceof TypeError && !buffer }); }
  };
  self.postMessage({ hello: true });
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) tileServe(self, tileCore(), import('./facade-data.js').then(m => ({ houses: m.prepareSection })).catch(() => null));
