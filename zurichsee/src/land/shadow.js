// Shadows of terrain, houses and trees. Nothing of that moves, so a map is drawn once, fixed to the world, and only again when the sun or the place has moved enough or finer tiles have arrived.
// Each redraw is spread over frames into a spare layer that is put on show when it is complete: nobody ever sees half a map.
// Four nested maps: round the boat, the near shore, the whole valley side to side (ridges at low sun), the Alps.
import * as THREE from 'three';
import { Pass, target } from '../../../src/gpu/pass.js';
import { SHADE, penumbra } from './light.js';

const PER_FRAME = { low: { draws: 6, triangles: 60e3 }, medium: { draws: 12, triangles: 250e3 }, high: { draws: 20, triangles: 600e3 } };
const TURN = [0.12, 0.25, 0.4, 0.4].map(d => Math.cos(d * Math.PI / 180));     // sun turned by more than this: draw again
const MOVE = [0.22, 0.25, 0.35, 0.5];        // the place moved by more than this share of the radius: draw again
const REST = [0.4, 1.5, 4, 30];              // s, least time between two redraws of one map when only tiles have changed
const LOWEST = 0.035;                        // sine of the lowest sun for which the maps are laid out
const BLOCK = 4;                             // texels of the map in one texel of the map of the things in the way

export class LandShadow {
  // casters: {list(cascade, test, out): fills out with objects to draw; prepare(objects)}
  constructor(renderer, uniforms, quality) {
    this.renderer = renderer; this.u = uniforms; const Q = this.Q = SHADE[quality], gl = this.gl = renderer.getContext(), T = gl.TEXTURE_2D_ARRAY, n = Q.maps.length; this.limit = PER_FRAME[quality]; this.layers = n + 1;
    this.tex = gl.createTexture(); renderer.state.bindTexture(T, this.tex); gl.texStorage3D(T, 1, Q.depth16 ? gl.DEPTH_COMPONENT16 : gl.DEPTH_COMPONENT24, Q.size, Q.size, this.layers);
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(T, k, v); renderer.state.unbindTexture();
    this.map = new THREE.ExternalTexture(this.tex); uniforms.uLandShade.value = this.map;
    this.frames = []; for (let i = 0; i < this.layers; i++) { const f = gl.createFramebuffer(), t = new THREE.WebGLRenderTarget(Q.size, Q.size, { depthBuffer: true }); renderer.state.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this.tex, 0, i); gl.drawBuffers([gl.NONE]); gl.clearDepth(1); renderer.state.buffers.depth.setMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); renderer.setRenderTargetFramebuffer(t, f); this.frames.push([f, t]); }
    renderer.state.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (Q.maps[0].soft) {     // smallest depth in each block of the finest map: a quick answer to "how far away is what stands in the way"
      this.block = new THREE.WebGLArrayRenderTarget(Q.size / BLOCK, Q.size / BLOCK, this.layers, { type: THREE.HalfFloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false }); uniforms.uLandBlock.value = this.block.texture;
      this.blockPass = new Pass(/* glsl */`uniform highp sampler2DArray uMap; uniform float uLayer; out vec4 o; void main() { ivec2 p = ivec2(gl_FragCoord.xy) * ${BLOCK}; float z = 1.0; for (int y = 0; y < ${BLOCK}; y++) for (int x = 0; x < ${BLOCK}; x++) z = min(z, texelFetch(uMap, ivec3(p + ivec2(x, y), int(uLayer)), 0).r); o = vec4(z); }`, { uMap: { value: this.map }, uLayer: { value: 0 } });
    }
    this.camera = new THREE.OrthographicCamera(); this.camera.matrixAutoUpdate = false; this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = false; this.group = new THREE.Group(); this.scene.add(this.group);
    this.maps = Q.maps.map((m, i) => ({ ...m, i, layer: i, drawn: false, dirty: true, since: 1e9, at: [0, 0], sun: new THREE.Vector3(), plan: null })); this.spare = n; this.job = null; this.jobs = 0; this.origin = { x: 0, z: 0 }; this.drawnNow = 0; this._v = new THREE.Vector3(); this.list = [];
  }
  setOrigin(x, z) { this.origin.x = x; this.origin.z = z; for (const m of this.maps) if (m.drawn) this.#rows(m); }
  // Something that casts shadows has come, gone or changed its detail inside this box (world, m).
  touch(x0, z0, x1, z1) { for (const m of this.maps) { if (m.i === 3) continue; const r = m.half * 1.2; if (x1 > m.at[0] - r && x0 < m.at[0] + r && z1 > m.at[1] - r && z0 < m.at[1] + r) m.dirty = true; } }

  // Where the map lies: a box in directions right, up (both across the light) and towards the sun, set down on whole texels of the world so that edges stand still.
  #plan(m, sun, x, z) {
    const s = new THREE.Vector3(sun.x, Math.max(sun.y, LOWEST), sun.z).normalize(), right = new THREE.Vector3(s.z, 0, -s.x).normalize(), up = new THREE.Vector3().crossVectors(s, right), el = s.y, flat = Math.sqrt(1 - el * el);
    const hx = m.half, hy = Math.min(m.half, m.half * el + 0.5 * m.tall * flat + 4), t = 2 * hx / this.Q.size, ty = 2 * hy / this.Q.size, mid = 0.5 * m.tall * 0.8, down = m.half * flat + 0.6 * m.tall * el + 20, up_ = m.half * flat + Math.min(m.up, m.tall * 1.3 / Math.max(el, 0.02));
    const a = Math.round((x * right.x + z * right.z) / t) * t, b = Math.round((x * up.x + mid * up.y + z * up.z) / ty) * ty, c = x * s.x + mid * s.y + z * s.z; return { s, right, up, hx, hy, a, b, c, down, up_, range: down + up_, t, ty };
  }
  #rows(m) {      // rows of the matrix for this origin of render space
    const p = m.plan, u = this.u, { x, z } = this.origin, row = (v, e, k, o) => v.set(e.x * k, e.y * k, e.z * k, o); row(u.uLandShadeX.value[m.i], p.right, 0.5 / p.hx, (x * p.right.x + z * p.right.z - p.a) * 0.5 / p.hx + 0.5); row(u.uLandShadeY.value[m.i], p.up, 0.5 / p.hy, (x * p.up.x + z * p.up.z - p.b) * 0.5 / p.hy + 0.5);
    row(u.uLandShadeZ.value[m.i], p.s, -1 / p.range, (p.c + p.up_ - x * p.s.x - z * p.s.z) / p.range); const texel = Math.max(p.t, p.ty), n = this.Q.size; u.uLandShadeL.value[m.i].set(m.layer, texel, 1, (0.02 + 0.35 * texel) / p.range); u.uLandShadeS.value[m.i].set(1 / n, 1 / n * p.t / p.ty, penumbra(p.range, 2 * p.hx), 0);
  }
  #aim(p) {        // the sun as a camera, in the render space of this frame
    const c = this.camera, { x, z } = this.origin, e = c.matrixWorld.elements, a = p.a - (x * p.right.x + z * p.right.z), b = p.b - (x * p.up.x + z * p.up.z), d = p.c + p.up_ - (x * p.s.x + z * p.s.z); c.left = -p.hx; c.right = p.hx; c.top = p.hy; c.bottom = -p.hy; c.near = 0; c.far = p.range; c.updateProjectionMatrix();
    for (const [i, v] of [[0, p.right], [4, p.up], [8, p.s]]) { e[i] = v.x; e[i + 1] = v.y; e[i + 2] = v.z; } e[12] = p.right.x * a + p.up.x * b + p.s.x * d; e[13] = p.right.y * a + p.up.y * b + p.s.y * d; e[14] = p.right.z * a + p.up.z * b + p.s.z * d; c.matrixWorldInverse.copy(c.matrixWorld).invert(); c.matrix.copy(c.matrixWorld);
  }
  // Does a box (world, m) throw a shadow into the map?
  hits(p, x0, y0, z0, x1, y1, z1) {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2, ex = (x1 - x0) / 2, ey = (y1 - y0) / 2, ez = (z1 - z0) / 2, over = (e, at, h) => Math.abs(cx * e.x + cy * e.y + cz * e.z - at) < h + ex * Math.abs(e.x) + ey * Math.abs(e.y) + ez * Math.abs(e.z);
    return over(p.right, p.a, p.hx) && over(p.up, p.b, p.hy) && over(p.s, p.c + (p.up_ - p.down) / 2, p.range / 2);
  }

  // boat: {x, z, vx, vz} world. collect(cascade, plan, out): fills out with {object, triangles}. now: draw everything at once (behind the start screen).
  update(dt, sun, boat, collect, now = false) {
    if (now && this.job) { const m = this.job.m; m.dirty = true; m.since = 1e3; this.job = null; this.list.length = 0; }        // begun before the last tiles came (the first picture is drawn while they are under way): start again with all of them
    this.drawnNow = 0; for (const m of this.maps) m.since += dt; if (sun.y < -0.05) { for (const m of this.maps) this.u.uLandShadeL.value[m.i].z = 0; return; }
    do { if (!this.job && !this.#begin(sun, boat, collect, now)) return; this.#work(now); } while (now);
  }
  #begin(sun, boat, collect, now) {
    let best = null, most = 0;
    for (const m of this.maps) {
      const lead = m.i === 0 ? 2.0 : 6, x = boat.x + (boat.vx || 0) * lead, z = boat.z + (boat.vz || 0) * lead, moved = Math.hypot(x - m.at[0], z - m.at[1]) / (m.half * MOVE[m.i]), turned = m.drawn ? (1 - m.sun.dot(sun)) / (1 - TURN[m.i]) : 0;
      const need = !m.drawn ? 100 - m.i : Math.max(moved > 1 ? moved + 1 : 0, turned > 1 ? 2 + Math.min(turned, 20) - 0.3 * m.i : 0, m.dirty && m.since > (now ? 0 : REST[m.i]) ? 1 : 0); if (need > most) { most = need; best = m; m.next = [x, z]; }
    }
    if (!best) return false; const m = best, plan = this.#plan(m, sun, ...m.next); this.list.length = 0; collect(m.i, plan, this.list); m.dirty = false; m.at = m.next; this.job = { m, plan, sun: sun.clone(), at: m.next, next: 0 }; return true;        // at: from now on touch() asks about the new place, or tiles that come while the map is being drawn would be forgotten
  }
  #work(now) {
    const { m, plan, next } = this.job, r = this.renderer, g = this.group, L = this.limit, list = this.list; let i = next, sum = 0; g.children.length = 0;
    for (; i < list.length && (now || i === next || (i - next < L.draws && sum + list[i].triangles < L.triangles)); i++) { sum += list[i].triangles; g.children.push(list[i].object); }
    this.#aim(plan); const old = r.getRenderTarget(), face = r.getActiveCubeFace(), level = r.getActiveMipmapLevel(), auto = r.autoClear, sm = r.shadowMap.autoUpdate, eye = this.u.uLandEye.value, w = eye.w; r.autoClear = false; r.shadowMap.autoUpdate = false; eye.w = 0; r.setRenderTarget(this.frames[this.spare][1]); if (next === 0) r.clear(false, true, false); if (g.children.length) r.render(this.scene, this.camera);
    g.children.length = 0; eye.w = w; this.job.next = i; this.drawnNow = sum;
    if (i >= list.length) {
      if (this.block && m.i === 0) { const gl = this.gl, T = gl.TEXTURE_2D_ARRAY, mode = v => { r.state.bindTexture(T, this.tex); gl.texParameteri(T, gl.TEXTURE_COMPARE_MODE, v); gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, v === gl.NONE ? gl.NEAREST : gl.LINEAR); gl.texParameteri(T, gl.TEXTURE_MAG_FILTER, v === gl.NONE ? gl.NEAREST : gl.LINEAR); r.state.unbindTexture(); }; mode(gl.NONE); this.blockPass.uniforms.uLayer.value = this.spare; this.blockPass.render(r, this.block, this.spare); mode(gl.COMPARE_REF_TO_TEXTURE); }
      const free = m.layer; m.layer = this.spare; this.spare = free; m.plan = plan; m.sun.copy(this.job.sun); m.at = this.job.at; m.drawn = true; m.since = 0; this.#rows(m); this.job = null; this.jobs++; list.length = 0;
    }
    r.setRenderTarget(old, face, level); r.autoClear = auto; r.shadowMap.autoUpdate = sm;
  }
  // An object that is about to be thrown away: a map half drawn with it starts again.
  drop(object) { if (!this.job || !object || !this.list.some(e => e.object === object)) return; this.job.m.dirty = true; this.job.m.since = 1e3; this.job = null; this.list.length = 0; }
  get complete() { return this.maps.every(m => m.drawn); }
  dispose() { const gl = this.gl; for (const [f, t] of this.frames) { gl.deleteFramebuffer(f); this.renderer.properties.remove(t); } gl.deleteTexture(this.tex); this.renderer.properties.remove(this.map); this.block?.dispose(); this.blockPass?.dispose(); }
}
