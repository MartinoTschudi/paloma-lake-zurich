// The runabout itself: loads the model, sorts it into a few draw calls, moves its joints and keeps track of what is wet.
// 'medium' and 'low' draw boat-light.glb with the shaders of lite.js, 'high' draws it with those of materials.js. From near by (driver's seat, lens at
// the water line) 'high' takes the full boat.glb instead: from the chase camera its 546,000 triangles are smaller than the pixels, look the same as the
// 127,000 of the light file and only cost. The full file comes in the background once the game runs. Shadow map, hull under water and mirror image
// come from boat-proxy.glb at every quality: `proxy`, one draw call of 19,000 triangles.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FAMILY, ROW, makeMaterials, makeUniforms, makePropDisc, WET_STATIONS, WET_Z0, WET_Z1 } from './materials.js';
import { JOINTS, makeLite, makeProxyMaterial, makeDepthMaterial } from './lite.js';

const DEG = Math.PI / 180;
const LEVER_AHEAD = 50 * DEG, LEVER_ASTERN = 38 * DEG;   // stops of the throttle lever
const ROD_RATIO = 0.5646;                                 // how far the tilt rod swings for each radian the leg tilts
const DIAL_RAD_PER_RPM = 4.712 * DEG / 100, DIAL_MIN = 400, DIAL_MAX = 6000;   // printed 4 to 60 (x100); the needle rests on 4
const TEMP_WARM = -62 * DEG;                              // swing of the temperature needle once the engine is warm (estimate)
const STERN = 2.35;   // z of the transom's foot
const DRY_SECONDS = 40, SHED_SECONDS = 2.2;               // a film on gelcoat runs off in seconds, what clings dries in under a minute
const FULL_FILE = new URL('../../assets/boat.glb', import.meta.url).href;
const FULL_BELOW = 4.0, LIGHT_ABOVE = 4.4;                // m that the picture is high at the nearest point of the boat: the full model below, the light one above (2.0 and 2.2 mm a pixel at full Retina size)
const SLICE_MS = 1.5;                                     // for unpacking the full model, per picture
const BLADES_FROM = 0.05;   // m from the propeller's axis: what reaches further out is a blade, the rest is the hub
const X_AXIS = new THREE.Vector3(1, 0, 0), Y_AXIS = new THREE.Vector3(0, 1, 0);

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const ease = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const near = (now, to, dt, seconds) => now + (to - now) * (1 - Math.exp(-dt / seconds));

// All primitives of one node that share a shader become one mesh. The file stores positions as 16-bit integers with a scale on the mesh
// node; they are unpacked here so that the shaders can use `position` directly as metres in the node's own axes.
// A generator, so that the work can be spread over many pictures: it pauses after every few thousand points.
const reader = a => { const d = a.isInterleavedBufferAttribute ? a.data : a, t = d.array; return { t, step: a.isInterleavedBufferAttribute ? d.stride : a.itemSize, from: a.isInterleavedBufferAttribute ? a.offset : 0, unit: !a.normalized ? 1 : t instanceof Int16Array ? 1 / 32767 : t instanceof Uint8Array ? 1 / 255 : t instanceof Int8Array ? 1 / 127 : t instanceof Uint16Array ? 1 / 65535 : 1 }; };
function* merging(meshes) {
  let nv = 0, ni = 0; for (const m of meshes) { nv += m.geometry.attributes.position.count; ni += m.geometry.index.count; }
  const pos = new Float32Array(nv * 3), nor = new Int16Array(nv * 4), light = new Uint8Array(nv * 4), broad = new Int8Array(nv * 4), kind = new Uint8Array(nv * 4), index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni); let v = 0, i = 0, done = 0;
  for (const m of meshes) {
    const a = m.geometry.attributes, s = m.scale.x, t = m.position, id = FAMILY[m.userData.surface].id, n = a.position.count, ix = m.geometry.index.array, P = reader(a.position), N = reader(a.normal), C = reader(a.color), far = a._broad, F = far && reader(far), ps = s * P.unit, ns = N.unit * 32767, cs = C.unit * 255, four = a.color.itemSize > 3;
    for (let k = 0; k < n; k++) {
      const q = v + k, p = P.from + k * P.step, r = N.from + k * N.step, c = C.from + k * C.step; pos[3 * q] = P.t[p] * ps + t.x; pos[3 * q + 1] = P.t[p + 1] * ps + t.y; pos[3 * q + 2] = P.t[p + 2] * ps + t.z;
      for (let e = 0; e < 3; e++) { nor[4 * q + e] = Math.round(N.t[r + e] * ns); light[4 * q + e] = Math.round(C.t[c + e] * cs); } light[4 * q + 3] = four ? Math.round(C.t[c + 3] * cs) : 255; kind[4 * q] = id;
      if (far) for (let e = 0; e < 4; e++) broad[4 * q + e] = F.t[F.from + k * F.step + e]; else for (let e = 0; e < 3; e++) broad[4 * q + e] = Math.round(nor[4 * q + e] / 258);
      if ((++done & 4095) === 0) yield;
    }
    for (let k = 0; k < ix.length; k++) index[i + k] = ix[k] + v; v += n; i += ix.length; yield;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true));
  g.setAttribute('light', new THREE.BufferAttribute(light, 4, true)); g.setAttribute('broad', new THREE.BufferAttribute(broad, 4, true)); g.setAttribute('kind', new THREE.BufferAttribute(kind, 4)); g.setIndex(new THREE.BufferAttribute(index, 1)); g.computeBoundingSphere();
  return g;
}
// The copy in the page's memory goes once the chip has its own.
const handOver = g => { for (const a of [...Object.values(g.attributes), g.index]) a.onUpload(function () { this.array = null; }); return g; };
const finish = g => { for (;;) { const r = g.next(); if (r.done) return r.value; } }, merge = meshes => finish(merging(meshes));

// Everything opaque in one mesh for the shaders of lite.js: `kind` holds the surface's row in the tables and the joint it hangs on. Parts
// that lie open come first, so that what they hide is thrown away before it is shaded.
function mergeAll(meshes) {
  const parts = [], radius = (p, m, i) => Math.hypot(p.getX(i) * m.scale.x + m.position.x, p.getZ(i) * m.scale.x + m.position.z);
  for (const m of meshes) {
    const c = m.geometry.attributes.color, p = m.geometry.attributes.position, ix = m.geometry.index.array; let open = 0; for (let i = 0; i < c.count; i += 7) open += c.getY(i) * c.getW(i); open /= Math.ceil(c.count / 7);
    if (m.userData.node !== 'prop') { parts.push({ m, ix, open, joint: m.userData.node }); continue; }
    const hub = [], blade = []; for (let i = 0; i < ix.length; i += 3) (Math.max(radius(p, m, ix[i]), radius(p, m, ix[i + 1]), radius(p, m, ix[i + 2])) > BLADES_FROM ? blade : hub).push(ix[i], ix[i + 1], ix[i + 2]);
    parts.push({ m, ix: hub, open, joint: 'prop' }, { m, ix: blade, open, joint: 'blades' });
  }
  parts.sort((a, b) => b.open - a.open); let nv = 0, ni = 0; for (const q of parts) { nv += q.m.geometry.attributes.position.count; ni += q.ix.length; }
  const pos = new Float32Array(nv * 3), nor = new Int16Array(nv * 4), light = new Uint8Array(nv * 4), broad = new Int8Array(nv * 4), kind = new Uint8Array(nv * 4), index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni); let v = 0, i = 0;
  for (const { m, ix, joint } of parts) {
    const a = m.geometry.attributes, s = m.scale.x, t = m.position, n = a.position.count, c = a.color, far = a._broad, row = ROW[m.userData.surface], j = JOINTS.indexOf(joint);
    for (let k = 0; k < n; k++) {
      const q = v + k, x = a.normal.getX(k), y = a.normal.getY(k), z = a.normal.getZ(k); pos[3 * q] = a.position.getX(k) * s + t.x; pos[3 * q + 1] = a.position.getY(k) * s + t.y; pos[3 * q + 2] = a.position.getZ(k) * s + t.z;
      nor[4 * q] = Math.round(x * 32767); nor[4 * q + 1] = Math.round(y * 32767); nor[4 * q + 2] = Math.round(z * 32767); light[4 * q] = Math.round(c.getX(k) * 255); light[4 * q + 1] = Math.round(c.getY(k) * 255); light[4 * q + 2] = Math.round(c.getZ(k) * 255); light[4 * q + 3] = Math.round(c.getW(k) * 255);
      kind[4 * q] = row; kind[4 * q + 1] = j; if (far) for (let e = 0; e < 4; e++) broad[4 * q + e] = far.array[far.itemSize * k + e]; else { broad[4 * q] = Math.round(x * 127); broad[4 * q + 1] = Math.round(y * 127); broad[4 * q + 2] = Math.round(z * 127); }
    }
    for (let k = 0; k < ix.length; k++) index[i + k] = ix[k] + v; v += n; i += ix.length;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true)); g.setAttribute('light', new THREE.BufferAttribute(light, 4, true));
  g.setAttribute('broad', new THREE.BufferAttribute(broad, 4, true)); g.setAttribute('kind', new THREE.BufferAttribute(kind, 4)); g.setIndex(new THREE.BufferAttribute(index, 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.6, 0), 3.2); return g;
}
// Leaves out the rims of the panes: 5 mm wide and seen edge on, they showed as dotted lines beside the pillars
const PANE_NORMALS = [[-0.2229, 0.7619, -0.6081], [0.2229, 0.7619, -0.6081], [0.9943, -0.1066, -0.0033], [-0.9943, -0.1066, -0.0033]].map(v => new THREE.Vector3(...v).normalize());
function onlyFaces(g) {
  const p = g.attributes.position, ix = g.index.array, keep = [], a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < ix.length; i += 3) { a.fromBufferAttribute(p, ix[i]); b.fromBufferAttribute(p, ix[i + 1]).sub(a); c.fromBufferAttribute(p, ix[i + 2]).sub(a); b.cross(c).normalize(); if (PANE_NORMALS.some(n => Math.abs(n.dot(b)) > 0.97)) keep.push(ix[i], ix[i + 1], ix[i + 2]); }
  g.setIndex(keep);
}
const named = (scene, name) => { let hit; scene.traverse(o => { if (o.name === name && !o.isMesh) hit ??= o; }); return hit ?? scene.getObjectByName(name); };
// Every mesh of a loaded file with its surface, its joint and the scale it was stored with
function meshesOf(scene) {
  const all = [];
  scene.traverse(o => {
    if (!o.isMesh) return; const surface = o.material.name; let holder = o, owner = o.parent; if (!FAMILY[surface]) throw new Error('boat: no surface for material ' + surface);
    while (owner && !JOINTS.includes(owner.name)) { holder = owner; owner = owner.parent; }   // three wraps several primitives in a group that carries the scale
    if (holder !== o) { o.position.copy(holder.position); o.scale.copy(holder.scale); } o.userData.surface = surface; o.userData.node = owner.name; all.push(o);
  });
  return all;
}
const drop = scene => scene.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
const isFolder = s => (typeof s === 'string' || s instanceof URL) && String(s).endsWith('/');

export class BoatModel {
  // The online copy has the files in a smaller form: the page puts its own function here that reads both.
  static unpack(bytes) { return bytes; }
  // Which file is the picture at first, at any quality; the other one is always PROXY_FILE. 'high' fetches the full model by itself, see #refine
  static pictureFile() { return 'boat-light.glb'; }
  static PROXY_FILE = 'boat-proxy.glb';
  static PARTS = true;   // tells the game that load() takes the picture and the proxy as two files
  // source: address of the folder with the models, ending in '/', or their bytes as {picture: ArrayBuffer, proxy: ArrayBuffer}.
  // A single file (address or ArrayBuffer) works too, for test pages: there is no proxy then and the picture model throws the shadow.
  static async load(source, { quality = 'high' } = {}) {
    const loader = new GLTFLoader(), read = async f => (f instanceof ArrayBuffer || ArrayBuffer.isView(f) ? await loader.parseAsync(f, '') : await loader.loadAsync(String(f))).scene;
    const pair = isFolder(source) ? [source + BoatModel.pictureFile(quality), source + BoatModel.PROXY_FILE] : source?.picture ? [source.picture, source.proxy] : [source];
    const [picture, proxy] = await Promise.all(pair.map(f => f && read(f))); return new BoatModel(picture, quality, proxy);
  }

  constructor(scene, quality, proxy = null) {
    this.quality = quality; this.uniforms = makeUniforms(quality === 'high' ? 8 : quality === 'medium' ? 4 : 2); this.uniforms.uJoint = { value: JOINTS.map(() => new THREE.Matrix4()) };
    // Not a group but what three.js calls an LOD: it is asked to choose its level for the camera of each picture.
    this.object = new THREE.Object3D(); this.object.name = 'boat'; this.object.isLOD = true; this.object.autoUpdate = quality === 'high'; this.object.update = camera => this.#choose(camera); this.blades = []; this.levels = { light: [], full: null }; this.full = false; this.wantsFull = quality === 'high' && !!proxy; this.work = this.sending = null; this.glass = new THREE.Group(); this.glass.name = 'boat_glass'; this.nodes = {};
    // rebuild the joints without the file's mesh nodes
    for (const name of JOINTS) { const src = named(scene, name); if (!src) continue; const n = new THREE.Group(); n.name = name; n.position.copy(src.position); n.quaternion.copy(src.quaternion); n.userData.rest = src.quaternion.clone(); this.nodes[name] = n; }
    const N = this.nodes; this.object.add(N.static, N.wheel, N.throttle, N.foot, N.needle_rpm, N.needle_temp); N.foot.add(N.leg, N.rod); N.leg.add(N.prop);
    const depth = this.depth = makeDepthMaterial(this.uniforms), whole = (list, material, name, casts) => { const m = new THREE.Mesh(mergeAll(list), material); m.name = name; m.frustumCulled = false; m.castShadow = casts; m.customDepthMaterial = depth; return m; };
    const meshes = meshesOf(scene), panes = meshes.filter(m => FAMILY[m.userData.surface].family === 'glass'), solid = meshes.filter(m => !panes.includes(m));
    if (quality === 'high') {
      this.materials = makeMaterials(this.uniforms, quality); this.casts = !proxy; for (const [key, list] of this.#lists(solid)) this.levels.light.push(this.#part(key, merge(list)));
    } else { const m = this.materials = makeLite(this.uniforms, quality), mesh = whole(solid, m.all, 'boat_opaque', !proxy); mesh.receiveShadow = true; this.object.add(mesh); }
    const sheet = merge(panes, 'glass'); onlyFaces(sheet); const pane = new THREE.Mesh(sheet, this.materials.glass); pane.name = 'static_glass'; pane.renderOrder = 5; pane.receiveShadow = true; this.glass.add(pane);
    this.disc = new THREE.Mesh(new THREE.CylinderGeometry(0.1637, 0.1637, 0.045, 40, 1, false).translate(0, 0.034, 0), makePropDisc()); this.disc.visible = false; this.disc.name = 'prop_disc'; N.prop.add(this.disc);
    this.proxy = null; if (proxy) {
      this.materials.proxy = makeProxyMaterial(this.uniforms); this.proxy = new THREE.Group(); this.proxy.name = 'boat_proxy'; this.proxy.add(whole(meshesOf(proxy), this.materials.proxy, 'boat_proxy_mesh', true));
      this.proxyDisc = this.disc.clone(); this.proxyDisc.matrixAutoUpdate = false; this.proxy.add(this.proxyDisc); drop(proxy);
    }
    drop(scene);
    // Eye of a driver 1.75 m tall: seated eye height 0.78 m above a cushion that gives way by about 3 cm, leaning back a little
    this.helm = { position: new THREE.Vector3(0.448, 1.33, -0.27), target: new THREE.Vector3(0.40, 1.27, -4) };
    this.rpm = 0; this.warm = 0; this.spray = 0; this.lever = 0; this.time = 0; this.settled = false;
    this._q = new THREE.Quaternion(); this._m = new THREE.Matrix4(); this._v = new THREE.Vector3(); this._last = new THREE.Vector3();
  }

  // What becomes one mesh: same joint, same shader, and few enough points for short indices.
  #lists(solid) {
    const all = new Map(), room = new Map(); for (const m of solid) { const base = m.userData.node + '|' + FAMILY[m.userData.surface].family, n = m.geometry.attributes.position.count; let r = room.get(base); if (!r || r.left < n) room.set(base, r = { left: 65535, key: base + '|' + (r ? r.nr + 1 : 0), nr: r ? r.nr + 1 : 0 }); r.left -= n; if (!all.has(r.key)) all.set(r.key, []); all.get(r.key).push(m); } return all;
  }
  // Hangs a finished geometry on its joint. The holder in between is what the levels of detail switch on and off; the blades below it have a switch of their own.
  #part(key, geometry) {
    const [node, family] = key.split('|'), N = this.nodes, holder = new THREE.Object3D(), mesh = new THREE.Mesh(geometry, this.materials[family]); mesh.name = node + '_' + family; mesh.receiveShadow = true; mesh.castShadow = this.casts && !node.startsWith('needle'); mesh.frustumCulled = node !== 'static'; holder.add(mesh);
    if (node === 'prop') { const b = this.#cutBlades(mesh); this.blades.push(b); holder.add(b); } for (const o of holder.children) { o.matrixAutoUpdate = false; handOver(o.geometry); } holder.matrixAutoUpdate = false; N[node].add(holder); return holder;
  }

  // ---- Levels of detail at 'high' ----
  // Fetches the full model two seconds into the game (before that the game measures how fast this chip is) and unpacks it a little per picture. Until it is there, or if it never comes, the light one stays.
  async #refine() {
    this.wantsFull = false; try {
      const r = await fetch(FULL_FILE); if (!r.ok) throw new Error(String(r.status)); const scene = (await new GLTFLoader().parseAsync(await BoatModel.unpack(await r.arrayBuffer()), '')).scene; if (this.gone) return drop(scene);
      this.work = this.#unpacking(scene);
    } catch (e) { console.warn('The full model of the boat did not load, the lighter one stays.', e.message); }
  }
  *#unpacking(scene) {
    const all = meshesOf(scene), glassy = m => FAMILY[m.userData.surface].family === 'glass', solid = all.filter(m => !glassy(m)), mask = this.object.layers.mask, full = []; yield;
    for (const [key, list] of this.#lists(solid)) { const h = this.#part(key, yield* merging(list)); h.traverse(o => { o.layers.mask = mask; o.updateWorldMatrix(false, false); }); h.visible = false; full.push(h); for (const m of list) m.geometry.dispose(); yield; }
    // One mesh a picture goes to the chip, drawn with nothing in it: the switch to the driver's seat then has nothing to send.
    for (const h of full) { const g = h.children[0].geometry, n = g.drawRange.count; for (const o of h.children) o.frustumCulled = false; g.setDrawRange(0, 0); h.visible = true; this.sent = false; this.sending = h; yield; g.setDrawRange(0, n); h.visible = false; for (const o of h.children) o.frustumCulled = !o.name.startsWith('static'); this.sending = null; }
    // The panes for good, at any distance: they are few triangles, and in the light file's the mirrored horizon has a small kink.
    const sheet = yield* merging(all.filter(glassy)); onlyFaces(sheet); const pane = this.glass.children[0]; pane.geometry.dispose(); pane.geometry = handOver(sheet);
    drop(scene); this.levels.full = full;
  }
  // For tests, which draw single pictures: everything that is still to come, at once.
  async whole() { await (this.wantsFull ? this.#refine() : this.asked); while (this.work && !this.work.next().done); this.work = null; }
  // Which level this camera needs, by the size of a pixel at the nearest point of the hull.
  #choose(camera) {
    if (this.sending) this.sent = true; if (!this.levels.full) return; const p = this._v.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.uniforms.uBoatInv.value), d = Math.hypot(Math.max(Math.abs(p.x) - 0.85, 0), Math.max(p.y - 1.3, -p.y, 0), Math.max(Math.abs(p.z) - 2.4, 0)), high = 2 * d / camera.projectionMatrix.elements[5];
    const full = high < (this.full ? LIGHT_ABOVE : FULL_BELOW); if (full === this.full) return; this.full = full; for (const h of this.levels.full) h.visible = full; for (const h of this.levels.light) h.visible = !full;
  }

  // The blades become a mesh of their own, so that they can give way to the disc while the hub stays
  #cutBlades(mesh) {
    const g = mesh.geometry, p = g.attributes.position, ix = g.index.array, hub = [], blade = [], r = i => Math.hypot(p.getX(i), p.getZ(i));
    for (let i = 0; i < ix.length; i += 3) (Math.max(r(ix[i]), r(ix[i + 1]), r(ix[i + 2])) > BLADES_FROM ? blade : hub).push(ix[i], ix[i + 1], ix[i + 2]);
    const b = new THREE.BufferGeometry(); for (const k in g.attributes) b.setAttribute(k, g.attributes[k]); g.setIndex(hub); b.setIndex(blade); b.computeBoundingSphere();
    const m = new THREE.Mesh(b, mesh.material); m.name = 'prop_blades'; m.castShadow = m.receiveShadow = true; return m;
  }

  #turn(name, axis, angle) { const n = this.nodes[name]; n.quaternion.copy(n.userData.rest).multiply(this._q.setFromAxisAngle(axis, angle)); }

  // state: BoatPhysics.state; sky: Sky (sunDir, sunColor, skyIrradiance). Call after the boat's parent has been moved.
  update(dt, state, sky) {
    this.time += dt; this.#rig(dt, state); this.#light(state, sky); this.#water(dt, state);
    if (this.wantsFull && this.time > 2) this.asked = this.#refine();
    for (const end = performance.now() + SLICE_MS; this.work && (!this.sending || this.sent) && performance.now() < end;) if (this.work.next().done) this.work = null;
  }

  #rig(dt, s) {
    this.#turn('wheel', Y_AXIS, -(s.steerWheel || 0));                       // the wheel's axis points at the driver, so to starboard is clockwise, minus
    const t = clamp(s.throttle || 0, -1, 1); this.#turn('throttle', Y_AXIS, t > 0 ? t * LEVER_AHEAD : t * LEVER_ASTERN);
    this.#turn('foot', Y_AXIS, s.driveAngle || 0);                           // propeller swings to starboard, its push on the stern goes to port, the bow turns to starboard
    this.#turn('leg', X_AXIS, -(s.driveTilt || 0)); this.#turn('rod', X_AXIS, -(s.driveTilt || 0) * ROD_RATIO);
    // Left-handed propeller: ahead it turns anticlockwise seen from astern, and its axis points astern. A camera's shutter (1/60 s here)
    // smears the blades: they fade into a disc as they sweep more than a third of the way to the next blade in that time.
    const spin = Math.abs(s.propRpm || 0) / 60 * 2 * Math.PI / 60, blur = ease(0.35, 1.6, spin); this.#turn('prop', Y_AXIS, (s.propAngle || 0) % (2 * Math.PI));
    this.disc.visible = blur > 0.01; this.disc.material.uniforms.uFade.value = blur; for (const b of this.blades) b.visible = blur < 0.7;
    // an old magnetic rev counter: lags a little and trembles
    this.rpm = near(this.rpm, s.rpm || 0, dt, 0.16); const shake = this.rpm > 300 ? 9 * Math.sin(this.time * 41) + 7 * Math.sin(this.time * 67.3) : 0;
    this.#turn('needle_rpm', Y_AXIS, -(clamp(this.rpm + shake, DIAL_MIN - 60, DIAL_MAX + 100) - DIAL_MIN) * DIAL_RAD_PER_RPM);
    this.warm = near(this.warm, (s.rpm || 0) > 300 ? 1 : 0, dt, 60); this.#turn('needle_temp', Y_AXIS, TEMP_WARM * this.warm);
    // the same joints as matrices in boat axes, for the one-mesh models
    const J = this.uniforms.uJoint.value, N = this.nodes, at = name => J[JOINTS.indexOf(name)]; for (const name in N) N[name].updateMatrix();
    for (const name of ['wheel', 'throttle', 'foot', 'needle_rpm', 'needle_temp']) at(name).copy(N[name].matrix);
    at('leg').multiplyMatrices(at('foot'), N.leg.matrix); at('rod').multiplyMatrices(at('foot'), N.rod.matrix); at('prop').multiplyMatrices(at('leg'), N.prop.matrix); if (blur < 0.7) at('blades').copy(at('prop')); else at('blades').makeScale(0, 0, 0);
    if (this.proxy) { this.proxyDisc.visible = this.disc.visible; this.proxyDisc.matrix.copy(at('prop')); this.proxyDisc.matrixWorldNeedsUpdate = true; }
  }

  #light(s, sky) {
    const u = this.uniforms, o = this.object; o.updateWorldMatrix(true, false); u.uBoatInv.value.copy(o.matrixWorld).invert(); u.uBoatTurn.value.setFromMatrix4(o.matrixWorld); u.uUpBoat.value.set(0, 1, 0).transformDirection(o.matrixWorld);
    u.uSeaTime.value = this.time % 3600;
    // the ripples in the reflections stay with the water although the drawing origin moves with the boat
    if (s.pos) { this._v.setFromMatrixPosition(o.matrixWorld); const L = 200; u.uAnchor.value.set(((s.pos[0] - this._v.x) % L + L) % L, ((s.pos[2] - this._v.z) % L + L) % L); }
    if (!sky) return; const e = sky.skyIrradiance, c = sky.sunColor, m = Math.max(sky.sunDir.y, 0); u.uSunDirW.value.copy(sky.sunDir); u.uSunE.value.set(c.r, c.g, c.b);
    // bounced light comes from parts that lie in the sun as well as under the sky; about half of what a hollow sees is sunlit
    u.uBounce.value.set((e.r + 0.7 * c.r * m) / Math.PI, (e.g + 0.7 * c.g * m) / Math.PI, (e.b + 0.7 * c.b * m) / Math.PI);
    u.uSeaBody.value.set((e.r + c.r * m) * 0.0030, (e.g + c.g * m) * 0.0095, (e.b + c.b * m) * 0.0135);
    this.disc.material.uniforms.uLight.value.copy(u.uBounce.value);
  }

  // Follows, station by station on both sides, how high the hull is wet. The state does not say how high the sea stands around the boat,
  // but the way the boat rides does: at rest it lies 0.345 m deep and 3.2 degrees by the stern, on the plane it touches only over
  // `wettedLength`, and heeling dips one side. The spray's band and the splash of a slam come on top.
  #water(dt, s) {
    const u = this.uniforms, W = u.uWet.value, speed = s.speed || 0, slam = s.slam || 0, wetted = s.wettedLength ?? 4, plane = s.onPlane ?? ease(4, 9, speed), heel = Math.tan(clamp((s.roll || 0) * 0.7, -0.35, 0.35)), front = STERN - wetted, moving = ease(0.5, 3, speed);
    for (let i = 0; i < WET_STATIONS; i++) {
      const z = WET_Z0 + (WET_Z1 - WET_Z0) * i / (WET_STATIONS - 1), run = ease(front - 0.5, front + 0.4, z), bow = ease(-0.2, -1.9, z);
      const rest = 0.345 + 0.0565 * z + 0.03 + moving * 0.10 * (0.4 + bow), flying = Math.max(0, z - front) * 0.085 + 0.16 * run, level = rest + (flying - rest) * plane + slam * (0.12 + 0.30 * bow);
      for (let k = 0; k < 2; k++) {
        const x = (k ? 0.8 : -0.8) * (1 - 0.7 * bow), to = clamp(level + x * heel, 0.02, 0.95), now = k ? W[i].y : W[i].x;
        const next = !this.settled ? to : to > now ? near(now, to, dt, 0.12) : now - (now - to) * (1 - Math.exp(-dt / (now - to > 0.14 ? SHED_SECONDS * 4 : DRY_SECONDS)));
        if (k) W[i].y = next; else W[i].x = next;
      }
    }
    // height of the sea next to the hull, for what the topsides mirror
    if (s.pos) { const y = this.object.matrixWorld.elements[13] + 0.345 - 0.2 * plane; u.uSeaY.value = this.settled ? near(u.uSeaY.value, y, dt, 0.2) : y; }
    const fast = ease(2, 9, speed);
    this.settled = true;
    const want = clamp(fast * 0.22 + slam * 0.9 + ease(9, 18, speed) * 0.15, 0, 0.85); this.spray = want > this.spray ? near(this.spray, want, dt, want > 0.4 ? 0.3 : 5) : near(this.spray, want, dt, DRY_SECONDS);
    u.uSpray.value = this.spray;
  }

  // 'helm' looks through the panes from half a metre: finer marks, fewer of them. The outside views see the whole windscreen at once.
  setView(view) { this.view = view; this.uniforms.uGlassDetail.value = view === 'helm' ? 0.55 : 1; }

  // Points the shadow camera of the sun tightly at the boat (sphere of 3.1 m around its middle). Optional.
  fitShadow(light, size = 2048) {
    const c = light.shadow.camera; light.castShadow = true; light.shadow.mapSize.set(size, size); c.left = c.bottom = -3.1; c.right = c.top = 3.1; c.near = 1; c.far = 28; c.updateProjectionMatrix(); light.shadow.bias = -0.0004; light.shadow.normalBias = 0.012;
  }

  dispose() {
    this.gone = true; this.work = null;
    for (const root of [this.object, this.glass, this.proxy]) root?.traverse(o => { o.geometry?.dispose(); }); for (const m of Object.values(this.materials)) m.dispose(); this.depth.dispose(); this.disc.material.dispose();
    for (const k of ['uGrain', 'uNoise', 'uRipple', 'uDrops']) this.uniforms[k].value.dispose();
  }
}
