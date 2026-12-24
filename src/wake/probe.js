// Height of the old wakes around the hull, brought back to the CPU without ever waiting for the GPU.
// Every trip costs some tenths of a millisecond in the browser, whatever its size, so it is made only while the boat can meet waves
// it made earlier (when it turns back, slows down or stops) and not more often than those waves need.
//
// The boat's own hollow must not come back to the physics: strip theory already holds the hull's own flow, and a hull that
// feels its own hollow floats at half its stiffness. A small third window (GHOST) follows only what the hull does to the
// water right now and forgets it a few metres away; the probe returns the full surface minus that.
import { Program, fract } from './gpu.js';

export const NX = 16, NZ = 32, HALF_X = 2.4, HALF_Z = 4.8, RING = 3;
const TRACK = 96, EVERY = 3;                                          // points of the way kept, m between them

// Four heights to a pixel, so the picture that travels back is only 8 x 16.
const FS = /* glsl */`
uniform sampler2DArray uNear; uniform sampler2D uS; uniform vec4 uPose, uMaps; uniform vec2 uInv; uniform ivec4 uAt;      // maps: offsets of near and ghost; inv: 1 / size
layout(location = 0) out vec4 outColor;
vec4 sea(vec2 p) { return textureLod(uNear, vec3(p * uInv.x + uMaps.xy, 0.0), 0.0); }
vec4 ghost(vec2 p) {                                                      // h, phi, Dx, Dz; 32-bit textures do not filter by themselves
  int n = uAt.z; vec2 t = (p * uInv.y + uMaps.zw) * float(n) - 0.5, f = fract(t); ivec2 i = ivec2(floor(t)) + n, M = ivec2(n - 1);
  #define T(k) texelFetch(uS, uAt.xy + ((k) & M), 0)
  return mix(mix(T(i), T(i + ivec2(1, 0)), f.x), mix(T(i + ivec2(0, 1)), T(i + 1), f.x), f.y);
}
float height(vec2 cell) {
  vec2 b = ((cell + 0.5) / vec2(${NX}.0, ${NZ}.0) * 2.0 - 1.0) * vec2(${HALF_X.toFixed(2)}, ${HALF_Z.toFixed(2)}), x = uPose.xy + vec2(b.x * uPose.z - b.y * uPose.w, b.x * uPose.w + b.y * uPose.z);
  vec2 p = x - sea(x).xz, g = x - ghost(x).zw; p = x - sea(p).xz; g = x - ghost(g).zw; return sea(p).y - ghost(g).x;        // which particle stands at x
}
void main() { vec2 c = floor(gl_FragCoord.xy) * 2.0; outColor = vec4(height(c), height(c + vec2(1.0, 0.0)), height(c + vec2(0.0, 1.0)), height(c + 1.0)); }`;

export class Probe {
  constructor(gpu, windows, full, rate = 20) {
    this.wait = 1 / rate; this.next = 0; this.gain = 0; this.track = new Float64Array(3 * TRACK).fill(1e9); this.points = 0;
    this.ready = this.drawn = false; this.gpu = gpu; this.windows = windows; const gl = this.gl = gpu.gl; this.now = gpu.target(NX / 2, NZ / 2, full ? 'RGBA32F' : 'RGBA16F'); this.pass = new Program(gpu, FS, ['uNear', 'uS']);
    const S = () => ({ h: new Float32Array(NX * NZ), pose: new Float64Array(5) }); this.last = S(); this.before = S(); this.raw = new Float32Array(NX * NZ);                    // pose: x, z, cos, sin, time
    this.slots = []; for (let i = 0; i < RING; i++) { const b = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.raw.byteLength, gl.STREAM_READ); this.slots.push({ buffer: b, sync: null, pose: new Float64Array(5) }); }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); this.head = 0; this.tail = 0; this.cur = new Float64Array(5); this.latency = 0; this.fresh = 0;
  }
  // Can waves from an earlier part of the way have reached the boat? They spread at 3 m/s at most.
  _meets(x, z, time) {
    const T = this.track, l = 3 * ((this.points + TRACK - 1) % TRACK); if (!this.points || Math.hypot(x - T[l], z - T[l + 1]) > EVERY) { const o = 3 * (this.points++ % TRACK); T[o] = x; T[o + 1] = z; T[o + 2] = time; }
    for (let i = 0, n = Math.min(TRACK, this.points); i < n; i++) { const age = time - T[3 * i + 2]; if (age > 1.5 && age < 60 && Math.hypot(x - T[3 * i], z - T[3 * i + 1]) < 3 + 3 * Math.min(age, 15)) return true; }
    return false;
  }
  // Take the picture and start copying it into a buffer. If the GPU has not finished the earlier ones, skip this one instead of waiting.
  take(x, z, c, s, time) {
    const warm = !this.drawn; if (!warm && (!this.near || time < this.next || this.head - this.tail >= RING - 1)) return; const g = this.gpu, gl = this.gl, { near, ghost } = this.windows, slot = this.slots[this.head % RING], q = slot.pose;
    g.into(this.now.frame, 0, 0, this.now.w, this.now.h); g.bind(0, near.out.tex, true); g.bind(1, this.windows.s.tex);
    this.pass.use().f4('uPose', 0, 0, c, s).f4('uMaps', fract(x / near.size), fract(z / near.size), fract(x / ghost.size), fract(z / ghost.size)).f2('uInv', 1 / near.size, 1 / ghost.size).i4('uAt', ghost.x, ghost.y, ghost.n, 0); g.draw();
    if (warm) { this.drawn = true; return; }                     // drawn once at the start for nothing, so that the driver builds the pass then and not when the boat first meets her own waves
    this.next = Math.max(this.next + this.wait, time - 0.5 * this.wait); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer); gl.readPixels(0, 0, this.now.w, this.now.h, gl.RGBA, gl.FLOAT, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    slot.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); q[0] = x; q[1] = z; q[2] = c; q[3] = s; q[4] = time; this.head++;
  }
  // Once a frame: where the boat is now, and whatever has arrived.
  poll(x, z, c, s, time) {
    const a = this.cur, gl = this.gl, dt = Math.min(0.1, Math.max(0, time - a[4])); this.near = this._meets(x, z, time); this.gain = this.near && this.ready ? Math.min(1, this.gain + 2.5 * dt) : Math.max(0, this.gain - 2.5 * dt); a[0] = x; a[1] = z; a[2] = c; a[3] = s; a[4] = time;
    while (this.tail < this.head) {
      const slot = this.slots[this.tail % RING]; if (gl.getSyncParameter(slot.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return;
      gl.deleteSync(slot.sync); slot.sync = null; this.tail++; gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.raw); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const t = this.before; this.before = this.last; this.last = t; t.pose.set(slot.pose); this.fresh = Math.min(2, this.fresh + 1); this.latency = time - slot.pose[4]; const h = t.h, r = this.raw, w = NX / 2;
      for (let j = 0, i = 0; j < NZ / 2; j++) for (let k = 0; k < w; k++, i += 4) { const o = (2 * j) * NX + 2 * k; h[o] = r[i]; h[o + 1] = r[i + 1]; h[o + NX] = r[i + 2]; h[o + NX + 1] = r[i + 3]; }
      this.ready = true;
    }
  }
  forget() { this.ready = false; this.fresh = 0; this.gain = 0; this.points = 0; this.next = 0; while (this.tail < this.head) { const s = this.slots[this.tail++ % RING]; this.gl.deleteSync(s.sync); s.sync = null; } }
  _at(d, X, Z) {                                                                                                          // X, Z relative to the present pose, in world axes; NaN outside
    const p = d.pose, a = this.cur, x0 = X + a[0] - p[0], z0 = Z + a[1] - p[1], gx = ((x0 * p[2] + z0 * p[3]) / HALF_X + 1) * 0.5 * NX - 0.5, gz = ((z0 * p[2] - x0 * p[3]) / HALF_Z + 1) * 0.5 * NZ - 0.5;
    if (!(gx >= -0.5 && gz >= -0.5 && gx <= NX - 0.5 && gz <= NZ - 0.5)) return NaN;
    const x = Math.min(NX - 1.001, Math.max(0, gx)), z = Math.min(NZ - 1.001, Math.max(0, gz)), i = x | 0, j = z | 0, fx = x - i, fz = z - j, q = j * NX + i, h = d.h;
    return (h[q] * (1 - fx) + h[q + 1] * fx) * (1 - fz) + (h[q + NX] * (1 - fx) + h[q + NX + 1] * fx) * fz;
  }
  // xLocal, zLocal in boat axes of the last update; out.h metres, out.vy m/s upwards at a fixed place in the sea. Zero outside the grid.
  sample(xl, zl, out) {
    const a = this.cur, X = xl * a[2] - zl * a[3], Z = xl * a[3] + zl * a[2], h = this.gain > 0 ? this._at(this.last, X, Z) : NaN; out.h = 0; out.vy = 0; if (h !== h) return out; out.h = h;
    const dt = this.last.pose[4] - this.before.pose[4]; if (this.fresh > 1 && dt > 1e-3 && dt < 0.3) { const b = this._at(this.before, X, Z); if (b === b) out.vy = (h - b) / dt; }
    out.h *= this.gain; out.vy *= this.gain; return out;
  }
  dispose() { this.forget(); for (const s of this.slots) this.gl.deleteBuffer(s.buffer); }
}
