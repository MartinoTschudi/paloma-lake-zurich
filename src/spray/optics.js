// How a water drop scatters sunlight: rays traced through a sphere (reflection, two refractions, one and two inner reflections with Fresnel losses).
// This gives the strong forward glow against the light and, with the sun behind the camera, the rainbow, without inventing either.
// Diffraction is left out: for drops of 0.1 mm and more it stays within a fraction of a degree of the sun, that is, light that simply passes.
const INDEX = [1.3313, 1.3345, 1.3390]; // water at about 620, 550 and 465 nm
export const PHASE_BINS = 512;          // even steps of the scattering angle, 0 = straight on

function fresnel(ci, ct, n) { const s = (ci - n * ct) / (ci + n * ct), p = (n * ci - ct) / (n * ci + ct); return [s * s, p * p]; }

// Float32Array(PHASE_BINS * 4): phase function per steradian for r, g, b, normalised to 1 over the sphere.
// roughness 0..1: share of ragged pieces (ligaments, wobbling big drops) which scatter forward smoothly but show no bow.
export function makePhase(roughness = 0.4, rays = 60000) {
  const N = PHASE_BINS, bins = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
  for (let c = 0; c < 3; c++) {
    const n = INDEX[c], h = bins[c];
    const put = (angle, w) => { let a = Math.abs(angle) % (2 * Math.PI); if (a > Math.PI) a = 2 * Math.PI - a; h[Math.min(N - 1, a / Math.PI * N | 0)] += w / rays; };
    for (let i = 0; i < rays; i++) {
      const sinI = Math.sqrt((i + 0.5) / rays), I = Math.asin(sinI), T = Math.asin(sinI / n), ci = Math.cos(I), ct = Math.cos(T), R = fresnel(ci, ct, n);
      let w0 = 0, w1 = 0, w2 = 0, w3 = 0; for (const r of R) { const t2 = (1 - r) * (1 - r); w0 += r / 2; w1 += t2 / 2; w2 += t2 * r / 2; w3 += t2 * r * r / 2; }
      put(Math.PI - 2 * I, w0); put(2 * (I - T), w1); put(2 * (I - T) + Math.PI - 2 * T, w2); put(2 * (I - T) + 2 * (Math.PI - 2 * T), w3);
    }
  }
  // The sun is half a degree wide and drops of this size blur the bow about as much again.
  const out = new Float32Array(N * 4), sigma = 0.75 / 180 * N, reach = Math.ceil(3 * sigma), g = 0.72;
  for (let c = 0; c < 3; c++) {
    let total = 0; const smooth = new Float64Array(N);
    for (let i = 0; i < N; i++) { let s = 0, w = 0; for (let j = -reach; j <= reach; j++) { const k = i + j < 0 ? -1 - i - j : i + j >= N ? 2 * N - 1 - i - j : i + j, e = Math.exp(-0.5 * (j / sigma) ** 2), a = Math.sin((k + 0.5) / N * Math.PI); s += e * bins[c][k]; w += e * a; }
      smooth[i] = s / (w * 2 * Math.PI * Math.PI / N); }
    for (let i = 0; i < N; i++) total += smooth[i] * Math.sin((i + 0.5) / N * Math.PI) * 2 * Math.PI * Math.PI / N;
    for (let i = 0; i < N; i++) { const mu = Math.cos((i + 0.5) / N * Math.PI), hg = (1 - g * g) / (4 * Math.PI * Math.pow(1 + g * g - 2 * g * mu, 1.5)); out[i * 4 + c] = (1 - roughness) * smooth[i] / total + roughness * hg; out[i * 4 + 3] = 1; }
  }
  return out;
}
