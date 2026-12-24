// How strong is the graphics chip? A short, fixed piece of work, timed. Names say little: browsers hide them, and a busy or hot chip is a slower one.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';
const REFERENCE = 0.17;           // ms for one round on an Apple M5 Pro with 20 graphics cores, quiet
export function gauge(renderer) {
  const gl = renderer.getContext(), px = new Uint8Array(4), n = 64, data = new Float32Array(n * n * 4).map((_, i) => Math.sin(i * 12.9898) * 0.5 + 0.5), half = new Uint16Array(data.length).map((_, i) => THREE.DataUtils.toHalfFloat(data[i]));
  const tex = new THREE.DataTexture(half, n, n, THREE.RGBAFormat, THREE.HalfFloatType); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = true; tex.needsUpdate = true;
  const t = target(1024, 768), pass = new Pass(/* glsl */`uniform sampler2D t; uniform float s; out vec4 o; void main() { vec4 a = vec4(0.0); vec2 p = vUv * 9.0 + s; for (int i = 0; i < 14; i++) { vec4 q = textureLod(t, p + a.xy * 0.13, 1.5); a = a * 0.7 + sqrt(abs(q * q.yzwx + 0.01)) * exp(-q.w); p = p * 1.31 + normalize(q.xy + 0.1); } o = a; }`, { t: { value: tex }, s: { value: 0 } });
  const round = k => { const from = performance.now(); for (let i = 0; i < k; i++) { pass.uniforms.s.value = i * 0.37; pass.render(renderer, t); } renderer.setRenderTarget(t); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.getError(); const s = renderer.properties.get(t).__webglFramebuffer; if (s) { const f = new Float32Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, f); gl.getError(); } renderer.setRenderTarget(null); return (performance.now() - from) / k; };
  round(1); let k = 2, ms = round(k), best = ms; const from = performance.now(); while (performance.now() - from < 90) { ms = round(k); best = Math.min(best, ms); if (ms * k < 10) k *= 2; }                     // chips need some milliseconds to wake up
  pass.dispose(); t.dispose(); tex.dispose(); return { ms: best, strength: REFERENCE / best };
}
