import { unpackMesh } from './unpack.js';
// PLT1, the container of one tile: "PLT1", uint32 header length, JSON header, then the sections. See docs/LAKE.md. tools/plt.py writes it.
export function readHeader(buffer) {
  const v = new DataView(buffer); if (v.getUint32(0, false) !== 0x504C5431) throw new Error('not a tile');
  const n = v.getUint32(4, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, n))); head.base = 8 + n; return head;
}
// The bytes of a section as an ArrayBuffer that starts at 0, inflated where needed. null when the tile has none.
export async function readSection(buffer, head, name) {
  const s = head.sections[name]; if (!s) return null; const raw = buffer.slice(head.base + s.offset, head.base + s.offset + s.length);
  const b = s.comp ? await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream(s.comp))).arrayBuffer() : raw; return s.mesh ? unpackMesh(b, { a: s.mesh }) : b;
}
// Cuts planar arrays out of a section: list = [[name, Type, count], ...]; each starts at a multiple of 4.
export function planar(buffer, list, at = 0) {
  const out = {}; for (const [name, Type, n] of list) { at = (at + 3) & ~3; out[name] = new Type(buffer, at, n); at += n * Type.BYTES_PER_ELEMENT; } out.end = (at + 3) & ~3; return out;
}
export const meshList = (nv, ni, extra) => [['x', Uint16Array, nv], ['z', Uint16Array, nv], ['y', Uint16Array, nv], ['n', Int8Array, 2 * nv], ...extra(nv), ['index', nv > 65535 ? Uint32Array : Uint16Array, ni]];
export const groundArrays = (buffer, s) => planar(buffer, meshList(s.nv, s.ni, n => [['ao', Uint8Array, n], ['kind', Uint8Array, n]]));
export const HOUSE_ROW = 20;
export const houseArrays = (buffer, s) => { const a = planar(buffer, meshList(s.nv, s.ni, n => [['u', Uint16Array, n], ['v', Uint16Array, n], ['b', Uint16Array, n], ['s', Uint8Array, n]])); a.table = new Uint8Array(buffer, a.end, s.nb * HOUSE_ROW); return a; };
export const treeArrays = (buffer, s) => planar(buffer, [['x', Uint16Array, s.nt], ['z', Uint16Array, s.nt], ['y', Uint16Array, s.nt], ['h', Uint8Array, s.nt], ['r', Uint8Array, s.nt], ['kind', Uint8Array, s.nt], ['seed', Uint8Array, s.nt], ['rgb', Uint8Array, 3 * s.nt]]);
export const thingArrays = (buffer, s) => planar(buffer, [['x', Uint16Array, s.nq], ['z', Uint16Array, s.nq], ['heading', Uint8Array, s.nq], ['len', Uint8Array, s.nq], ['kind', Uint8Array, s.nq], ['seed', Uint8Array, s.nq]]);
