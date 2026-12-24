// Small signal-processing helpers shared by the sound synthesis. Plain arrays only: everything here also runs in node.

/** Seeded generator (mulberry32): the same seed always gives the same boat. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Normally distributed number, mean 0, variance 1. */
export const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

export const clamp = (x, lo, hi) => x < lo ? lo : x > hi ? hi : x;
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const SLICE = 12000; // samples between two yields: a fraction of a millisecond of work even for the slowest of these
/** Whole-buffer operations as generators, so that a long buffer never holds the page for more than a moment. */
export const G = {
  /** White noise, −1..1. Its own xorshift state, because calling a closure per sample costs too much here. */
  *whiteNoise(n, seed) {
    const out = new Float32Array(n); let s = (seed * 2654435761) | 1;
    for (let e = 0, i = 0; i < n; ) { e = Math.min(n, e + SLICE); for (; i < e; i++) { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; out[i] = s * 4.656612873e-10; } yield; }
    return out;
  },
  /**
   * RBJ biquad run over a buffer that will be looped: the end of the buffer is played in first,
   * so the filter's memory at sample 0 is what it will be when the loop comes round. That makes the seam exact.
   */
  *biquad(data, type, freq, q, fs, { gain = 0, circular = true } = {}) {
    const w = 2 * Math.PI * Math.min(freq, fs * 0.49) / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = 10 ** (gain / 40);
    let b0, b1, b2, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
    if (type === 'lp') { b1 = 1 - c; b0 = b2 = b1 / 2; }
    else if (type === 'hp') { b1 = -(1 + c); b0 = b2 = -b1 / 2; }
    else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; }
    else { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a2 = 1 - al / A; }
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
    const n = data.length; let z1 = 0, z2 = 0;
    if (circular) for (let i = Math.max(0, n - Math.ceil(fs * Math.max(0.02, 4 * q / freq))); i < n; i++) { const x = data[i], y = b0 * x + z1; z1 = b1 * x - a1 * y + z2; z2 = b2 * x - a2 * y; }
    for (let e = 0, i = 0; i < n; ) { e = Math.min(n, e + SLICE); for (; i < e; i++) { const x = data[i], y = b0 * x + z1; z1 = b1 * x - a1 * y + z2; z2 = b2 * x - a2 * y; data[i] = y; } yield; }
    return data;
  },
  /** Pink noise (−3 dB per octave, Kellet's filter), seamless as a loop. */
  *pinkNoise(n, seed) {
    const d = yield* G.whiteNoise(n, seed); let a = 0, b = 0, c = 0;
    for (let pass = 0; pass < 2; pass++) for (let i = pass ? 0 : Math.max(0, n - 6000), e = i; i < n; ) {
      e = Math.min(n, e + SLICE);
      for (; i < e; i++) { const w = d[i]; a = 0.99765 * a + w * 0.0990460; b = 0.96300 * b + w * 0.2965164; c = 0.57000 * c + w * 1.0526913; if (pass) d[i] = (a + b + c + w * 0.1848) * 0.2; }
      yield;
    }
    return yield* G.removeMean(d);
  },
  *removeMean(d) { let m = 0; for (let i = 0; i < d.length; i++) m += d[i]; m /= d.length; yield; for (let i = 0; i < d.length; i++) d[i] -= m; yield; return d; },
  *rms(d) { let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i]; yield; return Math.sqrt(s / d.length); },
  *peak(d) { let p = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > p) p = a; } yield; return p; },
  *scale(d, k) { for (let i = 0; i < d.length; i++) d[i] *= k; yield; return d; },
};
/** Runs a generator to its end and returns its value. */
export function finish(job) { for (;;) { const r = job.next(); if (r.done) return r.value; } }

/** Adds a decaying sine: one struck mode, or one ringing bubble. `rise` bends the pitch (1/s); `attack` in s avoids a click. */
export function addRing(d, start, { freq, tau, amp, fs, rise = 0, phase = 0, attack = 0.0005, wrap = false }) {
  const n = d.length, len = Math.min(Math.ceil(tau * 6.5 * fs), wrap ? n : n - start), k = Math.exp(-1 / (tau * fs)), aN = Math.max(1, attack * fs);
  // rotate a phasor instead of calling sin() per sample; the pitch bend is applied every 32 samples
  let e = amp, w = 2 * Math.PI * freq / fs, cs = Math.cos(w), sn = Math.sin(w), x = Math.cos(phase), y = Math.sin(phase);
  for (let i = 0; i < len; i++) {
    let j = start + i; if (j >= n) j -= n; if (j < 0) continue;
    d[j] += y * e * (i < aN ? i / aN : 1); e *= k;
    const t = x * cs - y * sn; y = x * sn + y * cs; x = t;
    if (rise && (i & 31) === 31) { const f = Math.min(freq * (1 + rise * i / fs), fs * 0.45); w = 2 * Math.PI * f / fs; cs = Math.cos(w); sn = Math.sin(w); }
  }
}

/** Lets the browser breathe: runs a list of step functions in short slices. A step returns true when it is finished. */
export async function runSliced(steps, { budget = 5, pause = 3, cancelled = () => false } = {}) {
  const now = () => performance.now(); let t = now(), work = 0;
  for (const step of steps) {
    for (;;) {
      if (cancelled()) return work;
      const done = step(); const e = now() - t;
      if (e > budget) { work += e; await new Promise(r => setTimeout(r, pause)); t = now(); }
      if (done) break;
    }
  }
  return work + now() - t;
}
