// Boat dynamics: nonlinear strip theory for a planing hull with six degrees of freedom.
//
// Every cross-section of the hull is a half-wedge to port and one to starboard that push into the water passing
// through a plane fixed in the water (Zarnick 1978). A half-wedge with wetted panel length l carries the added mass
//   mu = k * pi/4 * rho * l^2   per metre of hull,
// and the force on it, along the panel's normal, is the rate of change of the momentum mu * Vn of that water,
//   N = D(mu Vn)/Dt + cross-flow drag + hydrostatic pressure,   D/Dt = d/dt + U d/dz.
// l grows by Wagner's pile-up until the chine is wet. Because each panel has its own normal, immersion and speed,
// lift, the righting moment, banking into a turn, the side force in a skid and the pitch and roll damping are all
// the same pressure. Pressure falls to zero at a dry transom (Garme 2005).
// The part of N proportional to acceleration goes into the mass matrix, and the parts that take energy out are
// treated implicitly, so a hard landing stays stable at 120 Hz.
//
// Boat axes: x starboard, y up, z aft; origin on the keel amidships. Roll is positive with starboard down,
// pitch positive with the bow up, heading clockwise from above.

import { makeStrips, PROFILE_POINTS as PP } from './strips.js';
import { OwnWave } from './ownwave.js';
import { Propulsion, PROP_DIAMETER } from './propulsion.js';
import { makePressure, fillPressure, makeEmitters, fillEmitters } from './outputs.js';

const G = 9.81, RHO = 1000, NU = 1.1e-6, RHO_AIR = 1.22;
const H = 1 / 120; // s, substep
const DEG = Math.PI / 180;
const SLOP = 5; // rad/s, water heaped against the transom slopping
const MEAN_STEP = 1 - Math.exp(-H / 0.35), PEAK_STEP = Math.exp(-H / 0.08), SLAM_STEP = Math.exp(-H / 0.22); // filters of the load, per substep

// Mass, estimated from the parts: hull and deck 450 kg, engine 190 at z 1.55, drive 45 at 2.35, fittings and glass 90,
// fuel 40, battery and gear 45, driver 80 at x 0.45 z -0.5, ropes, anchor and soaked carpet 60.
export const LOADING = {
  mass: 1000,
  cg: [-0.004, 0.48, 0.66], // battery, tank and anchor lie to port against the driver and the push of the propeller
  inertia: [1700, 1880, 400], // about x (pitch), y (yaw), z (roll), kg m2: radii of gyration 1.30, 1.37, 0.63 m
};

export const COEF = {
  addedMass: 0.98,      // k at zero deadrise
  deadrise: 1.88,       // loss of added mass with deadrise: k * (1 - this * beta / pi)
  crossflow: 1.03,      // drag of a panel moving into the water (Zarnick), times cos(deadrise)
  crossflowOut: 0.6,    // the same while it leaves the water
  sideDrag: 0.9,        // cross-flow drag of the immersed draught in sideslip
  rootArm: 0.36,        // how much further out than mid-panel the growth force acts
  share: 0.18,          // part of it that reaches across the keel
  grip: 1.9,            // sideways hold of keel strip and spray rails against a smooth wedge
  pull: 1,              // a panel turning away from the water holds on to it at most this much harder than it is pressed
  lean: 0.3,            // m above the keel: how high the hold of the draught on the water acts at speed, on strakes and chines
  leanFrom: 4, leanTo: 9, leanEnd: 26, // m/s where that begins and is complete; degrees of heel at which it is used up
  blowFrom: 3, blowRoom: 3, // boat weights: a blow up to the first is felt in full, none gets past the sum of both
  slipFrom: 0.55, slipRoom: 0.3, // g: what a wave can push her sideways in a blow. Up to the first it is felt in full, none gets past the sum
  digFrom: 0.28, digRoom: 0.15,  // g, the same for what holds her back
  spinFrom: 1.2, spinRoom: 0.8, spinStop: 0.7, // rad/s2, the same for what spins her; share of it for a blow against the turn she is in
  pileSpeed: 0.35,      // m/s of entry speed at which half the Wagner pile-up has formed
  blunt: 0.1,           // tan of the smallest deadrise that counts: air is trapped under a panel that lands flat
  transom: 0.175,       // Garme's length of the pressure drop ahead of a dry transom, in beams per Cv
  buoyancy: 0.62,       // share of the hydrostatic pressure left on the planing hull
  ownWave: 0.5,
  ownWaveSpeed: 4,      // m/s; above this the strips already hold the trough, which no longer springs back under the hull
  radiation: 520,       // N s/m per metre and side: waves made by heaving and rolling at rest
  roughness: 0.0007,    // added to ITTC-57: fifty-year-old antifouling
  sprayDrag: 0.5,       // share of Savitsky's whisker-spray drag that the spray rails do not remove
  legDrag: 0.0023,      // m2, Cd*A of the drive leg below the hull
  legArea: 0.11,        // m2, lateral
  plateLift: 0.13,      // m2, area times lift slope of plate and gearcase
  plateAt: 0.07,        // rad, trim at which it neither lifts nor presses
  crewDamp: 1000,       // N s m/rad, and
  crewRight: 4000,      // N m: see where they are used
  crewBow: 1500, crewBowDamp: 500, // N m and N s m/rad: two or three people throwing their weight half a metre forward as the bow stands up
  trimTab: 0.01,        // rad, the little fin under the plate, set so that she tracks straight at a fast cruise
  walk: 0.008,          // sideways push of the propeller ahead, per thrust
  walkAstern: 0.02,     // and astern
  helmMost: 0.06,       // hands off the keys: share of the wheel the helmsman uses to keep his course,
  helmHold: 0.6, helmDamp: 0.35, // per radian off it and per rad/s of turning
  helmGive: 0.35,       // rad off course beyond which he takes the new one
  heap: 0.9,            // height of the water piled against the transom going astern, in stagnation heights
  wall: 1.1,            // drag coefficient of the transom going astern
  edge: 0.45,           // suction behind its lower edge, per stagnation pressure, over 0.7 m
  astern: 0.8,          // share of the thrust astern that moves the boat: the race strikes leg and transom
  legLift: 2.4,         // per rad, aspect ratio about 1.6 with the anti-ventilation plate as an end plate
};

const STEER_MAX = 25 * DEG, WHEEL_MAX = 1.5 * 2 * Math.PI; // the owner's boat: 1.5 turns each way = 25 degrees
const HOLD_FAST = 0.7; // share of the full wheel a hand can hold against the water at speed
const TILT_MAX = 18 * DEG; // trim out; 0 = in = leg vertical, which already points the shaft 3 degrees under the keel line
const PIVOT_Y = 0.56, PIVOT_Z = 2.265, HUB_DY = -0.67, HUB_DZ = 0.27, STEER_Z = 2.269;

// The water is read once per frame on three lines fore and aft, laid out in the boat's plan axes. Slopes are read with the
// heights, so a cubic between rows a metre apart follows the waves more closely than straight lines between twice the rows.
const SIDE_X = 0.6; // m, port and starboard line
const ROWS = 7, ROW_STEP = 0.97, WZ0 = -2.9, FINE = 4, FR = (ROWS - 1) * FINE + 1, FSTEP = ROW_STEP / FINE; // rows read, and rows laid between them for the substeps
const REST_X = 1.6; // m from the middle to where reset() looks at the water fore and aft
const HALF = 0.42; // m, where each side of the bottom feels the motion of the water
const GZ = 14, GDZ = 0.5, GZ0 = -3.35, PROBE_TIME = 1.5, PROBE_X = 1.5; // rows of the wake probe; s, its high-pass; m, where it is read beside the hull
const HERMITE = new Float64Array(FINE * 4), CUBIC = new Float64Array(FINE * 4); // weights of (h0, slope0, h1, slope1) and of four values in a row
for (let q = 0; q < FINE; q++) {
  const t = q / FINE, t2 = t * t, t3 = t2 * t;
  HERMITE.set([2 * t3 - 3 * t2 + 1, (t3 - 2 * t2 + t) * ROW_STEP, 3 * t2 - 2 * t3, (t3 - t2) * ROW_STEP], q * 4);
  CUBIC.set([(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2], q * 4);
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const excess = (v, from, room) => (v <= from ? 0 : v - from - room * (1 - Math.exp((from - v) / room))); // what lies above a limit that is reached softly
// integrals of clip(f, 0..1) powers, for exact averages over a cell in which f runs linearly
const I0 = (f) => (f < 1 ? 0 : f - 1);                                  // of [f > 1]
const I1 = (f) => (f < 0 ? 0 : f < 1 ? 0.5 * f * f : 0.5);              // of f [0 < f < 1]
const IC = (f) => (f < 0 ? 0 : f < 1 ? 0.5 * f * f : f - 0.5);          // of clip(f)
const I2 = (f) => (f < 0 ? 0 : f < 1 ? f * f * f / 3 : f - 2 / 3);      // of clip(f)^2


// The 6x6 system M x = b, upper triangle. A force f along the unit direction n at the arm r acts on the generalised
// direction a = (n, r x n); m is the mass, or the damping times the step, that goes with it.
function add6(M, b, a0, a1, a2, a3, a4, a5, m, f) {
  b[0] += f * a0; b[1] += f * a1; b[2] += f * a2; b[3] += f * a3; b[4] += f * a4; b[5] += f * a5;
  let q = m * a0; M[0] += q * a0; M[1] += q * a1; M[2] += q * a2; M[3] += q * a3; M[4] += q * a4; M[5] += q * a5;
  q = m * a1; M[7] += q * a1; M[8] += q * a2; M[9] += q * a3; M[10] += q * a4; M[11] += q * a5;
  q = m * a2; M[14] += q * a2; M[15] += q * a3; M[16] += q * a4; M[17] += q * a5;
  q = m * a3; M[21] += q * a3; M[22] += q * a4; M[23] += q * a5;
  q = m * a4; M[28] += q * a4; M[29] += q * a5; M[35] += m * a5 * a5;
}
// The same for a drag c * V taken implicitly, along the boat's x or z axis only.
function dragX(M, b, c, V, ry, rz) {
  const f = c * V, h = H * c; b[0] += f; b[4] += rz * f; b[5] -= ry * f;
  M[0] += h; M[4] += h * rz; M[5] -= h * ry; M[28] += h * rz * rz; M[29] -= h * rz * ry; M[35] += h * ry * ry;
}
function dragZ(M, b, c, V, rx, ry) {
  const f = c * V, h = H * c; b[2] += f; b[3] += ry * f; b[4] -= rx * f;
  M[14] += h; M[15] += h * ry; M[16] -= h * rx; M[21] += h * ry * ry; M[22] -= h * ry * rx; M[28] += h * rx * rx;
}
// drag c * V along any direction n at the arm r
function drag6(M, b, nx, ny, nz, rx, ry, rz, c, V) { add6(M, b, nx, ny, nz, ry * nz - rz * ny, rz * nx - rx * nz, rx * ny - ry * nx, H * c, c * V); }
function push(b, fx, fy, fz, rx, ry, rz) {
  b[0] += fx; b[1] += fy; b[2] += fz; b[3] += ry * fz - rz * fy; b[4] += rz * fx - rx * fz; b[5] += rx * fy - ry * fx;
}

export class BoatPhysics {
  constructor(hull, opts = {}) {
    this.opts = opts;
    this.coef = { ...COEF, ...(opts.coef || {}) };
    const load = { ...LOADING, ...(opts.loading || {}) };
    this.mass = load.mass; this.cg = [...load.cg]; this.inertia = [...load.inertia];
    this.symmetric = !!opts.symmetric; // for tests: no driver offset, no propeller torque
    if (this.symmetric) this.cg[0] = 0;
    this.appendages = opts.appendages !== false;
    this.tow = opts.tow || null; // for tests: {speed} held by a horizontal force through the centre of gravity

    const s = this.strips = makeStrips(hull), n = s.n, nc = n - 1;
    this.n = n; this.nc = nc;
    this.beam = 2 * Math.max(...s.xc);
    this.ownWave = new OwnWave(this.beam * 0.9);

    // Geometry of each cell between two stations.
    const A = () => new Float64Array(nc), N2 = () => new Float64Array(n * 2), C2 = () => new Float64Array(nc * 2);
    this.cz = A(); this.cxc = A(); this.csin = A(); this.ccos = A(); this.cLp = A(); this.cLpz = A(); this.cyk = A(); this.cyc = A();
    this.cykz = A(); this.ctanz = A(); this.cs = A(); this.cc = A(); this.csw = A(); this.csz = A(); this.csL = A();
    for (let j = 0; j < nc; j++) {
      const m = (a) => 0.5 * (a[j] + a[j + 1]);
      this.cz[j] = m(s.z); this.cxc[j] = m(s.xc); this.cyk[j] = m(s.yk); this.cyc[j] = m(s.yc); this.cykz[j] = m(s.ykz);
      const xc = this.cxc[j], t = (this.cyc[j] - this.cyk[j]) / xc, c = 1 / Math.sqrt(1 + t * t);
      this.csin[j] = t * c; this.ccos[j] = c; this.cLp[j] = xc / c;
      this.cLpz[j] = m(s.xcz) / c;
      this.ctanz[j] = ((s.yc[j + 1] - s.yk[j + 1]) / s.xc[j + 1] - (s.yc[j] - s.yk[j]) / s.xc[j]) / s.dz;
      const w = Math.max(0.01, m(s.xs) - xc), hh = Math.max(0.05, m(s.ys) - this.cyc[j]), L = Math.hypot(w, hh);
      this.cs[j] = hh / L; this.cc[j] = w / L; this.csL[j] = L; this.csw[j] = w;
      this.csz[j] = m(s.ycz) - m(s.xcz) * hh / w;
      if (w < 0.05) this.csz[j] = 0; // a wall-sided cell: its slope along the hull is not measurable
    }
    this.a = new Float64Array(n); this.m = N2(); this.f = N2(); this.area = N2(); this.ax = N2(); this.ay = N2(); this.dc = N2(); this.first = new Uint8Array(n * 2);
    this.vn = C2(); this.nx = C2(); this.ny = C2(); this.nz = C2(); this.xm = C2(); this.wx = C2(); this.wy = C2(); this.wz = C2();
    this.dwx = C2(); this.F1 = C2(); this.F2 = C2(); this.FC = C2(); this.F0 = C2();
    this.mu = C2(); this.growth = C2(); this.growthV = C2(); this.growthY = C2(); this.damp = C2(); this.extra = C2(); this.vup = C2();
    this.vLoad = C2(); this.dynLoad = C2(); this.hydLoad = C2(); // vertical loads: last substep, and frame means
    this.sumDyn = C2(); this.sumHyd = C2(); this.rootSpeed = C2(); this.ry = C2(); this.growthJ = new Float64Array(nc * 8);
    this.ctr = A(); this.own = new Float64Array(n);
    this.groupLoad = new Float64Array(12); this.groupZ = new Float64Array(12);

    // Water: as read (three lines of rows), laid out finely for the substeps, and turned into boat axes for one substep.
    const raw = () => new Float64Array(3 * ROWS), fine = (lines) => new Float64Array(lines * FR);
    this.rH = raw(); this.rHt = raw(); this.rSa = raw(); this.rSl = raw(); this.rSx = raw(); this.rSz = raw(); this.rVx = raw(); this.rVy = raw(); this.rVz = raw(); this.rAy = raw(); this.rOld = raw();
    this.fH = fine(3); this.fHt = fine(3); this.fSl = fine(3); this.fSx = fine(3); this.fSz = fine(3); this.fVx = fine(3); this.fVy = fine(3); this.fVz = fine(3); this.fAy = fine(3);
    this.sH = fine(3); this.sV = new Float64Array(6 * 2 * FR); // level; velocity and acceleration to port and starboard
    this.wakeH = new Float64Array(GZ * 2); this.wakeV = new Float64Array(GZ * 2); this.wakeMean = new Float64Array(GZ * 2); this.wakeWas = new Float64Array(GZ * 2); this.wakeRaw = new Float64Array(GZ * 2); // port, starboard
    this.sample = { h: 0, vx: 0, vy: 0, vz: 0, sx: 0, sz: 0 };
    this.probeOut = { h: 0, vy: 0 };

    this.pos = new Float64Array(3); this.q = new Float64Array(4); this.v = new Float64Array(3); this.w = new Float64Array(3);
    this.pPos = new Float64Array(3); this.pQ = new Float64Array(4); this.pV = new Float64Array(3); this.pW = new Float64Array(3);
    this.R = new Float64Array(9); this.M = new Float64Array(36); this.b = new Float64Array(6); this.acc = new Float64Array(6);
    this.accSum = new Float64Array(3);
    this.drive = new Propulsion();
    this.propHub = [0, PIVOT_Y + HUB_DY, PIVOT_Z + HUB_DZ]; this.propDepth = 0; this.delta = 0; // in boat axes, for the spray
    this.pressure = makePressure();
    this.state = {
      pos: [0, 0, 0], quat: [0, 0, 0, 1], vel: [0, 0, 0], omega: [0, 0, 0], heading: 0, pitch: 0, roll: 0, speed: 0, speedOverGround: 0,
      accel: [0, 0, 0], throttle: 0, steerWheel: 0, driveAngle: 0, driveTilt: 0, rpm: 0, engineTorque: 0, engineLoad: 0, gear: 0,
      propAngle: 0, propRpm: 0, thrust: 0, slip: 0, ventilation: 0, slam: 0, slamForce: 0, wettedLength: 0, froude: 0, onPlane: 0, airborne: false,
    };
    this.emitters = makeEmitters();
    this.rest = this._restAttitude();
    this.reset({ x: 0, z: 0, heading: 0 });
  }

  // Height and pitch at which the loaded hull floats, from the same section areas the solver uses.
  _restAttitude() {
    let y = -0.35, pitch = 0.03;
    const weight = this.mass * G, eval6 = (yy, p) => {
      this._pose(0, yy, 0, 0, p, 0);
      this.a.fill(0); this.own.fill(0);
      let V = 0, Mz = 0;
      const R = this.R;
      for (let i = 0; i < this.n; i++) {
        const rz = this.strips.z[i] - this.cg[2];
        this.a[i] = this.cg[1] + (-this.pos[1] - R[5] * rz) / R[4];
        this.m[i * 2] = this.m[i * 2 + 1] = 0;
        this._section(i, 0); this._section(i, 1);
      }
      for (let j = 0; j < this.nc; j++) for (let k = 0; k < 2; k++) {
        const A = 0.5 * (this.area[j * 2 + k] + this.area[j * 2 + 2 + k]) * this.strips.dz;
        const yb = 0.5 * (this.ay[j * 2 + k] + this.ay[j * 2 + 2 + k]) * this.strips.dz / Math.max(1e-9, A);
        V += A;
        // horizontal arm in the world, along the heading
        Mz += A * (R[8] * (this.cz[j] - this.cg[2]) + R[7] * (yb - this.cg[1]));
      }
      return [RHO * G * V - weight, RHO * G * Mz];
    };
    for (let it = 0; it < 40; it++) {
      const f0 = eval6(y, pitch), fy = eval6(y + 1e-4, pitch), fp = eval6(y, pitch + 1e-4);
      const a = (fy[0] - f0[0]) / 1e-4, b = (fp[0] - f0[0]) / 1e-4, c = (fy[1] - f0[1]) / 1e-4, d = (fp[1] - f0[1]) / 1e-4, det = a * d - b * c;
      const dy = (f0[0] * d - f0[1] * b) / det, dp = (a * f0[1] - c * f0[0]) / det;
      y -= clamp(dy, -0.05, 0.05); pitch -= clamp(dp, -0.03, 0.03);
      if (Math.abs(dy) + Math.abs(dp) < 1e-9) break;
    }
    return { y, pitch }; // y of the centre of gravity
  }

  _pose(x, y, z, heading, pitch, roll) {
    this.pos[0] = x; this.pos[1] = y; this.pos[2] = z;
    const ch = Math.cos(-heading / 2), sh = Math.sin(-heading / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cr = Math.cos(-roll / 2), sr = Math.sin(-roll / 2);
    // q = yaw(y) * pitch(x) * roll(z)
    const ax = ch * sp, ay = sh * cp, az = -sh * sp, aw = ch * cp;
    this.q[0] = ax * cr + ay * sr; this.q[1] = ay * cr - ax * sr; this.q[2] = az * cr + aw * sr; this.q[3] = aw * cr - az * sr;
    this._matrix(this.q, this.R);
  }

  _matrix(q, R) {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - z * w); R[2] = 2 * (x * z + y * w);
    R[3] = 2 * (x * y + z * w); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - x * w);
    R[6] = 2 * (x * z - y * w); R[7] = 2 * (y * z + x * w); R[8] = 1 - 2 * (x * x + y * y);
  }

  // Puts the boat down at rest on the water. With water, the object step() reads (anything with sample(x, z, out)), she
  // lies on the wave that is there now, with its slope and its motion; without it on a level sea at y = 0.
  reset({ x = 0, z = 0, heading = 0, speed = 0, water = null } = {}) {
    const R = this.R, cg = this.cg, sh = Math.sin(heading), ch = Math.cos(heading), s = this.sample; // forward = (sh, -ch), starboard = (ch, sh)
    let h = 0, ahead = 0, across = 0, u = 0, up = 0, w = 0, nod = 0, sway = 0;
    if (water) { // the plane through the water under bow, stern and both chines
      const look = (f, r) => { water.sample(x + f * sh + r * ch, z - f * ch + r * sh, s); u += s.vx / 4; w += s.vz / 4; h += s.h / 4; up += s.vy / 4; return s.h; };
      const bow = look(REST_X, 0), vb = s.vy, stern = look(-REST_X, 0), vs = s.vy, stb = look(0, SIDE_X), vr = s.vy, port = look(0, -SIDE_X), vp = s.vy;
      ahead = (bow - stern) / (2 * REST_X); across = (stb - port) / (2 * SIDE_X); nod = (vb - vs) / (2 * REST_X); sway = (vr - vp) / (2 * SIDE_X);
      if (!Number.isFinite(h + ahead + across + u + up + w + nod + sway)) h = ahead = across = u = up = w = nod = sway = 0;
    }
    this._pose(0, 0, 0, heading, this.rest.pitch + Math.atan(ahead), -Math.atan(across));
    const ox = R[0] * cg[0] + R[1] * cg[1] + R[2] * cg[2], oz = R[6] * cg[0] + R[7] * cg[1] + R[8] * cg[2];
    this.pos[0] = x + ox; this.pos[2] = z + oz; this.pos[1] = h + ahead * (ox * sh - oz * ch) + across * (ox * ch + oz * sh) + this.rest.y;
    const vx = u + speed * sh, vz = w - speed * ch, vy = up + ahead * speed;
    for (let i = 0; i < 3; i++) this.v[i] = R[i] * vx + R[3 + i] * vy + R[6 + i] * vz;
    this.w[0] = nod; this.w[1] = 0; this.w[2] = sway;
    this.pPos.set(this.pos); this.pQ.set(this.q); this.pV.set(this.v); this.pW.set(this.w);
    this.time = 0; this.leftover = 0; this.fresh = true; this.tick = 0; this.state.onPlane = 0; this.transomDry = 0; this.transomDraft = 0; this.airborne = false;
    this.F0.fill(0); this.F1.fill(0); this.FC.fill(0); this.f.fill(-1); this.vup.fill(0); this.a.fill(-1); for (const e of this.emitters) e.q = e.out = e.fwd = e.up = 0;
    this.rootZ = 0; this.heap = 0; this.heapRate = 0;
    this.lever = 0; this.course = NaN; this.wheel = 0; this.wheelRate = 0; this.tilt = 0; this.vent = 0; this.grip = 1;
    this.slam = 0; this.slamPeak = 0; this.dynMean = 0; this.towForce = 0; this.gearLift = 0; this.over = 0; this.towInt = 0; this.waterU = speed;
    this.own.fill(0); this.vn.fill(0); this.vLoad.fill(0); this.sumDyn.fill(0); this.sumHyd.fill(0); this.dynLoad.fill(0); this.hydLoad.fill(0);
    this.acc.fill(0); this.accSum.fill(0); this.wakeH.fill(0); this.wakeV.fill(0); this.probeWas = false; this.probeLeft = 0;
    this.wetLen = 4; this.wetArea = 5;
    this.drive.reset();
    this._publish(1 / 60, 0);
  }

  // ---- water around the hull, read once per frame ----

  _readWater(dt, water, probe) {
    const R = this.R, hx = -R[2], hz = -R[8], hl = Math.hypot(hx, hz) || 1;
    const sh = hx / hl, ch = -hz / hl; // sin and cos of the heading
    // Origin of the boat, half a frame ahead of where the frame starts.
    const cg = this.cg, vx = R[0] * this.v[0] + R[1] * this.v[1] + R[2] * this.v[2], vz = R[6] * this.v[0] + R[7] * this.v[1] + R[8] * this.v[2];
    const ox = this.pos[0] - (R[0] * cg[0] + R[1] * cg[1] + R[2] * cg[2]) + vx * dt / 2, oz = this.pos[2] - (R[6] * cg[0] + R[7] * cg[1] + R[8] * cg[2]) + vz * dt / 2;
    const jump = this.fresh || Math.hypot(ox - this.gox, oz - this.goz) > 3 + 60 * dt;
    this.gox = ox; this.goz = oz; this.gsh = sh; this.gch = ch;
    const s = this.sample, rate = 1 / Math.max(dt, 1e-3), blend = 1 - Math.exp(-dt / 0.05), useProbe = !!(probe && probe.ready);
    this._readProbe(dt, probe, useProbe, jump || !this.probeWas, (vx * hx + vz * hz) / hl);
    this.probeOn = this.probeLeft >= 1e-3;
    const W = this.wakeH, V = this.wakeV, keepAy = jump ? 0 : 1;
    for (let l = 0; l < 3; l++) {
      const lx = (l - 1) * SIDE_X, t = 0.5 + 0.5 * lx / PROBE_X;
      for (let r = 0; r < ROWS; r++) {
        const k = l * ROWS + r, lz = WZ0 + r * ROW_STEP;
        water.sample(ox + lx * ch - lz * sh, oz + lx * sh + lz * ch, s);
        let h = s.h, across = s.sx * ch + s.sz * sh, down = s.sz * ch - s.sx * sh, rise = 0;
        if (this.probeOn) { // old wakes on top, straight between the two sides
          const f = (lz - GZ0) / GDZ, i = f | 0, u = f - i, p = i * 2, up = Math.max(0, i - 1) * 2, dn = Math.min(GZ - 1, i + 2) * 2;
          const hp = W[p] * (1 - u) + W[p + 2] * u, hs = W[p + 1] * (1 - u) + W[p + 3] * u;
          h += hp * (1 - t) + hs * t; across += (hs - hp) / (2 * PROBE_X); down += ((W[dn] - W[up]) * (1 - t) + (W[dn + 1] - W[up + 1]) * t) / ((dn - up) / 2 * GDZ);
          rise = (V[p] * (1 - u) + V[p + 2] * u) * (1 - t) + (V[p + 1] * (1 - u) + V[p + 3] * u) * t;
        }
        const vy = s.vy + rise;
        this.rAy[k] = keepAy * (this.rAy[k] + (clamp((vy - this.rOld[k]) * rate, -15, 15) - this.rAy[k]) * blend); this.rOld[k] = vy;
        this.rH[k] = h; this.rHt[k] = s.vy - s.vx * s.sx - s.vz * s.sz + rise; this.rSa[k] = down; this.rSl[k] = across;
        this.rSx[k] = across * ch - down * sh; this.rSz[k] = across * sh + down * ch; this.rVx[k] = s.vx; this.rVy[k] = vy; this.rVz[k] = s.vz;
      }
    }
    this._lay(this.rH, this.fH, this.rSa); this._lay(this.rHt, this.fHt); this._lay(this.rSl, this.fSl); this._lay(this.rSx, this.fSx); this._lay(this.rSz, this.fSz);
    this._lay(this.rVx, this.fVx); this._lay(this.rVy, this.fVy); this._lay(this.rVz, this.fVz); this._lay(this.rAy, this.fAy);
    this.probeWas = useProbe; this.fresh = false;
  }

  // Lays FINE - 1 rows between each two that were read: by height and slope where the slope is known, else a cubic through four rows.
  _lay(from, to, slope) {
    for (let l = 0; l < 3; l++) {
      const o = l * ROWS, p = l * FR;
      for (let r = 0; r < ROWS - 1; r++) {
        const a = o + r, v0 = from[a], v1 = from[a + 1], w0 = slope ? slope[a] : from[r ? a - 1 : a], w1 = slope ? slope[a + 1] : from[r < ROWS - 2 ? a + 2 : a + 1], d = p + r * FINE;
        to[d] = v0;
        if (slope) for (let q = 1; q < FINE; q++) to[d + q] = HERMITE[q * 4] * v0 + HERMITE[q * 4 + 1] * w0 + HERMITE[q * 4 + 2] * v1 + HERMITE[q * 4 + 3] * w1;
        else for (let q = 1; q < FINE; q++) to[d + q] = CUBIC[q * 4] * w0 + CUBIC[q * 4 + 1] * v0 + CUBIC[q * 4 + 2] * v1 + CUBIC[q * 4 + 3] * w1;
      }
      to[p + FR - 1] = from[o + ROWS - 1];
    }
  }

  // Old wakes, from the wake solver. It is read beside the hull and carried straight across: under the hull its surface
  // is the boat's own footprint, not a wave. What is left of the boat's own steady waves, which the strip forces already
  // contain, is taken out by a high-pass in the boat's frame: waves met on the way pass it.
  _readProbe(dt, probe, use, start, ahead) { // ahead: speed over the ground along the heading, m/s
    const W = this.wakeH, V = this.wakeV, mean = this.wakeMean, was = this.wakeWas, raw = this.wakeRaw, p = this.probeOut, keep = Math.exp(-dt / PROBE_TIME), blend = 1 - Math.exp(-dt / 0.05);
    this.probeLeft = use ? 1 : (this.probeLeft || 0) * keep; if (!use && this.probeLeft < 1e-3) return;
    if (use) for (let i = 0; i < GZ * 2; i++) {
      p.h = 0; p.vy = 0;
      probe.sample(i & 1 ? PROBE_X : -PROBE_X, GZ0 + (i >> 1) * GDZ, p);
      raw[i] = Number.isFinite(p.h) ? p.h : mean[i];
    }
    for (let i = 0; i < GZ * 2; i++) {
      was[i] = W[i];
      if (!use) { W[i] *= keep; V[i] *= keep; continue; }
      // ripples shorter than about a metre do not move a boat of this size
      const h = 0.25 * raw[i < 2 ? i : i - 2] + 0.5 * raw[i] + 0.25 * raw[i >= GZ * 2 - 2 ? i : i + 2];
      if (start) mean[i] = h; else mean[i] += (h - mean[i]) * (1 - keep);
      W[i] = clamp(h - mean[i], -0.6, 0.6);
    }
    if (!use) return;
    for (let i = 0; i < GZ * 2; i++) {
      // rise at a fixed place in the water: change seen from the boat, less what she drives through
      const up = i < 2 ? i : i - 2, dn = i >= GZ * 2 - 2 ? i : i + 2, slope = (W[dn] - W[up]) / ((dn - up) / 2 * GDZ);
      const v = clamp((W[i] - was[i]) / Math.max(dt, 1e-3) + ahead * slope, -3, 3);
      V[i] = start ? 0 : V[i] + (v - V[i]) * blend;
    }
  }

  _mid(g, lz) { // on the centreline, straight between the fine rows
    let f = (lz - WZ0) / FSTEP; f = f < 0 ? 0 : f > FR - 1.0001 ? FR - 1.0001 : f;
    const i = f | 0; return g[FR + i] + (g[FR + i + 1] - g[FR + i]) * (f - i);
  }

  // Immersed area of one half-section below the line y = a + m x, its first moments, and at the transom the
  // pressure on it. x outwards.
  _section(i, k) {
    const a = this.a[i], m = this.m[i * 2 + k], px = this.strips.px, py = this.strips.py, o = i * PP;
    let A = 0, Mx = 0, My = 0, T = 0, Ty = 0;
    let x0 = px[o], y0 = py[o], e0 = a + m * x0 - y0;
    for (let p = 1; p < PP; p++) {
      const x1 = px[o + p], y1 = py[o + p], e1 = a + m * x1 - y1;
      if (e0 > 0 || e1 > 0) {
        let xa = x0, ya = y0, ea = e0, xb = x1, yb = y1, eb = e1;
        if (e0 < 0) { const t = e0 / (e0 - e1); xa = x0 + (x1 - x0) * t; ya = y0 + (y1 - y0) * t; ea = 0; }
        else if (e1 < 0) { const t = e0 / (e0 - e1); xb = x0 + (x1 - x0) * t; yb = y0 + (y1 - y0) * t; eb = 0; }
        const dx = xb - xa, em = 0.5 * (ea + eb), ym = 0.5 * (ya + yb);
        A += dx * em;
        Mx += dx * (xa * (2 * ea + eb) + xb * (ea + 2 * eb)) / 6;
        My += dx * (ea * (ya + ea / 2) + 4 * em * (ym + em / 2) + eb * (yb + eb / 2)) / 6;
        if (i === this.n - 1) {
          T += dx * (ea * ea + 4 * em * em + eb * eb) / 12;
          Ty += dx * (ea * ea * (ya + ea / 3) + 4 * em * em * (ym + em / 3) + eb * eb * (yb + eb / 3)) / 12;
        }
      }
      x0 = x1; y0 = y1; e0 = e1;
    }
    const j = i * 2 + k;
    this.area[j] = A > 0 ? A : 0; this.ax[j] = A > 0 ? Mx : 0; this.ay[j] = A > 0 ? My : 0;
    if (i === this.n - 1) { if (k === 0) { this.tA = 0; this.tY = 0; } this.tA += T; this.tY += Ty; }
  }

  // ---- one substep; ts <= 0 is the time relative to the water samples ----

  _substep(ts, controls, wind) {
    const S = this.strips, C = this.coef, n = this.n, nc = this.nc, dz = S.dz, R = this.R, v = this.v, w = this.w, M = this.M, b = this.b;
    const cg0 = this.cg[0], cg1 = this.cg[1], cg2 = this.cg[2], w0 = w[0], w1 = w[1], w2 = w[2];
    this._matrix(this.q, R);
    M.fill(0); b.fill(0);
    const R0 = R[0], R1 = R[1], R2 = R[2], R3 = R[3], R4 = R[4], R5 = R[5], R6 = R[6], R7 = R[7], R8 = R[8];

    // boat axes seen in the axes of the sample lines
    const ch = this.gch, sh = this.gsh;
    const b00 = R0 * ch + R6 * sh, b01 = R1 * ch + R7 * sh, b02 = R2 * ch + R8 * sh;
    const b20 = -R0 * sh + R6 * ch, b21 = -R1 * sh + R7 * ch, b22 = -R2 * sh + R8 * ch;
    const cx = (this.pos[0] - this.gox) * ch + (this.pos[2] - this.goz) * sh, cz = -(this.pos[0] - this.gox) * sh + (this.pos[2] - this.goz) * ch;
    const r11 = Math.max(0.25, R4);

    // ---- the water at this moment: level on the three lines, motion of the water in boat axes to port and starboard ----
    const sH = this.sH, sV = this.sV, fH = this.fH, fHt = this.fHt, fSl = this.fSl, fSx = this.fSx, fSz = this.fSz, fVx = this.fVx, fVy = this.fVy, fVz = this.fVz, fAy = this.fAy;
    for (let i = 0; i < 3 * FR; i++) sH[i] = fH[i] + ts * fHt[i];
    const out = HALF / SIDE_X, mid = 1 - out;
    for (let k = 0; k < 2; k++) for (let r = 0; r < FR; r++) {
      const c = FR + r, e = k * 2 * FR + r, o = (k * FR + r) * 6;
      // Along a free surface the water accelerates down the slope.
      const ax = -G * (fSx[c] * mid + fSx[e] * out), ay = fAy[c] * mid + fAy[e] * out, az = -G * (fSz[c] * mid + fSz[e] * out);
      const x = fVx[c] * mid + fVx[e] * out + ts * ax, y = fVy[c] * mid + fVy[e] * out + ts * ay, z = fVz[c] * mid + fVz[e] * out + ts * az;
      sV[o] = R0 * x + R3 * y + R6 * z; sV[o + 1] = R1 * x + R4 * y + R7 * z; sV[o + 2] = R2 * x + R5 * y + R8 * z;
      sV[o + 3] = R0 * ax + R3 * ay + R6 * az; sV[o + 4] = R1 * ax + R4 * ay + R7 * az; sV[o + 5] = R2 * ax + R5 * ay + R8 * az;
    }

    // Water speed past the hull, taken around the centre of gravity.
    const U = R2 * this._mid(fVx, cz) + R5 * this._mid(fVy, cz) + R8 * this._mid(fVz, cz) - v[2], Uf = Math.max(0, U);
    this.waterU = U;
    const Cv = Uf / Math.sqrt(G * this.beam), planing = smooth(0.9, 2.2, Cv);

    if (this.tick % 4 === 0) this._ownWave(4 * H, Uf);

    // ---- nodes: water level, immersion, wetted share of the bottom ----
    const yRef = 0.3 - cg1, eps = 0.004, aN = this.a, mN = this.m, fN = this.f, dcN = this.dc, own = this.own, vn = this.vn, first = this.first;
    const x0 = cx + b01 * yRef - b00 * cg0, z0 = cz + b21 * yRef - b20 * cg0, tip = SIDE_X * (1 - b00), pile2 = C.pileSpeed * C.pileSpeed;
    for (let i = 0; i < n; i++) {
      const rz = S.z[i] - cg2, off = x0 + b02 * rz;
      let q = (z0 + b22 * rz - WZ0) / FSTEP; q = q < 0 ? 0 : q > FR - 1.0001 ? FR - 1.0001 : q;
      const r = q | 0, t = q - r, u = 1 - t, c = FR + r, e = 2 * FR + r;
      const hc = sH[c] * u + sH[c + 1] * t + (fSl[c] * u + fSl[c + 1] * t) * off + own[i];
      const hp = sH[r] * u + sH[r + 1] * t + (fSl[r] * u + fSl[r + 1] * t) * (off + tip) + own[i];
      const hs = sH[e] * u + sH[e + 1] * t + (fSl[e] * u + fSl[e + 1] * t) * (off - tip) + own[i];
      const a = cg1 + (hc - this.pos[1] + R3 * cg0 - R5 * rz) / r11;
      aN[i] = a;
      mN[i * 2] = clamp(((hp - hc) / SIDE_X + R3) / r11, -4, 4); mN[i * 2 + 1] = clamp(((hs - hc) / SIDE_X - R3) / r11, -4, 4);
      const xc = S.xc[i], dk = a - S.yk[i], jc = i < nc ? i : nc - 1;
      for (let k = 0; k < 2; k++) { // 0 = port, 1 = starboard
        const o = i * 2 + k, dc = a + mN[o] * xc - S.yc[i], span = dk - dc, rise = Math.abs(span);
        dcN[o] = dc;
        const vv = vn[jc * 2 + k], pile = vv > 0 ? vv * vv / (vv * vv + pile2) : 0;
        const cpu = pile > 0 ? 1 + pile * (Math.PI / 2 - Math.atan(rise / xc) * (1 - 2 / Math.PI) - 1) : 1;
        // Keel first as a rule; chine first when the panel is heeled past its own deadrise.
        first[o] = span < 0 ? 1 : 0;
        fN[o] = clamp(cpu * (span < 0 ? dc : dk) / Math.max(rise, C.blunt * xc + eps), -30, 30);
        this._section(i, k);
      }
    }
    const nT = n - 1, draftT = Math.max(0, aN[nT] - S.yk[nT]);
    const dry = draftT > 0 ? smooth(1.0, 3.0, Uf / Math.sqrt(G * Math.max(0.03, draftT))) : 1;
    this.transomDry = dry; this.transomDraft = draftT;

    // ---- cells, first pass: normals, speeds of the panels against the water ----
    let wetArea = 0, keelLen = 0, chineLen = 0;
    const cF1 = this.F1, cF2 = this.F2, cFC = this.FC, cF0 = this.F0, cxm = this.xm, cnx = this.nx, cny = this.ny, cnz = this.nz, cwx = this.wx, cwy = this.wy, cwz = this.wz, cax = this.dwx, cry = this.ry, cvup = this.vup, tr = this.ctr;
    const dropRate = 2.5 / (C.transom * this.beam * Math.max(0.02, Cv));
    for (let j = 0; j < nc; j++) {
      const rz = this.cz[j] - cg2, cb = this.ccos[j], sb = this.csin[j], tan = sb / cb, xc = this.cxc[j];
      let q = (cz + b21 * yRef + b22 * rz - WZ0) / FSTEP;
      // Pressure falls to that of the air at the edge of a dry transom (Garme's tanh, blended in as the transom dries).
      const back = dropRate * (S.transomZ - this.cz[j]);
      tr[j] = dry > 0 && back < 5 ? 1 - dry * (1 - Math.tanh(back)) : 1;
      for (let k = 0; k < 2; k++) {
        const o = j * 2 + k, s = k ? 1 : -1, fa = fN[o], fb = fN[o + 2], df = fb - fa;
        let F1 = 0, F2 = 0, FC = 0, F0 = 0;
        if (fa > 0 || fb > 0) {
          if (df > 1e-3 || df < -1e-3) { F1 = (I1(fb) - I1(fa)) / df; F2 = (I2(fb) - I2(fa)) / df; FC = (IC(fb) - IC(fa)) / df; F0 = (I0(fb) - I0(fa)) / df; }
          else { const f = 0.5 * (fa + fb), c = f < 0 ? 0 : f > 1 ? 1 : f; FC = c; F2 = c * c; F1 = f > 0 && f < 1 ? f : 0; F0 = f > 1 ? 1 : 0; }
        }
        cF1[o] = F1; cF2[o] = F2; cFC[o] = FC; cF0[o] = F0;
        const xm = first[o] || first[o + 2] ? xc * (1 - 0.5 * FC) : 0.5 * xc * FC, slope = this.cykz[j] + xm * this.ctanz[j];
        const nx = -s * sb, ny = cb, nz = -cb * slope, rx = s * xm - cg0, ry = this.cyk[j] + tan * xm - cg1;
        cxm[o] = xm; cnx[o] = nx; cny[o] = ny; cnz[o] = nz; cry[o] = ry;
        let g = q + b20 * s * HALF / FSTEP; g = g < 0 ? 0 : g > FR - 1.0001 ? FR - 1.0001 : g;
        const r = g | 0, t = g - r, u = 1 - t, p = (k * FR + r) * 6;
        const ux = sV[p] * u + sV[p + 6] * t - v[0] - (w1 * rz - w2 * ry);
        const uy = sV[p + 1] * u + sV[p + 7] * t - v[1] - (w2 * rx - w0 * rz);
        const uz = sV[p + 2] * u + sV[p + 8] * t - v[2] - (w0 * ry - w1 * rx);
        cwx[o] = ux; cwy[o] = uy; cwz[o] = uz;
        cax[o] = nx * (sV[p + 3] * u + sV[p + 9] * t) + ny * (sV[p + 4] * u + sV[p + 10] * t) + nz * (sV[p + 5] * u + sV[p + 11] * t); // acceleration of the water along the normal
        vn[o] = nx * ux + ny * uy + nz * uz;
        cvup[o] = uy - slope * uz - s * mN[o] * ux;
        wetArea += this.cLp[j] * FC * dz;
        keelLen += FC > 0 ? Math.min(1, FC * 4) : 0; chineLen += F0;
      }
    }
    keelLen *= dz * 0.5; chineLen *= dz * 0.5;
    this.wetLen += (0.5 * (keelLen + chineLen) - this.wetLen) * 0.05; this.wetArea = wetArea;
    this.keelLen = keelLen; this.chineLen = chineLen;
    const Re = Math.max(1e5, Math.abs(U) * Math.max(0.3, this.wetLen) / NU), lg = Math.log10(Re) - 2;
    const Cf = 0.075 / (lg * lg) + C.roughness;
    const rad = C.radiation / (1 + (Uf / 3) ** 2);

    // ---- cells, second pass: forces ----
    const lean = smooth(C.leanFrom, C.leanTo, Uf) * (1 - smooth(16 * DEG, C.leanEnd * DEG, Math.abs(Math.atan2(R3, R4))));
    const gravityY = RHO * G, steady = smooth(0.2, 1.0, Cv), areaN = this.area, axN = this.ax, ayN = this.ay, cmu = this.mu, cgrowth = this.growth, cdamp = this.damp, cextra = this.extra, dynLoad = this.dynLoad, hydLoad = this.hydLoad, rootZ = this.rootZ;
    for (let j = 0; j < nc; j++) {
      const rz = this.cz[j] - cg2, tan = this.csin[j] / this.ccos[j], Lp = this.cLp[j], xc = this.cxc[j], trj = tr[j], j2 = j * 2;
      let q = (cz + b21 * yRef + b22 * rz - WZ0) / FSTEP; q = q < 0 ? 0 : q > FR - 1.0001 ? FR - 1.0001 : q;
      const r = FR + (q | 0), t = q - (q | 0), so = (own[j + 1] - own[j]) / dz;
      // minus the pressure gradient over rho g, in the world and then in boat axes; own wave slopes along the hull
      const gx = -(fSx[r] * (1 - t) + fSx[r + 1] * t) + so * sh, gz = -(fSz[r] * (1 - t) + fSz[r + 1] * t) - so * ch;
      const bx = R0 * gx + R3 + R6 * gz, by = R1 * gx + R4 + R7 * gz, bz = R2 * gx + R5 + R8 * gz;
      let draft = 0;
      for (let k = 0; k < 2; k++) {
        const o = j2 + k, s = k ? 1 : -1;
        const nx = cnx[o], ny = cny[o], nz = cnz[o], V = vn[o], FC = cFC[o], ux = cwx[o], uy = cwy[o], uz = cwz[o];
        let load = 0, hyd = 0;
        cmu[o] = 0; cdamp[o] = 0; cextra[o] = 0; cgrowth[o] = 0;

        // Hydrostatic (and Froude-Krylov) force: exact for a closed body, minus what a dry transom takes away.
        const A = 0.5 * (areaN[o] + areaN[o + 2]);
        if (A > 1e-7) {
          const hx = 0.5 * (axN[o] + axN[o + 2]) / A * s - cg0, hy = 0.5 * (ayN[o] + ayN[o + 2]) / A - cg1;
          const F = gravityY * A * dz, lost = 1 - trj * (1 - planing * (1 - C.buoyancy)), l = lost / ny;
          push(b, F * (bx - l * nx), F * (by - lost), F * (bz - l * nz), hx, hy, rz);
          hyd = F * (1 - l * (R3 * nx + R5 * nz) - lost * R4);
        }

        if (FC > 0) {
          const rx = s * cxm[o] - cg0, ry = cry[o];
          // Added mass falls with the angle between the panel and the water, so the lower side of a heeled boat lifts more.
          const m2 = 0.5 * (mN[o] + mN[o + 2]), rise = Math.abs(this.cyc[j] - this.cyk[j] - m2 * xc), slant = rise / xc, beta = Math.atan(slant);
          const kr = C.addedMass * Math.max(0.25, 1 - C.deadrise * beta / Math.PI) * RHO * Math.PI / 4;
          const mu = kr * Lp * Lp * cF2[o] * trj * dz;
          // gradient of the panel speed along the hull, water frame derivative
          const dV = j === 0 ? (vn[o + 2] - V) / dz : j === nc - 1 ? (V - vn[o - 2]) / dz : (vn[o + 2] - vn[o - 2]) / (2 * dz);
          // Growth of the wetted width: only while the section goes in. A panel that leaves the water just lets go.
          let E = 0, D;
          if (V > 0) {
            const cpu = 1 + V * V / (V * V + pile2) * (Math.PI / 2 - beta * (1 - 2 / Math.PI) - 1);
            // Below planing speed the water closes in again behind the shoulders, so steady headway loses nothing here.
            const up = cvup[o] - (1 - steady) * nz / ny * uz;
            if (up > 0) E = 2 * kr * Lp * Lp * cF1[o] * cpu * up / Math.max(C.blunt * xc + eps, rise);
            if (this.cLpz[j] > 0 && U > 0) E += steady * 2 * kr * Lp * cF0[o] * U * this.cLpz[j];
            D = 0.5 * RHO * Lp * FC * C.crossflow / Math.sqrt(1 + slant * slant) * V;
          } else D = -0.5 * RHO * Lp * FC * C.crossflowOut * V;
          const cD = D * trj * dz, cE = E * trj * dz;
          // Water flowing aft past a panel that turns away from it pulls on it, but no harder than the panel is pressed: then it lets go.
          let turn = mu * (U > 0 ? U : 0) * dV;
          if (turn < 0 && planing > 0) { const most = -C.pull * (cD + cE) * Math.max(0, V); if (turn < most) turn += planing * (most - turn); }
          const e = mu * cax[o] + turn;
          const a3 = ry * nz - rz * ny, a4 = rz * nx - rx * nz, a5 = rx * ny - ry * nx;
          add6(M, b, nx, ny, nz, a3, a4, a5, mu + H * cD, e + cD * V);
          cgrowth[o] = cE;
          if (rad > 1) { // waves radiated by heave, pitch and roll; steady forward speed makes none of these
            const c = rad * FC * dz, Vy = R3 * ux + R4 * uy + R5 * uz;
            add6(M, b, R3, R4, R5, ry * R5 - rz * R4, rz * R3 - rx * R5, rx * R4 - ry * R3, H * c, c * Vy);
            load += c * Vy;
          }
          cmu[o] = mu; cdamp[o] = cD; cextra[o] = e;
          this.rootSpeed[o] = E > 0 ? cvup[o] : 0;

          // skin friction, along the flow
          const qf = 0.5 * RHO * Cf * Lp * FC * dz * Math.sqrt(ux * ux + uz * uz);
          dragZ(M, b, qf, uz, rx, ry); dragX(M, b, qf, ux, ry, rz);
          load += qf * (R3 * ux + R5 * uz);
        } else this.rootSpeed[o] = 0;

        // The side above the chine: flare forward, topsides aft. It only gets wet when the hull is pushed in deep.
        const dc = 0.5 * (dcN[o] + dcN[o + 2]);
        if (dc > 0) {
          const sb = this.cs[j], cb = this.cc[j], L = this.csL[j], fs = Math.min(1, dc / (sb * L));
          const rx = s * (xc + 0.5 * fs * this.csw[j]) - cg0, ry = this.cyc[j] + 0.5 * fs * sb * L - cg1;
          const mx = -s * sb, my = cb, mz = -cb * this.csz[j], Vs = mx * ux + my * uy + mz * uz;
          if (Vs > 0) {
            const rise = Math.abs(this.cyc[j] - this.cyk[j] - 0.5 * (mN[o] + mN[o + 2]) * xc), kr = C.addedMass * Math.max(0.25, 1 - C.deadrise * Math.atan(rise / xc) / Math.PI) * RHO * Math.PI / 4;
            const wide = xc + fs * this.csw[j], up = Math.max(0, uy - this.csz[j] * uz);
            const E = 2 * kr * wide * this.csw[j] * (fs < 1 ? up / (sb * L) : 0), D = 0.5 * RHO * fs * L * Vs, c = (E + D) * trj * dz;
            add6(M, b, mx, my, mz, ry * mz - rz * my, rz * mx - rx * mz, rx * my - ry * mx, H * c, c * Vs);
            load += c * Vs * my;
          }
          dragZ(M, b, 0.5 * RHO * Cf * fs * L * dz * Math.sqrt(ux * ux + uz * uz) * (1 - 0.7 * planing), uz, rx, ry);
        }
        hydLoad[o] = hyd; dynLoad[o] = load;
        draft += 0.5 * clamp(0.5 * (aN[j] + aN[j + 1]) - this.cyk[j], 0, 0.7);
      }
      if (draft > 0) { // sideslip: the draught stops the water that would pass under the boat
        const ux = 0.5 * (cwx[j2] + cwx[j2 + 1]), c = 0.5 * RHO * C.sideDrag * draft * dz * Math.abs(ux);
        const arm = this.cyk[j] + 0.4 * draft - cg1; dragX(M, b, c, ux, arm + (C.lean - arm) * lean, rz);
        // When she heels this force lifts or presses too; on the grid it belongs to the side that meets the water.
        dynLoad[j2 + (ux < 0 ? 1 : 0)] += R3 * c * ux;
      }
    }

    // ---- growth of the wetted width: the force that lifts on the plane and hits in a landing ----
    // It sits near the spray root (Wagner: 0.64 of the wetted width and more). Part of the pressure from one side
    // spreading reaches across the keel: sqrt((c - x) / (c + x)) puts 18 % there.
    // Keel strip and spray rails hold the water that wants to slip sideways better than a smooth wedge does,
    // and in three dimensions the side forces of the two spray roots even out over about a beam of length;
    // strips on their own would let a small heel steer the boat.
    const zs = this.rootZ, gV = this.growthV, gY = this.growthY, gJ = this.growthJ;
    let rootSum = 0, rootMoment = 0, rush = 0;
    for (let o = 0; o < nc * 2; o++) if (cgrowth[o] > 0) {
      const j = o >> 1, k = o & 1, s = k ? 1 : -1, p = o ^ 1, rz = this.cz[j] - cg2;
      const along = first[o] ? 0 : C.rootArm * cxm[o] / this.ccos[j], share = C.share * Math.min(1, cFC[p] / cFC[o]), keep = 1 - share;
      const jx = keep * cnx[o] + share * cnx[p], jy = keep * cny[o] + share * cny[p], jz = keep * cnz[o] + share * cnz[p], side = jx * C.grip;
      const Vs = keep * (vn[o] - s * w2 * along) + share * vn[p] + side * (cwx[o] + w1 * rz - w1 * zs) - jx * cwx[o], F = cgrowth[o] * Vs, pull = F * Math.abs(jx), q = o * 4;
      gV[o] = Vs; gY[o] = R3 * side + R4 * jy + R5 * jz; gJ[q] = side; gJ[q + 1] = jx; gJ[q + 2] = jy; gJ[q + 3] = jz;
      rush += F * gY[o]; rootSum += pull; rootMoment += pull * rz;
    }
    // When metres of bottom come down at once the water also escapes fore and aft, air is caught under the panels and the
    // old hull gives a little, none of which strips know about: the blow levels off instead of growing without end.
    const blow = rush / (this.mass * G), soft = blow > C.blowFrom ? (C.blowFrom + C.blowRoom * (1 - Math.exp((C.blowFrom - blow) / C.blowRoom))) / blow : 1;
    for (let o = 0; o < nc * 2; o++) if (cgrowth[o] > 0) {
      const j = o >> 1, s = o & 1 ? 1 : -1, p = o ^ 1, q = o * 4, rz = this.cz[j] - cg2, rx = s * cxm[o] - cg0, ry = cry[o], x2 = -s * cxm[p] - cg0, y2 = cry[p];
      const along = first[o] ? 0 : C.rootArm * cxm[o] / this.ccos[j], share = C.share * Math.min(1, cFC[p] / cFC[o]), keep = 1 - share, side = gJ[q], c = cgrowth[o] *= soft;
      const nx = cnx[o], ny = cny[o], nz = cnz[o], mx = cnx[p], my = cny[p], mz = cnz[p];
      add6(M, b, side, gJ[q + 2], gJ[q + 3], keep * (ry * nz - rz * ny) + share * (y2 * mz - rz * my), keep * (rz * nx - rx * nz) + share * (rz * mx - x2 * mz) + zs * side - rz * gJ[q + 1],
        keep * (rx * ny - ry * nx + s * along) + share * (x2 * my - y2 * mx), H * c, c * gV[o]);
    }
    if (rootSum > 1) this.rootZ += (rootMoment / rootSum - this.rootZ) * 0.1;

    // Transom: once it is dry the water no longer pushes the boat forward there; while wet it drags an eddy.
    // Going astern it is a flat wall. The water heaps up against it towards the stagnation height, takes time to do so and
    // slops back. Water parts from its sharp lower edge and pulls the after bottom down, all the more while the bow is up.
    const heapTo = U < 0 ? Math.min(0.45, C.heap * U * U / (2 * G)) : 0;
    this.heapRate += H * (SLOP * SLOP * (heapTo - this.heap) - 0.36 * SLOP * this.heapRate); this.heap = Math.max(0, this.heap + H * this.heapRate);
    if (this.tA > 0) {
      const ry = this.tY / this.tA - cg1, area = areaN[nT * 2] + areaN[nT * 2 + 1], F = gravityY * this.tA * dry;
      push(b, 0, 0, F, -cg0, ry, S.transomZ - cg2);
      hydLoad[nc * 2 - 1] += 0.5 * R5 * F; hydLoad[nc * 2 - 2] += 0.5 * R5 * F;
      if (U > 0) dragZ(M, b, 0.5 * RHO * area * U * 0.13 * (1 - dry), U, -cg0, ry);
      else {
        dragZ(M, b, 0.5 * RHO * C.wall * (area + S.xc[nT] * this.heap) * -U, U, -cg0, ry + 0.5 * this.heap);
        for (let o = nc * 2 - 2; o < nc * 2; o++) if (cFC[o] > 0) {
          const j = nc - 1, V = vn[o], pull = -U * (cmu[o] / dz / Math.max(0.05, tr[j])) * Math.min(0, V) - 0.5 * RHO * C.edge * U * U * 0.7 * this.cLp[j] * cFC[o]; // N along the normal
          const rx = (o & 1 ? cxm[o] : -cxm[o]) - cg0;
          push(b, pull * cnx[o], pull * cny[o], pull * cnz[o], rx, cry[o], this.cz[j] - 0.25 - cg2);
          dynLoad[o] += pull * (R3 * cnx[o] + R4 * cny[o] + R5 * cnz[o]);
        }
      }
    }
    // Whisker spray wets the bottom ahead of the root (Savitsky, DeLorme and Datla 2007).
    if (planing > 0 && keelLen > 0.1) {
      const mid = 2 * Math.round(0.7 * nc); // a cell of the straight run aft
      const tanTau = Math.max(0.01, 0.5 * (vn[mid] + vn[mid + 1]) / Math.max(1, U)), tanA = clamp(Math.PI / 2 * tanTau / 0.38, 0.08, 1.2), al = Math.atan(tanA);
      const extra = Math.max(0, Math.cos(2 * al / 0.93)) / (4 * Math.sin(2 * al) * 0.93);
      dragZ(M, b, 0.5 * RHO * Cf * extra * this.beam * this.beam * C.sprayDrag * planing * Uf, U, -cg0, 0.25 - cg1);
    }

    const lift0 = R3 * b[0] + R4 * b[1] + R5 * b[2];
    if (this.appendages) this._driveAndAir(ts, controls, wind, cx, cz, b00, b01, b02, b20, b21, b22, planing);
    this.gearLift += R3 * b[0] + R4 * b[1] + R5 * b[2] - lift0; // vertical force of propeller, leg and air, not on the pressure grid
    this.airborne = wetArea < 0.02 && areaN[nT * 2] + areaN[nT * 2 + 1] < 0.01;

    // ---- weight, inertia, solve ----
    const m = this.mass, I = this.inertia;
    b[0] -= m * (G * R3 + w1 * v[2] - w2 * v[1]); b[1] -= m * (G * R4 + w2 * v[0] - w0 * v[2]); b[2] -= m * (G * R5 + w0 * v[1] - w1 * v[0]);
    b[3] -= w1 * I[2] * w2 - w2 * I[1] * w1; b[4] -= w2 * I[0] * w0 - w0 * I[2] * w2; b[5] -= w0 * I[1] * w1 - w1 * I[0] * w0;
    M[0] += m; M[7] += m; M[14] += m; M[21] += I[0]; M[28] += I[1]; M[35] += I[2];
    // The one thing here that is not hydrodynamics. People in a small boat hang on, lean against the roll and ease off;
    // a keyboard cannot. Their share: a little damping, and a push back once she lies over further than any of them would allow.
    const heel = Math.atan2(-R3, R4), over = smooth(18 * DEG, 55 * DEG, Math.abs(heel));
    // On her back the hull would stay there; after a second or two the game rolls her up again.
    this.over = Math.abs(heel) > 1.6 ? this.over + H : Math.max(0, this.over - H);
    b[5] += (C.crewRight + 16000 * smooth(0.8, 2.5, this.over)) * over * Math.sign(heel) - C.crewDamp * (1 + 2 * over) * w2; M[35] += H * C.crewDamp * (1 + 2 * over);
    // The same when the bow points at the sky: nobody sits still for that. Without them she can leave a steep crest and go over backwards.
    b[3] -= smooth(15 * DEG, 40 * DEG, Math.asin(clamp(-R5, -1, 1))) * (C.crewBow + C.crewBowDamp * Math.max(0, w0));
    if (this.tow) { // horizontal pull through the centre of gravity
      const fwd = -(R6 * v[0] + R7 * v[1] + R8 * v[2]), err = this.tow.speed - fwd;
      this.towInt = clamp(this.towInt + err * H * 3000, -8000, 8000);
      const F = this.towInt + 4000 * err; this.towForce = F;
      b[0] -= R6 * F; b[1] -= R7 * F; b[2] -= R8 * F;
    }
    this._solve();
    // A hull that comes down leaning, or bow first, on a wave throws the water aside and skids. The strips know no way round for that
    // water and would stop her dead within a tenth of a second, so what holds her back, pushes her sideways or spins her levels off.
    // What lifts her is untouched.
    {
      const a = this.acc, ax = a[0] + w1 * v[2] - w2 * v[1], ay = a[1] + w2 * v[0] - w0 * v[2], az = a[2] + w0 * v[1] - w1 * v[0], hl = 1 / Math.max(0.2, Math.hypot(R2, R8)), hx = -R2 * hl, hz = -R8 * hl;
      const Ax = R0 * ax + R1 * ay + R2 * az, Az = R6 * ax + R7 * ay + R8 * az, back = -(Ax * hx + Az * hz) / G, side = (Az * hx - Ax * hz) / G;
      const db = G * excess(back, C.digFrom, C.digRoom), ds = G * Math.sign(side) * excess(Math.abs(side), C.slipFrom, C.slipRoom);
      if (db > 0 || ds !== 0) { const gx = db * hx + ds * hz, gz = db * hz - ds * hx; a[0] += R0 * gx + R6 * gz; a[1] += R1 * gx + R7 * gz; a[2] += R2 * gx + R8 * gz; }
      const stop = a[4] * w1 < 0 ? C.spinStop : 1; a[4] -= Math.sign(a[4]) * excess(Math.abs(a[4]), C.spinFrom * stop, C.spinRoom * stop);
    }

    // ---- loads actually applied, for the wake, the spray and the slam reading ----
    const acc = this.acc, A0 = acc[0], A1 = acc[1], A2 = acc[2], A3 = acc[3], A4 = acc[4], A5 = acc[5], vLoad = this.vLoad, sumDyn = this.sumDyn, sumHyd = this.sumHyd;
    let dyn = 0;
    for (let j = 0; j < nc; j++) for (let k = 0; k < 2; k++) {
      const o = j * 2 + k;
      if (cmu[o] > 0) {
        const rx = (k ? cxm[o] : -cxm[o]) - cg0, ry = cry[o], rz = this.cz[j] - cg2, nx = cnx[o], ny = cny[o], nz = cnz[o];
        const ja = nx * (A0 + A4 * rz - A5 * ry) + ny * (A1 + A5 * rx - A3 * rz) + nz * (A2 + A3 * ry - A4 * rx); // acceleration of the panel along its normal
        const N = cextra[o] - cmu[o] * ja + cdamp[o] * (vn[o] - H * ja);
        dynLoad[o] += N * (R3 * nx + R4 * ny + R5 * nz) + cgrowth[o] * (this.growthV[o] - H * ja) * this.growthY[o];
      }
      const d = dynLoad[o], h = hydLoad[o];
      dyn += d; vLoad[o] = d + h; sumDyn[o] += d; sumHyd[o] += h;
    }
    this.dynMean += (dyn - this.dynMean) * MEAN_STEP;
    const hit = Math.max(0, dyn - this.dynMean);
    this.slamPeak = Math.max(this.slamPeak * PEAK_STEP, hit);
    this.slam = Math.max(this.slam * SLAM_STEP, clamp((hit / (m * G) - 0.45) / 2.6, 0, 1));

    // ---- advance ----
    for (let r = 0; r < 3; r++) { v[r] += H * acc[r]; w[r] += H * acc[3 + r]; }
    const pos = this.pos, q = this.q;
    for (let r = 0; r < 3; r++) pos[r] += H * (R[r * 3] * v[0] + R[r * 3 + 1] * v[1] + R[r * 3 + 2] * v[2]);
    const x = q[0], y = q[1], z = q[2], qw = q[3], hh = H / 2;
    q[0] = x + hh * (qw * w[0] + y * w[2] - z * w[1]); q[1] = y + hh * (qw * w[1] + z * w[0] - x * w[2]);
    q[2] = z + hh * (qw * w[2] + x * w[1] - y * w[0]); q[3] = qw - hh * (x * w[0] + y * w[1] + z * w[2]);
    const l = 1 / Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    q[0] *= l; q[1] *= l; q[2] *= l; q[3] *= l;
    // acceleration of the centre of gravity in boat axes, without the turning-axes term
    this.accSum[0] += A0 + w[1] * v[2] - w[2] * v[1]; this.accSum[1] += A1 + w[2] * v[0] - w[0] * v[2]; this.accSum[2] += A2 + w[0] * v[1] - w[1] * v[0];
    this.tick++;
  }

  _ownWave(dt, U) {
    const n = this.n, nc = this.nc, dz = this.strips.dz, z = this.strips.z, groups = 12, per = nc / groups, keep = 1 - Math.exp(-dt / clamp(2.5 / (U + 1), 0.25, 0.8));
    const L = this.groupLoad, Z = this.groupZ;
    L.fill(0);
    for (let j = 0; j < nc; j++) {
      const g = Math.min(groups - 1, (j / per) | 0);
      L[g] += clamp(this.vLoad[j * 2] + this.vLoad[j * 2 + 1], -500, 3000);
    }
    for (let g = 0; g < groups; g++) Z[g] = z[0] + (g + 0.5) * per * dz;
    let last = 0, lastI = 0;
    for (let g = 0; g <= groups; g++) {
      const i = Math.min(n - 1, Math.round(g * per));
      let h = 0;
      for (let k = 0; k < groups; k++) { const x = z[i] - Z[k]; if (x > 0) h += L[k] * this.ownWave.at(x, U); }
      const target = clamp(h * this.coef.ownWave / (1 + (U / this.coef.ownWaveSpeed) ** 4) * smooth(1.1, 2.3, U), -0.35, 0.25), value = this.own[i] + (target - this.own[i]) * keep;
      if (g > 0) for (let q = lastI + 1; q < i; q++) this.own[q] = last + (value - last) * (q - lastI) / (i - lastI);
      this.own[i] = value; last = value; lastI = i;
    }
  }

  _driveAndAir(ts, controls, wind, cx, cz, b00, b01, b02, b20, b21, b22, planing) {
    const R = this.R, v = this.v, w = this.w, cg = this.cg, C = this.coef;
    // ---- hands: the lever and the wheel move at the speed of an arm and stay where they are put ----
    const lever = clamp(+controls.throttle || 0, -1, 1), dl = clamp(lever - this.lever, -1.5 * H, 1.5 * H);
    this.lever += dl;
    // Unassisted cable steering: the water on the leg pushes back, so the hand cannot hold full lock at speed.
    const U = Math.max(0, this.waterU), hold = 1 - (1 - HOLD_FAST) * smooth(6.5, 10, U);
    const steer = clamp(+controls.steer || 0, -1, 1);
    let want = steer * WHEEL_MAX * hold;
    // Wheel let go: a light hand keeps the course she had when it came to the middle, by at most a few hundredths of the wheel.
    // Waves still push her about; carried off further than that he settles for the new course.
    if (Math.abs(steer) > 0.02) this.course = NaN;
    else if (Math.abs(this.wheel) < 0.4 || this.course === this.course) {
      const head = Math.atan2(-R[2], R[8]), yaw = -(R[3] * w[0] + R[4] * w[1] + R[5] * w[2]); // to starboard, rad and rad/s
      if (this.course !== this.course) this.course = head + 0.5 * yaw;
      let off = Math.atan2(Math.sin(head - this.course), Math.cos(head - this.course));
      if (off > C.helmGive || off < -C.helmGive) { off = clamp(off, -C.helmGive, C.helmGive); this.course = head - off; }
      want = -clamp(C.helmHold * off + C.helmDamp * yaw, -C.helmMost, C.helmMost) * WHEEL_MAX * smooth(0.8, 2.2, Math.abs(this.waterU)) * (this.waterU < 0 ? -1 : 1);
    }
    const rate = clamp((want - this.wheel) * 6, -7.5, 7.5); // rad/s, 1.2 turns a second at most
    this.wheelRate += (rate - this.wheelRate) * (1 - Math.exp(-H / 0.07));
    this.wheel = clamp(this.wheel + this.wheelRate * H, -WHEEL_MAX, WHEEL_MAX);
    const delta = this.wheel / WHEEL_MAX * STEER_MAX;
    this.tilt += clamp(clamp(+controls.trim || 0, 0, 1) * TILT_MAX - this.tilt, -0.06 * H, 0.06 * H); // hydraulic, 3.4 deg/s
    const eps = this.tilt, sd = Math.sin(delta), cd = Math.cos(delta), se = Math.sin(eps), ce = Math.cos(eps);

    // ---- propeller: where it is, how deep, what flows into it ----
    const arm = PIVOT_Z - STEER_Z + HUB_DZ * ce - HUB_DY * se, hubY = PIVOT_Y + HUB_DY * ce + HUB_DZ * se;
    const rx = arm * sd - cg[0], ry = hubY - cg[1], rz = STEER_Z + arm * cd - cg[2];
    const lx = cx + b00 * rx + b01 * ry + b02 * rz, lz = cz + b20 * rx + b21 * ry + b22 * rz;
    const nT = this.n - 1, level = this._mid(this.sH, lz) + this._mid(this.fSl, lz) * lx + this.own[nT];
    const hubWorld = this.pos[1] + R[3] * rx + R[4] * ry + R[5] * rz;
    // On the plane the hull has pressed the water down: the propeller sees the surface at the height of the transom edge.
    const edge = this.pos[1] + R[4] * (this.strips.yk[nT] + 0.05 - cg[1]) + R[5] * (this.strips.z[nT] - cg[2]);
    const surface = level + (Math.min(level, Math.max(edge, hubWorld + 0.02)) - level) * this.transomDry;
    const depth = surface - hubWorld, radius = PROP_DIAMETER / 2;
    const disc = smooth(-radius, radius * 0.95, depth); // share of the disc in the water
    const wx = this._mid(this.fVx, lz), wy = this._mid(this.fVy, lz) * 0.6, wz = this._mid(this.fVz, lz);
    const ux = R[0] * wx + R[3] * wy + R[6] * wz - v[0] - (w[1] * rz - w[2] * ry);
    const uy = R[1] * wx + R[4] * wy + R[7] * wz - v[1] - (w[2] * rx - w[0] * rz);
    const uz = R[2] * wx + R[5] * wy + R[8] * wz - v[2] - (w[0] * ry - w[1] * rx);
    const ax = sd * ce, ay = se, az = cd * ce; // the way the shaft points aft
    const va = (ux * ax + uy * ay + uz * az) * (0.9 + 0.07 * planing);
    // Air gets down to the blades when they are shallow, loaded, or dragged sideways in a hard turn.
    const side = ux * cd - uz * sd, slipAngle = Math.abs(side) / (Math.abs(uz) + 2);
    const loading = clamp(Math.abs(this.drive.thrust) / (0.5 * RHO * (va * va + 60) * 0.0843), 0, 1.5);
    const cover = depth / radius - 1.05 - 0.5 * loading * smooth(0.5, 0, planing) - 2.2 * Math.max(0, slipAngle - 0.22) - 1.6 * Math.max(0, eps - 0.15);
    const want2 = Math.max(1 - disc, smooth(0.25, -0.55, cover) * smooth(300, 1500, Math.abs(this.drive.propRpm)));
    this.vent += (want2 - this.vent) * (1 - Math.exp(-H / (want2 > this.vent ? 0.09 : 0.32))); // grips again more slowly
    this.grip = Math.max(0.02, Math.min(disc, 1 - 0.78 * this.vent));
    // Thrust breakdown: the backs of the blades cavitate when a small propeller has to push hard at low speed.
    const cav = 1 - 0.38 * smooth(13, 4, va) * smooth(1200, 3800, this.drive.thrust);
    this.drive.step(H, this.lever, controls.engine !== false, va, this.grip, cav);
    const T = this.drive.thrust * (this.drive.thrust < 0 ? C.astern : 1), Q = this.symmetric ? 0 : this.drive.shaftTorque;
    push(this.b, -T * ax, -T * ay, -T * az, rx, ry, rz);
    // Left-handed: seen from astern it turns to port, so the boat is pushed over to starboard; torque about the shaft.
    this.b[3] -= Q * ax; this.b[4] -= Q * ay; this.b[5] -= Q * az;
    // Blades lower down work in cleaner, denser flow: ahead a left-handed wheel walks the stern to port, astern to starboard.
    if (!this.symmetric) { const walk = T > 0 ? -C.walk * T : -C.walkAstern * T; push(this.b, walk, 0, 0, rx, ry, rz); }

    // ---- the leg as a rudder ----
    const wet = clamp((surface - (hubWorld - 0.22)) / 0.40, 0, 1.6), legY = hubY + 0.02, legZ = STEER_Z + 0.09 * cd, legX = 0.09 * sd;
    if (wet > 0) {
      const lrx = legX - cg[0], lry = legY - cg[1], lrz = legZ - cg[2];
      const lu = ux + (w[1] * (rz - lrz)), across = lu * cd - uz * sd + (this.symmetric ? 0 : -C.trimTab * Math.max(0, uz)), along = lu * sd + uz * cd, speed = Math.hypot(across, along) + 1e-6, sa = Math.abs(across) / speed;
      const hold2 = 1 - 0.55 * this.vent; // a ventilated leg loses most of the pull on its low-pressure side
      const slope = C.legLift / (1 + (sa / 0.36) ** 3) * hold2 + 1.1 * sa;
      // Forward of the plane of the propeller the race draws water over the leg, which helps when moving off.
      const race = Math.sqrt(speed * speed + Math.max(0, T) / (RHO * 0.0843) * 0.5);
      drag6(this.M, this.b, cd, 0, -sd, lrx, lry, lrz, 0.5 * RHO * C.legArea * Math.min(1.3, wet) * slope * race, across);
      const drag = 0.5 * RHO * C.legDrag * (0.4 + wet) / 1.4 * (1 + 6 * sa * sa + 2.5 * eps) * speed;
      drag6(this.M, this.b, sd, 0, cd, lrx, lry, lrz, drag, along);
      // Plate and gearcase are a small foil under the stern: tucked in it lifts the stern, trimmed out it pulls it down.
      const sp = Math.sin(eps - C.plateAt), cp = Math.cos(eps - C.plateAt);
      drag6(this.M, this.b, -sd * sp, cp, -cd * sp, lrx, lry, lrz, 0.5 * RHO * C.plateLift * speed * Math.min(1, wet), uy * cp - (ux * sd + uz * cd) * sp);
    }

    // ---- air ----
    const ws = wind && wind.speed ? wind.speed : 0, wdx = ws * Math.sin(wind ? wind.dir || 0 : 0), wdz = -ws * Math.cos(wind ? wind.dir || 0 : 0);
    const aax = R[0] * wdx + R[6] * wdz - v[0], aay = R[1] * wdx + R[7] * wdz - v[1], aaz = R[2] * wdx + R[8] * wdz - v[2], as = Math.sqrt(aax * aax + aay * aay + aaz * aaz);
    const qa = 0.5 * RHO_AIR * as;
    push(this.b, qa * aax * 2.9, qa * aay * 1.5, qa * aaz * 0.95, -cg[0], 0.72 - cg[1], 0.05 - cg[2]);
    this.propHub[0] = rx + cg[0]; this.propHub[1] = hubY; this.propHub[2] = rz + cg[2];
    this.delta = delta; this.propDepth = depth;
  }

  _solve() { // Cholesky on the symmetric 6x6 system
    const M = this.M, b = this.b, x = this.acc;
    for (let i = 0; i < 6; i++) {
      for (let j = i; j < 6; j++) {
        let s = M[i * 6 + j];
        for (let k = 0; k < i; k++) s -= M[k * 6 + i] * M[k * 6 + j];
        if (i === j) M[i * 7] = Math.sqrt(Math.max(1e-6, s)); else M[i * 6 + j] = s / M[i * 7];
      }
    }
    for (let i = 0; i < 6; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= M[k * 6 + i] * x[k]; x[i] = s / M[i * 7]; }
    for (let i = 5; i >= 0; i--) { let s = x[i]; for (let k = i + 1; k < 6; k++) s -= M[i * 6 + k] * x[k]; x[i] = s / M[i * 7]; }
  }

  step(dt, water, controls, wind, probe) {
    dt = clamp(dt, 0, 0.1); // a tab that slept must not catch up
    if (dt === 0) return;
    this._matrix(this.q, this.R);
    this._readWater(dt, water, probe);
    this.sumDyn.fill(0); this.sumHyd.fill(0); this.accSum.fill(0); this.gearLift = 0;
    this.leftover += dt;
    let count = 0;
    const total = Math.floor(this.leftover / H + 1e-9);
    while (count < total) {
      this.pPos.set(this.pos); this.pQ.set(this.q); this.pV.set(this.v); this.pW.set(this.w);
      this.leftover -= H; count++;
      this._substep(-this.leftover, controls, wind);
    }
    if (count) this.gearLift /= count;
    if (count) for (let o = 0; o < this.nc * 2; o++) { this.sumDyn[o] /= count; this.sumHyd[o] /= count; }
    else for (let o = 0; o < this.nc * 2; o++) { this.sumDyn[o] = this.dynLoad[o]; this.sumHyd[o] = this.hydLoad[o]; }
    this.time += dt;
    this._publish(dt, count);
  }

  _publish(dt, count) {
    const st = this.state, t = clamp(this.leftover / H, 0, 1), q = st.quat, cg = this.cg;
    // The solver is up to one substep ahead or behind; what is shown lies between its last two states.
    let dot = 0;
    for (let i = 0; i < 4; i++) dot += this.pQ[i] * this.q[i];
    const sg = dot < 0 ? -1 : 1;
    for (let i = 0; i < 4; i++) q[i] = this.pQ[i] * sg * (1 - t) + this.q[i] * t;
    const l = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
    for (let i = 0; i < 4; i++) q[i] *= l;
    this._matrix(q, this.R);
    const R = this.R;
    let speed = 0;
    for (let i = 0; i < 3; i++) {
      const c = this.pPos[i] * (1 - t) + this.pos[i] * t, vb0 = this.pV[0] * (1 - t) + this.v[0] * t, vb1 = this.pV[1] * (1 - t) + this.v[1] * t, vb2 = this.pV[2] * (1 - t) + this.v[2] * t;
      const w0 = this.pW[0] * (1 - t) + this.w[0] * t, w1 = this.pW[1] * (1 - t) + this.w[1] * t, w2 = this.pW[2] * (1 - t) + this.w[2] * t;
      st.pos[i] = c - (R[i * 3] * cg[0] + R[i * 3 + 1] * cg[1] + R[i * 3 + 2] * cg[2]);
      // velocity of the boat origin, not of the centre of gravity: it must match pos
      const ox = vb0 - (w1 * cg[2] - w2 * cg[1]), oy = vb1 - (w2 * cg[0] - w0 * cg[2]), oz = vb2 - (w0 * cg[1] - w1 * cg[0]);
      st.vel[i] = R[i * 3] * ox + R[i * 3 + 1] * oy + R[i * 3 + 2] * oz;
      st.omega[i] = R[i * 3] * w0 + R[i * 3 + 1] * w1 + R[i * 3 + 2] * w2;
      if (count) st.accel[i] = this.accSum[i] / count;
      if (i !== 1) speed += st.vel[i] ** 2;
    }
    st.heading = Math.atan2(-R[2], R[8]); st.pitch = Math.asin(clamp(-R[5], -1, 1)); st.roll = Math.atan2(-R[3], R[4]);
    st.speedOverGround = Math.sqrt(speed); st.speed = this.waterU;
    const d = this.drive;
    st.throttle = this.lever; st.steerWheel = this.wheel; st.driveAngle = this.wheel / WHEEL_MAX * STEER_MAX; st.driveTilt = this.tilt;
    st.rpm = d.rpm; st.engineTorque = d.torque; st.engineLoad = d.load; st.gear = d.gear; st.propAngle = d.angle; st.propRpm = d.propRpm; st.thrust = d.thrust; st.slip = d.slip;
    st.ventilation = this.vent; st.slam = this.slam; st.slamForce = this.slamPeak; st.wettedLength = this.wetLen;
    st.froude = Math.abs(this.waterU) / Math.sqrt(G * 4.2);
    st.airborne = !!this.airborne;
    // Share of the weight carried by dynamic lift, once there is the speed to call it planing.
    const share = clamp(this.dynMean / (this.mass * G), 0, 1), plane = smooth(0.45, 0.85, share) * smooth(3.5, 7.5, this.waterU);
    st.onPlane += (plane - st.onPlane) * (1 - Math.exp(-dt / 0.25));
    fillPressure(this);
    fillEmitters(this, dt);
  }

  dispose() {} // nothing held outside the heap
}
