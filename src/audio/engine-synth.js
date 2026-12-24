// The engine: gas dynamics of a 2-litre four-cylinder petrol inboard, computed sample by sample and stored as loops.
//
// What you hear from such an engine is the blowdown of each cylinder when its exhaust valve opens, shaped by the pipe
// behind it. So that is what is simulated: cylinder gas through a valve (orifice flow, choked when it should be),
// four runners into one collector, hot pipe, the elbow where cooling water is injected, the wet hose to the transom,
// and an open end. The far field of a pipe end is a monopole: sound pressure follows the time derivative of the outflow.
import { rng, gauss, G, finish, addRing, lerp, clamp } from './dsp.js';

const BORE = 0.0889, STROKE = 0.080, ROD = 0.145, COMPRESSION = 9.5; // m; 1986 cm³
const SWEPT = Math.PI / 4 * BORE * BORE * STROKE, CLEARANCE = SWEPT / (COMPRESSION - 1); // m³ per cylinder
const GAMMA = 1.33;             // burnt gas
const ATM = 101325;             // Pa
const FIRING_AT = [0, 540, 180, 360]; // crank degrees at which cylinders 1,2,3,4 fire: order 1-3-4-2
const EVO = 132, EVC = 372;     // exhaust valve opens / closes, degrees after firing TDC
const IVO = 348, IVC = 590;     // intake valve
const VALVE_AREA = 0.65 * Math.PI * 0.035 * 0.0095; // effective curtain area at full lift, m²
const RUNNER = [0.31, 0.19, 0.23, 0.35], RUNNER_S = 1.02e-3; // m, m²: a cast log manifold, so unequal lengths
const HOT = { len: 0.42, s: 1.6e-3, c: 575, rho: 0.41 };     // manifold outlet to the riser
const WET = { len: 1.35, s: 2.9e-3, c: 385, rho: 0.95 };     // after water injection: cooler, denser, lossy
const CYL_C = 740;              // speed of sound in the burnt charge, m/s

const TABLE = 4096;
const tables = (() => { // cylinder volume, its slope, valve openings over 720°
  const v = new Float32Array(TABLE + 1), dv = new Float32Array(TABLE + 1), ex = new Float32Array(TABLE + 1), inl = new Float32Array(TABLE + 1), l = STROKE / 2 / ROD;
  const vol = a => CLEARANCE + SWEPT / 2 * (1 + 1 / l - Math.cos(a) - Math.sqrt(1 / (l * l) - Math.sin(a) ** 2));
  for (let i = 0; i <= TABLE; i++) {
    const deg = i / TABLE * 720, a = deg * Math.PI / 180;
    v[i] = vol(a); dv[i] = (vol(a + 1e-4) - vol(a - 1e-4)) / 2e-4; // m³ per radian
    if (deg > EVO && deg < EVC) ex[i] = VALVE_AREA * Math.min(1, 1.7 * Math.sin(Math.PI * (deg - EVO) / (EVC - EVO)) ** 2);
    if (deg > IVO && deg < IVC) inl[i] = Math.min(1, 1.4 * Math.sin(Math.PI * (deg - IVO) / (IVC - IVO)) ** 2);
  }
  return { v, dv, ex, inl };
})();

// Resonances of the iron block and covers (combustion knock) and of the rocker gear (tappet clatter): Hz, Q, weight.
const BLOCK = [[285, 3, 0.55], [520, 5, 0.8], [860, 7, 1], [1240, 9, 0.9], [1730, 11, 0.7], [2210, 12, 0.5]];
const ROCKERS = [[2350, 16, 1], [3600, 20, 0.8], [5200, 22, 0.45]];

/**
 * One steady loop at `rpm`, a whole number of engine cycles long, throttle shut (load 0) or wide open (load 1).
 * Call step() until it returns true; then `exhaust` and `body` hold the loop.
 */
export class EngineLoop {
  constructor({ rpm, load, seconds, fs = 48000, seed = 1 }) {
    const r = rng(seed * 7919 + rpm * 3 + load * 101), cycles = Math.max(8, Math.round(seconds * rpm / 120));
    this.fs = fs; this.load = load; this.cycles = cycles; this.frames = Math.round(cycles * 120 / rpm * fs); this.rpm = cycles * 120 * fs / this.frames;
    this.exhaust = new Float32Array(this.frames); this.body = new Float32Array(this.frames); this.radPerSample = 2 * Math.PI * this.rpm / 60 / fs;

    // Idle is never even: each cycle is a little early or late. Mean-reverting, so all loops stay in step with each other.
    const L = this.frames / cycles, wander = lerp(0.011, 0.0015, clamp((rpm - 700) / 1500, 0, 1)); let w = 0;
    this.start = new Float64Array(cycles + 1); for (let k = 0; k < cycles; k++) { w = 0.55 * w + wander * 0.83 * gauss(r); this.start[k] = (k + w * (k ? 1 : 0)) * L; } this.start[cycles] = this.frames;

    // Cylinder pressure when the exhaust valve opens. Manifold vacuum rules with the throttle shut.
    const vacuum = 0.255 + 0.15 * Math.exp(-(rpm - 700) / 900), breathing = 0.86 + 0.12 * Math.sin(Math.PI * clamp((rpm - 800) / 5200, 0, 1));
    const overrun = (1 - load) * clamp((rpm - 1500) / 900, 0, 1);
    const nominal = ATM * (load ? 4.25 * breathing : vacuum * lerp(3.45, 2.9, overrun)), spread = load ? 0.035 : lerp(0.11, 0.2, overrun);
    this.pOpen = [0, 1, 2, 3].map(() => {
      const even = 1 + (load ? 0.03 : 0.07) * gauss(r); // carburettors never feed four cylinders alike
      return Float32Array.from({ length: cycles }, () => {
        let p = nominal * even * (1 + spread * clamp(gauss(r), -2.2, 2.2));
        // On the overrun the mixture is too thin and too diluted: some charges fail, the next one burns late into the pipe.
        if (overrun && r() < 0.16 * overrun) p = r() < 0.5 ? ATM * vacuum * 1.05 : nominal * (2 + 1.6 * r());
        return p;
      });
    });
    this.knock = this.pOpen.map(a => Float32Array.from(a, p => (load ? 0.55 + 0.45 * rpm / 5000 : 0.24 + 0.02 * rpm / 5000) * Math.min(1.5, p / nominal) * (1 + 0.18 * gauss(r))));

    const n = len => Math.max(2, Math.round(len * fs));
    this.dRun = RUNNER.map(l => n(l / HOT.c)); this.dHot = n(HOT.len / HOT.c); this.dWet = n(WET.len / WET.c);
    // The way from valve to outlet takes a fixed time, not a fixed crank angle. Leaving it out of the loops keeps the notes of two
    // neighbours in phase while they are blended; otherwise they would partly cancel half way between two speeds.
    this.travel = n(RUNNER.reduce((a, l) => a + l, 0) / 4 / HOT.c) + this.dHot + this.dWet;
    this.run = RUNNER.map(() => [new Float32Array(256), new Float32Array(256)]);
    this.hot = [new Float32Array(256), new Float32Array(256)]; this.wet = [new Float32Array(1024), new Float32Array(1024)];
    this.air = new Float32Array(256); this.dAir = n(2 * 0.42 / 343);
    this.noise = finish(G.whiteNoise(this.frames, seed + rpm));
    const res = ([f, q, g]) => { const R = Math.exp(-Math.PI * f / (q * fs)); return [2 * R * Math.cos(2 * Math.PI * f / fs), -R * R, g * (1 - R)]; };
    this.modes = Float64Array.from([...BLOCK, ...ROCKERS].flatMap(res)); this.modeState = new Float64Array(2 * (BLOCK.length + ROCKERS.length));
    this.s = { pc: new Float64Array(4), lp: new Float64Array(12), hit: new Float64Array(4), seen: new Int32Array(4).fill(-1) };
    // play in for 0.12 s: longer than anything the pipes remember, so the loop closes on itself
    this.pre = Math.min(this.frames, Math.round(0.12 * fs + 2 * L)); this.n = -this.pre;
    this.tick = [0, 1, 2, 3].map(() => [0.7 + 0.6 * r(), 0.7 + 0.6 * r()]); // valve clearances differ, so do the taps
  }

  step(count = 3000) {
    const { frames, start, cycles, travel, pOpen, knock, dRun, dHot, dWet, run, hot, wet, air, dAir, noise, modes, modeState: ms, load, tick } = this, { pc, lp, hit, seen } = this.s;
    const { v: V, dv: DV, ex: EX, inl: IN } = tables, rps = this.radPerSample * this.fs, dt = 1 / this.fs, out = this.exhaust, body = this.body;
    const zRun = HOT.rho * HOT.c / RUNNER_S, zHot = HOT.rho * HOT.c / HOT.s, zWet = WET.rho * WET.c / WET.s;
    const yRun = 1 / zRun, yHot = 1 / zHot, ySum = 4 * yRun + yHot, kElbow = (zWet - zHot) / (zWet + zHot), steep = 1.17 / (1.36 * ATM);
    const speedNorm = this.rpm / 5000, tapGain = 0.16 + 0.24 * Math.pow(speedNorm, 1.3), airGain = load ? 1 : 0.10, nBlock = BLOCK.length, nModes = nBlock + ROCKERS.length;
    let cyc = this.cyc ?? 0, n = this.n; const end = Math.min(frames, n + count);
    for (; n < end; n++) {
      const m = n < 0 ? n + frames : n; // the lead-in is the end of the loop itself
      if (m < start[cyc] || m >= start[cyc + 1]) { cyc = 0; while (cyc < cycles - 1 && m >= start[cyc + 1]) cyc++; }
      const deg0 = 720 * (m - start[cyc]) / (start[cyc + 1] - start[cyc]), w = n & 255, ww = n & 1023;
      let junction = 0, suction = 0, blow = 0, tap = 0, slap = 0;
      const back = [0, 0, 0, 0];
      for (let i = 0; i < 4; i++) {
        let a = deg0 - FIRING_AT[i], c = cyc; if (a < 0) { a += 720; c = c ? c - 1 : cycles - 1; }
        const x = a * (TABLE / 720), j = x | 0, f = x - j, line = run[i], pBack = line[1][(n - dRun[i]) & 255] * 0.96;
        let flow = 0; // m³/s into the runner, at pipe temperature
        const area = EX[j] + (EX[j + 1] - EX[j]) * f;
        if (area > 0) {
          if (seen[i] !== c) { seen[i] = c; pc[i] = pOpen[i][c]; }
          const p = pc[i], rhoC = GAMMA * p / (CYL_C * CYL_C), dp = p - ATM - 2 * pBack, mag = Math.abs(dp), y = 1 - 0.65 * Math.min(0.5, mag / Math.max(p, ATM));
          // Orifice in series with the pipe's impedance: solving the quadratic keeps it stable at any opening.
          const g = area * y / HOT.rho, k2 = 2 * rhoC * g * g, q = k2 * zRun, choke = area * 0.585 * GAMMA * Math.max(p, ATM) / CYL_C / HOT.rho;
          flow = Math.min(choke, (Math.sqrt(q * q + 4 * k2 * mag) - q) / 2); if (dp < 0) flow = -flow;
          const vol = V[j], dvdt = (DV[j] + (DV[j + 1] - DV[j]) * f) * rps;
          pc[i] = Math.max(0.1 * ATM, p - GAMMA * p * (dvdt + flow * HOT.rho / rhoC) / vol * dt);
        }
        line[0][w] = pBack + zRun * flow;
        back[i] = line[0][(n - dRun[i]) & 255]; junction += back[i] * yRun;
        const open = IN[j]; if (open > 0) suction += open * DV[j] * rps;
        // combustion: a short pressure kick a few degrees after TDC; valve seats: two taps per cylinder and cycle
        if (a > 4 && a < 26) blow += knock[i][c] * Math.sin(Math.PI * (a - 4) / 22) ** 2;
        const was = hit[i]; hit[i] = a; if (was < 9 && a >= 9) slap += knock[i][c]; // the piston changes sides in its bore
         if (was < EVC && a >= EVC && a < EVC + 90) tap += tick[i][0]; if (was < IVC && a >= IVC) tap += tick[i][1];
      }
      // four runners meet the collector: one pressure, flows add up to zero
      const hotBack = hot[1][(n - dHot) & 255] * 0.97, pj = 2 * (junction + hotBack * yHot) / ySum;
      for (let i = 0; i < 4; i++) run[i][1][w] = pj - back[i];
      hot[0][w] = pj - hotBack;
      // elbow: impedance step where the cooling water goes in
      const a1 = hot[0][(n - dHot) & 255] * 0.97; lp[0] += 0.30 * (wet[1][(n - dWet) & 1023] - lp[0]); const b1 = lp[0] * 0.80, d = kElbow * (a1 - b1);
      hot[1][w] = b1 + d; wet[0][ww] = a1 + d;
      // Loud pulses travel faster at their crest than at their foot, so they steepen on the way: the bark at full throttle.
      const near = wet[0][(n - dWet) & 1023], late = dWet * (1 - clamp(steep * near, -0.25, 0.3)), li = late | 0, lf = late - li;
      const pf = wet[0][(n - li) & 1023] * (1 - lf) + wet[0][(n - li - 1) & 1023] * lf;
      lp[1] += 0.66 * (pf - lp[1]); const arrive = lp[1] * 0.84;
      lp[2] += 0.22 * (arrive - lp[2]); const refl = -0.90 * lp[2]; wet[1][ww] = refl; // open end: low notes are thrown back, high ones leave
      const u = (arrive - refl) / zWet, du = u - lp[3]; lp[3] = u;
      // the jet of wet gas hisses with roughly the square of its speed
      const nz = noise[m]; lp[4] += 0.42 * (nz - lp[4]); lp[5] += 0.02 * (lp[4] - lp[5]); const jet = u / WET.s;
      const y = du * this.fs * 1e-3 + (lp[4] - lp[5]) * jet * Math.abs(jet) * 1.0e-5;

      // Intake: suction pulses in a short tract with an open mouth, plus the hiss past a nearly shut throttle plate.
      const ds = suction - lp[6]; lp[6] = suction; lp[7] += 0.30 * (air[(n - dAir) & 255] - lp[7]); const tract = ds * this.fs * 1e-3 * airGain - 0.72 * lp[7]; air[w] = tract;
      lp[8] += 0.55 * (nz - lp[8]); const hiss = (nz - lp[8]) * (load ? 0.002 + 0.00012 * Math.abs(suction * 1e3) : 0.004);
      // Block and rockers: struck resonators
      let ring = 0; const db = blow - lp[9]; lp[9] = blow;
      for (let k = 0; k < nModes; k++) { const s1 = ms[2 * k], s2 = ms[2 * k + 1], o = modes[3 * k] * s1 + modes[3 * k + 1] * s2 + (k < nBlock ? db * 26 + slap * 2.2 : tap * tapGain * 9) * modes[3 * k + 2]; ms[2 * k + 1] = s1; ms[2 * k] = o; ring += o; }
      if (n >= 0) { out[n >= travel ? n - travel : n - travel + frames] = y; body[n] = tract * 0.35 + hiss + ring * 0.24; }
    }
    this.n = n; this.cyc = cyc;
    return n >= frames;
  }

  /** Brings 'exhaust' or 'body' to an rms of 1 and returns the level it had, so the mixer can decide how much of the difference to keep. */
  *finish(key) { const d = yield* G.removeMean(yield* G.biquad(this[key], 'hp', 18, 0.6, this.fs)), l = Math.max(yield* G.rms(d), 1e-9); yield* G.scale(d, 1 / l); return l; }
}

/**
 * The same exhaust with its outlet under water: every blowdown pushes out a slug of gas that breaks into bubbles.
 * A bubble of radius R rings at about 3.26/R Hz (Minnaert) and rises in pitch as it nears the surface.
 */
export function* gurgleLoop(loop, seed = 5) {
  const { frames, fs, cycles, start, rpm } = loop, d = new Float32Array(frames), r = rng(seed + rpm), slug = clamp(900 / rpm, 0.25, 1.2);
  for (let c = 0; c < cycles; c++) for (let i = 0; i < 4; i++) {
    if (i === 0 && c % 3 === 0) yield;
    const at = Math.floor(start[c] + (start[c + 1] - start[c]) * ((FIRING_AT[i] + EVO + 25) % 720) / 720), force = 0.75 + 0.5 * r();
    const big = 0.017 + 0.018 * r(); // m
    addRing(d, at, { freq: 3.26 / big, tau: 0.012 + 0.009 * r(), amp: force * slug, fs, rise: 1.5 + 3 * r(), attack: 0.006, phase: 0, wrap: true });
    const crumbs = 2 + Math.floor(5 * r() * slug + 2 * r());
    for (let k = 0; k < crumbs; k++) { const R = 0.0018 * (8 ** r()), f = 3.26 / R; addRing(d, (at + Math.floor(fs * (0.004 + 0.045 * r()))) % frames, { freq: f, tau: 9 / (Math.PI * f), amp: 0.75 * force * Math.sqrt(R / 0.0147) * (0.3 + r()), fs, rise: 3 + 8 * r(), attack: 0.0012, phase: 0, wrap: true }); }
  }
  yield* G.removeMean(yield* G.biquad(d, 'hp', 30, 0.7, fs));
  return yield* G.scale(d, 0.12 / (yield* G.rms(d)));
}
