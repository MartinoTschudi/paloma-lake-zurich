// Copy of ../../../src/app/camera.js for the lake: the lens stays over open water. It never enters the ground, a quay, a jetty or a moored boat.
// Camera work: a chase boat, the driver's seat, a lens just above the water, the view over the stern, a drone.
import * as THREE from 'three';
export const VIEWS = ['chase', 'helm', 'waterline', 'stern', 'drone'];
const ROOM = 2.2;                 // m between the lens and the shoreline: trees and walls lean out over the water
const SHORE_AIM = 0.62;           // m over the boat that the chase camera aims at: 0.15 on the open sea, higher here for the hills and houses over the shore
const LIFT = 0.6, AIM = 5, WIDE = 10;   // m, m, degrees: with no room behind her the camera stands higher, looks further ahead and wider, so that both the boat and the way out stay in view
const LOW = 1.7, CLEAR = 1.6;     // m: jetties and moored boats are taken to reach this high; from this distance on the lens rises over them
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
export class CameraRig {
  constructor(camera) { this.camera = camera; this.view = 'chase'; this.heading = 0; this.at = new THREE.Vector3(); this.pos = new THREE.Vector3(); this.kick = 0; this.kickV = 0; this.head = new THREE.Vector3(); this.headV = new THREE.Vector3(); this.fresh = true; this.v = new THREE.Vector3(); this.q = new THREE.Quaternion(); this.q2 = new THREE.Quaternion(); this.e = new THREE.Euler(0, 0, 0, 'YXZ'); this.up = new THREE.Vector3(0, 1, 0); this.m = new THREE.Matrix4(); this.t = 0; this.reach = 1; this.lake = null; this.solid = { d: 9, nx: 0, nz: 0, kind: '' }; this.still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)'); }
  // origin = the game's own {x, z} object, which it moves along with the boat
  setLake(lake, origin) { this.lake = lake; this.origin = origin; }
  shore(x, z) { return this.lake.shore(x + this.origin.x, z + this.origin.z); }
  // How far one can go from her in direction (dx, dz) before land comes too near, at most `far`. The distance to the shore is also how far a step is safe.
  room(x, z, dx, dz, far) {
    const here = this.shore(x, z), need = here > 0 ? Math.min(ROOM, here * 0.5) : here - 0.3; let s = 0; for (let i = 0; i < 24 && s < far; i++) { const d = this.shore(x + dx * s, z + dz * s) - need; if (d < 0.02) break; s += Math.max(d, 0.15); } return Math.min(s, far);
  }
  set(view) { this.view = view; this.fresh = true; }
  // boat: {position, quaternion} in render space; floorAt(x, z): height of the water or the ground there, render space
  update(dt, boat, state, look, helm, floorAt) {
    const c = this.camera, v = this.v, speed = state.speed; this.t += dt; const portrait = c.aspect < 1;
    if (look.idle > 3.5 && this.view !== 'drone') { const k = this.view === 'helm' ? 1.6 : 0.9; look.yaw = damp(wrap(look.yaw), 0, k, dt); look.pitch = damp(look.pitch, 0, k, dt); }   // eyes return to the course
    if (this.view === 'helm') {
      // the driver's head: carried by the boat, with a spring neck that softens slams
      const a = state.accel, h = this.head, hv = this.headV; const g = this.still?.matches ? 0 : 1, tx = g * THREE.MathUtils.clamp(-a[0] * 0.0045, -0.05, 0.05), ty = g * THREE.MathUtils.clamp(-(a[1]) * 0.0035, -0.07, 0.05), tz = g * THREE.MathUtils.clamp(-a[2] * 0.006, -0.06, 0.06);
      for (const [k, t] of [['x', tx], ['y', ty], ['z', tz]]) { hv[k] += ((t - h[k]) * 160 - hv[k] * 17) * dt; h[k] += hv[k] * dt; }
      v.copy(helm.position).add(h); c.position.copy(v.applyQuaternion(boat.quaternion)).add(boat.position);
      v.copy(helm.target).sub(helm.position); const yaw = Math.atan2(-v.x, -v.z), pitch = Math.atan2(v.y, Math.hypot(v.x, v.z));
      // eyes steady themselves on the horizon: only part of the boat's roll and pitch reaches the view
      this.e.setFromQuaternion(boat.quaternion, 'YXZ'); this.e.x *= 0.55; this.e.z *= 0.6; this.q.setFromEuler(this.e);
      this.e.set(pitch - look.pitch, yaw + look.yaw, 0, 'YXZ'); this.q2.setFromEuler(this.e); this.q.multiply(this.q2); if (this.fresh) c.quaternion.copy(this.q); else c.quaternion.slerp(this.q, 1 - Math.exp(-22 * dt));
      this.fov(portrait ? 88 : 66 + Math.min(6, speed * 0.25), dt); c.near = 0.06; this.fresh = false; return;
    }
    this.head.set(0, 0, 0); this.headV.set(0, 0, 0);
    const slide = Math.atan2(state.vel[0], -state.vel[2]), course = speed > 2.5 ? state.heading + wrap(slide - state.heading) * 0.35 : state.heading; if (this.fresh) this.heading = course;
    const spec = { chase: [7.5, 2.0, 0.0, 50, 3.0], waterline: [5.4, 0.62, 2.15, 42, 4.0], stern: [6.6, 1.5, Math.PI - 0.35, 50, 3.2], drone: [17, 10.5, 0.45, 42, 1.0] }[this.view];
    this.heading += wrap(course - this.heading) * (1 - Math.exp(-(this.view === 'drone' ? 0.8 : 2.1) * dt));
    const [r0, h0, a0, f, k] = spec, r = r0 * look.zoom * (portrait ? 1.35 : 1) + (this.view === 'chase' ? speed * 0.05 : 0), a = this.heading + a0 - look.yaw, base = Math.atan2(h0, r0), el = THREE.MathUtils.clamp(base + look.pitch, 0.03, 1.5);
    const x = boat.position.x, z = boat.position.z; this.at.set(damp(this.fresh ? x : this.at.x, x, 40, dt), damp(this.fresh ? boat.position.y + 0.75 : this.at.y, boat.position.y + 0.75, k, dt), damp(this.fresh ? z : this.at.z, z, 40, dt));
    const R = Math.hypot(r, h0 * look.zoom), dx = -Math.sin(a), dz = Math.cos(a), far = Math.cos(el) * R; let cut = 0, back = far;
    if (this.lake) {                                                                 // in at once, out again slowly
      const free = this.room(x, z, dx, dz, far), k = free / far; this.reach = this.fresh || k < this.reach ? damp(this.fresh ? k : this.reach, k, 9, dt) : damp(this.reach, k, 1.3, dt); back = this.reach * far; cut = THREE.MathUtils.clamp(1 - back / Math.min(far, 7), 0, 1);
    }
    v.set(this.at.x + dx * back, this.at.y + Math.sin(el) * R + cut * LIFT, this.at.z + dz * back);
    let floor = floorAt(v.x, v.z) + (this.view === 'waterline' ? 0.28 : 0.5);
    if (this.lake?.contact && v.y < LOW + 1) { const d = this.lake.contact(v.x + this.origin.x, v.z + this.origin.z, this.solid)?.d ?? this.solid.d, t = THREE.MathUtils.clamp((CLEAR - d) / CLEAR, 0, 1); floor += t * t * (3 - 2 * t) * LOW; }
    v.y = Math.max(v.y, floor); this.pos.y = this.fresh ? v.y : damp(this.pos.y, v.y, 6, dt); this.pos.y = Math.max(this.pos.y, floor - 0.12); c.position.set(v.x, this.pos.y, v.z);
    // a hand-held feel: slow drift plus a knock when the hull slams
    this.kickV += 1.5 * Math.max(0, state.slam - (this.lastSlam ?? 0)) - (this.kick * 90 + this.kickV * 9) * dt; this.kick += this.kickV * dt; this.lastSlam = state.slam; if (this.still?.matches) this.kick = this.kickV = 0; const s = this.still?.matches ? 0 : 0.0016 * Math.min(1.6, 0.4 + speed / 12), t = this.t;      // whoever asked for less motion gets a steady camera
    const on = cut * AIM; v.set(this.at.x + Math.sin(this.heading) * (this.view === 'chase' ? 1.6 : 0) - dx * on, this.at.y + (this.view === 'chase' ? SHORE_AIM : 0), this.at.z - Math.cos(this.heading) * (this.view === 'chase' ? 1.6 : 0) - dz * on); this.m.lookAt(c.position, v, this.up); c.quaternion.setFromRotationMatrix(this.m);
    this.e.set((Math.sin(t * 1.7) + Math.sin(t * 2.9 + 1)) * s + this.kick * 0.05, (Math.sin(t * 1.3 + 2) + Math.sin(t * 3.7)) * s, Math.sin(t * 1.1) * s * 1.5, 'YXZ'); this.q.setFromEuler(this.e); c.quaternion.multiply(this.q);
    this.fov((portrait ? f * 1.25 : f) + Math.min(7, speed * 0.3) + cut * WIDE, dt); c.near = 0.12; this.fresh = false;
  }
  fov(f, dt) { const c = this.camera; c.fov = this.fresh ? f : damp(c.fov, f, 2, dt); }
}
