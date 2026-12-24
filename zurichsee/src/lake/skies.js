// The light over Lake Zurich on a clear 21 June. Sun positions are computed for 47.3 N, 8.6 E at the clock times below (summer time), so azimuth and
// elevation always belong together. Same keys and fields as SKIES of the open-sea game. Haze and clouds are chosen, not measured.
// At the summer solstice the sun sets in the north-west (308 degrees), so evening light falls along the lake and on the Alps opposite, in the south and south-east.
const DEG = Math.PI / 180, LAT = 47.3, LON = 8.6, YEAR = 2026, SUMMER_TIME = 2;       // hours ahead of UTC

// Azimuth (heading, 0 = north, clockwise) and elevation of the sun in radians, with refraction. Low-precision formulas of the Astronomical Almanac, good to about 0.02 degrees.
export function sunAt(ms, lat = LAT, lon = LON) {
  const n = ms / 86400000 + 2440587.5 - 2451545, L = (280.46 + 0.9856474 * n) * DEG, g = (357.528 + 0.9856003 * n) * DEG, l = L + (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG, e = (23.439 - 4e-7 * n) * DEG;
  const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)), dec = Math.asin(Math.sin(e) * Math.sin(l)), h = (280.46061837 + 360.98564736629 * n + lon) * DEG - ra, p = lat * DEG;
  const up = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(h)), az = Math.atan2(-Math.cos(dec) * Math.sin(h), Math.sin(dec) * Math.cos(p) - Math.cos(dec) * Math.cos(h) * Math.sin(p));
  const d = up / DEG, bend = d > -1 ? 1.02 / Math.tan((d + 10.3 / (d + 5.11)) * DEG) / 60 : 0; return { azimuth: (az + 2 * Math.PI) % (2 * Math.PI), elevation: up + bend * DEG };
}
const june = clock => { const [h, m] = clock.split(':').map(Number), s = sunAt(Date.UTC(YEAR, 5, 21, h - SUMMER_TIME, m)); return { sunElevation: s.elevation, sunAzimuth: s.azimuth }; };

// Clock time of each sky, for the settings.
export const SKY_TIMES = { morning: '07:20', noon: '12:30', golden: '20:25', dusk: '20:56', overcast: '17:30' };
export const SKIES = {
  // sun over the right bank, thin haze above the cool water
  morning:  { ...june(SKY_TIMES.morning),  haze: 0.20, cloudCover: 0.10, cloudType: 'cumulus',  cirrus: 0.15 },
  // dry air after a front: the Alps stand clear 50 km away, fair-weather clouds grow over the hills
  noon:     { ...june(SKY_TIMES.noon),     haze: 0.04, cloudCover: 0.20, cloudType: 'cumulus',  cirrus: 0.0 },
  // sun over the left bank; the ridge of the Albis hides anything lower than about 5 degrees from the western half of the lake
  golden:   { ...june(SKY_TIMES.golden),   haze: 0.08, cloudCover: 0.16, cloudType: 'cumulus',  cirrus: 0.45 },
  // the last minutes of sun on the open lake; the mountains still glow
  dusk:     { ...june(SKY_TIMES.dusk),     haze: 0.14, cloudCover: 0.12, cloudType: 'cumulus',  cirrus: 0.60 },
  overcast: { ...june(SKY_TIMES.overcast), haze: 0.30, cloudCover: 0.90, cloudType: 'overcast', cirrus: 0.0 },
};
