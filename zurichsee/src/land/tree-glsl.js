// Shaders of the trees: real geometry near by (NEAR), pictures of the same models further out (FAR), and their shadow (DEPTH).
import { ATLAS_GLSL, VIEWS, COLS, ROWS } from './tree-bake.js';
import { LEAF, MODELS, CONES } from './tree-models.js';

export const FULL = 8;       // m: height from which a tree gets the distances of trees.js TIERS in full; the rows on the quays are 6 to 8 m high
export const HEAD = 'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray; precision highp sampler2DShadow; precision highp sampler2DArrayShadow; precision highp sampler3D;\n';
const N = MODELS.length;
// Uniforms the light may already bring along are only declared when it does not.
const DITHER = /* glsl */`
float treeDither() { return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }   // interleaved gradient noise: even in every small neighbourhood
`;
// Light in a crown. The crown is an ellipsoid of leaves: the sun weakens along its real way through it, so the shaded side, the lower twigs and the gaps between clumps come by themselves.
const CROWN = /* glsl */`
float crownPath(vec3 q, vec3 d) {        // q: place, d: direction, both divided by the half axes; way through the ellipsoid in the length unit of d
  float a = dot(d, d), b = dot(q, d), c = dot(q, q) - 1.0, D = b * b - a * c; if (D <= 0.0) return 0.0; D = sqrt(D); return max(0.0, (D - b) / a) - max(0.0, (-D - b) / a);
}
`;
// Shadow and air change little over a card or a crown, so both are worked out per vertex; the soft shadow alone would cost more than all the rest of a leaf pixel.
const VERTEX_LIGHT = /* glsl */`
vec3 treeBeam(vec3 out_) { return uLandSunColor * (landShadow(out_) * skySun(out_.xz)); }        // out_: where the way to the sun leaves the crown
void treeAir(vec3 pos, out vec3 add, out vec3 keep) { add = landHaze(vec3(0), pos); keep = landHaze(vec3(1), pos) - add; }
`;
const LEAF_LIGHT = /* glsl */`
// Leaves reflect on the lit side and let a yellower light through to the other. beam: sun with the shadows of others, sun: share left by the own crown; ao: share of the sky.
vec3 leafLight(vec3 albedo, vec3 N, vec3 beam, float sun, float ao, float wood, vec3 V, float gloss) {
  float nl = dot(N, uLandSun), leaf = 1.0 - wood, front = max(nl, 0.0), back = max(-nl, 0.0) * leaf, lobe = max(dot(V, -uLandSun), 0.0); lobe *= lobe; lobe *= lobe;     // against the light the leaves glow most
  vec3 through = albedo * vec3(1.12, 1.05, 0.72); beam *= sun;
  vec3 c = beam * 0.31831 * (albedo * (front * 0.92 + 0.10 * leaf) + through * (back * (0.50 + 0.8 * lobe) + 0.10 * leaf * lobe));
  vec3 sky = landSkyLight(N); c += (sky + uLandSkyIrr * (0.20 * leaf)) * albedo * (0.31831 * ao) + sky * (gloss * 0.22 * ao);      // the second: light that leaves pass on to each other; the last: their wax mirrors the sky, which takes the poison out of the green
  float nh = max(dot(N, normalize(V + uLandSun)), 0.0); return c + beam * (gloss * 0.35 * front * pow(nh, 22.0));      // waxy leaves
}
`;
const SWAY = /* glsl */`
uniform float uTime; uniform vec3 uWind; uniform vec2 uLandOrigin;       // uWind: direction it blows towards (x, z), speed m/s; uLandOrigin: see light.js
// Trunks lean and swing, limbs swing faster, leaves flutter. height: 0..1 of the tree, tall: m, weight: of the vertex, phase 0..1
// The phases belong to places in the world, not to render space, or every leaf would jump when the origin moves. All waves go a whole number of times into the 4096 m after which uLandOrigin starts again.
vec3 sway(vec3 foot, float height, float tall, float weight, float phase, vec3 face) {
  vec2 p = foot.xz + uLandOrigin; float u = uWind.z, gust = 0.65 + 0.35 * sin(uTime * 0.37 - dot(p, vec2(0.02147573, -0.02761165))) * sin(uTime * 0.23 + p.x * 0.01073787), g = u * gust, w = 2.6 / sqrt(1.0 + tall * 0.12), ph = dot(p, vec2(0.71023310, 0.42951462));
  float lean = tall * height * height * (0.00012 * g * g + 0.00022 * g * sin(uTime * w * 2.0 + ph)); vec3 d = vec3(uWind.x, 0, uWind.y) * lean + vec3(-uWind.y, 0, uWind.x) * (tall * height * height * 0.00013 * g * cos(uTime * w * 1.7 + ph * 2.0));
  float limb = weight * g * 0.012, f = phase * 6.2832; d += vec3(uWind.x, 0.25, uWind.y) * (limb * sin(uTime * 2.7 + f + ph)); d += face * (limb * 0.55 * sin(uTime * (5.0 + 3.0 * phase) + f * 3.0 + p.y * 1.00015547)); return d;
}
`;

const MODEL_UNIFORMS = /* glsl */`
uniform vec4 uBoxes[${N}], uCrowns[${N}], uWoods[${N}]; uniform float uGains[${N}];     // gains: leaf colour over photo colour; the others: half width, lowest, highest, depth of the picture; crown: centre height, half height, radius, height of the tree; colour of the wood, leaf density 1/m (all in m of the model)
`;
const FRAG = glsl => HEAD + glsl + DITHER + CROWN + ATLAS_GLSL + LEAF_LIGHT + MODEL_UNIFORMS;
const VERT = (glsl, vertexGlsl) => HEAD + glsl + vertexGlsl + CROWN + VERTEX_LIGHT + SWAY;

// Real trees near the camera. Drawn by trees.js itself, not by Land.
export const nearShaders = (glsl, vertexGlsl) => ({
  vertexShader: VERT(glsl, vertexGlsl) + MODEL_UNIFORMS + /* glsl */`
in vec3 position; in vec4 aN, aF, aT; in vec3 aUv;          // see tree-models.js
in vec4 iPlace, iSize, iTint, iMore;                          // foot (render space) and turn; scale across, scale up, dither from, dither to; colour and crowding; canopy level above the foot (m), model, height m, seed
uniform mat4 viewMatrix, projectionMatrix;
out vec3 vUv3, vN, vF, vT, vPos, vBeam, vAdd, vKeepAir; out vec3 vAo; flat out vec4 vTint; flat out vec2 vKeep; flat out int vModel;
void main() {
  int m = int(iMore.y + 0.5); vec4 crown = uCrowns[m]; float leafy = uWoods[m].a, c = cos(iPlace.w), s = sin(iPlace.w); mat3 turn = mat3(c, 0, -s, 0, 1, 0, s, 0, c); vec3 p = position * iSize.xyx, foot = iPlace.xyz;
  vN = turn * aN.xyz; vF = turn * aF.xyz; vT = turn * aT.xyz; vec3 w = turn * p, axes = vec3(crown.z * iSize.x, crown.y * iSize.y, crown.z * iSize.x);
  float path = crownPath((w - vec3(0, crown.x * iSize.y, 0)) / axes, uLandSun / axes), dz = max(0.0, iMore.x - w.y), shut = iTint.a, up = exp(-0.55 * shut * dz / (axes.x + 1.0)); vAo = vec3(aN.w * mix(0.35, 1.0, up), exp(-leafy * path), aT.w);
  vBeam = treeBeam(foot + w + uLandSun * (path + 0.6)) * exp(-leafy * (shut * 0.2 * dz / max(uLandSun.y, 0.15)));
  w += foot; w += sway(foot, clamp(p.y / iMore.z, 0.0, 1.2), iMore.z, aF.w, aT.w, vF); vUv3 = aUv; vPos = landCurve(w); treeAir(vPos, vAdd, vKeepAir); vTint = vec4(iTint.rgb * uGains[m], iMore.w); vKeep = iSize.zw; vModel = m;
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`,
  fragmentShader: FRAG(glsl) + /* glsl */`
uniform sampler2DArray uLeaf; layout(location = 0) out vec4 outColor;
in vec3 vUv3, vN, vF, vT, vPos, vBeam, vAdd, vKeepAir; in vec3 vAo; flat in vec4 vTint; flat in vec2 vKeep; flat in int vModel;
void main() {
  float d = treeDither(); if (d < vKeep.x || d >= vKeep.y) discard;
  float layer = floor(vUv3.z + 0.5); vec4 l = texture(uLeaf, vec3(vUv3.xy, layer * 2.0)); bool leaf = layer < ${LEAF.bark}.0; vec3 V = normalize(uLandCam - vPos), F = normalize(vF), woodCol = uWoods[vModel].rgb; float side = dot(F, V), a = 1.0;
  if (leaf) {       // cards seen from the edge fade away
    a = l.a * smoothstep(0.14, 0.40, abs(side)); a = clamp((a - 0.48) / clamp(fwidth(a), 0.05, 0.9) + 0.5, 0.0, 1.0); if (a < 0.08) discard;
  }
  vec4 q = leafShape(texture(uLeaf, vec3(vUv3.xy, layer * 2.0 + 1.0)), l.a); l.rgb /= max(l.a, 1e-3); vec3 T = normalize(vT), B = cross(F, T); if (side < 0.0) F = -F;
  vec3 n = T * q.x + B * q.y, albedo, N; float gloss = 0.0;
  if (leaf) { N = normalize(normalize(vN) + 0.80 * n + 0.22 * F); /* light follows the crown; single leaves differ from it, whole cards must not */ albedo = mix(vTint.rgb * mix(vec3(0.90, 0.95, 1.10), vec3(1.10, 1.05, 0.88), q.w), woodCol * 1.2, l.g) * (2.0 * l.r); gloss = 0.05 * (1.0 - l.g); }
  else { N = normalize(n + F * q.z); albedo = woodCol * 2.0 * l.r; }
  // Near by, a leaf in the crown is either in the sun or not: how much light comes through is the chance that it is. Further out the eye sees only the mean.
  float lit = vAo.y, h = abs(fract(vAo.z * 5.3 + q.w * 1.3) * 2.0 - 1.0); if (leaf) lit = mix(lit, clamp((lit - h) * 2.2 + 0.5, 0.0, 1.0), 1.0 - smoothstep(25.0, 85.0, length(uLandCam - vPos)));
  vec3 c = leafLight(albedo, N, vBeam, lit * (leaf ? 0.55 + 0.45 * l.b : 1.0), vAo.x * (0.45 + 0.55 * l.b), leaf ? l.g : 1.0, V, gloss);
  outColor = vec4(c * vKeepAir + vAdd, a);
}`,
});

// Per tree: place in the tile, height and radius, colour, model, seed, crowding. Shared by the far picture and the shadow. The corners carry the size of the tile, so one material serves all tiles.
const FAR_IN = MODEL_UNIFORMS + /* glsl */`
in vec4 position, aPlace, aLook, aMore;      // corner: number 0..9 (two a row), foot of the tile, its size, its rise (m); place x, z, y (share of the tile), height and radius packed; rgb and model; seed, crowding, canopy level, -
uniform mat4 modelMatrix, viewMatrix, projectionMatrix;
`;
const FAR_TREE = /* glsl */`
  int m = int(aLook.a * 255.0 + 0.5), corner = int(position.x + 0.5), row = corner >> 1; float side = float(corner & 1) * 2.0 - 1.0, hr = aPlace.w * 65535.0 + 0.5, tall = floor(hr / 256.0) * 0.25, wide = floor(mod(hr, 256.0)) * 0.1; vec4 box = uBoxes[m], crown = uCrowns[m];
  vec3 foot = (modelMatrix * vec4(aPlace.x * position.z, position.y + aPlace.z * position.w, aPlace.y * position.z, 1.0)).xyz; float sx = wide / crown.z, sy = tall / crown.w, yaw = aMore.x * 18.8495559;
`;
export const farShaders = (glsl, vertexGlsl) => ({
  vertexShader: VERT(glsl, vertexGlsl) + FAR_IN + /* glsl */`
uniform vec4 uNear, uWide[${N * 2}];          // uNear: where the main camera stands (render space x, z), distance at which real trees end, share of it over which they fade; uWide: half widths at five heights
out vec2 vP; flat out vec4 vTint, vCrown, vMore, vView; flat out vec3 vFoot, vC, vAdd, vKeepAir; out vec3 vPos, vBeam; flat out int vModel; flat out vec2 vTurn;
void main() {
${FAR_TREE}
#ifdef LAND_MIRROR
  float share = 1.0;             // the mirror image is blurred: pictures do at every distance
#else
  float reach = uNear.z * clamp(tall / ${FULL}.0, 0.35, 1.0), share = smoothstep(reach * (1.0 - uNear.w), reach, distance(foot.xz, uNear.xy)); if (share <= 0.0) { gl_Position = vec4(2, 2, 2, 1); return; }
#endif
  vec2 to = uLandCam.xz - foot.xz; to *= inversesqrt(max(dot(to, to), 1e-4)); vec3 c = vec3(to.x, 0, to.y), r = vec3(to.y, 0, -to.x);
  float span = row < 4 ? uWide[m * 2][row] : uWide[m * 2 + 1].x, x = side * span, y = mix(box.y, box.z, float(row) * 0.25);
  float turn = (atan(to.x, to.y) - yaw) * ${(VIEWS / (2 * Math.PI)).toFixed(7)}, k = floor(turn), f = turn - k; vView = vec4(mod(k, ${VIEWS}.0), mod(k + 1.0, ${VIEWS}.0), smoothstep(0.32, 0.68, f), share);
  vP = vec2(x / box.x, (y - box.y) / (box.z - box.y) * 2.0 - 1.0) * 0.97; vCrown = vec4(sx, sy, tall, wide); vModel = m; vTurn = vec2(cos(yaw), sin(yaw)); vC = c; vFoot = foot; vTint = vec4(pow(aLook.rgb, vec3(2.2)) * uGains[m], aMore.x); vMore = vec4(aMore.y, aMore.z * 2.0 * tall, 0, 0);
  vec3 w = foot + r * (x * sx) + vec3(0, y * sy, 0); w += sway(foot, clamp(y * sy / tall, 0.0, 1.1), tall, 0.0, 0.0, vec3(0)); vPos = landCurve(w); treeAir(landCurve(foot + vec3(0, tall * 0.6, 0)), vAdd, vKeepAir);
  { vec3 axes = vec3(wide, crown.y * sy, wide), rel = r * (x * sx * 0.55) + c * (wide * 0.45) + vec3(0, y * sy, 0); vBeam = treeBeam(foot + rel + uLandSun * (crownPath((rel - vec3(0, crown.x * sy, 0)) / axes, uLandSun / axes) + 0.8)); }
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`,
  fragmentShader: FRAG(glsl) + /* glsl */`
uniform sampler2DArray uView; layout(location = 0) out vec4 outColor;
in vec2 vP; flat in vec4 vTint, vCrown, vMore, vView; flat in vec3 vFoot, vC, vAdd, vKeepAir; in vec3 vPos, vBeam; flat in int vModel; flat in vec2 vTurn;
vec2 tile(float k) { return (vec2(mod(k, ${COLS}.0), floor(k * ${(1 / COLS).toFixed(4)})) + vP * 0.5 + 0.5) / vec2(${COLS}, ${ROWS}); }
void main() {
  if (vView.w < 1.0 && treeDither() >= vView.w) discard;
  float layer = float(vModel) * 2.0, w1 = vView.z; vec2 size = vec2(textureSize(uView, 0).xy), dx = dFdx(vP) * 0.5 / vec2(${COLS}, ${ROWS}), dy = dFdy(vP) * 0.5 / vec2(${COLS}, ${ROWS}); vec4 l, q; vec3 t = vec3(tile(w1 >= 1.0 ? vView.y : vView.x), layer);
  if (w1 <= 0.0 || w1 >= 1.0) { l = textureGrad(uView, t, dx, dy); if (l.a < 0.05) discard; q = textureGrad(uView, t + vec3(0, 0, 1), dx, dy); }
  else { vec3 u = vec3(tile(vView.y), layer); l = mix(textureGrad(uView, t, dx, dy), textureGrad(uView, u, dx, dy), w1); if (l.a < 0.05) discard; q = mix(textureGrad(uView, t + vec3(0, 0, 1), dx, dy), textureGrad(uView, u + vec3(0, 0, 1), dx, dy), w1); }
  float lod = max(0.0, log2(max(length(dy * size), 1e-4))), a = l.a * (1.0 + 0.14 * lod);
#ifdef LAND_MIRROR
  if (a < 0.45) discard; a = 1.0;
#else
  a = clamp((a - 0.45) / clamp(lod * 0.45, max(fwidth(a), 0.02), 1.0) + 0.5, 0.0, 1.0); if (a < 0.08) discard;
#endif
  q /= max(l.a, 1e-3); l.rgb /= max(l.a, 1e-3); vec4 box = uBoxes[vModel], crown = uCrowns[vModel]; vec3 n = q.xyz * 2.0 - 1.0; n = normalize(vec3(n.x * vTurn.x + n.z * vTurn.y, n.y, n.z * vTurn.x - n.x * vTurn.y) + vC * 1e-3);
  float leafy = uWoods[vModel].a; vec3 p = vPos + vC * ((q.w * 2.0 - 1.0) * box.w * vCrown.x), V = normalize(uLandCam - p), axes = vec3(crown.z * vCrown.x, crown.y * vCrown.y, crown.z * vCrown.x), rel = p - vFoot;
  float path = crownPath((rel - vec3(0, crown.x * vCrown.y, 0)) / axes, uLandSun / axes), dz = max(0.0, vMore.y - rel.y), shut = vMore.x, wood = l.g;
  float sun = exp(-leafy * (path + shut * 0.2 * dz / max(uLandSun.y, 0.15))), ao = l.b * mix(0.35, 1.0, exp(-0.55 * shut * dz / (axes.x + 1.0)));
  vec3 albedo = mix(vTint.rgb, uWoods[vModel].rgb, wood) * (2.0 * l.r), c = leafLight(albedo, n, vBeam, sun * (0.72 + 0.28 * l.b), ao, wood, V, 0.02 * (1.0 - wood));
  outColor = vec4(c * vKeepAir + vAdd, a);
}`,
});

// Shadow: every tree is a quad that faces the light. The light goes through the crown ellipsoid and is stopped with the chance that leaves give it on that way, so edges are frayed and dappled.
export const depthShaders = vertexGlsl => ({
  vertexShader: HEAD + vertexGlsl + FAR_IN + /* glsl */`
out vec2 vQ; flat out vec4 vS; flat out float vSeed;
void main() {
${FAR_TREE}
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float R = crown.z * sx, H = crown.y * sy, high = clamp(1.0 - up.y * up.y, 0.0, 1.0), E = sqrt(H * H * (1.0 - high) + R * R * high), stem = max(0.02 * tall, 0.12); vec3 mid = foot + vec3(0, crown.x * sy, 0), w;    // high: squared sine of the sun's elevation
  if (row < 2) { w = (row == 0 ? foot : mid) + right * (side * stem); vQ = vec2(0, 9); } else { float b = float(row) - 3.0; w = mid + right * (side * R) + up * (b * E); vQ = vec2(side, b); }
  vS = vec4(2.0 / sqrt((1.0 - high) / (R * R) + high / (H * H)), uWoods[m].a, ${CONES.map(i => `m == ${i}`).join(' || ')} ? 1.0 : 0.0, R); vSeed = aMore.x * 97.0;   // longest way through the crown, m
  gl_Position = projectionMatrix * viewMatrix * vec4(landCurve(w), 1.0);
}`,
  fragmentShader: HEAD + /* glsl */`
in vec2 vQ; flat in vec4 vS; flat in float vSeed; layout(location = 0) out vec4 o;
float h3(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
void main() { if (vQ.y < 5.0) { vec2 q = vQ; if (vS.z > 0.5) q.x /= mix(1.0, 0.18, clamp(q.y * 0.5 + 0.5, 0.0, 1.0)); float r = 1.0 - dot(q, q); if (r <= 0.0) discard; vec2 g = vQ * vS.w; float t = exp(-vS.y * vS.x * sqrt(r)); if (h3(vec3(floor(g / 0.45), vSeed)) * 0.6 + 0.4 * h3(vec3(floor(g / 1.3), vSeed + 3.0)) < t * 1.15) discard; } o = vec4(1); }`,
});
