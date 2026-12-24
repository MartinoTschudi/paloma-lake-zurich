// Copy of ../../../src/app/input.js for the lake: lists of places take letters, and the pad's View button opens the map.
// Keyboard, touch, mouse and gamepad become one set of boat controls. The throttle lever stays where it is put, as on the real boat.
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export class Input {
  constructor(surface) {
    this.controls = { throttle: 0, steer: 0, trim: 0.25, engine: false }; this.keys = new Set(); this.look = { yaw: 0, pitch: 0, zoom: 1, idle: 9 }; this.on = {}; this.touchSteer = null; this.detent = 0;
    const down = e => { if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return; if (e.target.tagName === 'INPUT' && /^(Arrow|Space|Home|End|Page|Tab|Enter)/.test(e.code) || e.target.tagName === 'SELECT' && e.code !== 'Escape') return;   // those move the slider or the choice that has the focus; a list also takes letters
      if (/^(Arrow|Space)/.test(e.code) && e.target.tagName !== 'BUTTON') e.preventDefault(); this.keys.add(e.code); this.on[e.code]?.(); };
    const up = e => this.keys.delete(e.code), clear = () => this.keys.clear(); this.drags = new Map();
    const pd = e => { this.drags.set(e.pointerId, [e.clientX, e.clientY]); surface.setPointerCapture?.(e.pointerId); };
    const pm = e => { const p = this.drags.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; if (this.drags.size === 2) { const o = [...this.drags].find(([id]) => id !== e.pointerId)[1], a = Math.hypot(p[0] - o[0], p[1] - o[1]), b = Math.hypot(e.clientX - o[0], e.clientY - o[1]); this.zoom(a / Math.max(b, 1)); } else { this.look.yaw -= dx * 0.005; this.look.pitch = clamp(this.look.pitch + dy * 0.004, -1.2, 1.35); } p[0] = e.clientX; p[1] = e.clientY; this.look.idle = 0; };
    const pu = e => this.drags.delete(e.pointerId), wheel = e => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0012)); };
    this.off = []; const add = (t, n, f, o) => { t.addEventListener(n, f, o); this.off.push(() => t.removeEventListener(n, f, o)); };
    add(window, 'keydown', down); add(window, 'keyup', up); add(window, 'blur', clear); add(surface, 'pointerdown', pd); add(surface, 'pointermove', pm); add(surface, 'pointerup', pu); add(surface, 'pointercancel', pu); add(surface, 'wheel', wheel, { passive: false }); add(surface, 'contextmenu', e => e.preventDefault());
  }
  zoom(f) { this.look.zoom = clamp(this.look.zoom * f, 0.35, 6); this.look.idle = 0; }
  held(...k) { return k.some(c => this.keys.has(c)); }
  update(dt) {
    const c = this.controls; let steer = 0; this.look.idle += dt;
    if (c.engine) {
      const push = (this.held('KeyW', 'ArrowUp') ? 1 : 0) - (this.held('KeyS', 'ArrowDown') ? 1 : 0);
      if (!push) this.detent = 0; else if (this.detent !== push) {                       // the lever clicks into neutral: let go before going through it
        const old = c.throttle, next = clamp(old + push * dt * 0.62, -1, 1); if (old !== 0 && Math.sign(next) !== Math.sign(old)) { c.throttle = 0; this.detent = push; } else c.throttle = next;
      }
      if (this.held('Space')) { c.throttle = 0; }
    } else c.throttle = 0;
    steer = (this.held('KeyD', 'ArrowRight') ? 1 : 0) - (this.held('KeyA', 'ArrowLeft') ? 1 : 0);
    c.trim = clamp(c.trim + ((this.held('KeyR') ? 1 : 0) - (this.held('KeyF') ? 1 : 0) + (this.touchTrim ?? 0)) * dt * 0.35, 0, 1);
    let g; if (!this.noPad) try { g = [...(navigator.getGamepads?.() ?? [])].find(p => p?.connected && p.mapping === 'standard'); } catch { this.noPad = true; }      // some pages forbid gamepads to their frames
    if (g) {
      const hit = (i, f) => { const on = g.buttons[i]?.pressed; if (on && !this.pad?.[i]) f(); (this.pad ??= {})[i] = on; }; hit(3, () => this.on.KeyC?.()); hit(9, () => this.on.Escape?.()); hit(8, () => this.on.KeyM?.()); if (g.buttons[1]?.pressed) c.throttle = 0; c.trim = clamp(c.trim + ((g.buttons[5]?.pressed ? 1 : 0) - (g.buttons[4]?.pressed ? 1 : 0)) * dt * 0.35, 0, 1);
      const x = g.axes[0]; if (Math.abs(x) > 0.08) steer = Math.sign(x) * Math.pow((Math.abs(x) - 0.08) / 0.92, 1.5); const p = g.buttons[7].value - g.buttons[6].value; if (Math.abs(p) > 0.05 && c.engine) c.throttle = clamp(c.throttle + p * dt * 0.8, -1, 1); if (Math.hypot(g.axes[2], g.axes[3]) > 0.15) { this.look.yaw -= g.axes[2] * dt * 2; this.look.pitch = clamp(this.look.pitch + g.axes[3] * dt * 1.4, -1.2, 1.35); this.look.idle = 0; } }
    if (this.touchSteer !== null) steer = this.touchSteer;
    // hands need time to turn a wheel: quick near the middle, easing back when let go
    const rate = steer === 0 ? 2.6 : 1.7; c.steer += clamp(steer - c.steer, -rate * dt, rate * dt); return c;
  }
  dispose() { for (const f of this.off) f(); }
}
