// Water, wind and one-off sounds, computed once into buffers. The mixer then colours and blends them by speed.
//
// Splashing water makes two kinds of sound: the short click of a drop or sheet hitting the surface, and the ringing of the
// air bubble it traps (Minnaert, 1933: f = 3.26 / R). Hiss is thousands of small drops per second; trickling is a few dozen
// audible bubbles; a slam is the hull itself ringing. Each texture below is built from those events, not from filtered noise alone.
//
// Everything here is a generator that yields every millisecond or so of work, so it can be spread over many frames.
import { rng, gauss, G, addRing, clamp } from './dsp.js';

const FS = 48000;
function* level(chs, target) { let s = 0; for (const d of chs) s += (yield* G.rms(d)) ** 2; for (const d of chs) yield* G.scale(d, target / Math.sqrt(s / chs.length)); return chs; }
function* crest(chs, target) { let p = 0; for (const d of chs) p = Math.max(p, yield* G.peak(d)); for (const d of chs) yield* G.scale(d, target / p); return chs; }
/** Lets each side leak into the other: single events should sit beside you, not inside one ear. */
const narrow = ([a, b], k) => { for (let i = 0; i < a.length; i++) { const x = a[i], y = b[i]; a[i] = x + k * y; b[i] = y + k * x; } return [a, b]; };
const secs = s => Math.round(s * FS);

/** Two independent pink noises: the raw material for rush, wash, wind and the distant sea. */
export function* pink(s) { const a = yield* G.pinkNoise(secs(s), 11), b = yield* G.pinkNoise(secs(s), 12); return yield* level([a, b], 0.12); }

/** Falling spray: a dense rain of drops, each a click with a tiny high ring, over the fine hiss of those too small to tell apart. */
export function* spray(s) {
  const out = [];
  for (const seed of [21, 22]) {
    const n = secs(s), r = rng(seed), bed = yield* G.biquad(yield* G.whiteNoise(n, seed), 'hp', 2200, 0.6, FS), d = new Float32Array(n), lumps = new Float32Array(33);
    yield* G.biquad(bed, 'lp', 8500, 0.6, FS);
    for (let i = 0; i < 32; i++) lumps[i] = Math.exp(0.32 * gauss(r)); lumps[32] = lumps[0]; // sheets fall in gusts
    for (let i = 0; i < n; i++) { if (i % 24000 === 0) yield; const x = i / n * 32, k = x | 0; d[i] = bed[i] * 0.16 * (lumps[k] + (lumps[k + 1] - lumps[k]) * (x - k)); }
    for (let k = 0, m = Math.round(1500 * s); k < m; k++) {
      const f = clamp(3600 * Math.exp(0.62 * gauss(r)), 900, 13000);
      addRing(d, Math.floor(r() * n), { freq: f, tau: (1.2 + 2.6 * r()) / f, amp: 0.13 * Math.exp(0.8 * Math.min(2.2, gauss(r))) * (3000 / f) ** 0.4, fs: FS, phase: 6.28 * r(), attack: 0.00015, wrap: true });
      if (k % 400 === 0) yield;
    }
    out.push(yield* G.removeMean(d));
  }
  return yield* level(out, 0.1);
}

/** Water running along the hull at rest and foam settling: single bubbles you can hear one by one. */
export function* trickle(s) {
  const out = [];
  for (const seed of [31, 32]) {
    const n = secs(s), r = rng(seed), d = new Float32Array(n); let t = 0, k = 0;
    while (t < s) { // bubbles come in little rushes, so the rate itself wanders
      if (++k % 30 === 0) yield;
      const busy = 0.5 + 0.5 * Math.sin(2 * Math.PI * (t / s * 5 + seed)) * Math.sin(2 * Math.PI * t / s * 3 + 1); t += -Math.log(1 - r()) / (25 + 130 * busy);
      const f = 420 * (8 ** (0.15 + 0.85 * r())), a = Math.exp(0.65 * Math.min(1.5, gauss(r))) * (700 / f) ** 0.45;
      addRing(d, Math.floor(t * FS) % n, { freq: f, tau: (5 + 9 * r()) / (Math.PI * f) * 1.6, amp: 0.07 * a, fs: FS, rise: 1.5 + 9 * r() * r(), attack: 0.0012, wrap: true });
    }
    const bed = yield* G.biquad(yield* G.pinkNoise(n, seed + 70), 'bp', 1300, 0.6, FS); for (let i = 0; i < n; i++) d[i] += bed[i] * 0.035;
    yield;
    const l = 4 * (yield* G.rms(d)); for (let i = 0; i < n; i++) { if (i % 12000 === 0) yield; d[i] = l * Math.tanh(d[i] / l); } // no single bubble pops out of the texture
    out.push(yield* G.removeMean(d)); yield;
  }
  return yield* level(narrow(out, 0.42), 0.07);
}

// Bottom panels and frames of a five-metre glass-fibre hull, loaded by the water on one side: Hz, decay s, weight.
const HULL_MODES = [[64, 0.085, 1], [91, 0.075, 0.95], [124, 0.06, 0.8], [168, 0.048, 0.6], [236, 0.034, 0.42], [335, 0.024, 0.3], [520, 0.015, 0.2], [790, 0.010, 0.13]];
function strikeHull(d, at, amp, r, { size = 1, wrap = false, bright = 1 } = {}) {
  HULL_MODES.forEach(([f, tau, g], k) => addRing(d, at, { freq: f * (0.93 + 0.14 * r()) / size ** 0.25, tau: tau * size ** 0.4, amp: amp * g * (0.7 + 0.6 * r()) * (k > 3 ? bright : 1), fs: FS, rise: -0.5, attack: 0.0035 * size, phase: 0, wrap }));
}

/** Small chop against a planing hull: the quick, uneven patter you feel through the seat. Made for 10 m/s. */
export function* patter(s) {
  const n = secs(s), r = rng(41), d = new Float32Array(n), hiss = yield* G.whiteNoise(n, 42); let t = 0.05, k = 0;
  while (t < s - 0.02) {
    if (++k % 3 === 0) yield;
    const a = 0.5 * Math.exp(0.55 * gauss(r)), at = Math.floor(t * FS); strikeHull(d, at, a * 0.3, r, { size: 0.75, wrap: true });
    const len = secs(0.018 + 0.02 * r()); for (let i = 0; i < len; i++) { const x = i / len; d[(at + i) % n] += hiss[(at + i) % n] * a * 0.16 * Math.sin(Math.PI * Math.sqrt(x)) * (1 - x); }
    t += 0.045 + 0.075 * Math.min(2.2, -Math.log(1 - r())) + 0.03 * r();
  }
  yield* G.biquad(d, 'lp', 1700, 0.6, FS); return yield* level([yield* G.removeMean(d)], 0.1);
}

/** A propeller drawing air: each blade tears a cavity open once per turn. 24 turns of a three-blade propeller at 1500 rpm. */
export const PROP_LOOP_RPM = 1500;
export function* propeller() {
  const turns = 24, n = secs(turns * 60 / PROP_LOOP_RPM), r = rng(51), d = yield* G.biquad(yield* G.pinkNoise(n, 52), 'bp', 420, 0.45, FS), sharp = yield* G.biquad(yield* G.whiteNoise(n, 53), 'bp', 1900, 0.5, FS);
  const hit = Array.from({ length: turns * 3 }, (_, k) => [0.8, 1, 1.2][k % 3] * (0.7 + 0.6 * r()));
  for (let i = 0; i < n; i++) { if (i % 12000 === 0) yield; const x = i / n * turns * 3, k = x | 0, f = x - k, e = hit[k] * Math.min(1, f * 7) * Math.exp(-3.2 * f); d[i] = d[i] * (0.35 + 1.5 * e) + sharp[i] * 0.12 * e; }
  return yield* level([yield* G.removeMean(d)], 0.12);
}

/** Hull coming down on a wave: the boat rings, loose fittings rattle a moment later. */
export function* thump(seed, size) {
  const n = secs(0.75), r = rng(seed), d = new Float32Array(n), nz = yield* G.biquad(yield* G.whiteNoise(n, seed), 'bp', 420, 0.5, FS, { circular: false });
  strikeHull(d, 0, 0.4, r, { size, bright: 1.3 }); strikeHull(d, secs(0.022 + 0.02 * r()), 0.2, r, { size: size * 0.8 }); // keel first, then the bottom panels
  yield;
  for (let i = 0; i < n; i++) d[i] += nz[i] * 0.9 * Math.min(1, i / 140) * Math.exp(-i / secs(0.03 * size));
  for (let k = 0; k < 9; k++) addRing(d, secs(0.02 + 0.22 * r() ** 1.4), { freq: 900 * (4 ** r()), tau: 0.004 + 0.008 * r(), amp: 0.02 * (0.4 + r()), fs: FS, attack: 0.0004 });
  fadeEnd(d, 0.12); return yield* crest([yield* G.biquad(d, 'hp', 32, 0.7, FS, { circular: false })], 0.85);
}

/** The water thrown aside by that: a burst that starts broad and heavy and ends as falling drops. */
export function* splash(seed, length) {
  const out = [];
  for (const ch of [0, 1]) {
    const n = secs(length), r = rng(seed + ch * 9), hi = yield* G.biquad(yield* G.whiteNoise(n, seed + ch * 31), 'bp', 2600, 0.35, FS, { circular: false }), lo = yield* G.biquad(yield* G.pinkNoise(n, seed + ch * 17), 'bp', 520, 0.5, FS, { circular: false }), d = new Float32Array(n);
    for (let i = 0; i < n; i++) { if (i % 6000 === 0) yield; const t = i / FS, up = Math.min(1, t / 0.022) ** 1.5; d[i] = up * (lo[i] * 1.5 * Math.exp(-t / (0.09 * length)) + hi[i] * (0.55 * Math.exp(-t / (0.13 * length)) + 0.13 * Math.exp(-(((t / length - 0.38) / 0.2) ** 2)))); }
    for (let k = 0, m = Math.round(420 * length); k < m; k++) { // what went up comes down
      if (k % 40 === 0) yield;
      const t = length * (0.12 + 0.36 * r() + 0.38 * r()), f = 900 * (8 ** r()), g = Math.exp(-(((t / length - 0.4) / 0.24) ** 2));
      addRing(d, Math.floor(t * FS), { freq: f, tau: (2 + 5 * r()) / f, amp: 0.05 * g * Math.exp(0.8 * gauss(r)), fs: FS, phase: 6.28 * r(), attack: 0.0003, rise: 2 });
    }
    out.push(fadeEnd(d, 0.25 * length));
  }
  return yield* crest(out, 0.8);
}

/** Wavelet against the side of a drifting boat: a hollow knock under the chine, then the water runs off. */
export function* lap(seed) {
  const out = [];
  for (const ch of [0, 1]) {
    const n = secs(0.8), r = rng(seed), s = rng(seed * 13 + ch), d = new Float32Array(n), nz = yield* G.biquad(yield* G.whiteNoise(n, seed + 5 * ch), 'bp', 900 + 500 * r(), 0.5, FS, { circular: false }), soft = 0.5 + r(), late = secs(0.02 + 0.05 * r());
    for (let k = 0; k < 4; k++) addRing(d, late + secs(0.012 * k * r()), { freq: 135 * (1.62 ** k) * (0.85 + 0.35 * r()), tau: 0.045 / (1 + 0.45 * k), amp: 0.36 / (1 + 0.55 * k) * soft, fs: FS, rise: 0.8 + r(), attack: 0.006 });
    yield* G.biquad(nz, 'lp', 3800, 0.6, FS, { circular: false });
    for (let i = 0; i < n; i++) { if (i % 9600 === 0) yield; const t = i / FS; d[i] += nz[i] * 0.4 * Math.min(1, t / 0.035) * (Math.exp(-t / 0.07) + 0.18 * Math.exp(-t / 0.22)); }
    for (let k = 0, m = 5 + Math.floor(10 * r()); k < m; k++) { const f = 480 * (5 ** s()); addRing(d, secs(0.05 + 0.5 * s() ** 1.3), { freq: f, tau: 11 / (Math.PI * f), amp: 0.09 * (0.3 + s()) * (700 / f) ** 0.4, fs: FS, rise: 2 + 9 * s(), attack: 0.002 }); }
    out.push(fadeEnd(d, 0.2)); yield;
  }
  return yield* crest(out, 0.7);
}

/** A whitecap breaking some way off: swells, spills, fizzes out, and loses its high notes first. */
export function* whitecap(seed, length) {
  const out = [];
  for (const ch of [0, 1]) {
    const n = secs(length), a = yield* G.biquad(yield* G.pinkNoise(n, seed + ch * 3), 'bp', 700, 0.35, FS, { circular: false }), b = yield* G.biquad(yield* G.whiteNoise(n, seed + ch * 7), 'bp', 2400, 0.4, FS, { circular: false }), r = rng(seed), d = new Float32Array(n), t0 = 0.16 * length, w1 = 5 + 4 * r(); yield;
    for (let i = 0; i < n; i++) { if (i % 6000 === 0) yield; const t = i / FS, up = Math.sin(Math.PI / 2 * Math.min(1, t / t0)) ** 2, x = Math.max(0, t - t0), flutter = 1 + 0.16 * Math.sin(w1 * t) * Math.sin(2.3 * w1 * t + 1); d[i] = up * flutter * (a[i] * 1.2 * Math.exp(-x / (0.30 * length)) + b[i] * 0.42 * Math.exp(-x / (0.17 * length))); }
    out.push(fadeEnd(d, 0.3 * length)); yield;
  }
  return yield* crest(out, 0.6);
}

/** Dog clutch of the drive taking up its slack: two knocks a few hundredths apart, and the leg rings. */
export function* clunk(seed) {
  const n = secs(0.45), r = rng(seed), d = new Float32Array(n);
  const strike = (at, g) => [[78, 0.05, 1], [118, 0.06, 0.9], [205, 0.045, 0.75], [385, 0.03, 0.5], [640, 0.022, 0.32], [1130, 0.016, 0.2], [1870, 0.011, 0.12], [2950, 0.007, 0.06]].forEach(([f, tau, a]) => addRing(d, at, { freq: f * (0.97 + 0.06 * r()), tau, amp: g * a, fs: FS, attack: 0.0014 }));
  strike(0, 0.45); yield; strike(secs(0.028 + 0.012 * r()), 0.8); yield; strike(secs(0.085 + 0.02 * r()), 0.18);
  return yield* crest([fadeEnd(d, 0.1)], 0.8);
}

/** Engine rocking back on its mounts as it stops. */
export function* shudder() {
  const n = secs(0.8), r = rng(77), d = new Float32Array(n);
  for (let k = 0; k < 4; k++) { yield; const at = secs(0.115 * k * (1 + 0.12 * k)), g = 0.6 * 0.55 ** k; for (const [f, tau, a] of [[46, 0.06, 1], [83, 0.045, 0.8], [140, 0.03, 0.5], [310, 0.018, 0.22], [920, 0.008, 0.07]]) addRing(d, at, { freq: f * (0.95 + 0.1 * r()), tau, amp: g * a, fs: FS, attack: 0.007 }); }
  return yield* crest([fadeEnd(d, 0.2)], 0.7);
}

/**
 * Starter: solenoid, then the pinion turning the ring gear against four compressions per two turns, then the freed pinion
 * whirring down. The middle part loops (STARTER.loop) until the engine has caught.
 */
export const STARTER = { loop: [0.30, 0.60], length: 1.15 };
export function* starter() {
  const n = secs(STARTER.length), d = new Float32Array(n), r = rng(61), beat = 0.15, nz = yield* G.biquad(yield* G.whiteNoise(n, 62), 'bp', 1900, 0.8, FS, { circular: false }); let ph = 0;
  const [l0, l1] = STARTER.loop, i0 = secs(l0), i1 = secs(l1), phase = new Float64Array(n), force = new Float32Array(n), teeth = 128; // gear teeth passing in one loop: whole number, so the loop closes
  for (let i = 0; i < n; i++) {
    if (i % 6000 === 0) yield;
    const t = i / FS, cranking = t < l1 ? 1 : 0, squeeze = 0.5 - 0.5 * Math.cos(2 * Math.PI * (t - l0) / beat), spin = Math.min(1, 0.35 + t / 0.12);
    const f = cranking ? teeth / (l1 - l0) * (1 + 0.16 * (0.5 - squeeze)) * (t < l0 ? spin : 1) : teeth / (l1 - l0) * (1.55 * Math.exp(-(t - l1) / 0.4));
    ph += f / FS; phase[i] = ph; force[i] = cranking ? 0.32 + 0.68 * squeeze : 0.35 * Math.exp(-(t - l1) / 0.14);
  }
  for (let i = 0; i < n; i++) {
    if (i % 1500 === 0) yield;
    const p = 2 * Math.PI * phase[i], g = force[i], t = i / FS; let y = 0;
    for (let k = 1; k <= 7; k++) y += Math.sin(k * p + k * k) * [0, 0.5, 0.42, 0.3, 0.2, 0.14, 0.09, 0.06][k];
    d[i] = (y * 0.3 * g + Math.sin(p * 0.281) * 0.07 * g) * Math.min(1, t / 0.03);
    d[i] += nz[i < i1 ? i0 + ((i - i0) % (i1 - i0) + (i1 - i0)) % (i1 - i0) : i] * 0.22 * g * Math.min(1, t / 0.04);
  }
  for (let b = 0; b * beat < l1 - 0.01; b++) { const at = secs(b * beat + beat * 0.55), hit = rng(7); for (const [f, tau, a] of [[58, 0.028, 0.5], [112, 0.022, 0.42], [240, 0.012, 0.16]]) addRing(d, at, { freq: f, tau, amp: a * 0.55 * (0.97 + 0.06 * hit()), fs: FS, attack: 0.012 }); }
  for (const [f, tau, a] of [[160, 0.02, 0.5], [900, 0.008, 0.35], [2300, 0.005, 0.25], [3900, 0.003, 0.12]]) addRing(d, 0, { freq: f * (0.98 + 0.04 * r()), tau, amp: a * 0.6, fs: FS, attack: 0.0008 });
  return yield* crest([fadeEnd(d, 0.15)], 0.7);
}

function fadeEnd(d, seconds) { const n = d.length, m = Math.min(n, secs(seconds)); for (let i = 0; i < m; i++) d[n - 1 - i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / m); return d; }

export const WATER_FS = FS;
