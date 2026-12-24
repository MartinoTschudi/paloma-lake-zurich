// What has to be computed before the boat can be heard, in the order in which it is needed. Every entry makes its sound as a
// generator that yields after each millisecond or so of work: the worker runs it straight through, the page in slices.
import { clamp } from './dsp.js';
import { EngineLoop, gurgleLoop } from './engine-synth.js';
import * as W from './water-synth.js';

export const LOOP_FS = 48000;
const GRID = { // rpm at which the engine is computed; between them two neighbours are blended
  low: [640, 860, 1450, 2350, 3600, 5300],
  medium: [640, 860, 1220, 1800, 2600, 3700, 5300],
  high: [640, 860, 1140, 1500, 2000, 2630, 3400, 4300, 5300],
}; // idle (about 740) lies between two loops of different length, so together they do not repeat for a long time
const seconds = rpm => rpm < 1000 ? 4.6 : rpm < 1800 ? 3 : 2.2; // the slower it turns, the easier the ear learns a loop by heart
const FIRST = { low: [640, 1450, 3600, 5300], medium: [640, 1220, 2600, 5300], high: [640, 1500, 3400, 5300] }; // enough for an engine; the rest makes it finer
const GURGLE_MAX_RPM = 2700;   // above this the outlet has long come clear of the water
const EXHAUST_REF = 0.148, BODY_REF = 0.417; // rms the simulation gives at 5200 rpm, wide open
const RANGE = 0.42;            // the real level span of the engine (over 30 dB) is squeezed to what speakers can carry
export const qualityOf = q => GRID[q] ? q : 'high';

let chunk = 600; // samples of gas dynamics per step: about 2 ms on any machine. The first steps, before the browser has compiled the code, are many times slower

/** One engine speed: exhaust with the throttle shut and open, block and intake the same, and the outlet gurgling under water. */
function* engine(rpm) {
  const parts = [];
  for (const load of [0, 1]) {
    const p = new EngineLoop({ rpm, load, seconds: seconds(rpm), fs: LOOP_FS, seed: 72 }); parts.push(p); yield;
    for (;;) { const t = performance.now(), done = p.step(chunk); chunk = Math.round(clamp(chunk * clamp(2 / (performance.now() - t + 0.05), 0.5, 2), 400, 12000)); yield; if (done) break; }
  }
  // Keep part of the true level: dB relative to full throttle at top speed, squeezed; coasting is quieter still.
  const channels = [];
  for (const [load, key, ref, extra] of [[0, 'exhaust', EXHAUST_REF, 0.62], [1, 'exhaust', EXHAUST_REF, 1], [0, 'body', BODY_REF, 0.72], [1, 'body', BODY_REF, 1]]) {
    const p = parts[load], l = yield* p.finish(key), d = p[key], k = 0.12 * (l / ref) ** RANGE * extra; for (let i = 0; i < d.length; i++) d[i] *= k; channels.push(d); yield;
  }
  if (rpm <= GURGLE_MAX_RPM) channels.push(yield* gurgleLoop(parts[0]));
  return { rpm: parts[0].rpm, channels };
}

/** [{key, make}]: make() returns a generator whose value is {channels} or, for the engine, {rpm, channels}. */
export function recipes(quality) {
  const E = rpm => ({ key: 'engine' + rpm, make: () => engine(rpm) }), one = (key, make) => ({ key, make: function* () { return { channels: yield* make() }; } });
  const [idle, ...first] = FIRST[quality];
  return [
    one('starter', W.starter), one('clunk', () => W.clunk(2)), E(idle), one('pink', () => W.pink(7)), one('trickle', () => W.trickle(8)), ...first.map(E),
    one('spray', () => W.spray(5)), one('patter', () => W.patter(6)), one('propeller', W.propeller),
    one('thump1', () => W.thump(4, 1.5)), one('splash1', () => W.splash(6, 1.4)), one('thump0', () => W.thump(3, 1)), one('splash0', () => W.splash(5, 0.9)), one('shudder', W.shudder),
    ...[1, 2, 3, 4].map(k => one('lap' + (k - 1), () => W.lap(k))), ...GRID[quality].filter(r => !FIRST[quality].includes(r)).map(E), one('cap0', () => W.whitecap(8, 3.4)), one('cap1', () => W.whitecap(9, 4.6)),
  ];
}
