// Tileable noise made once on the GPU: two 3D textures for the cumulus and a 2D sheet for cirrus.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';

const HASH = /* glsl */`
uvec3 pcg3(uvec3 v) { v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; return v; }
vec3 hash3(ivec3 c, int f, uint s) { c = ((c % f) + f) % f; return vec3(pcg3(uvec3(c) + uvec3(s, s * 7u, s * 13u))) * (1.0 / 4294967296.0); }
`;

const VOLUME_FS = HASH + /* glsl */`
uniform float uSlice, uSize; uniform ivec4 uFreq; uniform int uFirst; out vec4 o;
const ivec3 NEAR = ivec3(0, -1, 1);
// 1 - F1^2: rounded caps with sharp creases between them, the shape of a cauliflower.
float billow(vec3 p, int f, uint s) {
  p *= float(f); ivec3 c = ivec3(floor(p)); vec3 q = p - vec3(c), below = q * q, above = (1.0 - q) * (1.0 - q); float d = 1.0;
  for (int k = 0; k < 27; k++) {      // own cell first; a cell whose nearest wall is further away than the best point so far needs no look (two in three)
    ivec3 g = ivec3(NEAR[k % 3], NEAR[(k / 3) % 3], NEAR[k / 9]); vec3 w = mix(mix(vec3(0), below, vec3(lessThan(g, ivec3(0)))), above, vec3(greaterThan(g, ivec3(0))));
    if (w.x + w.y + w.z >= d) continue;
    vec3 r = vec3(g) + hash3(c + g, f, s) - q; d = min(d, dot(r, r));
  }
  return 1.0 - d;
}
float grad(ivec3 c, vec3 r, int f, uint s) { vec3 h = hash3(c, f, s) * 2.0 - 1.0; return dot(normalize(h + 1e-4), r); }
float perlin(vec3 p, int f, uint s) {
  p *= float(f); ivec3 c = ivec3(floor(p)); vec3 q = p - vec3(c), w = q * q * q * (q * (q * 6.0 - 15.0) + 10.0); float v[8];
  for (int i = 0; i < 8; i++) { ivec3 g = ivec3(i & 1, (i >> 1) & 1, i >> 2); v[i] = grad(c + g, q - vec3(g), f, s); }
  return mix(mix(mix(v[0], v[1], w.x), mix(v[2], v[3], w.x), w.y), mix(mix(v[4], v[5], w.x), mix(v[6], v[7], w.x), w.y), w.z);
}
void main() {
  vec3 p = vec3(gl_FragCoord.xy, uSlice + 0.5) / uSize;
  float first = uFirst == 0 ? perlin(p, uFreq.x, 11u) + 0.5 * perlin(p, uFreq.x * 2, 12u) + 0.25 * perlin(p, uFreq.x * 4, 13u) : 0.0;
  o = vec4(uFirst == 0 ? clamp(first * 0.62 + 0.5, 0.0, 1.0) : billow(p, uFreq.x, 21u), billow(p, uFreq.y, 22u), billow(p, uFreq.z, 23u), billow(p, uFreq.w, 24u));
}`;

// Cirrus. R: fibres, made the way the real ones form: ice falls from small generating cells and the wind shear draws it out into
// long curved trails, so every point gathers the cells upstream of it. G: smooth veil. B: fine ripples. A: large patches.
const SHEET_FS = HASH + /* glsl */`
uniform float uSize; out vec4 o;
float vn(vec2 p, ivec2 f, uint s) {
  p *= vec2(f); ivec2 c = ivec2(floor(p)); vec2 q = p - vec2(c), w = q * q * q * (q * (q * 6.0 - 15.0) + 10.0); float v[4];
  for (int i = 0; i < 4; i++) { ivec2 g = ivec2(i & 1, i >> 1), k = c + g; k = ((k % f) + f) % f; v[i] = float(pcg3(uvec3(k, s)).x) * (1.0 / 4294967296.0); }
  return mix(mix(v[0], v[1], w.x), mix(v[2], v[3], w.x), w.y);
}
float fbm(vec2 p, ivec2 f, uint s, int n) { float a = 0.5, r = 0.0, t = 0.0; for (int i = 0; i < n; i++) { r += a * vn(p, f, s + uint(i)); t += a; a *= 0.55; f *= 2; } return r / t; }
void main() {
  vec2 p = gl_FragCoord.xy / uSize;
  float patches = fbm(p, ivec2(4), 31u, 5), bend = fbm(p, ivec2(3), 41u, 3) - 0.5, bend2 = fbm(p, ivec2(9, 7), 45u, 3) - 0.5;
  // March upstream along slightly bent wind lines (x is downwind), falling away with distance.
  float sum = 0.0, wt = 0.0; vec2 q = p; float ang = 0.9 * bend + 0.35 * bend2;
  for (int i = 0; i < 40; i++) {
    float a = float(i) / 40.0; float w = exp(-2.6 * a);
    float cell = vn(q, ivec2(48, 64), 51u) * 0.45 + vn(q, ivec2(110, 170), 52u) * 0.35 + vn(q, ivec2(230, 420), 53u) * 0.2;
    sum += w * smoothstep(0.52, 0.86, cell + 0.35 * (vn(q, ivec2(14, 18), 54u) - 0.5)); wt += w;
    vec2 dir = vec2(cos(ang + a * 0.9), sin(ang + a * 0.9)); q -= dir * (0.075 / 40.0);
  }
  float fib = sum / wt;
  o = vec4(clamp(fib * 2.4, 0.0, 1.0), fbm(p + 0.03 * vec2(bend, bend2), ivec2(10, 14), 61u, 6), fbm(p, ivec2(70, 90), 71u, 4), patches);
}`;

export const SHAPE_TILE = 4096, DETAIL_TILE = 512;   // metres
// Edge of the two volumes and of the sheet, frequencies per tile. A finer volume would cost and not show below the step length of that quality.
const SIZES = {
  low:    { shape: 64,  detail: 64,  sheet: 512,  coarse: [3, 7, 15, 23], fine: [5, 9, 16, 12] },
  medium: { shape: 128, detail: 64,  sheet: 1024, coarse: [3, 7, 15, 31], fine: [6, 12, 21, 16] },
  high:   { shape: 128, detail: 128, sheet: 2048, coarse: [3, 7, 15, 31], fine: [7, 15, 31, 23] },
};
export class Noise {
  constructor(quality) {
    const n = this.sizes = SIZES[quality], wrap = { wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping };
    const volume = size => {
      const rt = new THREE.WebGL3DRenderTarget(size, size, size, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, ...wrap, depthBuffer: false, generateMipmaps: true, colorSpace: THREE.NoColorSpace });
      rt.texture.wrapR = THREE.RepeatWrapping; return rt;
    };
    this.shape = volume(n.shape); this.detail = volume(n.detail);
    this.sheet = target(n.sheet, n.sheet, { type: THREE.UnsignedByteType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, ...wrap, generateMipmaps: true, anisotropy: 4 });
    this.volumePass = new Pass(VOLUME_FS, { uSlice: { value: 0 }, uSize: { value: 1 }, uFreq: { value: new THREE.Vector4() }, uFirst: { value: 0 } }); this.sheetPass = new Pass(SHEET_FS, { uSize: { value: n.sheet } });
    this.passes = [this.volumePass, this.sheetPass]; this.drawn = false;
  }
  draw(renderer) {      // once, before the first sky
    if (this.drawn) return; this.drawn = true; const gl = renderer.getContext(), u = this.volumePass.uniforms;
    for (const [rt, freq, first] of [[this.shape, this.sizes.coarse, 0], [this.detail, this.sizes.fine, 1]]) {
      renderer.initRenderTarget(rt); rt.texture.generateMipmaps = false;    // storage for all levels now, the levels themselves once at the end
      u.uSize.value = rt.width; u.uFreq.value.fromArray(freq); u.uFirst.value = first;
      for (let i = 0; i < rt.width; i++) { u.uSlice.value = i; this.volumePass.render(renderer, rt, i); }
      renderer.state.bindTexture(gl.TEXTURE_3D, renderer.properties.get(rt.texture).__webglTexture); gl.generateMipmap(gl.TEXTURE_3D); renderer.state.unbindTexture();
    }
    this.sheetPass.render(renderer, this.sheet); this.sheet.texture.generateMipmaps = false; for (const p of this.passes) p.dispose();
  }
  dispose() { for (const d of [this.shape, this.detail, this.sheet, ...this.passes]) d.dispose(); }
}
