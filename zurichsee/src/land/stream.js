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
const RANGE = 3 << 20;                   // bytes in one answer at most
const GAP = 192 * 1024;                  // bytes that nobody wants are fetched along up to this length: as quick as one more request
const BAND = 1.5;                        // neighbours that are less urgent by up to this much come along
const RIPE = 48;                         // tiles that may wait for a worker before nothing more is fetched
const WHOLE = 4;                         // files kept from a server that only sends whole ones

// Neighbouring tiles lie side by side in files of 30 MB (tools/pack_tiles.py). Every request to a server far away costs half a second, so neighbours that are wanted too come in the same
// answer; and since the line is the slowest part of all, hardly anything else does. Each tile is handed on as soon as its last byte is there.
// Each piece has an address of its own (?number): browsers answer several requests for one address only one after the other.
class Packs {
  constructor() { this.flying = 0; this.requests = 0; this.bytes = 0; this.whole = null; this.off = new AbortController(); }
  // Tells each tile its neighbours in the file.
  static link(tiles) { const of = new Map(); for (const t of tiles) if (t.length) { t.before = t.after = null; if (of.has(t.file)) of.get(t.file).push(t); else of.set(t.file, [t]); } for (const l of of.values()) { l.sort((a, b) => a.from - b.from); for (let i = 1; i < l.length; i++) { l[i].before = l[i - 1]; l[i - 1].after = l[i]; } } }
  // This tile and what comes along with it, in the order of the file. turn: mark of the tiles that are wanted at present.
  static along(tile, turn) {
    const list = [tile]; let size = tile.length; for (const side of ['before', 'after']) { let gap = 0; for (let t = tile[side]; t && size + gap + t.length <= RANGE; t = t[side]) { if (t.state === 'none' && t.turn === turn && t.priority < tile.priority + BAND) { side === 'before' ? list.unshift(t) : list.push(t); size += gap + t.length; gap = 0; } else if ((gap += t.length) > GAP) break; } } return list;
  }
  // give(tile, buffer): once for each. Rejects when some are left.
  async read(url, tiles, give) {
    const from = tiles[0].from, end = tiles.at(-1).from + tiles.at(-1).length, o = { headers: { Range: `bytes=${from}-${end - 1}` }, signal: this.off.signal }; this.flying++;
    try {
      let r = null; if (!this.whole) { this.requests++; r = this.plain ? null : await fetch(`${url}?${from}`, o); if (!r?.ok) { r = await fetch(url, o); if (r.ok) this.plain = true; } if (!r.ok) throw new Error('HTTP ' + r.status); if (r.status !== 206) this.whole ??= new Map(); }
      if (r?.status !== 206) {       // a server that does not know ranges sends whole files: each of them is fetched once
        let p = this.whole.get(url); if (p) { r?.body?.cancel().catch(() => {}); this.whole.delete(url); } else p = (async () => { if (!r) { this.requests++; r = await fetch(url, { signal: this.off.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); } const b = await r.arrayBuffer(); this.bytes += b.byteLength; return b; })().catch(e => { this.whole.delete(url); throw e; });
        this.whole.set(url, p); for (const k of this.whole.keys()) { if (this.whole.size <= WHOLE) break; this.whole.delete(k); } const b = await p; if (b.byteLength < end) throw new Error('a piece of the map is missing'); for (const t of tiles) give(t, b.slice(t.from, t.from + t.length)); return;
      }
      let at = from, k = 0, buf = null; const take = u => {
        this.bytes += u.length; for (let i = 0; i < u.length && k < tiles.length;) { const t = tiles[k], n = Math.min(u.length - i, (at < t.from ? t.from : t.from + t.length) - at); if (at >= t.from) { buf ??= new Uint8Array(t.length); buf.set(u.subarray(i, i + n), at - t.from); } i += n; at += n; if (at === t.from + t.length) { const b = buf.buffer; buf = null; k++; give(t, b); } }
      };
      if (r.body) { const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; take(value); } } else take(new Uint8Array(await r.arrayBuffer())); if (k < tiles.length) throw new Error('a piece of the map is missing');
    } finally { this.flying--; }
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
  // Takes over the arrays of a geometry made by anybody: buffers of its own, filled later. Returns the bytes. Once the chip has an array the attribute lets go of it: 200 MB at high. Counts and bounds are kept beside it.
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

// Asks for tiles, nearest first. The caller hands over its wishes anew whenever they change.
export class Stream {
  constructor({ base, quality, size, codec, onTile, onFail, prepare = false }) {
    Object.assign(this, { base, size, codec, onTile, onFail }); this.quality = prepare ? quality : null; this.core = tileCore();
    this.queue = []; this.turn = 0; this.packs = new Packs(); this.ripe = []; this.running = new Map(); this.workers = []; this.id = 0; this.dead = false; this.how = 'none'; this.fetchHere = false; this.stats = { loaded: 0, bytes: 0, ms: [0, 0, 0] };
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
  // All tiles there are: [{file, from, length, state, priority}], those without a length are files of their own.
  know(tiles) { Packs.link(tiles); }
  // tiles: some of them in order of urgency; those already under way stay so.
  want(tiles) { this.queue = tiles; this.turn++; for (const t of tiles) t.turn = this.turn; this.pump(); }
  #box() { let box = null; for (const b of this.workers) if (b.busy < b.most && (!box || b.busy < box.busy)) box = b; return box; }
  pump() {
    if (this.dead) return;
    for (let box; this.ripe.length && (box = this.#box());) { const { id, job, buffer } = this.ripe.shift(), r = this.running.get(id); if (!r) continue; r.box = box; box.busy++; box.post({ id, job, buffer }, [buffer]); }
    while (this.queue.length) {
      const t = this.queue[0]; if (t.state !== 'none') { this.queue.shift(); continue; } if (t.length) { if (this.packs.flying >= MOST_REQUESTS || this.ripe.length >= RIPE) return; this.#fetch(Packs.along(t, this.turn)); continue; }
      const box = this.#box(), job = this.#job(t); if (!box || this.running.size >= MOST_REQUESTS) return; this.queue.shift(); if (this.fetchHere) { const id = this.#begin(t); this.core.read(job).then(b => this.#ripe(id, job, b), e => this.#answer({ id, error: String(e.message || e) })); continue; } const id = this.#begin(t); this.running.get(id).box = box; box.busy++; box.post({ id, job }, []);
    }
  }
  #job(t) { return { url: new URL(t.file, this.base).href, from: t.from, length: t.length, size: this.size, codec: this.codec, quality: this.quality }; }
  #begin(t) { const id = ++this.id; t.state = 'loading'; this.running.set(id, { t, box: null, since: performance.now() }); return id; }
  #ripe(id, job, buffer) { const r = this.running.get(id); if (!r || this.dead) return; this.stats.ms[0] += performance.now() - r.since; this.ripe.push({ id, job, buffer }); this.pump(); }
  #fetch(tiles) { const ids = new Map(tiles.map(t => [t, this.#begin(t)])); this.packs.read(this.#job(tiles[0]).url, tiles, (t, b) => { const id = ids.get(t); ids.delete(t); this.#ripe(id, this.#job(t), b); }).catch(e => { for (const id of ids.values()) this.#answer({ id, error: String(e.message || e) }); }).then(() => this.pump()); }
  #answer({ id, out, error, network }) {
    const r = this.running.get(id); if (!r || this.dead) return; this.running.delete(id); if (r.box) r.box.busy--; const t = r.t;
    if (out) { t.tries = 0; const s = this.stats; s.loaded++; s.bytes += out.bytes; for (let i = 0; i < 3; i++) s.ms[i] += out.ms[i]; this.onTile(t, out); }
    else { if (network && !this.fetchHere && !this.stats.loaded) this.fetchHere = true;       // a worker from a blob may not be allowed to fetch: the page does it then
      t.tries = (t.tries || 0) + 1; t.state = 'failed'; t.retry = performance.now() + (t.tries >= TRIES ? 60000 : 500 * 4 ** t.tries); this.onFail(t, error); }
    this.pump();
  }
  dispose() { this.dead = true; this.packs.off.abort(); for (const b of this.workers) b.w?.terminate(); this.workers.length = 0; this.running.clear(); this.queue.length = this.ripe.length = 0; }
}
