// Passes for the wake solver, straight on WebGL. The solver needs some twenty small passes a frame; going through a scene and a
// camera for each of them cost more processor time than the water itself, and a pass that changes the render target costs the
// driver about 0.02 ms however small it is. So: few targets, several draws into the same one, and no detours.
import * as THREE from 'three';

const VS = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;
const HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;\n';

export class Program {
  // samplers: names in the order of their texture units. vs: only for passes that draw something else than the whole target.
  constructor(gpu, fragment, samplers = [], vs = VS) {
    const gl = this.gl = gpu.gl, p = this.id = gl.createProgram(); this.samplers = samplers; this.at = new Map(); this.ready = false; this.shaders = [];
    for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, HEAD + fragment]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); this.shaders.push(s); }
    gl.linkProgram(p); gpu.programs.push(this);          // the result is asked for at first use, so all of them can be compiled at the same time
  }
  use() {
    const gl = this.gl; if (!this.ready) this._finish(); gl.useProgram(this.id); return this;
  }
  _finish() {
    const gl = this.gl, p = this.id; if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('wake shader: ' + (this.shaders.map(s => gl.getShaderInfoLog(s)).join('\n') || gl.getProgramInfoLog(p)));
    for (const s of this.shaders) gl.deleteShader(s); gl.useProgram(p); this.samplers.forEach((n, i) => gl.uniform1i(gl.getUniformLocation(p, n), i)); this.ready = true;
  }
  loc(name) { let l = this.at.get(name); if (l === undefined) this.at.set(name, l = this.gl.getUniformLocation(this.id, name)); return l; }
  f(name, a) { this.gl.uniform1f(this.loc(name), a); return this; }
  i(name, a) { this.gl.uniform1i(this.loc(name), a); return this; }
  f2(name, a, b) { this.gl.uniform2f(this.loc(name), a, b); return this; }
  f3(name, a, b, c) { this.gl.uniform3f(this.loc(name), a, b, c); return this; }
  f4(name, a, b, c, d) { this.gl.uniform4f(this.loc(name), a, b, c, d); return this; }
  i4(name, a, b, c, d) { this.gl.uniform4i(this.loc(name), a, b, c, d); return this; }
  v4(name, list) { this.gl.uniform4fv(this.loc(name), list); return this; }
}

const UNPACK = ['UNPACK_ROW_LENGTH', 'UNPACK_SKIP_PIXELS', 'UNPACK_SKIP_ROWS', 'UNPACK_IMAGE_HEIGHT', 'UNPACK_SKIP_IMAGES'], AHEAD = 2;

export class Gpu {
  constructor(renderer) { this.renderer = renderer; const gl = this.gl = renderer.getContext(); this.programs = []; this.textures = []; this.frames = []; this.sent = []; this.vao = gl.createVertexArray(); this.open = false; }
  // Between begin and end the context belongs to us; afterwards three.js is told to forget what it thought was set.
  begin() {
    if (this.open) return; const gl = this.gl, r = this.renderer; this.open = true; this.old = r.getRenderTarget(); this.oldLayer = r.getActiveCubeFace(); this.oldLevel = r.getActiveMipmapLevel();
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.colorMask(true, true, true, true); gl.bindVertexArray(this.vao);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  }
  // The reset sets how pictures are cut out of memory back to 0 but does not remember it. three.js would then ask the driver at the next partial
  // upload (the spray, in every frame), and that answer comes only when all earlier commands are through: up to 25 ms of waiting. So it is told.
  end() {
    if (!this.open) return; this.open = false; const gl = this.gl, S = this.renderer.state; this.renderer.resetState(); for (const n of UNPACK) S.pixelStorei(gl[n], 0); this._behind();
    if (this.old) this.renderer.setRenderTarget(this.old, this.oldLayer, this.oldLevel); this.old = null;
  }
  // That question had one use: the page never ran far ahead of a busy chip. Without it commands pile up over several frames, and whoever reads something
  // back (the sky, the probe) waits for all of them at once, up to 90 ms. The main loops leave out a frame while the chip is two behind (src/app/pace.js),
  // so this wait is only the last resort for whoever draws without them. In a loop without that check 1 is the better number: more waits, but shorter ones (25 instead of 40 ms).
  _behind() {
    const gl = this.gl, Q = this.sent; while (Q.length && gl.getSyncParameter(Q[0], gl.SYNC_STATUS) === gl.SIGNALED) gl.deleteSync(Q.shift());
    if (Q.length >= AHEAD) { gl.getParameter(gl.UNPACK_ROW_LENGTH); while (Q.length) gl.deleteSync(Q.pop()); } const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); if (s) Q.push(s);        // none once the chip is lost
  }
  into(frame, x, y, w, h) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, frame); gl.viewport(x, y, w, h); }
  bind(unit, texture, array = false) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(array ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, texture); }
  draw() { this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); }

  // A plain texture for data, read by texel. format: name of a sized format, for example 'RG32F'. Returns {tex, frame, w, h}.
  data(w, h, format, linear = false) {
    const gl = this.gl, tex = gl.createTexture(), f = linear ? gl.LINEAR : gl.NEAREST; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl[format], w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); this.textures.push(tex); return { tex, w, h };
  }
  target(w, h, format, linear) { const t = this.data(w, h, format, linear), gl = this.gl; t.frame = this.frame([t.tex]); return t; }
  // Framebuffer over textures, or over layers of one array texture: frame(tex, [0, 1])
  frame(what, layers) {
    const gl = this.gl, f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); const list = layers ?? what;
    list.forEach((t, i) => layers ? gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, what, 0, t) : gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(list.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); this.frames.push(f); return f;
  }
  // Half-float array texture that three.js materials can sample: {target, texture, tex, frame}. levels: number of mip levels that are kept up to date.
  array(n, layers, levels, anisotropy = 1) {
    const gl = this.gl, r = this.renderer, t = new THREE.WebGLArrayRenderTarget(n, n, layers, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: levels > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, depthBuffer: false, generateMipmaps: levels > 1, anisotropy, colorSpace: THREE.NoColorSpace });
    r.initRenderTarget(t); const tex = r.properties.get(t.texture).__webglTexture; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, levels - 1); r.resetState();
    return { target: t, texture: t.texture, tex, n, levels, frame: this.frame(tex, layers > 1 ? [0, 1] : [0]) };
  }
  mips(a) { if (a.levels < 2) return; const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, a.tex); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }
  dispose() { const gl = this.gl; while (this.sent.length) gl.deleteSync(this.sent.pop()); for (const p of this.programs) gl.deleteProgram(p.id); for (const t of this.textures) gl.deleteTexture(t); for (const f of this.frames) gl.deleteFramebuffer(f); gl.deleteVertexArray(this.vao); this.programs = []; this.textures = []; this.frames = []; }
}

// Some GPUs cut the last bits off when they store half floats, which would quietly drain the waves; round them in the shader instead.
export const ROUND_HALF = 'vec4 store(vec4 v) { return vec4(unpackHalf2x16(packHalf2x16(v.xy)), unpackHalf2x16(packHalf2x16(v.zw))); }\n', STORE = 'vec4 store(vec4 v) { return v; }\n';
export const fract = v => v - Math.floor(v);
