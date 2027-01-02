// Orbit maths shared by the window, the worker thread and the tests. No DOM, no Electron.
import { sgp4, gstime, eciToEcf, eciToGeodetic, geodeticToEcf, ecfToLookAngles, sunPos } from 'satellite.js';

export const EARTH_RADIUS_KM = 6378.137;
const MU = 398600.4418; // km^3/s^2
const DEG = Math.PI / 180;
const AU_KM = 149597870.7;

export const toJulian = (ms) => ms / 86400000 + 2440587.5;
export const gmstAt = (ms) => gstime(toJulian(ms));

/** Position and velocity (km, km/s) in the inertial frame, or null if the model fails or the satellite is down. */
export function stateAt(satrec, ms) {
  const s = sgp4(satrec, (toJulian(ms) - satrec.jdsatepoch) * 1440);
  if (!s || !s.position) return null;
  const { x, y, z } = s.position;
  const r = Math.hypot(x, y, z);
  return Number.isFinite(r) && r > EARTH_RADIUS_KM + 70 ? s : null;
}

/** Unit vector towards the Sun in the inertial frame. */
export function sunDirection(ms) {
  const { rsun } = sunPos(toJulian(ms));
  const r = Math.hypot(rsun.x, rsun.y, rsun.z);
  return { x: rsun.x / r, y: rsun.y / r, z: rsun.z / r };
}

/** True when the satellite is outside Earth's (cylindrical) shadow. */
export function isSunlit(p, sun) {
  const along = p.x * sun.x + p.y * sun.y + p.z * sun.z;
  if (along > 0) return true;
  return p.x * p.x + p.y * p.y + p.z * p.z - along * along > EARTH_RADIUS_KM ** 2;
}

export function makeObserver({ lat, lon, altKm = 0 }) {
  return { latitude: lat * DEG, longitude: lon * DEG, height: altKm };
}

/** Azimuth, elevation (degrees) and range (km) of an inertial position seen by an observer. */
export function look(observer, positionEci, gmst) {
  const a = ecfToLookAngles(observer, eciToEcf(positionEci, gmst));
  return { az: ((a.azimuth / DEG) % 360 + 360) % 360, el: a.elevation / DEG, range: a.rangeSat };
}

export function sunElevation(observer, ms) {
  const s = sunDirection(ms);
  return look(observer, { x: s.x * AU_KM, y: s.y * AU_KM, z: s.z * AU_KM }, gmstAt(ms)).el;
}

export function geodetic(positionEci, gmst) {
  const g = eciToGeodetic(positionEci, gmst);
  let lon = g.longitude / DEG;
  lon = ((lon + 540) % 360 + 360) % 360 - 180;
  return { lat: g.latitude / DEG, lon, alt: g.height };
}

export function elevationFactory(observer) {
  // Fast elevation test for the whole catalogue: precomputed site position and local "up".
  const site = geodeticToEcf(observer);
  const up = {
    x: Math.cos(observer.latitude) * Math.cos(observer.longitude),
    y: Math.cos(observer.latitude) * Math.sin(observer.longitude),
    z: Math.sin(observer.latitude),
  };
  return (p, cosG, sinG) => {
    const dx = p.x * cosG + p.y * sinG - site.x;
    const dy = -p.x * sinG + p.y * cosG - site.y;
    const dz = p.z - site.z;
    return Math.asin((dx * up.x + dy * up.y + dz * up.z) / Math.hypot(dx, dy, dz)) / DEG;
  };
}

/**
 * Passes of one satellite over an observer.
 * Returns { always, passes: [{ rise, peak, set, maxEl, riseAz, peakAz, setAz, visible, visibleFrom, visibleTo, track }] }.
 * rise/set are null when the satellite is already up, or still up, at the edge of the search.
 * visible = the satellite is sunlit, above 10 degrees, and the observer's Sun is below -6 degrees.
 */
export function findPasses(satrec, observer, startMs, days = 7, minPeak = 10, limit = 40) {
  const endMs = startMs + days * 86400000;
  const periodMs = ((2 * Math.PI) / satrec.no) * 60000;
  const step = Math.min(120000, Math.max(20000, periodMs / 240));
  const elevation = elevationFactory(observer);
  const elAt = (t) => {
    const s = stateAt(satrec, t);
    if (!s) return NaN;
    const g = gmstAt(t);
    return elevation(s.position, Math.cos(g), Math.sin(g));
  };
  const crossing = (a, b) => {
    // a and b are on opposite sides of the horizon
    const upAtA = elAt(a) > 0;
    while (Math.abs(b - a) > 250) {
      const m = (a + b) / 2;
      if (elAt(m) > 0 === upAtA) a = m; else b = m;
    }
    return (a + b) / 2;
  };
  const peakBetween = (a, b) => {
    while (b - a > 250) {
      const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
      if (elAt(m1) < elAt(m2)) a = m1; else b = m2;
    }
    return (a + b) / 2;
  };
  const passes = [];
  let t = startMs;
  let el = elAt(t);
  if (Number.isNaN(el)) return { always: false, passes, failed: true };
  let up = el > 0;
  let rise = null;
  let from = t;
  let best = { t, el };
  if (up) {
    // Already overhead: look back (up to a day) for when it rose.
    for (let b = t; b > startMs - 86400000; b -= step) {
      const e = elAt(b - step);
      if (Number.isNaN(e)) break;
      if (e > best.el) best = { t: b - step, el: e };
      if (e <= 0) { rise = crossing(b - step, b); from = rise; break; }
    }
  }
  const finish = (set) => {
    const last = set ?? endMs;
    const peak = peakBetween(Math.max(from, best.t - step), Math.min(last, best.t + step));
    const maxEl = elAt(peak);
    if (maxEl < minPeak) return;
    const track = [];
    const n = Math.min(240, Math.max(24, Math.round((last - from) / 5000)));
    let visibleFrom = null, visibleTo = null;
    for (let i = 0; i <= n; i++) {
      const at = from + ((last - from) * i) / n;
      const s = stateAt(satrec, at);
      if (!s) continue;
      const a = look(observer, s.position, gmstAt(at));
      const lit = a.el > 10 && isSunlit(s.position, sunDirection(at)) && sunElevation(observer, at) < -6;
      if (lit) { visibleFrom ??= at; visibleTo = at; }
      track.push({ t: at, az: a.az, el: a.el, lit });
    }
    // A few seconds of sunlight at the edge of the shadow isn't worth going outside for.
    if (visibleFrom !== null && visibleTo - visibleFrom < 20000) { visibleFrom = visibleTo = null; for (const q of track) q.lit = false; }
    const azAt = (q) => look(observer, stateAt(satrec, q).position, gmstAt(q)).az;
    passes.push({
      rise, peak, set, maxEl,
      riseAz: azAt(from + 1), peakAz: azAt(peak), setAz: azAt(last - 1),
      visible: visibleFrom !== null, visibleFrom, visibleTo, track,
    });
  };
  while (t < endMs && passes.length < limit) {
    const next = Math.min(t + step, endMs);
    const e = elAt(next);
    if (Number.isNaN(e)) break;
    if (!up && e > 0) {
      rise = crossing(t, next); from = rise; best = { t: next, el: e }; up = true;
    } else if (up) {
      if (e > best.el) best = { t: next, el: e };
      if (e <= 0) { finish(crossing(t, next)); up = false; rise = null; }
    } 
    t = next;
  }
  if (up && rise === null && from === startMs && passes.length === 0) return { always: true, passes: [] };
  if (up && passes.length < limit) finish(null);
  return { always: false, passes };
}

/* ---------- Catalogue entries ---------- */

export const CATEGORIES = [
  { id: 'station', label: 'Space stations & crew', color: '#ffffff' },
  { id: 'starlink', label: 'Starlink', color: '#7189b5' },
  { id: 'internet', label: 'Other internet constellations', color: '#4fc3c7' },
  { id: 'comms', label: 'Communications', color: '#c58af0' },
  { id: 'nav', label: 'Navigation', color: '#f2b84b' },
  { id: 'earth', label: 'Weather & Earth observation', color: '#74cf7e' },
  { id: 'science', label: 'Science', color: '#ff7f6b' },
  { id: 'other', label: 'Everything else', color: '#a8a296' },
];

export const REGIMES = [
  { id: 'LEO', label: 'Low', hint: 'Below 2,000 km' },
  { id: 'MEO', label: 'Medium', hint: '2,000 km up to geostationary' },
  { id: 'GEO', label: 'Geosync', hint: 'About one orbit per day' },
  { id: 'HEO', label: 'Elliptical', hint: 'Strongly stretched orbits' },
];

// CelesTrak's catalogue has no "purpose" field, so groups are worked out from names.
const RULES = [
  ['station', /^(ISS\b(?! (?:OBJECT|DEB))|CSS\b|TIANHE|WENTIAN|MENGTIAN|SOYUZ|PROGRESS|CREW DRAGON|DRAGON|CYGNUS|SHENZHOU|TIANZHOU|STARLINER|HTV|HAVEN|DREAM CHASER)/],
  ['starlink', /^STARLINK/],
  ['internet', /^(ONEWEB|KUIPER|AMAZON LEO|QIANFAN|HULIANWANG|GUOWANG|LYNK|BLUEBIRD|BLUEWALKER|SPACEMOBILE|O3B|TELESAT LEO|LIGHTSPEED|GEESAT|RASSVET)/],
  ['nav', /^(GPS|NAVSTAR|GSAT0\d+|GALILEO|BEIDOU|QZS|IRNSS|NVS-|GLONASS|CENTISPACE)|^COSMOS \d+ \[?\(?(7|8)\d\d[A-Z]?\)?\]?$|\(GALILEO|[[(]GLONASS/],
  ['science', /^(HST|CXO|XMM|FERMI|FGRST|SWIFT|NUSTAR|TESS|IXPE|INTEGRAL|CHEOPS|HXMT|XRISM|EINSTEIN PROBE|ASTROSAT|XPOSAT|THEMIS|MMS |CLUSTER|PROBA|IRIS$|HINODE|ICON$|GEOTAIL|LAGEOS|LARES|AJISAI|STARLETTE|STELLA|SVOM|DAMPE|SPHEREX|PUNCH|TRACERS|AGILE|CSES|SWARM|CLUSTER II)/],
  ['earth', /^(NOAA|GOES|METEOR|METOP|METEOSAT|MSG|MTG|FENGYUN|FY-|HIMAWARI|ELEKTRO|ARKTIKA|INSAT-3D|DMSP|SUOMI|LANDSAT|SENTINEL|TERRA$|AQUA$|AURA$|FLOCK|SKYSAT|PELICAN|TANAGER|LEMUR|GAOFEN|JILIN|YAOGAN|ZIYUAN|HAIYANG|HY-|ICEYE|CAPELLA|UMBRA|WORLDVIEW|LEGION|GEOEYE|PLEIADES|SPOT |CARTOSAT|RESOURCESAT|RISAT|EOS-|OCEANSAT|KOMPSAT|SUPERVIEW|NUSAT|CYGNSS|CYGFM|COSMIC|GRACE|ICESAT|SWOT|JASON|CRYOSAT|SMOS|SMAP|PACE$|OCO|GCOM|GOSAT|ALOS|RADARSAT|RCM|TERRASAR|TANDEM|COSMO-SKYMED|CSG-|SAOCOM|CBERS|KANOPUS|RESURS|HAWK|BLACKSKY|GLOBAL-|GEO-KOMPSAT|GK-|NISAR|EARTHCARE|TROPICS|SUPERDOVE|QPS-SAR|STRIX|BRO-|TIANHUI|HUANJING|IRIDE|GHGSAT|TOMORROW-|TIANMU|YUNHAI|YUNYAO|FORMOSAT|GRUS|PIESAT|NEONSAT|DRAGONFLY)/],
  ['comms', /^(IRIDIUM|GLOBALSTAR|ORBCOMM|INTELSAT|SES-|EUTELSAT|HOTBIRD|HOT BIRD|ASTRA|ECHOSTAR|DIRECTV|GALAXY|TELSTAR|ANIK|NIMIQ|VIASAT|INMARSAT|THURAYA|YAMAL|EXPRESS|ASIASAT|APSTAR|CHINASAT|ZHONGXING|SATELIOT|JCSAT|SUPERBIRD|KOREASAT|THAICOM|MEASAT|ARABSAT|NILESAT|TURKSAT|HISPASAT|AMAZONAS|STAR ONE|TDRS|GSAT-|BSAT|ABS-|NSS-|AMC-|XM-|SXM-|SIRIUS|BADR|AMOS|HELLAS|RADUGA|GONETS|SPACEBEE|TIANTONG|TIANLIAN|MUOS|WGS|SKYNET|ATHENA|SYRACUSE|MILSTAR|AEHF|JUPITER|YAHSAT|AL YAH|OPTUS|NBN|SKY|HORIZONS|VINASAT|PAKSAT|AZERSPACE|QB-|KEPLER|KINEIS|TIANQI|ASTROCAST|AO-|FO-|SO-|OSCAR|LUCH|SPAINSAT|ALCOMSAT|BELINTERSAT|NUSANTARA|TELKOM|MOLNIYA|MERIDIAN|PALAPA|BRISAT|HYLAS|ES'HAIL|EDRS|QUETZSAT|CIEL|WILDBLUE)/],
];

export function categorize(name) {
  const n = name.toUpperCase();
  for (const [id, re] of RULES) if (re.test(n)) return id;
  return 'other';
}

/** Turn one CelesTrak OMM record into what the window shows. Returns null for unusable records. */
export function describe(omm) {
  const n = Number(omm.MEAN_MOTION);
  const ecc = Number(omm.ECCENTRICITY);
  const epoch = Date.parse(/Z$/.test(omm.EPOCH) ? omm.EPOCH : omm.EPOCH + 'Z');
  if (!(n > 0) || !(ecc >= 0 && ecc < 1) || !Number.isFinite(epoch)) return null;
  const a = Math.cbrt(MU / ((n * 2 * Math.PI) / 86400) ** 2);
  const apogee = a * (1 + ecc) - EARTH_RADIUS_KM;
  const perigee = a * (1 - ecc) - EARTH_RADIUS_KM;
  const regime = ecc > 0.25 ? 'HEO' : apogee < 2000 ? 'LEO' : n > 0.9 && n < 1.1 ? 'GEO' : n >= 1.1 ? 'MEO' : 'HEO';
  const name = String(omm.OBJECT_NAME).trim();
  return {
    name, id: Number(omm.NORAD_CAT_ID), intl: omm.OBJECT_ID || '', epoch,
    inclination: Number(omm.INCLINATION), eccentricity: ecc, periodMin: 1440 / n,
    apogee, perigee, regime, category: categorize(name),
  };
}

export function compass(az) {
  return ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(az / 22.5) % 16];
}
