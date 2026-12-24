// The boat's own steady wave, as linear theory gives it for the load the hull puts on the water.
//
// The strip forces treat every cross-section as if it met undisturbed water. That misses the wave the forward part
// of the hull has already made by the time the stern gets there: the hollow a boat sits in near hull speed, the climb
// over the hump and the wave-making resistance. A pressure moving at speed U leaves free waves behind it whose
// wavenumbers satisfy (U kx)^2 = g k; summing them over the lateral wavenumber ky gives the water height a distance x
// behind a strip of beam b that carries 1 N:
//   G(x, U) = -(2 / pi rho) * integral dky  (k / kx) sin(kx x) / (2 U^2 - g / k) * sinc^2(ky b / 2)
// It vanishes for U -> 0 (waves too short for the hull) and for U -> infinity (the wave is far longer than the boat).

const G = 9.81, RHO = 1000;
const NU = 28, NX = 26, U0 = 0.8, DU = 0.6, DX = 0.2;

export class OwnWave {
  constructor(beam) {
    this.table = new Float64Array(NU * NX);
    const patch = 0.45; // m, length of a loaded strip: smooths waves the solver could not resolve anyway
    const dk = 0.05, table = this.table;
    for (let iu = 0; iu < NU; iu++) {
      const U = U0 + iu * DU, a = G / (U * U);
      for (let m = 0; m < 600; m++) {
        const ky = (m + 0.5) * dk, kx = Math.sqrt((a * a + Math.sqrt(a ** 4 + 4 * a * a * ky * ky)) / 2), k = Math.sqrt(kx * kx + ky * ky);
        const s = Math.sin(ky * beam / 2) / (ky * beam / 2), damp = Math.exp(-((kx * patch / 2) ** 2));
        const part = -2 / (Math.PI * RHO) * (k / kx) / (2 * U * U - G / k) * s * s * damp * dk;
        // sin(kx x) at equal steps in x, each from the two before it
        const twice = 2 * Math.cos(kx * DX);
        let was = 0, now = Math.sin(kx * DX);
        for (let i = iu * NX + 1; i < (iu + 1) * NX; i++) { table[i] += part * now; const next = twice * now - was; was = now; now = next; }
      }
    }
  }

  // height in metres per newton, a distance x aft of the load, at speed U
  at(x, U) {
    if (x <= 0 || U < 0.4) return 0;
    let fade = 1, fu = (U - U0) / DU;
    if (fu < 0) { fade = (U - 0.4) / (U0 - 0.4); fu = 0; }
    if (fu > NU - 1.001) fu = NU - 1.001;
    let fx = x / DX;
    if (fx > NX - 1.001) fx = NX - 1.001;
    const iu = fu | 0, ix = fx | 0, a = fu - iu, b = fx - ix, t = this.table, i = iu * NX + ix;
    return fade * ((t[i] * (1 - b) + t[i + 1] * b) * (1 - a) + (t[i + NX] * (1 - b) + t[i + NX + 1] * b) * a);
  }
}
