// What the solver tells the rest of the game once per frame: the pressure on the water, for the wake, and where water
// is thrown off the hull, for the spray. Both are read out of the strip solution itself, never invented beside it.

const G = 9.81, RHO = 1000;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const PNX = 24, PNZ = 64, PX = 1.15, PZ0 = -2.75, PZ1 = 2.6;

export function makePressure() {
  return { nx: PNX, nz: PNZ, x0: -PX, x1: PX, z0: PZ0, z1: PZ1, data: new Float32Array(PNX * PNZ) };
}

// Shares of a half-section's load between the keel and x = u * width (u 0..1).
// growing: Wagner's 1 / sqrt(1 - u^2), highest at the spray root; full: flow separated at the chine, highest at the keel.
const growing = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : Math.asin(u) * 2 / Math.PI);
const full = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : (u * Math.sqrt(1 - u * u) + Math.asin(u)) * 2 / Math.PI);
const wedge = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * (2 - u)); // hydrostatic under a V bottom, zero at the waterline

const work = new Float64Array(PNX * PNZ);

export function fillPressure(b) {
  const P = b.pressure, S = b.strips, R = b.R, cg = b.cg, dx = 2 * PX / PNX, dz = (PZ1 - PZ0) / PNZ, h = b.state.heading, ch = Math.cos(h), sh = Math.sin(h);
  const b00 = R[0] * ch + R[6] * sh, b01 = R[1] * ch + R[7] * sh, b02 = R[2] * ch + R[8] * sh;
  const b20 = -R[0] * sh + R[6] * ch, b21 = -R[1] * sh + R[7] * ch, b22 = -R[2] * sh + R[8] * ch;
  const w = work; w.fill(0);
  for (let j = 0; j < b.nc; j++) {
    const half = 0.5 * S.dz * b22, xc = b.cxc[j], yk = b.cyk[j], rise = (b.cyc[j] - yk) / xc;
    for (let k = 0; k < 2; k++) {
      const o = j * 2 + k, s = k ? 1 : -1, dyn = b.sumDyn[o], hyd = b.sumHyd[o];
      if (dyn === 0 && hyd === 0) continue;
      const wet = b.FC[o], f0 = b.F0[o], m = 0.5 * (b.m[o] + b.m[o + 2]), a = 0.5 * (b.a[j] + b.a[j + 1]);
      // widths over which the two parts act; a pushed-under chine leaves the water at the side
      const widthD = Math.max(0.12, xc * Math.max(wet, 0.02)), reach = a > yk ? (a - yk) / Math.max(0.02, rise - m) : 0;
      const widthH = Math.max(0.1, Math.min(xc + 0.04, reach > 0 ? reach : xc));
      // the outer edge in plan: outwards and up along the panel
      const run = b00 * s + b01 * rise, z0 = b21 * (yk + 0.4 * rise * widthD) + b22 * b.cz[j], x0 = b01 * yk + b02 * b.cz[j];
      const zi0 = Math.max(0, Math.floor((z0 - half - PZ0) / dz)), zi1 = Math.min(PNZ - 1, Math.floor((z0 + half - PZ0) / dz));
      const span = Math.abs(run) < 0.2 ? 0.2 * Math.sign(run || s) : run;
      const xe = x0 + span * Math.max(widthD, widthH), lo = Math.min(x0, xe), hi = Math.max(x0, xe);
      const xi0 = Math.max(0, Math.floor((lo + PX) / dx)), xi1 = Math.min(PNX - 1, Math.floor((hi + PX) / dx));
      for (let xi = xi0; xi <= xi1; xi++) {
        const e0 = (-PX + xi * dx - x0) / span, e1 = (-PX + (xi + 1) * dx - x0) / span, u0 = Math.min(e0, e1), u1 = Math.max(e0, e1);
        const g = (growing(u1 / widthD) - growing(u0 / widthD)) * (1 - f0) + (full(u1 / widthD) - full(u0 / widthD)) * f0;
        const load = dyn * g + hyd * (wedge(u1 / widthH) - wedge(u0 / widthH));
        for (let zi = zi0; zi <= zi1; zi++) {
          const c0 = Math.max(PZ0 + zi * dz, z0 - half), c1 = Math.min(PZ0 + (zi + 1) * dz, z0 + half);
          if (c1 > c0) w[zi * PNX + xi] += load * (c1 - c0) / (2 * half);
        }
      }
    }
  }
  // Two passes of 1-2-1 each way: takes out the grid's own steps and keeps the total.
  const D = P.data, k = 1 / (dx * dz);
  for (let pass = 0; pass < 2; pass++) {
    for (let z = 0; z < PNZ; z++) { let last = w[z * PNX]; for (let x = 0; x < PNX; x++) { const i = z * PNX + x, v = w[i], n = x < PNX - 1 ? w[i + 1] : v; w[i] = 0.25 * last + 0.5 * v + 0.25 * n; last = v; } }
    for (let x = 0; x < PNX; x++) { let last = w[x]; for (let z = 0; z < PNZ; z++) { const i = z * PNX + x, v = w[i], n = z < PNZ - 1 ? w[i + PNX] : v; w[i] = 0.25 * last + 0.5 * v + 0.25 * n; last = v; } }
  }
  for (let i = 0; i < D.length; i++) D[i] = w[i] * k;
}

// ---- spray sources ----

const PER_SIDE = 14, BOWS = 4, Z0 = -1.95, STEP = 0.32; // fixed places along each chine up to the transom, so sheets stay continuous

// x, y, z: where the jet is torn from the water, on the bottom inside the chine or at the chine where that is under water.
// wet: 0..1, how much the chine itself cuts the surface here.
export function makeEmitters() {
  const list = [], add = (kind, side, len, z) => list.push({ x: 0, y: 0, z: 0, ox: side, oz: 0, dx: side, dy: 0, dz: 0, speed: 0, flow: 0, len, side, kind, active: false, at: z, q: 0, out: 0, fwd: 0, up: 0, ru: 1, wet: 0 });
  for (const side of [-1, 1]) for (let i = 0; i < PER_SIDE; i++) add(i < BOWS ? 'bow' : 'chine', side, STEP, Z0 + i * STEP);
  add('transom', -1, 0.75, 0); add('transom', 1, 0.75, 0); add('prop', 1, 0.33, 0);
  return list;
}

const flow = new Float64Array(PER_SIDE), out = new Float64Array(PER_SIDE), fwd = new Float64Array(PER_SIDE), up = new Float64Array(PER_SIDE), rootU = new Float64Array(PER_SIDE), touch = new Float64Array(PER_SIDE);
// shared between the two nearest places. u: where on the panel it starts, 0 keel .. 1 chine
function put(z, q, vo, vf, vu, u) {
  const f = clamp((z - Z0) / STEP, 0, PER_SIDE - 1.001), i = f | 0, a = f - i;
  for (let n = 0; n < 2; n++) { const w = q * (n ? a : 1 - a), j = i + n; flow[j] += w; out[j] += w * vo; fwd[j] += w * vf; up[j] += w * vu; rootU[j] += w * u; }
}

let body = null, sinH = 0, cosH = 1; // of the boat being read, so that no closures are made every frame
function place(e, x, y, z) {
  const R = body.R, p = body.state.pos;
  e.x = p[0] + R[0] * x + R[1] * y + R[2] * z; e.y = p[1] + R[3] * x + R[4] * y + R[5] * z; e.z = p[2] + R[6] * x + R[7] * y + R[8] * z;
}
function aim(e, side, ahead, rise) { // velocity in the world from its parts to starboard, along the heading and up
  const vx = cosH * side + sinH * ahead, vz = sinH * side - cosH * ahead, v = Math.hypot(vx, rise, vz);
  e.speed = v;
  if (v > 1e-6) { e.dx = vx / v; e.dy = rise / v; e.dz = vz / v; }
}
const PRESS = 0.28; // share of the hull's own slope that the jets have to follow
const along = (a, f, n) => a[n] + (a[n + 1] - a[n]) * (f - n);

export function fillEmitters(b, dt) {
  const E = b.emitters, S = b.strips, st = b.state, h = st.heading, sh = Math.sin(h), ch = Math.cos(h), U = Math.max(0, b.waterU);
  const keep = Math.exp(-dt / 0.045), dz = S.dz;
  body = b; sinH = sh; cosH = ch; const bow = Math.max(0, -b.R[5]); // slope of the keel, bow up
  for (let k = 0; k < 2; k++) {
    const s = k ? 1 : -1;
    // Heeled over in a turn the outer bottom stands steep. What it pushes aside stays a crest at the waterline: only the fast part
    // flies, and low, or it would hang beside the hull long after the water that threw it has gone by.
    const lean = smooth(0.08, 0.26, s * b.R[3]), low = 0.36 - 0.24 * lean, slow = 1.6 + 1.2 * lean;
    flow.fill(0); out.fill(0); fwd.fill(0); up.fill(0); rootU.fill(0); touch.fill(0);
    for (let j = 0; j < b.nc; j++) {
      const o = j * 2 + k, FC = b.FC[o], F0 = b.F0[o], xc = b.cxc[j];
      if (FC <= 0) continue;
      const m = 0.5 * (b.m[o] + b.m[o + 2]), rise = Math.max(b.coef.blunt * xc + 0.004, Math.abs(b.cyc[j] - b.cyk[j] - m * xc)), t = rise / xc, vup = b.vup[o];
      const fa = b.f[o], fb = b.f[o + 2], df = fb - fa, root = Math.abs(df) > 1e-3 ? (clamp(fb, 0, 1) - clamp(fa, 0, 1)) / df : fa > 0 && fa < 1 ? 1 : 0;
      const tilt = Math.atan(t); // slope of the panel against the water
      if (root > 0.01 && vup > 0.05) {
        // Wagner: the edge of the wetted part runs outwards at c' and throws a jet of thickness c tan^2 / 2 pi.
        // Along the hull the edge is swept by the headway: the jet leaves square to it at twice its speed.
        const c = xc * clamp(b.F1[o] / root, 0.02, 1), run = Math.min(16, 1.4 * vup / t), al = Math.atan2(run, Math.max(0.3, U)), edge = run * Math.cos(al);
        const v = 1.75 * edge, thick = c * t * t / (2 * Math.PI);
        // It leaves flatter than the panel stands, so it clears the chine from below; the bow-up hull slides over it and presses it down.
        const vo = v * Math.cos(al), vf = v * Math.sin(al), vu = Math.max((0.16 - 0.06 * lean) * vo, vo * Math.tan(clamp(0.72 * tilt, 0.1, low)) - PRESS * (U - vf) * bow);
        // Well over half of it flies; the thick rest stays with the crest beside the hull. Slow jets fall back at once.
        put(b.cz[j], 0.62 * smooth(slow, slow + 3.4, v) * thick * run * root * dz / STEP, vo, vf, vu, c / xc);
      }
      const dc = 0.5 * (b.dc[o] + b.dc[o + 2]); // depth of the chine
      if (F0 > 0 && b.vn[o] > 0.15) { // wet chine: the cross-flow curls off the edge, slow and thick, and stays under water once the edge lies deep
        const v = 1.7 * b.vn[o] + 0.05 * U;
        put(b.cz[j], 0.0055 * xc * v * F0 * (1 - smooth(0.03, 0.15, dc)) * dz / STEP, v * 0.85, 0.05 * U, v * 0.55, 1);
      }
      if (F0 > 0) { const i = Math.round((b.cz[j] - Z0) / STEP); if (i >= 0 && i < PER_SIDE) touch[i] = Math.max(touch[i], F0 * (1 - 0.6 * smooth(0.05, 0.3, dc))); }
      // the flare forward, when the bow goes in deep
      if (dc > 0.02 && b.cz[j] < -0.4 && vup > 0.4) {
        const sb = b.cs[j], cb = b.cc[j], v = Math.min(11, 1.5 * vup / Math.max(0.35, sb / Math.max(0.2, cb)));
        put(b.cz[j], 0.02 * Math.min(0.3, dc) * v * dz / STEP * 3, v * cb, 0.15 * U, v * sb * 0.8, 1);
      }
    }
    for (let i = 0; i < PER_SIDE; i++) {
      const e = E[k * PER_SIDE + i], q = flow[i];
      e.q = e.q * keep + q * (1 - keep);
      if (q > 1e-7) { const a = e.out === 0 ? 1 : 1 - keep; e.out += (out[i] / q - e.out) * a; e.fwd += (fwd[i] / q - e.fwd) * a; e.up += (up[i] / q - e.up) * a; e.ru += (rootU[i] / q - e.ru) * a; }
      const g = clamp((e.at - S.z[0]) / dz, 0, b.n - 1.001), n = g | 0, yk = along(S.yk, g, n);
      place(e, s * along(S.xc, g, n) * e.ru, yk + (along(S.yc, g, n) - yk) * e.ru - 0.015, e.at);
      e.ox = s * ch; e.oz = s * sh;
      aim(e, s * e.out, e.fwd, e.up);
      e.wet += (touch[i] - e.wet) * (1 - keep);
      e.flow = e.q; e.active = e.q > 3e-4 && e.speed > 0.8;
      if (!e.active) e.flow = 0;
    }
  }
  // Behind a dry transom the water closes in and springs up; it is dragged along a little.
  const dry = b.transomDry || 0, n = b.n - 1, spring = Math.sqrt(2 * G * Math.max(0.02, b.transomDraft || 0));
  for (let k = 0; k < 2; k++) {
    const e = E[2 * PER_SIDE + k], s = k ? 1 : -1;
    place(e, s * 0.42, 0.5 * (S.yk[n] + S.yc[n]), S.transomZ);
    e.ox = -sh; e.oz = ch;
    aim(e, 0, -0.6 - 0.02 * U, 0.55 * spring + 0.07 * U);
    e.flow = 0.0025 * dry * smooth(3, 10, U) * (b.wetArea > 0.05 ? 1 : 0); e.active = e.flow > 1e-4;
  }
  // The propeller throws water up only where air reaches it, or where its race breaks the surface behind a fast boat.
  if (b.appendages) {
    const e = E[2 * PER_SIDE + 2], hub = b.propHub;
    const T = Math.abs(st.thrust), race = Math.sqrt(U * U + 2 * T / (RHO * 0.0843)) - U, turning = smooth(200, 900, Math.abs(st.propRpm)), back = st.propRpm < 0 ? -1 : 1;
    place(e, hub[0], Math.min(hub[1] + Math.max(0, b.propDepth), 0.35), hub[2] + 0.12);
    e.ox = -sh * back; e.oz = ch * back;
    aim(e, Math.sin(b.delta) * 0.4 * race * back, -(1 + 0.4 * race) * back * 0.55, 2.2 + 0.35 * race + 0.06 * U);
    const air = clamp(st.ventilation, 0, 1) * (b.propDepth > -0.2 ? 1 : 0);
    e.flow = turning * (0.045 * air + 0.012 * smooth(9, 17, U) * smooth(400, 2500, T)); e.active = e.flow > 5e-4;
  }
}
