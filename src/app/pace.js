// Holds a steady rate on any machine and any screen: 60 pictures a second, evenly spaced, by drawing fewer pixels where the graphics chip is slow.
// Where even that is not enough it holds an even 30, which looks calmer than an uneven 40.
const SIXTY = 1000 / 60, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// Time between two refreshes of this screen, measured while nothing is being drawn.
export function screenInterval(n = 24, limit = 900) {
  return new Promise(ok => { const g = []; let last, from = performance.now(); const end = () => { g.sort((a, b) => a - b); ok(g.length > 5 ? clamp(g[Math.floor(g.length * 0.3)], 3.5, 34) : SIXTY); }, tick = t => { if (last !== undefined && t > last) g.push(t - last); last = t; if (g.length >= n || performance.now() - from > limit) end(); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); setTimeout(() => { if (g.length < 6) end(); }, limit + 300); });
}
export class Pace {
  // slow: this chip only manages 30. covered: set from outside while something hides the picture; then 30 are enough, and nothing is judged or changed.
  constructor({ least = 0.5, screen = SIXTY, gl = null } = {}) { this.gl = gl; this.under = []; this.least = least; this.scale = 1; this.screen = screen; this.slow = this.covered = false; this.fps = 60; this.wait = 5000; this.log = []; this.fails = 0; this.quick = 0; this.beat = screen; this.reset(); }
  // Forget what was measured: after a pause, a hidden tab, a new sea.
  reset(hold = 700) { this.last = this.drawnAt = undefined; this.times = []; this.work = 0; this.holdFor = hold; this.until = undefined; if (this.trial?.up) this.trial = undefined; this.good = undefined; this.strike = false; }
  get every() { return Math.max(1, Math.floor((this.slow || this.covered ? 2 * SIXTY : SIXTY) / this.screen + 0.12)); }                      // how many screen refreshes one picture stays
  // Called at every screen refresh. True when a picture is due: a 120 Hz screen gets one at every second refresh, always evenly.
  due(now) {
    if (this.last !== undefined) { const g = now - this.last; if (g > 2 && g < this.screen * 0.9) { if (++this.quick > 20) { this.screen = Math.max(3.5, g); this.quick = 0; this.times.length = 0; this.work = 0; this.trial = this.good = undefined; this.strike = false; } } else if (g < 60) this.quick = Math.max(0, this.quick - 1); }   // moved to a faster screen
    if (this.last !== undefined && now - this.last < 60) this.beat += 0.1 * (now - this.last - this.beat);        // how often the browser really calls
    this.last = now; return (this.drawnAt === undefined || now - this.drawnAt > (this.every - 0.4) * this.screen) && !this.#behind(now);
  }
  // Two pictures the chip has not finished are enough: with more waiting the browser stops the page for five or six refreshes at once, while leaving out
  // a single refresh here hardly shows. Asking does not wait. Without `gl` nothing is held back.
  #behind(now) {
    const gl = this.gl, u = this.under; while (u.length && (now - u[0].at > 500 || gl.clientWaitSync(u[0].sync, 0, 0) !== gl.TIMEOUT_EXPIRED)) gl.deleteSync(u.shift().sync); return u.length > 1;
  }
  // Called after each picture with the time the page was busy with it. Returns true when `scale` changed. That time alone says nothing about the
  // processor: an overloaded graphics chip makes the page wait inside its drawing calls. So the first answer is always fewer pixels, then a look whether it helped.
  drawn(now, cpu) {
    if (this.gl) { const sync = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0); if (sync) { this.gl.flush(); this.under.push({ sync, at: now }); } }
    this.until ??= now + this.holdFor; const d = this.drawnAt === undefined ? 0 : now - this.drawnAt; this.drawnAt = now; if (this.covered || !d || d > 250 || now < this.until) return false;
    this.times.push(d); this.work += cpu; const n = this.times.length, goal = this.every * this.screen; let sum = 0; for (const t of this.times) sum += t; if (sum < (this.trial?.up ? 350 : 700) || n < 10) return false;
    const s = [...this.times].sort((a, b) => a - b), m = Math.max(1, Math.floor(n * 0.94)); let mean = 0; for (let i = 0; i < m; i++) mean += s[i]; mean /= m; const work = this.work / n; this.times.length = 0; this.work = 0; this.fps = 1000 / (sum / n);     // the worst few are hiccups, not the pace
    const late = mean / goal, even = s[m - 1] - s[0] < 0.2 * mean; this.log.push([Math.round(now), +mean.toFixed(1), +work.toFixed(1), +this.scale.toFixed(2), this.slow ? 30 : 60]); if (this.log.length > 60) this.log.shift();
    if (late < (this.trial?.up ? 1.03 : 1.07)) return this.#fine(now);
    this.good = undefined; const t = this.trial;
    if (t?.up) { this.trial = undefined; this.wait = Math.min(this.wait * 8, 300000); this.fails++; return this.#set(t.from, now); }   // the larger picture was too much: back, and wait longer before the next try
    if (late < 1.25 && !this.strike) { this.strike = true; return false; } this.strike = false;
    if (t && mean > t.mean * 0.93) {                                                                                                  // fewer pixels did not help
      this.trial = undefined; if (even && work < 0.5 * goal && t.even && this.beat > 1.2 * this.screen) { this.screen = mean / this.every; return this.#set(t.from, now); }                          // the browser itself now runs at a lower, even rate, for example to save power
      const slow = this.slow; if (!slow && mean > 1.3 * SIXTY) this.#halve(); return this.#set(t.from, now, this.slow && !slow ? 450 : 8000);      // at 30 already: not the same try again at once, or the size goes up and down
    }
    if (this.scale <= this.least + 0.01) { if (!this.slow && mean > 1.2 * SIXTY) { this.#halve(); return this.#set(this.scale, now); } return false; }
    const f = clamp((0.84 * goal - 0.25 * mean) / (0.75 * mean), 0.35, 0.86); this.trial = { from: this.scale, mean, even }; return this.#set(Math.max(this.least, this.scale * Math.sqrt(f)), now);
  }
  #halve() { this.slow = true; this.wait = 6000; this.trial = undefined; }
  #fine(now) {
    this.strike = false; const t = this.trial; if (t?.up) { if (now - t.at < 2500) return false; this.trial = undefined; } else if (t) this.trial = undefined;
    this.good ??= now; if (now - this.good < this.wait || this.fails > 4) return false; this.good = undefined;
    if (this.slow && this.fails < 2) { this.slow = false; this.fails++; this.wait = 8000; this.until = now + 600; return false; }       // first back to 60, then more pixels: the load may have come from another program
    if (this.scale < 0.995) { this.trial = { from: this.scale, up: true, at: now }; return this.#set(Math.min(1, this.scale * 1.12), now); } return false;
  }
  #set(scale, now, hold = 450) { this.until = now + hold; this.times.length = 0; this.work = 0; const old = this.scale; this.scale = scale > 0.97 ? 1 : scale; return this.scale !== old; }
}
