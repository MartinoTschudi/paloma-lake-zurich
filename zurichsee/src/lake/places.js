// Real names round the lower Lake Zurich. World metres (place.js). A town's point lies on the shoreline of the official polygon: next to its landing stage where passenger
// boats call (swissTLM3D, HALTESTELLE "Haltestelle Schiff"), else on the shore nearest to the official place name (SIEDLUNGSNAME_ZENTRUM). An island's point is its middle.
const list = [
  // right bank, from Zürich to the Seedamm
  ['Zürich', 'town', -8717, -10712], ['Zürichhorn', 'landmark', -7774, -9226], ['Tiefenbrunnen', 'town', -7218, -8944], ['Zollikon', 'town', -6696, -7748], ['Küsnacht', 'town', -5843, -5531],
  ['Erlenbach', 'town', -4986, -3769], ['Herrliberg', 'town', -3415, -1596],
  ['Feldmeilen', 'town', -2824, -911],             // no landing stage
  ['Meilen', 'town', -1066, 125], ['Uetikon', 'town', 1623, 1078], ['Männedorf', 'town', 2645, 1704], ['Stäfa', 'town', 4897, 3245], ['Uerikon', 'town', 7918, 3766],
  ['Feldbach', 'town', 9811, 3553],                 // no landing stage; the hamlet lies 500 m inland
  ['Rapperswil', 'town', 12125, 4561],
  // left bank
  ['Wollishofen', 'town', -9029, -8426], ['Kilchberg', 'town', -7839, -5898], ['Rüschlikon', 'town', -7329, -4489], ['Thalwil', 'town', -6578, -3036], ['Oberrieden', 'town', -5504, -1057],
  ['Horgen', 'town', -4325, 754], ['Käpfnach', 'town', -2859, 1488], ['Halbinsel Au', 'landmark', -402, 2016], ['Wädenswil', 'town', 1659, 4234], ['Richterswil', 'town', 4116, 6541],          // Käpfnach has no landing stage
  ['Bäch', 'town', 5817, 7239], ['Freienbach', 'town', 7888, 6613], ['Pfäffikon SZ', 'town', 9246, 6549],           // Bäch and Freienbach have none either
  ['Hurden', 'town', 11158, 5678],                  // the village lies on the other side of the peninsula: this is its shore on the lower lake
  // islands, and what only exists on the water
  ['Ufenau', 'island', 9508, 5575], ['Lützelau', 'island', 10520, 5110], ['Saffa-Insel', 'island', -9041, -8903],
  ['Schönenwerd', 'island', 4857, 7119],            // the islet off Richterswil; also written Schönenwirt
  ['Seedamm', 'landmark', 11890, 5070],
];
export const places = list.map(([name, kind, x, z]) => ({ name, kind, x, z }));

// Where a trip can begin: open water, at least 2.5 m deep, 40 to 150 m off the shore. heading in degrees here, radians outside.
export const starts = [
  ['zuerich', 'Zürich, Bürkliplatz', -8652, -10640, 158],      // down the lake towards the Alps
  ['zuerichhorn', 'Zürichhorn', -8070, -9190, 345],            // back to the city with its church towers
  ['thalwil', 'Thalwil', -6340, -2850, 140],                   // the long middle of the lake
  ['meilen', 'Meilen', -1040, 200, 160],                       // across to the Au peninsula
  ['au', 'Halbinsel Au', -570, 1850, 118],                     // round the peninsula, Wädenswil and the mountains behind it
  ['waedenswil', 'Wädenswil', 1740, 4100, 105],                // the widest part, Ufenau at its end
  ['ufenau', 'Ufenau', 9270, 5370, 88],                        // along the island to Lützelau and Rapperswil
  ['rapperswil', 'Rapperswil', 11965, 4595, 56],               // castle, old town and harbour
].map(([id, name, x, z, deg]) => ({ id, name, x, z, heading: deg * Math.PI / 180 }));
