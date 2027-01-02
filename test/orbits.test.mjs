import test from 'node:test';
import assert from 'node:assert/strict';
import { twoline2satrec, json2satrec } from 'satellite.js';
import { categorize, describe, findPasses, makeObserver, stateAt, sunDirection, sunElevation, isSunlit, look, gmstAt, elevationFactory } from '../src/shared/orbits.js';

const ISS = twoline2satrec(
  '1 25544U 98067A   19156.50900463  .00003075  00000-0  59442-4 0  9992',
  '2 25544  51.6433  59.2583 0008217  16.4489 347.6017 15.51174618173442');
const t0 = Date.UTC(2019, 5, 5, 12);

test('SGP4 matches the published verification case (satellite 00005)', () => {
  const r = twoline2satrec(
    '1 00005U 58002B   00179.78495062  .00000023  00000-0  28098-4 0  4753',
    '2 00005  34.2682 348.7242 1859667 331.7664  19.3264 10.82419157413667');
  const epoch = (r.jdsatepoch - 2440587.5) * 86400000;
  const s = stateAt(r, epoch + 360 * 60000);
  assert.ok(Math.abs(s.position.x - -7154.03120202) < 0.02);
  assert.ok(Math.abs(s.position.y - -3783.17682504) < 0.02);
  assert.ok(Math.abs(s.position.z - -3536.19412294) < 0.02);
});

test('Sun is over the tropics at the solstice and near the equator at the equinox', () => {
  const dec = (t) => Math.asin(sunDirection(t).z) * 180 / Math.PI;
  assert.ok(Math.abs(dec(Date.UTC(2026, 5, 21, 8)) - 23.43) < 0.05);
  assert.ok(Math.abs(dec(Date.UTC(2026, 2, 20, 14, 46))) < 0.05);
  assert.ok(sunElevation(makeObserver({ lat: 0, lon: 0 }), Date.UTC(2026, 2, 20, 12, 7)) > 89);
});

test('shadow test', () => {
  const sun = { x: 1, y: 0, z: 0 };
  assert.equal(isSunlit({ x: -7000, y: 0, z: 0 }, sun), false);
  assert.equal(isSunlit({ x: -7000, y: 7000, z: 0 }, sun), true);
  assert.equal(isSunlit({ x: 7000, y: 0, z: 0 }, sun), true);
});

test('passes agree with a brute-force scan of the sky', () => {
  // A month on, this orbit crosses London at night as well as by day.
  const from = t0 + 30 * 86400000;
  const obs = makeObserver({ lat: 51.5, lon: -0.12 });
  const { passes } = findPasses(ISS, obs, from, 3, 10);
  const brute = [];
  let cur = null;
  for (let t = from; t < from + 3 * 86400000; t += 1000) {
    const el = look(obs, stateAt(ISS, t).position, gmstAt(t)).el;
    if (el > 0) { cur ??= { rise: t, max: -1 }; if (el > cur.max) { cur.max = el; cur.peak = t; } }
    else if (cur) { if (cur.max >= 10) brute.push({ ...cur, set: t }); cur = null; }
  }
  assert.ok(passes.length > 8);
  assert.equal(passes.length, brute.length);
  passes.forEach((p, i) => {
    assert.ok(Math.abs(p.rise - brute[i].rise) < 6000);
    assert.ok(Math.abs(p.set - brute[i].set) < 6000);
    assert.ok(Math.abs(p.peak - brute[i].peak) < 6000);
    assert.ok(Math.abs(p.maxEl - brute[i].max) < 0.3, `pass ${i}: ${p.maxEl} against ${brute[i].max}`);
    if (p.visible) assert.ok(sunElevation(obs, p.visibleFrom) < -6);
  });
  assert.ok(passes.some((p) => p.visible) && passes.some((p) => !p.visible));
});

test('a pass already under way keeps its real rise time', () => {
  const obs = makeObserver({ lat: 51.5, lon: -0.12 });
  const first = findPasses(ISS, obs, t0, 3).passes[2];
  const again = findPasses(ISS, obs, first.peak + 60000, 1).passes[0];
  assert.ok(Math.abs(again.rise - first.rise) < 1000);
  assert.ok(Math.abs(again.maxEl - first.maxEl) < 0.1);
});

test('fast elevation equals the full calculation', () => {
  const obs = makeObserver({ lat: -33.9, lon: 151.2 }), g = gmstAt(t0), p = stateAt(ISS, t0).position;
  assert.ok(Math.abs(elevationFactory(obs)(p, Math.cos(g), Math.sin(g)) - look(obs, p, g).el) < 1e-6);
});

const geo = { OBJECT_NAME: 'TEST GEO', OBJECT_ID: '2020-001A', EPOCH: '2026-12-31T00:00:00.000000', MEAN_MOTION: 1.00271, ECCENTRICITY: 0.0001, INCLINATION: 0.02, RA_OF_ASC_NODE: 80, ARG_OF_PERICENTER: 10, MEAN_ANOMALY: 10, NORAD_CAT_ID: 270001, BSTAR: 0, MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0 };
test('geostationary satellites and six-digit catalogue numbers', () => {
  const d = describe(geo);
  assert.equal(d.regime, 'GEO'); assert.equal(d.id, 270001);
  assert.ok(Math.abs(d.apogee - 35790) < 30);
  const rec = json2satrec(geo), t = Date.UTC(2027, 0, 1);
  const p = stateAt(rec, t).position, lon = (Math.atan2(p.y, p.x) - gmstAt(t)) * 180 / Math.PI;
  assert.equal(findPasses(rec, makeObserver({ lat: 10, lon }), t, 7).always, true);
  assert.deepEqual(findPasses(rec, makeObserver({ lat: 10, lon: lon + 180 }), t, 7), { always: false, passes: [] });
});

test('names land in the right group', () => {
  const want = { 'ISS (ZARYA)': 'station', 'CSS (TIANHE)': 'station', 'STARLINK-1008': 'starlink', 'ONEWEB-0012': 'internet', 'KUIPER-00008': 'internet', 'GPS BIIR-2  (PRN 13)': 'nav', 'COSMOS 2456 (730)': 'nav', 'COSMOS 2433 [GLONASS-M]': 'nav', 'ISS OBJECT YM': 'other', 'GSAT0101 (GALILEO-PFM)': 'nav', 'GSAT-30': 'comms', 'BEIDOU-3 M1 (C19)': 'nav', 'NOAA 20 (JPSS-1)': 'earth', HST: 'science', 'IRIDIUM 106': 'comms', 'COSMOS 2550': 'other', 'SKYSAT-C1': 'earth' };
  for (const [n, c] of Object.entries(want)) assert.equal(categorize(n), c, n);
});
