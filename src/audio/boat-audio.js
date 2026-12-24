// The sound of the boat, mixed live from synthesised loops (engine-synth.js, water-synth.js).
//
// Signal path:  engine loops ─┐
//               hull, spray ──┼─ boat bus (distance) ─┬─ low cut → compressor → bed ─┬─ limiter → soft ceiling → volume → pause → out
//               laps, clunks ─┘                        │                              │
//               wind at the ears, open sea ────────────┘        slams (distance) ─────┘
// The bed is everything that goes on and on. It lies well below the ceiling, so that a slam has somewhere to go, and gives way
// to it for a moment.
// Only stock Web Audio nodes are used, so a strict CSP cannot stop it, and the same graph runs in an OfflineAudioContext.
import { rng, clamp, lerp, smoothstep, runSliced } from './dsp.js';
import { recipes, qualityOf, LOOP_FS } from './recipes.js';
import { PROP_LOOP_RPM, STARTER } from './water-synth.js';

const EX_LO = 0, EX_HI = 1, BODY_LO = 2, BODY_HI = 3, GURGLE = 4, CHANNELS = 5; // channels of an engine loop
const CRANK_RPM = 215, CRANK_MIN = 0.62; // starter turns at least this long (s), however fast the physics is
const TOP_SPEED = 15;          // m/s, only used to scale the water sounds
const MAX_VOICES = { low: 4, medium: 6, high: 6 }; // one-off sounds at a time; two more only for slams, shifts and the starter
const BED = 0.53;              // level of the bed: 5.5 dB under what the ceiling would allow
const DUCK = 0.63, DUCK_HOLD = 0.15; // the bed gives way to a hard slam by 4 dB, for this long (s)
const THUMP = 1.7, SPLASH = 0.95; // a slam of full strength: the hull, and the water thrown aside
const NEAR = 1.25, FAR = 1.45; // an engine loop runs while the engine is within this ratio of the speeds at which it is heard; stops beyond the second
const WORKER_PATIENCE = 6000;  // ms without a first sound before the page does the work itself
const CEILING = 0.87;          // −1.2 dBFS: nothing leaves louder than this
const PAUSE_FADE = 0.15;       // s

const num = (v, d = 0) => Number.isFinite(v) ? v : d;

export class BoatAudio {
  /**
   * @param {object} [opts]  quality 'low'|'medium'|'high'; seed; context: an existing AudioContext or OfflineAudioContext
   */
  constructor(opts = {}) {
    this.quality = opts.quality && qualityOf(opts.quality) === opts.quality ? opts.quality : globalThis.matchMedia?.('(pointer: coarse)').matches ? 'medium' : 'high'; this.lowPower = this.quality === 'low';
    this.ctx = null; this.ownContext = !opts.context; this.givenContext = opts.context ?? null;
    this.random = rng(opts.seed ?? 1972); this.volume = 1; this.paused = false; this.dead = false; this.nodes = null; this.voices = 0;
    this.pieces = new Map(); this.engine = []; this.synthMs = 0; // computed sounds on their way into the graph; loops of the engine that are there, by rpm
    this.time = 0; this.held = new WeakMap();
    this.first = new Promise(r => this.heard = r); this.complete = new Promise(r => this.full = r);
    // what the mixer remembers from frame to frame
    this.eng = { phase: null, crank: 0, flare: 0, rpm: 0, fire: 0, starter: null };
    this.clock = { t: 0, rpm: 0, target: 0, tau: 0.035, cycles: 0 }; // follows the engine's crank angle, to start loops in step
    this.prev = { gear: 0, slam: 0, rpm: 0, helm: null, known: false }; this.hit = { max: 0, age: -1, last: -9, force: 0 };
    this.sub = 1; this.helm = 0; this.nextLap = 0.6; this.nextCap = 1.5;
  }

  /**
   * Optional, needs no user gesture: opens the sound output, builds the graph, asleep, and computes the sounds, for instance
   * behind the loading screen. Opening the output can hold the page for a tenth of a second the first time, whatever we do.
   */
  prepare() {
    if (this.preparing) return this.preparing;
    try { this.ctx = this.givenContext ?? new (globalThis.AudioContext || globalThis.webkitAudioContext)({ latencyHint: this.lowPower ? 'balanced' : 'interactive' }); if (this.ownContext) this.ctx.suspend().catch(() => {}); }
    catch (e) { console.warn('No sound:', e.message); return this.preparing = Promise.resolve(); }
    this.#build();
    const left = new Map(recipes(this.quality).map(r => [r.key, r])); let all, worker = null, timer = 0;
    const take = (key, piece) => { left.delete(key); this.pieces.set(key, piece); this.#load(); if (!left.size) { this.allComputed = true; all(); } };
    const here = async () => {
      clearTimeout(timer); worker?.terminate(); this.worker = worker = null; if (this.dead) return;
      this.synthMs += await runSliced([...left.values()].map(r => { let job; return () => { const s = (job ??= r.make()).next(); if (s.done) take(r.key, s.value); return s.done; }; }), { budget: 4, cancelled: () => this.dead });
    };
    this.preparing = new Promise(r => all = r);
    if (globalThis.Worker && !this.noWorker) try {
      this.worker = worker = new Worker(new URL('./synth-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = e => { clearTimeout(timer); if (!this.dead) take(e.data.key, e.data.piece); }; worker.onerror = e => { e.preventDefault?.(); here(); };
      timer = setTimeout(here, WORKER_PATIENCE); worker.postMessage({ quality: this.quality });
    } catch { here(); } else here();
    return this.preparing;
  }

  /**
   * Call from a click, key or touch, with or without prepare() before it. The graph runs at once; every sound joins in as soon as it
   * has been computed, the starter and an idling engine first. Resolves once the engine can be heard; `complete` once everything is there.
   */
  start() {
    if (this.starting) { if (this.ownContext && !this.paused) this.ctx?.resume?.().catch(() => {}); return this.starting; }
    this.prepare(); if (!this.ctx) return Promise.resolve(false);
    if (this.ownContext && !this.paused) this.ctx.resume().catch(() => {}); // right here: browsers only allow it inside the gesture itself
    this.nodes.pause.gain.value = this.paused ? 0 : 1; // may have changed since prepare()
    this.nodes.volume.gain.setTargetAtTime(this.volume, this.ctx.currentTime + 0.02, 0.18);
    return this.starting = this.first;
  }

  /** Moves computed sounds into the graph, a channel at a time: copying tens of megabytes at once would cost a frame. */
  async #load() {
    if (this.loading) return; this.loading = true; await new Promise(r => setTimeout(r)); // never on top of the click or message that brought them
    while (this.pieces.size && !this.dead) {
      const steps = [];
      for (const [key, { rpm, channels }] of this.pieces) {
        let b; this.pieces.delete(key);
        channels.forEach((d, i) => steps.push(() => { b ??= this.ctx.createBuffer(channels.length, d.length, LOOP_FS); b.copyToChannel ? b.copyToChannel(d, i) : b.getChannelData(i).set(d); return true; }));
        steps.push(() => { if (rpm) this.#addEngine(rpm, b); else { this.buf[key] = b; this.waiting[key]?.forEach(f => f()); delete this.waiting[key]; } return true; });
      }
      await runSliced(steps, { budget: 3, cancelled: () => this.dead });
    }
    this.loading = false; if (this.allComputed && !this.dead) this.full(true);
  }

  /** Fewer sounds at a time and no doubled layers, for a machine that has enough to do. Can change at any time; the computed sounds stay. */
  setLowPower(on) { this.lowPower = !!on; if (this.nodes) this.#layers(); }

  #layers() { // what is not connected is not computed either
    const N = this.nodes, thin = this.lowPower; if (thin === !!N.thin) return; N.thin = thin;
    for (const [from, to] of N.extra) thin ? from.disconnect(to) : from.connect(to);
  }

  // ---------------------------------------------------------------- graph

  #build() {
    const c = this.ctx, N = this.nodes = { sources: [] }; this.buf = {}; this.waiting = {};
    const gain = (v, ...to) => { const g = c.createGain(); g.gain.value = v; to.forEach(x => g.connect(x)); return g; };
    // Filter settings glide by blocks of 128 samples: smooth enough, and far cheaper than new coefficients per sample.
    const filter = (type, f, q, to, db = 0) => { const n = c.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; n.gain.value = db; for (const p of [n.frequency, n.Q, n.gain, n.detune]) try { p.automationRate = 'k-rate'; } catch { /* fixed in this browser */ } n.connect(to); return n; };
    const pan = to => { const p = c.createStereoPanner(); p.connect(to); return p; };
    // A loop starts when its sound has been computed; what it plays into fades in from nothing then.
    const loop = (key, rate, to, level, at = 0) => {
      const s = c.createBufferSource(); s.loop = true; s.playbackRate.value = rate; s.connect(to); N.sources.push(s);
      (this.waiting[key] ??= []).push(() => { const t = c.currentTime + 0.012; for (const p of [level].flat()) { this.held.delete(p); p.cancelScheduledValues(t); p.setValueAtTime(0, t); } s.buffer = this.buf[key]; s.start(t, at % s.buffer.duration); }); return s;
    };

    // master
    N.pause = gain(this.paused ? 0 : 1, c.destination); N.volume = gain(0, N.pause);
    N.shape = c.createWaveShaper(); N.shape.curve = ceilingCurve(); N.shape.connect(N.volume);
    const comp = (threshold, knee, ratio, attack, release, to) => { const d = c.createDynamicsCompressor(); d.threshold.value = threshold; d.knee.value = knee; d.ratio.value = ratio; d.attack.value = attack; d.release.value = release; d.connect(to); return d; };
    N.limit = comp(-5, 2, 20, 0.001, 0.12, N.shape); N.bed = gain(BED, N.limit); N.comp = comp(-20, 14, 2, 0.03, 0.3, N.bed);
    N.lowCut = filter('highpass', 30, 0.7, N.comp); N.mix = gain(0.44, N.lowCut); // takes back the automatic make-up gain of both compressors

    // everything on the boat goes through the air between boat and listener
    N.air = filter('lowpass', 18000, 0.5, N.mix); N.boat = gain(1, N.air);

    // engine: loops with five channels each arrive on one bus and are taken apart again behind the rpm blend
    N.rpm = c.createConstantSource(); N.rpm.offset.value = 0; N.rpm.start();
    N.engBus = gain(1); Object.assign(N.engBus, { channelCount: CHANNELS, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
    const split = c.createChannelSplitter(CHANNELS); N.engBus.connect(split);
    N.exPan = pan(N.boat); N.exPan.channelCountMode = 'explicit'; // always two channels: a panner treats one channel 3 dB softer
    N.exDry = gain(0, N.exPan); N.exTone = filter('lowpass', 6000, 0.6, N.exDry); N.exWet = gain(0, N.exPan); N.exMud = filter('lowpass', 420, 0.8, N.exWet);
    N.exSum = gain(1, N.exTone, N.exMud); N.gurgle = gain(0, N.exPan);
    N.boGain = gain(0, N.boat); N.boBox = filter('peaking', 150, 0.8, N.boGain, 0); N.boTone = filter('lowpass', 3500, 0.6, N.boBox);
    [N.exLo, N.exHi, N.boLo, N.boHi] = [N.exSum, N.exSum, N.boTone, N.boTone].map(to => gain(0, to));
    split.connect(N.exLo, EX_LO); split.connect(N.exHi, EX_HI); split.connect(N.boLo, BODY_LO); split.connect(N.boHi, BODY_HI); split.connect(N.gurgle, GURGLE);
    // Two tones locked to engine speed by the same rpm signal: the bevel gears of the drive (19 teeth), and the shake that a
    // four-cylinder without balance shafts passes through its mounts into the hull (twice per turn, some once and four times).
    const tone = (order, wave, to) => { const o = c.createOscillator(); if (wave) o.setPeriodicWave(c.createPeriodicWave(new Float32Array(wave.length), Float32Array.from(wave), { disableNormalization: true })); o.frequency.value = 0; N.rpm.connect(gain(order / 60, o.frequency)); o.connect(to); o.start(); N.sources.push(o); };
    N.whine = gain(0, N.boTone); tone(19, null, N.whine); N.shake = gain(0, N.boat); tone(1, [0, 0.42, 1, 0.16, 0.34, 0.06, 0.12], N.shake);

    // water, running loops
    N.prop = gain(0, N.exPan); N.propTone = filter('lowpass', 1200, 0.6, N.prop); N.propSrc = loop('propeller', 0.4, N.propTone, N.prop.gain);
    N.rush = gain(0, N.boat); N.rushTone = filter('lowpass', 700, 0.5, N.rush); N.rushCut = filter('highpass', 110, 0.5, N.rushTone); loop('pink', 0.97, N.rushCut, N.rush.gain, 1.3);
    N.patter = gain(0, N.boat); N.patterTone = filter('lowpass', 900, 0.6, N.patter); N.patterSrc = loop('patter', 1, N.patterTone, N.patter.gain);
    N.sprayTone = filter('highshelf', 3800, 0.7, N.boat, 0);
    N.sprayL = gain(0, N.sprayPanL = pan(N.sprayTone)); N.sprayR = gain(0, N.sprayPanR = pan(N.sprayTone)); loop('spray', 0.96, N.sprayL, N.sprayL.gain, 0.4); loop('spray', 1.03, N.sprayR, N.sprayR.gain, 2.9);
    N.trickle = gain(0, N.boat); N.trickleSrc = loop('trickle', 1, N.trickle, N.trickle.gain);
    N.wash = gain(0, N.exPan); N.washTone = filter('bandpass', 480, 0.45, N.wash); loop('pink', 1.06, N.washTone, N.wash.gain, 4.1);
    // around the listener
    N.windLow = gain(0, N.mix); N.windTone = filter('lowpass', 160, 0.4, N.windLow); N.windHigh = gain(0, N.mix); N.windEdge = filter('bandpass', 650, 0.55, N.windHigh);
    N.windSrc = loop('pink', 0.9, N.windTone, [N.windLow.gain, N.windHigh.gain], 5.5); N.windSrc.connect(N.windEdge);
    N.sea = gain(0, N.mix); N.seaTone = filter('lowpass', 1200, 0.4, N.sea); loop('pink', 1.13, N.seaTone, N.sea.gain, 2.6);
    // one-off sounds: through the hull, over the water, or somewhere out at sea
    N.shotHull = gain(1, N.boat); N.shotWater = gain(1, N.boat); N.shotFar = filter('lowpass', 2400, 0.4, N.mix);
    N.slam = gain(1, N.limit); // past the compressor, which would press them back into the bed
    N.extra = [[N.sprayPanR, N.sprayTone], [N.windHigh, N.mix], [N.whine, N.boTone]]; this.#layers(); // one sheet of spray instead of two, and no hiss of wind and gears
    this.clock.t = c.currentTime;
  }

  #addEngine(rpm, buffer) {
    const E = this.engine; E.push({ rpm, buffer, src: null, idle: 0 }); E.sort((a, b) => a.rpm - b.rpm);
    this.now = this.ctx.currentTime + 0.012; this.#blend(this.clock.target, 0.05); this.heard(true);
  }

  /** Runs one loop of the engine, in step with the crank angle and so with the others. */
  #runEngine(v) {
    const c = this.ctx, N = this.nodes, t = this.now, src = v.src = c.createBufferSource(), g = v.g = c.createGain(), rate = v.rate = c.createGain(); src.buffer = v.buffer; src.loop = true;
    // One shared rpm signal drives every loop, so they can never drift apart and cancel each other.
    src.playbackRate.value = 0; rate.gain.value = 1 / v.rpm; N.rpm.connect(rate); rate.connect(src.playbackRate);
    g.gain.value = 0; g.channelInterpretation = 'discrete'; src.connect(g); g.connect(N.engBus);
    // The rate is taken once per block of 128 samples, so a loop lags by half a block of the change since it began. Counting that in keeps early and late starters together.
    const turn = this.#cyclesAt(t) - 64 / c.sampleRate * this.#rpmAt(t) / 120; src.start(t, (turn - Math.floor(turn)) * 120 / v.rpm % v.buffer.duration);
  }

  #stopEngine(v) { const { src, g, rate } = v; v.src = null; src.onended = () => { src.disconnect(); g.disconnect(); rate.disconnect(); }; src.stop(this.now + 0.05); }

  #rpmAt(t) { const k = this.clock; return k.target + (k.rpm - k.target) * Math.exp(-Math.max(0, t - k.t) / k.tau); }

  #cyclesAt(t) { const k = this.clock, d = Math.max(0, t - k.t); return k.cycles + (k.target * d + (k.rpm - k.target) * k.tau * (1 - Math.exp(-d / k.tau))) / 120; }

  #setRpm(rpm, t, tau) {
    const k = this.clock, d = Math.max(0, t - k.t); k.cycles = this.#cyclesAt(t); k.rpm = k.target + (k.rpm - k.target) * Math.exp(-d / k.tau); k.t = t; k.target = rpm; k.tau = tau;
    this.nodes.rpm.offset.setTargetAtTime(rpm, t, tau); this.#blend(rpm, tau);
  }

  #blend(rpm, tau) {
    const v = this.engine; if (!v.length) return; const hi = v.length - 1, x = Math.log(clamp(rpm, v[0].rpm, v[hi].rpm));
    for (let i = 0; i <= hi; i++) {
      const here = Math.log(v[i].rpm), below = i ? Math.log(v[i - 1].rpm) : -1, above = i < hi ? Math.log(v[i + 1].rpm) : 99;
      const w = x <= here ? (i ? clamp((x - below) / (here - below), 0, 1) : 1) : clamp((above - x) / (above - here), 0, 1);
      // Only loops that are heard, or soon may be, run at all: each costs five channels.
      const near = r => (!i || rpm * r > v[i - 1].rpm) && (i === hi || rpm < v[i + 1].rpm * r);
      if (!v[i].src) { if (w > 0 || near(NEAR)) this.#runEngine(v[i]); else continue; } else if (w === 0 && !near(FAR)) { this.#stopEngine(v[i]); continue; }
      // The firing notes of two neighbours add in phase, their noise does not: a slight lift keeps both level.
      this.#to(v[i].g.gain, w ** 0.88, tau);
    }
  }

  /** Glide to a value. Skips changes nobody could hear, which keeps the automation lists short. */
  #to(param, value, tau = 0.05) {
    const old = this.held.get(param); if (old !== undefined && Math.abs(value - old) <= 0.004 * Math.abs(old) + 1e-5) return;
    this.held.set(param, value); param.setTargetAtTime(value, this.now, tau);
  }

  /** Glides the level at the end of a branch, and takes the branch out of the graph while nobody could hear it: then it is not computed. */
  #branch(node, to, level, tau) {
    const g = node.branch ??= { on: true, t: 0 };
    if (level > 5e-4) { if (!g.on) { node.connect(to); g.on = true; } g.t = this.time; } else if (g.on && this.time - g.t > 1.5) { node.disconnect(to); g.on = false; }
    this.#to(node.gain, level, tau);
  }

  #shot(key, to, { gain = 1, rate = 1, pan = 0, delay = 0, force = false } = {}) {
    if (!this.buf[key] || gain < 0.003 || this.voices >= MAX_VOICES[this.lowPower ? 'low' : this.quality] + (force ? 2 : 0)) return null;
    const c = this.ctx, s = c.createBufferSource(), g = c.createGain(), p = c.createStereoPanner(); s.buffer = this.buf[key]; s.playbackRate.value = rate; g.gain.value = gain; p.pan.value = clamp(pan, -1, 1);
    s.connect(g); g.connect(p); p.connect(to); s.start(this.now + delay); this.voices++; s.onended = () => { this.voices--; s.disconnect(); g.disconnect(); p.disconnect(); };
    s.level = g.gain; return s;
  }

  // ---------------------------------------------------------------- per frame

  /**
   * @param dt    seconds since the last call
   * @param state BoatPhysics.state
   * @param sea   {windSpeed, windDir, swellHeight, ...} as given to setSea, or {wind: speed or {speed, dir}, ...}
   * @param view  {mode: 'helm' | anything else, distance (m), sideX, behind}: sideX and behind are the starboard and aft
   *              parts of the unit vector from the boat to the camera
   */
  update(dt, state, sea, view) {
    if (this.dead || !state) return;
    // The engine is often started by the same click that starts the sound. Remember that it stood still, or the starter would be missed.
    if (!this.starting || this.paused) { if (num(state.rpm) < 30) this.stood = true; return; }
    dt = clamp(num(dt), 0, 0.1); this.time += dt; this.now = this.ctx.currentTime + 0.012; // a little ahead, so no event arrives late
    const N = this.nodes, r = this.random, P = this.prev, T = this.time;
    const drift = (a, b) => (Math.sin(T * a) + Math.sin(T * a * 1.618 + b) + Math.sin(T * a * 0.427 + 2 * b)) / 3; // slow, never quite repeating

    // --- where and what
    const vel = state.vel ?? [0, 0, 0], h = num(state.heading), sin = Math.sin(h), cos = Math.cos(h), speed = Math.abs(num(state.speed, Math.hypot(vel[0], vel[2]))), u = speed / TOP_SPEED;
    const sideslip = num(vel[0]) * cos + num(vel[2]) * sin; // m/s to starboard
    const wSpeed = num(sea?.windSpeed, num(sea?.wind?.speed, num(sea?.wind, 5))), wDir = num(sea?.windDir, num(sea?.wind?.dir, null)), chop = clamp(0.2 + wSpeed / 9, 0.2, 1.4), hs = num(sea?.waveHeight, 0.0125 * wSpeed * wSpeed + num(sea?.swellHeight));
    const apparent = wDir === null ? Math.hypot(wSpeed, speed) : Math.hypot(wSpeed * Math.sin(wDir) - num(vel[0]), -wSpeed * Math.cos(wDir) - num(vel[2])); // without a direction: as if from the side
    const inside = /helm|driver|cockpit|seat/.test(view?.mode ?? '') ? 1 : 0; this.helm = P.helm === null ? inside : this.helm + (inside - this.helm) * (1 - Math.exp(-dt / 0.12)); P.helm = inside;
    const helm = this.helm, out = 1 - helm, dist = clamp(num(view?.distance, 9), 1, 400);
    const sx = clamp(num(view?.sideX), -1, 1), aft = typeof view?.behind === 'number' ? clamp(view.behind, -1, 1) : Math.sqrt(1 - sx * sx) * (view?.behind === false ? -1 : 1);
    // stereo place of a point (starboard, aft of midships, in m): its offset along the camera's right-hand axis over the distance
    const place = (s, a) => clamp(lerp((s * aft - a * sx) / Math.max(3, dist) * 1.5, s * 0.75, helm), -0.85, 0.85);
    const vent = clamp(num(state.ventilation), 0, 1), airborne = state.airborne === true ? 1 : clamp(num(state.airborne), 0, 1), touch = 1 - 0.85 * airborne, wetted = clamp(num(state.wettedLength, 2.6) / 2.4, 0.25, 1.2) * touch;
    const gear = num(state.gear), propRpm = Math.abs(num(state.propRpm)), rpmIn = Math.max(0, num(state.rpm));

    // --- engine: off, being cranked, or running
    const rpm = this.#ignition(dt, rpmIn), E = this.eng, revs = rpm / 5000, idle = 1 - smoothstep(900, 1800, rpm);
    const load = clamp(num(state.engineLoad) + 0.05 * idle * (1 + drift(3.7, 3)), 0, 1); // an idling engine hunts a little, in strength as in speed
    this.#setRpm(rpm * (1 + 0.007 * idle * drift(2.9, 1)), this.now, E.phase === 'crank' ? 0.02 : 0.035);
    // The outlet sits at the waterline: covered at rest, clear once water leaves the transom cleanly (above about 5 m/s). Waves and pitching bare it now and then.
    const covered = clamp(1 - smoothstep(2.6, 6.2, speed) + clamp(hs, 0, 1) * 0.22 * drift(2.1, 4) - 2.2 * Math.max(0, -num(state.pitch)) * (speed < 3 ? 1 : 0), 0, 1) * touch;
    this.sub += (covered - this.sub) * (1 - Math.exp(-dt / 0.09)); const sub = this.sub, fire = E.fire;
    this.#to(N.exLo.gain, fire * (1 - load)); this.#to(N.exHi.gain, fire * load);
    this.#to(N.boLo.gain, lerp(0.25, 1, fire) * (1 - load) * E.turning); this.#to(N.boHi.gain, fire * load);
    const rear = 0.5 + 0.5 * aft, tone = lerp(lerp(2600, 5200, rear) * lerp(0.6, 1.25, clamp(revs, 0, 1)), 1500 + 900 * revs, helm); // the hull shadows the outlet unless you stand behind it
    this.#to(N.exTone.frequency, tone, 0.09); this.#to(N.exDry.gain, lerp(1.25, 0.34, sub) * lerp(lerp(0.8, 1.12, rear), 0.6, helm));
    this.#to(N.exMud.frequency, 420 + 200 * revs, 0.09); this.#branch(N.exWet, N.exPan, sub * lerp(1.15, 0.8, helm)); this.#branch(N.gurgle, N.exPan, fire * sub * lerp(0.42, 0.2, helm) * (0.75 + 0.5 * revs + 0.6 * load), 0.08);
    this.#to(N.exPan.pan, place(0, 2.6), 0.1);
    this.#to(N.boGain.gain, lerp(lerp(0.72, 0.4, clamp(revs, 0, 1)), lerp(0.9, 0.62, clamp(revs, 0, 1)), helm), 0.08); this.#to(N.boTone.frequency, lerp(2800, 850 + 750 * revs, helm), 0.08); this.#to(N.boBox.gain, 6 * helm, 0.1);
    this.#to(N.shake.gain, helm * E.turning * (0.018 + 0.05 * clamp(revs, 0, 1.2) ** 1.5) * (0.55 + 0.45 * load), 0.08); // felt through seat and floor, so only at the helm
    this.#to(N.whine.gain, gear ? 0.012 * fire * clamp(revs, 0, 1.2) * (0.35 + 0.65 * load) : 0, 0.08);

    // --- shifting
    if (P.known && gear !== P.gear) { const g = (gear ? 0.62 : 0.34) * (0.55 + 0.45 * clamp(rpmIn / 1100, 0, 1.6)); if (rpmIn > 50) this.#shot('clunk', N.shotHull, { gain: g * lerp(0.6, 0.9, helm), rate: 0.94 + 0.12 * r(), force: true }); }

    // --- propeller and wake
    const pr = clamp(propRpm / 2500, 0, 1.6), slip = clamp(num(state.slip), 0, 1);
    this.#to(N.propSrc.playbackRate, clamp(propRpm / PROP_LOOP_RPM, 0.12, 2.6), 0.05); this.#branch(N.prop, N.exPan, pr * (0.10 + 0.22 * slip * (1 - u) + 0.85 * vent) * lerp(0.9, 0.7, helm), 0.05); this.#to(N.propTone.frequency, 700 + 900 * pr + 1700 * vent, 0.06);
    this.#branch(N.wash, N.exPan, (0.62 * u ** 0.9 * touch + 0.35 * pr * slip * (1 - clamp(u, 0, 1))) * lerp(0.9 + 0.35 * rear, 0.42, helm), 0.15); this.#to(N.washTone.frequency, 330 + 420 * clamp(u, 0, 1), 0.2);

    // --- hull and spray: turbulence gets louder with roughly the cube of speed in power, and brighter
    const bounce = 1 + 0.22 * drift(5.3, 2) * chop + clamp(0.045 * num(state.accel?.[1]), -0.3, 0.5); // a hull pressed into the water throws more
    this.#branch(N.rush, N.boat, 1.1 * u ** 1.35 * Math.sqrt(wetted) * bounce * lerp(0.85, 1, helm), 0.06); this.#to(N.rushTone.frequency, lerp(380, 1500, clamp(u, 0, 1.1)) * lerp(1.25, 1, helm), 0.1);
    this.#branch(N.patter, N.boat, 0.7 * smoothstep(3.5, 10, speed) * chop * touch * lerp(0.42, 0.75, helm), 0.06); this.#to(N.patterSrc.playbackRate, clamp((speed / 10) ** 0.7, 0.6, 1.4), 0.2);
    const sheet = smoothstep(1.8, 8, speed) * u ** 0.9 * wetted ** 0.4 * touch * bounce, lean = clamp(sideslip / 1.6, -1, 1), near = 0.35 * sx * out; // the side that ploughs, and the side you stand on, are louder
    const one = this.lowPower; // a single sheet stands for both sides
    this.#to(N.sprayL.gain, 0.52 * sheet * (one ? 1.35 : (1 - 0.75 * lean) * (1 - near)), 0.07); this.#to(N.sprayR.gain, 0.52 * sheet * (1 + 0.75 * lean) * (1 + near), 0.07);
    this.#to(N.sprayPanL.pan, one ? place(1.2 * lean, 0.6) : place(-1.6, 0.6), 0.1); this.#to(N.sprayPanR.pan, place(1.6, 0.6), 0.1); this.#to(N.sprayTone.gain, lerp(-7, 0, clamp(u, 0, 1)) - 3 * helm, 0.2);
    this.#branch(N.trickle, N.boat, (0.075 + 0.36 * Math.exp(-(((speed - 1.6) / 1.3) ** 2)) + 0.14 * clamp(hs, 0, 1)) * (1 - smoothstep(3, 7, speed)) * (1 + 0.55 * drift(1.7, 2)) * lerp(0.9, 0.7, helm), 0.2); this.#to(N.trickleSrc.playbackRate, 0.92 + 0.07 * clamp(speed, 0, 4), 0.3);

    this.#slams(dt, state, helm, place);

    // --- wavelets against the hull when it lies or creeps
    this.nextLap -= dt * (1 - smoothstep(1, 4.5, speed)) * (0.5 + 1.1 * clamp(hs, 0, 1.2) + 0.25 * wSpeed / 5);
    if (this.nextLap < 0) { this.nextLap = 0.25 - Math.log(1 - r()) * 0.75; const side = r() < 0.5 ? -1 : 1; this.#shot('lap' + Math.floor(r() * 4), N.shotWater, { gain: (0.05 + 0.11 * r() * r() + 0.08 * clamp(hs, 0, 1) * r()) * lerp(0.9, 1, helm), rate: 0.75 + 0.5 * r(), pan: place(side * 1.2, 3.5 * (r() - 0.5)) }); }

    // --- wind and open sea
    const ears = lerp(0.4 * apparent + 0.2 * wSpeed, 0.72 * apparent, helm) * (1 + 0.16 * drift(0.9, 3) + 0.07 * drift(4.1, 5)), e = ears / 14; // the windscreen shelters the driver a little; a following camera rides in calmer air
    this.#to(N.windLow.gain, 2.6 * e * e, 0.12); this.#to(N.windTone.frequency, 130 + 26 * ears, 0.12); this.#to(N.windHigh.gain, 3.6 * e ** 2.6, 0.12); this.#to(N.windEdge.frequency, 330 + 26 * ears, 0.12);
    const calm = clamp(wSpeed / 10, 0, 1.6); this.#to(N.sea.gain, (0.035 + 0.24 * calm ** 1.4) * (1 + 0.22 * drift(0.7, 1)) * lerp(1, 0.8, helm), 0.3); this.#to(N.seaTone.frequency, 650 + 1300 * calm, 0.4);
    // Share of the sea covered by whitecaps (Monahan & O'Muircheartaigh 1980) sets how often one breaks within earshot.
    this.nextCap -= dt * Math.min(0.8, 45 * 3.84e-6 * wSpeed ** 3.41);
    if (this.nextCap < 0) { this.nextCap = 0.3 - Math.log(1 - r()); this.#shot('cap' + (r() < 0.5 ? 0 : 1), N.shotFar, { gain: (0.05 + 0.16 * r() ** 2) * clamp(wSpeed / 9, 0.5, 1.3), rate: 0.8 + 0.45 * r(), pan: 1.7 * (r() - 0.5) }); }

    // --- distance: loudness falls with it, and the air and the sea surface swallow the high notes first
    const loud = lerp((8 / Math.max(3.5, dist)) ** 0.85, 1.15, helm); this.#to(N.boat.gain, loud, 0.12); this.#to(N.slam.gain, loud, 0.12); this.#to(N.air.frequency, lerp(17000 / (1 + dist / 45), 15000, helm), 0.15); this.#to(N.shotHull.gain, lerp(0.62, 1, helm), 0.1);
    P.gear = gear; P.rpm = rpmIn; P.known = true;
  }

  /** Works out from the rpm alone whether the engine is stopped, on the starter, or firing. Returns the rpm to sound. */
  #ignition(dt, rpm) {
    const E = this.eng, N = this.nodes;
    if (E.phase === null) { E.phase = rpm > 350 && !this.stood ? 'run' : 'off'; E.fire = 0; E.turning = 0; }
    const jumped = this.prev.known && this.prev.rpm < 25 && rpm > 650; // the boat was put back to its starting state, nobody turned a key
    if (E.phase === 'off' && rpm > 25 && rpm >= this.prev.rpm && !jumped) { E.phase = 'crank'; E.crank = 0; E.starter = this.#shot('starter', N.shotHull, { gain: 0.34, force: true }); if (E.starter) { E.starter.loop = true; [E.starter.loopStart, E.starter.loopEnd] = STARTER.loop; } }
    const endStarter = () => { if (E.starter) E.starter.loop = false; E.starter = null; }; // plays on to the end of the turn, then the pinion lets go
    if (E.phase === 'crank') {
      E.crank += dt; E.turning = 0.8; E.fire = 0;
      if (rpm < 15) { endStarter(); E.phase = 'off'; } else if (E.crank > CRANK_MIN && rpm > 400) { endStarter(); E.phase = 'run'; E.flare = 1; } else return CRANK_RPM * (1 + 0.1 * Math.sin(E.crank * 42));
    }
    if (E.phase === 'run' && rpm < 140 && rpm < this.prev.rpm) { E.phase = 'stopping'; this.#shot('shudder', N.shotHull, { gain: 0.3, force: true }); }
    if (E.phase === 'stopping') { if (rpm < 20) E.phase = 'off'; else if (rpm > 300) E.phase = 'run'; }
    E.flare *= Math.exp(-dt / 0.32); // first revs of a cold engine overshoot
    const running = E.phase === 'run' ? smoothstep(260, 560, rpm) : 0, turning = E.phase === 'off' ? 0 : smoothstep(15, 260, rpm);
    E.fire += (running - E.fire) * (1 - Math.exp(-dt / (running > E.fire ? 0.06 : 0.1))); E.turning += (turning - E.turning) * (1 - Math.exp(-dt / 0.06));
    return rpm * (1 + 0.24 * E.flare);
  }

  /** The physics reports a slam as a value that jumps up and decays. Wait for its top, then strike once. */
  #slams(dt, state, helm, place) {
    const H = this.hit, s = clamp(num(state.slam), 0, 1), N = this.nodes, r = this.random, was = this.prev.slam; this.prev.slam = s; H.last += dt;
    if (s > was + 0.02) { if (H.age < 0) { H.age = 0; H.max = 0; } H.max = Math.max(H.max, s); H.force = Math.max(H.force, num(state.slamForce)); }
    if (H.age < 0) return; H.age += dt; if (s >= was && H.age < 0.035 && dt > 0) return;
    const m = H.max, size = clamp(H.force ? (H.force / 12000) ** 0.33 : 0.7 + 0.6 * m, 0.6, 1.7); H.age = -1; H.force = 0;
    if (m < 0.03 || (H.last < 0.09 && m < 0.5)) return; H.last = 0;
    const k = 0.92 + 0.16 * r(), side = place(0.8 * (r() - 0.5) * 2, -1);
    this.#shot(m > 0.45 ? 'thump1' : 'thump0', N.slam, { gain: THUMP * m ** 1.2 * lerp(0.62, 1, helm), rate: k / size ** 0.4, force: m > 0.3 });
    const g = N.bed.gain, t = this.now, room = smoothstep(0.2, 0.7, m);
    if (room > 0) { g.cancelScheduledValues(t); g.setTargetAtTime(BED * lerp(1, DUCK, room), t, 0.012); g.setTargetAtTime(BED, t + DUCK_HOLD, 0.12); }
    this.#shot(m > 0.4 ? 'splash1' : 'splash0', N.slam, { gain: SPLASH * m ** 1.4 * lerp(1, 0.8, helm), rate: 1.12 * k / size ** 0.3, pan: side, delay: 0.02 + 0.03 * m, force: m > 0.3 });
  }

  // ---------------------------------------------------------------- controls

  /** 0..1 */
  setVolume(v) { this.volume = clamp(num(v, 1), 0, 1); if (this.starting) this.nodes?.volume.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04); }

  setPaused(b) {
    b = !!b; if (b === this.paused) return; this.paused = b; clearTimeout(this.sleep); const c = this.ctx; if (!c || !this.starting) return;
    if (!b && this.ownContext) c.resume?.().catch(() => {});
    if (this.nodes) { const g = this.nodes.pause.gain, t = c.currentTime, v = g.value; g.cancelScheduledValues(t); g.setValueAtTime(v, t); g.linearRampToValueAtTime(b ? 0 : 1, t + PAUSE_FADE); }
    if (b && this.ownContext) this.sleep = setTimeout(() => { if (this.paused && !this.dead) c.suspend?.().catch(() => {}); }, PAUSE_FADE * 1000 + 80); // costs nothing while paused
  }

  dispose() {
    this.dead = true; clearTimeout(this.sleep); this.worker?.terminate(); const N = this.nodes; this.nodes = null; this.pieces.clear(); this.buf = null; this.heard(false); this.full(false);
    if (N) { for (const s of [...N.sources, ...this.engine.filter(v => v.src).map(v => v.src), N.rpm]) try { s.stop(); } catch { /* already over */ } N.pause.disconnect(); }
    if (this.ownContext) this.ctx?.close?.().catch(() => {}); this.ctx = null; this.engine = [];
  }
}

/** Straight up to 70 % of the ceiling, then bends into it: whatever the limiter lets through cannot clip. */
function ceilingCurve() {
  const n = 4097, c = new Float32Array(n), knee = 0.7 * CEILING, room = CEILING - knee;
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = Math.sign(x) * (a <= knee ? a : knee + room * Math.tanh((a - knee) / room)); }
  return c;
}
