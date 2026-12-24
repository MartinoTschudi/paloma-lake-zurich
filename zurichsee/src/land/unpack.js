// Undoes tools/meshpack.py: from the packed streams of a mesh back to the plain section of docs/LAKE.md, byte for byte in the same layout. Used by plt.js and, also as source text in a blob, by the
// tile worker: it must not use anything outside itself.
// m.a: one entry per array, [bytes per number, numbers per row, rows, 1 if differences to the row before, step, bits (0: value = stored * step; else stored 0..2^bits-1 stands for 0..full scale)];
// the corners of the triangles as [bytes per number, 0, corners, length of the codes, length of the numbers]. What follows the arrays (tables) is stored as it is.
export function unpackMesh(packed, m) {
  const src = new Uint8Array(packed); let size = 0, from = 0; for (const [b, c, n] of m.a) size = ((size + 3) & ~3) + b * (c || 1) * n; const end = (size + 3) & ~3; let used = 0; for (const a of m.a) used += a[1] ? a[0] * a[1] * a[2] : a[3] + a[4];
  const out = new ArrayBuffer(end + src.length - used), T = { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array }; let at = 0;
  for (const [b, c, n, delta, step, bits] of m.a) {
    at = (at + 3) & ~3; const o = new T[b](out, at, (c || 1) * n), mask = b === 1 ? 255 : b === 2 ? 65535 : 0xffffffff; at += b * (c || 1) * n;
    if (!c) { corners(src.subarray(from, from + delta), src.subarray(from + delta, from + delta + step), o); from += delta + step; continue; }
    const N = c * n, k = bits ? mask / (2 ** bits - 1) : step, whole = !bits && step === 1;
    for (let j = 0; j < c; j++) {
      let v = 0; const base = from + j * n; for (let i = 0; i < n; i++) {
        let z = src[base + i]; if (b > 1) z |= src[base + i + N] << 8; if (b > 2) z = (z | src[base + i + 2 * N] << 16 | src[base + i + 3 * N] << 24) >>> 0;
        if (delta) { v = (v + ((z >>> 1) ^ -(z & 1))) & mask; z = v >>> 0; } o[i * c + j] = whole ? z : bits ? Math.round(z * k) : z * k;
      }
    }
    from += b * N;
  }
  new Uint8Array(out, end).set(src.subarray(used)); return out;
  // One byte a triangle: which of the last edges it hangs on, and whether its third corner is new, one of the last ones, or written out.
  function corners(codes, data, ix) {
    const E = new Uint32Array(32).fill(0xffffffff), V = new Uint32Array(16).fill(0xffffffff); let eo = 0, vo = 0, d = 0, next = 0, last = 0, a = 0, b = 0, c = 0;
    const num = () => { let v = 0, s = 0, x; do { x = data[d++]; v |= (x & 127) << s; s += 7; } while (x > 127); return last = (last + ((v >>> 1) ^ -(v & 1))) >>> 0; }, edge = (p, q) => { E[2 * eo] = p; E[2 * eo + 1] = q; eo = (eo + 1) & 15; }, vert = v => { V[vo] = v; vo = (vo + 1) & 15; };
    for (let t = 0, i = 0; t < codes.length; t++) {
      const code = codes[t], fe = code >> 4, fv = code & 15;
      if (fe < 15) { const j = 2 * ((eo - 1 - fe) & 15); a = E[j]; b = E[j + 1]; c = fv === 0 ? next++ : fv === 15 ? num() : V[(vo - fv) & 15]; if (fv === 0 || fv === 15) vert(c); edge(c, b); edge(a, c); }
      else { a = fv & 1 ? next++ : num(); vert(a); b = fv & 2 ? next++ : num(); vert(b); c = fv & 4 ? next++ : num(); vert(c); edge(b, a); edge(c, b); edge(a, c); }
      ix[i++] = a; ix[i++] = b; ix[i++] = c;
    }
  }
}
