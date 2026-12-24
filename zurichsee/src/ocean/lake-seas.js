// The five states of the lake. Same shape as SEAS of the open-sea game. No real swell: a lake 3 km wide and 28 km long cannot send any.
// Wind in m/s, 10 m above the water; windDir = heading it blows TOWARDS; fetch in m = effective fetch where the waves stand in full
// (LakeSwell scales every other place against it). The small swell of the glass state is what boats and yesterday's wind have left behind:
// 1.4 cm high and 4 m long, just enough to make mirror images wobble. Heights follow from wind and fetch by JONSWAP, g Hs / U² = 0.0016 (g F / U²)^½.
// What is real: the growth law, and that the two winds that raise waves here run along the lake: north-west after a front, Föhn from the south-east.
// What is chosen: the wind speeds that stand for the five names, and the exact headings.
export const LAKE_SEAS = {
  glass:  { name: 'glass',  windSpeed: 1.15, windDir: 2.35,  fetch: 1500,  swellHeight: 0.014, swellPeriod: 1.6, swellDir: 1.1, choppiness: 1, seed: 23 },
  light:  { name: 'light',  windSpeed: 3.1,  windDir: 2.35,  fetch: 3500,  swellHeight: 0, swellPeriod: 4, swellDir: 0, choppiness: 1, seed: 23 },
  breeze: { name: 'breeze', windSpeed: 5.2,  windDir: 2.35,  fetch: 5000,  swellHeight: 0, swellPeriod: 4, swellDir: 0, choppiness: 1, seed: 23 },
  fresh:  { name: 'fresh',  windSpeed: 8,    windDir: 2.35,  fetch: 7000,  swellHeight: 0, swellPeriod: 4, swellDir: 0, choppiness: 1, seed: 23 },
  foehn:  { name: 'foehn',  windSpeed: 11.5, windDir: 5.50,  fetch: 10000, swellHeight: 0, swellPeriod: 4, swellDir: 0, choppiness: 1, seed: 23 },
};
// JONSWAP growth for checks and for the depth of the picture: significant height (m) and peak period (s) after x metres of fetch.
export function fetchLimited(U, x) { const g = 9.81, X = g * x / (U * U); return { hs: 0.0016 * Math.sqrt(X) * U * U / g, tp: 2 * Math.PI * U / (22 * g) * Math.cbrt(X), lp: g / (2 * Math.PI) * (2 * Math.PI * U / (22 * g) * Math.cbrt(X)) ** 2 }; }
