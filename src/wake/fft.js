// 2-D FFT of complex fields on the GPU, Stockham order (no bit reversal), any small radix per pass.
// One fragment gathers R inputs and evaluates their DFT as a polynomial in a single twiddle factor (Horner):
//   y[i] = sum_m x[j + m N/R] w^m   with   w = exp(-+2 pi i (i mod Ns R) / (Ns R)),  j = (i div Ns R) Ns + i mod Ns
// so a pass costs R fetches and R - 1 complex multiplications and needs no separate butterfly table.
// Several grids lie side by side in one texture and go through every pass together: changing the target is what costs.
import { Program, ROUND_HALF, STORE } from './gpu.js';

const TABLE = 1024;           // points of the twiddle table; every grid size divides it

function passShader(R, axis, channels, half) {
  const two = channels === 4, T = two ? 'vec4' : 'vec2', mul = two ? 'cmul2' : 'cmul';
  const at = m => `texelFetch(uSrc, uA.xy + ${axis ? `ivec2(c.x, j + ${m} * uA.w)` : `ivec2(j + ${m} * uA.w, c.y)`}, 0)${two ? '' : '.xy'}`;
  let s = `${T} y = ${at(R - 1)};\n`;
  for (let m = R - 2; m >= 0; m--) s += `  y = ${at(m)} + ${mul}(y, w);\n`;
  return /* glsl */`
uniform sampler2D uSrc, uTwiddle; uniform ivec4 uA; uniform vec3 uB;      // A: corner of the grid, Ns, N / R; B: step in the table, sign, scale
layout(location = 0) out vec4 outColor;
${half ? ROUND_HALF : STORE}
vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
vec4 cmul2(vec4 a, vec2 b) { return vec4(a.xz * b.x - a.yw * b.y, a.xz * b.y + a.yw * b.x).xzyw; }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) - uA.xy; int i = ${axis ? 'c.y' : 'c.x'}, block = uA.z * ${R}, r = i % block, j = (i / block) * uA.z + i % uA.z;
  vec2 w = texelFetch(uTwiddle, ivec2(r * int(uB.x), 0), 0).xy; w.y *= uB.y;
  ${s}  outColor = store(${two ? 'y * uB.z' : 'vec4(y * uB.z, 0.0, 0.0)'});
}`;
}

export class FFT {
  // grids: [{x, y, n, radices}], all with the same number of radices. half: [forward, inverse] scratch textures hold half floats.
  constructor(gpu, grids, half = [false, false]) {
    this.gpu = gpu; this.grids = grids; this.steps = grids[0].radices.length; this.half = half; this.programs = new Map();
    for (const g of grids) { if (g.radices.length !== this.steps || g.radices.reduce((a, b) => a * b, 1) !== g.n) throw new Error('radices do not fit the grid'); g.plan = { 2: this._plan(g, 2), 4: this._plan(g, 4) }; }
    const gl = gpu.gl, d = new Float32Array(TABLE * 2); for (let i = 0; i < TABLE; i++) { d[2 * i] = Math.cos(2 * Math.PI * i / TABLE); d[2 * i + 1] = Math.sin(2 * Math.PI * i / TABLE); }
    this.table = gpu.data(TABLE, 1, 'RG32F'); gl.bindTexture(gl.TEXTURE_2D, this.table.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TABLE, 1, gl.RG, gl.FLOAT, d);
  }
  _plan(g, channels) {
    const list = [], half = this.half[channels === 4 ? 1 : 0];
    for (const axis of [0, 1]) { let ns = 1; for (const R of g.radices) {
      const last = channels === 4 && axis === 1 && ns * R === g.n, h = half && !last, key = `${R}/${axis}/${channels}/${h}`; let p = this.programs.get(key); if (!p) this.programs.set(key, p = new Program(this.gpu, passShader(R, axis, channels, h), ['uSrc', 'uTwiddle']));
      list.push({ program: p, ns, step: g.n / R, tw: TABLE / (ns * R), scale: 1 / Math.sqrt(R) }); ns *= R; } }
    return list;
  }
  // Starts from a and uses b in turn; the last pass goes into `end` if one is given. sign -1: forward, exp(-ikx); +1: inverse, exp(+ikx).
  // Both divide by sqrt(points), a little in every pass: the numbers keep the size of the waves, which half floats need. Returns the target with the result.
  run(a, b, sign, channels, end = null) {
    const g = this.gpu, n = 2 * this.steps; let src = a, dst = b; g.bind(1, this.table.tex);
    for (let s = 0; s < n; s++) {
      if (end && s === n - 1) dst = end; g.bind(0, src.tex);
      for (let k = 0; k < this.grids.length; k++) { const q = this.grids[k], t = q.plan[channels][s]; if (k) g.gl.viewport(q.x, q.y, q.n, q.n); else g.into(dst.frame, q.x, q.y, q.n, q.n); t.program.use().i4('uA', q.x, q.y, t.ns, t.step).f3('uB', t.tw, sign, t.scale); g.draw(); }
      const was = src; src = dst; dst = was === end ? b : was;
    }
    return src;
  }
}
