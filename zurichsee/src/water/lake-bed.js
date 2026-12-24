// The under-water picture: bed and hull as lit THROUGH the water, with caustics, and in alpha the height y of what is seen. One texture
// instead of colour and depth, and the costly part is paid once per bed pixel. What lies above the surface passes unchanged.
//
// The picture reaches further down than the view: a ray that enters the water bends downwards, so near the lower edge of the screen
// it meets ground that the camera itself does not see.
import * as THREE from 'three';
import { Pass, target } from '../../../src/gpu/pass.js';
import { oceanGLSL } from '../ocean/index.js';
import { LAKE_WATER, INDEX } from './optics.js';

const NONE = -60000;                                   // y that stands for "nothing there"; largest half float is 65504
const SHARE = { low: 0.5, medium: 0.5, high: 0.6 }, BELOW = 0.25, BESIDE = 0.03;          // size against the main picture; how much further down and to each side it reaches, share of the picture
const DEEP = 16;                                       // m below which nothing of the bed comes back up
const f1 = x => { const s = String(+x.toPrecision(8)); return /[.e]/.test(s) ? s : s + '.0'; }, v3 = a => `vec3(${a.map(f1).join(', ')})`;

// Sunlight on the bed: a ray that meets the slope s of the surface is bent by (1 - 1/n) s, so depth D it lands D (1 - 1/n) s further uphill.
// For a point on the bed the place where its light came in is found by going back twice; how much the rays crowd there is one over
// the area that a small square of surface is spread to (its Jacobian). The disc of the sun and scattering blur it more with depth.
const CAUSTIC = tier => tier < 1 ? 'float caustic(vec2 p, float D, vec4 G, float gust, float foot) { return 1.0; }' : /* glsl */`
vec2 tilt(vec2 p, float blur, vec4 G, float gust) {
  vec4 t = uOceanTile[2]; vec2 s = G.z * gust * textureLod(uOceanSlope, vec3(oceanTurn(t, p) + t.zw, 2.0), log2(blur) + uOceanLod.z).xy; float l = log2(blur) + uOceanLod.w;
  t = uOceanTile[1]; s += G.y * textureLod(uOceanSlope, vec3(oceanTurn(t, p) + t.zw, 1.0), 0.0).xy;
  if (l < 6.0) { t = uOceanTile[3]; s += G.w * gust * textureLod(uOceanSlope, vec3(oceanTurn(t, p) + t.zw, 3.0), max(l, 0.0)).xy; } return s;
}
float caustic(vec2 p, float D, vec4 G, float gust, float foot) {
  float k = D * ${f1(1 - 1 / INDEX)}, b = 0.007 + 0.011 * D + 0.35 * foot; vec2 q = p - k * tilt(p, 2.0 * b, G, gust);${tier > 1 ? ' q = p - k * tilt(q, b, G, gust);' : ''}
  vec2 c = tilt(q, b, G, gust), x = (tilt(q + vec2(b, 0.0), b, G, gust) - c) * (k / b), z = (tilt(q + vec2(0.0, b), b, G, gust) - c) * (k / b);
  float J = abs((1.0 + x.x) * (1.0 + z.y) - x.y * z.x); return min(1.07 / (J + 0.07), 7.0);
}`;

const FS = (tier, landShadow) => /* glsl */`
uniform sampler2D uColor, uDepth; uniform vec3 uCam, uSunDir, uSunColor, uSkyIrr; uniform mat3 uRays; uniform vec3 uNearFar; layout(location = 0) out vec4 o;
OCEAN
${landShadow}
${CAUSTIC(tier)}
void main() {
  float d = textureLod(uDepth, vUv, 0.0).r; if (d >= 0.9999999) { o = vec4(0.0, 0.0, 0.0, ${f1(NONE)}); return; }
  float z = uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x)); vec3 c = textureLod(uColor, vUv, 0.0).rgb, p = uCam + uRays * vec3(vUv * 2.0 - 1.0, 1.0) * z; float D = -p.y;
  if (D > 0.0) {
    if (D > ${f1(DEEP)}) { o = vec4(0.0, 0.0, 0.0, max(p.y, ${f1(NONE)})); return; }
    float up = max(uSunDir.y, 0.0), fall = sqrt(1.0 - (1.0 - up * up) * ${f1(1 / INDEX ** 2)}), glass = 0.02 + 0.98 * pow(1.0 - up, 5.0);        // sine of the sun's height under water; share mirrored away
    vec3 sun = uSunColor * up, share = sun / max(sun + uSkyIrr, vec3(1e-4)), Ts = exp(-${v3(LAKE_WATER.absorb)} * (D / fall)) * (1.0 - glass), Ta = exp(-${v3(LAKE_WATER.absorb)} * (1.2 * D)) * 0.93;
    float C = 1.0, foot = uNearFar.z * z * distance(p, uCam) / max(uCam.y - p.y, 0.05);        // foot: length of the ground under one pixel; a pattern finer than that would only glitter
    if (up > 0.02 && D < 7.0 && foot < 0.4) { vec2 at = p.xz + uSunDir.xz * (D * ${f1(1 / INDEX)} / fall); vec4 lake, G = lakeWaves(at, lake); C = mix(1.0, caustic(at, D, G, oceanGust(at, 0.5, lake.w), foot), smoothstep(0.02, 0.25, D) * smoothstep(7.0, 3.5, D) * smoothstep(0.4, 0.06, foot) * landShadow(vec3(at.x, 0.0, at.y))); }
    c *= share * Ts * C + (1.0 - share) * Ta;
  }
  o = vec4(min(c, vec3(300.0)), p.y);
}`;

export class LakeBed {
  // ocean: OceanGPU (its waves make the caustics). landShadow: {glsl, uniforms} with float landShadow(vec3 pos)
  constructor(renderer, { quality = 'high', ocean, swell = null, landShadow = null } = {}) {
    this.renderer = renderer; this.quality = quality; const tier = { low: 0, medium: 1, high: 2 }[quality];
    this.pass = new Pass(FS(tier, landShadow?.glsl ?? 'float landShadow(vec3 pos) { return 1.0; }').replace('OCEAN', () => oceanGLSL(quality, '', swell)), { ...ocean.uniforms, ...landShadow?.uniforms, uColor: { value: null }, uDepth: { value: null }, uCam: { value: new THREE.Vector3() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color() }, uSkyIrr: { value: new THREE.Color() }, uRays: { value: new THREE.Matrix3() }, uNearFar: { value: new THREE.Vector3() } });
    this.uniforms = { uScene: { value: null }, uBedMat: { value: new THREE.Matrix4() }, uBedRays: this.pass.uniforms.uRays }; this.camera = new THREE.PerspectiveCamera(); this.camera.matrixAutoUpdate = false; this.under = this.out = null; this._a = new THREE.Vector3(); this._b = new THREE.Vector3(); this._c = new THREE.Vector3();
  }
  // w, h: pixels of the main picture
  setSize(w, h) {
    this._drop(); const s = SHARE[this.quality], W = Math.round(w * s * (1 + 2 * BESIDE)), H = Math.round(h * s * (1 + BELOW)), u = this.pass.uniforms, lin = THREE.LinearFilter;
    this.under = target(W, H, { depthBuffer: true, minFilter: lin, magFilter: lin }); this.under.depthTexture = new THREE.DepthTexture(W, H, THREE.UnsignedIntType); this.out = target(W, H, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: lin, generateMipmaps: true });
    u.uColor.value = this.under.texture; u.uDepth.value = this.under.depthTexture; this.uniforms.uScene.value = this.out.texture;
  }
  // The spray fades where it meets something, and reads that from bed.under.depthTexture. It expects a picture of the same section as the screen: this shifts its look-up.
  fitSpray(spray) {
    const from = 'gl_FragCoord.xy / uDepthRes', to = `(${from} + vec2(${f1(BESIDE)}, ${f1(BELOW)})) / vec2(${f1(1 + 2 * BESIDE)}, ${f1(1 + BELOW)})`; let n = 0;
    spray.object.traverse(o => { const m = o.material; if (m?.fragmentShader?.includes(from) && !m.fragmentShader.includes(to)) { m.fragmentShader = m.fragmentShader.replaceAll(from, to); m.needsUpdate = true; n++; } }); return n;
  }
  // scene: with everything in it. camera: the view. layers: numbers of the layers with the bed, the hull and whatever else stands in the water, all opaque
  draw(scene, camera, layers, sky, timer = null) {
    const c = this.camera, r = this.renderer, u = this.pass.uniforms, e = camera.projectionMatrix.elements, n = camera.near, up = n * (1 + e[9]) / e[5], down = n * (e[9] - 1) / e[5], run = timer ? (k, f) => timer.time(k, f) : (_, f) => f();
    c.position.copy(camera.position); c.quaternion.copy(camera.quaternion); c.near = n; c.far = camera.far; c.fov = camera.fov; c.aspect = camera.aspect; c.updateMatrix(); c.updateMatrixWorld(true); c.projectionMatrix.makePerspective(n * (e[8] - 1 - 2 * BESIDE) / e[0], n * (e[8] + 1 + 2 * BESIDE) / e[0], up, down - BELOW * (up - down), n, c.far); c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    c.layers.disableAll(); for (const l of layers) c.layers.enable(l); r.setRenderTarget(this.under); run('bed picture', () => { r.clear(); r.render(scene, c); });
    rays(c, u.uRays.value, this._a, this._b, this._c); this.uniforms.uBedMat.value.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse); u.uCam.value.copy(c.position); u.uSunDir.value.copy(sky.sunDir); u.uSunColor.value.copy(sky.sunColor); u.uSkyIrr.value.copy(sky.skyIrradiance); u.uNearFar.value.set(n, c.far, 2 / (c.projectionMatrix.elements[5] * this.out.height)); run('bed light', () => this.pass.render(r, this.out)); r.setRenderTarget(null);
  }
  _drop() { if (!this.under) return; this.under.depthTexture.dispose(); this.under.dispose(); this.out.dispose(); this.under = this.out = null; }
  dispose() { this._drop(); this.pass.dispose(); }
}
// Matrix that turns (ndc x, ndc y, 1) into the world vector from the eye to that point one metre along the view axis.
export function rays(camera, out, a, b, c) {
  const e = camera.projectionMatrix.elements; a.set(1 / e[0], 0, 0).applyQuaternion(camera.quaternion); b.set(0, 1 / e[5], 0).applyQuaternion(camera.quaternion); c.set(e[8] / e[0], e[9] / e[5], -1).applyQuaternion(camera.quaternion);
  out.set(a.x, b.x, c.x, a.y, b.y, c.y, a.z, b.z, c.z); return out;
}
