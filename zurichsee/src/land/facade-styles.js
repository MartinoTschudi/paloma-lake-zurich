// How a house of a given class is dressed. GENERATED: the building model has only bare walls and roofs; windows, shutters, balconies and so on
// are invented here from the class, the number of floors, the colours and the seed of the building, with the measures usual around Lake Zurich.
// Pure data and functions, no three.js: runs in the tile worker as well.

export const KIND = { wall: 0, roof: 1, other: 2, soffit: 3, rail: 4, parapet: 5 };                                  // what a triangle is (4 bits of the vertex)
export const MAT = { plaster: 0, brick: 1, boards: 2, ashlar: 3, rubble: 4, concrete: 5, sheet: 6, curtain: 7, shingle: 8, timber: 9 };   // wall
export const ROOF = { plain: 0, inter: 1, slate: 2, copper: 3, gravel: 4, green: 5, metal: 6 };                     // plain tiles, interlocking tiles, slate or fibre cement, ...
export const PART = { plain: 0, brick: 1, boards: 2, metal: 3, awning: 4, slab: 5 };                                 // chimneys, slabs, gutters
export const MARK = { bigClock: 1, shops: 2, blind: 4 };                                                               // third spare byte of a building's row (tools/house_look.py)
export const RAIL = { bars: 0, iron: 1, glass: 2, panel: 3, boards: 4 };
export const CELL = { none: 0, window: 1, french: 2, shop: 3, door: 4, gate: 5, church: 6, small: 7 };               // 3 bits of a cell of the facade grid
export const BIT = { shutters: 8, balcony: 16, hood: 32, clock: 64, louvre: 128, first: 32, last: 64 };      // first, last: ends of a balcony
// Flags of a wall
export const F = { shutters: 1, surround: 2, quoins: 4, courses: 8, course1: 16, cornice: 32, pipeL: 64, pipeR: 128, round: 256, segment: 512, flowers: 1024, flatBalconies: 2048, ribbon: 4096, shops: 8192, crossbar: 16384, church: 32768 };

// Small generator with a fixed sequence for a seed (mulberry32).
export function random(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
// Colours travel as square roots of linear light, 8 bits each: finer steps in the dark, and a multiplication brings them back.
const LIN = Float32Array.from({ length: 1025 }, (_, i) => { const c = i / 1020; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }), lin = c => LIN[c * 4 + 0.5 | 0];       // sRGB 0..255 to light
const byte = c => Math.max(0, Math.min(255, Math.round(Math.sqrt(c) * 255)));
// CALM: the film curve of the game (post.js) raises contrast and colour. Colours taken from photographs are therefore calmed first, so that the finished picture shows them as the photograph did.
const CALM = 0.66, WHITEST = 0.76;
export const pack = (rgb, a = 0, calm = CALM) => { const r = lin(rgb[0]), g = lin(rgb[1]), b = lin(rgb[2]), l = 0.25 * r + 0.62 * g + 0.13 * b, k = Math.min(1, WHITEST / Math.max(l, 1e-3)), f = v => byte(Math.max(0, l + (v - l) * calm) * k); return (f(r) | f(g) << 8 | f(b) << 16 | (a & 255) << 24) >>> 0; };
const hex = h => [h >> 16 & 255, h >> 8 & 255, h & 255];
const vary = (c, r, by) => { const k = 1 + (r() - 0.5) * by; return c.map(v => Math.max(0, Math.min(255, v * k))); };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const pick = (list, r) => { let s = 0; for (const e of list) s += e[1]; let t = r() * s; for (const e of list) if ((t -= e[1]) <= 0) return e[0]; return list[0][0]; };

const SHUTTER = [[0x33493a, 5], [0x47584a, 4], [0x6d776f, 4], [0x7d8283, 4], [0x5b4030, 4], [0x6b2e27, 3], [0x8d2f28, 1], [0x4c5d69, 2], [0x9a9c94, 2], [0x3b5a4c, 2], [0xd8d6cd, 1]];
const STONE = [[0x9c988a, 4], [0xaaa594, 3], [0xb9b5a8, 3], [0xc9c5b8, 2], [0x8f8d80, 2]];      // the greenish sandstone of the upper lake, painted stone, artificial stone
const WHITE = [0xe9e8e2, 0xf0efea, 0xe2dfd4], WOOD = [0x6b4a30, 0x59402c, 0x7a5a3a], DARK = [0x2c2f31, 0x3a3d3e, 0x1f2224, 0x4a4b49];
const BLIND = [[0xb9bab6, 4], [0xd7d5cc, 3], [0x8f9290, 3], [0xc8bda3, 2], [0x6f7374, 2]], AWNING = [0xc9772f, 0xd8a23a, 0xb9472f, 0xd9d2bd, 0x5f7a6a, 0xcbb489, 0xd7894a];
const of = (list, r) => hex(list[Math.floor(r() * list.length) % list.length]);

// Everything about a house that all its walls share. row: the building's row of the table, already decoded.
export function styleOf(b, r) {
  const wall = b.wall, luma = (wall[0] * 0.3 + wall[1] * 0.59 + wall[2] * 0.11), s = {
    mat: MAT.plaster, wall, plinth: mix(wall, [120, 118, 112], 0.65), plinthH: 0.35 + 0.45 * r(), base: 0.35 + 0.35 * r(),       // base: ground floor above the foot of the house, m
    w: 1.15, h: 1.3, sill: 0.95, depth: 0.16, pitch: 2.6, gap: 0.55, minFh: 2.45, maxFh: 3.3, frame: of(WHITE, r), casements: 2, bars: 0, thin: 0,
    flags: 0, trim: hex(pick(STONE, r)), trimW: 0.12, shutter: hex(pick(SHUTTER, r)), blind: hex(pick(BLIND, r)), blinds: 0.08, closed: 0.07, curtains: 1, lit: 0.2, cool: 0.1, weather: 0.35 + 0.65 * r(),
    small: 0.12, blank: 0.12, sideBlank: 0.45, balcony: null, awning: of(AWNING, r), door: r() < 0.5 ? of(WOOD, r) : of(DARK, r), groundH: 0, pane: 0, room: hex(r() < 0.5 ? 0xd9cdb8 : 0xe6e2d8),
  };
  const c = b.cls, on = f => { s.flags |= f; };
  const shutters = p => { if (r() < p) { on(F.shutters); } }, surround = (w, p = 1) => { if (r() < p) { on(F.surround); s.trimW = w; } };
  if (c === 0) {                                                    // plastered dwelling, 1900 to 1980
    s.w = 1.05 + 0.4 * r(); s.h = 1.2 + 0.2 * r(); s.pitch = 2.5 + 0.9 * r(); shutters(0.68); surround(0.10 + 0.05 * r(), 0.55); s.bars = s.flags & F.shutters ? pick([[0, 3], [1, 3], [2, 2]], r) : 0; s.casements = s.w > 1.35 ? pick([[2, 3], [3, 1]], r) : 2;
    if (r() < 0.16) s.frame = of(WOOD, r); s.blinds = s.flags & F.shutters ? 0.02 : 0.3; if (r() < 0.12) { s.mat = MAT.shingle; } if (r() < 0.26) on(F.flowers); if (r() < 0.75) s.balcony = { rail: pick([[RAIL.bars, 4], [RAIL.boards, 3], [RAIL.panel, 3]], r), depth: 1.2 + 0.5 * r(), cols: r() < 0.5 ? 1 : 2, floors: 'some', p: 0.8 };
  } else if (c === 1) {                                             // historic town house
    s.w = 0.95 + 0.22 * r(); s.h = 1.62 + 0.35 * r(); s.sill = 0.72; s.pitch = 1.95 + 0.6 * r(); s.gap = 0.75; s.depth = 0.2; s.maxFh = 3.7; s.minFh = 2.6; surround(0.13 + 0.06 * r()); shutters(0.56); s.small = 0.02; s.blank = 0.0; s.sideBlank = 0.3; if (r() < 0.6) on(F.quoins); on(r() < 0.45 ? F.courses : F.course1); if (r() < 0.7) on(F.cornice);
    s.bars = pick([[0, 2], [1, 3], [2, 4]], r); if (s.h > 1.75 && r() < 0.5) { on(F.crossbar); s.bars = r() < 0.4 ? 1 : 0; } s.hood = r() < 0.4; s.rustic = r() < 0.38; if (r() < 0.16) on(F.flowers); s.cloth = r() < 0.45; s.plinthH = 0.7 + 0.5 * r(); s.plinth = mix(s.trim, [105, 103, 97], 0.4); if (r() < (b.flags & 8 ? 0.6 : 0.35)) { on(F.shops); s.groundH = 3.6 + 0.4 * r(); }
    if (r() < 0.10 && luma > 150 && b.floors <= 3) { s.mat = MAT.timber; s.flags &= ~(F.quoins | F.courses | F.surround | F.cornice); s.trim = of([0x6b2a20, 0x5a3324, 0x4d3222], r); s.wall = mix(wall, [236, 230, 216], 0.6); s.w = 0.95; s.h = 1.3; s.sill = 0.9; s.pitch = 1.9; }
    if (r() < 0.6) s.balcony = { rail: RAIL.iron, depth: 0.85 + 0.3 * r(), cols: pick([[1, 3], [2, 1], [3, 2]], r), floors: r() < 0.55 ? 'first' : 'some', p: 0.9, stone: true };
  } else if (c === 2) {                                             // modern flats
    s.frame = r() < 0.45 ? of(WHITE, r) : of(DARK, r); s.w = 1.5 + 1.0 * r(); s.h = 1.45 + 0.35 * r(); s.sill = 0.8; if (r() < 0.35) { s.h = 2.15; s.sill = 0.1; s.w = 1.7 + 0.6 * r(); } s.pitch = s.w + 0.95 + 0.8 * r(); s.casements = s.w > 1.9 ? 3 : 2; s.thin = 1; s.base = 0.2; s.plinthH = 0.15; s.blinds = 0.34; s.small = 0.16; s.sideBlank = 0.4; s.blank = 0.04; s.depth = 0.14; s.weather *= 0.7; if (r() < 0.18) s.mat = MAT.concrete;
    s.balcony = { rail: pick([[RAIL.glass, 4], [RAIL.bars, 4], [RAIL.panel, 4]], r), depth: 1.6 + 0.7 * r(), cols: pick([[1, 2], [2, 4], [3, 2], [9, 1]], r), floors: 'all', p: 1, awnings: 0.22 }; s.pane = 1;
  } else if (c === 3) {                                             // offices: bands of windows or a skin of glass
    s.frame = of(DARK, r); s.room = [214, 218, 220]; s.maxFh = 4.0; s.minFh = 2.9; s.base = 0.15; s.plinthH = 0.1; s.groundH = 4.2; s.pane = 1; s.lit = 0.3; s.cool = 0.75; s.blinds = 0.35; s.blind = hex(pick([[0xb4b7b6, 3], [0xcfd0cc, 3], [0x8f9290, 2]], r)); s.curtains = 0; s.thin = 1; s.casements = 1; s.pitch = 1.35 + 0.5 * r(); s.blank = s.sideBlank = s.small = 0; on(F.shops);
    if (r() < 0.45) { s.mat = MAT.curtain; s.sill = 0.75; s.h = 9; s.wall = mix(wall, [60, 72, 78], 0.65); on(F.ribbon); s.depth = 0.04; } else if (r() < 0.6) { on(F.ribbon); s.sill = 0.85; s.h = 1.75 + 0.3 * r(); s.depth = 0.12; s.mat = r() < 0.5 ? MAT.concrete : MAT.plaster; } else { s.pitch = 2.0 + 0.6 * r(); s.w = s.pitch - 0.55; s.h = 2.0; s.sill = 0.7; s.depth = 0.3; s.mat = r() < 0.5 ? MAT.ashlar : MAT.concrete; }
  } else if (c === 4) {                                             // sheds and works
    s.mat = pick([[MAT.sheet, 4], [MAT.concrete, 3], [MAT.plaster, 3]], r); s.frame = of(DARK, r); s.w = 2.4 + 1.6 * r(); s.h = 1.0 + 0.6 * r(); s.pitch = s.w + (r() < 0.5 ? 0.12 : 2.0); s.casements = 3; s.maxFh = 6; s.minFh = 3.2; s.sill = 2.2; s.base = 0; s.plinthH = 0.4; s.curtains = 0; s.blinds = 0; s.blank = 0.1; s.sideBlank = 0.2; s.small = 0; s.gate = 0.35; s.depth = 0.08; s.lit = 0.06; s.cool = 0.8; s.weather = 0.8 + 0.2 * r(); s.door = vary(wall, r, 0.5);
  } else if (c === 5) {                                             // church
    on(F.church | F.round | F.surround | F.quoins); s.trimW = 0.22; s.depth = 0.35; s.frame = of(DARK, r); s.w = 1.3 + 0.7 * r(); s.pitch = 4.2 + r(); s.base = 0.6; s.plinthH = 0.9; s.curtains = 0; s.blinds = 0; s.lit = 0; s.blank = s.sideBlank = s.small = 0; s.casements = 2; s.bars = 3; s.weather = 0.8;
  } else if (c === 6) {                                             // brick factory of about 1900
    s.mat = MAT.brick; on(F.segment | F.courses | F.cornice | F.surround); s.trimW = 0.14; s.trim = r() < 0.5 ? hex(0xc9b48c) : mix(wall, [90, 50, 40], 0.4); s.frame = r() < 0.5 ? of(DARK, r) : hex(0x4c5b50); s.w = 1.7 + 0.8 * r(); s.h = 2.2 + 0.5 * r(); s.sill = 0.95; s.pitch = s.w + 1.1 + 0.4 * r(); s.casements = 3; s.bars = 3; s.maxFh = 4.6; s.minFh = 3.3; s.curtains = 0; s.blinds = 0.03; s.depth = 0.26; s.small = 0; s.blank = 0; s.sideBlank = 0.05; s.lit = 0.12; s.weather = 0.9; s.plinth = hex(0x7f7a70);
  } else if (c === 7) {                                             // boat house, timber shed
    s.mat = r() < 0.8 ? MAT.boards : MAT.shingle; s.frame = r() < 0.6 ? of(WHITE, r) : of(WOOD, r); s.w = 0.8 + 0.2 * r(); s.h = 0.95; s.sill = 1.05; s.pitch = 2.3; s.bars = 1; s.maxFh = 4.4; s.minFh = 2.3; s.base = 0.1; s.plinthH = 0.25; s.gate = 1; s.blinds = 0; s.depth = 0.07; s.lit = 0.05; s.weather = 1; s.door = vary(wall, r, 0.5); shutters(0.4); s.blank = 0.2; s.sideBlank = 0.3; surround(0.09, 0.6); s.trim = s.frame;
  } else if (c === 8) {                                             // villa
    s.w = 1.05 + 0.2 * r(); s.h = 1.75 + 0.35 * r(); s.sill = 0.7; s.pitch = 2.5 + 0.7 * r(); s.gap = 0.8; s.depth = 0.2; s.maxFh = 3.9; s.minFh = 2.7; surround(0.14 + 0.05 * r()); shutters(0.62); if (r() < 0.55) on(F.quoins); on(r() < 0.3 ? F.courses : F.course1); on(F.cornice); s.bars = pick([[0, 1], [1, 2], [2, 3]], r); s.hood = r() < 0.4; s.rustic = r() < 0.25; if (r() < 0.25) on(F.flowers); s.plinthH = 0.8 + 0.4 * r(); s.base = 0.7; s.plinth = mix(s.trim, [105, 103, 97], 0.4); s.small = 0.03; s.blank = 0; s.sideBlank = 0.15;
    s.balcony = { rail: pick([[RAIL.iron, 3], [RAIL.panel, 2]], r), depth: 1.3 + 0.7 * r(), cols: pick([[1, 2], [3, 3]], r), floors: 'first', p: 0.85, stone: true };
  } else if (c === 9) {                                             // garage, annexe
    s.w = 0.8; s.h = 0.8; s.sill = 1.2; s.pitch = 2.7; s.blank = 0.55; s.sideBlank = 0.8; s.gate = 0.55; s.lit = 0.03; s.base = 0.05; s.plinthH = 0.15; s.small = 0; s.curtains = 0; if (r() < 0.25) s.mat = MAT.boards; s.casements = 1;
  } else if (c === 10) {                                            // castle
    s.mat = MAT.rubble; on(F.surround | F.quoins); s.trimW = 0.18; s.w = 0.8 + 0.2 * r(); s.h = 1.25 + 0.3 * r(); s.sill = 0.95; s.pitch = 3.4 + r(); s.depth = 0.5; s.maxFh = 4.6; s.bars = 2; s.blank = 0.18; s.sideBlank = 0.35; s.small = 0.25; s.weather = 1; s.lit = 0.08; s.blinds = 0; s.plinthH = 0; if (r() < 0.5) { on(F.shutters); s.shutter = hex(0x8f2a26); }
  } else {                                                          // station, hall
    on(F.round | F.surround | F.course1 | F.cornice); s.trimW = 0.2; s.w = 1.6 + 0.5 * r(); s.h = 2.5; s.sill = 0.6; s.pitch = s.w + 1.2; s.maxFh = 5.5; s.minFh = 3.2; s.casements = 2; s.bars = 2; s.curtains = 0; s.depth = 0.28; s.lit = 0.4; s.blank = s.sideBlank = s.small = 0; s.blinds = 0.05; s.plinthH = 0.8;
  }
  if (b.mat) { s.mat = b.mat - 1; if (s.mat === MAT.ashlar || s.mat === MAT.brick || s.mat === MAT.rubble) { s.weather = Math.max(s.weather, 0.7); s.flags &= ~F.shutters; } }      // known from the table of landmarks
  if (b.mark & MARK.shops && !(s.flags & F.shops)) { on(F.shops); s.groundH = 3.9; }
  if (luma < 70 && s.mat === MAT.plaster) s.weather *= 0.6;
  s.rail = s.balcony ? (s.balcony.rail === RAIL.panel ? (r() < 0.6 ? vary(mix(s.wall, [240, 240, 236], 0.25), r, 0.1) : of([0x8a8f8c, 0x6b4a30, 0x9aa3a0, 0xb8b2a2], r)) : s.balcony.rail === RAIL.boards ? of(WOOD, r) : s.balcony.rail === RAIL.glass ? hex(0x9fb0ac) : s.balcony.rail === RAIL.iron ? hex(0x23272a) : of([0x3a3d3e, 0x8c9191, 0x23272a, 0xd2d2cc], r)) : [128, 128, 128];
  s.pipe = hex(pick([[0x57443a, 3], [0x868a8a, 3], [0x5b5f5e, 2]], r));       // aged copper, zinc
  return s;
}

// What covers a roof: from the colour of the photo first, then the class.
// Pitched roofs on this lake are nearly all clay tiles, brown with age: slate only where the photo shows no warmth at all.
export function roofOf(b, slope, r) {
  if (b.cover) return b.cover - 1;
  const [R, G, B] = b.roof, warm = R - B, green = G - (R + B) / 2, light = (R + G + B) / 3; let type;
  if (slope < 0.12) type = green > 8 ? ROOF.green : b.cls === 4 && r() < 0.5 ? ROOF.metal : ROOF.gravel;
  else if (green > 10) type = b.cls === 5 || b.flags & 3 ? ROOF.copper : r() < 0.5 ? ROOF.copper : ROOF.green;
  else if (warm > 0.09 * light) type = b.cls === 1 || b.cls === 5 || b.cls === 8 || b.cls === 10 || slope > 0.62 ? (r() < 0.85 ? ROOF.plain : ROOF.inter) : r() < 0.35 ? ROOF.plain : ROOF.inter;
  else if (b.cls === 4 || slope < 0.25) type = ROOF.metal;
  else type = light > 165 ? ROOF.metal : ROOF.slate;
  return type;
}
export const chimneyOf = (b, r) => r() < 0.4 ? { part: PART.brick, rgb: vary([128, 74, 56], r, 0.3) } : r() < 0.6 ? { part: PART.plain, rgb: mix(b.wall, [150, 146, 138], 0.4) } : { part: PART.metal, rgb: r() < 0.5 ? [112, 80, 60] : [128, 132, 132] };
