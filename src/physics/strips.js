// Turns assets/hull.json into the arrays the strip solver runs on.
// Inside this file "x" is always measured outwards from the centreline, so port and starboard share one profile.

const MIN_CHINE = 0.02; // m; the stem has no chine, a sliver keeps the wedge formulas finite there

function resample(points, n) { // n + 1 points at even spacing in x along a polyline sorted by x
  const out = [], x0 = points[0][0], x1 = points[points.length - 1][0];
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const x = x0 + (x1 - x0) * i / n;
    while (j < points.length - 2 && points[j + 1][0] < x) j++;
    const a = points[j], b = points[j + 1], w = b[0] - a[0];
    out.push([x, w > 1e-9 ? a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, (x - a[0]) / w)) : b[1]]);
  }
  return out;
}

// The lines were measured by ray casts, so they carry a millimetre or two of noise. The solver needs their
// slopes along the hull; a parabola fitted over a few neighbours gives those without flattening the bow.
// Aft of the forefoot the lines are nearly straight and the pressure depends on their slope to a tenth of a degree,
// so the fit reaches much further there.
function fit(values, dz) {
  const n = values.length, value = new Float64Array(n), slope = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const reach = Math.round(3 + 9 * Math.min(1, Math.max(0, (i - 8) / 10)));
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
    for (let j = Math.max(0, i - reach); j <= Math.min(n - 1, i + reach); j++) {
      const u = (j - i) / (reach + 1), w = (1 - u * u) ** 2, x = (j - i) * dz, y = values[j];
      s0 += w; s1 += w * x; s2 += w * x * x; s3 += w * x ** 3; s4 += w * x ** 4;
      t0 += w * y; t1 += w * x * y; t2 += w * x * x * y;
    }
    const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2);
    value[i] = (t0 * (s2 * s4 - s3 * s3) - s1 * (t1 * s4 - t2 * s3) + s2 * (t1 * s3 - t2 * s2)) / det;
    slope[i] = (s0 * (t1 * s4 - t2 * s3) - t0 * (s1 * s4 - s2 * s3) + s2 * (s1 * t2 - s2 * t1)) / det;
  }
  return { value, slope };
}

export const PROFILE_POINTS = 8; // keel, two on the bottom, chine, two on the side, sheer, deck on the centreline

const STATIONS = 36; // strips the solver works with

export function makeStrips(hull, stations = STATIONS) {
  const src = hull.stations.map((s) => ({ ...s }));
  const n = src.length, dz = (src[n - 1].z - src[0].z) / (n - 1);
  // The last cut runs through the notch for the drive: carry the keel on from the stations before it.
  for (let i = n - 2; i < n; i++) {
    if (src[i].keelY > src[i - 1].keelY + 0.1) src[i].keelY = 2 * src[i - 1].keelY - src[i - 2].keelY;
  }
  const keel = fit(src.map((s) => s.keelY), dz);
  const chineX = fit(src.map((s) => s.chineX), dz);
  const chineY = fit(src.map((s) => Math.max(s.chineY, s.keelY)), dz);
  const z = new Float64Array(n), yk = new Float64Array(n), xc = new Float64Array(n), yc = new Float64Array(n);
  const ykz = keel.slope, xcz = chineX.slope, ycz = chineY.slope;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  const px = new Float64Array(n * PROFILE_POINTS), py = new Float64Array(n * PROFILE_POINTS);
  for (let i = 0; i < n; i++) {
    const s = src[i];
    z[i] = s.z;
    yk[i] = keel.value[i];
    xc[i] = Math.max(MIN_CHINE, chineX.value[i]);
    yc[i] = Math.max(yk[i] + 0.004, chineY.value[i]);
    // The gunwale is the widest point of the side, but aft of midships that is the rub rail low down: the deck edge
    // is what matters for keeping water out, so the top point is taken near the deck instead.
    const side = s.side.filter((p) => p[0] > 0.05 && p[1] > yc[i] + 0.02);
    const top = side.length ? side[side.length - 1] : [xc[i] + 0.02, yc[i] + 0.1];
    const mid = side.length > 1 ? side.reduce((a, p) => (Math.abs(p[1] - (yc[i] + 0.18)) < Math.abs(a[1] - (yc[i] + 0.18)) ? p : a)) : [(xc[i] + top[0]) / 2, (yc[i] + top[1]) / 2];
    const mid2 = side.length > 2 ? side.reduce((a, p) => (Math.abs(p[1] - (mid[1] + top[1]) / 2) < Math.abs(a[1] - (mid[1] + top[1]) / 2) ? p : a)) : [(mid[0] + top[0]) / 2, (mid[1] + top[1]) / 2];
    xs[i] = Math.max(top[0], mid[0]);
    ys[i] = top[1];
    let bottom = [[0, yk[i]], [xc[i], yc[i]]];
    if (s.bottom.length > 3) {
      // Keep the measured curvature of the bottom, laid over the smoothed keel and chine.
      const raw = resample(s.bottom, 3), d0 = yk[i] - raw[0][1], d1 = yc[i] - raw[3][1];
      bottom = raw.map((p, k) => [xc[i] * k / 3, p[1] + d0 + (d1 - d0) * k / 3]);
    } else bottom = resample(bottom, 3);
    const pts = [...bottom, mid, mid2, top, [0, top[1] + 0.03]];
    pts.forEach((p, k) => { px[i * PROFILE_POINTS + k] = p[0]; py[i * PROFILE_POINTS + k] = p[1]; });
  }
  const transomZ = z[n - 1] + dz / 2;
  if (stations >= n) return { n, dz, z, yk, xc, yc, ykz, xcz, ycz, xs, ys, px, py, transomZ };
  // Fewer strips than measured stations are enough: the solver averages exactly over each strip.
  const N = stations, lay = (a, per = 1) => {
    const o = new Float64Array(N * per);
    for (let i = 0; i < N; i++) { const f = i * (n - 1) / (N - 1), k = Math.min(n - 2, f | 0), t = f - k; for (let p = 0; p < per; p++) o[i * per + p] = a[k * per + p] * (1 - t) + a[(k + 1) * per + p] * t; }
    return o;
  };
  return { n: N, dz: (z[n - 1] - z[0]) / (N - 1), z: lay(z), yk: lay(yk), xc: lay(xc), yc: lay(yc), ykz: lay(ykz), xcz: lay(xcz), ycz: lay(ycz), xs: lay(xs), ys: lay(ys), px: lay(px, PROFILE_POINTS), py: lay(py, PROFILE_POINTS), transomZ };
}

// Lines of a prismatic hull in the same format, for checks against Savitsky's equations.
export function prismHull({ beam = 1.68, deadrise = 20, length = 6, transomZ = 2.2, stations = 60, side = 0.6 }) {
  const out = [], rise = beam / 2 * Math.tan(deadrise * Math.PI / 180);
  for (let i = 0; i < stations; i++) {
    const zz = transomZ - length + length * i / (stations - 1), x = beam / 2, bottom = [], sides = [];
    for (let k = 0; k <= 10; k++) bottom.push([x * k / 10, rise * k / 10]);
    for (let k = 0; k <= 6; k++) sides.push([x + 0.001 * k, rise + side * k / 6]);
    out.push({ z: zz, keelY: 0, chineX: x, chineY: rise, sheerX: x, sheerY: rise + side, bottom, side: sides });
  }
  return { stations: out };
}
