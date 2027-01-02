import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { modelFor, NASA_MODELS } from '../src/shared/models.js';

const key = (id, name) => modelFor({ id, name })?.key ?? null;

test('every NASA model in the list has its file, and no file is unused', () => {
  const files = readdirSync(new URL('../src/renderer/assets/models', import.meta.url)).filter((f) => f.endsWith('.glb')).map((f) => f.slice(0, -4)).sort();
  assert.deepEqual(files, [...NASA_MODELS].sort());
});

test('satellites get the right model', () => {
  assert.equal(key(25544, 'ISS (ZARYA)'), 'iss');
  assert.equal(key(20580, 'HST'), 'hubble');
  assert.equal(key(1, 'STARLINK-1008'), 'starlink1');
  assert.equal(key(1, 'STARLINK-30123'), 'starlink2');
  assert.equal(key(1, 'STARLINK-11072 [DTC]'), 'starlink2');
  assert.equal(key(1, 'NAVSTAR 43 (USA 132)'), 'gps');
  assert.equal(key(1, 'GALAXY 16 (G-16)'), 'ssl1300');
  assert.equal(key(1, 'GALAXY 17 (G-17)'), null);
  assert.equal(key(1, 'COSMOS 2550'), null);
});

test('stand-ins are marked, and each facing direction is square to the travel direction', () => {
  assert.equal(modelFor({ id: 49260, name: 'LANDSAT 9' }).similar, true);
  assert.equal(modelFor({ id: 39084, name: 'LANDSAT 8' }).similar, false);
  for (const id of [25544, 27424, 28376, 41884, 41866, 43013, 26388]) {
    const m = modelFor({ id, name: '' });
    assert.notEqual(m.down.replace('-', ''), m.fwd.replace('-', ''));
  }
});
