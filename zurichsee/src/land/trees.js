// Trees, bushes and reeds. Where they stand, how high and wide they are, their kind and colour come from the tiles (surface model and aerial photo); their shapes are generated.
// Each tile is one instanced mesh of far pictures. Trees near the camera are taken over by real geometry, gathered every frame from all tiles into one mesh per model.
import * as THREE from 'three';
import { MODELS, buildModel, outline, modelFor } from './tree-models.js';
import { TreeAtlas, shapeGeometry } from './tree-bake.js';
import { nearShaders, farShaders, depthShaders, FULL } from './tree-glsl.js';

// near: where real trees end, close: where the finest ones end (m, for a tree of FULL and more; smaller ones earlier); band: share of the distance used for the cross-fade; most: instances per model and level
const TIERS = { low: { near: 60, close: 0, band: 0.2, most: 512 }, medium: { near: 100, close: 38, band: 0.18, most: 1024 }, high: { near: 150, close: 62, band: 0.16, most: 2048 } };
const CORNERS = Uint16Array.of(0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6, 5, 7, 6, 6, 7, 8, 7, 9, 8);
const CELLS = 8, ROW = 5;                        // cells along a tile's side; rows of the outline of a far picture
const LEAFY = [0.34, 0.32, 0.55, 0.60, 0.36, 0.36, 0.32, 0.42, 0.9, 0.8, 0.50, 0.30, 0.9, 0.24, 0.40, 0.42];     // how fast light dies in the crown, 1/m of the model's own size
const GAINS = [0.98, 0.83, 1.05, 1.03, 0.94, 1.86, 1.77, 1.07, 1.03, 1.03, 0.96, 0.81, 1.14, 0.77, 2.27, 1.05];       // leaf colour over the crown's colour in the photo, so that a wood is as bright as the canopy that ground.js paints further out (photo x 0.6); measured with calibModel(), see docs/dev/trees/NOTES.md
// Mean crown colour of each kind (sRGB). Photo colours are pulled towards it where they cannot be leaves: a roof, water or shadow in the picture under the crown.
const USUAL = [[74, 90, 50], [76, 92, 50], [46, 60, 40], [96, 110, 62], [74, 88, 50], [80, 96, 54], [86, 104, 56]];
export function crownColour(r, g, b, kind, out, at) {
  const u = USUAL[kind] ?? USUAL[0], lu = 0.3 * u[0] + 0.6 * u[1] + 0.1 * u[2], l = 0.3 * r + 0.6 * g + 0.1 * b + 1, k = clamp(l, lu * 0.68, lu * 1.40) / l, R = r * k, G = g * k, B = b * k, s = clamp(l, lu * 0.68, lu * 1.40) / lu, off = Math.max(0, R / G - 1.06, B / G - 0.80, 0.62 - R / G) + Math.max(0, 0.30 - B / G), t = clamp(off * 5, 0, 1);
  out[at] = R + (u[0] * s - R) * t; out[at + 1] = G + (u[1] * s - G) * t; out[at + 2] = B + (u[2] * s - B) * t;
}
const lin = v => Math.pow(v / 255, 2.2), clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function prepareModels(quality) {
  return MODELS.map((spec, index) => {
    const shape = buildModel(spec, 0), o = outline(spec, shape), low = Math.min(0, o.low) - 0.02 * o.top, high = o.top * 1.01, p = shape.p, wide = new Float32Array(ROW), rows = ROW - 1;
    const radii = []; for (let i = 0; i < shape.count; i++) { const r = Math.hypot(p[3 * i], p[3 * i + 2]), t = clamp((p[3 * i + 1] - low) / (high - low), 0, 1) * rows, k = Math.floor(t); wide[k] = Math.max(wide[k], r); if (k < rows) wide[k + 1] = Math.max(wide[k + 1], r); radii.push(r); }
    // Long cards (reeds, curtains of the willow) have no corners at the heights in between: walk along their edges.
    const I = shape.i, row = k => (p[3 * k + 1] - low) / (high - low) * rows; for (let e = 0; e < I.length; e++) { const a = I[e], b = I[e % 3 === 2 ? e - 2 : e + 1], ra = row(a), rb = row(b); for (let k = Math.max(0, Math.ceil(Math.min(ra, rb))); k <= Math.min(rows, Math.max(ra, rb)); k++) { const t = (k - ra) / (rb - ra || 1), r = Math.hypot(p[3 * a] + (p[3 * b] - p[3 * a]) * t, p[3 * a + 2] + (p[3 * b + 2] - p[3 * a + 2]) * t); if (r > wide[k]) wide[k] = r; } }
    radii.sort((a, b) => a - b); const eff = spec.kind === 2 ? spec.R : radii[Math.floor(radii.length * 0.90)];     // the radius that the surface model would measure
    return { spec, index, shape, light: quality === 'low' ? shape : buildModel(spec, 1), ...o, eff, wide: wide.map(w => w * 1.02), box: [o.r * 1.01, low, high, o.r * 1.02] };
  });
}

// Accepts the raw section with its header entry, or the arrays of treeArrays().
export function readTrees(section, tile) {
  if (section.x) return section; const buffer = section.buffer ?? section, n = section.nt ?? tile?.sections?.trees?.nt ?? tile?.nt, out = { nt: n }; let at = 0;
  for (const [k, T, m] of [['x', Uint16Array, n], ['z', Uint16Array, n], ['y', Uint16Array, n], ['h', Uint8Array, n], ['r', Uint8Array, n], ['kind', Uint8Array, n], ['seed', Uint8Array, n], ['rgb', Uint8Array, 3 * n]]) { at = (at + 3) & ~3; out[k] = new T(buffer, at, m); at += m * T.BYTES_PER_ELEMENT; } return out;
}

// The trees of one tile, sorted into cells, with what each needs to know about its neighbours.
class Grove {
  constructor(d, tile, trees) {
    this.x0 = tile.x0 ?? 0; this.z0 = tile.z0 ?? 0; this.level = tile.level ?? 0; const n = this.n = d.x.length, S = this.size = tile.size, rise = this.rise = tile.y1 - tile.y0; this.y0 = tile.y0 ?? 0; this.trees = trees; const cell = new Uint32Array(n), count = new Uint32Array(CELLS * CELLS + 1);
    for (let i = 0; i < n; i++) { const c = Math.min(CELLS - 1, d.x[i] * CELLS >> 16) + CELLS * Math.min(CELLS - 1, d.z[i] * CELLS >> 16); cell[i] = c; count[c + 1]++; } for (let c = 0; c < CELLS * CELLS; c++) count[c + 1] += count[c]; this.start = count.slice(); const at = count.slice();
    const place = this.place = new Uint16Array(n * 4), look = this.look = new Uint8Array(n * 4), more = this.more = new Uint8Array(n * 4);
    // Crowding: how much of the ground around is covered by crowns, and how high their tops reach. Trees inside a wood get little light from the side.
    const G = Math.max(4, Math.round(S / 10)), area = new Float32Array(G * G), tops = new Float32Array(G * G), ka = G / 65536, ky = rise / 65535; for (let i = 0; i < n; i++) { const g = (d.x[i] * ka | 0) + G * (d.z[i] * ka | 0), a = (d.r[i] * 0.1) ** 2 * 3.1; area[g] += a; tops[g] += a * (d.y[i] * ky + d.h[i] * 0.25); }
    for (let i = 0; i < n; i++) {
      const j = at[cell[i]]++, h = d.h[i] * 0.25, r = Math.max(0.3, d.r[i] * 0.1), gx = d.x[i] * ka | 0, gz = d.z[i] * ka | 0, foot = d.y[i] * ky, own = r * r * 3.1; let A = -own, T = -own * (foot + h), C = 0;
      for (let b = Math.max(0, gz - 1); b <= Math.min(G - 1, gz + 1); b++) for (let a = Math.max(0, gx - 1); a <= Math.min(G - 1, gx + 1); a++) { A += area[a + G * b]; T += tops[a + G * b]; C++; }
      const cover = clamp(A / (C * (S / G) ** 2) * 1.25, 0, 1), level = A > 1 ? T / A - foot : 0;
      place.set([d.x[i], d.z[i], d.y[i], d.h[i] << 8 | d.r[i]], 4 * j); crownColour(d.rgb[3 * i], d.rgb[3 * i + 1], d.rgb[3 * i + 2], d.kind[i], look, 4 * j); look[4 * j + 3] = modelFor(d.kind[i], h, r, d.seed[i]); more.set([d.seed[i], cover * 255, clamp(level / Math.max(h, 0.5) * 0.5, 0, 1) * 255, 0], 4 * j);
    }
    // Nearest first, seen from where the camera was when the tile came: the far side of a wood is then hidden before it is shaded. Tiles are always looked at from the lake, so one order lasts.
    const eye = trees.eye, x0 = eye.x - tile.x0, z0 = eye.z - tile.z0, far = 65535 / (Math.hypot(S, S) + Math.hypot(Math.max(0, -x0, x0 - S), Math.max(0, -z0, z0 - S))), keys = new Uint32Array(n), k = S / 65535, P = new Uint16Array(n * 4), L = new Uint8Array(n * 4), M = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) keys[i] = (Math.min(4095, Math.hypot(place[4 * i] * k - x0, place[4 * i + 1] * k - z0) * far >> 4) << 20) | i; keys.sort();
    for (let j = 0; j < n; j++) { const i = keys[j] & 0xFFFFF; for (let c = 0; c < 4; c++) { P[4 * j + c] = place[4 * i + c]; L[4 * j + c] = look[4 * i + c]; M[4 * j + c] = more[4 * i + c]; } }
    const g = new THREE.InstancedBufferGeometry(), at4 = (a, norm = true) => new THREE.InstancedBufferAttribute(a, 4, norm), c = new Float32Array(ROW * 8); for (let v = 0; v < ROW * 2; v++) c.set([v, tile.y0 ?? 0, S, rise], 4 * v);
    g.setAttribute('position', new THREE.BufferAttribute(c, 4)); g.setIndex(new THREE.BufferAttribute(CORNERS.slice(), 1)); g.setAttribute('aPlace', at4(P)); g.setAttribute('aLook', at4(L)); g.setAttribute('aMore', at4(M)); g.instanceCount = n; g.boundingSphere = new THREE.Sphere(new THREE.Vector3(S / 2, (tile.y0 ?? 0) + rise / 2 + 12, S / 2), Math.hypot(S * 0.72, rise / 2 + 20));
    const m = this.mesh = new THREE.Mesh(g, trees.far); m.name = 'trees'; g.addEventListener('dispose', () => trees.groves.delete(this));
  }
}

// One model at one level of detail with room for its instances.
class Stand {
  constructor(trees, model, detail, most) {
    this.count = 0; this.most = most; this.data = new Float32Array(most * 16); const g = shapeGeometry(detail ? model.light : model.shape), b = this.buffer = new THREE.InstancedInterleavedBuffer(this.data, 16).setUsage(THREE.DynamicDrawUsage); ['iPlace', 'iSize', 'iTint', 'iMore'].forEach((k, i) => g.setAttribute(k, new THREE.InterleavedBufferAttribute(b, 4, 4 * i)));
    const m = this.mesh = new THREE.Mesh(g, trees.near); m.name = `trees near ${model.spec.name} ${detail}`; m.frustumCulled = false; m.renderOrder = detail ? -510 : -520;      // before Land's own (-500): what is near hides the rest
     m.visible = false; m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
  }
  show() { const m = this.mesh, n = this.count; m.visible = n > 0; m.geometry.instanceCount = n; if (n) { const b = this.buffer; b.clearUpdateRanges(); b.addUpdateRange(0, n * 16); b.needsUpdate = true; } }
}

export class Trees {
  constructor(shared) {
    const q = this.quality = shared.quality ?? 'high', t = this.tier = { ...TIERS[q] }, t0 = performance.now(); this.shared = shared; this.groves = new Set(); this.eye = new THREE.Vector3(); this.time = 0; this.stats = { near: 0, close: 0, all: 0, ms: 0 };
    this.models = prepareModels(q); const t1 = performance.now(); this.atlas = new TreeAtlas(shared.renderer, q, this.models); this.startup = { models: +(t1 - t0).toFixed(1), pictures: +this.atlas.ms.toFixed(1) };
    const v4 = f => ({ value: this.models.map(m => new THREE.Vector4(...f(m))) }), own = this.uniforms = {
      uLeaf: { value: this.atlas.leaf.texture }, uView: { value: this.atlas.view.texture }, uTime: { value: 0 }, uWind: { value: new THREE.Vector3(0, -1, 3) }, uGains: { value: GAINS.slice() }, uNear: { value: new THREE.Vector4(0, 0, t.near, t.band) },
      uBoxes: v4(m => m.box), uCrowns: v4(m => [m.centre, m.half, m.eff, m.top]), uWoods: v4(m => [...m.spec.wood, LEAFY[m.index]]), uWide: { value: this.models.flatMap(m => [new THREE.Vector4(m.wide[0], m.wide[1], m.wide[2], m.wide[3]), new THREE.Vector4(m.wide[4], 0, 0, 0)]) },
    }, uniforms = { ...shared.uniforms, ...own }, vg = shared.vertexGlsl ?? 'vec3 landCurve(vec3 p) { return p; }\n';
    const make = (s, o = {}) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, ...s, uniforms, side: THREE.DoubleSide, alphaToCoverage: true, ...o });
    this.near = make(nearShaders(shared.glsl, vg)); this.material = this.far = make(farShaders(shared.glsl, vg)); this.depthMaterial = make(depthShaders(vg), { alphaToCoverage: false });
    this.object = new THREE.Group(); this.object.name = 'trees near'; this.stands = this.models.map(m => [q === 'low' ? null : new Stand(this, m, 0, t.most >> 1), q === 'low' ? new Stand(this, m, 0, t.most) : new Stand(this, m, 1, t.most)]); for (const s of this.stands.flat()) if (s) { this.object.add(s.mesh); }
    for (const m of this.models) { m.shape = m.light = null; } this.keys = new Uint32Array(16384); this.refs = new Array(16384); this._p = new THREE.Vector3(); this._f = new THREE.Vector3();
  }
  // section: arrays of treeArrays() or the raw section; tile: {size, x0, z0, y0, y1, ...}. The mesh is local to the tile's north-west corner, y above the lake.
  build(section, tile) { const d = readTrees(section, tile); if (!d.x.length) return null; const g = new Grove(d, tile, this); this.groves.add(g); return g.mesh; }

  update(dt, camera, shared = this.shared) {
    const t0 = performance.now(), t = this.tier, cam = this._p.setFromMatrixPosition(camera.matrixWorld), f = this._f.set(-camera.matrixWorld.elements[8], 0, -camera.matrixWorld.elements[10]), e = camera.projectionMatrix.elements; this.time += dt;
    const steep = Math.abs(camera.matrixWorld.elements[9]) > 0.6; f.normalize(); const reachX = Math.atan(1 / e[0]) * 1.08 + 0.06, cosX = steep || reachX > 1.5 ? -2 : Math.cos(reachX), wind = shared.wind; this.uniforms.uTime.value = this.time % 3600; if (wind) this.uniforms.uWind.value.set(Math.sin(wind.dir), -Math.cos(wind.dir), wind.speed);
    this.uniforms.uNear.value.set(cam.x, cam.z, t.near, t.band); for (const s of this.stands) { if (s[0]) s[0].count = 0; s[1].count = 0; } let n = 0, all = 0;
    if (!this.object.parent) for (const g of this.groves) if (g.mesh.parent) { let p = g.mesh; while (p.parent) p = p.parent; p.add(this.object); break; }
    for (const g of this.groves) {
      const m = g.mesh; if (!m.parent || !shown(m)) continue; all += g.n; const o = m.matrixWorld.elements; this.eye.set(cam.x - o[12] + g.x0, cam.y, cam.z - o[14] + g.z0); this.object.children[0].layers.mask === m.layers.mask || this.object.children.forEach(c => { c.layers.mask = m.layers.mask; }); const x0 = cam.x - o[12], z0 = cam.z - o[14], S = g.size, w = S / CELLS;
      if (x0 < -t.near || z0 < -t.near || x0 > S + t.near || z0 > S + t.near) continue;
      let finer = null; if (g.level) for (const f of this.groves) if (f.level < g.level && f.x0 >= g.x0 && f.z0 >= g.z0 && f.x0 < g.x0 + S && f.z0 < g.z0 + S && f.mesh.parent && shown(f.mesh)) (finer ??= []).push(f);      // both levels are there while they cross-fade
      const c0 = clamp((x0 - t.near) / w | 0, 0, CELLS - 1), c1 = clamp((x0 + t.near) / w | 0, 0, CELLS - 1), r0 = clamp((z0 - t.near) / w | 0, 0, CELLS - 1), r1 = clamp((z0 + t.near) / w | 0, 0, CELLS - 1), kx = S / 65535, P = g.place;
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) for (let i = g.start[r * CELLS + c], end = g.start[r * CELLS + c + 1]; i < end; i++) {
        const dx = P[4 * i] * kx - x0, dz = P[4 * i + 1] * kx - z0, d2 = dx * dx + dz * dz, h = (P[4 * i + 3] >> 8) * 0.25, reach = t.near * clamp(h / FULL, 0.35, 1); if (d2 > reach * reach || finer && within(finer, dx + cam.x - o[12] + g.x0, dz + cam.z - o[14] + g.z0)) continue;
        const d = Math.sqrt(d2), rad = (P[4 * i + 3] & 255) * 0.1 * 1.6; if (d > rad + 4 && dx * f.x + dz * f.z < cosX * d - rad) continue; if (n < 16384) { this.keys[n] = (Math.min(4095, d * 16 | 0) << 20) | n; this.refs[n++] = g; this.#keep(n - 1, i, d); }
      }
    }
    const K = this.keys.subarray(0, n); K.sort(); let close = 0, near = 0;
    for (let j = 0; j < n; j++) {
      const id = K[j] & 0xFFFFF, g = this.refs[id], i = this.index[id], d = this.far_[id], P = g.place, L = g.look, M = g.more, h = (P[4 * i + 3] >> 8) * 0.25, r = Math.max(0.3, (P[4 * i + 3] & 255) * 0.1), model = L[4 * i + 3], mm = this.models[model], small = clamp(h / FULL, 0.35, 1), end = t.near * small, fine = t.close * small, o = g.mesh.matrixWorld.elements;
      const out = smooth(end * (1 - t.band), end, d), mid = t.close ? smooth(fine * (1 - t.band), fine, d) : 1, kx = g.size / 65535, x = o[12] + P[4 * i] * kx, y = o[13] + g.y0 + P[4 * i + 2] / 65535 * g.rise, z = o[14] + P[4 * i + 1] * kx, turn = M[4 * i] / 255 * 6.2831853 * 3;
      for (let lod = 0; lod < 2; lod++) {
        const from = lod ? out : mid, to = lod ? mid : 1; if (to <= from) continue; const s = this.stands[model][lod]; if (!s || s.count >= s.most) continue; const D = s.data; let b = 16 * s.count++;
        D[b++] = x; D[b++] = y; D[b++] = z; D[b++] = turn; D[b++] = r / mm.eff; D[b++] = h / mm.top; D[b++] = from; D[b++] = to; D[b++] = LIN[L[4 * i]]; D[b++] = LIN[L[4 * i + 1]]; D[b++] = LIN[L[4 * i + 2]]; D[b++] = M[4 * i + 1] / 255; D[b++] = M[4 * i + 2] / 255 * 2 * h; D[b++] = model; D[b++] = h; D[b++] = M[4 * i] / 255; if (lod) near++; else close++;
      }
    }
    for (const s of this.stands) { s[0]?.show(); s[1].show(); } this.refs.fill(null, 0, n); const st = this.stats; st.near = near; st.close = close; st.all = all; st.ms = performance.now() - t0;
  }
  index = new Uint32Array(16384); far_ = new Float32Array(16384);
  #keep(id, i, d) { this.index[id] = i; this.far_[id] = d; }
  dispose() { this.groves.clear(); for (const s of this.stands.flat()) s?.mesh.geometry.dispose(); this.object.removeFromParent(); for (const m of [this.near, this.far, this.depthMaterial]) m.dispose(); this.atlas.dispose(); }
}
const LIN = Float32Array.from({ length: 256 }, (_, i) => lin(i)), smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const within = (list, x, z) => { for (const f of list) if (x >= f.x0 && z >= f.z0 && x < f.x0 + f.size && z < f.z0 + f.size) return true; return false; };
const shown = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
export const makeTrees = shared => new Trees(shared);
