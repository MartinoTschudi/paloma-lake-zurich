// GPU milliseconds per pass, from EXT_disjoint_timer_query. Off unless switched on, because each query costs a little.
export class GpuTimer {
  constructor(gl) { this.gl = gl; this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'); this.on = false; this.open = []; this.ms = {}; this.n = {}; }
  time(name, f) {
    if (!this.on || !this.ext || this.busy) return f();
    const { gl, ext } = this, q = gl.createQuery(); this.busy = true; gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    try { return f(); } finally { gl.endQuery(ext.TIME_ELAPSED_EXT); this.busy = false; this.open.push([name, q]); }
  }
  collect() {
    const { gl, ext } = this; if (!this.open.length) return; if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { for (const [, q] of this.open) gl.deleteQuery(q); this.open.length = 0; return; }
    while (this.open.length && gl.getQueryParameter(this.open[0][1], gl.QUERY_RESULT_AVAILABLE)) { const [k, q] = this.open.shift(), t = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(q); this.ms[k] = (this.ms[k] ?? 0) + t; this.n[k] = (this.n[k] ?? 0) + 1; }
  }
  report() { const o = {}; let sum = 0; for (const k in this.ms) { o[k] = +(this.ms[k] / this.n[k]).toFixed(2); sum += o[k]; } o.total = +sum.toFixed(2); this.ms = {}; this.n = {}; return o; }
}
