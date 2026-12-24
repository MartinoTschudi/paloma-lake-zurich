// Paloma on Lake Zurich: ties the modules together. The frame order is described in ../../docs/ARCHITECTURE.md and docs/LAKE.md.
import * as THREE from 'three';
import { OceanGPU } from './ocean/index.js';
import { WakeSim } from './wake/index.js';
import { LakeBoat } from './physics/lake-boat.js';
import { Sky } from '../../src/sky/index.js';
import { Spray } from '../../src/spray/index.js';
import { BoatAudio } from '../../src/audio/index.js';
import { BoatModel } from '../../src/boat/index.js';
import { WaterSurface, LakeWaves, LakeSwell, LakeMirror, LakeBed, LAKE_SEAS as SEAS } from './water/index.js';
import { outputs } from './water/raw-array.js';
import { photoForm } from './land/codec.js';
import { LakeMap, lakeGLSL, SKIES, starts } from './lake/index.js';
import { Hills } from './lake/hills.js';
import { Land, landShadowGLSL } from './land/land.js';
import { Post } from '../../src/app/post.js';
import { Input } from './app/input.js';
import { CameraRig, VIEWS } from './app/camera.js';
import { bindHud, say, failed } from './app/hud.js';
import { store } from './app/store.js';
import { unpack } from './app/pack.js';
import { ask, drained, linked, materialsOf } from './app/early.js';
import { GpuTimer } from '../../src/app/gpu-timer.js';
import { Samples, knowUnpack } from '../../src/gpu/pass.js';
import { Pace, screenInterval } from '../../src/app/pace.js';
import { gauge } from '../../src/app/gauge.js';

const LAYER = { sky: 0, boat: 1, water: 2, glass: 3, spray: 4, proxy: 5, land: 6, mirrored: 7, bed: 8 };
const MAX_STEP = 0.1;        // s
// What each picture quality spends: edge samples, pixels per screen point, pixels in all, shadow map of the boat
const TIERS = { low: { samples: 2, dpr: 1.25, pixels: 1.7e6, shadow: 1024 }, medium: { samples: 2, dpr: 1.5, pixels: 3.2e6, shadow: 1536 }, high: { samples: 4, dpr: 2, pixels: 6.2e6, shadow: 2048 } };
const LOWER = { high: 'medium', medium: 'low' };
const setLayer = (o, l) => o.traverse(c => c.layers.set(l));

const plain = m => Object.assign(new Error(m), { plain: true });
const LAND_MIRROR = [LAYER.mirrored], BOAT_MIRROR = [LAYER.proxy, LAYER.spray], BOAT_PLAIN = [LAYER.proxy];
// A file as bytes, with the share that has arrived. The same file is only fetched once, unless it is given back.
const files = new Map(); BoatModel.unpack = unpack;        // for files it fetches by itself
function file(url, name, onBytes) {
  if (!files.has(url)) files.set(url, (async () => {
    let r; try { r = await ask(url); } catch { throw plain(`${name} did not load. Check the connection.`); } if (!r.ok) throw plain(`${name} did not load (${r.status}).`);
    if (!r.body) return unpack(await r.arrayBuffer()); const parts = [], rd = r.body.getReader(); let n = 0; for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes?.(url, n); } const out = new Uint8Array(n); let k = 0; for (const p of parts) { out.set(p, k); k += p.length; } return unpack(out.buffer);
  })().catch(e => { files.delete(url); throw e; })); return files.get(url);
}

export class Game {
  static async create(canvas, opts = {}) {
    const g = new Game(); await g.init(canvas, opts); return g;
  }
  // from: a game that goes on in this one with another picture quality; it hands over its sea, boat and sound.
  async init(canvas, { quality = 'auto', sea = 'light', sky = 'noon', start = null, tiles = undefined, from = null, audio = null, onProgress = () => {} }) {
    if (!SEAS[sea]) sea = 'light'; if (!SKIES[sky]) sky = 'noon'; this.canvas = canvas;
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!this.keep });
    const gl = renderer.getContext(); gl.getExtension('WEBGL_provoking_vertex')?.provokingVertexWEBGL(0x8E4D);        // flat values from the first corner, as Metal has it: otherwise Safari sorts every list of triangles anew in each frame
    outputs(gl); photoForm(renderer);        // both ask the chip and wait for its answer, so they come before it gets work
    renderer.debug.checkShaderErrors = new URLSearchParams(location.search).has('still');        // tests only: reading the notes of the driver costs up to 14 ms for each new shader
    this.timer = new GpuTimer(gl); if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw plain('This graphics chip cannot draw to high-range pictures, which the water needs.');
    renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.autoClear = false; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false; renderer.info.autoReset = false;
    this.auto = !TIERS[quality]; if (this.auto) { const g = this.strength = gauge(renderer).strength; quality = matchMedia('(pointer: coarse)').matches || g < 0.17 ? 'low' : g < 0.55 ? 'medium' : 'high'; }
    this.quality = quality; const q = { quality }, tier = this.tier = { ...TIERS[quality] }; let least = quality === 'low' ? 0.55 : 0.6;
    if (matchMedia('(pointer: coarse)').matches && quality !== 'high') { least *= tier.dpr / 2; tier.dpr = 2; tier.pixels = Math.max(tier.pixels, 2.4e6); }        // phones have fine screens and very different chips: sharp where it runs smoothly, down to the same number of pixels where not
    this.camera = new THREE.PerspectiveCamera(47, 1, 0.12, 40000); renderer.setPixelRatio(1); this.resize();        // the canvas gets its size first: later the page would have to wait for everything the chip has to do by then
    // Files, shore, shaders: everything begins at once, because on a slow line each wait in a row costs half a second, and the driver of the chip may be busy with new shaders for ten.
    const base = new URL('../../assets/', import.meta.url).href, data = new URL('../data/lake/', import.meta.url).href, got = {}, later = p => { p.catch(() => {}); return p; }, breath = () => new Promise(r => setTimeout(r));        // later: a failure is told when its turn comes
    const place = this.start = starts.find(p => p.id === start) ?? starts[0], at = from ? from.boat.state.pos : [place.x, 0, place.z], X = Math.round(at[0] / 256) * 256, Z = Math.round(at[2] / 256) * 256, where = from ? 'Loading the shore' : `Loading the shore at ${place.name}`; let aboard = false, share = 0;
    const tell = () => this.over ? 0 : aboard ? share < 1 ? onProgress(where, share) : onProgress('Raising the wind') : onProgress(`Loading the boat, ${(Object.values(got).reduce((a, b) => a + b, 0) / 1e6).toFixed(0)} MB`), bytes = (u, n) => { got[u] = n; if (!aboard) tell(); };
    onProgress('Loading the boat'); canvas.style.visibility = 'hidden';
    const foamTexture = new THREE.Texture(), image = async () => { const foam = await file(base + 'foam.png', 'The foam picture', bytes); foamTexture.image = await createImageBitmap(new Blob([foam], { type: new Uint8Array(foam)[0] === 0x52 ? 'image/webp' : 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); foamTexture.needsUpdate = true; };
    const map = async () => { try { return await LakeMap.load(await file(data + 'lake.bin', 'The map of the lake', bytes)); } catch (e) { throw e.plain ? e : plain('The map of the lake did not load. Check the connection.'); } finally { files.delete(data + 'lake.bin'); } };
    const [hillsIn, lakeIn, glbIn, hullIn, foamIn] = [from ? from.hills : Hills.load().catch(() => null), from ? from.lake : later(map()), later(this.boatFiles(base, quality, bytes)), later(file(base + 'hull.json', 'The shape of the hull').then(b => JSON.parse(new TextDecoder().decode(b)))), later(image())];
    foamTexture.wrapS = foamTexture.wrapT = THREE.RepeatWrapping; foamTexture.colorSpace = THREE.NoColorSpace; foamTexture.minFilter = THREE.LinearMipmapLinearFilter; foamTexture.magFilter = THREE.LinearFilter; foamTexture.anisotropy = quality === 'high' ? 4 : 1; foamTexture.flipY = false;
    this.pace = new Pace({ least, screen: from?.pace.screen, gl }); if (!from) screenInterval().then(t => { this.pace.screen = t; }); this.origin = { x: 0, z: 0 }; this.time = from?.time ?? 0; this.scene = new THREE.Scene();
    this.land = new Land(renderer, { ...q, ...(tiles ? { base: tiles } : {}) }); this.sky = new Sky(renderer, q); this.land.setOrigin(X, Z); const shore = later(this.land.prepare(at[0], at[2], p => { share = p; if (aboard) tell(); }));
    const [hills, lakeMap, hull] = await Promise.all([hillsIn, lakeIn, hullIn]); this.hills = hills; this.lit = -1; this.lake = lakeMap; const lake = { glsl: lakeGLSL, uniforms: lakeMap.texture(renderer, q).uniforms }; await breath();
    const landShadow = { glsl: landShadowGLSL(quality), uniforms: this.land.uniforms }; this.swell = new LakeSwell(lakeMap, lake); this.ocean = new OceanGPU(renderer, { quality, swell: this.swell }); this.waves = new LakeWaves({ swell: this.swell }); if (this.land.shared) this.land.shared.heightAt = (x, z) => this.waves.heightAt(x, z); await breath(); this.wake = new WakeSim(renderer, { quality, lake }); this.boat = (from?.boat ?? new LakeBoat(hull, {})).setLake(lakeMap); await breath(); this.mirror = new LakeMirror(renderer, { quality, lake }); this.bed = new LakeBed(renderer, { quality, ocean: this.ocean, swell: this.swell, landShadow });
    this.spray = new Spray(renderer, q); this.audio = from?.audio ?? audio ?? new BoatAudio(q); this.audio.setLowPower?.(quality === 'low'); await breath();
    this.water = new WaterSurface({ ...q, ocean: this.ocean, wake: this.wake, sky: this.sky, hull, foamTexture, swell: this.swell, mirror: this.mirror, bed: this.bed, landShadow }); this.spray.setHull(this.water.uniforms.uHull.value, this.water.uniforms.uHullBox.value); if (!this.bed.fitSpray(this.spray)) console.warn('The spray does not know the depth of the picture.'); this.post = new Post(renderer, quality); this.rig = new CameraRig(this.camera); this.rig.setLake(lakeMap, this.origin); this.heard = Object.create(this.boat.state);
    const passes = new THREE.Scene(), flat = new THREE.PlaneGeometry(); for (const m of materialsOf([this.water, this.spray, this.ocean, this.mirror, this.bed, this.post, this.land.shade], renderer)) passes.add(new THREE.Mesh(flat, m)); const compiled = linked(renderer, passes);        // while the boat is still on its way
    this.land.onTile((what, key, p) => what === 'add' ? lakeMap.addObstacles(key, p.segments) : lakeMap.removeObstacles(key));
    this.wind = { speed: 6, dir: 0.6 }; this.sun = new THREE.DirectionalLight(0xffffff, 1); const s = this.sun; s.castShadow = true; s.shadow.mapSize.set(tier.shadow, tier.shadow); if (!gl.getExtension('OES_texture_float_linear')) { s.shadow.map = new THREE.WebGLRenderTarget(tier.shadow, tier.shadow); const d = s.shadow.map.depthTexture = new THREE.DepthTexture(tier.shadow, tier.shadow, THREE.UnsignedShortType); d.compareFunction = THREE.LessEqualCompare; d.minFilter = d.magFilter = THREE.LinearFilter; }        // phone chips do not smooth the usual 24 bits: 0.4 mm a step here
    Object.assign(s.shadow.camera, { left: -3.3, right: 3.3, top: 3.3, bottom: -3.3, near: 1, far: 30 }); s.shadow.bias = -0.0004; s.shadow.normalBias = 0.012; s.layers.enableAll(); s.target.layers.enableAll();
    const glb = await glbIn; await foamIn; files.delete(base + BoatModel.pictureFile(quality)); aboard = true; tell(); await breath(); const model = this.model = await BoatModel.load(glb, q); await breath();
    // The proxy is a light copy of the boat for its shadow, its mirror image and what shows through the water.
    this.proxy = model.proxy ?? null; this.boatRoot = new THREE.Group(); this.boatRoot.matrixAutoUpdate = false; this.boatRoot.add(model.object); if (model.glass) this.boatRoot.add(model.glass); if (this.proxy) this.boatRoot.add(this.proxy);
    this.scene.add(this.sky.background, this.land.object, this.land.bed, this.land.mirrorObject, this.boatRoot, this.water.mesh, this.spray.object, s, s.target);
    setLayer(this.sky.background, LAYER.sky); setLayer(this.land.object, LAYER.land); setLayer(this.land.mirrorObject, LAYER.mirrored); setLayer(this.land.bed, LAYER.bed); setLayer(model.object, LAYER.boat); if (model.glass) setLayer(model.glass, LAYER.glass); if (this.proxy) setLayer(this.proxy, LAYER.proxy); setLayer(this.water.mesh, LAYER.water); setLayer(this.spray.object, LAYER.spray); this.boatRoot.layers.enableAll();
    // What each picture can show at all: three.js walks through everything in the scene for each of them, and the land alone is two thousand objects.
    // The land sets its own places and never moves between two of them, so only `moving` gets new matrices for a picture.
    const L = this.land; this.show = { all: this.scene.children, bed: [L.bed, this.boatRoot, s], mirror: [L.mirrorObject, this.boatRoot, this.spray.object, s], picture: [this.sky.background, L.object, this.boatRoot, this.water.mesh, this.spray.object, s] }; this.scene.matrixWorldAutoUpdate = false; this.moving = [this.sky.background, this.boatRoot, this.water.mesh, this.spray.object]; this.shade = this.shadeOf(this.proxy);
    this._pos = new THREE.Vector3(); this._quat = new THREE.Quaternion(); this._one = new THREE.Vector3(1, 1, 1); this._v = new THREE.Vector3(); this._lit = new THREE.Color(); this._u = new THREE.Vector3(); this._sun = { x: 0, y: 0, on: false, color: new THREE.Color() };
    this.input = new Input(canvas); this.controls = this.input.controls; if (from) Object.assign(this.controls, from.controls); this.waterAt = (x, z) => this.waves.heightAt(x + this.origin.x, z + this.origin.z); this.floorAt = (x, z) => Math.max(this.waterAt(x, z), lakeMap.bed(x + this.origin.x, z + this.origin.z));
    this.setSea(sea, 0); this.setSky(sky, 0); this.waves.update(this.time); if (!from) this.boat.reset({ x: place.x, z: place.z, heading: place.heading, water: this.waves }); this.setOrigin(X, Z); this.resize();
    // A picture that nobody sees, as soon as there is a boat: the driver finishes the shaders of water, boat, spray and sky for their very pictures while the last tiles are on their way.
    await compiled; this.step(1 / 60); this.scene.environment = this.sky.environment; this.layers(this.camera, ...Object.values(LAYER)); await linked(renderer, this.scene, this.camera); this.draw(1e-4); this.canvasWatch = new ResizeObserver(() => this.resize()); this.canvasWatch.observe(canvas);
    await shore.catch(e => { throw plain(e.message + ' Check the connection.'); });
    await linked(renderer, this.scene, this.camera); this.land.shadows(this.sky, 1 / 60, true); this.mirror.tick = 0; this.mirror.moved = this.post.instant = true; this.draw(1 / 60); await drained(gl); canvas.style.visibility = '';
  }
  // The picture of the boat in the detail this quality can afford, and its light copy.
  async boatFiles(base, quality, bytes) {
    const [picture, proxy] = await Promise.all([file(base + BoatModel.pictureFile(quality), 'The boat model', bytes), file(base + BoatModel.PROXY_FILE, 'The boat model', bytes)]); return { picture, proxy };
  }
  // How long whole frames really take here, from the first command to the finished picture; then the scene size that leaves room for spray and foam at speed.
  // False when this quality is too much even for a small picture.
  settle(goal = 11.5) {
    const gl = this.renderer.getContext(), px = new Uint8Array(4), fin = () => { this.renderer.setRenderTarget(null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
    const time = () => { let best = 1e9; const from = performance.now(); for (let k = 0; k < 5 && (k < 2 || performance.now() - from < 350); k++) { fin(); const t = performance.now(); for (let i = 0; i < 2; i++) { this.step(1 / 60); this.draw(1 / 60); } fin(); best = Math.min(best, (performance.now() - t) / 2); } return best; };
    const p = this.pace, full = time() * 1.25; let ms = full; this.measured = +full.toFixed(1); if (full > goal) { p.scale = p.least; this.sizeScene(); const small = time() * 1.25, per = Math.max((full - small) / (1 - p.least ** 2), 1e-3), k = Math.sqrt(Math.max(0, (goal - (full - per)) / per)); p.scale = Math.min(1, Math.max(p.least, k)); this.sizeScene(); ms = full - per * (1 - p.scale ** 2); }
    p.reset(); return ms < goal * 1.35 || !LOWER[this.quality];
  }
  setSea(name, blend = 4) { this.sea = name; const p = SEAS[name]; this.pace.reset(1500); this.waves.setSea(p, blend); this.ocean.setSea(p, blend); this.water.uniforms.uCrest.value = this.swell.sea.hs / 2; this.windTo = { speed: p.windSpeed, dir: p.windDir }; if (!blend) Object.assign(this.wind, this.windTo); }
  setSky(name, blend = 3) { this.light = name; this.sky.set(SKIES[name], blend); if (!blend) this.post.instant = true; }
  setOrigin(x, z) { const dx = this.origin.x - x, dz = this.origin.z - z; this.origin.x = x; this.origin.z = z; for (const m of [this.lake, this.swell, this.ocean, this.wake, this.spray, this.water, this.sky, this.mirror, this.land]) m.setOrigin(x, z); this.rig.at.x += dx; this.rig.at.z += dz; }
  resize() {
    const c = this.canvas, w = Math.max(2, c.clientWidth || innerWidth), h = Math.max(2, c.clientHeight || innerHeight), t = this.tier, dpr = Math.min(devicePixelRatio || 1, t.dpr, Math.sqrt(t.pixels / (w * h)));
    const W = Math.round(w * dpr), H = Math.round(h * dpr); this.camera.aspect = w / h; if (c.width !== W || c.height !== H) this.renderer.setSize(W, H, false); else if (this.main) return; if (!this.bed) return; this.sizeScene(); this.pace.reset(); if (this.sized) this.draw(1e-4); this.sized = true;
  }
  // The scene can be drawn smaller than the canvas; the last pass stretches it. The canvas itself is only touched when the window changes.
  sizeScene() {
    const c = this.canvas, k = this.pace.scale, W = Math.max(2, Math.round(c.width * k)), H = Math.max(2, Math.round(c.height * k)); if (this.main?.width === W && this.main?.height === H) return;
    this.main?.dispose(); const t = this.tier;
    this.main = new Samples(this.renderer, W, H, t.samples);
    this.bed.setSize(W, H); this.post.resize(W, H); const u = this.water.uniforms; u.uRes.value.set(W, H); this.spray.setDepth(this.bed.under.depthTexture, u.uRes.value, this.camera);
  }
  // Everything that moves, for one time step. Also used by tests to run ahead without drawing.
  step(dt) {
    this.time += dt; const w = this.wind, t = this.windTo, k = 1 - Math.exp(-dt / 2), b = this.boat; w.speed += (t.speed - w.speed) * k; w.dir += Math.atan2(Math.sin(t.dir - w.dir), Math.cos(t.dir - w.dir)) * k;
    if (!this.script) this.input.update(dt); else this.script(this, dt);
    this.lake.update(b.state.pos[0], b.state.pos[2]); this.waves.update(this.time); b.step(dt, this.waves, this.controls, w, this.wake.probe);
    const s = b.state; if (Math.hypot(s.pos[0] - this.origin.x, s.pos[2] - this.origin.z) > 600) this.setOrigin(Math.round(s.pos[0] / 256) * 256, Math.round(s.pos[2] / 256) * 256);
    const T = this.timer; T.collect(); this.spray.update(dt, this.time, b, this.waves, w); T.time('wake', () => this.wake.update(dt, b, w, this.spray.landings)); this.ocean.setFocus(s.pos[0], s.pos[2]); T.time('ocean', () => this.ocean.update(this.time, dt)); this.sky.setViewer(s.pos[0], s.pos[2]); T.time('sky', () => this.sky.update(this.time, dt, w));
    this._pos.set(s.pos[0] - this.origin.x, s.pos[1], s.pos[2] - this.origin.z); this._quat.fromArray(s.quat); this.boatRoot.matrix.compose(this._pos, this._quat, this._one); this.boatRoot.position.copy(this._pos); this.boatRoot.quaternion.copy(this._quat); this.boatRoot.updateMatrixWorld(true);
    this.rig.update(dt, this.boatRoot, s, this.input.look, this.model.helm, this.floorAt); if (s.touch > 30) this.rig.kickV += Math.min(3, s.touch / 500); this.camera.updateProjectionMatrix(); this.camera.updateMatrixWorld(true);
    // Water on the lens: the low camera runs through the spray, the others only catch a slam. It dries in a few seconds.
    const v = this.rig.view, hit = v === 'waterline' ? 0.22 * Math.min(1, Math.max(0, s.speed - 4) / 9) + 0.8 * s.slam : v === 'helm' ? 0.7 * Math.max(0, s.slam - 0.25) : 0;
    this.post.wet += (hit - this.post.wet) * (1 - Math.exp(-dt / (hit > this.post.wet ? 0.12 : 3.5)));
    this.land.wind = w; this.model.update(dt, s, this.sky); const a = Math.atan2(this.camera.position.x - this._pos.x, -(this.camera.position.z - this._pos.z)) - s.heading;
    this.thud = Math.max((this.thud ?? 0) * Math.exp(-dt * 6), Math.min(1, s.touch / 1500)); this.heard.slam = Math.max(s.slam, this.thud);     // a knock on ground or wall sounds like a slam
    this.audio.update(dt, this.heard, { name: this.sea, windSpeed: w.speed, windDir: w.dir, swellHeight: SEAS[this.sea].swellHeight }, { mode: this.rig.view, distance: this.camera.position.distanceTo(this._pos), sideX: Math.sin(a), behind: -Math.cos(a) });
  }
  // Share of the sun that reaches the boat over the hills.
  sunlight(dt) { const p = this.boat.state.pos, v = this.hills ? this.hills.sun(p[0], p[1] + 1, p[2], this.sky.sunDir) : 1; return this.lit = this.lit < 0 ? v : this.lit + (v - this.lit) * (1 - Math.exp(-dt * 4)); }
  // The boat's shadow in a render call of its own: in the middle of another picture the chip would have to put that one away and fetch it back. The camera of
  // this call looks at nothing, only the sun sees the boat.
  shadeOf(proxy) {
    const from = []; proxy?.traverse(o => { if (o.castShadow) from.push(o); }); if (!from.length) return null; const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(1, 1, 0.1, 1); scene.matrixWorldAutoUpdate = false; camera.position.set(0, -1e6, 0); camera.layers.enableAll(); camera.updateMatrixWorld();
    scene.children = [this.sun, ...from.map(o => { const m = new THREE.Mesh(o.geometry, o.material); m.customDepthMaterial = o.customDepthMaterial; m.castShadow = true; m.matrixWorld = o.matrixWorld; return m; })]; return { scene, camera };
  }
  layers(cam, ...l) { cam.layers.disableAll(); for (const i of l) cam.layers.enable(i); }
  draw(dt) {
    const T = this.timer, r = this.renderer, c = this.camera, sky = this.sky, s = this.sun, copy = this.proxy ? LAYER.proxy : LAYER.boat; r.info.reset();
    this.scene.environment = sky.environment; s.color.copy(sky.sunColor); s.intensity = this.sunlight(dt); s.target.position.copy(this._pos).add(this._v.set(0, 0.6, 0)); s.position.copy(s.target.position).addScaledVector(sky.sunDir, 14); s.updateMatrixWorld(); s.target.updateMatrixWorld();
    this.land.update(dt, c, sky, this.boat.state); T.time('land shadows', () => this.land.shadows(sky, dt));
    this.water.update(c, sky, this.boatRoot.matrixWorld, this.time); this.spray.setLighting({ sunDir: sky.sunDir, skyIrradiance: sky.skyIrradiance, sunColor: this._lit.copy(sky.sunColor).multiplyScalar(s.intensity) }); r.setClearColor(0, 0);
    // 1 the lake bed and the hull, with depth: what is seen through the water
    const scene = this.scene, show = this.show; knowUnpack(r); for (const o of this.moving) o.updateMatrixWorld(); r.shadowMap.needsUpdate = true; if (this.shade) { r.setRenderTarget(null); r.render(this.shade.scene, this.shade.camera); r.shadowMap.needsUpdate = false; }
    scene.children = show.bed; this.bed.draw(this.scene, c, [copy, LAYER.bed], sky, T);
    // 2 land and boat from below the surface: their mirror images
    scene.children = show.mirror; this.mirror.draw(this.scene, c, { land: LAND_MIRROR, boat: this.quality === 'high' ? BOAT_MIRROR : BOAT_PLAIN, boatAt: this._pos, waterY: this.waterAt(this._pos.x, this._pos.z), timer: T });
    // 3 the picture
    scene.children = show.picture; this.layers(c, LAYER.sky, LAYER.land, LAYER.boat, LAYER.water, LAYER.glass, LAYER.spray); r.setRenderTarget(this.main); T.time('picture', () => { r.clear(); r.render(this.scene, c); this.main.resolve(); }); scene.children = show.all;
    const v = this._v.copy(sky.sunDir).multiplyScalar(1000).add(c.position).applyMatrix4(c.matrixWorldInverse), S = this._sun; S.on = v.z < 0; v.applyMatrix4(c.projectionMatrix); S.x = v.x * 0.5 + 0.5; S.y = v.y * 0.5 + 0.5; S.color.copy(sky.glitterColor).multiplyScalar(s.intensity);
    T.time('post', () => this.post.render(this.main, dt, this.time, S));
  }
  // Sets her down at one of the starting places once the shore there is loaded. The newest wish wins.
  async goTo(place, onProgress = () => {}) {
    const turn = this.turn = (this.turn ?? 0) + 1; await this.land.prepare(place.x, place.z, onProgress).catch(e => { throw plain(e.message + ' Check the connection.'); }); if (turn !== this.turn) return;
    this.start = place; this.put(place.x, place.z, place.heading); this.land.shadows(this.sky, 1 / 60, true); this.pace.reset(1200);
  }
  put(x, z, heading, speed = 0) {
    const { drift, viewer } = this.sky; drift[0] += x - viewer[0]; drift[1] += z - viewer[1]; this.sky.setViewer(x, z);       // the clouds come along: their picture was taken above the old place
    this.boat.reset({ x, z, heading, speed, water: this.waves }); this.controls.throttle = 0; this.setOrigin(Math.round(x / 256) * 256, Math.round(z / 256) * 256); this.wake.reset(); this.lake.update(x, z); this.rig.fresh = true;
  }
  frame(now) {
    if (this.paused || this.land.tight || !this.pace.due(now)) return; const R = this.pace.screen; let ms = this.last === undefined ? 1000 / 60 : now - this.last; this.last = now; const n = Math.round(ms / R); if (n > 0 && Math.abs(ms - n * R) < 0.2 * R) ms = n * R;      // whole refreshes: the clock of the page trembles, the screen does not
    const t = performance.now(), dt = Math.min(MAX_STEP, Math.max(1e-4, ms / 1000)); this.step(dt); this.draw(dt); this.onFrame?.(dt); if (this.pace.drawn(now, performance.now() - t)) this.sizeScene();
    if (this.auto && !this.asked && !this.pace.covered && LOWER[this.quality] && (this.pace.slow || this.pace.scale <= this.pace.least + 0.01 && this.pace.fps < 52)) { this.asked = true; this.onTooSlow?.(LOWER[this.quality]); }
  }
  get fps() { return this.pace.fps; }
  run() { this.stop(); const f = t => { this.raf = requestAnimationFrame(f); this.frame(t); }; this.last = undefined; this.pace.reset(); this.raf = requestAnimationFrame(f); }
  stop() { cancelAnimationFrame(this.raf); }
  pause(on) { this.paused = on; this.last = undefined; this.pace.reset(); this.audio.setPaused(on); }
  // While something hides most of the picture (the large map), every second one is enough.
  cover(on) { if (this.pace.covered === !!on) return; this.pace.covered = !!on; this.last = undefined; this.pace.reset(); }
  // Tests: run ahead n seconds in fixed steps, then draw once.
  advance(seconds, dt = 1 / 60) { const n = Math.round(seconds / dt); for (let i = 0; i < n; i++) this.step(dt); this.draw(dt); this.onFrame?.(dt); return { speed: this.boat.state.speed * 3.6, rpm: this.boat.state.rpm }; }
  // Ends this picture. The sound and the boat live on when another game takes them over.
  dispose({ keepSound = false } = {}) {
    this.stop(); this.canvasWatch?.disconnect(); this.input?.dispose(); if (!keepSound) this.audio?.dispose?.();
    for (const m of [this.land, this.mirror, this.bed, this.ocean, this.wake, this.sky, this.spray, this.water, this.model, this.post]) try { m?.dispose?.(); } catch { /* the chip is gone or going */ }
    for (const t of [this.main, this.sun?.shadow]) t?.dispose?.(); this.renderer?.dispose(); this.renderer?.forceContextLoss();
  }
}

// ---- The page ---------------------------------------------------------------------------------------------------------------
const $ = id => document.getElementById(id);
if ($('sea')) {
  const q = new URLSearchParams(location.search), still = q.has('still'), tiles = q.has('tiles') ? new URL(q.get('tiles'), location.href).href : undefined;
  let game = null, hud = null, busy = false, lost = 0, lostAt = 0; const quality = q.get('quality') ?? (matchMedia('(pointer: coarse)').matches ? 'auto' : store.get('quality', 'auto'));
  const fail = e => { console.error(e); failed(e.plain ? e.message : e.lost ? 'The graphics chip stopped the picture. Close other heavy pages and apps, then reload the game.' : /WebGL|context/i.test(e.message ?? '') ? 'This browser cannot open 3D graphics (WebGL 2). Try a current Chrome, Safari or Firefox, with hardware acceleration switched on.' : 'The game could not start' + (e.message ? ': ' + e.message : '.')); };
  // Builds the picture in the wanted quality. A game under way goes on where it is, on a new canvas.
  const launch = async (want, note = say) => {
    let from = game, chosen = want, replaced = false;
    for (;;) {
      if (from && !replaced) { from.stop(); from.offLost?.(); const c = from.canvas.cloneNode(); from.canvas.replaceWith(c); c.removeAttribute('style'); from.dispose({ keepSound: true }); }
      replaced = false; const canvas = $('sea'), g = new Game(); let bad; await g.init(canvas, { quality: chosen, sea: from?.sea ?? q.get('sea') ?? store.get('sea', 'light'), sky: from?.light ?? q.get('sky') ?? store.get('sky', 'noon'), start: from?.start?.id ?? q.get('start') ?? store.get('start'), tiles, from, onProgress: note }).catch(e => { e.lost = !!g.renderer?.getContext().isContextLost(); g.over = true; g.dispose({ keepSound: true }); bad = e; });
      // Lost while the shaders were being made: Safari then hands out null instead of a shader and init throws. Again on a new canvas, one quality lower.
      if (bad) { if (!bad.lost || ++lost > 2) throw bad; lostAt = Date.now(); chosen = LOWER[g.quality] ?? 'low'; const c = canvas.cloneNode(); canvas.replaceWith(c); c.removeAttribute('style'); replaced = true; continue; }
      g.auto = want === 'auto' || g.auto;
      // Lost while it was loading, which is when phones run out of memory: nobody listened yet, and she would lie ready in front of an empty picture.
      if (g.renderer.getContext().isContextLost()) { if (++lost > 2) { g.over = true; g.dispose({ keepSound: true }); throw plain('The graphics chip stopped the picture several times. Close other heavy pages, then start again.'); } lostAt = Date.now(); chosen = LOWER[g.quality] ?? 'low'; from = g; continue; }
      if (from) { g.rig.set(from.rig.view); g.model.setView?.(from.rig.view); }
      // Out of sight nothing can be drawn anew: then it waits until the page is seen again. Only losses that follow each other quickly count.
      const onLost = e => { e.preventDefault(); g.stop(); g.audio.setPaused(true); const now = Date.now(); if (now - lostAt > 60000) lost = 0; lostAt = now; if (++lost > 2) return fail(plain('The graphics chip stopped the picture several times. Close other heavy pages, then start again.')); say('The graphics chip stopped the picture. Starting it again.'); hud?.busy('The graphics chip stopped the picture. Starting it again.'); const again = () => document.hidden ? document.addEventListener('visibilitychange', again, { once: true }) : change(want, LOWER[g.quality] ?? 'low'); setTimeout(again, 800); };
      canvas.addEventListener('webglcontextlost', onLost); g.offLost = () => canvas.removeEventListener('webglcontextlost', onLost);
      if (!still && g.auto && !g.settle()) { chosen = LOWER[g.quality]; from = g; continue; }
      g.onTooSlow = k => change('auto', k); game = window.game = g; return g;
    }
  };
  const change = async (want, lighter) => {
    if (busy) return; busy = true; if ($('note').hidden) hud?.busy('Changing the picture'); await new Promise(r => setTimeout(r, 60));
    try { const g = await launch(lighter ?? want, () => {}); g.auto = want === 'auto'; g.asked = !!lighter; hud.attach(g, want); g.audio.setPaused(document.hidden); g.run(); if (!$('start').hidden) say('Ready to cast off'); } catch (e) { fail(e); } finally { busy = false; hud?.busy(''); }
  };
  try {
    game = await launch(quality); hud = window.hud = bindHud(game, { SEAS, SKIES, VIEWS, store, quality: TIERS[quality] ? quality : 'auto', change, lake: game.lake });
    document.addEventListener('visibilitychange', () => game.pause(document.hidden));
    if (still) game.advance(0.5); else game.run(); window.ready = true; if (!still) { game.ocean.warm(); game.audio.prepare?.(); }
  } catch (e) { fail(e); }
}
