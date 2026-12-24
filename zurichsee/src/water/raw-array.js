// A half-float array texture made by hand, because three.js can neither draw into chosen layers at once nor leave the mip levels to us.
import * as THREE from 'three';

// How many half-float pictures one pass may write here: 8 on a computer, 4 on the first iPhone chips and in Apple's simulator, where the outputs of a pass share 32 bytes a pixel.
const known = new WeakMap();
export function outputs(gl) {
  if (known.has(gl)) return known.get(gl); gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float');
  const most = Math.min(8, gl.getParameter(gl.MAX_DRAW_BUFFERS), gl.getParameter(gl.MAX_COLOR_ATTACHMENTS)), was = gl.getParameter(gl.FRAMEBUFFER_BINDING), bound = gl.getParameter(gl.TEXTURE_BINDING_2D), f = gl.createFramebuffer(), made = []; let n = 0; gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  for (let i = 0; i < most; i++) { const t = gl.createTexture(); made.push(t); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 4, 4); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0); gl.drawBuffers(made.map((_, k) => gl.COLOR_ATTACHMENT0 + k)); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) break; n = i + 1; }
  gl.bindFramebuffer(gl.FRAMEBUFFER, was); gl.bindTexture(gl.TEXTURE_2D, bound); gl.deleteFramebuffer(f); for (const t of made) gl.deleteTexture(t); known.set(gl, n); return n;
}

export class RawArray {
  constructor(renderer, w, h, layers, { mips = true } = {}) {
    this.renderer = renderer; this.w = w; this.h = h; this.layers = layers; const gl = this.gl = renderer.getContext(), T = gl.TEXTURE_2D_ARRAY, t = this.tex = gl.createTexture(); this.levels = mips ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1; this.levels = Math.min(this.levels, 8); this.frames = [];
    renderer.state.bindTexture(T, t); gl.texStorage3D(T, this.levels, gl.RGBA16F, w, h, layers); for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR]]) gl.texParameteri(T, k, v); renderer.state.unbindTexture();
    const map = this.map = new THREE.DataArrayTexture(null, w, h, layers); map.colorSpace = THREE.NoColorSpace; map.version = 0; const p = renderer.properties.get(map); p.__webglTexture = t; p.__webglInit = true;
  }
  // A render target that writes output i of a shader into layer list[i], and one more output into the 2D texture of `also`.
  into(list, also = null) {
    const { gl, renderer: r } = this, f = gl.createFramebuffer(), t = new THREE.WebGLRenderTarget(this.w, this.h, { count: list.length + (also ? 1 : 0), depthBuffer: false, generateMipmaps: false }); r.state.bindFramebuffer(gl.FRAMEBUFFER, f);
    list.forEach((layer, i) => gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, this.tex, 0, layer)); if (also) { r.initRenderTarget(also); r.state.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + list.length, gl.TEXTURE_2D, r.properties.get(also.texture).__webglTexture, 0); }
    gl.drawBuffers(t.textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('This graphics chip cannot draw the mirror image (framebuffer incomplete).');
    r.state.bindFramebuffer(gl.FRAMEBUFFER, null); r.setRenderTargetFramebuffer(t, f); this.frames.push([f, t]); return t;
  }
  makeMips() { const gl = this.gl; this.renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); this.renderer.state.unbindTexture(); }
  dispose() { const gl = this.gl, P = this.renderer.properties; for (const [f, t] of this.frames) { gl.deleteFramebuffer(f); P.remove(t); } gl.deleteTexture(this.tex); P.remove(this.map); this.frames.length = 0; }
}
