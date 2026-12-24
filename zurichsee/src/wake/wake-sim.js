// Copy of paloma-game/src/wake/wake-sim.js for the lake. New: opts.lake = {glsl, uniforms} with lakeAt(); the wake ends at the shore.
//
// The water the boat moves: windows of an exact linear free-surface solver, foam, and a probe for the physics.
//
// One step takes two frames: in the first the boat presses on the water, the waves go into Fourier space and the foam is renewed;
// in the second the waves are turned by the time that has passed and come back. The water shader carries the last finished picture
// along with the boat in between (wakeNow in glsl.js). At low frame rates both halves are done in one frame.
import * as THREE from 'three';
import { Pass, target } from '../../../src/gpu/pass.js';
import { Gpu, fract } from '../../../src/wake/gpu.js';
import { Windows, POSES } from './window.js';
import { SourceMaps } from '../../../src/wake/source.js';
import { FoamSim } from '../../../src/wake/foam.js';
import { eddyTexture, laceTexture } from '../../../src/wake/noise.js';
import { Probe } from '../../../src/wake/probe.js';
import { LACE_COS, LACE_SIN, LACE_TILE, LACE_TILE_2, NEAR_MIPS } from '../../../src/wake/glsl.js';

// Window sizes in m and the radices whose product is the number of grid points; cross = wavelengths (m) between which the waves change over
// from the far to the near window; foam: size, grid points, mip levels.
export const QUALITY = {
  low: { near: { size: 72, radices: [16, 16] }, far: null, ghost: { size: 16, radices: [8, 8] }, foam: [176, 512, 5], cross: [10, 5.5], aniso: 1, lace: 512, half: [true, true], probe: 10 },
  medium: { near: { size: 80, radices: [8, 8, 8], levels: 5 }, far: { size: 288, radices: [4, 8, 8], levels: 4 }, ghost: { size: 16, radices: [4, 4, 4] }, foam: [224, 1024, 6], cross: [10, 5.5], aniso: 2, lace: 1024, half: [true, true], probe: 15 },
  high: { near: { size: 96, radices: [16, 8, 8], levels: 6 }, far: { size: 384, radices: [8, 8, 8], levels: 5 }, ghost: { size: 16, radices: [4, 4, 4] }, foam: [256, 1024, 6], cross: [8, 4], aniso: 4, lace: 1024, half: [true, true], probe: 20 },
};
const LEAN = { near: 0.21, far: 0.2, foam: 0.29 };             // how far the windows may trail behind the boat, share of their size
const SHORE_N = 192;                                             // texels across the picture of the shore on each window
const SLOW = 1 / 42;                                             // s, frames longer than this do a whole step each
const BOIL_1 = 2.9, BOIL_2 = 1.7;                                // tile of the pressure noise, m
const WIND_DRIFT = 0.018;                                        // share of the wind speed at which foam slides over the water
const STRANDS = 5, FLIGHTS = 64;                                // parts of the sheet on each side whose landing is followed
const RHO = 1000, G = 9.81, U = v => ({ value: v }), clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Can the device draw into 32-bit float textures?
function canFloat(gl) {
  if (!gl.getExtension('EXT_color_buffer_float')) { gl.getExtension('EXT_color_buffer_half_float'); return false; }
  const t = gl.createTexture(), f = gl.createFramebuffer(), old = gl.getParameter(gl.FRAMEBUFFER_BINDING), oldT = gl.getParameter(gl.TEXTURE_BINDING_2D);
  gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, 4, 4); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE; gl.bindFramebuffer(gl.FRAMEBUFFER, old); gl.bindTexture(gl.TEXTURE_2D, oldT); gl.deleteFramebuffer(f); gl.deleteTexture(t); return ok;
}

export class WakeSim {
  // whole: do both halves of a step in every frame (tests)
  constructor(renderer, { quality = 'high', halfFloat = false, whole = false, lake = null } = {}) {
    this.renderer = renderer; const Q = this.Q = QUALITY[quality] || QUALITY.high, g = this.gpu = new Gpu(renderer), full = this.full = !halfFloat && canFloat(g.gl); this.whole = whole;
    this.origin = { x: 0, z: 0 }; this.time = 0; this.lean = { x: 0, z: 0 };
    Q.near.levels ??= 1; const w = this.windows = new Windows(g, Q, { full, half: Q.half, cross: Q.cross, anisotropy: Q.aniso, shore: !!lake }); this.near = w.near; this.far = w.far; this.ghost = w.ghost;
    this.maps = new SourceMaps(g, w.split ? Q.cross : null); this.eddy = eddyTexture(); this.lace = laceTexture(renderer, this.eddy, Q.lace, LACE_TILE, Q.aniso); this.foam = new FoamSim(g, ...Q.foam, Q.aniso); this.probe = new Probe(g, w, full, Q.probe);
    if (lake) {
      this.shorePass = new Pass(`${lake.glsl}\nuniform vec4 uAt; uniform float uSize; out vec4 o; void main() { vec2 q = vUv - uAt.xy; q -= floor(q + 0.5); o = vec4(lakeAt(uAt.zw + q * uSize).y); }`, { ...lake.uniforms, uAt: U(new THREE.Vector4()), uSize: U(1) });
      for (const n of w.list) { n.shore = target(SHORE_N, SHORE_N, { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }); renderer.initRenderTarget(n.shore); n.shoreTex = renderer.properties.get(n.shore.texture).__webglTexture; }
    }
    renderer.initTexture(this.eddy); this.noise = renderer.properties.get(this.eddy).__webglTexture; renderer.resetState();
    const map = (size, n) => U(new THREE.Vector4(0, 0, 1 / size, 1 / n));
    this.uniforms = { uWakeNear: U(this.near.out.texture), uWakeFoam: U(this.foam.out.texture), uWakeLace: U(this.lace.texture), uWakeNearMap: map(this.near.size, this.near.n), uWakeFoamMap: map(this.foam.size, this.foam.n),
      uWakeCenters: U(new THREE.Vector4()), uWakeFoamCenter: U(new THREE.Vector2()), uWakeLaceOff: U(new THREE.Vector4()), uWakeLag: U(new THREE.Vector4()), uWakeBoat: U(new THREE.Vector2()) };
    if (this.far) { this.uniforms.uWakeFar = U(this.far.out.texture); this.uniforms.uWakeFarMap = map(this.far.size, this.far.n); }
    // where the boat was in the last frames, newest last; the state of the water stands at time `at`, its pressure is paid for until `paid`
    this.way = Array.from({ length: 5 }, () => ({ t: 0, x: 0, z: 0, h: 0 })); this.at = 0; this.paid = 0; this.half = false; this.foamAt = 0; this.shown = { x: 0, z: 0, h: 0 }; this.foamFrom = { x: 0, z: 0 };
    // working memory, so that no frame makes garbage
    this._p = { x: 0, z: 0, h: 0 }; this._extra = { foam: new Float32Array(4), churn: new Float32Array(4), churnOff: new Float32Array(4) }; this._extra.churn[0] = 1 / BOIL_1; this._extra.churn[1] = 1 / BOIL_2; this._boat = new Float32Array(4); this._wind = new Float32Array(2); this._c = { x: 0, z: 0 };
    this._count = [0, 0]; this._edge = [0, 1].map(() => ({ from: 0, to: 0, wet: 0, x: 0, n: 0 }));
    this._strands = Array.from({ length: 2 * STRANDS }, (_, i) => ({ side: i < STRANDS ? -1 : 1, q: 0, x: 0, z: 0, vx: 0, vz: 0, t: 0, mem: new Float64Array(4 * FLIGHTS), head: 0, tail: 0, at: -1, lx: 0, lz: 0 }));       // memory: time, place, amount of each landing
    this.foamCenter = { x: 0, z: 0 }; this.reset();
  }

  reset() { this.gpu.begin(); this._clear(); this.gpu.end(); this.fresh = true; }
  _clear() { this.windows.clear(); this.foam.clear(); this.probe.forget(); for (const s of this._strands) s.tail = s.head; this.lean.x = this.lean.z = 0; this.half = false; this.at = this.paid = this.foamAt = this.time; this._place(); }

  setOrigin(x, z) { this.origin.x = x; this.origin.z = z; this._place(); }
  // Everything the water shader needs to find its place, from doubles.
  _place() {
    const u = this.uniforms, o = this.origin, n = this.near.center, f = this.far?.center ?? n, c = this.foamCenter, w = this.way[this.way.length - 1], s = this.shown, off = (v, k) => { v.x = fract(o.x / k); v.y = fract(o.z / k); };
    off(u.uWakeNearMap.value, this.near.size); if (this.far) off(u.uWakeFarMap.value, this.far.size); off(u.uWakeFoamMap.value, this.foam.size);
    u.uWakeCenters.value.set(n.x - o.x, n.z - o.z, f.x - o.x, f.z - o.z); u.uWakeFoamCenter.value.set(c.x - o.x, c.z - o.z);
    u.uWakeLaceOff.value.set(fract(o.x / LACE_TILE), fract(o.z / LACE_TILE), fract((LACE_COS * o.x - LACE_SIN * o.z) / LACE_TILE_2), fract((LACE_SIN * o.x + LACE_COS * o.z) / LACE_TILE_2));
    u.uWakeLag.value.set(w.x - s.x, w.z - s.z, w.h - s.h - 2 * Math.PI * Math.round((w.h - s.h) / (2 * Math.PI)), 0); u.uWakeBoat.value.set(w.x - o.x, w.z - o.z);
  }
  _wayAt(t, out) {                                              // pose of the boat at a time in the last frames
    const W = this.way; let i = W.length - 1; while (i > 1 && W[i - 1].t > t) i--; const a = W[i - 1], b = W[i], f = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 1; let dh = b.h - a.h; dh -= 2 * Math.PI * Math.round(dh / (2 * Math.PI));
    out.x = a.x + (b.x - a.x) * f; out.z = a.z + (b.z - a.z) * f; out.h = a.h + dh * f; return out;
  }

  update(dt, boat, wind, landings) {
    const st = boat.state, W = this.way, x = st.pos[0], z = st.pos[2], h = st.heading; if (!(dt > 0)) return; dt = Math.min(dt, 0.1);
    const g = this.gpu, last = W[W.length - 1], jump = !this.fresh && Math.hypot(x - last.x, z - last.z) > 30 * dt + 6; this.time += dt; const now = this.time; if (this.shorePass && !this.half) this._shores(); g.begin();
    if (this.fresh || jump) { if (jump) this._clear(); W.forEach((w, i) => { w.t = now - dt * (W.length - 1 - i); w.x = x; w.z = z; w.h = h; }); this.at = now - dt; this.paid = now - 1.5 * dt; this.foamAt = now - dt; this.foamFrom.x = x; this.foamFrom.z = z; this.shown.x = x; this.shown.z = z; this.shown.h = h; this.fresh = false; }
    else { const w = W.shift(); w.t = now; w.x = x; w.z = z; w.h = h; W.push(w); }
    const p = W[W.length - 2], vx = (x - p.x) / dt, vz = (z - p.z) / dt, speed = Math.hypot(vx, vz), ch = Math.cos(h), sh = Math.sin(h);
    // The windows trail behind a fast boat, where the wake is. The lean changes slowly, so their edges stay quiet.
    const k = 1 - Math.exp(-dt / 1.6), lean = Math.min(1, speed / 6) / Math.max(speed, 1e-3), L = this.lean; L.x += (vx * lean - L.x) * k; L.z += (vz * lean - L.z) * k;
    this.probe.poll(x, z, ch, sh, now); if (landings) this.foam.land(landings);

    const whole = this.whole || dt > SLOW;
    if (!this.half) this._first(boat, wind, vx, vz, speed, whole);
    if (this.half && (whole || !this._began)) this._second(x, z, h, ch, sh);
    this._began = false; this._place(); g.end();
  }
  // Distance to the shore on every window. It lies where the window was a step ago; the few decimetres only matter at its rim.
  _shores() { const u = this.shorePass.uniforms, o = this.origin; for (const n of this.windows.list) { u.uAt.value.set(fract(n.center.x / n.size), fract(n.center.z / n.size), n.center.x - o.x, n.center.z - o.z); u.uSize.value = n.size; this.shorePass.render(this.renderer, n.shore); } }
  _first(boat, wind, vx, vz, speed, whole) {
    const now = this.time, w = this.windows, st = boat.state, x = st.pos[0], z = st.pos[2], P = this._p;
    // The drift that follows runs from `at` onwards, so the push stands for the time around it: as long before it as after it.
    // Then the hollow sits under the hull at any speed instead of trailing by U dt / 2.
    const from = this.paid, to = whole ? 0.5 * (this.at + now) : now, kick = to - from; this.paid = to;
    for (const n of w.list) { const s = n.kind === 'ghost' ? 0 : n.size * LEAN[n.kind]; n.center.x = x - this.lean.x * s; n.center.z = z - this.lean.z * s; }
    for (let i = 0; i < POSES; i++) { this._wayAt(from + (i + 0.5) / POSES * kick, P); const c = Math.cos(P.h), s = Math.sin(P.h); for (const n of w.list) { n.poses[4 * i] = P.x - n.center.x; n.poses[4 * i + 1] = P.z - n.center.z; n.poses[4 * i + 2] = c; n.poses[4 * i + 3] = s; } }
    this.maps.update(boat.pressure);
    this._foam(boat, wind, vx, vz, speed, whole);
    const e = this._extra, c = this.near.center, f = this.foam.size, T = now; e.foam[0] = fract(c.x / f); e.foam[1] = fract(c.z / f); e.foam[2] = 1 / f; e.churn[2] = 0.42 * clamp((st.thrust || 0) / 1800, 0, 1.3) + 0.2 * clamp(speed / 8, 0, 1);
    e.churnOff[0] = fract(c.x / BOIL_1 + 0.17 * T); e.churnOff[1] = fract(c.z / BOIL_1 + 0.12 * T); e.churnOff[2] = fract(c.z / BOIL_2 - 0.27 * T); e.churnOff[3] = fract(c.x / BOIL_2 + 0.21 * T);
    w.kick(kick, kick, speed, this.maps, this.foam.out, this.noise, e); this.half = true; this._began = true;
  }
  _second(x, z, h, ch, sh) {
    this.windows.drift(this.time - this.at); this.at = this.time; this.half = false; const s = this.shown; s.x = x; s.z = z; s.h = h; this.probe.take(x, z, ch, sh, this.time);
  }

  _foam(boat, wind, vx, vz, speed, whole) {
    const f = this.foam, c = this.foamCenter, st = boat.state, x = st.pos[0], z = st.pos[2], dt = this.time - this.foamAt, s = f.size * LEAN.foam, b = this._boat, w = this._wind; this.foamAt = this.time; c.x = x - this.lean.x * s; c.z = z - this.lean.z * s;
    b[0] = x - c.x; b[1] = z - c.z; b[2] = Math.cos(st.heading); b[3] = Math.sin(st.heading); if (wind) { w[0] = WIND_DRIFT * wind.speed * Math.sin(wind.dir); w[1] = -WIND_DRIFT * wind.speed * Math.cos(wind.dir); }
    f.begin(); if (!st.airborne) this._sources(f, dt, boat, c, x - this.foamFrom.x, z - this.foamFrom.z, speed); this.foamFrom.x = x; this.foamFrom.z = z;
    f.step(dt, this.time, c.x, c.z, this.near, this.noise, b, w); this.uniforms.uWakeFoam.value = f.out.texture;
  }
  _sources(f, dt, boat, c, sx, sz, speed) {
    const st = boat.state, sh = Math.sin(st.heading), ch = Math.cos(st.heading), bx = st.pos[0], bz = st.pos[2], ax = -sh, az = ch;               // a: aft
    const now = this.time, count = this._count; count[0] = count[1] = 0; let stern = 0, prop = null; for (const e of this._edge) { e.from = 1e9; e.to = -1e9; e.wet = 0; e.x = 0; e.n = 0; }
    for (const s of this._strands) { s.q = 0; s.x = s.z = s.vx = s.vz = s.t = 0; }
    for (const e of boat.emitters) {
      if (e.kind === 'prop') { if (e.x || e.z) prop = e; continue; } const lx = (e.x - bx) * ch + (e.z - bz) * sh, lz = (e.z - bz) * ch - (e.x - bx) * sh; if (e.kind === 'transom') { stern = lz; continue; }           // in boat axes
      const k = e.side > 0 ? 1 : 0, i = count[k]++, wet = e.wet ?? (e.active ? 1 : 0), side = this._edge[k];
      if (wet > 0.05) { side.from = Math.min(side.from, lz - 0.5 * e.len); side.to = Math.max(side.to, lz + 0.5 * e.len); side.wet = Math.max(side.wet, wet); side.x += Math.abs(lx); side.n++; }
      if (!e.active || e.speed < 1.5) continue;
      // A sheet flies some metres before it falls back. Three neighbouring jets make one strand of it.
      const vy = Math.max(0, e.speed * e.dy), t = (vy + Math.sqrt(vy * vy + 1)) / G, s = this._strands[k * STRANDS + Math.min(STRANDS - 1, i / 3 | 0)], q = e.flow * e.len;
      s.q += q; s.x += q * e.x; s.z += q * e.z; s.vx += q * e.speed * e.dx; s.vz += q * e.speed * e.dz; s.t += q * t;
    }
    // Foam lies where the sheet comes down, not where it takes off: each strand is remembered until it lands.
    const ground = Math.max(3, speed);
    for (const s of this._strands) {
      if (s.q > 2e-4) { const o = 4 * (s.head++ % FLIGHTS), t = s.t / s.q, d = (1 - Math.exp(-0.9 * t)) / 0.9; s.mem[o] = now + t; s.mem[o + 1] = (s.x + s.vx * d) / s.q; s.mem[o + 2] = (s.z + s.vz * d) / s.q; s.mem[o + 3] = s.q; if (s.head - s.tail > FLIGHTS) s.tail = s.head - FLIGHTS; }
      let o = -1; while (s.tail < s.head && s.mem[4 * (s.tail % FLIGHTS)] <= now) o = 4 * (s.tail++ % FLIGHTS); if (o < 0) continue;
      const x = s.mem[o + 1], z = s.mem[o + 2], known = now - s.at < 0.2, wx = known ? x - s.lx : 0, wz = known ? z - s.lz : 0; s.at = now; s.lx = x; s.lz = z; const far = Math.abs((x - bx) * ch + (z - bz) * sh) - 0.8, w = clamp(0.16 + 0.22 * far, 0.2, 0.8), wet = 1 - Math.exp(-s.mem[o + 3] / ground / (2 * w) / 1.6e-3); if (wet < 0.03) continue;
      f.add(x - c.x, z - c.z, s.side * ch, s.side * sh, 0.3, 0, w, 0.3, 0.95 * wet, 0.45 * wet, 0.4 * wet, 0.5, wx, wz, 1, 9, dt);
    }
    // White water along the chine where it cuts the surface.
    for (let i = 0; i < 2; i++) { const e = this._edge[i]; if (!e.n) continue; const s = i ? 1 : -1, x = s * (e.x / e.n + 0.05), z = 0.5 * (e.from + e.to), on = e.wet * clamp((speed - 1) / 4, 0, 1); if (on > 0.02)
      f.add(bx + x * ch - z * sh - c.x, bz + x * sh + z * ch - c.z, s * ch, s * sh, 0.5 * (e.to - e.from), 0.08, 0.17, 0.25, 0.9 * on, 0.4 * on, 0.5 * on, 0.3, sx, sz, 0.6, 10, dt); }
    if (!stern) stern = 2.35;
    // Behind the transom the flow separates: eddies at low speed, a dry hollow whose sides fall together at high speed.
    const sep = clamp((speed - 0.8) / 3.5, 0, 1); if (sep > 0) f.add(bx - (stern + 0.3) * sh - c.x, bz + (stern + 0.3) * ch - c.z, ax, az, 0.72, 0, 0.42, 0.2, 0.62 * sep, 0.6 * sep, 0.65 * sep, 0, sx, sz, 0.9, 5, dt);
    // Stream of the propeller. Its momentum in still water: thrust = density * area * (U + u) * u, area about 0.7 m^2 where it reaches the surface.
    const T = Math.abs(st.thrust || 0), power = clamp(T / 700 + (st.ventilation || 0) * clamp(Math.abs(st.propRpm || 0) / 2500, 0, 0.5), 0, 1); if (!prop || power < 0.03) return;
    const q = 4 * T / (RHO * 0.7), cur = 0.5 * (Math.sqrt(speed * speed + q) - speed), back = st.thrust < 0 ? -1 : 1, da = st.driveAngle || 0, dx = back * (ax * Math.cos(da) + ch * Math.sin(da)), dz = back * (az * Math.cos(da) + sh * Math.sin(da));
    const reach = 0.45 + 0.09 * speed, px = prop.x - c.x, pz = prop.z - c.z;                         // it comes up further back when the boat is fast
    f.add(px + dx * reach, pz + dz * reach, dx, dz, 0.34, 0, 0.3 + 0.75 * reach, 0.24, 1.4 * power, power, power, cur, sx, sz, 0, 14, dt);
    f.add(px + dx * (reach * 2 + 0.6), pz + dz * (reach * 2 + 0.6), dx, dz, 0.62, 0, 0.7 + 0.7 * reach, 0.5, 0.95 * power, 0.9 * power, 0.75 * power, cur * 0.6, sx, sz, 0.6, 8, dt);
  }
  dispose() { this.shorePass?.dispose(); for (const n of this.windows.list) n.shore?.dispose(); for (const o of [this.windows, this.foam, this.probe, this.gpu, this.eddy, this.lace]) o.dispose(); }
}
