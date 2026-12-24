// Copy of paloma-game/src/ocean/ocean-gpu.js for the lake. New: opts.swell (LakeSwell) scales the waves by place, the wind field has
// cat's paws and slicks, whitecaps start a little later than at sea.
//
// The sea on the GPU: four FFT cascades in fragment passes, their slopes with the squared slope for filtered shading,
// and whitecaps that are born where the summed surface folds. Spectrum and constants come from spectrum.js, the text
// for other shaders from ocean-glsl.js.
//
// Ten real fields per texel would be natural; six (four for cascade 3) are enough. The horizontal displacement of deep
// water waves is k/|k| · i · height, so its divergence is one number per wave that says how much the surface is squeezed.
// It gives folding and the steepening of crests exactly for each wave and to second order for waves that cross.
import * as THREE from 'three';
import { Pass, target } from '../../../src/gpu/pass.js';
import { SeaState, cascadeBands, modeFrequencies, stepSea, QUALITY, TABLE, CPU_N, MIX, TIME_WRAP, PHASE_HASH_GLSL } from './spectrum.js';
import { LAKE_SEAS } from './lake-seas.js';
import { oceanGLSL, halfTaps, f1, PATTERN_SIZE, GUST_SIZE, SLICK_SIZE } from './ocean-glsl.js';
import { makeLace } from '../../../src/ocean/lace.js';
import { outputs } from '../water/raw-array.js';

const TAU = Math.PI * 2;
const TIME_STEPS = 16384;                            // time in whole steps of 1200 s / 16384 plus a rest, see EVOLVE
const SMOOTH = 0.3;                                  // m, see uOceanBreakC
const CALM_AIR = 1.7;                                // m/s, wind below which ripples do not stand
const GUST_SPEED = 0.7, SLICK_SPEED = 0.025;         // share of the wind speed at which cat's paws and slicks travel
const LEE = 90;                                      // m of open water after which the wind blowing off a wooded shore is back at the surface
const FOAM_SIZE = [128, 640];                        // m, near and far foam windows
const FOAM_EVERY = { low: 2, medium: 1, high: 1 };   // frames between foam steps; the two windows take turns
const MIPS_IN_TURN = { low: true, medium: true, high: false };      // mip levels of heights and slopes every other frame each: they
                                                     // are read only where a pixel spans several texels, and there a frame late is not visible
const FOAM_LEVELS = 5;                               // mip levels: the far window blurs to 20 m or more, the horizon needs no more
// Factors of the grid size, one pass each and axis. On the small grid passes cost more than texture reads do.
const RADICES = { 512: [8, 8, 8], 256: [8, 8, 4], 128: [16, 8] };
const fract = x => x - Math.floor(x);

// --------------------------------------------------------------------------------- internal passes
const CASCADES = `const float DK[4] = float[4](DK0, DK1, DK2, DK3); const vec2 AX[4] = vec2[4](AX0, AX1, AX2, AX3);
const vec2 BAND[4] = vec2[4](BA0, BA1, BA2, BA3); const float KREF[4] = float[4](KR0, KR1, KR2, KR3);
const float TAU = 6.283185307179586, SCALE = 32.0;      // SCALE lifts tiny amplitudes out of the denormal range of half floats
ivec2 modeOf(ivec2 q) { return ivec2(q.x < N / 2 ? q.x : q.x - N, q.y < N / 2 ? q.y : q.y - N); }
`;
const constants = (N, bands) => {
  let s = CASCADES.replaceAll('N / 2', String(N / 2)).replaceAll('- N', '- ' + N);
  bands.forEach((b, i) => { s = s.replace(new RegExp(`DK${i}\\b`), f1(b.dk)).replace(new RegExp(`AX${i}\\b`), `vec2(${f1(Math.cos(b.angle))}, ${f1(Math.sin(b.angle))})`)
    .replace(new RegExp(`BA${i}\\b`), `vec2(${f1(b.k0)}, ${f1(b.k1)})`).replace(new RegExp(`KR${i}\\b`), f1(b.kref)); });
  return s;
};

// Amplitudes with phases for +k and (conjugated) -k, mixed from the old and the new sea. Runs only while the sea changes.
// Reading a texture between its texels flattens the shorter waves of cascades 0 and 1 a little; that is made up for here,
// so that the drawn sea and the one the boat feels agree even on a coarse grid.
const BAKE = (C, N) => `${C}${PHASE_HASH_GLSL}
uniform sampler2DArray uModes; uniform sampler2D uTable; uniform int uSeed; uniform float uShare;
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1; layout(location = 2) out vec4 o2; layout(location = 3) out vec4 o3;
float hat(int n) { float x = float(n) * ${f1(Math.PI / N)}, s = n == 0 ? 1.0 : sin(x) / x; return s * s; }
vec4 far(int c, ivec2 n) {
  if (max(abs(n.x), abs(n.y)) > ${CPU_N / 2 - 1}) return vec4(0.0);
  vec4 a = texelFetch(uModes, ivec3(n & ${CPU_N - 1}, c), 0), b = texelFetch(uModes, ivec3((-n) & ${CPU_N - 1}, c), 0); vec2 p = mix(a.xy, a.zw, uShare), q = mix(b.xy, b.zw, uShare);
  return 0.5 * SCALE * vec4(p, q.x, -q.y) / (hat(n.x) * hat(n.y) * (c == 0 ? ${halfTaps(N)} : 1.0));
}
float table(float k, vec2 dir) {
  float x = clamp(log(k / ${f1(TABLE.k0)}) * ${f1((TABLE.nk - 1) / Math.log(TABLE.k1 / TABLE.k0))}, 0.0, ${f1(TABLE.nk - 1.001)});
  float y = fract(atan(dir.x, -dir.y) / TAU + 1.0) * ${f1(TABLE.nt)};
  ivec2 i = ivec2(x, y); vec2 f = vec2(x, y) - vec2(i); int j0 = i.y % ${TABLE.nt}, j1 = (i.y + 1) % ${TABLE.nt};
  vec2 t = mix(mix(texelFetch(uTable, ivec2(i.x, j0), 0).rg, texelFetch(uTable, ivec2(i.x + 1, j0), 0).rg, f.x), mix(texelFetch(uTable, ivec2(i.x, j1), 0).rg, texelFetch(uTable, ivec2(i.x + 1, j1), 0).rg, f.x), f.y);
  return mix(t.x, t.y, uShare) / (k * k);
}
vec4 near(int c, ivec2 n) {
  vec2 w = vec2(n), d = vec2(w.x * AX[c].x - w.y * AX[c].y, w.x * AX[c].y + w.y * AX[c].x); float k = length(w) * DK[c];
  if (k < BAND[c].x || k >= BAND[c].y) return vec4(0.0);
  float a = table(k, d) * DK[c], b = table(k, -d) * DK[c], p = float(oceanHash(uSeed, c, n.x, n.y)) * (TAU / 4294967296.0), q = float(oceanHash(uSeed, c, -n.x, -n.y)) * (TAU / 4294967296.0);
  return 0.5 * SCALE * vec4(a * cos(p), a * sin(p), b * cos(q), -b * sin(q));
}
void main() { ivec2 n = modeOf(ivec2(gl_FragCoord.xy)); o0 = far(0, n); o1 = far(1, n); o2 = near(2, n); o3 = near(3, n); }`;

// Which cascades travel together, and their fields as complex numbers: a = Dx + i Dz, b = height + i squeezing,
// c = dh/dx + i dh/dz. Two complex numbers share a texture. Cascade 3 moves nothing; only 'high' pays for the sharper
// crests of its ripples (b).
const plan = (groups, crisp) => (groups === 1 ? [[0, 1, 2, 3]] : [[0, 1], [2, 3]]).map(cascades => {
  const fields = cascades.flatMap(c => c < 3 ? ['a' + c, 'b' + c, 'c' + c] : crisp ? ['c3', 'b3'] : ['c3']);
  return { cascades, fields, count: Math.ceil(fields.length / 2), at: f => { const i = fields.indexOf(f); return i < 0 ? 'vec2(0.0)' : `r[${i >> 1}].${i & 1 ? 'zw' : 'xy'}`; } };
});

// Advance every mode to time t and form the fields. ω is an integer multiple m of 2π/1200 s.
// The phase m·t is taken modulo one turn in integers, so it is as exact after an hour as at the start.
const EVOLVE = (C, g) => `${C}
uniform sampler2D uAmp[4]; uniform sampler2DArray uFreq; uniform int uStep; uniform float uRest, uChop;
${Array.from({ length: g.count }, (_, i) => `layout(location = ${i}) out vec4 o${i};`).join(' ')}
vec2 mul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
void fields(int c, vec4 h0, ivec2 n, out vec2 a, out vec2 b, out vec2 d) {
  a = b = d = vec2(0.0); vec2 w = vec2(n); float l = length(w), k = l * DK[c]; if (n == ivec2(0) || k >= BAND[c].y) return;
  int m = c < 2 ? int(texelFetch(uFreq, ivec3(n & ${CPU_N - 1}, c), 0).r) : int(floor(sqrt(9.81 * k + 7.4e-5 * k * k * k) * ${f1(TIME_WRAP / TAU)} + 0.5));
  float ph = TAU * fract(float((m * uStep) & ${TIME_STEPS - 1}) / ${f1(TIME_STEPS)} + float(m) * uRest), co = cos(ph), si = sin(ph);
  vec2 H = mul(h0.xy, vec2(co, -si)) + mul(h0.zw, vec2(co, si));
  vec2 e = vec2(w.x * AX[c].x - w.y * AX[c].y, w.x * AX[c].y + w.y * AX[c].x) / l;                          // unit vector along the wave, world x, z
  float ch = uChop / (1.0 + k * k / 22500.0);           // surface tension rounds the crests of ripples under 4 cm
  vec2 iH = vec2(-H.y, H.x);
  a = mul(iH, e) * ch * KREF[c]; b = mul(H, vec2(KREF[c], -k * ch)); d = mul(iH, e) * k;
}
void main() { ivec2 q = ivec2(gl_FragCoord.xy), n = modeOf(q); vec2 ${g.cascades.map(c => `a${c}, b${c}, c${c}`).join(', ')};
${g.cascades.map(c => `  fields(${c}, texelFetch(uAmp[${c}], q, 0), n, a${c}, b${c}, c${c});`).join('\n')}
${Array.from({ length: g.count }, (_, i) => `  o${i} = vec4(${g.fields[2 * i]}, ${g.fields[2 * i + 1] ?? 'vec2(0.0)'});`).join('\n')} }`;

// One Stockham stage of radix R for `count` textures at once (two complex numbers per texel). Each output is the
// polynomial Σ in[q]·w^q, evaluated by Horner's rule, so a radix-8 stage needs one sine and cosine.
const STAGE = (N, R, axis, count) => {
  const at = q => axis ? `ivec2(P.x, j + ${q * N / R})` : `ivec2(j + ${q * N / R}, P.y)`;
  const sum = i => { let s = `  vec4 v${i} = texelFetch(uIn[${i}], q${R - 1}, 0);\n`; for (let q = R - 2; q >= 0; q--) s += `  v${i} = tw(v${i}, w) + texelFetch(uIn[${i}], q${q}, 0);\n`; return s; };
  return `uniform sampler2D uIn[${count}]; uniform int uSpan;
vec4 tw(vec4 a, vec2 w) { return vec4(a.x * w.x - a.y * w.y, a.x * w.y + a.y * w.x, a.z * w.x - a.w * w.y, a.z * w.y + a.w * w.x); }
void fft(out vec4 outs[${count}]) {
  ivec2 P = ivec2(gl_FragCoord.xy); int o = P.${axis ? 'y' : 'x'}, full = uSpan * ${R}, r = o % full, j = (o / full) * uSpan + r % uSpan;
  float an = 6.283185307179586 * float(r) / float(full); vec2 w = vec2(cos(an), sin(an));
  ${Array.from({ length: R }, (_, q) => `ivec2 q${q} = ${at(q)};`).join(' ')}
${Array.from({ length: count }, (_, i) => sum(i) + `  outs[${i}] = v${i};\n`).join('')}}
`;
};
const FFT = (N, R, axis, count) => STAGE(N, R, axis, count) + `${Array.from({ length: count }, (_, i) => `layout(location = ${i}) out vec4 o${i};`).join(' ')}
void main() { vec4 r[${count}]; fft(r); ${Array.from({ length: count }, (_, i) => `o${i} = r[${i}];`).join(' ')} }`;
// Last stage, straight into all layers of the two arrays at once.
const FINAL = (N, R, g, bands) => {
  const outs = [], lines = [];
  for (const c of g.cascades) {
    if (c < 3) { outs.push(`D${c}`); lines.push(`{ vec2 a = ${g.at('a' + c)}; D${c} = vec4(a.x, ${g.at('b' + c)}.x, a.y, 0.0) * ${f1(1 / (32 * bands[c].kref))}; }`); }
    outs.push(`S${c}`); lines.push(`{ vec3 s = vec3(${g.at('c' + c)}, ${g.at('b' + c)}.y) * ${f1(1 / 32)}; S${c} = vec4(s, dot(s.xy, s.xy)); }`);
  }
  return STAGE(N, R, 1, g.count) + outs.map((n, i) => `layout(location = ${i}) out vec4 ${n};`).join(' ') + `\nvoid main() { vec4 r[${g.count}]; fft(r);\n  ${lines.join('\n  ')} }`;
};

// Whitecaps. Square windows fixed to the drifting surface water, wrapped around like a torus as the focus moves: foam is
// computed from the sum of all cascades at its own place in the world, so nothing repeats near the boat.
// r: thick foam of the breaking crest, gone in a second; g: the thin foam it leaves, which lives for seconds and is drawn out by the wind.
// Written twice: to where the next step reads it, and into the layer the water reads.
const FOAM = (q, swell) => `${oceanGLSL(q, '', swell)}
uniform sampler2D uOld; uniform vec4 uWindow;              // centre in window units, size and texel in m
uniform vec4 uMove;                                        // how far the centre moved since the last step, m; decay of r and g
uniform vec4 uAlong;                                       // direction of the wind, spread along it per step in m, folding threshold
layout(location = 0) out vec4 o; layout(location = 1) out vec4 shown;
float folding(vec2 p) {
  float j = 1.0, size = log2(min(uWindow.w, 0.5)); vec4 lake, G = lakeWaves(p, lake);
${[0, 1, 2].map(c => `  { vec2 uv = oceanTurn(uOceanTile[${c}], p) + uOceanTile[${c}].zw; float lod = size + uOceanLod[${c}]; ${c < QUALITY[q].mixed ? `vec2 k = G.${'xyz'[c]} * oceanMix(${c}, p); j += k.x * textureLod(uOceanSlope, vec3(uv, ${c}.0), lod).z + k.y * textureLod(uOceanSlope, vec3(uv + OCEAN_SHIFT, ${c}.0), lod).z;` : `j += G.${'xyz'[c]} * textureLod(uOceanSlope, vec3(uv, ${c}.0), lod).z;`} }`).join('\n')}
  return j;
}
void main() {
  float size = uWindow.z, e = max(uWindow.w, uAlong.z), a = min(0.25, uAlong.z * uAlong.z / (e * e));
  vec2 rel = (fract(vUv - uWindow.xy + 0.5) - 0.5) * size, was = (fract(vUv - uWindow.xy + uMove.xy / size + 0.5) - 0.5) * size, s = uAlong.xy * e / size;
  float kept = all(lessThan(abs(rel + uMove.xy - was), vec2(0.5 * size))) ? 1.0 : 0.0;       // 0 for water that just came into the window
  vec2 f = texture(uOld, vUv).rg; f.g = mix(f.g, 0.5 * (texture(uOld, vUv + s).g + texture(uOld, vUv - s).g), 2.0 * a); f *= kept * uMove.zw;
  float b = smoothstep(0.0, 1.0, (uAlong.w - folding(uOceanFoamC.xy + rel)) / (3.0 * uOceanBreak.y));
  o = shown = vec4(max(f, b * vec2(1.0, 0.55)), 0.0, 1.0);
}`;

// Part of the wanted whitecap cover that is asked of the folding itself; foam left behind makes up the rest. Beyond the
// windows, where no foam is left behind, nearly all of it. Tuned so that the mean cover follows Monahan & O'Muircheartaigh
// 1980; docs/dev/ocean/measure.html prints it.
const BIRTH_SHARE = 0.23, FAR_SHARE = 0.75;

// z with P(normal > z) = p (Abramowitz & Stegun 26.2.23)
const quantile = p => { const t = Math.sqrt(-2 * Math.log(Math.min(0.5, Math.max(1e-12, p)))); return t - (2.515517 + 0.802853 * t + 0.010328 * t * t) / (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t); };

export class OceanGPU {
  constructor(renderer, { quality = 'high', maxDrawBuffers = 8, swell = null } = {}) {
    this.renderer = renderer; this.swell = swell; this.quality = quality; const Q = this._Q = QUALITY[quality], N = this.N = Q.N, gl = this._gl = renderer.getContext();
    this.bands = cascadeBands(quality).map(b => ({ ...b, kref: Math.sqrt(Math.max(b.k0, b.k1 / 12) * b.k1) }));
    this.state = new SeaState(true); this.time = 0;
    this._origin = { x: 0, z: 0 }; this._focus = null; this._drift = [0, 0]; this._gust = [-300, -200]; this._slick = [0, 0]; this._blow = null; this._cold = true; this._seen = -1; this._share = -1; this._raw = [];

    const C = constants(N, this.bands), most = Math.min(maxDrawBuffers, outputs(gl)), groups = this._groups = plan(most >= 7 ? 1 : 2, quality === 'high'); this._count = groups[0].count;
    const radices = RADICES[N], levels = Math.log2(N), nearest = { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
    this._modes = new THREE.DataArrayTexture(new Float32Array(CPU_N * CPU_N * 8), CPU_N, CPU_N, 2); Object.assign(this._modes, nearest, { format: THREE.RGBAFormat });
    this._freq = new THREE.DataArrayTexture(modeFrequencies(), CPU_N, CPU_N, 2); Object.assign(this._freq, nearest, { format: THREE.RedFormat }); this._freq.needsUpdate = true;
    this._table = new THREE.DataTexture(new Float32Array(TABLE.nk * TABLE.nt * 2), TABLE.nk, TABLE.nt, THREE.RGFormat, THREE.FloatType);
    this._lace = makeLace(renderer, Q.anisotropy);
    this._amp = target(N, N, { count: 4 });
    // Mip levels stop where a texel is wider than the longest wave of most cascades: smaller ones cost the same and hold nothing.
    this._disp = this._array(N, 3, levels - 2, 1); this._slope = this._array(N, 4, levels - 1, Q.anisotropy); this._foamA = this._array(Q.foam, 2, FOAM_LEVELS, Q.anisotropy);
    for (const g of groups) {
      g.work = [target(N, N, { count: g.count }), target(N, N, { count: g.count })];
      g.out = this._into(N, g.cascades.flatMap(c => c < 3 ? [[this._disp, c], [this._slope, c]] : [[this._slope, c]]));
    }
    this._foam = FOAM_SIZE.map((size, i) => { const t = [this._flat(Q.foam), this._flat(Q.foam)]; return { size, since: 0, centre: null, old: t, into: t.map(x => this._into(Q.foam, [[x, -1], [this._foamA, i]])) }; });

    this._bake = new Pass(BAKE(C, N), { uModes: { value: this._modes }, uTable: { value: this._table }, uSeed: { value: 0 }, uShare: { value: 1 } });
    const time = this._timeU = { uStep: { value: 0 }, uRest: { value: 0 }, uChop: { value: 1 } }, made = {};
    for (const g of groups) {
      g.evolve = new Pass(EVOLVE(C, g), { uAmp: { value: this._amp.textures }, uFreq: { value: this._freq }, ...time });
      // Stages of both axes in order; the last one of the second axis is the final pass.
      g.stages = []; let last = 1;
      for (let axis = 0; axis < 2; axis++) { let span = 1; radices.forEach((R, i) => { if (axis === 0 || i < radices.length - 1) g.stages.push({ span, pass: made[R + '/' + axis + '/' + g.count] ??= new Pass(FFT(N, R, axis, g.count), { uIn: { value: [] }, uSpan: { value: 1 } }) }); else last = span; span *= R; }); }
      g.final = new Pass(FINAL(N, radices.at(-1), g, this.bands), { uIn: { value: [] }, uSpan: { value: last } });
    }
    this._passes = [this._bake, ...Object.values(made), ...groups.flatMap(g => [g.evolve, g.final])];

    const v4 = () => new THREE.Vector4(), v3 = n => Array.from({ length: n }, () => new THREE.Vector3());
    // Share these objects with a material (Object.assign(material.uniforms, ocean.uniforms)); a clone would not be updated.
    this.uniforms = {
      uOceanDisp: { value: this._disp.map }, uOceanSlope: { value: this._slope.map }, uOceanFoam: { value: this._foamA.map }, uOceanLace: { value: this._lace.texture },
      uOceanTile: { value: this.bands.map(v4) }, uOceanPhX: { value: v3(3) }, uOceanPhZ: { value: v3(3) }, uOceanPhO: { value: v3(3) },
      // A cascade leaves the mesh when a cell spans about a third of its longest waves. For cascade 3, which the mesh never carries: its longest wave.
      uOceanScale: { value: this.bands.map((b, i) => { const l = TAU / Math.max(b.k0, b.k1 / 10); return new THREE.Vector4(N / b.size, 0.16 * l, i < 3 ? 0.4 * l : TAU / b.k0, [0, 0, 0.9, 1][i]); }) },
      uOceanLod: { value: new THREE.Vector4(...this.bands.map(b => Math.log2(N / b.size))) }, uOceanPart: { value: this.bands.map(v4) },
      uOceanRest: { value: new THREE.Vector3() }, uOceanGust: { value: [v4(), v4(), v4()] }, uOceanGustW: { value: v4() }, uOceanFilm: { value: v4() },
      uOceanFoamN: { value: v4() }, uOceanFoamF: { value: v4() }, uOceanFoamC: { value: v4() }, uOceanBreak: { value: v4() }, uOceanBreakC: { value: new THREE.Vector2(0.05, 0.3) }, ...swell?.uniforms,
    };
    this.bands.forEach((b, c) => { if (c > 2) return; const ca = Math.cos(b.angle) / b.size, sa = Math.sin(b.angle) / b.size, U = this.uniforms;
      MIX.g.forEach(([gu, gv], i) => { U.uOceanPhX.value[c].setComponent(i, TAU * (gu * ca - gv * sa)); U.uOceanPhZ.value[c].setComponent(i, TAU * (gu * sa + gv * ca)); }); });
    this._foamU = { uOld: { value: null }, uWindow: { value: v4() }, uMove: { value: v4() }, uAlong: { value: v4() } }; this._turn = 0; this._odd = false;
    this._foamPass = new Pass(FOAM(quality, swell), { ...this.uniforms, ...this._foamU }); this._passes.push(this._foamPass);
    this.setOrigin(0, 0);
  }

  // three.js cannot draw into several layers of a texture at once, nor stop its mip levels early, and both save a lot
  // here. So these textures and their framebuffers are made by hand and handed to it.
  _array(size, layers, levels, anisotropy) {
    const gl = this._gl, r = this.renderer, T = gl.TEXTURE_2D_ARRAY, t = gl.createTexture(), map = new THREE.DataArrayTexture(null, size, size, layers), ext = anisotropy > 1 && gl.getExtension('EXT_texture_filter_anisotropic');
    r.state.bindTexture(T, t); gl.texStorage3D(T, levels, gl.RGBA16F, size, size, layers);
    gl.texParameteri(T, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(T, gl.TEXTURE_WRAP_T, gl.REPEAT); gl.texParameteri(T, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (ext) gl.texParameterf(T, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(anisotropy, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    r.state.unbindTexture(); return this._own(map, t);
  }
  _flat(size) {
    const gl = this._gl, r = this.renderer, t = gl.createTexture(), map = new THREE.DataTexture(null, size, size); r.state.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); r.state.unbindTexture(); return this._own(map, t);
  }
  _own(map, t) { map.colorSpace = THREE.NoColorSpace; map.version = 0; const p = this.renderer.properties.get(map); p.__webglTexture = t; p.__webglInit = true; this._raw.push(() => { this._gl.deleteTexture(t); this.renderer.properties.remove(map); }); return { map, t }; }
  // A target that writes [texture, layer or -1] for each output of a shader.
  _into(size, list) {
    const gl = this._gl, r = this.renderer, f = gl.createFramebuffer(), t = new THREE.WebGLRenderTarget(size, size, { count: list.length, depthBuffer: false, generateMipmaps: false }); r.state.bindFramebuffer(gl.FRAMEBUFFER, f);
    list.forEach(([x, layer], i) => { if (layer < 0) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, x.t, 0); else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, x.t, 0, layer); });
    gl.drawBuffers(list.map((_, i) => gl.COLOR_ATTACHMENT0 + i)); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('This graphics chip cannot draw the waves (framebuffer incomplete).');
    r.state.bindFramebuffer(gl.FRAMEBUFFER, null); r.setRenderTargetFramebuffer(t, f); this._raw.push(() => { gl.deleteFramebuffer(f); r.properties.remove(t); }); return t;
  }
  _mips(a) { const gl = this._gl; this.renderer.state.bindTexture(gl.TEXTURE_2D_ARRAY, a.t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }

  setSea(params, blendSeconds = 0) {
    this.state.set(params, blendSeconds); const blend = !!this.state.from; if (!blend) this._cold = true;
    this._scalarsFrom = blend ? { ...this._scalars } : null; this._scalarsTo = this._describe(this.state.target.spec); this._scalars = { ...(this._scalarsFrom ?? this._scalarsTo) };
  }
  // Gets all seas ready in small slices while nothing else is going on, so that a later change of the sea costs nothing.
  // Serves OceanCPU as well. Resolves when done; may be called again.
  warm(seas = Object.values(LAKE_SEAS)) {
    const list = [...seas], later = globalThis.requestIdleCallback ? f => requestIdleCallback(f, { timeout: 250 }) : f => setTimeout(f, 30);
    return new Promise(done => { const go = idle => { const end = performance.now() + Math.min(4, Math.max(0.5, (idle?.timeRemaining?.() ?? 3) - 2)); do { if (!stepSea(list[0])) list.shift(); } while (list.length && performance.now() < end); if (list.length) later(go); else done(); }; if (list.length) later(go); else done(); });
  }

  // Everything about a sea that is not a wave: kept as plain numbers so that two seas can be mixed.
  _describe(spec) {
    const { windSpeed: U, windDir } = spec.params, b = this.bands, rest = spec.band(b[3].k1, 5000);
    // How far the folding J strays from 1, for pixels (all waves of cascades 0-2) and for the foam windows, whose texels
    // smooth the shorter ones. The thresholds sit where the normal curve leaves the wanted share of the sea below them.
    const spread = (tx, from = 0.02) => { let v = 0; for (let i = 0, n = 24, k = from, r = Math.pow(b[2].k1 / k, 1 / n); i < n; i++, k *= r) { const e = spec.band(k, k * r), x = 0.5 * tx * k * Math.sqrt(r), h = x > 0 ? Math.max(0, x < 3 ? Math.sin(x) / x : 0) ** 2 : 1; v += (e.xx + e.zz) * h * h; } return Math.sqrt(v) * spec.params.choppiness; };
    const onset = Math.min(1, Math.max(0, (U - 4.2) / 2.6)), W = Math.max(1e-9, spec.stats.monahan * onset);      // the power law has no onset; a lake shows its first whitecaps near 5 m/s
    const all = Math.max(1e-3, spread(SMOOTH)), c2 = Math.max(1e-3, spread(SMOOTH, b[2].k0)), windows = FOAM_SIZE.map(size => 1 - quantile(W * BIRTH_SHARE) * Math.max(1e-3, spread(Math.min(size / this._Q.foam, 0.5))));
    const o = { U, wx: U * Math.sin(windDir), wz: -U * Math.cos(windDir), xx: rest.xx, zz: rest.zz, xz: rest.xz, near: 1 - quantile(W * BIRTH_SHARE) * all, far: 1 - quantile(W * FAR_SHARE) * all,
      soft: 0.12 * all, c2, w0: windows[0], w1: windows[1], life: 2.6 + 0.12 * U, foam: W > 1e-6 ? 1 : 0, dir: windDir,
      gusty: U < 4 ? 0.40 : 0.40 - 0.2 * Math.min(1, (U - 4) / 5), film: Math.min(1, 0.10 + 0.9 * Math.max(0, (U - 2.5) / 4.5) ** 1.5) };
    b.forEach((x, c) => { const e = spec.band(Math.max(x.k0, 0.004), x.k1), v = Math.max(1e-12, e.xx + e.zz); o['v' + c] = v; o['x' + c] = e.xx / v; o['z' + c] = e.zz / v; o['s' + c] = e.xz / v; });
    return o;
  }

  setOrigin(x, z) { this._origin.x = x; this._origin.z = z; this._anchor(); }
  // Where the fine foam window should be, world coordinates (boat or camera). Without it: the origin.
  setFocus(x, z) { (this._focus ??= { x: 0, z: 0 }).x = x; this._focus.z = z; }

  // Offsets of everything periodic, computed in doubles so that shaders only ever see small numbers.
  _anchor() {
    const { x, z } = this._origin, U = this.uniforms, half = 0.5 / this.N;
    for (let c = 0; c < 4; c++) {
      const b = this.bands[c], ca = Math.cos(b.angle) / b.size, sa = Math.sin(b.angle) / b.size, u = ca * x + sa * z, v = ca * z - sa * x;
      U.uOceanTile.value[c].set(ca, sa, fract(u) + half, fract(v) + half);             // sample 0 of the FFT is at the centre of texel 0
      if (c < 3) for (let i = 0; i < 3; i++) U.uOceanPhO.value[c].setComponent(i, TAU * fract(MIX.g[i][0] * u + MIX.g[i][1] * v));
    }
    const dir = this._blow ?? 0, wx = Math.sin(dir), wz = -Math.cos(dir);              // the pattern is drawn out along the wind
    for (let i = 0; i < 3; i++) {
      const size = i < 2 ? GUST_SIZE[i] : SLICK_SIZE, at = i < 2 ? this._gust : this._slick, gx = x - at[0] + 377 * i, gz = z - at[1] - 211 * i;
      U.uOceanGust.value[i].set(wx, wz, fract((gx * wx + gz * wz) / size[0]), fract((wx * gz - wz * gx) / size[1]));
    }
    const fx = x - this._drift[0], fz = z - this._drift[1], f = this._focus ?? this._origin;
    U.uOceanFoamN.value.set(1 / FOAM_SIZE[0], fract(fx / FOAM_SIZE[0]), fract(fz / FOAM_SIZE[0]), FOAM_SIZE[0] / 2);
    U.uOceanFoamF.value.set(1 / FOAM_SIZE[1], fract(fx / FOAM_SIZE[1]), fract(fz / FOAM_SIZE[1]), FOAM_SIZE[1] / 2);
    U.uOceanFoamC.value.set(f.x - x, f.z - z, fract(fx / (4 * PATTERN_SIZE)) * 4 * PATTERN_SIZE, fract(fz / (4 * PATTERN_SIZE)) * 4 * PATTERN_SIZE);
  }

  update(time, dt) {
    if (!this.state.target) return;
    if (this._cold) {                                  // let foam grow for a few seconds before the first picture
      this._cold = false; for (const f of this._foam) f.centre = null;
      if (this._scalars.foam > 0) for (let n = 28, i = n, step = 0.3; i > 0; i--) this._step(((time - i * step) % TIME_WRAP + TIME_WRAP) % TIME_WRAP, step, 1, true);
    }
    this._step(time, dt, this.state.advance(time));
  }

  _step(time, dt, share, both = false) {
    const R = this.renderer, S = this.state, U = this.uniforms, s = this._scalars, jump = both || Math.abs(time - this.time) > 0.1; this.time = time;
    if (this._scalarsFrom) { const a = this._scalarsFrom, b = this._scalarsTo; for (const k in b) s[k] = a[k] + (b[k] - a[k]) * share; if (share >= 1) this._scalarsFrom = null; }

    // When the wind turns, its pattern is not swung round (that would sweep the whole lake): it fades out, turns unseen, and comes back.
    let plain = 1; if (this._scalarsFrom && Math.abs(this._scalarsFrom.dir - this._scalarsTo.dir) > 1e-3) { plain = Math.abs(1 - 2 * share); this._blow = (share < 0.5 ? this._scalarsFrom : this._scalarsTo).dir; } else this._blow = this._scalarsTo.dir;
    // Gusts travel with the wind near the surface, foam with the wind-driven skin of the water (3 % of the wind).
    this._gust[0] += GUST_SPEED * s.wx * dt; this._gust[1] += GUST_SPEED * s.wz * dt; this._slick[0] += SLICK_SPEED * s.wx * dt; this._slick[1] += SLICK_SPEED * s.wz * dt; this._drift[0] += 0.03 * s.wx * dt; this._drift[1] += 0.03 * s.wz * dt; this._anchor();
    U.uOceanRest.value.set(s.xx, s.zz, s.xz); U.uOceanGustW.value.set(s.U, 1 / (Math.max(s.U, 2.4) - CALM_AIR), CALM_AIR, s.gusty * plain); U.uOceanFilm.value.set(1 - (1 - s.film) * plain, 0.17, 0.0016 + 0.40 * Math.min(1, Math.max(0, (s.U - 1.4) / 1.4)), LEE);      // in a light wind the lulls keep some ripples; only still air leaves glass
    U.uOceanBreak.value.set(s.near, s.soft, s.far, s.foam > 0 ? 1 : 0); U.uOceanBreakC.value.set(s.c2, SMOOTH);
    const P = U.uOceanPart.value; P[0].set(s.x0, s.z0, s.s0, s.v0); P[1].set(s.x1, s.z1, s.s1, s.v1); P[2].set(s.x2, s.z2, s.s2, s.v2); P[3].set(s.x3, s.z3, s.s3, s.v3);
    this._stepFoam(s, dt, both);

    if (this._seen !== S.version || this._share !== share) this._mixSeas(share);
    const turns = fract(time / TIME_WRAP) * TIME_STEPS, whole = Math.floor(turns), T = this._timeU; T.uStep.value = whole; T.uRest.value = (turns - whole) / TIME_STEPS; T.uChop.value = S.values[2];
    for (const g of this._groups) {
      let a = g.work[0], b = g.work[1]; g.evolve.render(R, a);
      for (const st of g.stages) { st.pass.uniforms.uIn.value = a.textures; st.pass.uniforms.uSpan.value = st.span; st.pass.render(R, b); const h = a; a = b; b = h; }
      g.final.uniforms.uIn.value = a.textures; g.final.render(R, g.out);
    }
    const all = jump || !MIPS_IN_TURN[this.quality], odd = this._odd = !this._odd;
    if (all || odd) this._mips(this._disp);
    if (all || !odd) this._mips(this._slope);
  }

  // Amplitudes for the GPU. The two seas go up once, when the sea is changed; after that only their shares move.
  _mixSeas(share) {
    const S = this.state, to = S.target, from = S.from ?? to;
    if (this._seen !== S.version) {
      this._seen = S.version; const m = this._modes.image.data, t = this._table.image.data;
      for (let i = 0; i < m.length; i += 4) { m[i] = from.modes[i]; m[i + 1] = from.modes[i + 1]; m[i + 2] = to.modes[i]; m[i + 3] = to.modes[i + 1]; }
      for (let i = 0; i < t.length; i += 2) { t[i] = from.table[i >> 1]; t[i + 1] = to.table[i >> 1]; }
      this._modes.needsUpdate = this._table.needsUpdate = true; this._bake.uniforms.uSeed.value = to.spec.params.seed | 0;
    }
    this._share = share; this._bake.uniforms.uShare.value = share; this._bake.render(this.renderer, this._amp);
  }

  // Reads last frame's waves (they have their mips already); one frame late is not visible in foam that lives for seconds.
  // The two windows take turns, so the cost per frame is even.
  _stepFoam(s, dt, both) {
    for (const w of this._foam) w.since += dt;
    if (!(s.foam > 0)) return;
    const every = FOAM_EVERY[this.quality], n = this._turn++; if (!both && n % every) return;
    const F = this._foamU, f = this._focus ?? this._origin, cx = f.x - this._drift[0], cz = f.z - this._drift[1], len = Math.hypot(s.wx, s.wz) || 1;
    for (let i = 0; i < 2; i++) {
      if (!both && i !== (n / every) % 2) continue;
      const w = this._foam[i], last = w.centre ??= [cx + 1e7, cz], t = w.since; w.since = 0;
      F.uWindow.value.set(fract(cx / w.size), fract(cz / w.size), w.size, w.size / this._Q.foam); F.uMove.value.set(cx - last[0], cz - last[1], Math.exp(-t / 0.8), Math.exp(-t / s.life)); last[0] = cx; last[1] = cz;
      F.uAlong.value.set(s.wx / len, s.wz / len, Math.sqrt(2 * 0.3 * t), i ? s.w1 : s.w0); F.uOld.value = w.old[0].map; this._foamPass.render(this.renderer, w.into[1]); w.old.reverse(); w.into.reverse();
    }
    this._mips(this._foamA);
  }

  dispose() {
    for (const x of [this._modes, this._freq, this._table, this._lace, this._amp, ...this._groups.flatMap(g => g.work), ...this._passes]) x.dispose();
    for (const f of this._raw) f(); this._raw.length = 0;
  }
}
