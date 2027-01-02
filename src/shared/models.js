// Which satellites have a 3D model, and how each model sits in space.
//   size: longest side in metres
//   down / fwd: model axes that face Earth and the direction of travel
//   point 'sun': `up` faces the Sun; 'stars': keeps a fixed attitude in space
const NASA = {
  iss: { title: 'International Space Station', size: 109, down: '-y', fwd: 'x' },
  hubble: { title: 'Hubble Space Telescope', size: 13.2, point: 'stars' },
  chandra: { title: 'Chandra X-ray Observatory', size: 19.5, point: 'stars' },
  aqua: { title: 'Aqua', size: 16.7, down: 'x', fwd: 'y' },
  aura: { title: 'Aura', size: 17.4, down: 'z', fwd: 'x' },
  cygnss: { title: 'CYGNSS', size: 1.67, down: 'z', fwd: 'y' },
  fermi: { title: 'Fermi Gamma-ray Space Telescope', size: 15, down: '-y', fwd: 'x' },
  goes: { title: 'GOES weather satellite', size: 14, down: 'z', fwd: 'y' },
  gpm: { title: 'Global Precipitation Measurement', size: 13, down: '-y', fwd: 'x' },
  grace: { title: 'GRACE', size: 3.1, down: '-y', fwd: 'z' },
  hinode: { title: 'Hinode', size: 10, point: 'sun', up: 'y' },
  icesat2: { title: 'ICESat-2', size: 8, down: '-y', fwd: 'x' },
  sentinel6: { title: 'Sentinel-6', size: 5.1, down: '-y', fwd: 'x' },
  landsat8: { title: 'Landsat 8', size: 12, down: 'x', fwd: 'y' },
  mms: { title: 'Magnetospheric Multiscale', size: 6, point: 'stars' },
  jason: { title: 'Jason-2', size: 9.7, down: 'y', fwd: 'x' },
  oco2: { title: 'Orbiting Carbon Observatory 2', size: 9, down: '-y', fwd: 'x' },
  polar: { title: 'Polar', size: 15, point: 'stars' },
  sdo: { title: 'Solar Dynamics Observatory', size: 6.5, point: 'sun', up: 'y' },
  sorce: { title: 'SORCE', size: 3.4, point: 'sun', up: 'y' },
  ssl1300: { title: 'SSL-1300 satellite design', size: 30, down: 'y', fwd: 'z' },
  noaa20: { title: 'Suomi NPP', size: 9, down: '-x', fwd: 'y' },
  themis: { title: 'THEMIS', size: 6, point: 'stars' },
  tdrs: { title: 'TDRS relay satellite', size: 21, down: 'y', fwd: 'x' },
  tdrs1: { title: 'TDRS relay satellite (first generation)', size: 17.4, down: 'y', fwd: 'z' },
  tselina2: { title: 'Tselina-2', size: 12, down: 'y', fwd: 'x' },
};

// Built in code from published dimensions, for families NASA has no model of. All use down -y, fwd x.
const SIMPLE = {
  starlink1: { title: 'Starlink (first generation)', size: 11 },
  starlink2: { title: 'Starlink V2 Mini', size: 30 },
  oneweb: { title: 'OneWeb', size: 5 },
  gps: { title: 'GPS satellite', size: 17 },
  tiangong: { title: 'Tiangong space station', size: 55 },
};

// Exact spacecraft by catalogue number.
const BY_ID = new Map();
const put = (key, ids) => ids.forEach((id) => BY_ID.set(id, [key]));
put('iss', [25544, 25575, 26400, 26700, 49044]);
put('hubble', [20580]); put('chandra', [25867]); put('aqua', [27424]); put('aura', [28376]);
put('cygnss', [41884, 41885, 41886, 41887, 41888, 41889, 41890, 41891]);
put('fermi', [33053]); put('goes', [41866, 43226, 51850, 60133]); put('gpm', [39574]);
put('hinode', [29479]); put('icesat2', [43613]); put('sentinel6', [46984, 66514]);
put('landsat8', [39084]); put('mms', [40482, 40483, 40484, 40485]); put('oco2', [40059]);
put('polar', [23802]); put('sdo', [36395]); put('sorce', [27651]); put('themis', [30580, 30797, 30798]);
put('tdrs1', [19548, 21639, 22314, 23613]); put('tdrs', [26388, 27389, 27566, 39070, 39504, 42915]);
put('tselina2', [31792]); put('tiangong', [48274, 53239, 54216]);
// Close relatives: the model is of a sister craft or the same basic design, and the window says so.
const similar = (key, ids) => ids.forEach((id) => BY_ID.set(id, [key, true]));
similar('landsat8', [49260]); similar('jason', [41240]); similar('grace', [43476, 43477]); similar('noaa20', [43013, 54234]);
const SSL1300 = /^(ECHOSTAR (11|14|15|16|17|18|19|21|23)|SXM-[78]|TELSTAR 1[89]V|GALAXY (16|18|19|28|31|32|35|36)|INTELSAT 20)\b/;

/** { key, title, size, source: 'nasa' | 'simple', similar, ... } or null when there is no model. */
export function modelFor(sat) {
  let [key, like = false] = BY_ID.get(sat.id) ?? [];
  const n = sat.name.toUpperCase();
  if (!key) {
    const star = n.match(/^STARLINK-(\d+)/);
    // SpaceX numbers the larger second-generation satellites from 30000, and direct-to-phone ones from 11000.
    if (star) key = +star[1] >= 30000 || (+star[1] >= 11000 && +star[1] < 20000) ? 'starlink2' : 'starlink1';
    else if (/^ONEWEB-/.test(n)) key = 'oneweb';
    else if (/^(NAVSTAR|GPS)\b/.test(n)) key = 'gps';
    else if (SSL1300.test(n)) { key = 'ssl1300'; like = true; }
    else return null;
  }
  return key in NASA
    ? { key, source: 'nasa', similar: like, ...NASA[key] }
    : { key, source: 'simple', similar: false, down: '-y', fwd: 'x', ...SIMPLE[key] };
}

export const NASA_MODELS = Object.keys(NASA);
