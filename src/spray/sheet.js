// The connected fans that leave the hull. Memory: one row per moment of leaving, one column per emitter along the chine. The CPU only writes
// the newest rows; the vertex shader lets every row fly.
import * as THREE from 'three';
import { SHEET_VS, SHEET_FS } from './shaders.js';
import { dragRate, noise2 } from './drops.js';

const ROWS = { low: 30, medium: 48, high: 68 }, LAYERS = { low: 1, medium: 2, high: 3 }, LIFE = 1.1; // s: rows are spread over this time
const LAYER_RADIUS = [1.6e-3, 0.45e-3, 2.4e-3];   // m: the sheet itself, the fine white cloud around it, big drops that outrun it
const COMPANY = 0.55;  // drops in a dense sheet fly in each other's wake and feel about half the drag of a lone one
const TEAR_LENGTH = 3.4; // m a sheet flies past the hull until it is mostly torn; photographs of small planing boats show 2 to 4
const WRAP = 512;      // m; a multiple of the pattern length, so the pattern stays put when the counters are set back

export class Sheet {
  constructor(quality, uniforms) {
    this.K = ROWS[quality]; this.layers = LAYERS[quality]; this.step = LIFE / (this.K - 3); this.head = 0; this.J = 0; this.next = 0; this.passed = 0;
    // Power law k = a v^b through the drag at two speeds, so the shader can take the drag of a row from its own launch speed
    const a = [], b = []; for (const r of LAYER_RADIUS) { const lo = dragRate(r, 4), hi = dragRate(r, 14), e = Math.log(hi / lo) / Math.log(14 / 4); b.push(e); a.push(COMPANY * lo / Math.pow(4, e)); }
    const U = v => ({ value: v });
    this.uniforms = { ...uniforms, uRows: U(null), uHead: U(0), uRowCount: U(this.K), uCols: U(1), uDragA: U(new THREE.Vector3(...a)), uDragB: U(new THREE.Vector3(...b)), uTear: U(0.2), uStep: U(this.step) };
    this.material = new THREE.RawShaderMaterial({ name: 'spray sheet', glslVersion: THREE.GLSL3, vertexShader: SHEET_VS, fragmentShader: SHEET_FS, uniforms: this.uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: true });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material); this.mesh.frustumCulled = false; this.mesh.visible = false;
  }
  // chains: lists of emitter indices from bow to stern, one list per side
  bind(chains) {
    if (!chains.length) { this.J = 0; this.mesh.visible = false; return; }
    this.chains = chains; const J = this.J = 2 + Math.max(1, ...chains.map(c => c.length)), K = this.K, C = chains.length; this.mesh.geometry.dispose(); this.texture?.dispose();
    const grid = new Float32Array(K * J * 2), index = new Uint16Array((K - 1) * (J - 1) * 6); let n = 0;
    for (let k = 0; k < K; k++) for (let j = 0; j < J; j++) { grid[(k * J + j) * 2] = k; grid[(k * J + j) * 2 + 1] = j; }
    for (let k = 0; k < K - 1; k++) for (let j = 0; j < J - 1; j++) { const a = k * J + j; index.set([a, a + 1, a + J, a + 1, a + J + 1, a + J], n); n += 6; }
    const layers = new Float32Array(C * this.layers * 2); for (let l = 0, i = 0; l < this.layers; l++) for (let c = 0; c < C; c++) { layers[i++] = c; layers[i++] = this.layers - 1 - l; }
    const g = this.mesh.geometry = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(K * J * 3), 3)); // three counts vertices by it
    g.setAttribute('aGrid', new THREE.BufferAttribute(grid, 2)); g.setAttribute('aLayer', new THREE.InstancedBufferAttribute(layers, 2)); g.setIndex(new THREE.BufferAttribute(index, 1)); g.instanceCount = C * this.layers; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    this.width = C * J * 3; this.data = new Float32Array(this.width * K * 4); this.clear();
    this.texture = new THREE.DataTexture(this.data, this.width, K, THREE.RGBAFormat, THREE.FloatType); this.texture.needsUpdate = true; this.ranges = Array.from({ length: K }, () => ({ start: 0, count: 0 }));
    this.uniforms.uRows.value = this.texture; this.uniforms.uCols.value = J;
  }
  clear() { if (!this.data) return; this.data.fill(0); for (let i = 0; i < this.data.length; i += 12) this.data[i + 3] = -1e6; this.fresh = true; }
  // passed: metres the boat moved relative to the jets in this step; col: the emitters' present state from Spray, arrays indexed by emitter; live: any of them wet
  advance(now, dt, passed, col, live) {
    if (!this.J) return; let used = 0; const m = col.flow.length; if (!this.rise || this.rise.length !== m) { this.rise = new Float64Array(m); this.held = new Float64Array(m); }
    // A sheet that starts or ends does so within a sixth of a second and unevenly along the hull, or its edge would be a straight cut.
    for (let i = 0; i < m; i++) { const on = col.flow[i] > 0; if (on) this.held[i] = col.flow[i]; this.rise[i] = Math.min(1, Math.max(0, this.rise[i] + (on ? dt : -dt) / 0.16)); }
    if (dt > 0 && live) { const t = Math.min(0.6, Math.max(0.2, TEAR_LENGTH / Math.max(1, passed / dt))), u = this.uniforms.uTear; u.value += (t - u.value) * Math.min(1, dt * 3); } this.passed += passed;
    while (this.next <= now) { if (now - this.next > LIFE) this.next = now - LIFE; const f = dt > 0 ? Math.min(1, Math.max(0, 1 - (now - this.next) / dt)) : 1; this.write(this.next, f, this.passed - passed * (1 - f), col, used++); this.head = (this.head + 1) % this.K; this.next += this.step; if (used >= this.K - 1) break; }
    this.write(now, 1, this.passed, col, used++);  // the row still on the hull, rewritten every frame
    const T = this.texture; if (this.sent) this.whole = this.fresh; else this.whole = true; this.sent = this.fresh = false;  // rows not yet drawn: send all again
    T.updateRanges.length = 0; if (!this.whole) for (let i = 0; i < used; i++) T.updateRanges.push(this.ranges[i]);
    T.needsUpdate = true; this.uniforms.uHead.value = this.head; if (live) this.until = now + LIFE + 0.3; this.mesh.visible = now < (this.until ?? -1);
  }
  write(t, f, passed, col, slot) {
    const { data, width, J } = this, row = this.head; let o = row * width * 4; const r = this.ranges[slot]; r.start = o; r.count = width * 4;
    for (const chain of this.chains) for (let j = 0; j < J; j++, o += 12) {
      // One column more at each end, a step further along the chine and without water, so the sheet thins out instead of ending in a cut
      const n = chain.length, i = Math.min(Math.max(j - 1, 0), n - 1), e = chain[i], out = j === 0 || j > n, w = out && n > 1 ? chain[j === 0 ? 1 : n - 2] : e, s = 2 * col.along[e] - col.along[w];
      const x = col.x0[e] + (col.x[e] - col.x0[e]) * f, y = col.y0[e] + (col.y[e] - col.y0[e]) * f, z = col.z0[e] + (col.z[e] - col.z0[e]) * f;
      data[o] = out ? 2 * x - col.x0[w] - (col.x[w] - col.x0[w]) * f : x; data[o + 1] = out ? 2 * y - col.y0[w] - (col.y[w] - col.y0[w]) * f : y; data[o + 2] = out ? 2 * z - col.z0[w] - (col.z[w] - col.z0[w]) * f : z; data[o + 3] = t;
      // Gusts: the sheet does not leave evenly. Metres of water passed, not seconds, set the rhythm, so the pattern does not depend on speed.
      const g = noise2(s * 1.4 + col.salt[e], passed * 0.75) * 0.6 + noise2(s * 2.6, passed * 1.5) * 0.4, u = 1 + 0.12 * g;
      data[o + 4] = col.vx[e] * u; data[o + 5] = col.vy[e] * (1 + 0.45 * g); data[o + 6] = col.vz[e] * u; const up = Math.min(1, Math.max(0, 1.8 * this.rise[e] - 0.4 - 0.4 * noise2(s * 5.3 + col.salt[e], passed * 1.9))); data[o + 7] = out ? 0 : this.held[e] * up * up * (3 - 2 * up) * Math.exp(1.0 * g);
      data[o + 8] = col.water[e]; data[o + 9] = s + col.salt[e] * 0.37; data[o + 10] = passed; data[o + 11] = g;
    }
  }
  // Clock, origin and pattern counters set back together: shift every row
  shift(dTime, dx, dz) {
    if (!this.data) return; const back = this.passed > WRAP ? Math.floor(this.passed / WRAP) * WRAP : 0; this.passed -= back; this.next -= dTime; this.until -= dTime;
    for (let i = 0, d = this.data; i < d.length; i += 12) { d[i] += dx; d[i + 2] += dz; d[i + 3] -= dTime; d[i + 10] -= back; } this.fresh = true; this.texture.updateRanges.length = 0; this.texture.needsUpdate = true;
  }
  dispose() { this.mesh.geometry.dispose(); this.texture?.dispose(); this.material.dispose(); }
}
