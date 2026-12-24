// Brings tiles from the server to the graphics chip without holding up a frame: workers fetch and unpack (tile-worker.js), then everything goes over in small slices.
import * as THREE from 'three';
import { tileCore, tileServe } from './tile-worker.js';
import { unpackMesh } from './unpack.js';
import { photoForm } from './codec.js';

const MOST_REQUESTS = 8;                 // at a time
const WORKERS = { low: 2, medium: 3, high: 5 };
const PATIENCE = 6000;                   // ms without a sign of life from a worker before the page does its work
const SLICE = 128 * 1024;                // bytes sent to the chip in one call
const TRIES = 3;
const BLOCK = 1 << 20;                   // bytes fetched at once from a file that holds many tiles
const BLOCKS = 28;                       // of them kept
const AHEAD = 40;                        // tiles that may wait for their blocks or for a worker

// Neighbouring tiles lie side by side in files of 30 MB (tools/pack_tiles.py). Every request to a server far away costs half a second, so blocks are fetched, each good for a dozen tiles.
// Each block has an address of its own (?number): browsers answer several requests for one address only one after the other.
class Blocks {
  constructor() { this.map = new Map(); this.flying = 0; this.requests = 0; this.bytes = 0; }
  #keys(url, from, length) { const k = []; for (let b = Math.floor(from / BLOCK); b * BLOCK < from + length; b++) k.push(b); return k; }
  missing(url, from, length) { let n = 0; for (const b of this.#keys(url, from, length)) if (!this.map.has(url + '#' + b)) n++; return n; }
  #block(url, b) {
    const key = url + '#' + b; let p = this.map.get(key); if (p) { this.map.delete(key); this.map.set(key, p); return p; }
    p = (async () => { this.flying++; this.requests++; try { const o = { headers: { Range: `bytes=${b * BLOCK}-${(b + 1) * BLOCK - 1}` } }; let r = this.plain ? null : await fetch(`${url}?${b}`, o); if (!r?.ok) { r = await fetch(url, o); if (r.ok) this.plain = true; } if (!r.ok) throw new Error('HTTP ' + r.status); const a = await r.arrayBuffer(); this.bytes += a.byteLength; return r.status === 206 ? { a, at: b * BLOCK } : { a, at: 0 }; } catch (e) { this.map.delete(key); throw e; } finally { this.flying--; } })();       // 200: a server that does not know ranges sent the whole file
    this.map.set(key, p); for (const k of this.map.keys()) { if (this.map.size <= BLOCKS) break; this.map.delete(k); } return p;
  }
  async read(url, from, length) {
    const parts = await Promise.all(this.#keys(url, from, length).map(b => this.#block(url, b))), out = new Uint8Array(length); let n = 0;
    for (const { a, at } of parts) { const u = Math.max(from + n, at), v = Math.min(from + length, at + a.byteLength); if (u !== from + n || v <= u) continue; out.set(new Uint8Array(a, u - at, v - u), n); n += v - u; }
    if (n !== length) throw new Error('a piece of the map is missing'); return out.buffer;
  }
}

// Photos of all tiles in one array texture of fixed size: no texture is ever made while driving, and all tiles can share one material.
export class Photos {
  constructor(renderer, size, layers, anisotropy) {
    this.renderer = renderer; this.size = size; const gl = this.gl = renderer.getContext(), T = gl.TEXTURE_2D_ARRAY; Object.assign(this, photoForm(renderer));
    this.levels = Math.log2(size) + 1;      // 1: the shader has to undo the sRGB curve
    this.each = Math.round((this.codec === 'rgb565' ? 2 : 0.5) * size * size * 4 / 3); this.tex = gl.createTexture(); this.layers = Math.min(layers, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)); renderer.state.bindTexture(T, this.tex);
    gl.texStorage3D(T, this.levels, this.format, size, size, this.layers); for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR]]) gl.texParameteri(T, k, v);
    const a = gl.getExtension('EXT_texture_filter_anisotropic'); if (a) gl.texParameteri(T, a.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(anisotropy, gl.getParameter(a.MAX_TEXTURE_MAX_ANISOTROPY_EXT))); renderer.state.unbindTexture();
    this.map = new THREE.ExternalTexture(this.tex); this.free = Array.from({ length: this.layers }, (_, i) => this.layers - 1 - i); this.bytes = this.each * this.layers;
  }
  // One slice of a photo: rows of a level, or several of the small levels. s = {level, row}. Returns the bytes sent; s.level = levels when done.
  send(layer, photo, s) {
    const gl = this.gl, T = gl.TEXTURE_2D_ARRAY, st = this.renderer.state; st.bindTexture(T, this.tex); st.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); st.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); st.pixelStorei(gl.UNPACK_ALIGNMENT, 2); let sent = 0;
    while (s.level < photo.levels.length && sent < SLICE) {
      const l = photo.levels[s.level], n = l.n, unit = this.codec === 'rgb565' ? 1 : 4, rows = Math.max(1, Math.ceil(n / unit)), per = l.length / rows, k = Math.min(rows - s.row, Math.max(1, Math.floor((SLICE - sent) / per))), at = l.at + s.row * per, h = Math.min(n - s.row * unit, k * unit);
      if (unit === 4) gl.compressedTexSubImage3D(T, s.level, 0, s.row * 4, layer, n, h, 1, this.format, photo.data, at, k * per); else gl.texSubImage3D(T, s.level, 0, s.row, layer, n, h, 1, gl.RGB, gl.UNSIGNED_SHORT_5_6_5, new Uint16Array(photo.data.buffer, at, n * h));
      sent += k * per; s.row += k; if (s.row >= rows) { s.row = 0; s.level++; }
    }
    st.unbindTexture(); return sent;
  }
  dispose() { this.gl.deleteTexture(this.tex); this.renderer.properties.remove(this.map); }
}

// Sends vertex data and photos in slices, as many in a frame as fit in the time given.
export class Feed {
  constructor(renderer, photos) { this.renderer = renderer; this.gl = renderer.getContext(); this.photos = photos; this.jobs = []; this.sent = 0; this.ms = 0; this.worst = 0; }
  // Takes over the arrays of a geometry made by anybody: buffers of its own, filled later. Returns the bytes.
  adopt(geometry) {
    const gl = this.gl, seen = new Set(), items = []; let bytes = 0;
    const take = (a, index = false) => { const d = a.isInterleavedBufferAttribute ? a.data : a; if (seen.has(d) || d.isGLBufferAttribute || !d.array || (d.usage ?? THREE.StaticDrawUsage) !== THREE.StaticDrawUsage) return; seen.add(d); const A = d.array, b = gl.createBuffer();
      if (index) { const was = gl.getParameter(gl.VERTEX_ARRAY_BINDING); gl.bindVertexArray(this.vao ??= gl.createVertexArray()); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, b); gl.bindVertexArray(was); }        // WebGL lets a buffer hold indices only if its first binding says so
      gl.bindBuffer(gl.COPY_WRITE_BUFFER, b); gl.bufferData(gl.COPY_WRITE_BUFFER, A.byteLength, gl.STATIC_DRAW); gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
      const type = A instanceof Float32Array ? gl.FLOAT : A instanceof Uint16Array ? (d.isFloat16BufferAttribute ? gl.HALF_FLOAT : gl.UNSIGNED_SHORT) : A instanceof Int16Array ? gl.SHORT : A instanceof Uint32Array ? gl.UNSIGNED_INT : A instanceof Int32Array ? gl.INT : A instanceof Int8Array ? gl.BYTE : gl.UNSIGNED_BYTE;
      items.push({ buffer: b, array: new Uint8Array(A.buffer, A.byteOffset, A.byteLength), at: 0, of: d }); bytes += A.byteLength; Object.assign(d, { isGLBufferAttribute: true, buffer: b, type, elementSize: A.BYTES_PER_ELEMENT }); };
    for (const k in geometry.attributes) take(geometry.attributes[k]); if (geometry.index) take(geometry.index, true); geometry.userData.items = items; geometry.userData.bytes = bytes; return bytes;
  }
  add(job) { this.jobs.push(job); }        // {items?: [{buffer, array, at}], photo?, layer?, done()}
  drop(owner) { this.jobs = this.jobs.filter(j => j.owner !== owner); }
  // At least one slice a frame when something waits, so that it always goes on.
  run(ms) {
    const t0 = performance.now(), gl = this.gl; let sent = 0; this.ms = 0;
    while (this.jobs.length) {
      const j = this.jobs[0]; let it = j.items?.[0];
      if (it) { const n = Math.min(SLICE, it.array.byteLength - it.at); if (n > 0) { gl.bindBuffer(gl.COPY_WRITE_BUFFER, it.buffer); gl.bufferSubData(gl.COPY_WRITE_BUFFER, it.at, it.array, it.at, n); gl.bindBuffer(gl.COPY_WRITE_BUFFER, null); it.at += n; sent += n; } if (it.at >= it.array.byteLength) { it.array = it.of.array = null; j.items.shift(); } }
      else if (j.photo) { j.step ??= { level: 0, row: 0 }; sent += this.photos.send(j.layer, j.photo, j.step); if (j.step.level >= j.photo.levels.length) j.photo = null; }
      if (!j.items?.length && !j.photo) { this.jobs.shift(); j.done(); }
      if (performance.now() - t0 > ms) break;
    }
    this.sent = sent; this.ms = performance.now() - t0; if (this.ms > this.worst) this.worst = this.ms; return sent;
  }
  get waiting() { let n = 0; for (const j of this.jobs) n += (j.items?.reduce((a, i) => a + i.array.byteLength - i.at, 0) ?? 0) + (j.photo?.data.byteLength ?? 0); return n; }
}

// Asks for tiles, nearest first, with at most six requests under way. The caller hands over its wishes anew whenever they change.
export class Stream {
  constructor({ base, quality, size, codec, onTile, onFail, prepare = false }) {
    Object.assign(this, { base, size, codec, onTile, onFail }); this.quality = prepare ? quality : null; this.core = tileCore();
    this.queue = []; this.blocks = new Blocks(); this.ripe = []; this.running = new Map(); this.workers = []; this.id = 0; this.dead = false; this.how = 'none'; this.fetchHere = false; this.stats = { loaded: 0, bytes: 0, ms: [0, 0, 0] };
    const want = Math.min(WORKERS[quality], Math.max(1, (navigator.hardwareConcurrency || 4) - 2)); this.starting = this.#start(want);
  }
  async #start(n) {
    const ways = [() => new Worker(new URL('./tile-worker.js', import.meta.url), { type: 'module' }),
      () => { const url = URL.createObjectURL(new Blob([`const unpackMesh = ${unpackMesh};\n(${tileServe})(self, (${tileCore})());`], { type: 'text/javascript' })); try { return new Worker(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 10000); } }];
    for (const [k, make] of ways.entries()) {
      const w = await this.#try(make); if (this.dead) { w?.terminate(); return; } if (!w) continue; this.how = k ? 'worker from a blob' : 'module worker'; this.#wire(w); for (let i = 1; i < n; i++) try { this.#wire(make()); } catch { /* one is enough */ } return this.pump();
    }
    this.how = 'page'; const core = this.core; this.workers.push({ busy: 0, most: 1, post: (m, move) => { void move; setTimeout(async () => { try { const [out] = await core.tile(m.job, m.buffer); this.#answer({ id: m.id, out }); } catch (e) { this.#answer({ id: m.id, error: String(e.message || e), network: false }); } }); } }); this.pump();
  }
  // Resolves with the worker once it has said hello, or with null.
  #try(make) { return new Promise(ok => { let w; try { w = make(); } catch { return ok(null); } const t = setTimeout(() => { w.terminate(); ok(null); }, PATIENCE); w.onmessage = () => { clearTimeout(t); ok(w); }; w.onerror = e => { e.preventDefault?.(); clearTimeout(t); w.terminate(); ok(null); }; }); }
  #wire(w) { const box = { busy: 0, most: 3, w, post: (m, move) => w.postMessage(m, move) }; w.onmessage = e => { if (!e.data.hello) this.#answer(e.data); }; w.onerror = e => { e.preventDefault?.(); }; this.workers.push(box); }
  // tiles: [{key, url, ...}] in order of urgency; those already under way stay so.
  want(tiles) { this.queue = tiles; this.pump(); }
  #box() { let box = null; for (const b of this.workers) if (b.busy < b.most && (!box || b.busy < box.busy)) box = b; return box; }
  pump() {
    if (this.dead || !this.workers.length) return;
    for (let box; this.ripe.length && (box = this.#box());) { const { id, job, buffer } = this.ripe.shift(), r = this.running.get(id); if (!r) continue; r.box = box; box.busy++; box.post({ id, job, buffer }, [buffer]); }
    while (this.queue.length) {
      const t = this.queue[0]; if (t.state !== 'none') { this.queue.shift(); continue; } const url = new URL(t.file, this.base).href, job = { url, from: t.from, length: t.length, size: this.size, codec: this.codec, quality: this.quality };
      if (t.length) { if (this.running.size >= AHEAD || this.blocks.flying >= MOST_REQUESTS && this.blocks.missing(url, t.from, t.length)) return; this.queue.shift(); this.#fetch(this.#begin(t), job, this.blocks.read(url, t.from, t.length)); continue; }
      const box = this.#box(); if (!box || this.running.size >= MOST_REQUESTS) return; this.queue.shift(); if (this.fetchHere) { this.#fetch(this.#begin(t), job, this.core.read(job)); continue; } const id = this.#begin(t); this.running.get(id).box = box; box.busy++; box.post({ id, job }, []);
    }
  }
  #begin(t) { const id = ++this.id; t.state = 'loading'; this.running.set(id, { t, box: null, since: performance.now() }); return id; }
  async #fetch(id, job, reading) { try { const buffer = await reading; if (this.dead) return; this.stats.ms[0] += performance.now() - this.running.get(id).since; this.ripe.push({ id, job, buffer }); this.pump(); } catch (e) { this.#answer({ id, error: String(e.message || e) }); } }
  #answer({ id, out, error, network }) {
    const r = this.running.get(id); if (!r || this.dead) return; this.running.delete(id); if (r.box) r.box.busy--; const t = r.t;
    if (out) { t.tries = 0; const s = this.stats; s.loaded++; s.bytes += out.bytes; for (let i = 0; i < 3; i++) s.ms[i] += out.ms[i]; this.onTile(t, out); }
    else { if (network && !this.fetchHere && !this.stats.loaded) this.fetchHere = true;       // a worker from a blob may not be allowed to fetch: the page does it then
      t.tries = (t.tries || 0) + 1; t.state = 'failed'; t.retry = performance.now() + (t.tries >= TRIES ? 60000 : 500 * 4 ** t.tries); this.onFail(t, error); }
    this.pump();
  }
  dispose() { this.dead = true; this.blocks.map.clear(); for (const b of this.workers) b.w?.terminate(); this.workers.length = 0; this.running.clear(); this.queue.length = this.ripe.length = 0; }
}
