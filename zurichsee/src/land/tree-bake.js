// Draws the leaf atlas and the far pictures of the trees once at start-up. Two texture arrays, even layers = look, odd layers = shape:
//   look  (r brightness / 2, g wood, b openness to the light, a cover), all times cover
//   shape (normal * 0.5 + 0.5, a: hue in the leaf atlas, depth in the tree pictures), all times cover
// "Times cover" (premultiplied) lets the mips average colours by how much leaf there is, so no bright or dark halo can appear at the edges.
import * as THREE from 'three';
import { Pass, target } from '../../../src/gpu/pass.js';
import { LEAF, LEAF_LAYERS, SPRIGS, SHAPES } from './tree-models.js';

export const VIEWS = 8, COLS = 4, ROWS = 2;      // pictures round each tree, laid out 4 x 2 in one layer
const SIZE = { low: { leaf: 256, view: 160 }, medium: { leaf: 256, view: 192 }, high: { leaf: 512, view: 256 } };
const HEAD = 'precision highp float; precision highp int; precision highp sampler2DArray;\n';

const PART_VS = HEAD + /* glsl */`
in vec3 position, normal; in vec3 iFoot, iDir, iSide; in vec4 iSize; in vec2 iMore;   // iSize: length, width, brightness, hue; iMore: wood, openness
out vec3 vN; flat out vec4 vLook; out float vAlong;
void main() {
  vec3 up = cross(iSide, iDir), p = iFoot + iSide * (position.x * iSize.y) + iDir * (position.y * iSize.x) + up * (position.z * iSize.y);
  vN = iSide * (normal.x * iSize.x) + iDir * (normal.y * iSize.y) + up * (normal.z * iSize.x); vLook = vec4(iSize.zw, iMore); vAlong = position.x;
  gl_Position = vec4(p.x * 2.0, p.y * 2.0 - 1.0, -p.z * 1.6, 1.0);
}`;
const PART_FS = HEAD + /* glsl */`
in vec3 vN; flat in vec4 vLook; in float vAlong; layout(location = 0) out vec4 a; layout(location = 1) out vec4 b;
void main() {
  vec3 n = normalize(vN); if (n.z < 0.0) n = -n; float rib = (1.0 - vLook.z) * smoothstep(0.10, 0.0, abs(vAlong)) * 0.16;
  a = vec4(clamp((vLook.x + rib) * 0.5, 0.0, 1.0), vLook.z, vLook.w, 1.0); b = vec4(n * 0.5 + 0.5, vLook.y);
}`;
const NOISE = /* glsl */`
float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p, vec2 per) { vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(mod(i, per)), h2(mod(i + vec2(1, 0), per)), f.x), mix(h2(mod(i + vec2(0, 1), per)), h2(mod(i + 1.0, per)), f.x), f.y); }
float fbm(vec2 p, vec2 per) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vn(p, per); p *= 2.0; per *= 2.0; a *= 0.5; } return s; }`;
// Bark, tiles in both directions. u goes round the trunk, v up. kind 0: grey-brown ridges; 1: plane tree, plates that fall off and leave pale patches.
const BARK_FS = NOISE + /* glsl */`
uniform float uPart, uKind, uSize; out vec4 o;
vec2 cell(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
// Long plates with cracks between them that meet and part, as on old limes, oaks and ashes; repeats at the edges of the picture
float furrows(vec2 u) {
  vec2 n = vec2(17, 5), g = u * n + vec2(1.1, 0.35) * (vec2(fbm(u * vec2(8, 5), vec2(8, 5)), fbm(u * vec2(7, 6) + 3.0, vec2(7, 6))) - 0.5), i = floor(g), f = g - i; float a = 9.0, b = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 k = vec2(x, y), r = k + 0.12 + 0.76 * cell(mod(i + k, n)) - f; float d = length(r * vec2(1.0, 0.60)); if (d < a) { b = a; a = d; } else b = min(b, d); }
  float grain = fbm(u * vec2(32, 10), vec2(32, 10)); return smoothstep(-0.04, 0.32, b - a + 0.30 * (grain - 0.5)) * 0.42 + 0.70 * grain + 0.08;
}
float height(vec2 u) {
  if (uKind < 0.5) return furrows(u);
  float a = fbm(u * vec2(5, 5) + 7.0, vec2(5, 5)), b = fbm(u * vec2(9, 8) + 3.0, vec2(9, 8)); return 0.30 * smoothstep(0.44, 0.47, a) + 0.30 * smoothstep(0.52, 0.55, b) + 0.06 * fbm(u * 40.0, vec2(40));
}
void main() {
  float e = 1.0 / uSize, h = height(vUv), hx = height(vUv + vec2(e, 0)), hy = height(vUv + vec2(0, e)); vec3 n = normalize(vec3((h - hx) * 5.0, (h - hy) * 3.0, uSize / 170.0));
  if (uPart < 0.5) o = vec4(uKind < 0.5 ? 0.20 + 0.42 * h : 0.32 + 0.42 * h, 1.0, 0.45 + 0.55 * h, 1.0); else o = vec4(n * 0.5 + 0.5, 0.5);
}`;
// Level by level from the mips of the drawing, which is twice as large. Averaged cover would turn far twigs into smooth sheets of half transparent green; instead each texel of a
// small level is kept or dropped with the chance of its cover, so that a far twig still has leaves and gaps, as many as the near one.
const COPY_FS = /* glsl */`
uniform sampler2D look, shape; uniform float uPart, uLevel, uGrain, uEdge; out vec4 o;
float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy); int l = int(uLevel) + 1; vec4 a = texelFetch(look, p, l); o = uPart < 0.5 ? a : texelFetch(shape, p, l);
  if (uGrain > 0.0) { float t = clamp(uLevel / 3.0, 0.0, 1.0) * uGrain, c = clamp((a.a - mix(0.5, 0.06 + 0.88 * h(gl_FragCoord.xy + uLevel * 37.0), t)) * mix(1.0, 2.2, t) + 0.5, 0.0, 1.0) * smoothstep(0.02, 0.12, a.a); o *= c / max(a.a, 1e-3); }
  vec2 d = min(vUv, 1.0 - vUv); if (min(d.x, d.y) < uEdge) o = vec4(0);
}`;

// Undoes "times cover".
export const ATLAS_GLSL = /* glsl */`
vec4 leafShape(vec4 b, float cover) { b /= max(cover, 1e-3); return vec4(b.xyz * 2.0 - 1.0, b.w); }
`;
// One tree seen from VIEWS sides at once, into a layer of 4 x 2 pictures.
const VIEW_VS = HEAD + /* glsl */`
in vec3 position; in vec4 aN, aF, aT; in vec3 aUv; uniform vec4 uBox;   // half width, lowest and highest point, largest depth (m)
out vec3 vUv3, vN, vF, vT; out float vAo, vDepth; out vec3 vC; out vec2 vQ;
void main() {
  int k = gl_InstanceID; float a = float(k) * ${(2 * Math.PI / VIEWS).toFixed(7)}; vec3 r = vec3(cos(a), 0, -sin(a)), c = vec3(sin(a), 0, cos(a)); vUv3 = aUv; vN = aN.xyz; vF = aF.xyz; vT = aT.xyz; vAo = aN.w; vC = c; vDepth = dot(position, c) / uBox.w;
  vec2 q = vec2(dot(position, r) / uBox.x, (position.y - uBox.y) / (uBox.z - uBox.y) * 2.0 - 1.0) * 0.97; vQ = abs(q); vec2 tile = vec2(k % ${COLS}, k / ${COLS});
  gl_Position = vec4((tile + q * 0.5 + 0.5) / vec2(${COLS}, ${ROWS}) * 2.0 - 1.0, -vDepth * 0.95, 1.0);
}`;
const VIEW_FS = HEAD + ATLAS_GLSL + /* glsl */`
uniform sampler2DArray uLeaf; in vec3 vUv3, vN, vF, vT, vC; in float vAo, vDepth; in vec2 vQ; layout(location = 0) out vec4 a; layout(location = 1) out vec4 b;
void main() {
  if (max(vQ.x, vQ.y) > 0.985) discard;      // roots below the ground must not reach into the next picture
  float layer = floor(vUv3.z + 0.5); vec4 l = texture(uLeaf, vec3(vUv3.xy, layer * 2.0)), s = texture(uLeaf, vec3(vUv3.xy, layer * 2.0 + 1.0)); vec3 F = normalize(vF); float side = dot(F, vC); bool leaf = layer < ${LEAF.bark}.0;
  float edge = leaf ? smoothstep(0.08, 0.30, abs(side)) : 1.0; if (l.a * edge < 0.42) discard; l.rgb /= l.a; vec4 q = leafShape(s, l.a);
  if (side < 0.0) { F = -F; q.x = leaf ? q.x : q.x; } vec3 T = normalize(vT), B = cross(vF, vT); vec3 n = normalize(T * q.x + B * q.y + F * q.z), N = leaf ? normalize(normalize(vN) + 0.75 * n) : n; if (leaf) N = normalize(N + vC * max(0.0, 0.10 - dot(N, vC)));
  a = vec4(l.r * (leaf ? 0.94 + 0.12 * q.w : 1.0), l.g, vAo * (0.45 + 0.55 * l.b), 1.0); b = vec4(N * 0.5 + 0.5, vDepth * 0.5 + 0.5);
}`;

const smoothNormals = ({ v, t }) => { const n = new Float32Array(v.length); for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3], u = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]], w = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]], m = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; for (const k of [a, b, c]) for (let j = 0; j < 3; j++) n[k + j] += m[j]; } for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; const s = n[i + 2] < 0 ? -1 : 1; n[i] *= s / l; n[i + 1] *= s / l; n[i + 2] *= s / l; } return n; };
export function shapeGeometry(S) {
  const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(S.p), 3)); g.setAttribute('aN', new THREE.BufferAttribute(new Int8Array(S.n), 4, true)); g.setAttribute('aF', new THREE.BufferAttribute(new Int8Array(S.f), 4, true)); g.setAttribute('aT', new THREE.BufferAttribute(new Int8Array(S.t), 4, true)); g.setAttribute('aUv', new THREE.BufferAttribute(new Float32Array(S.uv), 3));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(S.i), 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9); return g;
}

export class TreeAtlas {
  // models: [{shape: Shape of the finest detail, box: [half width, low, top, depth]}]
  constructor(renderer, quality, models) {
    const size = SIZE[quality], t0 = performance.now(), lin = { type: THREE.UnsignedByteType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, samples: 4, count: 2, generateMipmaps: true };
    const array = (w, h, d, wrap) => { const t = new THREE.WebGLArrayRenderTarget(w, h, d, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: wrap, wrapT: wrap, depthBuffer: false, generateMipmaps: true, colorSpace: THREE.NoColorSpace }); renderer.initRenderTarget(t); t.texture.generateMipmaps = false; return t; };
    this.leaf = array(size.leaf, size.leaf, LEAF_LAYERS * 2, THREE.RepeatWrapping); this.leaf.texture.anisotropy = quality === 'high' ? 2 : 1; const vw = size.view * COLS, vh = size.view * ROWS; this.view = array(vw, vh, models.length * 2, THREE.ClampToEdgeWrapping); this.viewSize = size.view; this.leafSize = size.leaf;
    const raw = (vs, fs, uniforms = {}) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, uniforms, side: THREE.DoubleSide, blending: THREE.NoBlending });
    const scene = new THREE.Scene(), cam = new THREE.Camera(), part = raw(PART_VS, PART_FS), look = raw(VIEW_VS, VIEW_FS, { uLeaf: { value: this.leaf.texture }, uBox: { value: new THREE.Vector4() } }), copy = new Pass(COPY_FS, { look: { value: null }, shape: { value: null }, uPart: { value: 0 }, uLevel: { value: 0 }, uGrain: { value: 0 }, uEdge: { value: 0 } }), bark = new Pass(BARK_FS, { uPart: { value: 0 }, uKind: { value: 0 }, uSize: { value: size.leaf } });
    const old = renderer.getRenderTarget(), auto = renderer.autoClear, clear = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha(), sm = renderer.shadowMap.autoUpdate, clips = renderer.clippingPlanes; renderer.shadowMap.autoUpdate = false; renderer.clippingPlanes = []; renderer.autoClear = false; renderer.setClearColor(0, 0); this.busy = 0;
    const cut = (from, to, layer, w, h, grain, edge) => { const u = copy.uniforms; u.look.value = from.textures[0]; u.shape.value = from.textures[1]; u.uGrain.value = grain; for (let l = 0; w >> l > 0 || h >> l > 0; l++) for (let k = 0; k < 2; k++) { u.uPart.value = k; u.uLevel.value = l; u.uEdge.value = l < 3 ? edge : 0; to.viewport.set(0, 0, Math.max(1, w >> l), Math.max(1, h >> l)); copy.render(renderer, to, layer * 2 + k, l); } to.viewport.set(0, 0, w, h); };
    // Twigs
    const big = target(size.leaf * 2, size.leaf * 2, lin), parts = Object.fromEntries(Object.entries(SHAPES).map(([k, s]) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(s.v, 3)); g.setAttribute('normal', new THREE.BufferAttribute(smoothNormals(s), 3)); g.setIndex(new THREE.BufferAttribute(s.t, 1)); return [k, g]; }));
    const trash = [big, part, look, copy, bark, ...Object.values(parts)];
    SPRIGS.forEach((make, layer) => {
      const list = make(); scene.clear();
      for (const k in list) { if (!list[k].length) continue; const g = new THREE.InstancedBufferGeometry().copy(parts[k]), b = new THREE.InstancedInterleavedBuffer(new Float32Array(list[k]), 15); [['iFoot', 3, 0], ['iDir', 3, 3], ['iSide', 3, 6], ['iSize', 4, 9], ['iMore', 2, 13]].forEach(([n, s, o]) => g.setAttribute(n, new THREE.InterleavedBufferAttribute(b, s, o))); g.instanceCount = list[k].length / 15; const m = new THREE.Mesh(g, part); m.frustumCulled = false; scene.add(m); trash.push(g); }
      renderer.setRenderTarget(big); renderer.clear(); renderer.render(scene, cam); cut(big, this.leaf, layer, size.leaf, size.leaf, 1, 1.5 / size.leaf);
    });
    const plate = target(size.leaf * 2, size.leaf * 2, { ...lin, samples: 0, depthBuffer: false, count: 1 }), relief = plate.clone(); trash.push(plate, relief);
    for (const [layer, kind] of [[LEAF.bark, 0], [LEAF.planeBark, 1]]) { [plate, relief].forEach((t, k) => { bark.uniforms.uPart.value = k; bark.uniforms.uKind.value = kind; bark.render(renderer, t); }); cut({ textures: [plate.texture, relief.texture] }, this.leaf, layer, size.leaf, size.leaf, 0, 0); }
    // Trees from all sides
    const round = target(vw * 2, vh * 2, lin); trash.push(round);
    models.forEach((m, layer) => {
      scene.clear(); const g = shapeGeometry(m.shape); g.instanceCount = VIEWS; const o = new THREE.Mesh(g, look); o.frustumCulled = false; scene.add(o); trash.push(g); look.uniforms.uBox.value.fromArray(m.box);
      renderer.setRenderTarget(round); renderer.clear(); renderer.render(scene, cam); cut(round, this.view, layer, vw, vh, 0, 0);
    });
    renderer.setRenderTarget(old); renderer.autoClear = auto; renderer.setClearColor(clear, ca); renderer.shadowMap.autoUpdate = sm; renderer.clippingPlanes = clips; for (const t of trash) t.dispose(); this.ms = performance.now() - t0;
  }
  get bytes() { return ((this.leafSize ** 2) * LEAF_LAYERS * 2 + this.viewSize ** 2 * VIEWS * this.view.depth) * 4 * 4 / 3; }
  dispose() { this.leaf.dispose(); this.view.dispose(); }
}
