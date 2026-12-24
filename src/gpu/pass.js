// Full-screen passes and render targets, shared by every GPU module.
import * as THREE from 'three';

const tri = new THREE.BufferGeometry();
tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const scene = new THREE.Scene();
const mesh = new THREE.Mesh(tri, null); mesh.frustumCulled = false; scene.add(mesh);

export const FULLSCREEN_VS = /* glsl */`
in vec3 position; out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// A GLSL ES 3.00 fragment pass. Write `out` variables yourself (layout(location = n) for several targets).
export class Pass {
  constructor(fragmentShader, uniforms = {}, extra = {}) {
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VS,
      fragmentShader: 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler3D;\nin vec2 vUv;\n' + fragmentShader,
      uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...extra,
    });
    this.uniforms = this.material.uniforms;
  }
  render(renderer, target = null, layer = 0, level = 0) {
    const old = renderer.getRenderTarget(), oldLayer = renderer.getActiveCubeFace(), oldLevel = renderer.getActiveMipmapLevel();
    const auto = renderer.autoClear, sm = renderer.shadowMap.autoUpdate; renderer.autoClear = false; renderer.shadowMap.autoUpdate = false;
    mesh.material = this.material;
    renderer.setRenderTarget(target, layer, level); renderer.render(scene, cam);
    renderer.setRenderTarget(old, oldLayer, oldLevel); renderer.autoClear = auto; renderer.shadowMap.autoUpdate = sm;
  }
  dispose() { this.material.dispose(); }
}

// Colour target for data: no depth, no colour conversion. opts: any WebGLRenderTarget option.
export function target(w, h, opts = {}) {
  return new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false, generateMipmaps: false, colorSpace: THREE.NoColorSpace, ...opts,
  });
}

// Call it before three.js may send parts of a data texture (`updateRanges`). It first asks for three unpack settings, and after a resetState() it no longer
// knows them and asks the chip: that made every picture wait until the chip's own process had caught up. They are always 0 here, so tell it.
// That wait also kept the page from running ahead of an overloaded chip. A game that calls this gives its Pace the `gl`, which then sees to that.
export function knowUnpack(renderer) { const gl = renderer.getContext(), S = renderer.state; S.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); S.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); S.pixelStorei(gl.UNPACK_SKIP_ROWS, 0); }

// The target of the main picture: drawn with several samples per pixel, read with one. It takes part in three.js as a plain target of the size of the
// picture whose `texture` is the finished one; resolve() mixes the samples into that. Left to itself three.js (r186) also mixes the depth, keeps a second
// depth buffer for it and leaves all samples in memory after every picture, although nobody reads any of that. Here the chip is told in time: depth is
// dropped before the samples are mixed, the samples right after. Chips that draw in tiles then need not write them out.
export class Samples extends THREE.WebGLRenderTarget {
  constructor(renderer, w, h, samples, opts = {}) {
    const flat = target(w, h, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...opts }); super(w, h, { depthBuffer: true }); this.texture = flat.texture; this.flat = flat; this.renderer = renderer; const gl = renderer.getContext(), S = renderer.state;
    renderer.initRenderTarget(flat); this.out = renderer.properties.get(flat).__webglFramebuffer; this.frame = gl.createFramebuffer(); S.bindFramebuffer(gl.FRAMEBUFFER, this.frame); samples = Math.min(samples, renderer.capabilities.maxSamples);
    this.parts = [[gl.RGBA16F, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]].map(([format, place]) => { const b = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, b); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, b); return b; });
    gl.bindRenderbuffer(gl.RENDERBUFFER, null); S.bindFramebuffer(gl.FRAMEBUFFER, null); renderer.setRenderTarget(renderer.getRenderTarget()); renderer.setRenderTargetFramebuffer(this, this.frame);
  }
  // Call it right after the last drawing, while the picture is still the current target.
  resolve() {
    const gl = this.renderer.getContext(), S = this.renderer.state, { width: w, height: h } = this; S.bindFramebuffer(gl.FRAMEBUFFER, this.frame); gl.invalidateFramebuffer(gl.FRAMEBUFFER, DEPTH_ONLY);
    S.bindFramebuffer(gl.READ_FRAMEBUFFER, this.frame); S.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.out); gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, COLOUR_ONLY); S.bindFramebuffer(gl.READ_FRAMEBUFFER, null); S.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); this.renderer.setRenderTarget(null);
  }
  dispose() { if (!this.frame) return; const gl = this.renderer.getContext(); gl.deleteFramebuffer(this.frame); for (const b of this.parts) gl.deleteRenderbuffer(b); this.frame = null; this.renderer.properties.remove(this); this.flat.dispose(); }
}
const COLOUR_ONLY = [0x8CE0], DEPTH_ONLY = [0x8D00];      // COLOR_ATTACHMENT0, DEPTH_ATTACHMENT
