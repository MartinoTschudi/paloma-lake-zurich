// Engine, sterndrive gearbox and propeller. Assumed: four-cylinder petrol, 115 hp at 4800 rpm (the size of a
// Volvo Penta AQ115 of 1972), 2:1 drive, 12.9 x 19.5 inch three-blade left-handed propeller.

const RHO = 1000, TAU = Math.PI * 2, RPM = 60 / TAU;

export const GEAR_RATIO = 1.95;
export const PROP_DIAMETER = 0.3277; // m, 12.9 inch
const PROP_PITCH = 0.495; // m, 19.5 inch
const PROP_BLADE_AREA = 0.55 * Math.PI / 4 * PROP_DIAMETER ** 2; // m2
const PROP_PHI = Math.atan(PROP_PITCH / (0.7 * Math.PI * PROP_DIAMETER)) + 0.025; // + camber: zero-lift line of the section
const PROP_INERTIA = 0.055; // kg m2 with entrained water and shafts
const ENGINE_INERTIA = 0.17; // kg m2, flywheel, crank and pistons
const GEAR_EFFICIENCY = 0.95;
const IDLE_RPM = 700;
const LIMIT_RPM = 5350;
const SHIFT_TIME = 0.28; // s, cable and dog clutch
const FULL = [[0, 60], [500, 120], [1000, 152], [1500, 170], [2000, 182], [2500, 190], [3000, 193], [3500, 191], [4000, 186], [4400, 179], [4800, 170.5], [5200, 155], [5600, 128], [6200, 40]];

export function fullTorque(rpm) { // N m at the flywheel, wide open
  if (rpm <= 0) return FULL[0][1];
  for (let i = 1; i < FULL.length; i++) {
    if (rpm < FULL[i][0]) {
      const a = FULL[i - 1], b = FULL[i];
      return a[1] + (b[1] - a[1]) * (rpm - a[0]) / (b[0] - a[0]);
    }
  }
  return 0;
}

// Thrust and torque of the propeller in open water from one blade section at 0.7 R. Works in all four quadrants
// (ahead, astern, crash stop, windmilling), which fitted KT/KQ polynomials do not. The lift curve carries the induced
// flow, and is matched to B-series values at P/D 1.5: KT(0) 0.56, KT zero at J 1.6, peak efficiency 0.68.
export function propeller(n, va, out) { // n in rev/s (+ ahead), va in m/s along the shaft
  const vt = 0.7 * Math.PI * PROP_DIAMETER * n, v2 = va * va + vt * vt, v = Math.sqrt(v2) + 1e-9;
  const dir = n >= 0 ? 1 : -1;
  // inflow angle in the frame of the blade's direction of rotation
  const cb = Math.abs(vt) / v, sb = va / v * dir;
  const alpha = PROP_PHI - Math.atan2(sb, cb);
  const s = Math.sin(alpha), back = dir > 0 ? 1 : 0.72; // blade sections run trailing edge first astern
  const cl = back * 1.95 * s * Math.cos(alpha * 0.5) / (1 + 1.7 * Math.abs(s));
  const cd = 0.017 + (dir > 0 ? 0 : 0.02) + 0.95 * s * s;
  const q = 0.5 * RHO * v2 * PROP_BLADE_AREA;
  out.thrust = dir * q * (cl * cb - cd * sb);
  out.torque = dir * q * (cl * sb + cd * cb) * 0.35 * PROP_DIAMETER; // resists rotation when it has the sign of n
  return out;
}

export class Propulsion {
  constructor() { this.out = { thrust: 0, torque: 0 }; this.reset(); }

  reset() {
    this.omegaE = IDLE_RPM / RPM; // rad/s
    this.omegaP = 0;
    this.angle = 0;
    this.gear = 0;
    this.locked = false;
    this.shift = 0;
    this.manifold = 0;
    this.governor = 0.05;
    this.torque = 0; this.load = 0; this.thrust = 0; this.shaftTorque = 0; this.slip = 0;
    this.cut = false;
  }

  // lever -1..1 (0.07 either side of centre is neutral), va = speed of the water along the shaft,
  // grip = share of the propeller's force that is left when it is partly out of the water or ventilated,
  // cavitation = 1 or less: thrust lost to it, which saves only part of the torque
  step(h, lever, running, va, grip, cavitation = 1) {
    const want = !running ? 0 : lever > 0.07 ? 1 : lever < -0.07 ? -1 : 0;
    if (want !== this.gear) {
      if (this.gear !== 0) { this.gear = 0; this.locked = false; this.shift = SHIFT_TIME; }
      this.shift -= h;
      if (this.shift <= 0 && (want === 0 || this.omegaE * RPM < 1600)) { this.gear = want; this.locked = false; this.shift = SHIFT_TIME; }
    }
    // The throttle only opens once the clutch is in, so shifting never howls.
    const open = this.gear === want && want !== 0 ? Math.max(0, Math.abs(lever) - 0.1) / 0.9 : 0;
    const rpm = this.omegaE * RPM;
    this.governor = Math.min(0.3, Math.max(0.012, this.governor + (IDLE_RPM - rpm) * 1.6e-4 * h));
    const area = Math.pow(open, 1.55) + Math.max(0, Math.min(0.4, this.governor + (IDLE_RPM - rpm) * 2.2e-4));
    const x = 1.28 * area * 4800 / Math.max(300, rpm), full = 1.28 * 4800 / Math.max(300, rpm);
    const fill = (x / Math.cbrt(1 + x * x * x)) / (full / Math.cbrt(1 + full * full * full));
    this.manifold += (Math.min(1, fill) - this.manifold) * (1 - Math.exp(-h / 0.07));
    if (rpm > LIMIT_RPM) this.cut = true; else if (rpm < LIMIT_RPM - 130) this.cut = false;
    const friction = 13 + 0.0045 * rpm;
    let te = running && !this.cut ? (fullTorque(rpm) + friction) * this.manifold - friction : -friction * 1.6;
    if (!running && this.omegaE <= 0) te = 0;
    const spin = this.omegaP / TAU;
    propeller(spin, va, this.out);
    const thrust = this.out.thrust * grip * cavitation, tq = this.out.torque * grip * (0.6 + 0.4 * cavitation);
    const drag = 0.6 * Math.sign(this.omegaP) * Math.min(1, Math.abs(this.omegaP)); // seals and bearings
    const ratio = GEAR_RATIO * this.gear;
    if (this.gear !== 0) {
      const inertia = ENGINE_INERTIA * ratio * ratio + PROP_INERTIA;
      if (!this.locked) {
        // Dog clutch with the rubber hub taking up the difference: a capped torque until the speeds meet.
        const slip = this.omegaE - this.omegaP * ratio;
        const reduced = 1 / (1 / ENGINE_INERTIA + ratio * ratio / PROP_INERTIA);
        const need = slip * reduced / h, tc = Math.max(-260, Math.min(260, need));
        this.omegaE = Math.max(20, this.omegaE + h * (te - tc) / ENGINE_INERTIA);
        this.omegaP += h * (tc * ratio - tq - drag) / PROP_INERTIA;
        if (Math.abs(need) <= 260) this.locked = true;
      }
      if (this.locked) {
        this.omegaP += h * (te * ratio * (te > 0 ? GEAR_EFFICIENCY : 1) - tq - drag) / inertia;
        this.omegaE = this.omegaP * ratio;
        if (this.omegaE < 25) { this.omegaE = 25; this.omegaP = 25 / ratio; }
      }
    } else {
      this.omegaE = Math.max(running ? 20 : 0, this.omegaE + h * te / ENGINE_INERTIA);
      // Semi-implicit: a freewheeling propeller follows the water within milliseconds.
      this.omegaP += h * (-tq - drag) / (PROP_INERTIA + h * Math.abs(tq) / (Math.abs(this.omegaP) + 1));
    }
    this.angle = (this.angle + this.omegaP * h) % TAU;
    this.torque = te;
    this.load = Math.max(0, Math.min(1, te / fullTorque(rpm)));
    this.thrust = thrust;
    this.shaftTorque = tq;
    const pitchSpeed = spin * PROP_PITCH;
    this.slip = Math.abs(pitchSpeed) > 0.5 ? Math.max(-1, Math.min(1, 1 - va / pitchSpeed)) : 0;
  }

  get rpm() { return this.omegaE * RPM; }
  get propRpm() { return this.omegaP * RPM; }
}
