// Copy of paloma-game/src/ocean/ocean-glsl.js for the lake. New: every cascade is scaled by the lake's factor for the place, in
// displacement, slope and slope variance (lakeWaves() in water/lake-swell.js); cat's paws and slicks of a lake instead of ocean gusts;
// the lap at the shore; foam only where the waves are full.
//
// What other shaders paste in to see the sea. The text is made for one quality and one shader stage, so that a driver
// never meets a branch it does not need. Prefix: ocean / uOcean. Needs `precision highp sampler2DArray;`.
import { MIX, QUALITY } from './spectrum.js';

export const PATTERN_SIZE = 5.3;                     // m, tile of the foam lace
// m; tiles of the wind field along and across the wind, and of the slicks. All read the same noise at different places.
export const GUST_SIZE = [[620, 340], [1510, 910]], SLICK_SIZE = [1130, 290];
export const f1 = x => { const s = String(+x.toPrecision(9)); return /[.e]/.test(s) ? s : s + '.0'; };

const UNIFORMS = /* glsl */`
uniform highp sampler2DArray uOceanDisp;    // 0-2: dx, height, dz of cascades 0-2
uniform highp sampler2DArray uOceanSlope;   // 0-3: dh/dx, dh/dz, dDx/dx + dDz/dz (negative where the surface is squeezed), squared slope
uniform highp sampler2DArray uOceanFoam;    // 0 near window, 1 far window: just broken (r), left behind (g)
uniform highp sampler2D uOceanLace;         // foam lace (r), its square (g), gust noise (b)
uniform vec4 uOceanTile[4];           // cos/L, sin/L, offset
uniform vec3 uOceanPhX[3], uOceanPhZ[3], uOceanPhO[3];
uniform vec4 uOceanScale[4];          // texels per metre, cell size where the cascade starts and ends fading, share removed by calm
uniform vec4 uOceanPart[4];           // direction tensor of a cascade's slopes (xx, zz, xz; xx + zz = 1), their variance
uniform vec4 uOceanLod;               // log2 of texels per metre
uniform vec3 uOceanRest;              // slope variance of the waves shorter than cascade 3
uniform vec4 uOceanGust[3];            // for two wind fields and the slicks: direction along the wind, offset
uniform vec4 uOceanGustW;             // mean wind, 1 / reference response, threshold, gustiness
uniform vec4 uOceanFilm;              // slicks: share left of the ripples, half width of a band, trace of ripples in still air, metres of lee behind a shore
uniform vec4 uOceanFoamN, uOceanFoamF; // 1/size, offset, half size
uniform vec4 uOceanFoamC;             // window centre in render space, pattern offset
uniform vec4 uOceanBreak;             // folding threshold, softness; threshold where no foam trail is stored; 1 = whitecaps on
uniform vec2 uOceanBreakC;            // spread of the folding due to cascade 2, and the smoothing (m) it is judged with
const vec2 OCEAN_SHIFT = vec2(${f1(MIX.shift[0])}, ${f1(MIX.shift[1])});

vec2 oceanTurn(vec4 t, vec2 p) { return vec2(t.x * p.x + t.y * p.y, t.x * p.y - t.y * p.x); }
// Weights of the two copies of a tile: hides its repeats, see MIX in spectrum.js.
vec2 oceanMix(int c, vec2 p) {
  vec3 h = uOceanPhX[c] * p.x + uOceanPhZ[c] * p.y + uOceanPhO[c];
  float f = h.x + ${f1(MIX.a[0])} * sin(h.y) + ${f1(MIX.a[1])} * sin(h.z);
  return vec2(cos(f), sin(f));
}
// Slope variance a texture filter took away: mean of the square minus square of the mean.
float oceanGone(vec4 a) { return max(0.0, a.w - dot(a.xy, a.xy)); }
`;

// 'low' picks one round footprint per pixel instead of a long narrow one: this share of the longer side. Smaller is sharper
// but the far sea starts to flicker; at 0.75 it is as steady as with anisotropic reads.
const WIDE = 0.75;

// On the coarse grid of 'low' the shortest waves of cascade 0 are only four texels long, and reading between texels bends
// them. Two reads a quarter texel to either side cancel that error; what they flatten is put back in the spectrum (halfTaps).
const tap = (Q, c) => {
  const two = c === 0 && Q.N < 256, one = (t, uv) => `textureLod(${t}, vec3(${uv}, ${c}.0), lod)`, q = `vec2(${f1(0.25 / Q.N)})`;
  return (t, uv) => two ? `0.5 * (${one(t, `${uv} + ${q}`)} + ${one(t, `${uv} - ${q}`)})` : one(t, uv);
};
export const halfTaps = N => N < 256 ? `cos(float(n.x + n.y) * ${f1(Math.PI / 2 / N)})` : '1.0';

// Parts of the sea that change slowly from place to place: the waves over 12 m (cascade 0) and the gusts.
const LONG = Q => { const read = tap(Q, 0); return /* glsl */`
// Ripples answer the wind of the moment: cat's paws in light air, darker gusts in a breeze. Factor on short-wave amplitude.
// Slicks are bands where a film from plankton or pollen damps the ripples; they drift with the surface and break up in a stronger wind.
// fetch: m of open water upwind; right behind a shore the wind has not come down to the water yet.
float oceanGustNoise(int i, vec2 p, vec2 size, float lod) { vec4 g = uOceanGust[i]; vec2 q = vec2(dot(p, g.xy), g.x * p.y - g.y * p.x) / size + g.zw; return textureLod(uOceanLace, q, max(lod - log2(size.y) + 9.0, 0.0)).b; }
float oceanGust(vec2 p, float cell, float fetch) {
  float lod = log2(cell), n = 0.8 * oceanGustNoise(0, p, vec2(${f1(GUST_SIZE[0][0])}, ${f1(GUST_SIZE[0][1])}), lod) + 0.6 * oceanGustNoise(1, p, vec2(${f1(GUST_SIZE[1][0])}, ${f1(GUST_SIZE[1][1])}), lod), lee = 1.0 - 0.8 * exp(-fetch / uOceanFilm.w);
  float u = uOceanGustW.x * (1.0 + uOceanGustW.w * n) * lee, a = clamp((u - uOceanGustW.z) * uOceanGustW.y, uOceanFilm.z, 2.2);
  if (uOceanFilm.x < 0.99) { float r = abs(oceanGustNoise(2, p, vec2(${f1(SLICK_SIZE[0])}, ${f1(SLICK_SIZE[1])}), lod) + 0.12 * n), w = uOceanFilm.y; a *= mix(uOceanFilm.x, 1.0, smoothstep(0.55 * w, 1.25 * w, r)); }
  return sqrt(a);
}
// Slope, squeezing and lost slope variance of cascade 0, seen by cells of the given size.
vec4 oceanLong(vec2 p, float cell, vec2 k) {
  vec4 t = uOceanTile[0], s = uOceanScale[0]; vec2 uv = oceanTurn(t, p) + t.zw; float lod = log2(cell) + uOceanLod.x - 0.5, w = 1.0 - smoothstep(s.y, s.z, cell);
  vec4 a = ${read('uOceanSlope', 'uv')}, b = ${read('uOceanSlope', 'uv + OCEAN_SHIFT')};
  return vec4(w * (k.x * a.xyz + k.y * b.xyz), mix(uOceanPart[0].w, k.x * k.x * oceanGone(a) + k.y * k.y * oceanGone(b), w * w));
}
`; };

const XYZW = ['x', 'y', 'z', 'w'];
const displacement = (Q, vertex) => {
  const copy = c => c < Q.mixed ? `{ vec2 m = k${c} * w; vec2 uv = oceanTurn(uOceanTile[${c}], p) + uOceanTile[${c}].zw; d += (m.x * ${tap(Q, c)('uOceanDisp', 'uv')} + m.y * ${tap(Q, c)('uOceanDisp', 'uv + OCEAN_SHIFT')}).xyz; }`
    : `d += w * textureLod(uOceanDisp, vec3(oceanTurn(uOceanTile[${c}], p) + uOceanTile[${c}].zw, ${c}.0), lod).xyz;`;
  return /* glsl */`${vertex ? `
out vec4 vOceanLong, vOceanMix, vOceanGrow; out float vOceanGust; out vec4 vLake;   // read by oceanSurface() in the fragment shader of the same quality` : ''}
// p: undisplaced place in render space. cell: mesh spacing in m, fades the cascades the mesh cannot carry. calm 0..1 removes short waves.
vec3 oceanDisplacement(vec2 p, float cell, float calm) {
  vec3 d = vec3(0.0); float size = log2(cell) - 0.5, w, lod;                       // the mesh must not see waves shorter than two of its cells
  vec4 lake, G = lakeWaves(p, lake); float gust = oceanGust(p, cell, lake.w);
  vec2 k0 = oceanMix(0, p), k1 = oceanMix(1, p), k2 = ${Q.mixed > 2 ? 'oceanMix(2, p)' : 'vec2(1.0, 0.0)'};
${[0, 1, 2].map(c => `  w = 1.0 - smoothstep(uOceanScale[${c}].y, uOceanScale[${c}].z, cell); if (w > 0.0) { w *= G.${XYZW[c]}${c === 2 ? ' * gust * (1.0 - calm * uOceanScale[2].w)' : ''}; lod = size + uOceanLod[${c}]; ${copy(c)} }`).join('\n')}
${vertex ? '  vOceanLong = oceanLong(p, cell, k0) * vec4(vec3(G.x), G.x * G.x); vOceanMix = vec4(k1, k2); vOceanGrow = G; vOceanGust = gust; vLake = lake;\n' : ''}  return d;
}
`; };

const surface = (Q, q, varyings) => {
  const low = q === 'low', two = Q.mixed > 2, slope = (c, uv) => low ? `textureLod(uOceanSlope, vec3(${uv}, ${c}.0), lod + uOceanLod[${c}])` : `textureGrad(uOceanSlope, vec3(${uv}, ${c}.0), gx, gy)`;
  const place = c => `t = uOceanTile[${c}]; uv = oceanTurn(t, p) + t.zw;${low ? '' : ' gx = oceanTurn(t, dpdx); gy = oceanTurn(t, dpdy);'}`;
  const flat = (tex, uv, k, size, layer) => low ? `textureLod(${tex}, ${layer === undefined ? uv : `vec3(${uv}, ${layer})`}, lod + log2(${size}))` : `textureGrad(${tex}, ${layer === undefined ? uv : `vec3(${uv}, ${layer})`}, dpdx * ${k}, dpdy * ${k})`;
  const K = f1(1 / PATTERN_SIZE), K4 = f1(0.25 / PATTERN_SIZE), F = f1(Q.foam);
  return /* glsl */`${varyings ? `
in vec4 vOceanLong, vOceanMix, vOceanGrow; in float vOceanGust; in vec4 vLake;` : ''}
// Foam left by earlier breakers, from the two windows around the focus; inside 0 = outside both.
vec2 oceanFoamTrail(vec2 p, vec2 dpdx, vec2 dpdy, out float inside) {
  vec2 e = abs(p - uOceanFoamC.xy); float r = max(e.x, e.y), near = 1.0 - smoothstep(0.7, 0.94, r / uOceanFoamN.w); inside = 1.0 - smoothstep(0.6, 0.94, r / uOceanFoamF.w);
  vec2 d = vec2(0.0); ${low ? `float lod = log2(max(min(length(dpdx), length(dpdy)), ${f1(WIDE)} * max(length(dpdx), length(dpdy))));` : ''}
  if (near > 0.0) d = near * ${flat('uOceanFoam', 'p * uOceanFoamN.x + uOceanFoamN.yz', 'uOceanFoamN.x', `${F} * uOceanFoamN.x`, '0.0')}.rg;
  if (near < 1.0 && inside > 0.0) d += (1.0 - near) * inside * ${flat('uOceanFoam', 'p * uOceanFoamF.x + uOceanFoamF.yz', 'uOceanFoamF.x', `${F} * uOceanFoamF.x`, '1.0')}.rg;
  return clamp(d, 0.0, 1.0);
}
// Share of the pixel that is breaking now. The folding J inside a pixel is spread around its mean by the waves the
// filter removed; lost is their variance (Dupuy & Bruneton 2012), so far away the cover stays right and never flickers.
float oceanBreaking(float J, float lost, float threshold) {
  float x = (J - threshold) / sqrt(uOceanBreak.y * uOceanBreak.y + lost), y = abs(x);
  float tail = 0.7979 * exp(-0.5 * y * y) / (y + sqrt(y * y + 2.5465));                            // area under the normal curve beyond y, to 1 %
  return x < 0.0 ? 1.0 - tail : tail;
}
// slope: (dh/dx, dh/dz) of the real displaced surface. variance: (xx, zz, xz) of the slopes a pixel cannot show. foam: cover, lace included.
void oceanSurface(vec2 p, vec2 dpdx, vec2 dpdy, float calm, out vec2 slope, out vec3 variance, out float foam) {
  float lx = length(dpdx), ly = length(dpdy), fine = min(lx, ly), wide = max(lx, ly);${low ? ` float lod = log2(max(fine, ${f1(WIDE)} * wide));` : ''}
  ${varyings ? 'vec4 far = vOceanLong, k = vOceanMix, G = vOceanGrow, lake = vLake; float gust = vOceanGust;' : `float cell = max(fine, 0.4 * wide); vec4 lake, G = lakeWaves(p, lake), far = oceanLong(p, cell, oceanMix(0, p)) * vec4(vec3(G.x), G.x * G.x), k = vec4(oceanMix(1, p), ${two ? 'oceanMix(2, p)' : '1.0, 0.0'}); float gust = oceanGust(p, cell, lake.w);`}
  vec4 t, a, b; vec2 uv${low ? '' : ', gx, gy'};
  ${place(1)} a = ${slope(1, 'uv')}; b = ${slope(1, 'uv + OCEAN_SHIFT')};
  k.xy *= G.y; vec3 longs = far.xyz + k.x * a.xyz + k.y * b.xyz, s; float gone = k.x * k.x * oceanGone(a) + k.y * k.y * oceanGone(b), lost = far.w + gone;
  variance = far.w * uOceanPart[0].xyz + gone * uOceanPart[1].xyz;
  // Short waves ride on the long ones: the long wave squeezes and steepens them on its crest and smooths its trough.
  float ride = gust * clamp(1.0 - 0.9 * longs.z, 0.5, 1.7), w = ride * G.z * (1.0 - calm * uOceanScale[2].w); vec3 sum = longs;
  ${place(2)} a = ${slope(2, 'uv')};
  ${two ? `b = ${slope(2, 'uv + OCEAN_SHIFT')}; s = k.z * a.xyz + k.w * b.xyz; gone = k.z * k.z * oceanGone(a) + k.w * k.w * oceanGone(b);` : 's = a.xyz; gone = oceanGone(a);'}
  sum += w * s; variance += w * w * gone * uOceanPart[2].xyz;
  // Cascade 3 is all below a pixel from a few dozen metres on, and then only its variance counts.
  w = ride * G.w * (1.0 - calm); gone = uOceanPart[3].w;
  if (${f1(1 / Q.anisotropy * (low ? WIDE : 1))} * wide < uOceanScale[3].z) { ${place(3)} a = ${slope(3, 'uv')}; sum += w * a.xyz; gone = oceanGone(a); }
  variance += w * w * (gone * uOceanPart[3].xyz + uOceanRest);
  // From undisplaced to real coordinates. For one long-crested wave the slope grows by exactly 1 / (1 + its squeezing);
  // the clamp stands in for the breaking that keeps real water from folding over.
  float steep = 1.0 / max(1.0 + sum.z, 0.25); slope = steep * sum.xy; variance *= steep * steep;
  foam = 0.0;
  float full = smoothstep(0.22, 0.60, lake.z);                                             // young waves in the lee of a shore do not break into foam
  if (uOceanBreak.w > 0.0 && full > 0.0) {
    float inside; vec2 trail = oceanFoamTrail(p, dpdx, dpdy, inside);
    // Beyond the windows nothing remembers old breakers, so the crests there carry the whole cover.
    float fresh = 0.0, limit = mix(uOceanBreak.z, uOceanBreak.x, inside), J = 1.0 + longs.z, c2 = uOceanBreakC.x * uOceanBreakC.x;
    if (J - limit < 3.0 * uOceanBreakC.x + 3.0 * sqrt(lost)) {
${low ? '      fresh = oceanBreaking(J, lost + c2, limit);' : `      // Waves shorter than about half a metre break without making foam, so cascade 2 is read again, smoothed.
      t = uOceanTile[2]; vec3 at = vec3(oceanTurn(t, p) + t.zw, 2.0); float lod = log2(max(uOceanBreakC.y, fine)) + uOceanLod.z;
      J += ride * G.z * (k.z * textureLod(uOceanSlope, at, lod).z + k.w * textureLod(uOceanSlope, at + vec3(OCEAN_SHIFT, 0.0), lod).z);
      fresh = oceanBreaking(J, lost + c2 * smoothstep(0.3, 2.5, wide), limit);`}
    }
    float d = max(max(trail.r, trail.g), fresh);
    if (d > 0.0005) {
      // The lace is spread evenly over 0..1, so cutting it at 1 - d covers exactly the share d: solid when fresh,
      // then holes, then threads. Where pixels are too big for the lace, its spread widens the cut.
      // The same lace four times larger takes over where the fine one blurs, so foam keeps its ragged look into the distance.
      vec2 q = p + uOceanFoamC.zw, l = vec2(0.0); float big = smoothstep(0.012, 0.07, sqrt(lx * ly));
      if (big < 1.0) l = (1.0 - big) * ${flat('uOceanLace', `q * ${K}`, K, f1(512 / PATTERN_SIZE))}.rg;
      if (big > 0.0) l += big * ${flat('uOceanLace', `q * ${K4}`, K4, f1(128 / PATTERN_SIZE))}.rg;
      float e = 0.12 + 1.3 * sqrt(max(0.0, l.y - l.x * l.x)), cut = 1.0 - d;
      foam = full * mix(smoothstep(cut - e, cut + e, l.x + 0.03) * smoothstep(0.004, 0.08, d), d, smoothstep(0.24, 0.36, e - 0.12));
    }
  }
}
`; };

// Without a lake (tests on open water) every factor is 1.
const OPEN = /* glsl */`
vec4 lakeWaves(vec2 p, out vec4 lake) { lake = vec4(-100.0, 1e4, 1.0, 1e4); return vec4(1.0); }
vec2 lakeAt(vec2 p) { return vec2(-100.0, 1e4); }
vec2 lakeLap(vec2 p, vec4 lake) { return vec2(0.0); }
`;
// swell: a LakeSwell, or null for open water. Its text needs the lake's own lakeAt().
// stage 'vertex': oceanDisplacement(), which also hands the long waves and the gusts on to the pixels.
// stage 'fragment': oceanSurface(), which takes them from there. Use the two together, in one material.
// no stage: both functions, each on its own; costs four more texture reads per pixel.
export function oceanGLSL(quality = 'high', stage = '', swell = null) {
  const Q = QUALITY[quality]; if (!Q) throw new Error('unknown quality ' + quality);
  return UNIFORMS + (stage === 'fragment' ? '' : (swell?.glsl ?? OPEN) + LONG(Q) + displacement(Q, stage === 'vertex')) + (stage === 'vertex' ? '' : surface(Q, quality, stage === 'fragment'));
}
export const OCEAN_GLSL = oceanGLSL();
