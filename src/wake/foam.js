// Foam, bubbles, calmed water and the slow currents that carry them, on a world-anchored window behind the boat.
//
// The map lives on the particles at rest (the coordinate p of wakeDisplacement): the back and forth of the waves is already in
// the displacement, so here only what stays after a wave has passed moves the foam: the propeller's stream, eddies, wind.
//   layer 0: surface foam (amount, 0..1.6), bubbles below the surface, calmed water, churn (turbulence, 1 = just made)
//   layer 1: how far the water has carried its foam (m), current (m/s)
import { Program, fract } from './gpu.js';

export const MAX_SOURCES = 40;
const MAX_DROPS = 160;
// Tile sizes of the noise lookups (m). They share no common multiple, so a long straight trail never repeats itself.
const TILE_A = 11, TILE_B = 4.3, TILE_C = 17.9, COS_C = 0.7986, SIN_C = 0.6018;

const STEP_FS = /* glsl */`
uniform sampler2DArray uOld, uNear; uniform sampler2D uNoise;
uniform int uN, uCount; uniform float uL, uDt, uTime; uniform vec4 uC, uSpan, uBoat, uNearMap, uOff; uniform vec2 uOffC;      // C: centre in uv, drift by the wind
uniform vec4 uE0[${MAX_SOURCES}], uE1[${MAX_SOURCES}], uE2[${MAX_SOURCES}], uE3[${MAX_SOURCES}];
layout(location = 0) out vec4 oF; layout(location = 1) out vec4 oV;
#define F0(p) textureLod(uOld, vec3(p, 0.0), 0.0)
#define V0(p) textureLod(uOld, vec3(p, 1.0), 0.0)
// Catmull-Rom in five fetches: plain bilinear lookups would smear the foam by a metre within ten seconds.
void cubic(vec2 uv, out vec4 f, out vec4 v) {
  float n = float(uN); vec2 p = uv * n, c = floor(p - 0.5) + 0.5, t = p - c;
  vec2 w0 = t * (-0.5 + t * (1.0 - 0.5 * t)), w1 = 1.0 + t * t * (-2.5 + 1.5 * t), w2 = t * (0.5 + t * (2.0 - 1.5 * t)), w3 = t * t * (-0.5 + 0.5 * t), w12 = w1 + w2;
  vec2 a = (c - 1.0) / n, b = (c + w2 / w12) / n, d = (c + 2.0) / n;
  float k0 = w12.x * w0.y, k1 = w0.x * w12.y, k2 = w12.x * w12.y, k3 = w3.x * w12.y, k4 = w12.x * w3.y, k = 1.0 / (k0 + k1 + k2 + k3 + k4);
  vec4 m = F0(b), e0 = F0(vec2(b.x, a.y)), e1 = F0(vec2(a.x, b.y)), e2 = F0(vec2(d.x, b.y)), e3 = F0(vec2(b.x, d.y));
  f = (e0 * k0 + e1 * k1 + m * k2 + e2 * k3 + e3 * k4) * k; f = clamp(f, min(m, min(min(e0, e1), min(e2, e3))), max(m, max(max(e0, e1), max(e2, e3))));
  v = (V0(vec2(b.x, a.y)) * k0 + V0(vec2(a.x, b.y)) * k1 + V0(b) * k2 + V0(vec2(d.x, b.y)) * k3 + V0(vec2(b.x, d.y)) * k4) * k;
}
void main() {
  vec2 uv = gl_FragCoord.xy / float(uN), q = uv - uC.xy; q -= floor(q + 0.5); vec2 rel = q * uL; float px = 1.0 / float(uN);
  float reach = distance(rel, uBoat.xy), brk = 0.0; vec2 nuv = rel * uNearMap.z + uNearMap.xy, away = abs(rel - uSpan.xy);
  if (max(away.x, away.y) < uSpan.z) {
    // crests of the wake that fold over
    vec4 s = textureLod(uNear, vec3(nuv, 1.0), 0.0); brk = max(smoothstep(0.60, 0.30, s.w), smoothstep(0.45, 0.80, length(s.xy)));
    // the wall of the hollow the hull itself stands in is steep, but it does not break
    if (brk > 0.0) { vec2 bd = rel - uBoat.xy; bd = max(abs(vec2(bd.x * uBoat.z + bd.y * uBoat.w, bd.y * uBoat.z - bd.x * uBoat.w)) - vec2(0.95, 2.5), 0.0); brk *= smoothstep(0.25, 0.8, length(bd)); }
  }
  // Most of the sea is empty: a coarse look at the last picture decides whether there is anything to do here.
  if (reach > 20.0 && brk < 1e-3) { vec4 o = textureLod(uOld, vec3(uv, 0.0), 4.0) + textureLod(uOld, vec3(uv, 0.0), 2.0); if (o.r + o.g + o.b + o.a < 2e-3) { oF = oV = vec4(0.0); return; } }
  vec4 here = F0(uv), cur = V0(uv), fl = F0(uv - vec2(px, 0.0)), fr = F0(uv + vec2(px, 0.0)), fd = F0(uv - vec2(0.0, px)), fu = F0(uv + vec2(0.0, px));
  // eddies in two sizes that drift through each other, so the pattern lives instead of sliding along
  vec4 n1 = textureLod(uNoise, rel / ${TILE_A.toFixed(1)} + uOff.xy + vec2(0.013, 0.009) * uTime, 0.0), n2 = textureLod(uNoise, rel.yx / ${TILE_B.toFixed(1)} + uOff.wz - vec2(0.041, -0.034) * uTime, 0.0);
  float churn = sqrt(max(here.a, 0.0));
  vec2 eddy = n1.xy * (0.05 + 0.42 * churn) + n2.yx * (0.03 + 0.38 * churn);
  // turbulence spreads: the stream widens towards calm water and gathers foam along its edges
  vec2 ga = vec2(fr.a - fl.a, fu.a - fd.a) / (2.0 * px * uL), u = cur.zw + eddy - ga * 0.34 * churn;
  vec4 F, V; cubic(uv - u * uDt / uL, F, V);
  if (F.r > 0.002) { vec4 v2, F2; cubic(uv - (u + uC.zw) * uDt / uL, F2, v2); F.r = F2.r; }                    // the wind only drags what floats on top
  // The lace may be pulled out of shape but not wound up like marble: it forgets old turns and evens out.
  vec2 vl = V0(uv + vec2(px, 0.0)).xy + V0(uv - vec2(px, 0.0)).xy + V0(uv + vec2(0.0, px)).xy + V0(uv - vec2(0.0, px)).xy - 4.0 * cur.xy;
  V.xy = (V.xy + u * uDt + vl * min(0.2, 0.12 * uDt / (px * uL * px * uL))) * exp(-uDt / 6.0); V.zw *= exp(-uDt / 6.0);

  // Ageing. Thick foam drains slowly, thin foam bursts, and not everywhere at the same rate, hence the holes and rags.
  vec2 m = rel - V.xy; float r1 = textureLod(uNoise, mat2(${COS_C}, ${SIN_C}, -${SIN_C}, ${COS_C}) * m / ${TILE_C.toFixed(1)} + uOffC, 0.0).z, r2 = textureLod(uNoise, m / ${TILE_B.toFixed(1)} + uOff.zw, 0.0).w;
  float rag = exp(0.55 * r1 + 0.45 * r2);
  F.r *= exp(-uDt * mix(0.16, 0.085, smoothstep(0.1, 1.0, F.r)) * rag); F.r = max(0.0, F.r - uDt * 0.006);
  F.g = max(0.0, F.g * exp(-uDt / 9.0) - uDt * 0.001); F.b = max(0.0, F.b * exp(-uDt / 55.0) - uDt * 0.0015); F.a = max(0.0, F.a * exp(-uDt / 2.6) - uDt * 0.002);
  F.gb += 0.25 * min(uDt * vec2(0.020, 0.012) * 4.0 / (px * uL * px * uL), 0.2) * (fr.gb + fl.gb + fu.gb + fd.gb - 4.0 * here.gb);

  // Where this particle is now, for everything that hits the sea at a place in the world.
  vec2 x = rel; if (reach < 24.0) x += textureLod(uNear, vec3(nuv, 0.0), 0.0).xz;
  if (distance(x, uBoat.xy) < 20.0) for (int i = 0; i < uCount; i++) {
    // The source is a line of half length h across its outward direction, swept along the way it went since the last step.
    vec4 e0 = uE0[i], e1 = uE1[i], e2 = uE2[i], e3 = uE3[i]; vec2 d = x - e0.xy, w = e3.xy; float ww = dot(w, w); d += w * clamp(-dot(d, w) / max(ww, 1e-6), 0.0, 1.0);
    float along = abs(dot(d, vec2(-e0.w, e0.z))) - e1.x, out1 = dot(d, e0.zw) - e1.y;
    // ragged edges: the noise shifts the border itself, it does not only dim the inside
    float jag = 0.5 * n2.z + 0.35 * r2; float k = smoothstep(e1.w, -0.35 * e1.w, along + 0.35 * e1.w * jag) * smoothstep(1.0, 0.25, abs(out1) / (e1.z * (1.0 + 0.45 * jag)));
    if (k <= 0.0) continue;
    float gap = mix(1.0, smoothstep(-1.1, 0.7, 0.45 * n1.w + n2.z), e3.z);                                        // sheets come down in handfuls
    float g = 1.0 - exp(-e3.w * k * gap);
    F.r = max(F.r, mix(F.r, e2.x * (0.88 + 0.30 * r2 + 0.16 * n2.z), g)); F.g = max(F.g, mix(F.g, e2.y, g)); F.a = max(F.a, mix(F.a, e2.z, g)); V.zw = mix(V.zw, e0.zw * e2.w, g * step(0.001, e2.w));
  }
  if (brk > 0.0) { float g = 1.0 - exp(-uDt * 5.0 * brk * (0.6 + 0.6 * smoothstep(-0.6, 0.8, r2))); F.r = max(F.r, mix(F.r, 0.95, g)); F.g = max(F.g, mix(F.g, 0.5, g)); F.a = max(F.a, mix(F.a, 0.6, g * 0.6)); }
  F.b = max(F.b, min(1.0, 1.15 * F.a + 0.35 * min(F.r, 1.0)));
  vec2 edge = smoothstep(vec2(0.985), vec2(0.90), abs(q) * 2.0); F *= edge.x * edge.y; V *= edge.x * edge.y;       // what the window leaves behind is forgotten
  oF = clamp(F, vec4(0.0), vec4(1.6, 1.0, 1.0, 1.0)); oV = clamp(V, vec4(-8.0), vec4(8.0));
}`;

// Landing drops, drawn over the finished step into the same target: each fills what is still free, foam += share * (1 - foam).
const DROP_VS = `#version 300 es
in vec4 drop; out vec2 v; flat out float s;            // place in uv, radius in uv, strength
void main() { vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; v = q * 2.2; s = drop.w; gl_Position = vec4((drop.xy + v * drop.z) * 2.0 - 1.0, 0.0, 1.0); }`;
const DROP_FS = /* glsl */`
in vec2 v; flat in float s; layout(location = 0) out vec4 oF; layout(location = 1) out vec4 oV;
void main() { float e = s * exp(-dot(v, v)); oF = vec4(0.55, 0.35, 0.3, 0.3) * e; oV = vec4(0.0); }`;

export class FoamSim {
  constructor(gpu, size, n, levels, anisotropy) {
    this.gpu = gpu; this.size = size; this.n = n; this.count = 0; this.levels = levels; this.a = gpu.array(n, 2, levels, anisotropy); this.b = gpu.array(n, 2, levels, anisotropy);
    this.pass = new Program(gpu, STEP_FS, ['uOld', 'uNear', 'uNoise']); this.zero = new Program(gpu, 'layout(location = 0) out vec4 a; layout(location = 1) out vec4 b; void main() { a = b = vec4(0.0); }'); this.drops = new Program(gpu, DROP_FS, [], DROP_VS);
    this.e = [0, 1, 2, 3].map(() => new Float32Array(4 * MAX_SOURCES)); this.d = new Float32Array(4 * MAX_DROPS); this.dn = 0;
    const gl = gpu.gl; this.vao = gl.createVertexArray(); this.vbo = gl.createBuffer(); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo); gl.bufferData(gl.ARRAY_BUFFER, this.d.byteLength, gl.DYNAMIC_DRAW); this.linked = false; gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  get out() { return this.a; }
  clear() { const g = this.gpu; for (const t of [this.a, this.b]) { g.into(t.frame, 0, 0, this.n, this.n); this.zero.use(); g.draw(); g.mips(t); } this.dn = 0; }
  begin() { this.count = 0; }
  // One source. x, z relative to the window's centre; (ox, oz) outward; half length and shift outward, half width, softness of the ends (m);
  // foam, bubbles, churn: levels it brings the water to; current along (ox, oz) in m/s; (sx, sz) way it has come since the last step; gaps 0..1; rate 1/s.
  add(x, z, ox, oz, half, shift, width, soft, foam, bubbles, churn, current, sx, sz, gaps, rate, dt) {
    if (this.count >= MAX_SOURCES) return; const o = 4 * this.count++, [a, b, c, d] = this.e, least = 0.6 * this.size / this.n;
    // A point of the sea lies under a fast source only for a moment, so the dose also grows with the share of the source's length that passed over it.
    const way = Math.hypot(sx, sz), on = way > 1e-6 ? Math.abs(sx * ox + sz * oz) / way : 0, dose = rate * dt + 2.6 * way / (2 * (on * width + (1 - on) * (half + soft)));
    a[o] = x; a[o + 1] = z; a[o + 2] = ox; a[o + 3] = oz; b[o] = half; b[o + 1] = shift; b[o + 2] = Math.max(width, least); b[o + 3] = Math.max(soft, least);
    c[o] = foam; c[o + 1] = bubbles; c[o + 2] = churn; c[o + 3] = current; d[o] = sx; d[o + 1] = sz; d[o + 2] = gaps; d[o + 3] = dose;
  }
  // Drops that come down: {count, data: x, z, radius, strength}, in the world. Kept until the next step.
  land(list) {
    const s = this.size, least = 0.7 * s / this.n; for (let i = 0; i < list.count; i++) { if (this.dn >= MAX_DROPS) return; const r = list.data[4 * i + 2], q = Math.max(r, least), o = 4 * this.dn++; this.d[o] = fract(list.data[4 * i] / s); this.d[o + 1] = fract(list.data[4 * i + 1] / s); this.d[o + 2] = q / s; this.d[o + 3] = list.data[4 * i + 3] * (r * r) / (q * q); }
  }
  // cx, cz: centre in the world; near: the near window's picture; boat: x, z relative to the centre, cos, sin; span: near centre relative to ours, half its size
  step(dt, time, cx, cz, near, noise, boat, wind) {
    const g = this.gpu, gl = g.gl, s = this.size, c = near.center, p = this.pass, n = this.count; if (!this.linked && !this.dn) this.dn = 1;      // the very first step draws a drop of nothing: the driver builds a pass when it is first drawn, and the first real spray is no time to wait for that
    g.into(this.b.frame, 0, 0, this.n, this.n); g.bind(0, this.a.tex, true); g.bind(1, near.out.tex, true); g.bind(2, noise);
    p.use().i('uN', this.n).i('uCount', n).f('uL', s).f('uDt', dt).f('uTime', time).f4('uC', fract(cx / s), fract(cz / s), wind[0], wind[1]).f4('uSpan', c.x - cx, c.z - cz, 0.485 * near.size, 0).f4('uBoat', boat[0], boat[1], boat[2], boat[3]);
    p.f4('uNearMap', fract(cx / near.size), fract(cz / near.size), 1 / near.size, 0).f4('uOff', fract(cx / TILE_A), fract(cz / TILE_A), fract(cx / TILE_B), fract(cz / TILE_B)).f2('uOffC', fract((COS_C * cx - SIN_C * cz) / TILE_C), fract((SIN_C * cx + COS_C * cz) / TILE_C));
    if (n) for (let i = 0; i < 4; i++) gl.uniform4fv(p.loc(['uE0', 'uE1', 'uE2', 'uE3'][i]), this.e[i], 0, 4 * n);
    g.draw(); if (this.dn) this._drops(); const t = this.a; this.a = this.b; this.b = t; g.mips(this.a);
  }
  _drops() {
    const g = this.gpu, gl = g.gl; this.drops.use(); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.d, 0, 4 * this.dn);
    if (!this.linked) { const l = gl.getAttribLocation(this.drops.id, 'drop'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(l, 1); this.linked = true; }
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE_MINUS_DST_COLOR, gl.ONE); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.dn); gl.disable(gl.BLEND); gl.bindVertexArray(g.vao); gl.bindBuffer(gl.ARRAY_BUFFER, null); this.dn = 0;
  }
  dispose() { this.a.target.dispose(); this.b.target.dispose(); this.gpu.gl.deleteVertexArray(this.vao); this.gpu.gl.deleteBuffer(this.vbo); }
}
