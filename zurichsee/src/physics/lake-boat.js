// The boat on a lake that has a bed and banks: BoatPhysics (../../../src/physics/boat.js, unchanged) plus contact.
//
// In deep, open water nothing here runs and every number equals BoatPhysics to the last bit. Near the bed or a wall each
// substep first lets the water move the boat and then takes out, as impulses, what the ground does not allow:
//   ground: points on keel, chines and gunwale and the skeg of the drive, each a spring and damper in gravel, pushing only,
//           with Coulomb friction along the slope;
//   walls:  points round the rubbing strake against the nearest solid thing at the water line. They look one substep ahead,
//           so nothing is jumped over at any speed, and are rigid with a little bounce and friction along the wall and up it.
// Where the map says 'shore' (no wall known) the same points push into a soft bank instead, which takes speed and gives none back. Behind the
// shoreline the bed of the map steps up to the land, by 1 to 2 m as a rule: the ground points climb that as a ramp, so it never appears inside the hull.
// The impulses act on the hull together with the water it has to move: the factorised mass matrix of the substep is used
// again. They are solved together (projected Gauss-Seidel, warm start), so a boat on her chine lies still.
// The limits of BoatPhysics on braking and turning concern the water only and do not touch these impulses.
//
// The drive leg hangs on its pivot, held down by its weight and the thrust. When the skeg touches while she goes ahead, it
// swings up and drags; astern it is latched, or jams against its stop, and stands like a rock.
//
// Real: hull lines, outline, skeg (0.29 m below the keel) and pivot, from hull.json and the boat model. Estimated: stiffness
// and friction of the ground, weight of the leg. Shallow water: only two mild effects, see _shallow().
//
// Boat axes: x starboard, y up, z aft, as in BoatPhysics.

import { BoatPhysics } from '../../../src/physics/boat.js';
import { Propulsion } from '../../../src/physics/propulsion.js';

const G = 9.81, RHO = 1000, H = 1 / 120; // the substep of BoatPhysics
const DEG = Math.PI / 180;

export const CONTACT = {
  stiff: 1.5e5,        // N/m per point: gravel under a keel gives a centimetre or two
  damp: 1.1e4,         // N s/m per point, nearly critical
  firm: 0.05,          // m sunk in at which stiffness and damping have doubled
  muWet: 0.38,         // friction of the hull on gravel and mud under water
  muDry: 0.5,          // and well above the water line
  plough: 0.0011,      // more friction with speed squared, (m/s)^-2: the ground has to be pushed aside
  muMost: 0.75,
  rock: 0.55,          // share of the friction left once the crew has gone to the end that floats and rocks her while the engine pulls her off, and
  rockTime: 2.5,       // s until then
  climb: 0.35,         // slope of the ramp that stands in for a step in the bed
  lift: 0.15,          // m/s, how fast she comes up out of ground that she has been put down in
  bank: 2000, bankRise: 3000, // N per point of the outline and N/m of the way into it: turf, roots, bushes ('shore')
  bounce: 0.1,         // restitution at a wall, for blows above bounceFrom
  bounceFrom: 0.5,     // m/s
  muWall: 0.3,         // rubbing strake on stone or wood
  skin: 0.01,          // m between the hull lines and a wall that she is pressed against
  rubber: 0.03,        // m the strake, the hull and whatever hangs on the quay give before that, with
  rubberStiff: 3e4, rubberDamp: 2.2e4, // N/m and N s/m per point: a bump at walking pace stops within it, a crash does not
  pushOut: 0.8,        // m/s, how fast she is moved out of something that has appeared inside her outline
  felt: 45,            // m/s2, contact acceleration that reaches state.accel in full, and
  feltRoom: 25,        // how much more at most: the camera and the driver's neck are not thrown by a stop within centimetres
  waveDrag: 0.035,     // extra wave resistance at the critical speed of shallow water, in boat weights
  squat: 0.05,         // suction under the hull there, share of the plain Bernoulli value
};

// Drive leg, boat axes: pivot, steering axis, skeg tip seen from the pivot (measured on boat.glb).
const PIVOT_Y = 0.56, PIVOT_Z = 2.265, STEER_Z = 2.269, SKEG_DY = -0.847, SKEG_DZ = 0.245, HUB_ARM = 0.67;
const PLATE_DY = -0.49, PLATE_DZ = 0.415;      // after end of the anti-ventilation plate: meets a wall first when backing
const TILT_MAX = 18 * DEG, TILT_RATE = 0.06;   // as in BoatPhysics
const KICK_MAX = 0.8, KICK_RATE = 25;          // rad, trim included; rad/s
const LEG_MOMENT = 60, LEG_DAMP = 60;          // N m of its own weight about the pivot, N m s/rad
const LEG_FALL = 0.9, LEG_INERTIA = 8;         // rad/s, sinking back; kg m2
const STRIKE_TORQUE = 45;                      // N m of blades in gravel

const KEEL_Z = [-2.3, -2.05, -1.75, -1.4, -0.9, -0.2, 0.6, 1.4, 2.2], CHINE_Z = [-1.5, -0.5, 0.9, 2.2];
const NK = KEEL_Z.length, NCH = CHINE_Z.length * 2, NG = NK + NCH * 2 + 1, SKEG = NG - 1, MOST = 40; // ground points; contacts at a time
const REACH = 2.75, ITERATIONS = 10;           // m, from the origin to the farthest point of the outline
const DRAFT = 0.36, LWL = 4.2;                 // m

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const gentler = (a, b) => (a * b <= 0 ? 0 : a > 0 ? Math.min(a, b, 1.5) : Math.max(a, b, -1.5));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

class StrikeDrive extends Propulsion { // the same drive, with its blades in the ground now and then
  constructor() { super(); this.strike = 0; }
  step(h, lever, running, va, grip, cavitation) {
    const s = this.strike;
    if (!(s > 0)) return super.step(h, lever, running, va, grip, cavitation);
    super.step(h, lever, running, va, grip * (1 - 0.55 * s), cavitation);
    const most = STRIKE_TORQUE * s * h / 0.7, was = this.omegaP; // 0.7 kg m2: engine and propeller seen from the shaft
    this.omegaP -= clamp(was, -most, most);
    if (this.locked && this.gear) this.omegaE = Math.max(25, this.omegaE * (Math.abs(was) > 1e-6 ? this.omegaP / was : 1));
  }
}

export class LakeBoat extends BoatPhysics {
  constructor(hull, opts = {}) {
    super(hull, opts);
    this.contact = { ...CONTACT, ...(opts.contact || {}) };
    this.drive = new StrikeDrive();
    this.lake = null;

    // ---- points that can touch the ground: keel, chines, gunwale (only when she lies over), skeg ----
    const S = this.strips, at = (a, z) => { const f = clamp((z - S.z[0]) / S.dz, 0, S.n - 1.001), i = f | 0; return a[i] + (a[i + 1] - a[i]) * (f - i); };
    const P = this.gp = new Float64Array(NG * 3); let i = 0;
    const put = (x, y, z) => { P[i++] = x; P[i++] = y; P[i++] = z; };
    for (const z of KEEL_Z) put(0, at(S.yk, z), z);
    for (const s of [-1, 1]) for (const z of CHINE_Z) put(s * at(S.xc, z), at(S.yc, z), z);
    for (const s of [-1, 1]) for (const z of CHINE_Z) put(s * at(S.xs, z), at(S.ys, z), z);

    // ---- outline seen from above, clockwise from the stem, with the height of its widest line ----
    const B = hull.halfBeam, half = [];
    if (!B) for (const s of hull.stations) { if (s.sheerX > 0.05) half.push([s.sheerX, s.sheerY, s.z]); } // lines for tests
    else for (let k = 0; k < B.nz; k++) {
      let x = 0, y = 0; for (let r = 0; r < B.ny; r++) if (B.rows[r][k] > x) { x = B.rows[r][k]; y = B.y0 + (B.y1 - B.y0) * r / (B.ny - 1); }
      if (x > 0.05) half.push([x, y, B.z0 + (B.z1 - B.z0) * k / (B.nz - 1)]);
    }
    const bow = half[0], stern = half[half.length - 1], line = [[0, bow[1], bow[2] - 0.035], ...half, [0, stern[1], stern[2] + 0.02]], side = [line[0]];
    let run = 0; // a point every 0.24 m round the bow and the quarters, 0.42 m along the straight side
    for (let k = 1; k < line.length - 1; k++) { run += Math.hypot(line[k][0] - line[k - 1][0], line[k][2] - line[k - 1][2]); if (run >= (Math.abs(line[k][2]) > 1.6 ? 0.24 : 0.42)) { side.push(line[k]); run = 0; } }
    side.push(line[line.length - 1]);
    const ring = [...side, ...side.slice(1, -1).reverse().map((p) => [-p[0], p[1], p[2]])], n = this.nw = ring.length;
    // vertices, then a point on each edge (found when a post stands between two vertices), then the leg
    const T = this.wp = new Float64Array((2 * n + 1) * 3), O = this.wo = new Float64Array((2 * n + 1) * 2);
    for (let k = 0; k < n; k++) {
      const a = ring[k], b = ring[(k + 1) % n], c = ring[(k + n - 1) % n]; T.set(a, k * 3); T.set(a, (n + k) * 3);
      const out = (o, p, q) => { const x = q[2] - p[2], z = -(q[0] - p[0]), l = Math.hypot(x, z); O[o] = -x / l; O[o + 1] = -z / l; }; // outward, in plan
      out(k * 2, c, b); out((n + k) * 2, a, b);
      if (O[(n + k) * 2] * (a[0] + b[0]) + O[(n + k) * 2 + 1] * (a[2] + b[2]) < 0) { O[(n + k) * 2] *= -1; O[(n + k) * 2 + 1] *= -1; }
      if (O[k * 2] * a[0] + O[k * 2 + 1] * a[2] < 0) { O[k * 2] *= -1; O[k * 2 + 1] *= -1; }
    }
    O[4 * n + 1] = 1;
    const m = this.nwAll = 2 * n + 1;
    this.wClear = new Float64Array(m); this.wd = new Float64Array(m).fill(1e3); this.wn = new Float64Array(m * 2); this.wAt = new Float64Array(m * 2); this.wAge = new Int16Array(m); this.wKind = new Array(m).fill(null); this.wGap = new Float64Array(m); this.arm = new Float64Array(5);
    this.near = { d: 1e3, nx: 0, nz: 0, kind: null };

    // ---- the contacts of one substep ----
    const ids = NG + m;
    this.cId = new Int16Array(MOST); this.cJ = new Float64Array(MOST * 18); this.cW = new Float64Array(MOST * 18); this.cA = new Float64Array(MOST * 3); // rows: normal and two directions along the surface
    this.cGamma = new Float64Array(MOST); this.cRhs = new Float64Array(MOST); this.cStop = new Float64Array(MOST); // soft and hard limit of the speed along the normal
    this.cCap = new Float64Array(MOST); this.cMu = new Float64Array(MOST); this.cV0 = new Float64Array(MOST);
    this.cGap = new Float64Array(MOST); this.cPlan = new Float64Array(MOST * 2); // walls: depth inside, direction out of it
    this.lam = new Float64Array(ids * 3); this.lamTick = new Int32Array(ids).fill(-9); // impulses of the last substep, by point
    this.gGrad = new Float64Array(NG * 8); // slope of the bed, where it was read, the same across a step, and the ramp up the step she is on
    this.gBed = new Float64Array(NG); this.gTick = new Int32Array(NG).fill(-9); // the ground as each point has met it
    this.u = new Float64Array(6); this.x6 = new Float64Array(6); this.hit = new Float64Array(3);
    this.normal = new Float64Array(3); this.skeg = new Float64Array(3);
    Object.assign(this.state, { aground: 0, touch: 0, touchKind: null, touchAt: [0, 0, 0], scrape: 0, depthUnder: Infinity, propStrike: 0, stuck: false });
    this.built = true;
    this.reset({ x: 0, z: 0, heading: 0 });
  }

  // lake: bed(x, z) and contact(x, z, out) of LakeMap; null for the open sea
  setLake(lake) { this.lake = lake || null; if (this.built) { this._clearContact(); this._sound(); } return this; }

  reset(at) {
    if (this.built) this._clearContact();
    super.reset(at);
    if (this.built) this._sound();
  }

  // Where to put her back afloat when she sits too high to be pulled off: the nearest open water of at least 1.5 m, bow away from the shore. For reset().
  freeSpot(reach = 150) {
    const L = this.lake, [x0, , z0] = this.state.pos; if (!L) return null; const o = { d: 1e3, nx: 0, nz: 0, kind: null };
    for (let r = 0; r <= reach; r += 3) for (let k = 0, n = Math.max(1, Math.round(r * 1.5)); k < n; k++) {
      const a = k / n * 2 * Math.PI, x = x0 + r * Math.sin(a), z = z0 - r * Math.cos(a); if (!(L.bed(x, z) < -1.5) || (L.inside && !L.inside(x, z))) continue;
      o.d = 1e3; L.contact?.(x, z, o); if (o.d < 5) continue;
      const gx = L.bed(x + 4, z) - L.bed(x - 4, z), gz = L.bed(x, z + 4) - L.bed(x, z - 4); if (L.bed(x + 3, z) > -1.2 || L.bed(x - 3, z) > -1.2 || L.bed(x, z + 3) > -1.2 || L.bed(x, z - 3) > -1.2) continue;
      return { x, z, heading: Math.hypot(gx, gz) > 0.05 ? Math.atan2(-gx, gz) : this.state.heading };
    }
    return null;
  }

  _clearContact() {
    this.kick = 0; this.tiltBase = 0; this.legRate = 0; this.legLoad = 0; this.strikeNow = 0; this.weightOn = 0; this.rocking = 0; this.stuckFor = 0; this.fall = 0; this.nearGround = false; this.nearWall = false;
    this.touchSum = 0; this.touchMost = 0; this.scrapeSum = 0; this.jolt = 0; this.deepest = 0; this.water = 1e3;
    this.hit.fill(0); this.lam.fill(0); this.lamTick.fill(-9); this.gTick.fill(-9); this.wClear.fill(0); this.wAge.fill(99); this.gGrad.fill(NaN); this.drive.strike = 0;
    const s = this.state; s.aground = 0; s.touch = 0; s.touchKind = null; s.scrape = 0; s.propStrike = 0; s.stuck = false;
  }

  // Once per frame, from the pose that is shown: water under the keel, and how much air there is before anything can touch.
  _sound() {
    const lake = this.lake, st = this.state;
    if (!lake) { st.depthUnder = Infinity; this.room = 1e3; this.water = 1e3; return; }
    const p = st.pos, R = this.R, P = this.gp, K = this._legTip(this.tilt, this.skeg); let under = 1e3, least = 1e3, bow = 0, stern = 0;
    P[SKEG * 3] = K[0]; P[SKEG * 3 + 1] = K[1]; P[SKEG * 3 + 2] = K[2];
    for (let i = 0; i < SOUND.length; i++) {
      const k = SOUND[i], x = P[k * 3], y = P[k * 3 + 1], z = P[k * 3 + 2], bed = lake.bed(p[0] + R[0] * x + R[1] * y + R[2] * z, p[2] + R[6] * x + R[7] * y + R[8] * z), c = p[1] + R[3] * x + R[4] * y + R[5] * z - bed;
      if (i > 0 && c < under) under = c; if (c < least) least = c; if (i === 1) this.water = -bed; else if (i === 2) bow = bed; else if (i === 4) stern = bed;
    }
    this.fall = stern - bow || 0; // m, how much higher the ground lies under the stern than under the bow
    st.depthUnder = Number.isFinite(under) ? Math.max(0, under) : 1e3; this.room = Number.isFinite(least) ? least : 1e3; // no data: deep
  }

  step(dt, water, controls, wind, probe) {
    this.touchSum = 0; this.touchMost = 0; this.scrapeSum = 0; this.hit.fill(0); this.jolt = 0; this.deepest = 0;
    const lake = this.lake, t = clamp(dt, 0, 0.1) + H;
    if (lake) {
      const v = this.v, w = this.w, fast = Math.hypot(v[0], v[1], v[2]) + REACH * Math.hypot(w[0], w[1], w[2]);
      this.nearGround = this.room < 0.75 + fast * t; // the skeg is 0.3 m below the keel, waves lift and drop her, and a bank can rise at 45 degrees
      const was = this.nearWall; this.nearWall = false;
      if (lake.contact) { const o = this.near, p = this.state.pos; o.d = 1e3; lake.contact(p[0], p[2], o); this.nearWall = o.d < REACH + 0.3 + fast * t; }
      if (this.nearWall && !was) this.wClear.fill(0); // what was known about the distances is out of date
      const way = this.drive.gear, off = way !== 0 && Math.abs(this.lever) > 0.3 && way * this.fall > 0.02 && this.state.aground > 0.01 && this.state.speedOverGround < 0.8; // the lever pulls her towards deeper water
      this.rocking = clamp(this.rocking + (off ? dt / this.contact.rockTime : -2 * dt), 0, 1);
    } else this.nearGround = this.nearWall = false;
    super.step(dt, water, controls, wind, probe);
  }

  _substep(ts, controls, wind) {
    super._substep(ts, controls, wind); // moves her as if there were only water
    if (this.nearGround || this.nearWall) this._contacts();
    else if (this.kick > 0 || this.strikeNow > 0) { this._legFalls(1); this._strike(0); this.weightOn = 0; }
  }

  _publish(dt, count) {
    if (this.built && count) { // what the ground did, felt through the seat
      const h = this.hit, C = this.contact, a = Math.hypot(h[0], h[1], h[2]) / (H * count);
      if (a > 0) { const keep = a > C.felt ? (C.felt + C.feltRoom * (1 - Math.exp((C.felt - a) / C.feltRoom))) / a : 1; for (let r = 0; r < 3; r++) this.accSum[r] += keep * h[r] / H; }
    }
    super._publish(dt, count);
    if (!this.built) return;
    const st = this.state;
    st.aground += (clamp(this.weightOn, 0, 1) - st.aground) * (1 - Math.exp(-dt / 0.12)); if (st.aground < 1e-4) st.aground = 0;
    st.touch = this.touchSum; if (!(this.touchSum > 0)) st.touchKind = null; st.scrape = count ? this.scrapeSum / count : 0; st.propStrike = this.strikeNow;
    const held = this.lever < -0.5 && st.aground > 0.05 && st.speedOverGround < 0.12; this.stuckFor = held ? this.stuckFor + dt : 0; st.stuck = this.stuckFor > 6;
    this._sound();
  }

  // ---- hands, propeller and leg: with the leg kicked up, and with the bed close under the hull ----

  _driveAndAir(ts, controls, wind, cx, cz, b00, b01, b02, b20, b21, b22, planing) {
    const k = this.kick;
    if (k > 0) { this.tiltBase += clamp(clamp(+controls.trim || 0, 0, 1) * TILT_MAX - this.tiltBase, -TILT_RATE * H, TILT_RATE * H); this.tilt = this.tiltBase + k + TILT_RATE * H; } // BoatPhysics takes one step of the trim pump off again
    super._driveAndAir(ts, controls, wind, cx, cz, b00, b01, b02, b20, b21, b22, planing);
    if (k > 0) this.tilt = this.tiltBase + k; else this.tiltBase = this.tilt;
    if (this.water < 0.8 * LWL) this._shallow();
  }

  // Two things that shallow water does to any hull, both kept small. Near the critical speed sqrt(g h) the waves she makes
  // cannot run away from her and pile up into the solitary wave ahead: more resistance, a hump that the planing hull leaves
  // behind above it. Below that speed the water squeezed through under her runs faster and sucks her down (squat).
  // Both fade out where the lake is deeper than 0.8 of her waterline length (3.4 m).
  _shallow() {
    const C = this.contact, h = Math.max(0.25, this.water), U = this.waterU, V = Math.abs(U); if (V < 0.3 || this.wetArea < 0.05) return;
    const near = 1 - smooth(0.25 * LWL, 0.8 * LWL, h), Fh = V / Math.sqrt(G * h), M = this.M, b = this.b, R = this.R, cg = this.cg;
    const peak = Fh < 1 ? smooth(0.55, 0.95, Fh) : 1 - smooth(1.05, 1.6, Fh), c = C.waveDrag * this.mass * G * near * peak / V, ry = 0.25 - cg[1];
    if (c > 0) { const f = c * U, k = H * c; b[2] += f; b[3] += ry * f; b[4] += cg[0] * f; M[14] += k; M[15] += k * ry; M[16] += k * cg[0]; M[21] += k * ry * ry; M[22] += k * ry * cg[0]; M[28] += k * cg[0] * cg[0]; }
    const F = Math.min(0.12 * this.mass * G, C.squat * 0.5 * RHO * V * V * 5.5 * DRAFT / Math.max(0.15, h - DRAFT)) * near * (1 - smooth(0.8, 1.2, Fh)), z = 0.35 - cg[2]; // 5.5 m2 of bottom, a little aft of midships
    b[0] -= F * R[3]; b[1] -= F * R[4]; b[2] -= F * R[5]; b[3] += z * F * R[4]; b[4] -= z * F * R[3];
  }

  // ---- contact ----

  _contacts() {
    const u = this.u, v = this.v, w = this.w, R = this.R, pos = this.pPos, C = this.contact;
    u[0] = v[0]; u[1] = v[1]; u[2] = v[2]; u[3] = w[0]; u[4] = w[1]; u[5] = w[2];
    this.nc6 = 0; this.skegOn = -1;
    if (this.nearGround) this._groundPoints(); else this._legFalls(1);
    const walls = this.nc6;
    if (this.nearWall) this._wallPoints();
    const n = this.nc6;
    let weight = 0;
    if (n) {
      const moved = this._impulses(n);
      if (moved) {
        this.jolt = Math.max(this.jolt, Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) / H);
        for (let r = 0; r < 3; r++) { this.hit[r] += u[r] - v[r]; v[r] = u[r]; w[r] = u[3 + r]; }
        // the substep is taken again from where it began, with the velocity the ground has left her
        const p = this.pos, q = this.q, o = this.pQ, x = o[0], y = o[1], z = o[2], s = o[3], h = H / 2;
        for (let r = 0; r < 3; r++) p[r] = pos[r] + H * (R[r * 3] * v[0] + R[r * 3 + 1] * v[1] + R[r * 3 + 2] * v[2]);
        q[0] = x + h * (s * w[0] + y * w[2] - z * w[1]); q[1] = y + h * (s * w[1] + z * w[0] - x * w[2]); q[2] = z + h * (s * w[2] + x * w[1] - y * w[0]); q[3] = s - h * (x * w[0] + y * w[1] + z * w[2]);
        const l = 1 / Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]); q[0] *= l; q[1] *= l; q[2] *= l; q[3] *= l;
        const lam = this.lam, J = this.cJ;
        for (let c = 0; c < walls; c++) { const id = this.cId[c] * 3, o2 = c * 18; weight += lam[id] * (R[3] * J[o2] + R[4] * J[o2 + 1] + R[5] * J[o2 + 2]) + lam[id + 1] * (R[3] * J[o2 + 6] + R[4] * J[o2 + 7] + R[5] * J[o2 + 8]) + lam[id + 2] * (R[3] * J[o2 + 12] + R[4] * J[o2 + 13] + R[5] * J[o2 + 14]); }
      }
      // Out of a wall she is moved, not thrown: no speed comes from it.
      let px = 0, pz = 0; const G2 = this.cGap, D = this.cPlan;
      for (let c = walls; c < n; c++) { const need = G2[c] - (px * D[c * 2] + pz * D[c * 2 + 1]); if (need > 0) { px += 0.3 * need * D[c * 2]; pz += 0.3 * need * D[c * 2 + 1]; } }
      const l = Math.hypot(px, pz), most = C.pushOut * H; if (l > 0) { const f = l > most ? most / l : 1; this.pos[0] += px * f; this.pos[2] += pz * f; }
    }
    this.weightOn += (weight / (H * this.mass * G) - this.weightOn) * 0.2;
    if (this.nearGround) this._legAfter();
  }

  _legTip(eps, out) { // boat axes, at the tilt eps
    const s = Math.sin(eps), c = Math.cos(eps), arm = PIVOT_Z - STEER_Z + SKEG_DZ * c - SKEG_DY * s;
    out[0] = arm * Math.sin(this.delta); out[1] = PIVOT_Y + SKEG_DY * c + SKEG_DZ * s; out[2] = STEER_Z + arm * Math.cos(this.delta); return out;
  }

  _groundPoints() {
    const lake = this.lake, P = this.gp, R = this.R, pos = this.pPos, cg = this.cg, u = this.u, C = this.contact, N = this.normal, lean = Math.abs(R[3]) > 0.3 || R[4] < 0.8;
    const muK = 1 - (1 - C.rock) * this.rocking, speed2 = u[0] * u[0] + u[2] * u[2];
    this._legTip(this.tilt, this.skeg); P[SKEG * 3] = this.skeg[0]; P[SKEG * 3 + 1] = this.skeg[1]; P[SKEG * 3 + 2] = this.skeg[2];
    this.legGap = 1e3;
    for (let i = 0; i < NG; i++) {
      if (i >= NK + NCH && i < SKEG && !lean) continue;
      const rx = P[i * 3] - cg[0], ry = P[i * 3 + 1] - cg[1], rz = P[i * 3 + 2] - cg[2];
      const x = pos[0] + R[0] * rx + R[1] * ry + R[2] * rz, y = pos[1] + R[3] * rx + R[4] * ry + R[5] * rz, z = pos[2] + R[6] * rx + R[7] * ry + R[8] * rz, bed = lake.bed(x, z);
      const vx = u[0] + u[4] * rz - u[5] * ry, vy = u[1] + u[5] * rx - u[3] * rz, vz = u[2] + u[3] * ry - u[4] * rx;
      const wx = R[0] * vx + R[1] * vy + R[2] * vz, wy = R[3] * vx + R[4] * vy + R[5] * vz, wz = R[6] * vx + R[7] * vy + R[8] * vz, over = Math.abs(wx) + Math.abs(wz);
      // The ground under a point rises no faster than a bank of 50 degrees. Anything steeper is a step in the map: she meets it as a ramp in
      // the direction the ground rises there, up which she goes and down again. So nothing can ever appear inside her.
      const g = i * 8, F = this.gGrad, known = this.gTick[i] === this.tick - 1; let at = known ? this.gBed[i] : Math.min(bed, y); const step = bed > at + 1.2 * over * H + 0.003;
      if (step) {
        if (!(F[g + 6] || F[g + 7]) || !known) { this._slope(i, x, z, bed); let a = F[g + 4], b = F[g + 5], q = Math.hypot(a, b); if (q < 0.1) { a = wx; b = wz; q = Math.hypot(a, b); } q = q > 0.05 ? C.climb / q : 0; F[g + 6] = a * q; F[g + 7] = b * q; }
        at = Math.min(bed, at + (F[g + 6] * wx + F[g + 7] * wz + C.lift) * H);
      } else { at = bed; F[g + 6] = F[g + 7] = 0; }
      this.gBed[i] = at; this.gTick[i] = this.tick;
      const deep = at - y; if (i === SKEG) this.legGap = -deep;
      if (!(deep > -0.02 - H * (over + Math.max(0, -wy)))) continue; // cannot get there in this substep, even up a bank of 45 degrees
      let gx = F[g + 6], gz = F[g + 7]; if (!step) { this._slope(i, x, z, bed); gx = F[g]; gz = F[g + 1]; }
      const l = 1 / Math.sqrt(1 + gx * gx + gz * gz), pen = deep * l; gx *= -l; gz *= -l; // normal (gx, l, gz)
      const vn = wx * gx + wy * l + wz * gz;
      if (pen - H * vn <= 0) continue;
      N[0] = R[0] * gx + R[3] * l + R[6] * gz; N[1] = R[1] * gx + R[4] * l + R[7] * gz; N[2] = R[2] * gx + R[5] * l + R[8] * gz;
      // spring and damper, taken at the end of the substep: as firm as they are, they cannot overshoot
      const more = 1 + Math.max(0, pen) / C.firm, hk = H * C.stiff * more, gamma = 1 / (H * hk + H * C.damp * more);
      const dry = smooth(0, 0.4, bed), mu = Math.min(C.muMost, C.muWet + (C.muDry - C.muWet) * dry + C.plough * speed2) * muK;
      let cap = Infinity;
      if (i === SKEG) { cap = this._legHolds(vz, mu); this.skegOn = this.nc6; }
      // first direction along the surface: fore and aft
      const d = N[2], tl = 1 / Math.sqrt(Math.max(1e-6, 1 - d * d));
      this._add(i, rx, ry, rz, N[0], N[1], N[2], -d * N[0] * tl, -d * N[1] * tl, (1 - d * d) * tl, gamma, pen > 0 ? hk * pen * gamma : pen / H, -1e9, cap, mu);
      this.deepest = Math.max(this.deepest, pen);
    }
  }

  // Slope of the bed under a point, read half a metre to each side, so that the creases of the depth grid do not kick; kept until she has moved on.
  // The gentler of the two sides counts: a step beside the point is not the slope of the ground it stands on.
  _slope(i, x, z, here) {
    const g = this.gGrad, o = i * 8; if (Math.abs(x - g[o + 2]) + Math.abs(z - g[o + 3]) < 0.12) return;
    const L = this.lake, a = L.bed(x + 0.5, z) - here, b = here - L.bed(x - 0.5, z), c = L.bed(x, z + 0.5) - here, d = here - L.bed(x, z - 0.5);
    g[o] = 2 * gentler(a, b); g[o + 1] = 2 * gentler(c, d); g[o + 2] = x; g[o + 3] = z; g[o + 4] = a + b; g[o + 5] = c + d; if (!(a + b + c + d < 1e9)) g[o] = g[o + 1] = g[o + 4] = g[o + 5] = 0;
  }

  // Greatest push the ground can give the leg before it swings up about its pivot. It is free to swing when she goes ahead; dragged astern it
  // jams against its stop while it hangs low, and in reverse gear a latch holds it.
  _legHolds(aft, mu) { // aft: speed of the skeg over the ground towards the stern, m/s
    const s = Math.sin(this.tilt), c = Math.cos(this.tilt), back = SKEG_DZ * c - SKEG_DY * s, down = -SKEG_DY * c - SKEG_DZ * s;
    if (this.tilt >= KICK_MAX - 1e-3 || (this.drive.gear < 0 && this.kick < 0.02)) return this.legCap = Infinity;
    const arm = back + mu * down * clamp(-aft / 0.1, -1, 1); if (arm < 0.05) return this.legCap = Infinity;
    return this.legCap = H * Math.max(20, LEG_MOMENT + this.drive.thrust * HUB_ARM + LEG_DAMP * this.legRate) / arm;
  }

  _legAfter() {
    let on = 0;
    if (this.skegOn >= 0) {
      const f = this.lam[SKEG * 3]; on = f > 0 ? 1 : 0;
      if (f > 0 && f >= 0.98 * this.legCap) { // it gives way and swings up until the skeg only ploughs a centimetre deep
        const s = Math.sin(this.tilt), c = Math.cos(this.tilt), gain = Math.max(0.15, this.R[4] * (SKEG_DZ * c - SKEG_DY * s) + this.R[5] * (-SKEG_DZ * s - SKEG_DY * c));
        const up = clamp((-this.legGap - 0.01) / gain, 0, Math.min(KICK_RATE * H, KICK_MAX - this.tilt)), rate = up / H;
        if (rate > this.legRate + 2) this.touchSum += LEG_INERTIA * (rate - this.legRate) / 0.6;
        this.kick += up; this.legRate += (rate - this.legRate) * 0.3;
      } else this.legRate = 0;
    }
    if (!on) this._legFalls(this.legGap > 0.02 ? 1 : 0);
    this._strike(on);
  }
  _legFalls(free) { this.legRate = 0; if (this.kick > 0 && free) this.kick = Math.max(0, this.kick - Math.min(LEG_FALL * H, Math.max(0, this.nearGround ? this.legGap : 1) / 0.6)); }
  _strike(on) { // how badly the drive is digging: blades turning in gravel, or the leg dragged through it
    const v = this.v, k = on ? Math.max(Math.abs(this.drive.propRpm) / 1500, Math.hypot(v[0], v[2]) / 5) : 0, hard = Math.min(1, 0.8 * k + Math.min(0.2, 2 * k)); // 0 when she only lies on it
    this.strikeNow += (hard - this.strikeNow) * (hard > this.strikeNow ? 0.35 : 0.035); if (this.strikeNow < 1e-3) this.strikeNow = 0; this.drive.strike = this.strikeNow;
  }

  _wallPoints() {
    const T = this.wp, O = this.wo, n = this.nw, m = this.nwAll, R = this.R, u = this.u, clear = this.wClear, N = this.wn;
    const fast = Math.hypot(u[0], u[1], u[2]) + REACH * Math.hypot(u[3], u[4], u[5]), margin = fast * H + 0.02, used = (fast + 0.4) * H; // 0.4 m/s: things may appear while tiles load
    const sd = Math.sin(this.delta), cd = Math.cos(this.delta), se = Math.sin(this.tilt), ce = Math.cos(this.tilt), arm = PLATE_DZ * ce - PLATE_DY * se, leg = (m - 1) * 3;
    T[leg] = arm * sd; T[leg + 1] = PIVOT_Y + PLATE_DY * ce + PLATE_DZ * se; T[leg + 2] = STEER_Z + arm * cd;
    const gaps = this.wGap;
    for (let k = 0; k <= n; k++) {
      const i = k === n ? m - 1 : k; clear[i] -= used; gaps[i] = 1e3; if (clear[i] > margin) continue; // it cannot be there yet
      this._stand(i); const gap = gaps[i] = clear[i] = this._ask(i); if (gap < 0.05 + margin) this._wall(i, gap);
    }
    // A post or the end of a jetty can stand between two points. Seen from both ends of the edge the way out then turns inwards, and
    // where the two directions meet lies the nearest place on the edge: exact for anything round.
    for (let i = 0; i < n; i++) {
      const j = i + 1 < n ? i + 1 : 0, near = 0.23 + margin; if (gaps[i] > near && gaps[j] > near) continue;
      if (gaps[i] > 1e2) { this._stand(i); gaps[i] = this._ask(i); } if (gaps[j] > 1e2) { this._stand(j); gaps[j] = this._ask(j); }
      const s = n + i, a = i * 3, b = j * 3, dx = T[b] - T[a], dz = T[b + 2] - T[a + 2], ox = O[s * 2], oz = O[s * 2 + 1];
      // both ways out in boat axes, along the edge over inwards
      const ax = R[0] * N[i * 2] + R[6] * N[i * 2 + 1], az = R[2] * N[i * 2] + R[8] * N[i * 2 + 1], bx = R[0] * N[j * 2] + R[6] * N[j * 2 + 1], bz = R[2] * N[j * 2] + R[8] * N[j * 2 + 1];
      const ia = -(ax * ox + az * oz), ib = -(bx * ox + bz * oz); if (ia < 0.03 || ib < 0.03) continue;
      const ta = (ax * dx + az * dz) / ia, tb = (bx * dx + bz * dz) / ib; if (!(ta < -0.01 && tb > 0.01)) continue;
      const f = ta / (ta - tb); T[s * 3] = T[a] + f * dx; T[s * 3 + 1] = T[a + 1] + f * (T[b + 1] - T[a + 1]); T[s * 3 + 2] = T[a + 2] + f * dz;
      this._stand(s); this.wAge[s] = 99; this._wall(s, this._ask(s));
    }
  }
  _stand(i) { // point i of the outline: its arm from the centre of gravity in boat axes, and its place in the world
    const T = this.wp, R = this.R, pos = this.pPos, cg = this.cg, e = this.arm, x = e[0] = T[i * 3] - cg[0], y = e[1] = T[i * 3 + 1] - cg[1], z = e[2] = T[i * 3 + 2] - cg[2];
    e[3] = pos[0] + R[0] * x + R[1] * y + R[2] * z; e[4] = pos[2] + R[6] * x + R[7] * y + R[8] * z;
  }

  // Distance to the nearest solid thing and the way out of it. While the point has moved less than a few centimetres since it was last asked for, straight on from there.
  _ask(i) {
    const x = this.arm[3], z = this.arm[4], A = this.wAt, N = this.wn, age = this.wAge, mx = x - A[i * 2], mz = z - A[i * 2 + 1];
    if (age[i] < 12 && mx * mx + mz * mz < 0.0016) { age[i]++; return this.wd[i] + mx * N[i * 2] + mz * N[i * 2 + 1]; }
    const o = this.near; o.d = 1e3; o.nx = 0; o.nz = 0; o.kind = null; this.lake.contact(x, z, o); if (!Number.isFinite(o.d + o.nx + o.nz)) { o.d = 1e3; o.nx = o.nz = 0; }
    N[i * 2] = o.nx; N[i * 2 + 1] = o.nz; A[i * 2] = x; A[i * 2 + 1] = z; age[i] = 0; this.wKind[i] = o.kind ?? null; return this.wd[i] = o.d - this.contact.skin;
  }

  _wall(i, gap) {
    const R = this.R, u = this.u, rx = this.arm[0], ry = this.arm[1], rz = this.arm[2], C = this.contact, nx = this.wn[i * 2], nz = this.wn[i * 2 + 1], O = this.wo;
    const a = R[0] * nx + R[6] * nz, b = R[1] * nx + R[7] * nz, c = R[2] * nx + R[8] * nz;
    if (a * O[i * 2] + c * O[i * 2 + 1] > 0.35) return; // this side of the hull looks away from it
    const vn = a * (u[0] + u[4] * rz - u[5] * ry) + b * (u[1] + u[5] * rx - u[3] * rz) + c * (u[2] + u[3] * ry - u[4] * rx);
    if (this.wKind[i] === 'shore') { // no wall there: earth that gives way and does not spring back
      if (gap < 0 && vn < 0) this._add(NG + i, rx, ry, rz, a, b, c, -R[0] * nz + R[6] * nx, -R[1] * nz + R[7] * nx, -R[2] * nz + R[8] * nx, 1, -1e9, 0, H * (C.bank - C.bankRise * gap), C.muWall);
      return;
    }
    if (gap + H * vn > C.rubber) return;
    // Hard limit: until it touches it may close the gap within this substep and no more; then it stops, or bounces a little. Before that the rubber takes what it can.
    const stop = gap > 0.003 ? -gap / H : vn < -C.bounceFrom ? -C.bounce * vn : 0, k = this.nc6, gamma = 1 / (H * H * C.rubberStiff + H * C.rubberDamp), pen = C.rubber - gap;
    if (this._add(NG + i, rx, ry, rz, a, b, c, -R[0] * nz + R[6] * nx, -R[1] * nz + R[7] * nx, -R[2] * nz + R[8] * nx, gamma, pen > 0 ? H * C.rubberStiff * Math.min(pen, C.rubber) * gamma : pen / H, stop, Infinity, C.muWall)) { this.cGap[k] = Math.max(0, -gap - 0.002); this.cPlan[k * 2] = nx; this.cPlan[k * 2 + 1] = nz; }
  }

  // One contact at the arm r with the normal n and the direction t along the surface, all in boat axes.
  _add(id, rx, ry, rz, nx, ny, nz, tx, ty, tz, gamma, rhs, stop, cap, mu) {
    const c = this.nc6; if (c >= MOST) return false; this.nc6 = c + 1;
    const J = this.cJ, o = c * 18, sx = ny * tz - nz * ty, sy = nz * tx - nx * tz, sz = nx * ty - ny * tx;
    this._row(o, rx, ry, rz, nx, ny, nz); this._row(o + 6, rx, ry, rz, tx, ty, tz); this._row(o + 12, rx, ry, rz, sx, sy, sz);
    for (let r = 0; r < 3; r++) this.cA[c * 3 + r] = this._respond(o + r * 6);
    const u = this.u; this.cV0[c] = J[o] * u[0] + J[o + 1] * u[1] + J[o + 2] * u[2] + J[o + 3] * u[3] + J[o + 4] * u[4] + J[o + 5] * u[5];
    this.cId[c] = id; this.cGamma[c] = gamma; this.cRhs[c] = rhs; this.cStop[c] = stop; this.cCap[c] = cap; this.cMu[c] = mu; this.cGap[c] = 0; return true;
  }
  _row(o, rx, ry, rz, x, y, z) { const J = this.cJ; J[o] = x; J[o + 1] = y; J[o + 2] = z; J[o + 3] = ry * z - rz * y; J[o + 4] = rz * x - rx * z; J[o + 5] = rx * y - ry * x; }
  // What a unit impulse along a row does to the six speeds, by the factorised mass matrix that _solve() has left in M; returns what it does along the row itself.
  _respond(o) {
    const M = this.M, J = this.cJ, W = this.cW, x = this.x6;
    for (let i = 0; i < 6; i++) { let s = J[o + i]; for (let k = 0; k < i; k++) s -= M[k * 6 + i] * x[k]; x[i] = s / M[i * 7]; }
    let self = 0; for (let i = 0; i < 6; i++) self += x[i] * x[i];
    for (let i = 5; i >= 0; i--) { let s = x[i]; for (let k = i + 1; k < 6; k++) s -= M[i * 6 + k] * x[k]; x[i] = s / M[i * 7]; W[o + i] = x[i]; }
    return self;
  }
  _push(o, f) { const W = this.cW, u = this.u; u[0] += W[o] * f; u[1] += W[o + 1] * f; u[2] += W[o + 2] * f; u[3] += W[o + 3] * f; u[4] += W[o + 4] * f; u[5] += W[o + 5] * f; }
  _along(o) { const J = this.cJ, u = this.u; return J[o] * u[0] + J[o + 1] * u[1] + J[o + 2] * u[2] + J[o + 3] * u[3] + J[o + 4] * u[4] + J[o + 5] * u[5]; }

  _impulses(n) {
    const lam = this.lam, A = this.cA, tick = this.tick;
    for (let c = 0; c < n; c++) { // begin with the impulses of the last substep
      const id = this.cId[c], l = id * 3, o = c * 18;
      if (this.lamTick[id] !== tick - 1) lam[l] = lam[l + 1] = lam[l + 2] = 0;
      else { lam[l] = Math.min(lam[l], this.cCap[c]); if (lam[l] > 0) this._push(o, lam[l]); if (lam[l + 1]) this._push(o + 6, lam[l + 1]); if (lam[l + 2]) this._push(o + 12, lam[l + 2]); }
      this.lamTick[id] = tick;
    }
    let any = false;
    for (let it = 0; it < ITERATIONS; it++) {
      let change = 0;
      for (let c = 0; c < n; c++) {
        const l = this.cId[c] * 3, o = c * 18, a = c * 3;
        if (lam[l] > 0 || lam[l + 1] || lam[l + 2]) { // friction: stop the sliding, but with no more than mu times the pressure
          let p = lam[l + 1] - this._along(o + 6) / A[a + 1], q = lam[l + 2] - this._along(o + 12) / A[a + 2]; const most = this.cMu[c] * lam[l], f = Math.sqrt(p * p + q * q); if (f > most) { p *= most / f; q *= most / f; }
          this._push(o + 6, p - lam[l + 1]); this._push(o + 12, q - lam[l + 2]); lam[l + 1] = p; lam[l + 2] = q;
        }
        const g = this.cGamma[c], was = lam[l], v = this._along(o), now = clamp(Math.max(was - (v - this.cRhs[c] + g * was) / (A[a] + g), was - (v - this.cStop[c]) / A[a]), 0, this.cCap[c]);
        if (now !== was) { this._push(o, now - was); lam[l] = now; change = Math.max(change, Math.abs(now - was)); }
        if (now > 0) any = true;
      }
      if (change < 0.02) break; // N s
    }
    if (any) for (let c = 0; c < n; c++) { // for the ear
      const id = this.cId[c], l = id * 3, f = lam[l]; if (!(f > 0)) continue; const o = c * 18;
      if (this.cV0[c] < -0.25) { this.touchSum += f; if (f > this.touchMost) { this.touchMost = f; const s = this.state, J = this.cJ, R = this.R, P = id < NG ? this.gp : this.wp, k = (id < NG ? id : id - NG) * 3, x = P[k], y = P[k + 1], z = P[k + 2]; s.touchKind = id < NG ? 'ground' : this.wKind[id - NG] ?? 'wall'; for (let r = 0; r < 3; r++) s.touchAt[r] = s.pos[r] + R[r * 3] * x + R[r * 3 + 1] * y + R[r * 3 + 2] * z; } }
      this.scrapeSum += (Math.abs(lam[l + 1] * this._along(o + 6)) + Math.abs(lam[l + 2] * this._along(o + 12))) / H;
    }
    return any;
  }
}

const SOUND = [SKEG, 5, 3, 6, 8]; // points read once a frame: skeg, amidships, forefoot, aft of midships, transom
