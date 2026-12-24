// From scene light to screen: exposure that adapts like an eye, a little lens bloom, a filmic curve, edge smoothing.
import * as THREE from 'three';
import { Pass, target } from '../gpu/pass.js';

const TONE = /* glsl */`
// AgX (Troy Sobotka), polynomial fit by Benjamin Wrensch: keeps bright reds and sun glitter from turning neon
uniform vec2 look;                 // contrast, colour
vec3 agx(vec3 c) {
  const mat3 I = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 O = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  c = I * max(c, 1e-10); c = clamp((log2(c) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 x2 = c * c, x4 = x2 * x2; c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + 0.4298 * x2 + 0.1191 * c - 0.00232;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = pow(max(c, 0.0), vec3(look.x)); l = dot(c, vec3(0.2126, 0.7152, 0.0722)); c = l + (c - l) * look.y;
  return clamp(O * c, 0.0, 1.0);
}`;

export class Post {
  constructor(renderer, quality) {
    this.renderer = renderer; this.levels = 6; this.bloom = 0.045; this.exposureBias = 0.55; this.wet = 0; this.glare = 1; this.instant = true;
    const U = v => ({ value: v });
    this.down = new Pass(/* glsl */`uniform sampler2D t; uniform vec2 px; uniform float first; out vec4 o;
      vec3 f(vec2 d) { vec3 c = min(textureLod(t, vUv + d * px, 0.0).rgb, 300.0); return first > 0.5 ? c / (1.0 + dot(c, vec3(0.05))) : c; }   // tames single hot pixels
      void main() { vec3 a = f(vec2(0.0)) * 0.125, b = (f(vec2(-1, -1)) + f(vec2(1, -1)) + f(vec2(-1, 1)) + f(vec2(1, 1))) * 0.125,
        c = (f(vec2(-2, 0)) + f(vec2(2, 0)) + f(vec2(0, -2)) + f(vec2(0, 2))) * 0.0625, d = (f(vec2(-2, -2)) + f(vec2(2, -2)) + f(vec2(-2, 2)) + f(vec2(2, 2))) * 0.03125; vec3 s = a + b + c + d; o = vec4(first > 0.5 ? s / max(1.0 - dot(s, vec3(0.05)), 0.02) : s, 1.0); }`, { t: U(null), px: U(new THREE.Vector2()), first: U(0) });
    this.up = new Pass(/* glsl */`uniform sampler2D t, base; uniform vec2 px; uniform float mixUp; out vec4 o; vec3 f(vec2 d) { return textureLod(t, vUv + d * px, 0.0).rgb; }
      void main() { vec3 s = f(vec2(0)) * 4.0 + (f(vec2(1, 0)) + f(vec2(-1, 0)) + f(vec2(0, 1)) + f(vec2(0, -1))) * 2.0 + f(vec2(1, 1)) + f(vec2(-1, 1)) + f(vec2(1, -1)) + f(vec2(-1, -1)); o = vec4(mix(textureLod(base, vUv, 0.0).rgb, s / 16.0, mixUp), 1.0); }`, { t: U(null), base: U(null), px: U(new THREE.Vector2()), mixUp: U(0.62) });
    this.meter = new Pass(/* glsl */`uniform sampler2D t, last, scene; uniform vec2 k, px; uniform vec3 sun; out vec4 o; void main() { float s = 0.0, w = 0.0, g = 0.0; for (int y = 0; y < 14; y++) for (int x = 0; x < 20; x++) { vec2 p = (vec2(x, y) + 0.5) / vec2(20.0, 14.0); vec3 c = textureLod(t, p, 0.0).rgb; float g = exp(-3.0 * dot(p - vec2(0.5, 0.42), p - vec2(0.5, 0.42))); s += g * log2(clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.004, 24.0)); w += g; }
      if (sun.z > 0.5) for (int i = 0; i < 9; i++) { vec2 p = sun.xy + (vec2(i % 3, i / 3) - 1.0) * px * 2.0; vec3 c = textureLod(scene, p, 0.0).rgb; if (all(greaterThan(p, vec2(0.0))) && all(lessThan(p, vec2(1.0)))) g += smoothstep(40.0, 2500.0, max(c.r, c.g)) / 9.0; }
      vec2 l = texelFetch(last, ivec2(0), 0).rg; o = vec4(mix(l, vec2(s / w, g), k), 0.0, 1.0); }`, { t: U(null), last: U(null), scene: U(null), k: U(new THREE.Vector2(1, 1)), px: U(new THREE.Vector2()), sun: U(new THREE.Vector3()) });
    this.tone = new Pass(TONE + /* glsl */`uniform sampler2D t, near, far, meter; uniform float bias, amount, time, clock, wet, aspect; uniform vec3 sun, sunColor; out vec4 o;
      // The last step up of the bloom chain is done here with one read more; a pass of its own at half size cost ten and a target
      vec3 glow(vec2 p) { return mix(textureLod(near, p, 0.0).rgb, textureLod(far, p, 0.0).rgb, 0.62); }
      float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      // Water on the lens, far out of focus: a drop is a soft little lens that shows a wide, blurred view of the scene upside down.
      vec3 h3(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yxz + 33.33); return fract((q.xxy + q.yzz) * q.zyx); }
      vec4 drops(vec2 uv, float n, float run) { vec2 g = uv * vec2(aspect, 1.0) * n; float sp = h3(vec2(floor(g.x), n)).x; g.y += run * 0.1 * (0.15 + sp) * (0.5 * clock - 0.5 * cos(clock * (0.5 + sp) + 40.0 * sp) / (0.5 + sp)); vec2 id = floor(g); vec3 r = h3(id + n * 17.0); float on = (n > 20.0 ? wet * 0.5 - 0.3 : wet * 0.4) - r.z; if (on < 0.0) return vec4(0.0);
        float R = mix(0.13, 0.33, r.x * r.x) * smoothstep(0.0, 0.12, on); vec2 d = fract(g) - 0.5 - (r.xy - 0.5) * 0.3; d += 0.10 * R * sin(d.yx / R * 3.0 + r.xy * 6.0); d.y *= 0.8; float l = length(d) / R; return l > 1.0 ? vec4(0.0) : vec4(d / n / vec2(aspect, 1.0), l, smoothstep(1.0, 0.45, l)); }
      void main() { vec3 c = mix(textureLod(t, vUv, 0.0).rgb, glow(vUv), amount);
        if (wet > 0.004) for (int i = 0; i < 2; i++) { vec4 q = i == 0 ? drops(vUv + 0.37, 26.0, 0.0) : drops(vUv, 10.0, 1.0); if (q.w <= 0.0) continue; vec2 p = clamp(vUv - q.xy * (i == 0 ? 9.0 : 7.0), 0.01, 0.99);
          c = mix(c, mix(glow(p), textureLod(t, p, 0.0).rgb, 0.25) * (1.06 - 0.16 * q.z * q.z), 0.62 * q.w); }
        vec2 mt = texelFetch(meter, ivec2(0), 0).rg; float ev = mt.r;
        if (sun.z * mt.g > 0.002) {                // the lens: a burnt-out core and a wide veil around the uncovered sun
          vec2 d = (vUv - sun.xy) * vec2(aspect, 1.0); float r2 = dot(d, d), g = 0.55 * exp(-r2 / 0.00022) + 0.030 / (1.0 + r2 / 0.0016) + 0.016 / (1.0 + r2 / 0.03); c += sunColor * sun.z * mt.g * g * 6.0;
        }
        c *= exp2(bias - 1.95 - 0.86 * ev) * (1.0 - 0.16 * dot(vUv - 0.5, vUv - 0.5) * 2.0); c = agx(c);
        c += (hash(gl_FragCoord.xy + fract(time) * 517.0) - 0.5) * (1.6 / 255.0); o = vec4(c, dot(c, vec3(0.299, 0.587, 0.114))); }`, { t: U(null), near: U(null), far: U(null), meter: U(null), bias: U(0), amount: U(0), time: U(0), clock: U(0), sun: U(new THREE.Vector3()), sunColor: U(new THREE.Color(1, 1, 1)), look: U(new THREE.Vector2(1.45, 1.35)), wet: U(0), aspect: U(1) });
    // FXAA 3.11 quality idea in a compact form: finds the edge direction and blends along it
    this.aa = new Pass(/* glsl */`uniform sampler2D t; uniform vec2 px; uniform float sharp; out vec4 o;
      // a smaller scene stretched to the canvas gets some of its bite back, held inside the range of its neighbours
      vec3 crisp(vec3 c) { if (sharp < 0.01) return c; vec3 a = textureLod(t, vUv + vec2(px.x, 0), 0.0).rgb, b = textureLod(t, vUv - vec2(px.x, 0), 0.0).rgb, e = textureLod(t, vUv + vec2(0, px.y), 0.0).rgb, f = textureLod(t, vUv - vec2(0, px.y), 0.0).rgb; return clamp(c + (c - 0.25 * (a + b + e + f)) * sharp, min(c, min(min(a, b), min(e, f))), max(c, max(max(a, b), max(e, f)))); }
      void main() { vec4 m = textureLod(t, vUv, 0.0); float nw = textureLod(t, vUv + vec2(-1, -1) * px, 0.0).a, ne = textureLod(t, vUv + vec2(1, -1) * px, 0.0).a, sw = textureLod(t, vUv + vec2(-1, 1) * px, 0.0).a, se = textureLod(t, vUv + vec2(1, 1) * px, 0.0).a;
        float lo = min(m.a, min(min(nw, ne), min(sw, se))), hi = max(m.a, max(max(nw, ne), max(sw, se))); if (hi - lo < max(0.045, hi * 0.13)) { o = vec4(crisp(m.rgb), 1.0); return; }
        vec2 d = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se)); float r = max((nw + ne + sw + se) * 0.03, 0.008), k = 1.0 / (min(abs(d.x), abs(d.y)) + r); d = clamp(d * k, -6.0, 6.0) * px;
        vec3 a = 0.5 * (textureLod(t, vUv - d / 6.0, 0.0).rgb + textureLod(t, vUv + d / 6.0, 0.0).rgb), b = a * 0.5 + 0.25 * (textureLod(t, vUv - d * 0.5, 0.0).rgb + textureLod(t, vUv + d * 0.5, 0.0).rgb); float l = dot(b, vec3(0.299, 0.587, 0.114)); o = vec4(l < lo || l > hi ? a : b, 1.0); }`, { t: U(null), px: U(new THREE.Vector2()), sharp: U(0) });
    this.ev = [0, 1].map(() => target(1, 1)); this.flip = 0; this.mips = []; this.ups = [];
  }
  // w, h: size of the drawn scene. The last pass stretches it to the canvas, so changing the scene size never clears the canvas.
  resize(w, h) {
    for (const r of [...this.mips, ...this.ups, this.ldr]) r?.dispose(); this.mips = []; this.ups = []; const o = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.ldr = target(w, h, { ...o, type: THREE.UnsignedByteType });
    for (let i = 0; i < this.levels; i++) { w = Math.max(2, w >> 1); h = Math.max(2, h >> 1); this.mips.push(target(w, h, o)); this.ups.push(i > 0 && i < this.levels - 1 ? target(w, h, o) : null); }
  }
  // sun: { x, y } on screen 0..1, on: 0 or 1, color. Its glare comes from what the picture really shows at that place, so clouds, waves and the boat cover it.
  render(hdr, dt, time, sun) {
    const r = this.renderer, d = this.down.uniforms, u = this.up.uniforms; let src = hdr.texture, w = hdr.width, h = hdr.height;
    this.mips.forEach((m, i) => { d.t.value = src; d.px.value.set(1 / w, 1 / h); d.first.value = i === 0 ? 1 : 0; this.down.render(r, m); src = m.texture; w = m.width; h = m.height; });
    let low = this.mips.at(-1); for (let i = this.levels - 2; i > 0; i--) { u.t.value = low.texture; u.px.value.set(1 / low.width, 1 / low.height); u.base.value = this.mips[i].texture; this.up.render(r, this.ups[i]); low = this.ups[i]; }
    const m = this.meter.uniforms, now = this.ev[this.flip ^= 1]; m.t.value = this.mips[Math.min(3, this.levels - 1)].texture; m.scene.value = hdr.texture; m.last.value = this.ev[this.flip ^ 1].texture; m.k.value.set(this.instant ? 1 : 1 - Math.exp(-dt * 1.1), this.instant ? 1 : 1 - Math.exp(-dt * 14)); m.sun.value.set(sun?.x ?? 0, sun?.y ?? 0, sun?.on ? 1 : 0); m.px.value.set(1 / hdr.width, 1 / hdr.height); this.instant = false; this.meter.render(r, now);
    if (this.wet < 0.004) this.clock = 0; else this.clock = (this.clock ?? 0) + dt;
    const t = this.tone.uniforms; t.t.value = hdr.texture; t.near.value = this.mips[0].texture; t.far.value = low.texture; t.meter.value = now.texture; t.bias.value = this.exposureBias; t.amount.value = this.bloom; t.time.value = time % 600; t.clock.value = this.clock; t.wet.value = this.wet; t.aspect.value = hdr.width / hdr.height; t.sun.value.set(sun?.x ?? 0, sun?.y ?? 0, sun?.on ? this.glare : 0); if (sun?.color) t.sunColor.value.copy(sun.color); this.tone.render(r, this.ldr);
    const c = r.domElement, stretch = Math.max(1, c.height / hdr.height); this.aa.uniforms.t.value = this.ldr.texture; this.aa.uniforms.px.value.set(1 / this.ldr.width, 1 / this.ldr.height); this.aa.uniforms.sharp.value = Math.min(0.55, (stretch - 1) * 0.9); this.aa.render(r, null);
  }
  dispose() { for (const r of [...this.mips, ...this.ups, this.ldr, ...this.ev]) r?.dispose(); for (const p of [this.down, this.up, this.meter, this.tone, this.aa]) p.dispose(); }
}
