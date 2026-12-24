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
