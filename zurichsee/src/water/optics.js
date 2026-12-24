// Lake Zurich water in summer, in the three colour bands of the screen (about 610, 545 and 460 nm).
// Real: absorption of pure water (Pope & Fry 1997: 0.28, 0.055, 0.010 per m) plus typical dissolved matter (0.15 per m at 440 nm) and
// 3 to 5 µg/l chlorophyll of a prealpine lake, which together give the Secchi depth of 4 to 6 m measured there in summer.
// Chosen within that range: the single numbers below.
export const LAKE_WATER = {
  absorb: [0.27, 0.112, 0.148],                       // per m of path: absorption and what is scattered back
  body: [0.0068, 0.0245, 0.0205],                     // share of the light that deep water sends back up out of the surface
  blur: 0.009,                                        // rad per m of path by which the view of the bed is softened (forward scattering)
  bed: [0.25, 0.245, 0.20],                           // reflectance of the pale lake marl, used where no picture of the bed is at hand
};
export const INDEX = 1.333;
