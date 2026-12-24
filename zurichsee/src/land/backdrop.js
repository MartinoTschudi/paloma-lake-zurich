// The country beyond the tiles, out to the Alps: one mesh, always there. tools/build_backdrop.py makes it.
// Real: shape, peaks, lakes, and the colour of what the lake can see (aerial photos, 12.5 m to the pixel). Derived there: the light of late June, the snow, what is wood, rock or meadow.
// Generated here: crowns of trees and ribs in the rock finer than the 12.5 m of the photo and the 25 m of the height model.
// It is drawn first, in the far depth range (400 m to 200 km) that land.js uses for distant tiles, and wiped from the depth afterwards.
import * as THREE from 'three';
import { readHeader, readSection } from './plt.js';

const COVER = { meadow: 0, forest: 1, rock: 2, snow: 3, town: 4, water: 5 };
const UNDER = 60;            // m by which corners under the tiles (cover + 128) are lowered, so that the coarse mesh never looks over them
const STEEPEST = 2.5;          // slope that the pictures of details can hold, as in ground.js
const EDGE = 2;              // m; a corner this close to the edge of the tiles belongs to the seam and stays at its height
const HEAD = 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler2DArrayShadow;\n';
const VS = vertexGlsl => HEAD + vertexGlsl + /* glsl */`
in vec3 position; in vec4 aCover; in vec4 aLook; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec3 vPos, vN; out vec2 vWorld; out vec4 vCover; out float vWater, vAlt;
void main() { vec2 n = aLook.xy; vN = vec3(n.x, sqrt(max(0.0, 1.0 - dot(n, n))), n.y); vCover = aCover; vWater = aLook.z; vAlt = position.y; vWorld = position.xz; vPos = landCurve((modelMatrix * vec4(position, 1.0)).xyz); gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0); }`;
const FS = (glsl, quality) => HEAD + glsl + /* glsl */`
#define SLOPE ${(2 * STEEPEST).toFixed(1)}
in vec3 vPos, vN; in vec2 vWorld; in vec4 vCover; in float vWater, vAlt; layout(location = 0) out vec4 outColor; uniform sampler2DArray uLandDetail; uniform vec2 uLandOrigin;
uniform sampler2D uBackColour, uBackFine, uBackSlopes, uBackPages; uniform vec4 uBackBook, uBackBook2, uBackFrame;      // pages across and down in the book, pixels of a page, of its rim; west and north edge of the index (m), squares across and down
vec4 look(vec2 p, vec2 dx, vec2 dy, float period, float layer) { return textureGrad(uLandDetail, vec3(p / period, layer), dx / period, dy / period); }
void main() {
  vec3 N = normalize(vN), V = uLandCam - vPos; float dist = length(V); V /= dist; vec2 dx = dFdx(vWorld), dy = dFdy(vWorld), km = (vWorld - uBackFrame.xy) * 0.001; ivec2 at = ivec2(floor(km)); vec3 col; float ao = 1.0, snow, rock, wood, water;
  vec4 page = all(greaterThanEqual(at, ivec2(0))) && at.x < int(uBackFrame.z) && at.y < int(uBackFrame.w) ? floor(texelFetch(uBackPages, at, 0) * 255.0 + 0.5) : vec4(255.0);
  if (page.x < 254.5) {        // a page of the book: colour and slopes of this square kilometre
    float slot = uBackBook.z + 2.0 * uBackBook.w; vec2 size = uBackBook.xy * slot, uv = (page.xy * slot + uBackBook.w + fract(km) * uBackBook.z) / size, k = 0.001 * uBackBook.z / size; vec2 gx = dx * k, gy = dy * k; float reach = 6.0 / size.x; gx *= min(1.0, reach / max(length(gx), 1e-9)); gy *= min(1.0, reach / max(length(gy), 1e-9));      // never reads beyond the rim
    col = textureGrad(uBackColour, uv, gx, gy).rgb; vec3 s = textureGrad(uBackSlopes, uv, gx, gy).rgb; vec2 n = (s.xy * 255.0 - 128.0) / 127.0; N = vec3(n.x, sqrt(max(0.02, 1.0 - dot(n, n))), n.y); ao = s.z;
#ifndef LAND_MIRROR
    if (page.z < 254.5 && uBackBook2.x > 1.5) {      // the near hills have a second page, 6.25 m to the pixel
      slot = uBackBook2.z + 2.0 * uBackBook2.w; size = uBackBook2.xy * slot; uv = (page.zw * slot + uBackBook2.w + fract(km) * uBackBook2.z) / size; k = 0.001 * uBackBook2.z / size; gx = dx * k; gy = dy * k; reach = 12.0 / size.x; gx *= min(1.0, reach / max(length(gx), 1e-9)); gy *= min(1.0, reach / max(length(gy), 1e-9)); col = textureGrad(uBackFine, uv, gx, gy).rgb;
      float up = smoothstep(0.086, 0.060, dot(col, vec3(0.25, 0.65, 0.10))); if (up > 0.02 && dist < 16000.0) {      // a wood stands 20 m high: its edge is a wall, bright or dark by the side of the sun
        #define TOP(X, Y) smoothstep(0.086, 0.060, dot(textureGrad(uBackFine, uv + vec2(X, Y) * k * 9.0, gx, gy).rgb, vec3(0.25, 0.65, 0.10)))
        N = normalize(N - up * vec3(TOP(1.0, 0.0) - TOP(-1.0, 0.0), 0.0, TOP(0.0, 1.0) - TOP(0.0, -1.0)) * 0.9);
      }
    }
#endif
    float lum = dot(col, vec3(0.25, 0.65, 0.10)), grey = smoothstep(0.10, 0.04, (2.0 * col.g - col.r - col.b) / (col.r + col.g + col.b + 1e-4)); water = step(col.r * 1.45, col.b) * step(lum, 0.09); snow = smoothstep(0.38, 0.56, lum); wood = smoothstep(0.080, 0.062, lum) * (1.0 - water); rock = grey * (1.0 - snow) * (1.0 - wood) * (1.0 - water) * smoothstep(400.0, 900.0, vAlt);
  } else {                     // never seen from the lake: what the corners of the mesh say
    snow = vCover.z; rock = vCover.y; wood = vCover.x; water = step(0.5, vWater); col = mix(vec3(0.085, 0.118, 0.042), vec3(0.17, 0.16, 0.145), 0.7 * vCover.w); col = mix(col, vec3(0.030, 0.054, 0.019), wood); col = mix(col, vec3(0.24, 0.23, 0.215), rock); col = mix(col, vec3(0.78, 0.80, 0.83), snow); col = mix(col, vec3(0.03, 0.05, 0.055), water);
  }
#ifndef LAND_MIRROR
  vec2 w = vPos.xz + uLandOrigin; vec3 side = abs(N);
  // Ribs and gullies between the 25 m points of the height model; on steep faces they run down the slope with the height
  float wild = rock + 0.35 * snow; if (wild > 0.02) {
    vec2 q = w + vec2(0.35, 0.21) * vAlt, h = vec2(dFdx(vAlt), dFdy(vAlt)), qx = dx + vec2(0.35, 0.21) * h.x, qy = dy + vec2(0.35, 0.21) * h.y; vec4 a = look(q, qx, qy, 1024.0, 6.0), b = look(q, qx, qy, 256.0, 6.0); vec2 s = (a.gb - 0.5) * 1.6 + (b.gb - 0.5) * 1.4;
    N = normalize(N - vec3(s.x, 0.0, s.y) * wild * smoothstep(0.02, 0.20, 1.0 - N.y)); col *= mix(1.0, 0.35 + 0.65 * (a.r + b.r), rock * 0.8); ao *= mix(1.0, 0.55 + 0.45 * b.a, wild);
  }
  // Woods like those of the tiles (canopy in ground.js), so that no line shows where they meet: crowns from above, and from the side where it is steep
  if (wood > 0.02) {
    vec3 a = side * side * side; a /= a.x + a.y + a.z; vec4 t = look(w, dx, dy, 64.0, 5.0) * a.y; vec2 s = (t.gb - 0.5 * a.y) * SLOPE, h = vec2(dFdx(vAlt), dFdy(vAlt)) * 1.3; vec3 n = vec3(s.x, 0.0, s.y);
    if (a.x + a.z > 0.15) { bool e = a.x > a.z; vec4 q = look(vec2(e ? w.y : w.x, vAlt * 1.3), vec2(e ? dx.y : dx.x, h.x), vec2(e ? dy.y : dy.x, h.y), 64.0, 5.0); float m = a.x + a.z; t += q * m; s = (q.gb - 0.5) * SLOPE * m; n += e ? vec3(0.0, s.y, s.x) : vec3(s.x, s.y, 0.0); } else t /= a.y;
    col *= mix(1.0, mix(0.76, 1.0, smoothstep(0.25, 0.80, N.y)) * mix(1.0, 2.0 * t.r, 0.75), wood); N = normalize(N - n * (0.75 * wood)); ao *= mix(1.0, t.a, 0.85 * wood);
  }
#endif
  outColor = vec4(landHaze(landLight(col, N, vPos, ao, water > 0.5 ? 0.2 : 1.0, V), vPos), 1.0);
}`;
// Three masts that everybody knows from the lake. Real: place, foot and height (written into the file by tools/build_backdrop.py). The shapes are simple ones from memory, right in their proportions.
const TOWER_VS = vertexGlsl => HEAD + vertexGlsl + 'in vec3 position, normal, color; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; out vec3 vPos, vN, vC; void main() { vN = normal; vC = color; vPos = landCurve((modelMatrix * vec4(position, 1.0)).xyz); gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0); }';
const TOWER_FS = glsl => HEAD + glsl + 'in vec3 vPos, vN, vC; layout(location = 0) out vec4 outColor; void main() { vec3 V = normalize(uLandCam - vPos); outColor = vec4(landHaze(landLight(vC, normalize(vN), vPos, 1.0, 1.0, V), vPos), 1.0); }';
function towers(list) {
  const pos = [], nor = [], col = [], idx = [], GREY = [0.36, 0.36, 0.35], STEEL = [0.30, 0.31, 0.32], RED = [0.50, 0.035, 0.03], WHITE = [0.72, 0.72, 0.70];
  // a tube from a to b with radius ra, rb; closed at the top
  const tube = (a, b, ra, rb, c, n) => {
    const d = new THREE.Vector3().subVectors(b, a).normalize(), u = new THREE.Vector3(Math.abs(d.y) > 0.9 ? 1 : 0, Math.abs(d.y) > 0.9 ? 0 : 1, 0).cross(d).normalize(), v = new THREE.Vector3().crossVectors(d, u); const at = pos.length / 3;
    for (let k = 0; k <= n; k++) { const t = 2 * Math.PI * k / n, x = u.x * Math.cos(t) + v.x * Math.sin(t), y = u.y * Math.cos(t) + v.y * Math.sin(t), z = u.z * Math.cos(t) + v.z * Math.sin(t); for (const [p, r] of [[a, ra], [b, rb]]) { pos.push(p.x + x * r, p.y + y * r, p.z + z * r); nor.push(x, y, z); col.push(...c); } }
    for (let k = 0; k < n; k++) { const i = at + 2 * k; idx.push(i, i + 1, i + 2, i + 1, i + 3, i + 2); } const m = pos.length / 3; pos.push(b.x, b.y, b.z); nor.push(d.x, d.y, d.z); col.push(...c); for (let k = 0; k <= n; k++) { const i = at + 2 * k + 1; pos.push(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]); nor.push(d.x, d.y, d.z); col.push(...c); } for (let k = 0; k < n; k++) idx.push(m, m + 1 + k, m + 2 + k);
  };
  for (const { kind, x, y, z, h } of list) {
    const at = q => new THREE.Vector3(x, y + q, z), up = (q0, q1, r0, r1, c, n = 12) => tube(at(q0), at(q1), r0, r1, c, n), bands = (q0, q1, r0, r1, n) => { for (let k = 0; k < n; k++) up(q0 + (q1 - q0) * k / n, q0 + (q1 - q0) * (k + 1) / n, r0 + (r1 - r0) * k / n, r0 + (r1 - r0) * (k + 1) / n, (n - k) % 2 ? RED : WHITE, 8); };
    if (kind === 'television') { up(-5, 0.57 * h, 4.2, 2.9, GREY, 16); for (let k = 0; k < 6; k++) up((0.27 + 0.052 * k) * h, (0.27 + 0.052 * k) * h + 1.6, 6.4 - 0.25 * k, 6.4 - 0.25 * k, k % 2 ? WHITE : GREY, 16); bands(0.57 * h, h, 1.5, 0.5, 7); }
    else if (kind === 'lookout') { const leg = (q, k) => { const r = 5.4 - 4.2 * q / h, t = 2.094 * k + 0.4; return new THREE.Vector3(x + r * Math.cos(t), y + q, z + r * Math.sin(t)); }, H = 0.74 * h; for (let k = 0; k < 3; k++) { tube(leg(-3, k), leg(H, k), 0.34, 0.24, STEEL, 5); for (let q = 0; q < H - 1; q += H / 7) { tube(leg(q, k), leg(q + H / 7, k + 1), 0.14, 0.14, STEEL, 4); tube(leg(q + H / 7, k), leg(q + H / 7, k + 1), 0.14, 0.14, STEEL, 4); } } up(0.41 * h, 0.41 * h + 1.3, 4.4, 4.4, STEEL, 9); up(0, H, 0.9, 0.9, STEEL, 6); bands(H, h, 0.5, 0.25, 3); }
    else { up(-10, 0.18 * h, 9, 8, GREY, 12); up(0.18 * h, 0.62 * h, 2.6, 2.2, WHITE, 12); bands(0.62 * h, h, 2.0, 1.2, 5); }
  }
  const g = new THREE.BufferGeometry(); for (const [n, a] of [['position', pos], ['normal', nor], ['color', col]]) g.setAttribute(n, new THREE.BufferAttribute(new Float32Array(a), 3)); g.setIndex(idx); return g;
}
const DEPTH_VS = vertexGlsl => HEAD + vertexGlsl + 'in vec3 position; uniform mat4 modelMatrix, viewMatrix, projectionMatrix; void main() { gl_Position = projectionMatrix * viewMatrix * vec4(landCurve((modelMatrix * vec4(position, 1.0)).xyz), 1.0); }';
const DEPTH_FS = 'precision highp float; layout(location = 0) out vec4 o; void main() { o = vec4(1.0); }';

export class Backdrop {
  constructor(shared, variants, order, carry) { this.shared = shared; this.variants = variants; this.order = order; void carry; this.main = []; this.mirror = []; this.shade = []; this.triangles = 0; this.origin = { x: 0, z: 0 }; this.ready = Promise.resolve(); const none = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); none.needsUpdate = true; this.textures = [none]; this.own = { uLandDetail: { value: null }, uBackColour: { value: none }, uBackFine: { value: none }, uBackBook2: { value: new THREE.Vector4(1, 1, 160, 8) }, uBackSlopes: { value: none }, uBackPages: { value: none }, uBackBook: { value: new THREE.Vector4(1, 1, 80, 4) }, uBackFrame: { value: new THREE.Vector4(0, 0, 0, 0) } }; }
  load(url, roots) { return this.ready = this.#load(url, roots).catch(e => { if (!this.told) console.warn(`Land: no backdrop (${e.message})`); this.told = true; return null; }); }
  async #load(url, roots) {
    const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); const buffer = await r.arrayBuffer(), head = readHeader(buffer), s = head.sections.ground, raw = await readSection(buffer, head, 'ground'), { nv, ni } = s; let at = 0; const take = (T, n) => { at = (at + 3) & ~3; const a = new T(raw, at, n); at += n * T.BYTES_PER_ELEMENT; return a; };
    const A = take(Float32Array, nv), B = take(Float32Array, nv), C = take(Float32Array, nv), n = take(Int8Array, 2 * nv), cover = take(Uint8Array, nv), index = take(nv > 65535 ? Uint32Array : Uint16Array, ni);
    let mb = 0, mc = 0; for (let i = 0; i < nv; i += 7) { mb = Math.max(mb, Math.abs(B[i])); mc = Math.max(mc, Math.abs(C[i])); } const y = mc < mb ? C : B, z = mc < mb ? B : C;       // x, z, y like the tiles, or x, y, z: heights are the smaller numbers
    const flagged = cover.some(c => c & 128), inside = (px, pz) => { for (const q of roots) { let k = q; while (k && px >= k.x0 && px < k.x0 + k.size && pz >= k.z0 && pz < k.z0 + k.size) { if (k.exists) return true; const h = k.size / 2; k = k.kids?.[(px >= k.x0 + h ? 1 : 0) + (pz >= k.z0 + h ? 2 : 0)]; } } return false; };
    const pos = new Float32Array(3 * nv), look = new Int8Array(4 * nv), cov = new Uint8Array(4 * nv), hidden = new Uint8Array(nv); for (let i = 0; i < nv; i++) { const a = A[i], b = z[i], h = (!flagged || cover[i] & 128) && inside(a - EDGE, b - EDGE) && inside(a + EDGE, b - EDGE) && inside(a - EDGE, b + EDGE) && inside(a + EDGE, b + EDGE); hidden[i] = h ? 1 : 0; pos[3 * i] = A[i]; pos[3 * i + 1] = y[i] - (h ? UNDER : 0); pos[3 * i + 2] = z[i]; look[4 * i] = n[2 * i]; look[4 * i + 1] = n[2 * i + 1]; const c = cover[i] & 127; if (c >= 1 && c <= 4) cov[4 * i + c - 1] = 255; look[4 * i + 2] = c === COVER.water ? 127 : 0; }
    const keep = new index.constructor(ni); let k = 0, front = -1; for (let i = 0; i < ni; i += 3) { if (i === s.seen) front = k; const a = index[i], b = index[i + 1], c = index[i + 2]; if (hidden[a] && hidden[b] && hidden[c]) continue; keep[k++] = a; keep[k++] = b; keep[k++] = c; } if (this.dead) return null;
    const g = this.geometry = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aLook', new THREE.BufferAttribute(look, 4, true)); g.setAttribute('aCover', new THREE.BufferAttribute(cov, 4, true)); g.setIndex(new THREE.BufferAttribute(keep.slice(0, k), 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2e5); if (front < 0) front = k; this.triangles = front / 3; this.bytes = nv * 20 + (k + front) * 4;
    const lit = this.front = new THREE.BufferGeometry(); for (const n in g.attributes) lit.setAttribute(n, g.attributes[n]); lit.boundingSphere = g.boundingSphere; lit.setIndex(new THREE.BufferAttribute(keep.slice(0, front), 1));       // what the lake sees; the rest of the mountains only throws shadows
    if (head.sections.book) await this.#book(buffer, head); if (this.dead) return null;
    const S = this.shared, common = { glslVersion: THREE.GLSL3, side: THREE.DoubleSide }, u = { ...S.uniforms, ...this.own }; this.material = new THREE.RawShaderMaterial({ ...common, name: 'land backdrop', vertexShader: VS(S.vertexGlsl), fragmentShader: FS(S.glsl, S.quality), uniforms: u }); this.depth = new THREE.RawShaderMaterial({ ...common, name: 'land backdrop depth', vertexShader: DEPTH_VS(S.vertexGlsl), fragmentShader: DEPTH_FS, uniforms: u });
    const mesh = (m, key, far, geometry = lit) => { const o = new THREE.Mesh(geometry, this.variants.get(m, key)); o.tile = new Float32Array([1, 0, 1, 0, 0, 2, 0, far, 9]); o.frustumCulled = false; o.renderOrder = this.order; o.matrixAutoUpdate = false; return o; }; this.main = [mesh(this.material, 'solid', 1)]; this.mirror = [mesh(this.material, 'mirror', 0)]; this.shade = [mesh(this.depth, 'solid', 0, g)]; if (head.towers?.length) { this.high = towers(head.towers); this.mast = new THREE.RawShaderMaterial({ ...common, name: 'land masts', vertexShader: TOWER_VS(S.vertexGlsl), fragmentShader: TOWER_FS(S.glsl), uniforms: u }); this.main.push(mesh(this.mast, 'solid', 1, this.high)); this.mirror.push(mesh(this.mast, 'mirror', 0, this.high)); } this.setOrigin(this.origin.x, this.origin.z); return this;
  }
  // The book of pages: colour, slopes with open sky, and which page belongs to which square kilometre. Low and medium take it at half size.
  async #book(buffer, head) {
    const q = this.shared.quality, B = head.sections.book, half = q === 'high' ? 1 : 0.5, picture = async (name, srgb) => {
      const p = head.sections[name], opt = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }; let img = await createImageBitmap(new Blob([new Uint8Array(buffer, head.base + p.offset, p.length)], { type: p.type }), opt); if (half < 1 && srgb) { const small = await createImageBitmap(img, { ...opt, resizeWidth: Math.round(img.width * half), resizeHeight: Math.round(img.height * half), resizeQuality: 'medium' }); img.close(); img = small; }
      const t = new THREE.Texture(img); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.flipY = false; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = q === 'low' ? 2 : 8; t.needsUpdate = true; t.onUpdate = () => { img.close(); t.onUpdate = null; }; this.textures.push(t); this.bytes += img.width * img.height * 4 * 4 / 3; return t;
    };
    const G = q === 'low' ? null : head.sections.fine, [colour, slopes, list, fine] = await Promise.all([picture('book', true), picture('slopes', false), readSection(buffer, head, 'pages'), G && picture('fine', true)]), of = head.sections.pages.channels ?? 2, cells = new Uint8Array(4 * B.across * B.down).fill(255), from = new Uint8Array(list); for (let i = 0; i < cells.length / 4; i++) for (let c = 0; c < of; c++) cells[4 * i + c] = from[of * i + c];       // older files have no fine pages: two numbers for each square
    const index = new THREE.DataTexture(cells, B.across, B.down, THREE.RGBAFormat); index.unpackAlignment = 1; index.needsUpdate = true; this.textures.push(index); const u = this.own;
    u.uBackColour.value = colour; u.uBackSlopes.value = slopes; u.uBackPages.value = index; u.uBackBook.value.set(B.cols, B.rows, B.page, B.rim); if (fine) { u.uBackFine.value = fine; u.uBackBook2.value.set(G.cols, G.rows, G.page, G.rim); } u.uBackFrame.value.set(B.west, B.north, B.across, B.down);
  }
  setOrigin(x, z) { this.origin.x = x; this.origin.z = z; for (const o of [...this.main, ...this.mirror, ...this.shade]) { o.position.set(-x, 0, -z); o.updateMatrix(); o.updateMatrixWorld(true); } }
  dispose() { this.dead = true; for (const o of [...this.main, ...this.mirror]) o.removeFromParent(); this.geometry?.dispose(); this.front?.dispose(); this.material?.dispose(); this.depth?.dispose(); this.high?.dispose(); this.mast?.dispose(); for (const t of this.textures) t.dispose(); }
}
