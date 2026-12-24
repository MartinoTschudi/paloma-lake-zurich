// Spray: what the hull and the propeller throw into the air, from leaving the water to falling back.
// The CPU decides only how each piece is born; the vertex shader solves its flight, so tens of thousands of pieces cost one small buffer write.
import * as THREE from 'three';
import { PARTICLE_VS, PARTICLE_FS } from './shaders.js';
import { makeTextures } from './textures.js';
import { makePhase, PHASE_BINS } from './optics.js';
import { Sheet } from './sheet.js';
import { dragRate, landingTime, driftAfter, heightAfter, normals, noise2, Random, G } from './drops.js';

const DROP = 0, TORN = 1, MIST = 2, LOOSE = 3, STRIDE = 12;   // LOOSE shares the memory of TORN: a group of drops without a skin between them
const SIZES = { low: [2000, 140, 30], medium: [7600, 420, 80], high: [18000, 800, 140] };  // drops, torn pieces, mist
const PIECE = { low: 1.7, medium: 1.4, high: 1.2 }, SHARE = { low: 1.9, medium: 1.3, high: 1 };   // fewer pieces have to be larger, fewer drops brighter
const LIFE = [1.0, 0.95, 3.4];     // s, how long a slot is needed: the ring must not catch up with pieces still in the air
const REBASE = 600;                // s after which the clock is set back, so 32-bit times keep better than 0.1 ms
const MAX_LANDINGS = 64, WAITING = 1024;
const WIND_AT_SPRAY = 0.65;        // share of the 10 m wind that blows half a metre above the sea
const WEIGHT = 1000 * G;           // N, boat with crew, to judge a slam

export class Spray {
  constructor(renderer, { quality = 'high', seed = 7 } = {}) {
    this.renderer = renderer; this.quality = quality; this.random = new Random(seed); this.object = new THREE.Group(); this.object.name = 'spray';
    this.settings = { amount: 1, shutter: 1 / 120, brightness: 1 };
    this.origin = { x: 0, z: 0 }; this.now = 0; this.nr = 0;
    this.piece = PIECE[quality]; this.share = SHARE[quality]; const [a, b, c] = SIZES[quality], total = a + b + c;
    // mist first, crisp drops last: with no sorting this is the order that looks right
    this.rings = []; this.rings[MIST] = { base: 0, cap: c }; this.rings[TORN] = { base: c, cap: b }; this.rings[DROP] = { base: c + b, cap: a };
    for (const r of this.rings) Object.assign(r, { head: 0, from: 0, fresh: 0, waiting: 0, until: -1, ranges: [{ start: 0, count: 0 }, { start: 0, count: 0 }] });
    this.data = new Float32Array(total * STRIDE); this.kill();
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, STRIDE); this.buffer.setUsage(THREE.DynamicDrawUsage);
    const g = this.geometry = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aBirth', new THREE.InterleavedBufferAttribute(this.buffer, 4, 0)); g.setAttribute('aVel', new THREE.InterleavedBufferAttribute(this.buffer, 4, 4)); g.setAttribute('aMisc', new THREE.InterleavedBufferAttribute(this.buffer, 4, 8)); g.instanceCount = total; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);

    this.textures = makeTextures(renderer, quality); const ph = makePhase(), half = new Uint16Array(ph.length); for (let i = 0; i < ph.length; i++) half[i] = THREE.DataUtils.toHalfFloat(ph[i]);
    this.phase = new THREE.DataTexture(half, PHASE_BINS, 1, THREE.RGBAFormat, THREE.HalfFloatType, undefined, undefined, undefined, THREE.LinearFilter, THREE.LinearFilter); this.phase.needsUpdate = true;
    this.noDepth = new THREE.DataTexture(new Float32Array([1]), 1, 1, THREE.RedFormat, THREE.FloatType); this.noDepth.needsUpdate = true;
    this.noHull = new THREE.DataTexture(new Float32Array([0]), 1, 1, THREE.RedFormat, THREE.FloatType); this.noHull.needsUpdate = true;
    const U = v => ({ value: v }), V = () => new THREE.Vector3();
    // shared by reference between both programs
    this.shared = { uTime: U(0), uWind: U(V()), uSunDir: U(new THREE.Vector3(0, 1, 0)), uSunE: U(new THREE.Vector3(18, 17, 15)), uSkyE: U(new THREE.Vector3(2, 3, 4.5)), uBoatPos: U(V()), uBoatVel: U(V()), uToBoat: U(new THREE.Matrix3()), uRes: U(new THREE.Vector2(1, 1)), uPhase: U(this.phase),
      uDepth: U(this.noDepth), uDepthK: U(new THREE.Vector4()), uDepthRes: U(new THREE.Vector2(1, 1)), uHasDepth: U(0), uHullMap: U(this.noHull), uHullBox: U(new THREE.Vector4(-1, 1, 0, 1)), uViewTail: U(new THREE.Matrix4()), uShutter: U(0) };
    this.sheet = new Sheet(quality, { ...this.shared, uSheet: U(this.textures.sheet.texture) });
    this.material = new THREE.RawShaderMaterial({ name: 'spray', glslVersion: THREE.GLSL3, vertexShader: PARTICLE_VS, fragmentShader: PARTICLE_FS, uniforms: { ...this.shared, uAtlas: U(this.textures.atlas.texture), uSheet: U(this.textures.sheet.texture) }, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: true });
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.sheet.mesh.renderOrder = 20; this.mesh.renderOrder = 21; this.object.add(this.sheet.mesh, this.mesh);
    // three.js uploads just before this call, so it is the only safe sign that waiting data has reached the GPU (tests run many steps without drawing)
    this.mesh.onBeforeRender = (r, s, camera) => { this.sent = true; this.view(r, camera); }; this.sheet.mesh.onBeforeRender = (r, s, camera) => { this.sheet.sent = true; this.view(r, camera); };
    this.last = { view: new THREE.Matrix4(), dt: 1 / 60, camera: null, frame: -1, valid: false }; this.frame = 0; this.tail = new THREE.Matrix4(); this.shiftM = new THREE.Matrix4(); this.quat = new THREE.Quaternion(); this.inverse = new THREE.Quaternion(); this.m4 = new THREE.Matrix4(); this.size = new THREE.Vector2(); this.axis = V();

    this.landings = { count: 0, data: new Float32Array(MAX_LANDINGS * 4) };   // world x, world z, radius m, strength 0..1
    this.wait = { n: 0, t: new Float64Array(WAITING), x: new Float64Array(WAITING), z: new Float64Array(WAITING), r: new Float32Array(WAITING), s: new Float32Array(WAITING) };
    this.out = {}; this.stats = { births: 0, flow: 0 };
  }
  kill() { this.data.fill(0); for (let i = 3; i < this.data.length; i += STRIDE) this.data[i] = -1e6; this.all = true; }

  // ---- view -------------------------------------------------------------------------------------------------------------------------------
  setLighting(sky) {
    const s = this.shared, b = this.settings.brightness; s.uSunDir.value.copy(sky.sunDir);
    s.uSunE.value.set(sky.sunColor.r, sky.sunColor.g, sky.sunColor.b).multiplyScalar(b); s.uSkyE.value.set(sky.skyIrradiance.r, sky.skyIrradiance.g, sky.skyIrradiance.b).multiplyScalar(b);
  }
  // map: half width of the outside of the boat over station and height (metres), box: the ends of both axes. Without it spray may cross the boat.
  setHull(map, box) { this.shared.uHullMap.value = map; this.shared.uHullBox.value.copy(box); }
  // resolution: size in pixels of the picture the spray is drawn into (the depth texture itself may be smaller)
  setDepth(texture, resolution, camera) { const s = this.shared; s.uDepth.value = texture || this.noDepth; this.depthOn = !!texture; if (resolution) s.uDepthRes.value.set(resolution.x ?? resolution[0], resolution.y ?? resolution[1]); this.depthCamera = camera || null; }
  view(renderer, camera) {
    const s = this.shared, t = renderer.getRenderTarget(), L = this.last; if (t) s.uRes.value.set(t.width, t.height); else renderer.getDrawingBufferSize(s.uRes.value);
    s.uHasDepth.value = this.depthOn && (!this.depthCamera || this.depthCamera === camera) ? 1 : 0;
    const p = camera.projectionMatrix.elements; s.uDepthK.value.set(p[14], p[10], camera.reversedDepth ? 1 : 2, camera.reversedDepth ? 0 : -1);
    // Where the camera was one shutter time ago, from its last two frames: the streaks then show motion against the picture, also when the camera flies along or pans.
    const k = this.settings.shutter; s.uShutter.value = k;
    if (L.frame !== this.frame || L.camera !== camera) {
      const now = camera.matrixWorldInverse, e = this.tail.elements, a = now.elements, b = L.view.elements, f = L.valid && L.camera === camera && L.frame === this.frame - 1 ? Math.min(1, k / L.dt) : 0;
      let jump = 0; for (let i = 0; i < 16; i++) { const d = f * (b[i] - a[i]); e[i] = a[i] + d; if (i < 12) jump = Math.max(jump, Math.abs(d)); }
      if (jump > 0.3) this.tail.copy(now);           // the view was switched: no smear across the cut
      L.view.copy(now); L.camera = camera; L.frame = this.frame; L.valid = true;
    }
    s.uViewTail.value.copy(this.tail);
    this.material.uniformsNeedUpdate = this.sheet.material.uniformsNeedUpdate = true;
  }

  // ---- moving the reference points ---------------------------------------------------------------------------------------------------------
  setOrigin(x, z) { const dx = this.origin.x - x, dz = this.origin.z - z; this.origin.x = x; this.origin.z = z; if (dx || dz) this.shift(0, dx, dz); }
  // Rare (every few minutes or some hundred metres), so plainly rewriting the memory beats carrying an epoch in every vertex.
  shift(dTime, dx, dz) {
    for (let i = 0, d = this.data; i < d.length; i += STRIDE) { if (this.now - d[i + 3] > 8) { d[i + 3] = -1e6; continue; } d[i] += dx; d[i + 2] += dz; d[i + 3] -= dTime; } this.all = true; this.buffer.updateRanges.length = 0; this.buffer.needsUpdate = true;
    const c = this.col; if (c) for (let i = 0; i < c.x.length; i++) { c.x[i] += dx; c.z[i] += dz; c.x0[i] += dx; c.z0[i] += dz; }
    for (let i = 0, w = this.wait; i < w.n; i++) w.t[i] -= dTime; for (const r of this.rings) r.until -= dTime; this.now -= dTime; this.sheet.shift(dTime, dx, dz);
    this.last.view.multiply(this.shiftM.makeTranslation(-dx, 0, -dz));
  }

  // ---- births ------------------------------------------------------------------------------------------------------------------------------
  bind(emitters) {
    const n = emitters.length, c = this.col = {}; for (const k of ['x', 'y', 'z', 'x0', 'y0', 'z0', 'vx', 'vy', 'vz', 'flow', 'water', 'along', 'salt', 'px', 'py', 'pz']) c[k] = new Float64Array(n); c.known = new Uint8Array(n); c.was = new Uint8Array(n); c.plane = new Float64Array(n * 3); c.lx = new Float64Array(n); c.lz = new Float64Array(n);
    this.bound = emitters; this.count = n; const chain = side => ['bow', 'chine'].flatMap(k => emitters.map((e, i) => i).filter(i => emitters[i].kind === k && (emitters[i].side < 0 ? -1 : 1) === side));
    this.chains = [chain(-1), chain(1)].filter(l => l.length); emitters.forEach((e, i) => { c.salt[i] = e.side < 0 ? 40.5 : 3.25; }); this.sheet.bind(this.chains);
  }
  birth(kind, x, y, z, vx, vy, vz, size, strength, water, born) {
    const r = this.rings[kind === LOOSE ? TORN : kind], d = this.data; let o = (r.base + r.head) * STRIDE; r.head = r.head + 1 === r.cap ? 0 : r.head + 1; r.fresh++;
    const w = this.shared.uWind.value, k = kind === MIST ? 3.2 : dragRate(kind === DROP ? size : 1.5e-3, Math.sqrt((vx - w.x) ** 2 + vy * vy + (vz - w.z) ** 2)) * (kind === DROP ? 0.85 : 0.7);
    d[o++] = x; d[o++] = y; d[o++] = z; d[o++] = born; d[o++] = vx; d[o++] = vy; d[o++] = vz; d[o++] = k; d[o++] = size; d[o++] = kind + 0.002 + 0.996 * this.random.next(); d[o++] = strength; d[o] = water; return k;
  }
  gauss() { this.nr = (this.nr + 1) & 4095; if (!(this.nr & 15)) this.nr = (this.nr + (this.random.next() * 4096 | 0)) & 4095; return normals[this.nr]; }
  round(n) { const i = Math.floor(n); return i + (this.random.next() < n - i ? 1 : 0); }
  land(t, x, z, r, s) { const w = this.wait; if (w.n >= WAITING) return; const i = w.n++; w.t[i] = t; w.x[i] = x; w.z[i] = z; w.r[i] = r; w.s[i] = s; }

  update(dt, time, boat, water, wind) {
    dt = Math.min(0.1, Math.max(0, dt)); this.frame++; this.last.dt = Math.max(dt, 1e-3); if (this.now > REBASE) this.shift(Math.floor(this.now), 0, 0);
    this.now += dt; const now = this.now, u = this.shared, st = boat.state, o = this.origin; u.uTime.value = now;
    const ws = (wind?.speed || 0) * WIND_AT_SPRAY; u.uWind.value.set(ws * Math.sin(wind?.dir || 0), 0, -ws * Math.cos(wind?.dir || 0));
    u.uBoatPos.value.set(st.pos[0] - o.x, st.pos[1], st.pos[2] - o.z); u.uBoatVel.value.set(st.vel[0], st.vel[1], st.vel[2]); this.quat.set(st.quat[0], st.quat[1], st.quat[2], st.quat[3]); u.uToBoat.value.setFromMatrix4(this.m4.makeRotationFromQuaternion(this.quat)).transpose();
    if (this.bound !== boat.emitters || this.count !== boat.emitters.length) this.bind(boat.emitters);
    for (const r of this.rings) { if (this.sent) { r.from = r.head; r.waiting = 0; } r.fresh = 0; } if (this.sent) this.whole = false; this.sent = false;
    if (dt > 0) { this.columns(boat, water); this.emit(dt, boat); this.crown(dt, boat, water); }
    this.upload(); this.settle();
  }
  // State of every emitter in render space. Emitters that are dry keep their place on the hull, so that a sheet that starts or ends does not leap.
  columns(boat, water) {
    const c = this.col, list = boat.emitters, st = boat.state, q = this.quat, a = this.axis, px = st.pos[0] - this.origin.x, py = st.pos[1], pz = st.pos[2] - this.origin.z, w = this.shared.uWind.value; let speed = 0, weight = 0; this.inverse.copy(q).invert();
    for (let i = 0; i < list.length; i++) {
      const e = list[i], on = e.active !== false && e.flow > 0 && e.speed > 0.2; c.x0[i] = c.x[i]; c.y0[i] = c.y[i]; c.z0[i] = c.z[i]; c.flow[i] = 0;
      if (on) {
        c.x[i] = e.x - this.origin.x; c.y[i] = e.y; c.z[i] = e.z - this.origin.z; a.set(c.x[i] - px, c.y[i] - py, c.z[i] - pz).applyQuaternion(this.inverse); c.px[i] = a.x; c.py[i] = a.y; c.pz[i] = a.z; c.along[i] = a.z;
        c.vx[i] = e.dx * e.speed; c.vy[i] = e.dy * e.speed; c.vz[i] = e.dz * e.speed; c.flow[i] = e.flow * this.settings.amount;
        // Water height where the jet comes down, as a sloping plane: one look at the sea serves every piece this emitter throws in this frame.
        const y0 = c.water[i] || 0, t = Math.max(0.05, landingTime(c.vy[i], 1.6, c.y[i] - y0)), lx = c.x[i] + driftAfter(c.vx[i], w.x, 1.6, t), lz = c.z[i] + driftAfter(c.vz[i], w.z, 1.6, t), s = this.out;
        s.h = s.sx = s.sz = 0; water?.sample(lx + this.origin.x, lz + this.origin.z, s); c.water[i] = s.h || 0; c.plane[i * 3] = s.sx || 0; c.plane[i * 3 + 1] = s.sz || 0; c.lx[i] = lx; c.lz[i] = lz;
        const f = e.flow; speed += f * Math.hypot(c.vx[i] - st.vel[0], c.vz[i] - st.vel[2]); weight += f;
      } else if (c.known[i]) { a.set(c.px[i], c.py[i], c.pz[i]).applyQuaternion(q); c.x[i] = px + a.x; c.y[i] = py + a.y; c.z[i] = pz + a.z; }
      if (!c.was[i] || !c.known[i]) { if (on || c.known[i]) { if (!c.known[i]) { c.x0[i] = c.x[i]; c.y0[i] = c.y[i]; c.z0[i] = c.z[i]; } if (on) c.known[i] = 1; } }
      c.was[i] = on ? 1 : 0;
    }
    // Emitters never wet yet, and velocities of dry ones, are taken from the nearest wet neighbour in the chain
    for (const chain of this.chains) for (let j = 0; j < chain.length; j++) { const i = chain[j]; if (c.was[i]) continue; let best = -1; for (let d = 1; d < chain.length && best < 0; d++) { if (c.was[chain[j - d]]) best = chain[j - d]; else if (c.was[chain[j + d]]) best = chain[j + d]; }
      if (best < 0) continue; c.vx[i] = c.vx[best]; c.vy[i] = c.vy[best]; c.vz[i] = c.vz[best]; c.water[i] = c.water[best]; if (!c.known[i]) { c.x[i] = c.x[best]; c.y[i] = c.y[best]; c.z[i] = c.z[best]; c.x0[i] = c.x0[best]; c.y0[i] = c.y0[best]; c.z0[i] = c.z0[best]; c.along[i] = c.along[best]; } }
    this.passing = weight > 0 ? speed / weight : this.passing || 0; this.wet = weight > 0;
  }
  emit(dt, boat) {
    const c = this.col, list = boat.emitters, now = this.now, R = this.rings; let total = 0, most = 0; for (let i = 0; i < list.length; i++) { total += c.flow[i] * (list[i].len || 0.25); most = Math.max(most, c.flow[i]); } this.stats.flow = total;
    const moved = this.passing * dt; this.sheet.advance(now, dt, moved, c, this.wet); const passed = this.sheet.passed; if (!(total > 0)) return;
    // Real spray has millions of drops a second. The memory holds what the eye can tell apart; the number rises with the flow and levels off at what fits.
    const rate = (1 - Math.exp(-total / 0.035)) * 0.92 / total, nd = rate * R[DROP].cap / LIFE[DROP], nt = rate * R[TORN].cap / LIFE[TORN], nm = rate * R[MIST].cap / LIFE[MIST];
    for (let i = 0; i < list.length; i++) {
      const f = c.flow[i]; if (!(f > 0)) continue; const e = list[i], len = e.len || 0.25, q = f * len * dt, s = c.along[i], salt = c.salt[i], sp = e.speed, prop = e.kind === 'prop', aft = e.kind === 'transom';
      const g = noise2(s * 1.4 + salt, passed * 0.75) * 0.6 + noise2(s * 3.7, passed * 2.1) * 0.4, burst = Math.exp(1.5 * g - 0.25);
      const vx = c.vx[i], vy = c.vy[i], vz = c.vz[i], tx = -e.oz, tz = e.ox, sx = c.plane[i * 3], sz = c.plane[i * 3 + 1], loose = prop ? 0.2 : aft ? 0.14 : 0.075;
      // Threads: neighbouring drops come from the same torn ligament and fly nearly the same way, so they form fingers, not an even cloud.
      const n = this.round(nd * q * burst); let fx = 0, fy = 0, fz = 0, fs = 0, along = 0, k = 0;
      for (let j = 0; j < n; j++) {
        if (j % 7 === 0) { const h = Math.abs(this.gauss()); fx = this.gauss() * loose * sp; fz = this.gauss() * loose * sp; fy = (0.42 * h * h + 0.35 * this.gauss()) * loose * sp; fs = 0.82 + 0.13 * this.gauss(); along = (this.random.next() - 0.5) * len; }
        const b = this.random.next(), born = now - dt * b, stretch = fs * (0.86 + 0.28 * this.random.next()), a = along + 0.02 * this.gauss(), w = 0.018 * sp;
        const X = c.x[i] + (c.x0[i] - c.x[i]) * b + tx * a, Y = c.y[i] + (c.y0[i] - c.y[i]) * b, Z = c.z[i] + (c.z0[i] - c.z[i]) * b + tz * a;
        const r = Math.min(2.6e-3, 1.0e-3 * Math.exp(0.45 * this.gauss()) * Math.pow(8 / Math.max(4, sp), 0.3)), ux = vx * stretch + fx + w * this.gauss(), uy = vy * stretch + fy + w * this.gauss(), uz = vz * stretch + fz + w * this.gauss();
        this.birth(DROP, X, Y, Z, ux, uy, uz, r, Math.min(1, 0.6 * this.share * Math.exp(0.6 * this.gauss())), c.water[i], born);
      }
      const m = this.round(nt * q * burst), volume = f * len / Math.max(1e-6, nt * f * len); // m³ of water one torn piece stands for
      for (let j = 0; j < m; j++) {
        const b = this.random.next(), born = now - dt * b, h = Math.abs(this.gauss()), st = 0.80 + 0.12 * this.gauss(), a = (this.random.next() - 0.5) * len, w = loose * 0.75 * sp;
        const X = c.x[i] + (c.x0[i] - c.x[i]) * b + tx * a, Y = c.y[i] + (c.y0[i] - c.y[i]) * b, Z = c.z[i] + (c.z0[i] - c.z[i]) * b + tz * a, ux = vx * st + w * this.gauss(), uy = vy * st + w * (0.55 * h * h - 0.1), uz = vz * st + w * this.gauss();
        const thin = prop || aft || h > 1.1 || f < 0.35 * most, size = this.piece * (0.042 + 0.07 * this.random.next() + 0.0025 * sp) * (thin ? 1.5 : 1), str = Math.min(1.6, 0.75 * volume / (1.0e-3 * size * size * 2)) * burst;
        const k = this.birth(thin ? LOOSE : TORN, X, Y, Z, ux, uy, uz, size, str, c.water[i], born);
        if (j % 2 === 0) { const t = landingTime(uy, k, Y - c.water[i]); if (t > 0.03 && t < 3) { const W = this.shared.uWind.value, lx = X + driftAfter(ux, W.x, k, t), lz = Z + driftAfter(uz, W.z, k, t); this.land(born + t, lx + this.origin.x, lz + this.origin.z, size * 1.3, Math.min(1, 0.35 * str + 0.02 * sp)); } }
      }
      const mm = this.round(nm * q * burst * Math.min(1, sp * sp / 60));
      for (let j = 0; j < mm; j++) {
        const b = this.random.next(), born = now - dt * b, st = 0.62 + 0.2 * this.random.next(), a = (this.random.next() - 0.5) * len, w = 0.12 * sp;
        this.birth(MIST, c.x[i] + (c.x0[i] - c.x[i]) * b + tx * a, c.y[i] + (c.y0[i] - c.y[i]) * b + 0.05, c.z[i] + (c.z0[i] - c.z[i]) * b + tz * a, vx * st + w * this.gauss(), vy * st + w * (0.5 + 0.5 * Math.abs(this.gauss())), vz * st + w * this.gauss(), 0.28 + 0.3 * this.random.next(), 0.02 + 0.08 * Math.min(1, sp / 12) * this.random.next(), c.water[i], born);
      }
    }
  }
  // A slam squeezes water out from under the bow: a crown thrown outward and forward, in proportion to the force.
  crown(dt, boat, water) {
    const st = boat.state, hit = Math.min(1.5, ((st.slamForce || 0) / WEIGHT - 0.4) / 2.4); if (hit < 0.02) return;  // small knocks belong to every wave
    const now = this.now, s = this.out, q = this.quat, a = this.axis, speed = Math.hypot(st.vel[0], st.vel[2]), up = 2.2 + 3.2 * Math.sqrt(hit), out = 3.0 + 4.5 * Math.sqrt(hit), n = this.round(dt * hit * this.rings[DROP].cap * 1.6), m = this.round(dt * hit * this.rings[TORN].cap * 0.75), mist = this.round(dt * hit * this.rings[MIST].cap * 0.7);
    const ox = this.origin.x, oz = this.origin.z; s.h = 0; water?.sample(st.pos[0], st.pos[2], s); const level = s.h || 0; let fx = 0, fy = 0, fz = 0, X = 0, Y = 0, Z = 0;
    for (let j = 0; j < n + m + mist; j++) {
      const kind = j < n ? DROP : j < n + m ? TORN : MIST;
      if (kind !== DROP || j % 6 === 0) {
        const side = this.random.next() < 0.5 ? -1 : 1, u = this.random.next(), z = -1.75 + 1.9 * u; // from the forefoot to midships
        a.set(side * (0.30 + 0.52 * Math.sqrt(u)), 0.40 - 0.02 * u, z).applyQuaternion(q); X = st.pos[0] - ox + a.x; Z = st.pos[2] - oz + a.z; Y = Math.max(st.pos[1] + a.y - 0.12, level - 0.05);
        const k = 0.55 + 0.35 * Math.abs(this.gauss()), ahead = (0.42 - 0.35 * u) * speed * (0.7 + 0.3 * this.random.next());
        a.set(side * out * k, up * k * (0.55 + 0.5 * this.random.next()), -0.25 * out * (1 - u)).applyQuaternion(q); fx = a.x + st.vel[0] / Math.max(speed, 0.1) * ahead; fy = Math.max(0.3, a.y); fz = a.z + st.vel[2] / Math.max(speed, 0.1) * ahead;
      }
      const st2 = 0.75 + 0.4 * this.random.next(), w = 0.35, born = now - dt * this.random.next(), ux = fx * st2 + w * this.gauss(), uy = fy * st2 + w * this.gauss(), uz = fz * st2 + w * this.gauss();
      if (kind === DROP) this.birth(DROP, X, Y, Z, ux, uy, uz, 1.5e-3 * Math.exp(0.45 * this.gauss()), 0.8, level, born);
      else if (kind === MIST) this.birth(MIST, X, Y, Z, ux * 0.6, uy * 0.6, uz * 0.6, 0.35 + 0.35 * this.random.next(), 0.16 * Math.min(1, hit), level, born);
      else { const size = 0.19 + 0.22 * this.random.next(), k = this.birth(j % 5 < 2 ? LOOSE : TORN, X, Y, Z, ux, uy, uz, size, 0.75, level, born), t = landingTime(uy, k, Y - level); if (t > 0.03 && t < 3 && j % 3 === 0) { const W = this.shared.uWind.value; this.land(born + t, X + driftAfter(ux, W.x, k, t) + ox, Z + driftAfter(uz, W.z, k, t) + oz, size * 1.6, 0.8); } }
    }
  }
  upload() {
    const list = this.buffer.updateRanges; if (this.all) this.whole = true; this.all = false; let alive = false, dirty = this.whole; list.length = 0; this.stats.births = 0;
    for (let k = 0; k < 3; k++) {
      const r = this.rings[k]; r.waiting += r.fresh; this.stats.births += r.fresh; if (r.fresh) r.until = this.now + (k === MIST ? 4.3 : k === TORN ? 1.2 : 3.0); if (r.until > this.now) alive = true; if (!r.waiting) continue; dirty = true;
      const n = Math.min(r.waiting, r.cap), from = r.waiting > r.cap ? 0 : r.from, first = Math.min(n, r.cap - from), a = r.ranges[0], b = r.ranges[1];
      a.start = (r.base + from) * STRIDE; a.count = first * STRIDE; list.push(a); if (n > first) { b.start = r.base * STRIDE; b.count = (n - first) * STRIDE; list.push(b); }
    }
    if (this.whole) list.length = 0; if (dirty) this.buffer.needsUpdate = true; this.mesh.visible = alive;
  }
  settle() {
    const w = this.wait, L = this.landings, d = L.data; L.count = 0;
    for (let i = 0; i < w.n;) { if (w.t[i] > this.now) { i++; continue; }
      if (L.count < MAX_LANDINGS) { const o = L.count++ * 4; d[o] = w.x[i]; d[o + 1] = w.z[i]; d[o + 2] = w.r[i]; d[o + 3] = w.s[i]; }
      const l = --w.n; w.t[i] = w.t[l]; w.x[i] = w.x[l]; w.z[i] = w.z[l]; w.r[i] = w.r[l]; w.s[i] = w.s[l]; }
  }
  dispose() { this.geometry.dispose(); this.material.dispose(); this.sheet.dispose(); this.textures.atlas.dispose(); this.textures.sheet.dispose(); this.phase.dispose(); this.noDepth.dispose(); this.noHull.dispose(); }
}
