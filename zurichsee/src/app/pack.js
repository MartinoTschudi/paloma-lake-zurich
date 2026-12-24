// The boat's files travel in a tighter form in the online copy: 4.7 instead of 11.3 MB. tools/stage.mjs packs them, file() in main.js brings back the very same bytes. Files that are not packed pass through.
// A model is a list of tables: points, normals, colours, corners of triangles. Neighbours in a table are alike, so each number becomes the difference from the one before it (its sign in the lowest bit), and all low bytes lie
// together, all high bytes together: ordinary compression then finds far more to save.
const MARK = 'PALO', SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }, WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }, LIST = { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array };

// [start, length, bytes of a number, numbers in a row] of every table of a .glb
function tables(u) {
  const v = new DataView(u.buffer, u.byteOffset), n = v.getUint32(12, true), j = JSON.parse(new TextDecoder().decode(u.subarray(20, 20 + n))), of = new Map(); for (const a of j.accessors) of.set(a.bufferView, a);
  return j.bufferViews.map((w, i) => { const a = of.get(i) ?? { componentType: 5121, type: 'SCALAR' }, s = SIZE[a.componentType], row = w.byteStride ?? s * WIDTH[a.type], ok = row % s === 0 && w.byteLength % row === 0; return [28 + n + (w.byteOffset ?? 0), w.byteLength, ok ? s : 1, ok ? row / s : 1]; });
}
function eachRow(u, back) {
  const out = new Uint8Array(u); for (const [from, length, s, w] of tables(u)) {
    const bits = 8 * s - 1, row = s * w, n = length / row, List = LIST[s], sign = s === 4 ? 0 : 32 - 8 * s;
    if (back) { const t = new Uint8Array(length); for (let p = 0, k = from; p < row; p++) for (let i = p; i < length; i += row) t[i] = u[k++]; const a = new List(t.buffer); for (let i = 0; i < a.length; i++) a[i] = ((a[i] >>> 1) ^ -(a[i] & 1)) + (i < w ? 0 : a[i - w]); out.set(t, from); }
    else { const a = new List(out.slice(from, from + length).buffer), d = new List(a.length); for (let i = 0; i < a.length; i++) { const x = (a[i] - (i < w ? 0 : a[i - w])) << sign >> sign; d[i] = (x << 1) ^ (x >> bits); } const t = new Uint8Array(d.buffer); for (let p = 0, k = from; p < row; p++) for (let i = 0; i < n; i++) out[k++] = t[i * row + p]; }
  } return out;
}
// deflate: bytes -> bytes, given by the tool
export function packGlb(u, deflate) { const d = deflate(eachRow(u, false)), out = new Uint8Array(4 + d.length); for (let i = 0; i < 4; i++) out[i] = MARK.charCodeAt(i); out.set(d, 4); return out; }
export async function unpack(buffer) {
  const u = new Uint8Array(buffer); for (let i = 0; i < 4; i++) if (u[i] !== MARK.charCodeAt(i)) return buffer;
  return eachRow(new Uint8Array(await new Response(new Blob([u.subarray(4)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()), true).buffer;
}
