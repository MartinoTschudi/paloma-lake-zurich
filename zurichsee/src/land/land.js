// Everything on land: chooses tiles, streams them in, fades between levels of detail, draws the far country in a depth range of its own, keeps the shadow maps up to date.
// Real data: whatever the tiles hold (shape, photo, houses, trees, boats). Generated: detail finer than the photo (ground.js) and the shapes made by houses.js, trees.js and things.js.
import * as THREE from 'three';
import { houseArrays, treeArrays, thingArrays } from './plt.js';
import { landGLSL, landVertexGLSL, makeLandUniforms, lightLand, ORIGIN_WRAP } from './light.js';
import { makeGround } from './ground.js';
import { LandShadow } from './shadow.js';
import { Photos, Feed, Stream } from './stream.js';
import { Backdrop } from './backdrop.js';
import { carve, below } from './carve.js';
import { target } from '../../../src/gpu/pass.js';
import { ask, linked } from '../app/early.js';

// reach: distance up to which level 0, 1, 2, 3 is shown (m), level 4 beyond; photo: px; layers: photos kept; bytes: vertex data kept; mirror: share of the reach in the mirror image; feed: ms a frame for sending data
const TIERS = {
  low: { reach: [260, 700, 1800, 4500], photo: 512, layers: 200, bytes: 110e6, mirror: 0.3, sharp: 2, feed: 1.2 },
  medium: { reach: [450, 1150, 2700, 6300], photo: 1024, layers: 256, bytes: 220e6, mirror: 0.33, sharp: 4, feed: 1.4 },
  high: { reach: [600, 1500, 3500, 8000], photo: 1024, layers: 384, bytes: 330e6, mirror: 0.33, sharp: 8, feed: 1.5 },
};
const FADE = 0.4;                            // s, cross-fade between two levels
const HOLD = 1.07;                           // a fine level stays until this much beyond its reach
const EARLY = 1.12, AHEAD = 6;               // tiles are asked for this much outside their reach, and for where the boat will be in so many seconds
const BUILD_MS = 2.0;                        // for making meshes from tile data, per frame; one step at least
const FAR_FROM = 1300;                       // m; tiles of level 2 and up beyond this are drawn in the far depth range
const FAR_NEAR = 400, FAR_FAR = 200000;      // m, that range
const MIRROR_SAMPLES = { low: 0, medium: 2, high: 4 };       // edge samples of the mirror image, as in lake-mirror.js; only for the rehearsal
const PART = 0.9;                            // the near country gets this much of the depth buffer, the far one the rest behind it: so both stand in one buffer, and what is hidden is never painted
const LAP = 0.5, WIDER = 60;                 // m: waves over the eye level that still count as "below the eye"; how far houses may reach past their tile
const FLOOR = 3;                             // m; deeper than any trough of the waves or the wake
const SMALL = 5000;                          // m; from here on a house is one pixel of the mirror image at most: there the ground, which has the roofs in its photo, stands for it
const KEEP = 90;                             // frames a tile stays after its last use, whatever happens
const LEVELS = 4;
const ORDER = { open: -2000, backdrop: -910, far: -900, turn: -800, again: -700, near: -500 };       // renderOrder; the sky is at -1000, boat and water at 0. open and turn: from here on the far, the near part of the depth buffer
const SECTIONS = { houses: houseArrays, trees: treeArrays, things: thingArrays };
const KINDS = 5;                              // with ground and piers
const wrapTo = (v, m) => ((v % m) + m) % m;

// ---- Variants of the materials: every main() gets a second one round it. The numbers of a tile travel in normalMatrix, which three.js sends with each object anyway:
// [0] size, y0, rise (m); [1] layer of the photo, shown from, shown up to (dither 0..1); [2] quarters shown in any case (bits), far depth range, level
const has = (src, name) => new RegExp(`\\buniform\\b[^;()]*\\b${name}\\b`).test(src), MAIN = /\bvoid\s+main\s*\(\s*(?:void)?\s*\)/;
function wrap(m, key) {
  const fade = key.includes('fade'), mirror = key.includes('mirror'), again = key === 'again', need = (src, list) => list.filter(([, n]) => !has(src, n)).map(([t, n]) => `uniform highp ${t} ${n};`).join(' ');
  const vs = m.vertexShader.replace(MAIN, 'void landMain()') + `
${need(m.vertexShader, [['mat3', 'normalMatrix'], ['mat4', 'projectionMatrix'], ...(fade ? [['mat4', 'viewMatrix'], ['mat4', 'modelMatrix'], ['vec3', 'cameraPosition']] : [])])}
${fade ? 'out highp vec2 vLandQ;' : ''}
void main() {
  landMain();${fade ? `
  { vec4 c = gl_Position; mat4 P = projectionMatrix; bool flat_ = P[2][3] == 0.0;       // back from the picture to the place on the ground, whatever the material did
    vec3 v = flat_ ? vec3((c.x - P[3][0]) / P[0][0], (c.y - P[3][1]) / P[1][1], (c.z - P[3][2]) / P[2][2]) : vec3((c.x + P[2][0] * c.w) / P[0][0], (c.y + P[2][1] * c.w) / P[1][1], -c.w); vLandQ = ((v * mat3(viewMatrix) + cameraPosition).xz - modelMatrix[3].xz) / normalMatrix[0].x; }` : ''}${mirror || again ? '' : `
  if (normalMatrix[2].y > 0.5) gl_Position.z = gl_Position.w * ${((FAR_FAR + FAR_NEAR) / (FAR_FAR - FAR_NEAR)).toFixed(9)} - ${(2 * FAR_FAR * FAR_NEAR / (FAR_FAR - FAR_NEAR)).toFixed(4)};`}
}`;
  const fs = fade ? m.fragmentShader.replace(MAIN, 'void landMain()') + `
${need(m.fragmentShader, [['mat3', 'normalMatrix']])}
in highp vec2 vLandQ;
void main() {
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); int mask = int(normalMatrix[2].x + 0.5); bool own = mask == 15;
  if (mask != 0 && !own) { vec2 e = vec2(${/ground/.test(m.name) ? '0.006' : '24.0 / normalMatrix[0].x'}); ivec2 a = ivec2(step(0.5, vLandQ - e)), b = ivec2(step(0.5, vLandQ + e)); own = ((mask >> (a.x + 2 * a.y) | mask >> (b.x + 2 * a.y) | mask >> (a.x + 2 * b.y) | mask >> (b.x + 2 * b.y)) & 1) == 1; }      // a little beyond the cut: there are no skirts along it, and no house may lose a wall
  if (n >= normalMatrix[1].z || (!own && n < normalMatrix[1].y)) discard; landMain();
}` : m.fragmentShader;
  const w = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, name: `${m.name || 'land'} ${key}`, vertexShader: vs, fragmentShader: fs, defines: { ...m.defines, ...(mirror ? { LAND_MIRROR: 1 } : {}), ...(fade ? { LAND_FADE: 1 } : {}) }, side: m.side, alphaToCoverage: m.alphaToCoverage && !mirror, depthTest: m.depthTest, depthWrite: m.depthWrite, polygonOffset: m.polygonOffset, polygonOffsetFactor: m.polygonOffsetFactor, polygonOffsetUnits: m.polygonOffsetUnits });
  w.uniforms = m.uniforms; w.userData = { ...m.userData }; if (m.userData.houses) w.userData.houses = { whole: w, fading: w };        // houses.js changes the data texture of each tile through this
  if (again) w.colorWrite = false; w.onBeforeRender = carry; return w;
}
// A copy that shares geometry and userData. Object3D.clone() would send userData through JSON.
function twin(o) { const u = o.userData; o.userData = {}; const c = o.clone(false); o.userData = c.userData = u; for (const k of o.children) c.add(twin(k)); return c; }
function carry(renderer, scene, camera, geometry, object) { object.normalMatrix.fromArray(object.tile); }
class Variants {
  constructor() { this.all = new Map(); }
  get(m, key) { let v = this.all.get(m); if (!v) this.all.set(m, v = {}); return v[key] ??= wrap(m, key); }
  dispose() { for (const v of this.all.values()) for (const k in v) v[k].dispose(); this.all.clear(); }
}

// One square of the quadtree. exists = there is a file for it; without one it only leads to its children.
class Node {
  constructor(L, i, j) { const S = 250 * 2 ** L; this.level = L; this.i = i; this.j = j; this.size = S; this.x0 = i * S; this.z0 = j * S; this.key = `${L}_${i}_${j}`; this.file = `t${L}_${i}_${j}.bin`; this.exists = false; this.y0 = 0; this.y1 = 50; this.kids = null; this.state = 'none'; this.split = 0; this.born = 0; this.used = 0; this.layer = -1; this.bytes = 0; this.parts = []; this.priority = 0; this.asked = -1; this.shown = 0; this.d = 0; this.triangles = 0; this.cast = -1; this.castMask = -1; }
}

export class Land {
  // base: URL of the folder tiles/. makers: {houses, trees, things} for tests, else the modules beside this one, which may be missing.
  constructor(renderer, { quality = 'high', base = new URL('../../tiles/', import.meta.url).href, makers = null } = {}) {
    this.renderer = renderer; this.quality = quality; const T = this.tier = { ...TIERS[quality] }; this.samples = quality === 'high' ? 4 : 2;        // edge samples of the main picture, as in main.js; only for the rehearsal
    this.base = base; this.object = new THREE.Group(); this.object.name = 'land'; this.mirrorObject = new THREE.Group(); this.mirrorObject.name = 'land mirrored'; this.bed = new THREE.Group(); this.bed.name = 'land under water';
    this.uniforms = makeLandUniforms(quality); const most = renderer.getContext().getParameter(renderer.getContext().MAX_ARRAY_TEXTURE_LAYERS); this.full = T.reach.slice(); this.reach = 1; if (T.layers > most) T.layers = most; this.photos = new Photos(renderer, T.photo, T.layers, T.sharp); Object.assign(this.uniforms, { uLandPhotos: { value: this.photos.map }, uSrgb: { value: this.photos.srgb }, uLandOrigin2: { value: new THREE.Vector4() } });
    this.shared = { quality, renderer, uniforms: this.uniforms, glsl: landGLSL(quality), vertexGlsl: landVertexGLSL, wind: null }; this.shade = new LandShadow(renderer, this.uniforms, quality); this.ground = makeGround(this.shared); this.variants = new Variants(); this.feed = new Feed(renderer, this.photos);
    this.origin = { x: 0, z: 0 }; this.nodes = new Map(); this.roots = []; this.arrived = []; this.building = null; this.listeners = []; this.frame = 0; this.view = { x: 0, y: 2, z: 0, vx: 0, vz: 0, fx: 0, fz: -1, known: false }; this.bytes = 0; this.wishes = []; this.missing = 1; this.bare = 1; this.opening = 0; this.tight = false; this.lights = false; this.errors = 0;
    this.stats = { tiles: 0, shown: 0, waiting: 0, triangles: 0, bytes: 0, sent: 0, feedMs: 0, buildMs: 0, chooseMs: 0 }; this.makers = {}; this._collect = (i, plan, out) => this.#casters(i, plan, out); this._move = { x: 0, z: 0, vx: 0, vz: 0 };
    // A dark floor FLOOR under the lake, 400 m round the camera, in about the colour the water has when one looks down into it. Water covers all of it, but along the edges of the boat, where the water is cut away by whole pixels, single samples look past it: they
    // used to show the pale sky below the horizon, or the bare bed. It costs nothing: the sky under it is not painted.
    const gl = renderer.getContext(), U = this.uniforms, corners = new THREE.BufferGeometry(), none = new THREE.BufferGeometry(); corners.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0, 1]), 3)); corners.setIndex([0, 1, 2, 2, 1, 3]); none.setAttribute('position', corners.attributes.position); none.setDrawRange(0, 0);
    this.floorMaterial = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, name: 'land floor', uniforms: { uLandEye: U.uLandEye, uLandSun: U.uLandSun, uLandSunColor: U.uLandSunColor, uLandSkyIrr: U.uLandSkyIrr }, vertexShader: `in vec3 position; uniform mat4 projectionMatrix, viewMatrix; uniform highp vec4 uLandEye; void main() { gl_Position = projectionMatrix * viewMatrix * vec4(uLandEye.x + 400.0 * position.x, ${(-FLOOR).toFixed(1)}, uLandEye.z + 400.0 * position.z, 1.0); }`,
      fragmentShader: 'precision highp float; uniform vec3 uLandSun, uLandSunColor, uLandSkyIrr; out vec4 o; void main() { o = vec4((uLandSkyIrr * 0.15 + (uLandSunColor * max(uLandSun.y, 0.0) + uLandSkyIrr) * vec3(0.008, 0.024, 0.023)) * 0.3183, 1.0); }' });
    this.floor = new THREE.Mesh(corners, this.floorMaterial); this.floor.name = 'floor under the lake'; this.floor.frustumCulled = false; this.floor.renderOrder = ORDER.near; this.#join(this.object, this.floor);
    // Two marks among the things drawn: nothing to see, but from there on depth goes to the far or to the near part of the buffer. The end of the picture sets it back, for the pictures that know no parts (mirror, bed, shadows).
    this.whole = () => gl.depthRange(0, 1); const mark = (order, from, to) => { const m = new THREE.Mesh(none, this.floorMaterial); m.name = 'mark'; m.frustumCulled = false; m.renderOrder = order; m.onBeforeRender = (_, scene) => { scene.onAfterRender = this.whole; gl.depthRange(from, to); }; this.#join(this.object, m); return m; }; this.marks = [mark(ORDER.open, PART, 1), mark(ORDER.turn, 0, PART)];
    this.stream = new Stream({ base, quality, prepare: !makers, size: T.photo, codec: this.photos.codec, onTile: (n, out) => { n.state = 'arrived'; n.out = out; this.arrived.push(n); }, onFail: (n, e) => { this.errors++; if (n.tries >= 3) console.warn(`Land: ${n.file} did not load (${e})`); } });
    this.backdrop = new Backdrop(this.shared, this.variants, ORDER.backdrop, carry); this.loaded = this.#load(makers);
  }
  async #load(makers) {
    const given = async (n, f) => { if (makers) return makers[n] ?? null; try { return (await import(`./${n}.js`))[f] ?? null; } catch (e) { console.warn(`Land: no ${n} (${e.message})`); return null; } };
    const list = ask(new URL('index.json', this.base).href).then(r => { if (!r.ok) throw new Error(`The map of the land did not load (${r.status}).`); return r.json(); }); list.catch(() => {}); const [houses, trees, things] = await Promise.all([given('houses', 'makeHouses'), given('trees', 'makeTrees'), given('things', 'makeThings')]);
    if (this.dead) return; for (const [n, make] of Object.entries({ houses, trees, things })) if (make) try { const m = this.makers[n] = make(this.shared); if (m.object) this.#join(this.object, m.object); } catch (e) { console.error(`Land: ${n} cannot be drawn: ${e.message}`); }
    this.#warm(); const index = await list; if (this.dead) return;
    this.#plant(index); if (index.backdrop !== 0) this.backdrop.own.uLandDetail.value = this.ground.detail.texture, this.backdrop.load(new URL('backdrop.bin', this.base).href, this.roots).then(m => { if (!m || this.dead) return; for (const o of m.main) this.#join(this.object, o); for (const o of m.mirror) this.#join(this.mirrorObject, o); this.#compile([...m.main, ...m.mirror, ...m.shade].map(o => o.material)); }); this.index = index;
  }
  // The quadtree from the list of tiles: [i, j, bytes, lowest, highest, number of the file, where in it]. Without the last two every tile has a file of its own. Missing parents are put in without a file.
  #plant(index) {
    const levels = index.levels ?? index, at = (L, i, j) => { const k = `${L}_${i}_${j}`; let n = this.nodes.get(k); if (!n) { this.nodes.set(k, n = new Node(L, i, j)); if (L < LEVELS) { const p = at(L + 1, Math.floor(i / 2), Math.floor(j / 2)); (p.kids ??= [null, null, null, null])[(i & 1) + 2 * (j & 1)] = n; } else this.roots.push(n); } return n; };
    for (let L = 0; L <= LEVELS; L++) for (const [i, j, bytes, y0, y1, pack, from] of levels[L] ?? []) { const n = at(L, i, j); n.exists = true; if (pack !== undefined) { n.file = index.packs[pack]; n.from = from; n.length = bytes; } if (y1 !== undefined) { n.y0 = y0; n.y1 = y1; } }
    this.stream.know([...this.nodes.values()]);
  }
  // New objects take the layers of the group they join, also when those change later: they share one Layers object.
  #join(group, o) { o.traverse(c => { c.layers = group.layers; }); group.add(o); }
  setOrigin(x, z) { this.origin.x = x; this.origin.z = z; this.#place(); }
  #place() {
    const { x, z } = this.origin, u = this.uniforms, d = Math.SQRT1_2; u.uLandOrigin.value.set(wrapTo(x, ORIGIN_WRAP), wrapTo(z, ORIGIN_WRAP)); u.uLandOrigin2.value.set(wrapTo((x + z) * d, ORIGIN_WRAP), wrapTo((x - z) * d, ORIGIN_WRAP), 0, 0); this.shade.setOrigin(x, z); this.backdrop.setOrigin(x, z);
    for (const n of this.nodes.values()) for (const p of n.parts) this.#put(n, p);
  }
  #put(n, p) { for (const o of [p.main, p.edge, p.mirror, p.again, p.bed, p.shade]) if (o) { o.position.set(n.x0 - this.origin.x, 0, n.z0 - this.origin.z); o.updateMatrix(); o.updateMatrixWorld(true); } }

  // ---- once a frame ----
  update(dt, camera, sky, boatState = null) {
    this.whole(); const t0 = this.drawn = performance.now(), v = this.view, e = camera.matrixWorld.elements, x = e[12] + this.origin.x, z = e[14] + this.origin.z; lightLand(this.uniforms, sky, camera); this.lights = true;
    if (boatState?.vel) { v.vx = boatState.vel[0]; v.vz = boatState.vel[2]; } else if (v.known && dt > 0) { const k = Math.min(1, dt * 3), a = (x - v.x) / dt, b = (z - v.z) / dt; if (Math.hypot(a, b) < 90) { v.vx += (a - v.vx) * k; v.vz += (b - v.vz) * k; } } v.x = x; v.y = e[13]; v.z = z; v.fx = -e[8]; v.fz = -e[10]; v.known = true; const b = this._move; b.x = boatState?.pos ? boatState.pos[0] : x; b.z = boatState?.pos ? boatState.pos[2] : z; b.vx = v.vx; b.vz = v.vz;
    this.#choose(dt, false); this.stats.chooseMs = performance.now() - t0; this.#supply(BUILD_MS, this.tier.feed); this.shared.wind = this.wind ?? this.shared.wind; for (const k in this.makers) this.makers[k].update?.(dt, camera, this.shared);
  }
  // sky: the light. now: finish at once, however long it takes (behind the start screen).
  shadows(sky, dt = 1 / 60, now = false) { if (this.index && this.lights && !this.dead) this.shade.update(dt, sky.sunDir, this._move, this._collect, now); }

  #distance(n, x, z) { const dx = Math.max(n.x0 - x, 0, x - n.x0 - n.size), dz = Math.max(n.z0 - z, 0, z - n.z0 - n.size); return Math.sqrt(dx * dx + dz * dz); }
  #choose(dt, jump) {
    if (!this.index) return; this.frame++; this.pass = jump ? 1 : dt / FADE; this.wishes.length = 0; this.missing = 0; this.bare = 0; const st = this.stats; st.shown = 0; st.triangles = 0; for (const n of this.lit ??= []) n.shown = 0; const lit = this.lit; this.lit = this.spareLit ?? []; this.spareLit = lit; this.lit.length = 0;
    for (const r of this.roots) this.#visit(r, dt, jump, true); for (const r of this.roots) this.#show(r, 2, true); this.#split(); for (const n of this.lit) this.#dress(n); for (const r of this.roots) this.#mirror(r);
    for (const n of lit) if (n.shown !== this.frame) this.#hide(n); lit.length = 0; if (!this.opening) { this.wishes.sort((a, b) => a.priority - b.priority); this.stream.want(this.wishes); } this.#evict(); this.#relax(); st.tiles = this.nodesReady ?? 0; st.waiting = this.wishes.length + this.stream.running.size + this.arrived.length + (this.building ? 1 : 0); st.bytes = this.bytes + this.photos.bytes;
  }
  #ask(n, priority, needed) {
    n.used = this.frame; if (needed && n.state !== 'ready' && !(n.state === 'failed' && n.tries >= 3)) this.missing++; if (n.asked === this.frame) { n.priority = Math.min(n.priority, priority); return; } n.asked = this.frame; n.priority = priority;
    if (n.state === 'failed' && performance.now() > n.retry) n.state = 'none'; if (n.state === 'none') this.wishes.push(n);
  }
  #gone(k) { return !k || (k.state === 'failed' && k.tries >= 3); }          // no file, or it cannot be had
  #covered(k) { return this.#gone(k) || (k.exists ? k.state === 'ready' : k.kids.every(q => this.#covered(q))); }
  #within(k) { return this.#covered(k) || !!k.kids?.every(q => this.#within(q)); }       // the same, also by still finer ones: prepare() leaves out the levels in between
  // Decides how fine a square is to be and moves its cross-fade on. split: 0 = shown itself, 1 = shown by its children.
  #visit(n, dt, jump, may) {
    const v = this.view, L = n.level, d = n.d = this.#distance(n, v.x, v.z); if (!n.exists) { n.split = 1; for (const k of n.kids) if (k) this.#visit(k, dt, jump, may); return; }
    const reach = L ? this.tier.reach[L - 1] : 0, soon = Math.min(d, this.#distance(n, v.x + v.vx * AHEAD, v.z + v.vz * AHEAD)), fine = n.kids && d < reach * (n.split > 0 ? HOLD : 1), next = n.kids && soon < reach * EARLY, behind = (n.x0 + n.size / 2 - v.x) * v.fx + (n.z0 + n.size / 2 - v.z) * v.fz < -n.size ? 0.6 : 0, own = L < LEVELS ? this.tier.reach[L] : 2 * this.tier.reach[3];
    if (next || fine) for (const k of n.kids) if (k && (!k.exists || k.split === 0)) this.#wish(k, (fine ? 0 : 1) + behind, fine);       // one that is split already asks for itself, without haste
    if (fine && n.split === 0) for (const k of n.kids) if (k) this.#foresee(k);
    const all = fine && n.kids.every(k => this.#covered(k)); if (!fine) this.#ask(n, d / own + behind - 1, true); else if (!all && n.split === 0) this.#ask(n, d / own + behind + 0.2, false); else if (d > reach * 0.8 || d >= reach * this.tier.mirror * 0.9) this.#ask(n, (n.split > 0 ? 0.5 : 2) + d / own, false);
    let to = all ? 1 : 0; if (to === 0 && n.split > 0 && n.state !== 'ready') to = n.split; if (!may && to > n.split) to = 0; if (to < n.split && n.kids.some(k => k && k.exists && k.split > 0)) to = n.split;
    if (to !== n.split) { const was = n.split; n.split = jump || n.state !== 'ready' ? to : to > n.split ? Math.min(to, n.split + dt / FADE) : Math.max(to, n.split - dt / FADE); if (n.split === 0) this.#fold(n); if ((was < 0.5) !== (n.split < 0.5)) this.shade.touch(n.x0, n.z0, n.x0 + n.size, n.z0 + n.size); }
    if (n.split > 0) for (const k of n.kids) if (k) this.#visit(k, dt, jump, n.split === 1);
  }
  // Below a square that is shown itself nothing counts as split: a square split since an earlier visit, itself never fetched (prepare() leaves out the levels in between), would not ask for itself, and all the land there stayed coarse for good.
  #fold(n) { if (n.kids) for (const k of n.kids) if (k && (k.split > 0 || !k.exists)) { if (k.exists) k.split = 0; this.#fold(k); } }
  #wish(k, p, needed) { if (k.exists) this.#ask(k, p + this.#distance(k, this.view.x + this.view.vx * 2, this.view.z + this.view.vz * 2) / this.tier.reach[k.level], needed); else for (const q of k.kids) if (q) this.#wish(q, p, needed); }
  // What will be wanted once the tiles in between are there: asked for now, after them, instead of level by level.
  #foresee(n) { if (!n.kids) return; const d = this.#distance(n, this.view.x, this.view.z); if (d < this.tier.reach[n.level - 1]) for (const k of n.kids) if (k) { this.#wish(k, 0.5, true); this.#foresee(k); } }
  // Hands the choice on to the meshes. upTo: dither share left by the parent.
  #show(n, upTo, fresh) {
    if (!n.exists) { for (const k of n.kids) if (k) this.#show(k, upTo, fresh); return; }
    if (n.state === 'ready') {
      let whole = 0; if (n.split > 0) for (let q = 0; q < 4; q++) if (this.#gone(n.kids[q])) whole |= 1 << q;       // where there is no finer tile this one stays
      if (n.split < 1 || whole) { if (fresh) { if (n.born < 1) n.born = Math.min(1, n.born + this.pass); } else n.born = 1; const t = n.numbers; t[4] = n.split; t[5] = fresh && n.born < 1 ? Math.min(upTo, n.born) : upTo; t[6] = whole; n.shown = this.frame; this.lit.push(n); }
    }
    else if (n.split === 0 && !this.#gone(n)) this.bare++;
    if (n.split > 0) for (const k of n.kids) if (k) this.#show(k, n.split < 1 && n.state === 'ready' ? n.split : upTo, n.state !== 'ready' && fresh);
  }
  // Which tiles are far, and which of those have to be drawn again, as mere depth, among the near ones: that is what can hide something drawn later. For the lake it is only what reaches down below the eye.
  // In full only those that may stand in front of a part of a near tile, or whose houses may reach into one. By circles round the squares: a few too many, never one too few.
  // The second part is looked at again when a tile has changed, else every eighth picture: the boat makes two metres in that time, and the circles are 60 m too wide.
  #split() {
    const v = this.view, near = this.nearby ??= []; let news = this.frame % 8 === 0;
    for (const n of this.lit) {
      const t = n.numbers, cut = t[4] === 1 && t[5] >= 1 && t[6] === n.holes; let d = n.d; if (cut) { const h = n.size / 2; d = 1e9; for (let q = 0; q < 4; q++) if (n.holes >> q & 1) { const x = n.x0 + (q & 1) * h - v.x, z = n.z0 + (q >> 1) * h - v.z, dx = Math.max(x, 0, -x - h), dz = Math.max(z, 0, -z - h); d = Math.min(d, Math.sqrt(dx * dx + dz * dz)); } }
      const far = n.level >= 2 && d > FAR_FROM * (n.far ? 0.95 : 1); if (far !== n.far || cut !== n.cutOn || n.last !== this.frame - 1) news = true; n.far = far; n.cutOn = cut; n.gap = d; n.last = this.frame;
    }
    if (!news) return; near.length = 0;
    for (const n of this.lit) { const h = n.size / 2, x = n.x0 + h - v.x, z = n.z0 + h - v.z, r = h * 1.4143 + WIDER, D = Math.max(Math.sqrt(x * x + z * z), 1e-3); n.ux = x / D; n.uz = z / D; n.sin = Math.min(1, r / D); n.cos = Math.sqrt(1 - n.sin * n.sin); n.end = D + r; if (!n.far && n.end > FAR_FROM * 0.95) near.push(n); }
    for (const n of this.lit) if (n.far) { n.full = false; for (const m of near) if (m.end > n.gap && (n.sin === 1 || m.sin === 1 || n.cos * m.cos < n.sin * m.sin || n.ux * m.ux + n.uz * m.uz > n.cos * m.cos - n.sin * m.sin)) { n.full = true; break; } }
  }
  #dress(n) {
    const t = n.numbers, from = t[4], upTo = t[5], whole = t[6], fading = from > 0 || upTo < 1, far = n.far, st = this.stats, eye = Math.max(this.view.y, 0) + LAP; t[7] = far ? 1 : 0; st.shown++; n.used = this.frame;
    const cast = from < 0.5 ? 15 : whole; n.cast = this.frame; n.castMask = cast; const s = n.shade; s[4] = cast === 15 ? 0 : 1; s[5] = 2; s[6] = cast === 15 ? 0 : cast;
    for (const p of n.parts) {
      const cut = p.list && n.cutOn, on = (!p.near || n.d < p.near) && !(cut && !p.cut), soft = fading && !cut; if (p.bed) p.bed.visible = on && from < 0.5 && n.d < 700;
      if (cut !== p.cutOn) { p.cutOn = cut; if (p.cut) { p.main.geometry = cut ? p.cut.inner : p.whole; if (p.again) p.again.geometry = cut ? p.cut.again : p.wholeAgain; } }
      p.main.visible = on && !(cut && !p.cut.count); if (p.edge) p.edge.visible = on && cut; if (p.again) { const l = cut ? p.cut : p.list, show = on && far && (n.full || l?.low < eye); p.again.visible = show; if (show) p.again.geometry.setDrawRange(0, n.full ? Infinity : below(l.steps, eye)); } if (!on) continue; st.triangles += cut ? p.cut.triangles : p.triangles;
      if (p.fading !== soft) { p.fading = soft; for (const m of p.meshes) m.material = this.variants.get(m.plain, soft ? 'fade' : 'solid'); } if (p.far !== far) { p.far = far; for (const m of p.meshes) m.renderOrder = far ? ORDER.far : ORDER.near; if (p.edge) p.edge.renderOrder = far ? ORDER.far : ORDER.near; }
    }
  }
  #hide(n) { for (const p of n.parts) for (const o of [p.main, p.edge, p.again, p.bed]) if (o) o.visible = false; }
  // The mirror image is blurred by the waves: coarser tiles do, without fading.
  #mirror(n) {
    const on = m => { for (const p of n.parts) if (p.mirror) p.mirror.visible = m && !(p.kind === 'houses' && n.d > SMALL); }; let deep = !n.exists;
    if (n.exists) { const fine = n.kids && n.d < this.tier.reach[n.level - 1] * this.tier.mirror && n.kids.every(k => this.#within(k)); deep = fine || n.state !== 'ready'; if (n.state === 'ready') { on(!deep); if (!deep) n.used = this.frame; } }
    if (n.kids) for (const k of n.kids) if (k) { if (deep) this.#mirror(k); else this.#mirrorOff(k); }
  }
  #mirrorOff(n) { if (n.state === 'ready') { let was = false; for (const p of n.parts) if (p.mirror?.visible) { p.mirror.visible = false; was = true; } if (was) n.mirrored = false; } if (n.kids) for (const k of n.kids) if (k) this.#mirrorOff(k); }
  #casters(i, plan, out) {
    if (i === 3) { for (const o of this.backdrop.shade) out.push({ object: o, triangles: this.backdrop.triangles }); return; }
    for (const n of this.nodes.values()) if (n.state === 'ready' && n.cast === this.frame && n.castMask && this.shade.hits(plan, n.x0, n.low, n.z0, n.x0 + n.size, n.high, n.z0 + n.size)) { n.held = this.frame + 60; for (const p of n.parts) if (p.shade && (i < 2 || p.kind === 'ground')) { const cut = p.list && n.castMask === n.holes; if (cut && !p.cut) continue; for (const m of p.shades) { m.material = this.variants.get(m.plain, n.castMask === 15 ? 'solid' : 'fade'); if (p.cut) m.geometry = cut ? p.cut.all : p.whole; } out.push({ object: p.shade, triangles: cut ? p.cut.triangles : p.triangles }); } }
  }

  // ---- from the file to the chip ----
  #supply(buildMs, feedMs) {
    const t0 = performance.now(), st = this.stats; do { if (!this.building) { let k = -1; for (let i = 0; i < this.arrived.length; i++) if (k < 0 || this.arrived[i].priority < this.arrived[k].priority) k = i; if (k < 0) break; const n = this.arrived[k]; if (!this.photos.free.length) this.#evict(true); if (!this.photos.free.length) { if (!this.opening) this.#squeeze(); else if (!this.stream.running.size && !this.stream.queue.length) this.tight = true; break; } this.arrived.splice(k, 1); this.building = { n, steps: this.#steps(n) }; } if (this.building.steps.next().done) this.building = null; } while (performance.now() - t0 < buildMs);
    st.buildMs = performance.now() - t0; st.sent = this.feed.run(feedMs); st.feedMs = this.feed.ms;
  }
  *#steps(n) {
    const out = n.out, h = out.head, items = []; n.out = null; n.state = 'building'; n.layer = this.photos.free.pop(); n.bytes = 0; n.parts = []; const rise = h.y1 - h.y0; n.numbers = new Float32Array([n.size, h.y0, rise, n.layer, 0, 2, 0, 0, n.level]); n.reflect = n.numbers.slice(); n.shade = n.numbers.slice(); n.low = out.ground?.y0 ?? h.y0; n.high = h.y1; n.holes = 0; if (n.kids) for (let q = 0; q < 4; q++) if (!n.kids[q]) n.holes |= 1 << q; n.tile = { key: n.key, level: n.level, i: n.i, j: n.j, size: n.size, x0: n.x0, z0: n.z0, y0: h.y0, y1: h.y1 };
    const sphere = new THREE.Sphere(new THREE.Vector3(n.size / 2, (n.low + n.high) / 2, n.size / 2), Math.hypot(n.size, n.size, n.high - n.low) / 2);
    for (const k of ['ground', 'piers']) if (out[k]) {
      const m = out[k], list = carve(m.index, { at: m.place, stride: 4, kx: 1 / 65535, ky: rise / 65535, y0: h.y0, from: n.level >= 2 ? -1 : m.dry, holes: n.holes, rim: 0.006 }), g = new THREE.BufferGeometry(); g.setDrawRange(0, list.seen); g.setAttribute('aPlace', new THREE.BufferAttribute(m.place, 4, true)); g.setAttribute('aLook', new THREE.BufferAttribute(m.look, 4)); g.setIndex(new THREE.BufferAttribute(m.index, 1)); g.boundingSphere = sphere; const mesh = new THREE.Mesh(g, this.ground.material); let bed = null;
      if (n.level <= 1 && (k === 'piers' || m.dry < m.ni)) { const w = new THREE.BufferGeometry(); w.attributes = g.attributes; w.index = g.index; w.boundingSphere = sphere; if (k === 'ground') w.setDrawRange(m.dry, m.ni - m.dry); bed = new THREE.Mesh(w, this.ground.material); }
      this.#part(n, k, mesh, this.ground.material, this.ground.depthMaterial, items, list.seen / 3, bed, list); out[k] = null; yield;
    }
    for (const k in SECTIONS) if (out.sections[k] && this.makers[k]) {
      const s = out.sections[k], maker = this.makers[k]; let o = null; try { const arrays = s.ready ?? SECTIONS[k](s.buffer, s.head); arrays.head = s.head; if (k === 'things') n.things = this.#things(arrays, n, s.head.nq); o = maker.build(arrays, n.tile); } catch (e) { if (!this.told?.[k]) { (this.told ??= {})[k] = true; console.error(`Land: ${k} of ${n.key}: ${e.stack || e.message}`); } }
      if (o) { let tris = 0; o.traverse(c => { if (c.isMesh) { c.geometry.boundingSphere ??= sphere; tris += (c.geometry.index?.count ?? c.geometry.attributes.position?.count ?? 0) / 3 * (c.geometry.isInstancedBufferGeometry ? Math.min(c.geometry.instanceCount, 1e6) : 1); } }); const g = o.geometry, P = k === 'houses' && o.isMesh && g.index && g.attributes.position?.array, list = P?.length ? carve(g.index.array, { at: P, stride: 3, kx: 1 / n.size, from: n.level >= 2 ? -1 : g.index.count, holes: n.holes, rim: 24 / n.size }) : null; this.#part(n, k, o, maker.material, maker.depthMaterial, items, tris, null, list); } out.sections[k] = null; yield;
    } else if (k === 'things' && out.sections[k]) { const s = out.sections[k]; n.things = this.#things(thingArrays(s.buffer, s.head), n, s.head.nq); }
    n.cuts = out.cuts ?? null; this.bytes += n.bytes; n.triangles = n.parts.reduce((a, p) => a + p.triangles, 0);
    this.feed.add({ owner: n, items, photo: out.photo ?? null, layer: n.layer, done: () => { n.state = 'ready'; n.born = 0; this.nodesReady = (this.nodesReady ?? 0) + 1; for (const p of n.parts) { this.#enter(p); this.#slim(p); } this.shade.touch(n.x0, n.z0, n.x0 + n.size, n.z0 + n.size); if (n.level === 0) this.#tell('add', n); } });
  }
  // The same geometry up to five times: in the picture, again as mere depth when far, in the mirror, in the water, in the shadow maps.
  // list: what carve() found out about the triangles; only for parts that are one mesh.
  #part(n, kind, main, material, depth, items, triangles, bed, list = null) {
    const meshes = [], ownShade = [], p = { kind, main, meshes, shades: ownShade, triangles, near: main.userData.near ?? 0, fading: null, far: null, mirror: null, again: null, bed, shade: null, list, cut: null, cutOn: false, edge: null, whole: main.geometry ?? null, wholeAgain: null, more: [] }, V = this.variants, copy = (o, use) => { const c = twin(o), src = [], dst = []; let any = false; o.traverse(q => src.push(q)); c.traverse(q => dst.push(q)); dst.forEach((q, i) => { if (!q.isMesh) return; if (use(q, src[i])) any = true; else q.removeFromParent(); }); return any ? c : null; };
    const dir = (o, fn) => { o.traverse(q => { if (q.isMesh) fn(q); }); return o; }, own = m => (m && m !== material ? m : material);
    if (main.userData.mirror !== false) p.mirror = copy(main, (q, s) => { if (s.userData.mirror === false) return false; q.material = V.get(own(s.material), 'mirror'); q.tile = n.reflect; q.renderOrder = ORDER.near; return true; });
    if (depth && main.userData.shadow !== false) p.shade = copy(main, (q, s) => { if (s.userData.shadow === false) return false; q.plain = depth; q.material = V.get(depth, 'solid'); q.tile = n.shade; q.frustumCulled = false; ownShade.push(q); return true; });
    if (depth && n.level >= 2 && (kind === 'ground' || kind === 'houses')) p.again = copy(main, q => { q.material = V.get(depth, 'again'); q.tile = n.numbers; q.renderOrder = ORDER.again; return true; });
    if (kind === 'things' && n.level <= 1) p.bed = copy(main, (q, s) => { q.material = V.get(own(s.material), 'solid'); q.tile = n.reflect; return true; }); else if (bed) dir(bed, q => { q.material = V.get(material, 'solid'); q.tile = n.reflect; });
    dir(main, q => { q.plain = own(q.material); q.material = V.get(q.plain, 'solid'); q.tile = n.numbers; meshes.push(q); const g = q.geometry; if (!g.userData.items && !g.userData.taken) { g.userData.taken = true; n.bytes += this.feed.adopt(g); items.push(...g.userData.items); g.userData.items = null; } });
    if (list) {
      const g = main.geometry, use = (index, from, count, box) => { const c = new THREE.BufferGeometry(); c.attributes = g.attributes; c.index = index; c.setDrawRange(from, count); c.boundingSphere = box ?? g.boundingSphere; p.more.push(c); return c; }, c = list.cut; if (p.again) { p.wholeAgain = use(g.index, 0, Infinity); dir(p.again, q => { q.geometry = p.wholeAgain; }); }
      if (c) {      // the same corners with the second list. Its sphere is wider by what the curve of the earth takes from the height
        const index = new THREE.BufferAttribute(c.index, 1), b = c.box, m = n.size, box = new THREE.Box3(new THREE.Vector3(b[0] * m, b[1], b[2] * m), new THREE.Vector3(b[3] * m, b[4], b[5] * m)).getBoundingSphere(new THREE.Sphere()); box.radius += 40; const count = c.index.length - c.edge;
        p.cut = { inner: use(index, c.edge, count, box), all: use(index, 0, Infinity), again: p.again ? use(index, 0, Infinity, box) : null, count, steps: c.steps, low: c.low, triangles: c.index.length / 3 }; n.bytes += this.feed.adopt(p.cut.all); items.push(...p.cut.all.userData.items); p.cut.all.userData.items = null;
        if (c.edge) { p.edge = twin(main); dir(p.edge, q => { q.geometry = use(index, 0, c.edge, box); q.material = V.get(own(q.plain), 'fade'); q.tile = n.numbers; }); }
      }
    }
    for (const o of [main, p.edge, p.mirror, p.again, p.bed, p.shade]) if (o) { o.visible = o === p.shade; o.traverse(q => { q.matrixAutoUpdate = false; }); } n.parts.push(p); this.#put(n, p);
  }
  // The chip has the corners now: the copies on the page go (up to 330 MB at high). What has to be read again later (houses, trees, things) is kept by its maker.
  #slim(p) { const g = o => { for (const a of [o.index, ...Object.values(o.attributes)]) { const d = a?.isInterleavedBufferAttribute ? a.data : a; if (d?.isGLBufferAttribute) d.array = null; } }; p.main.traverse(q => { if (q.isMesh) g(q.geometry); }); for (const o of p.more) g(o); }
  #enter(p) { this.#join(this.object, p.main); if (p.edge) this.#join(this.object, p.edge); if (p.again) this.#join(this.object, p.again); if (p.mirror) this.#join(this.mirrorObject, p.mirror); if (p.bed) this.#join(this.bed, p.bed); }
  #things(a, n, count) { const k = n.size / 65535, o = { n: count, x: new Float64Array(count), z: new Float64Array(count), heading: new Float32Array(count), len: new Float32Array(count), kind: a.kind.slice(), seed: a.seed.slice() }; for (let i = 0; i < count; i++) { o.x[i] = n.x0 + a.x[i] * k; o.z[i] = n.z0 + a.z[i] * k; o.heading[i] = a.heading[i] / 256 * 2 * Math.PI; o.len[i] = a.len[i] / (a.kind[i] === 3 ? 4 : 10); } return o; }
  // Solid things at the water line, for LakeMap.addObstacles: walls and jetties as thin lines, boats as capsules along their keel.
  #segments(n) {
    const out = [], c = n.cuts, t = n.things; if (c) for (let i = 0; i < c.length; i += 5) out.push({ x0: c[i], z0: c[i + 1], x1: c[i + 2], z1: c[i + 3], r: 0.05, kind: c[i + 4] === 2 ? 'wall' : 'jetty' });
    if (t) for (let i = 0; i < t.n; i++) { const k = t.kind[i], len = t.len[i], buoy = k === 4 || k === 5, r = buoy ? (k === 4 ? 0.3 : 0.15) : Math.min(0.17 * len + 0.25, 2.6), h = buoy ? 0 : Math.max(0, len / 2 - r), sx = Math.sin(t.heading[i]) * h, sz = -Math.cos(t.heading[i]) * h; out.push({ x0: t.x[i] - sx, z0: t.z[i] - sz, x1: t.x[i] + sx, z1: t.z[i] + sz, r, kind: buoy ? 'post' : 'boat' }); } return out;
  }
  // cb('add' | 'remove', key, {things, piers, segments}): the finest tiles as they come and go. things: arrays in world metres; segments: {x0, z0, x1, z1, r, kind} in world metres.
  onTile(cb) { this.listeners.push(cb); for (const n of this.nodes.values()) if (n.level === 0 && n.state === 'ready') cb('add', n.key, this.#payload(n)); }
  #payload(n) { return n.payload ??= { things: n.things ?? null, piers: n.cuts ?? null, segments: this.#segments(n) }; }
  #tell(what, n) { if (this.listeners.length) { const p = this.#payload(n); for (const f of this.listeners) f(what, n.key, p); } n.payload = null; }
  // No room although everything is in use: every level reaches a little less far, so that some tiles can go. Better a coarser hill than a hole. Once there is room for more than the next step needs, it grows again.
  #reach(k) { this.reach = Math.min(1, k); if (this.reach > 0.99) this.reach = 1; this.tier.reach = this.full.map(r => r * this.reach); this.squeezed = this.frame + KEEP + 30; }
  #relax() { if (this.reach === 1 || this.frame < this.squeezed) return; this.squeezed = this.frame + KEEP + 30; let n = 0; for (const t of this.nodes.values()) if (t.state === 'ready' && t.used >= this.frame - 1) n++; if (n < 0.7 * this.photos.layers) this.#reach(this.reach / 0.9); }
  #squeeze() { if (this.frame < (this.squeezed ?? 0)) return; this.#reach(this.reach * 0.9); if (this.reach < 0.95) console.info(`Land: short of memory, reach now ${Math.round(100 * this.reach)} %`); }
  // Forgets the tiles that have been out of use longest when room gets short. must: a new tile waits for a place, so one that has only just gone out of use may go too.
  #evict(must = false) {
    let guard = 24; while (guard-- && (this.photos.free.length < 6 || this.bytes > this.tier.bytes || must)) {
      let old = null; for (const n of this.nodes.values()) if (n.state === 'ready' && (must ? n.used < this.frame - 1 : Math.max(n.used, n.held ?? 0) < this.frame - KEEP) && n.shown !== this.frame && (!old || n.used < old.used)) old = n; if (!old) return; this.#forget(old); if (must) return;
    }
  }
  // three.js deletes only the buffers it has drawn with. Of a tile that was never in sight the rest would lie on the chip until the page tidies up some day.
  #free(p) {
    const all = new Set([p.whole, ...p.more]), gl = this.feed.gl; for (const o of [p.main, p.bed]) o?.traverse(q => { if (q.isMesh) all.add(q.geometry); });
    for (const g of all) if (g) { g.dispose(); for (const a of [g.index, ...Object.values(g.attributes)]) { const d = a?.isInterleavedBufferAttribute ? a.data : a; if (d?.isGLBufferAttribute) gl.deleteBuffer(d.buffer); } }
  }
  #forget(n) {
    if (n.level === 0) this.#tell('remove', n); this.feed.drop(n); for (const p of n.parts) { this.shade.drop(p.shade); for (const o of [p.main, p.edge, p.again, p.mirror, p.bed]) o?.removeFromParent(); this.#free(p); } n.parts = []; if (n.layer >= 0) this.photos.free.push(n.layer); n.layer = -1; this.bytes -= n.bytes; n.bytes = 0; n.state = 'none'; if (n.split < 1) { n.split = 0; this.#fold(n); } n.born = 0; n.things = n.cuts = n.payload = null; this.nodesReady--;
  }

  // For the time behind the start screen: fetches what will be on show at a place in the end, and nothing else: the levels in between, which serve while driving, follow later.
  // Pictures of another place may go on meanwhile, as long as there is room for the photos of both. When there is none left and all the rest has arrived, `tight` asks the game to hold its picture still for a moment: only what is no longer drawn can be let go of.
  // onProgress(0..1). A later call takes over from an earlier one.
  async prepare(x, z, onProgress = () => {}) {
    const mine = this.opening = this.calls = (this.calls ?? 0) + 1; let most = 1;
    try {
      await this.loaded; this.#reach(1); this.squeezed = 0;
      while (!this.dead && this.opening === mine) {
        if (performance.now() - (this.drawn ?? -1e9) > 100) this.frame++; const wishes = []; let left = 0; for (const r of this.roots) left += this.#cut(r, x, z, wishes);
        wishes.sort((a, b) => a.priority - b.priority); this.stream.want(wishes); this.#supply(12, 12); this.#rehearse(); most = Math.max(most, left); onProgress(1 - left / most); if (!left) break; await new Promise(r => setTimeout(r, 4));
      }
      if (this.opening !== mine) return; await this.backdrop.ready; await this.warming; if (this.dead || this.opening !== mine) return; this.#rehearse(); this.frame++; for (const r of this.roots) this.#cut(r, x, z, null);
      // Lay the tiles out for this place at once: only those of the present frame throw shadows, and shadows(now) comes before the next update(). Without it the maps are drawn empty and stay so until the boat has gone far enough.
      const v = this.view, was = { ...v }; Object.assign(v, { x, y: 2, z, vx: 0, vz: 0 }); this.#choose(0, true); if (was.known) Object.assign(v, was); Object.assign(this._move, { x, z, vx: 0, vz: 0 });
    } finally { if (this.opening === mine) { this.opening = 0; this.tight = false; } }
  }
  // The squares that make up the picture at a place once everything is there, and its mirror image. wishes: those that are not are added to it, and their number is returned. null: switches over to this state at once. glass: the mirror image reaches down to here.
  #cut(n, x, z, wishes, glass = true) {
    const d = this.#distance(n, x, z), reach = n.level ? this.tier.reach[n.level - 1] : 0, fine = !n.exists || n.kids && d < reach, deep = !n.exists || fine && d < reach * this.tier.mirror; let left = 0, own = !fine;
    if (fine) for (const k of n.kids) if (this.#gone(k)) own = true; else left += this.#cut(k, x, z, wishes, glass && deep); if (!wishes) { n.split = fine ? 1 : 0; n.born = 1; if (!fine) this.#fold(n); }
    if (!own && (deep || !glass) || !n.exists || this.#gone(n)) return left; n.used = this.frame; if (n.state === 'ready') return left; if (n.state === 'failed' && performance.now() > n.retry) n.state = 'none';
    if (n.state === 'none') { n.priority = d / 1e4 + (own ? 0 : 1); wishes?.push(n); } return left + 1;
  }
  // Drivers build the last part of a program at its first real draw, for the very format of the picture: 100 ms and more in the middle of a drive. So every variant draws one real tile here, one pixel large, into pictures of the same format as
  // the game's: each kind of thing as soon as there is one, so that the driver works while the other tiles are still on their way. Only where it is drawn at all: houses take half a second each time, and none stands in the water.
  #rehearse() {
    const seen = this.rehearsed ??= new Set(), picks = {}; if (!this.warmed || seen.size === KINDS) return; for (const n of this.nodes.values()) if (n.state === 'ready') for (const p of n.parts) if (!seen.has(p.kind)) picks[p.kind] ??= [n, p]; if (!Object.keys(picks).length) return;
    const R = this.renderer, V = this.variants, scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1e4, 1e4), auto = R.autoClear, was = R.getRenderTarget(); scene.matrixWorldAutoUpdate = false;
    const draw = (keys, samples) => {
      scene.clear(); for (const k in picks) { const [n, p] = picks[k], t = Float32Array.from(n.numbers); if (keys[0] === 'mirror' ? !p.mirror : !samples && (k === 'houses' || k === 'trees')) continue; t[4] = 0; t[5] = 0.5; t[6] = 0; t[7] = 0; for (const key of keys) for (const q of p.meshes) { const again = key === 'again', m = again ? (n.level >= 0 && (k === 'ground' || k === 'houses') ? (k === 'ground' ? this.ground : this.makers.houses).depthMaterial : null) : q.plain; if (!m) continue; const c = new q.constructor(q.geometry, V.get(m, key)); c.userData = q.userData; c.tile = t; c.frustumCulled = false; scene.add(c); } }
      const T = target(8, 8, { samples, depthBuffer: true }); R.setRenderTarget(T); R.autoClear = false; R.clear(); R.render(scene, cam); T.dispose();
    };
    draw(['solid', 'fade', 'again'], this.samples); draw(['mirror'], MIRROR_SAMPLES[this.quality]); draw(['solid'], 0); R.setRenderTarget(was); R.autoClear = auto; scene.clear(); for (const k in picks) seen.add(k);
  }
  // Hands all shader programs to the driver at once, on dummies: it works on several of them side by side while the tiles are on their way.
  #warm() {
    const V = this.variants, all = [this.floorMaterial]; for (const m of [this.ground, ...Object.values(this.makers)]) { for (const k of ['solid', 'fade', 'mirror']) all.push(V.get(m.material, k)); if (m.depthMaterial) for (const k of ['solid', 'fade', ...(m === this.ground || m === this.makers.houses ? ['again'] : [])]) all.push(V.get(m.depthMaterial, k)); }
    for (const m of Object.values(this.makers)) m.object?.traverse(o => { if (o.material) all.push(o.material); });        // what a maker draws itself near the boat: at low it may first be needed far into the drive
    this.#compile(new Set(all)).then(() => { this.warmed = true; });
  }
  #compile(materials) { const scene = new THREE.Scene(), g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)); for (const m of materials) { const o = new THREE.Mesh(g, m); o.tile = new Float32Array(9); scene.add(o); } return this.warming = Promise.all([this.warming, linked(this.renderer, scene)]); }
  // True when everything the present place needs is on show.
  get ready() { return !!this.index && this.frame > 0 && this.bare === 0 && this.missing === 0; }
  dispose() {
    this.dead = true; this.stream.dispose(); for (const n of this.nodes.values()) if (n.parts.length) { this.feed.drop(n); for (const p of n.parts) this.#free(p); }
    this.nodes.clear(); this.arrived.length = 0; for (const k in this.makers) this.makers[k].dispose?.(); this.variants.dispose(); this.ground.dispose(); this.shade.dispose(); this.photos.dispose(); this.backdrop.dispose(); this.marks[0].geometry.dispose(); this.floor.geometry.dispose(); this.floorMaterial.dispose(); for (const g of [this.object, this.mirrorObject, this.bed]) { g.clear(); g.removeFromParent(); }
  }
}
export { landGLSL, landShadowGLSL, landVertexGLSL } from './light.js';
