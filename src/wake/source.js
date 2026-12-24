// The boat's pressure on the water (boat.pressure, Pa on a small grid in boat axes) as the solver takes it.
//   P: the grid itself; the solver blurs it to what a window can carry, right where the hull is
//   low: only the waves longer than the crossover, which belong to the far window
// The near window gets P - low, the far one low, so whatever the split looks like their sum is the whole pressure.
import { Program } from './gpu.js';

const LOW_N = 64, KERNEL_N = 512, COARSE_X = 10, COARSE_Z = 24;

function besselJ0(x) {
  const a = Math.abs(x);
  if (a < 8) { const y = x * x;
    return (57568490574 + y * (-13362590354 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 - y * 184.9052456))))) /
      (57568490411 + y * (1029532985 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y))))); }
  const z = 8 / a, y = z * z, t = a - 0.785398164;
  return Math.sqrt(0.636619772 / a) * (Math.cos(t) * (1 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)))) -
    z * Math.sin(t) * (-0.1562499995e-1 + y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934935152e-7)))));
}
// Isotropic low pass with a raised-cosine edge between the wavelengths long and short, as a kernel over distance (1/m^2).
export function lowPassKernel(long, short, rMax, n = KERNEL_N) {
  const k1 = 2 * Math.PI / long, k2 = 2 * Math.PI / short, m = 600, out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const r = rMax * i / (n - 1); let s = 0;
    for (let j = 0; j < m; j++) { const k = k2 * (j + 0.5) / m, w = k < k1 ? 1 : 0.5 + 0.5 * Math.cos(Math.PI * (k - k1) / (k2 - k1)); s += w * besselJ0(k * r) * k; }
    const t = Math.min(1, Math.max(0, (r / rMax - 0.7) / 0.3)); out[i] = s * k2 / m / (2 * Math.PI) * (1 - t * t * (3 - 2 * t)); }
  return out;
}

const LOW_FS = /* glsl */`
uniform sampler2D uF, uKernel; uniform vec4 uNodes; uniform float uHalf;                          // nodes: x0, z0, dx, dz; texture r = force in N
layout(location = 0) out vec4 outColor;
void main() {
  vec2 b = (gl_FragCoord.xy / ${(LOW_N / 2).toFixed(1)} - 1.0) * uHalf; float s = 0.0;
  for (int j = 0; j < ${COARSE_Z}; j++) for (int i = 0; i < ${COARSE_X}; i++) {
    float f = texelFetch(uF, ivec2(i, j), 0).r; if (f == 0.0) continue;
    float r = min(distance(b, uNodes.xy + vec2(i, j) * uNodes.zw) / uHalf, 1.0) * ${(KERNEL_N - 1).toFixed(1)}; int q = min(int(r), ${KERNEL_N - 2});
    s += f * mix(texelFetch(uKernel, ivec2(q, 0), 0).r, texelFetch(uKernel, ivec2(q + 1, 0), 0).r, r - float(q)); }
  outColor = vec4(s, 0.0, 0.0, 0.0);
}`;

export class SourceMaps {
  // split: [long, short], the ends of the crossover in m, or null where one window carries everything
  constructor(gpu, split) {
    this.gpu = gpu; this.half = 16; this.split = split; this.p = null; this.grid = [0, 0, 1, 1]; this.cells = [1, 1]; if (!split) return;
    this.low = gpu.target(LOW_N, LOW_N, 'RGBA16F', true); this.force = new Float32Array(COARSE_X * COARSE_Z); this.f = gpu.data(COARSE_X, COARSE_Z, 'R32F'); this.kernel = gpu.data(KERNEL_N, 1, 'R32F'); this._fill(this.kernel, lowPassKernel(...split, this.half));
    this.pass = new Program(gpu, LOW_FS, ['uF', 'uKernel']);
  }
  _fill(t, d) { const gl = this.gpu.gl; this.gpu.bind(0, t.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.w, t.h, gl.RED, gl.FLOAT, d); }
  update(P) {
    if (!this.p || this.p.w !== P.nx || this.p.h !== P.nz) this.p = this.gpu.data(P.nx, P.nz, 'R32F'); this._fill(this.p, P.data);
    const dx = (P.x1 - P.x0) / P.nx, dz = (P.z1 - P.z0) / P.nz, g = this.grid; g[0] = P.x0; g[1] = P.z0; g[2] = 1 / dx; g[3] = 1 / dz; this.cells[0] = P.nx; this.cells[1] = P.nz; if (!this.split) return;
    // Force on a coarse set of nodes: each cell is shared between its four neighbours, which keeps weight and centre of pressure.
    const F = this.force, sx = (P.x1 - P.x0) / (COARSE_X - 1), sz = (P.z1 - P.z0) / (COARSE_Z - 1), A = dx * dz, D = P.data; F.fill(0);
    for (let j = 0, q = 0; j < P.nz; j++) { const gz = (j + 0.5) * dz / sz, jz = Math.min(COARSE_Z - 2, gz | 0), wz = gz - jz;
      for (let i = 0; i < P.nx; i++, q++) { const f = D[q] * A; if (f === 0) continue; const gx = (i + 0.5) * dx / sx, ix = Math.min(COARSE_X - 2, gx | 0), wx = gx - ix, o = jz * COARSE_X + ix;
        F[o] += f * (1 - wx) * (1 - wz); F[o + 1] += f * wx * (1 - wz); F[o + COARSE_X] += f * (1 - wx) * wz; F[o + COARSE_X + 1] += f * wx * wz; } }
    this._fill(this.f, F); const u = this.gpu; u.into(this.low.frame, 0, 0, LOW_N, LOW_N); u.bind(0, this.f.tex); u.bind(1, this.kernel.tex); this.pass.use().f4('uNodes', P.x0, P.z0, sx, sz).f('uHalf', this.half); u.draw();
  }
}
