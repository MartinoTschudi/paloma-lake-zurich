// Houses: real shapes, generated facades. facade-data.js turns a section into a mesh, facade-glsl.js draws it, facade-styles.js holds the looks.
// One draw call per tile, one material for all: what the shader has to know of each wall lies in ONE texture that all tiles share, and every vertex carries the address of its record.
// The section can be prepared in a worker (prepareHouses there, buffers by transferables) and handed to build() as it is.
import * as THREE from 'three';
import { prepareHouses, transferables, DATA_WIDTH } from './facade-data.js';
import { VERTEX, FRAGMENT, DEPTH_VERTEX, DEPTH_FRAGMENT } from './facade-glsl.js';
import { random } from './facade-styles.js';
export { prepareHouses, transferables };

const TIER = { low: 0, medium: 1, high: 2 };
const LAMPS = 0.045;                 // radiance of a white wall in a lit room when it is dark outside: some 150 cd/m2, where a white card in the sun is 5
const DUSK_LAMPS = 2.8;              // so much brighter they are drawn while there is still light in the sky, or nobody would see them. CHOSEN, not measured
const LIGHTS_ON = [2.6, 0.4];        // irradiance outside (a sunny noon has 15) at which the first and the last lamps go on
const DARK = 0.06;                   // irradiance at which it is dark
const NOISE = 256;                   // texels
const ROWS = { low: 5632, medium: 6656, high: 8192 };    // rows of records at the start (16 kB each): Zürich needs 4750 at low. When they run out all of them are sent again
const MORE = { low: 512, medium: 512, high: 0 };         // rows added then; 0: doubled

// Tileable noise: r fine grain, g clouds of all sizes, b upright streaks, a clouds again (another seed). One texture with mips replaces most arithmetic and filters itself.
function noiseTexture() {
  const n = NOISE, out = new Uint8Array(n * n * 4), r = random(1972);
  const value = (fx, fy) => { const g = new Float32Array(fx * fy); for (let i = 0; i < g.length; i++) g[i] = r(); return (x, y) => { const X = x / n * fx, Y = y / n * fy, i = Math.floor(X), j = Math.floor(Y); let a = X - i, b = Y - j; a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b); const at = (p, q) => g[(q % fy) * fx + p % fx]; return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b; }; };
  const layers = { r: [[128, 128, 0.6], [64, 64, 0.4]], g: [[4, 4, 0.34], [8, 8, 0.26], [16, 16, 0.18], [32, 32, 0.12], [64, 64, 0.10]], b: [[9, 1, 0.30], [23, 2, 0.30], [59, 3, 0.24], [113, 5, 0.16]], a: [[5, 5, 0.34], [11, 11, 0.27], [23, 23, 0.21], [51, 51, 0.18]] };
  Object.values(layers).forEach((list, c) => { const f = list.map(([x, y, w]) => [value(x, y), w]), v = new Float32Array(n * n); let lo = 9, hi = -9; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { let s = 0; for (const [g, w] of f) s += g(x, y) * w; v[y * n + x] = s; lo = Math.min(lo, s); hi = Math.max(hi, s); } for (let i = 0; i < v.length; i++) out[4 * i + c] = 255 * (v[i] - lo) / (hi - lo); });
  const t = new THREE.DataTexture(out, n, n, THREE.RGBAFormat, THREE.UnsignedByteType); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 2; t.needsUpdate = true; return t;
}

// The texture of records. Every tile gets a run of whole rows; only those rows go to the chip. The copy kept here serves when the texture has to grow.
const ROW = DATA_WIDTH * 4;          // numbers in one row
class Records {
  constructor(uniform, rows, more = 0) { this.more = more; this.uniform = uniform; this.rows = 0; this.data = new Uint32Array(0); this.free = []; this.#grow(rows); }
  #grow(rows) {
    const data = new Uint32Array(rows * ROW), old = this.texture; data.set(this.data); this.give(this.rows, rows - this.rows); this.data = data; this.rows = rows;
    const t = this.texture = new THREE.DataTexture(data, DATA_WIDTH, rows, THREE.RGBAIntegerFormat, THREE.UnsignedIntType); t.internalFormat = 'RGBA32UI'; t.needsUpdate = true; this.uniform.value = t; this.whole = true; t.onUpdate = () => { this.whole = false; }; old?.dispose();
  }
  // First row of a run that holds these numbers.
  take(numbers, rows) {
    let f = this.free.find(q => q[1] >= rows); if (!f) { this.#grow(this.rows + Math.max(this.more || this.rows, rows)); f = this.free.find(q => q[1] >= rows); }
    const at = f[0]; f[0] += rows; f[1] -= rows; if (!f[1]) this.free.splice(this.free.indexOf(f), 1); this.data.set(numbers, at * ROW);
    if (!this.whole) { for (let r = 0; r < rows; r++) this.texture.addUpdateRange((at + r) * ROW, ROW); this.texture.needsUpdate = true; } return at;
  }
  give(at, rows) {
    if (!rows) return; const f = this.free; let i = f.findIndex(q => q[0] > at); if (i < 0) i = f.length; f.splice(i, 0, [at, rows]);
    if (f[i + 1] && at + rows === f[i + 1][0]) { f[i][1] += f[i + 1][1]; f.splice(i + 1, 1); } if (i && f[i - 1][0] + f[i - 1][1] === at) { f[i - 1][1] += f[i][1]; f.splice(i, 1); }
  }
  get used() { return this.rows - this.free.reduce((a, q) => a + q[1], 0); }
  dispose() { this.texture.dispose(); this.texture.image.data = this.data = null; }
}

// shared: {quality, uniforms, glsl, vertexGlsl} of the land renderer (light.js). It brings the sky, landLight, landHaze, landShadow and landCurve.
export function makeHouses(shared) {
  const quality = shared.quality ?? 'high', noise = noiseTexture(), night = shared.uniforms.uNight, uniforms = { ...shared.uniforms, uHouseNoise: { value: noise }, uHouseData: { value: null }, uNight: night ?? { value: 0 }, uLamp: { value: LAMPS } }, records = new Records(uniforms.uHouseData, ROWS[quality], MORE[quality]);
  const precision = 'precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D; precision highp sampler2DArray; precision highp sampler2DArrayShadow;\n', vertex = s => s.replace('LAND_VERTEX', () => shared.vertexGlsl);
  const tier = `#ifdef LAND_MIRROR\n#define TIER 0\n#else\n#define TIER ${TIER[quality]}\n#endif\n`;       // the waves blur the mirror image: no rooms, no curtains
  const material = new THREE.RawShaderMaterial({ name: 'houses', glslVersion: THREE.GLSL3, uniforms, vertexShader: vertex(VERTEX), fragmentShader: precision + tier + shared.glsl + FRAGMENT });
  const depthMaterial = new THREE.RawShaderMaterial({ name: 'houses, depth', glslVersion: THREE.GLSL3, uniforms, vertexShader: vertex(DEPTH_VERTEX), fragmentShader: DEPTH_FRAGMENT, side: THREE.DoubleSide }), live = new Set();
  return {
    material, depthMaterial, uniforms, records,
    // section: the arrays of plt.js (houseArrays), or what prepareHouses made of them in a worker. tile: {level, i, j, size, x0, z0, y0, y1}.
    // The mesh belongs at the tile's north-west corner in x and z; its heights are already heights above the lake.
    build(section, tile) {
      const p = section.facade ? section : prepareHouses(section, tile, { quality }); if (!p.index.length) return null;
      const g = new THREE.BufferGeometry(), at = records.take(p.data, p.rows), base = at * DATA_WIDTH, face = p.face; if (base) for (let i = 0; i < face.length; i++) face[i] += base;       // the kind stands in the top four bits, the address below
      g.setAttribute('position', new THREE.BufferAttribute(p.position, 3)); g.setAttribute('normal', new THREE.BufferAttribute(p.normal, 4, true)); g.setAttribute('aUvn', new THREE.BufferAttribute(p.uvn, 4)); g.setAttribute('aFace', new THREE.BufferAttribute(face, 1)); g.setIndex(new THREE.BufferAttribute(p.index, 1));
      const b = p.box; g.boundingBox = new THREE.Box3(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5])); g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(g, material); mesh.name = 'houses'; mesh.userData.bytes = p.position.byteLength + p.normal.byteLength + p.uvn.byteLength + face.byteLength + p.index.byteLength + p.data.byteLength;
      const rows = p.rows, free = () => { records.give(at, rows); live.delete(g); g.removeEventListener('dispose', free); }; g.addEventListener('dispose', free); live.add(g); return mesh;
    },
    // One lamp after the other goes on as the day fades: read off the light itself, so that a dark afternoon counts too. Whoever puts uNight (0..1) into the shared uniforms decides for himself.
    update() {
      const u = shared.uniforms, s = u.uLandSunColor.value, e = u.uLandSkyIrr.value, up = Math.max(0, u.uLandSun.value.y), day = Math.max(1e-6, 0.25 * (e.r + s.r * up) + 0.62 * (e.g + s.g * up) + 0.13 * (e.b + s.b * up));
      if (!night) uniforms.uNight.value = Math.min(1, Math.max(0, Math.log(LIGHTS_ON[0] / day) / Math.log(LIGHTS_ON[0] / LIGHTS_ON[1]))); uniforms.uLamp.value = LAMPS * Math.min(DUSK_LAMPS, Math.max(1, Math.sqrt(day / DARK)));
    },
    dispose() { for (const g of [...live]) g.dispose(); for (const x of [material, depthMaterial, noise, records]) x.dispose(); },
  };
}
