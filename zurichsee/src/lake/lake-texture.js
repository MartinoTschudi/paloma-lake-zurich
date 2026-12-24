// The lake map for the graphics chip. R = height of the bed, G = signed distance to the shoreline, half floats: the whole lake at 10 m, and a window
// of finer texels round the boat. The window is a torus fixed to the world: a texel always belongs to the same place, so nothing swims, and
// while the boat drives only narrow strips are filled again.
import * as THREE from 'three';
import { metres } from './lake-map.js';

const WINDOW = { low: [256, 4], medium: [512, 2.5], high: [512, 2.5] };     // texels (a power of two), m
const COARSE = { low: 2, medium: 1, high: 1 };                              // in steps of the 10 m grid
const STRIP = 8;                                                            // texels moved at once

const F = new Float32Array(1), I = new Uint32Array(F.buffer);
function half(v) {                                                          // no NaN or infinity comes in here
  F[0] = v; const u = I[0], s = u >>> 16 & 0x8000, e = (u >>> 23 & 255) - 112, m = u & 0x7fffff; if (e >= 31) return s | 0x7bff; if (e > 0) return s | (e << 10) + (m + 0x1000 >> 13); return e < -10 ? s : s | (m | 0x800000) + (1 << 13 - e) >> 14 - e;
}

export class LakeTexture {
  constructor(lake, renderer, { quality = 'high' } = {}) {
    this.lake = lake; this.renderer = renderer; [this.n, this.step] = WINDOW[quality]; this.origin = { x: 0, z: 0 }; const n = this.n, U = v => ({ value: v });
    this.map = this._whole(COARSE[quality]); this.data = new Uint16Array(2 * n * n); this.fine = this._make(this.data, n, n, THREE.RepeatWrapping); this.from = this._make(this.data, n, n, THREE.RepeatWrapping);   // from: the same numbers, never uploaded itself; strips are copied out of it
    this.i0 = this.j0 = NaN; this.box = new THREE.Box2(); this.at = new THREE.Vector2(); this.filled = 0;
    this.uniforms = { uLakeMap: U(this.map), uLakeFine: U(this.fine), uLakeMapAt: U(new THREE.Vector4()), uLakeFineAt: U(new THREE.Vector4(0, 0, 1 / (n * this.step), 0)), uLakeFineMid: U(new THREE.Vector2()) }; this.setOrigin(0, 0);
  }
  _make(data, w, h, wrap) { const t = new THREE.DataTexture(data, w, h, THREE.RGFormat, THREE.HalfFloatType, THREE.UVMapping, wrap, wrap, THREE.LinearFilter, THREE.LinearFilter); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.unpackAlignment = 4; t.needsUpdate = true; return t; }
  _whole(k) {
    const l = this.lake, f = l.farSize, w = Math.floor(f.nx / k), h = Math.floor(f.nz / k), d = new Uint16Array(2 * w * h), c = l.nx / f.nx, rise = l.head.rise;
    // A texel takes only cells of its own side of the shoreline.
    for (let j = 0, o = 0; j < h; j++) for (let i = 0; i < w; i++, o += 2) {
      let s = 0; for (let b = 0; b < k; b++) for (let a = 0; a < k; a++) s += l.far[(j * k + b) * f.nx + i * k + a]; s *= 0.1 / (k * k); let y = 0, m = 0;
      if (s > -45) for (let b = 0, e = k * c; b < e; b++) for (let a = 0; a < e; a++) { const q = l._q(i * e + a, j * e + b); if (q > -32768 && (q & 1) === (s > 0 ? 1 : 0)) { y += metres(q); m++; } }
      d[o] = half(m ? y / m : s > 0 ? -0.02 : Math.min(rise.at - rise.slope * s, rise.top)); d[o + 1] = half(s);
    }
    this.mapWidth = w * k * f.step; this.mapHeight = h * k * f.step; const t = this._make(d, w, h, THREE.ClampToEdgeWrapping); t.onUpdate = () => { t.image.data = null; t.onUpdate = null; }; return t;      // 17 MB that nobody needs again
  }
  setOrigin(x, z) { this.origin.x = x; this.origin.z = z; const l = this.lake; this.uniforms.uLakeMapAt.value.set((x - l.x0) / this.mapWidth, (z - l.z0) / this.mapHeight, 1 / this.mapWidth, 1 / this.mapHeight); this._place(); }
  _place() {
    const { n, step } = this, size = n * step, { x, z } = this.origin, u = this.uniforms, fr = v => v - Math.floor(v); if (Number.isNaN(this.i0)) { u.uLakeFineAt.value.w = 1; u.uLakeFineMid.value.set(1e9, 1e9); return; }      // no window yet
    u.uLakeFineAt.value.set(fr(x / size), fr(z / size), 1 / size, (n / 2 - 1) * step); u.uLakeFineMid.value.set((this.i0 + n / 2) * step - x, (this.j0 + n / 2) * step - z);
  }
  // Boat position in the world. Usually nothing to do; every 20 m of way one strip of 8 x 512 texels (about 1 ms). After a jump the whole window (about 60 ms): behind the start screen.
  update(x, z) {
    const { n, step } = this, i = Math.round(x / step / STRIP - n / 2 / STRIP) * STRIP, j = Math.round(z / step / STRIP - n / 2 / STRIP) * STRIP; if (i === this.i0 && j === this.j0) return;
    const di = i - this.i0, dj = j - this.j0;
    // half a strip of play, so that lying on a border does not fill the same strip again and again
    if (Math.abs(di) <= STRIP && Math.abs(dj) <= STRIP && Math.abs(x / step - this.i0 - n / 2) < 0.8 * STRIP && Math.abs(z / step - this.j0 - n / 2) < 0.8 * STRIP) return;
    if (!(Math.abs(di) < n / 4 && Math.abs(dj) < n / 4)) { this.i0 = i; this.j0 = j; this._fill(i, j, n, n); this.fine.needsUpdate = true; }
    else {
      for (let a = 0; a < Math.abs(di); a += STRIP) this._strip(di > 0 ? this.i0 + n + a : this.i0 - STRIP - a, this.j0, STRIP, n); this.i0 = i;
      for (let a = 0; a < Math.abs(dj); a += STRIP) this._strip(this.i0, dj > 0 ? this.j0 + n + a : this.j0 - STRIP - a, n, STRIP); this.j0 = j;
    }
    this._place();
  }
  refresh() { if (Number.isNaN(this.i0)) return; this._fill(this.i0, this.j0, this.n, this.n); this.fine.needsUpdate = true; }        // after new heights near the boat
  _fill(i0, j0, w, h) {
    const { n, step, lake, data } = this, m = n - 1; this.filled += w * h;
    for (let j = j0; j < j0 + h; j++) { const z = (j + 0.5) * step, row = (j & m) * n; for (let i = i0; i < i0 + w; i++) { const x = (i + 0.5) * step, o = 2 * (row + (i & m)); data[o] = half(lake.bed(x, z)); data[o + 1] = half(lake.shore(x, z)); } }
  }
  _strip(i, j, w, h) {
    this._fill(i, j, w, h); const m = this.n - 1, a = w === this.n ? 0 : i & m, b = h === this.n ? 0 : j & m; this.box.min.set(a, b); this.box.max.set(a + w, b + h); this.at.set(a, b); this.renderer.copyTextureToTexture(this.from, this.fine, this.box, this.at);
  }
  dispose() { this.map.dispose(); this.fine.dispose(); this.from.dispose(); }
}
