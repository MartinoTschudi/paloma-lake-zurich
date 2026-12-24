// What stands mirrored in the lake: land and boat, drawn from below the surface, and prepared so that rough water can read it blurred.
//
// Land: one picture from the camera's mirror place, always level and with a shifted lens, so that everything upright is upright in it.
// Waves tilt the mirror mostly along the line of sight, which stretches an image upwards and downwards far more than sideways
// (sideways only by the sine of the angle under which one looks at the water). So the picture is kept in several copies, each blurred
// further along its columns, and mip levels add the little blur across. A reader picks both freely: that makes the long streaks.
// Boat: a second, small picture fitted tightly around her (uMirrorBoat), because close by the place where a ray leaves the water matters. Its edges are smoothed
// by several samples: it is read at its own size, and on glassy water every step along the hull would show.
// Land and boat take turns, one picture each: the land is looked up where it stands and the boat's picture goes with the boat, so that nothing
// lags behind. Who turns the view faster than that allows (TURN) gets both at once.
// Layers of uMirror: 0..K-1 land with growing blur, K 1/distance of the land and its cover. rgb is weighted with the cover a.
import * as THREE from 'three';
import { Pass, target } from '../../../src/gpu/pass.js';
import { RawArray } from './raw-array.js';

// size of the pictures; samples per edge pixel of the land; vertical blur (px, one sigma) of the copies after the first
const TIERS = {
  low: { w: 512, h: 288, boat: 256, samples: 0, blur: [7, 34] },
  medium: { w: 768, h: 448, boat: 384, samples: 2, blur: [4, 16, 64] },
  high: { w: 1024, h: 640, boat: 640, samples: 4, blur: [5, 21, 90] },
};
const LOW = -0.045, UP = 0.80, MARGIN = 1.10, WIDEST = 1.7;        // tangents: lowest and highest elevation in the picture; room beside the view; half width at most
const NEAR = 0.3, FAR = 120000, BOAT_R = 3.5, SINK = 0.015;        // m; SINK: the boat's picture reaches this far under the water line, or light would show between hull and image
const TURN = 0.02;         // rad that the view may turn from one picture to the next before land and boat are both drawn at once; also the growth of its width, as a share
const f1 = x => { const s = String(+x.toPrecision(8)); return /[.e]/.test(s) ? s : s + '.0'; };

const TAKE = lake => /* glsl */`
${lake ? lake.glsl : ''}
uniform sampler2D uColor, uDepth; uniform mat4 uInv, uMat; uniform vec3 uFrom;
layout(location = 0) out vec4 o; layout(location = 1) out vec4 far; layout(location = 2) out vec4 same;
void main() {
  vec2 uv = vUv;${lake ? `
  // Below the line of a shore the picture shows the land from underneath. No flat water mirrors that, but the blur would take it in. There a tilted
  // facet meets the next wave, which mirrors the shore once more: so the picture is folded up at the line of the shore, column by column.
  vec4 q = uInv * vec4(vUv * 2.0 - 1.0, 0.0, 1.0); vec3 e = q.xyz / q.w - uFrom; float flatly = length(e.xz), rise = e.y / flatly;
  if (rise > 0.0005 && lakeAt(uFrom.xz + e.xz / flatly * (-uFrom.y / rise)).y < -0.4) {
    vec2 a = e.xz / flatly; float far_ = -uFrom.y / rise, t = 0.0; for (int i = 0; i < 12; i++) { float s = lakeAt(uFrom.xz + a * t).y; if (s < 0.15 || t > far_) break; t += s; }
    vec4 c = uMat * vec4(uFrom + vec3(a.x, -uFrom.y / max(t, 0.2), a.y) * 100.0, 1.0); uv.y = min(max(2.0 * (c.y / c.w * 0.5 + 0.5) - vUv.y, vUv.y), 0.999);
  }` : ''}
  // Several samples of the drawn picture are already mixed in it: its alpha is the cover. Cover from the depth would fray.
  vec4 c = textureLod(uColor, uv, 0.0); float a = clamp(c.a, 0.0, 1.0), z = textureLod(uDepth, uv, 0.0).r; vec4 p = uInv * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0);
  o = same = vec4(min(c.rgb, vec3(300.0)), a); far = z < 1.0 ? vec4(1.0 / max(distance(p.xyz / p.w, uFrom), 1.0), 1.0, 0.0, 0.0) : vec4(0.0);
}`;
// Blur along the columns. Below the horizon the picture is folded up again: a facet that points down sees the next wave, which mirrors the same land.
const STREAK = /* glsl */`
uniform sampler2D uMap; uniform vec4 uStep; layout(location = 0) out vec4 o; layout(location = 1) out vec4 same;              // step (v), horizon (v)
void main() {
  vec4 s = vec4(0.0); float w = 0.0;
  for (int i = -4; i <= 4; i++) { float x = float(i) / 4.0 * 2.2, g = exp(-0.5 * x * x), v = vUv.y + float(i) * uStep.x; v = uStep.y + abs(v - uStep.y); s += g * step(v, 1.0) * textureLod(uMap, vec2(vUv.x, v), 0.0); w += g; }
  o = same = s / w;
}`;
const COPY = /* glsl */`uniform sampler2D uColor; out vec4 o; void main() { vec4 c = textureLod(uColor, vUv, 0.0); o = vec4(min(c.rgb, vec3(300.0)), clamp(c.a, 0.0, 1.0)); }`;

export const lakeMirrorGLSL = quality => { const T = TIERS[quality], K = T.blur.length + 1, r = T.blur.length > 1 ? T.blur[1] / T.blur[0] : 4; return /* glsl */`
uniform highp sampler2DArray uMirror; uniform highp sampler2D uMirrorBoat; uniform mat4 uMirrorMat, uMirrorBoatMat;
uniform vec4 uMirrorInfo;                                                 // 1 / full width in tangents, horizon (v), land there, boat there
const float MIRROR_W = ${f1(T.w)}, MIRROR_H = ${f1(T.h)};
vec3 mirrorAt(vec3 p) { vec4 c = uMirrorMat * vec4(p, 1.0); return vec3(c.xy / max(c.w, 1e-3) * 0.5 + 0.5, c.w); }
// Metres from the point p on the water to the land that a flat lake would show there; very far where it shows the sky.
float mirrorReach(vec3 p, float dist) {
  if (uMirrorInfo.z < 0.5) return 1e5; vec3 q = mirrorAt(p); vec2 d = textureLod(uMirror, vec3(clamp(q.xy, 0.001, 0.999), ${f1(K)}), 2.0).rg; return d.y < 0.02 ? 1e5 : max(d.y / d.x - dist, 0.5);
}
// Land mirrored at uv, blurred by up (along the column) and side (across), both one sigma in uv. a = cover, rgb already weighted with it.
vec4 mirrorLand(vec3 q, float up, float side) {
  if (uMirrorInfo.z < 0.5 || q.z <= 0.0 || q.y > 1.0) return vec4(0.0); q.y = uMirrorInfo.y + abs(q.y - uMirrorInfo.y);
  float s = up * MIRROR_H / ${f1(T.blur[0])}, k = s < 1.0 ? s : 1.0 + log2(s) * ${f1(1 / Math.log2(r))}, i = min(floor(k), ${f1(K - 2)}), lod = log2(max(2.2 * side * MIRROR_W, 1.0)), over = max(log2(s / ${f1(T.blur[T.blur.length - 1] / T.blur[0])}), 0.0);
  vec2 uv = vec2(clamp(q.x, 0.001, 0.999), min(q.y, 0.999)); k = min(k - i, 1.0); lod = max(lod, over);
  return mix(textureLod(uMirror, vec3(uv, i), lod), textureLod(uMirror, vec3(uv, i + 1.0), lod), k) * (1.0 - smoothstep(0.90, 1.0, q.y));
}
vec4 mirrorBoat(vec3 p, float lod) {
  vec4 c = uMirrorBoatMat * vec4(p, 1.0); vec2 uv = c.xy / c.w * 0.5 + 0.5; if (c.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec4(0.0); return textureLod(uMirrorBoat, uv, max(lod - ${f1(Math.log2(T.w / T.boat))}, 0.0));
}
`; };

// Moves the near plane of a projection onto the water, so that nothing below it is drawn, whatever the material (Lengyel 2005).
const _p = new THREE.Plane(), _q = new THREE.Vector4(), _c = new THREE.Vector4(), _n = new THREE.Matrix3();
function cutAt(camera, y) {
  _p.set(new THREE.Vector3(0, 1, 0), -y).applyMatrix4(camera.matrixWorldInverse, _n.getNormalMatrix(camera.matrixWorldInverse)); _c.set(_p.normal.x, _p.normal.y, _p.normal.z, _p.constant); const e = camera.projectionMatrix.elements;
  _q.set((Math.sign(_c.x) + e[8]) / e[0], (Math.sign(_c.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]); _c.multiplyScalar(2 / _c.dot(_q)); e[2] = _c.x; e[6] = _c.y; e[10] = _c.z + 1; e[14] = _c.w; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

export class LakeMirror {
  // lake: {glsl, uniforms} with lakeAt(), to know where the shore is
  constructor(renderer, { quality = 'high', lake = null } = {}) {
    // The water reads 14 textures in its pixels and 4 more in its vertices. A chip allows 16 for each of the two and 32 together, but three.js counts
    // all of them against 16 and complains in every frame: so it is told the limit that holds for the sum.
    const gl = renderer.getContext(); renderer.capabilities.maxTextures = Math.max(renderer.capabilities.maxTextures, gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS));
    this.renderer = renderer; const T = this.T = TIERS[quality], K = this.K = T.blur.length + 1, lin = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }; this.map = new RawArray(renderer, T.w, T.h, K + 1);
    this.raw = target(T.w, T.h, { ...lin, depthBuffer: true, samples: T.samples }); this.raw.depthTexture = new THREE.DepthTexture(T.w, T.h, THREE.UnsignedIntType); const bh = Math.round(T.boat * T.h / T.w); this.rawBoat = target(T.boat, bh, { ...lin, depthBuffer: true, resolveDepthBuffer: false, samples: T.samples || 2 }); this.boatMap = target(T.boat, bh, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true });
    this.flat = [target(T.w, T.h, lin), target(T.w, T.h, lin)];                         // a shader may not read the texture it draws into, not even another layer: so every copy is written twice
    this.first = this.map.into([0, K], this.flat[0]); this.copies = T.blur.map((_, i) => this.map.into([i + 1], this.flat[1 - i % 2]));
    this.take = new Pass(TAKE(lake), { ...lake?.uniforms, uMat: { value: null }, uColor: { value: this.raw.texture }, uDepth: { value: this.raw.depthTexture }, uInv: { value: new THREE.Matrix4() }, uFrom: { value: new THREE.Vector3() } });
    this.streak = new Pass(STREAK, { uMap: { value: null }, uStep: { value: new THREE.Vector4() } }); this.copy = new Pass(COPY, { uColor: { value: this.rawBoat.texture } });
    this.camera = new THREE.PerspectiveCamera(); this.camera.matrixAutoUpdate = false; this.boatCamera = new THREE.PerspectiveCamera(); this.uniforms = { uMirror: { value: this.map.map }, uMirrorBoat: { value: this.boatMap.texture }, uMirrorMat: { value: new THREE.Matrix4() }, uMirrorBoatMat: { value: new THREE.Matrix4() }, uMirrorInfo: { value: new THREE.Vector4(1, 0, 0, 0) } };
    this._v = new THREE.Vector3(); this._u = new THREE.Vector3(); this._m = new THREE.Matrix4(); this.yaw = this.yawThen = 0; this.wideThen = 1; this.tick = 0; this.moved = true; this.boat = new THREE.Matrix4(); this.seen = new THREE.Matrix4(); this.at = new THREE.Vector3(); this.from = new THREE.Vector3(); this.look = new THREE.Vector3();
  }
  // Where the boat is now, before draw(): matrix of her root
  setBoat(matrix) { this.boat.copy(matrix); }
  setOrigin(dx = 0, dz = 0) { this.moved = true; void dx; void dz; }       // the picture of the last frame no longer fits: draw at once
  // Half width of the picture in tangents, so that it holds every direction the view sees plus some that waves turn into it
  _wide(camera) {
    const v = this._v, c = camera.position; v.set(0, 0, -1).applyQuaternion(camera.quaternion); const yaw = Math.atan2(v.x, -v.z); let w = 0;
    for (let i = 0; i < 4; i++) { v.set(i & 1 ? 1 : -1, i & 2 ? 1 : -1, 0.5).unproject(camera).sub(c); let d = Math.atan2(v.x, -v.z) - yaw; d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); w = Math.max(w, d); }
    this.yaw = yaw; return Math.min(WIDEST, Math.tan(Math.min(w, 1.3)) * MARGIN);
  }
  // scene: with everything in it. camera: the view. land, boat: numbers of the layers to draw (land may be empty). boatAt: position of the boat (render space).
  // waterY: height of the water around her. The scene's clear colour must be transparent black.
  draw(scene, camera, { land = [], boat = [], boatAt = null, waterY = 0, timer = null } = {}) {
    const r = this.renderer, I = this.uniforms.uMirrorInfo.value, shadows = r.shadowMap.needsUpdate; r.shadowMap.needsUpdate = false; const run = timer ? (n, f) => timer.time(n, f) : (_, f) => f();
    const mine = this.tick++ % 2 === 0, near = boat.length && boatAt && camera.position.distanceTo(boatAt) < 70, wide = this._wide(camera), turn = Math.abs(Math.atan2(Math.sin(this.yaw - this.yawThen), Math.cos(this.yaw - this.yawThen)));
    const doLand = land.length && (this.moved || mine || turn > TURN || wide > this.wideThen * (1 + TURN) || camera.position.distanceTo(this.at) > 3), doBoat = near && (this.moved || !mine || !I.w || this._strays(camera));
    if (doLand) run('mirror land', () => this._land(scene, camera, land, wide)); if (doBoat) run('mirror boat', () => this._boat(scene, camera, boat, boatAt, waterY));
    I.z = land.length ? 1 : 0; I.w = near ? 1 : 0; if (doLand || doBoat) run('mirror copies', () => { if (doLand) { this._prepare(); this.map.makeMips(); } if (doBoat) this.copy.render(r, this.boatMap); });
    if (near) this.uniforms.uMirrorBoatMat.value.copy(this.boat).invert().premultiply(this.seen); r.setRenderTarget(null); r.shadowMap.needsUpdate = shadows; this.moved = false;
  }
  // Has the eye moved about the boat by more than her picture can bear?
  _strays(camera) {
    const v = this._v.copy(camera.position).applyMatrix4(this._m.copy(this.boat).invert()), far = v.distanceTo(this.from) > 0.02 * Math.max(v.length(), 1); if (far) return true;
    return this._u.set(0, 0, -1).transformDirection(camera.matrixWorld).transformDirection(this._m).dot(this.look) < Math.cos(TURN / 2);
  }
  _land(scene, camera, layers, wide) {
    const m = this.camera, r = this.renderer, k = NEAR; this.yawThen = this.yaw; this.wideThen = wide; this.at.copy(camera.position); m.position.set(camera.position.x, -Math.max(camera.position.y, 0.05), camera.position.z); m.quaternion.setFromAxisAngle(this._u.set(0, 1, 0), -this.yaw); m.updateMatrix(); m.updateMatrixWorld(true);
    m.projectionMatrix.makePerspective(-wide * k, wide * k, UP * k, LOW * k, NEAR, FAR); m.projectionMatrixInverse.copy(m.projectionMatrix).invert(); cutAt(m, 0.0);
    this.uniforms.uMirrorMat.value.multiplyMatrices(m.projectionMatrix, m.matrixWorldInverse); this.uniforms.uMirrorInfo.value.x = 0.5 / wide; this.uniforms.uMirrorInfo.value.y = -LOW / (UP - LOW);
    m.layers.disableAll(); for (const l of layers) m.layers.enable(l); r.setRenderTarget(this.raw); r.clear(); r.render(scene, m);
  }
  _prepare() {
    const r = this.renderer, u = this.take.uniforms, s = this.streak.uniforms.uStep.value, T = this.T; u.uInv.value.copy(this.uniforms.uMirrorMat.value).invert(); u.uMat.value = this.uniforms.uMirrorMat.value; u.uFrom.value.copy(this.camera.position); this.take.render(r, this.first); let was = 0;
    T.blur.forEach((b, i) => { this.streak.uniforms.uMap.value = this.flat[i % 2].texture; s.set(Math.sqrt(b * b - was * was) * 2.2 / 4 / T.h, this.uniforms.uMirrorInfo.value.y, 0, 0); this.streak.render(r, this.copies[i]); was = b; });
  }
  _boat(scene, camera, layers, at, y) {
    const m = this.boatCamera, r = this.renderer, c = camera.position, v = this._v, d = Math.max(0.3, Math.hypot(c.x - at.x, 2 * y - c.y - at.y - 0.5, c.z - at.z)); m.position.set(c.x, 2 * y - Math.max(c.y, y + 0.05), c.z);
    if (d > BOAT_R * 1.15) { m.up.set(0, 1, 0); m.lookAt(v.set(at.x, at.y + 0.5, at.z)); const t = Math.tan(Math.asin(BOAT_R / d)), h = t * 0.75, k = 0.12; m.projectionMatrix.makePerspective(-t * k, t * k, h * k, -h * k, k, 300); }      // she is longer than high
    else { v.set(0, 0, -1).applyQuaternion(camera.quaternion); v.y = -v.y; this._u.set(0, 1, 0).applyQuaternion(camera.quaternion); m.up.set(-this._u.x, this._u.y, -this._u.z); m.lookAt(v.add(m.position)); m.projectionMatrix.copy(camera.projectionMatrix); m.projectionMatrix.elements[0] *= 0.98; m.projectionMatrix.elements[5] *= 0.98; }       // a little room for the next picture
    m.projectionMatrixInverse.copy(m.projectionMatrix).invert(); m.updateMatrixWorld(true); this.seen.multiplyMatrices(m.projectionMatrix, m.matrixWorldInverse).multiply(this.boat); cutAt(m, y - SINK);
    this._m.copy(this.boat).invert(); this.from.copy(c).applyMatrix4(this._m); this.look.set(0, 0, -1).transformDirection(camera.matrixWorld).transformDirection(this._m);
    m.layers.disableAll(); for (const l of layers) m.layers.enable(l); r.setRenderTarget(this.rawBoat); r.clear(); r.render(scene, m);
  }
  dispose() { this.raw.depthTexture.dispose(); for (const x of [this.map, this.raw, this.rawBoat, this.boatMap, ...this.flat, this.take, this.streak, this.copy]) x.dispose(); }
}
