import test from 'node:test';
import assert from 'node:assert/strict';
import { aboutSatellite } from '../src/shared/about.js';
const s = { name: 'ODDSAT 1', category: 'other', regime: 'LEO', periodMin: 95.2, inclination: 97, intl: '2023-001A' };
test('recognised names get their own description', () => {
  assert.match(aboutSatellite({ ...s, name: 'HST' }), /Hubble/);
  assert.match(aboutSatellite({ ...s, name: 'GSAT0210 (GALILEO 14)' }), /Europe/);
  assert.match(aboutSatellite({ ...s, name: 'COSMOS 2433 [GLONASS-M]' }), /GLONASS/);
  assert.match(aboutSatellite({ ...s, name: 'GSAT-30' }), /communications/);
});
test('others are described from their orbit', () => {
  assert.equal(aboutSatellite(s), 'A satellite whose purpose isn\'t listed in the data, launched in 2023. It circles Earth in low orbit about every 95 minutes.');
  assert.match(aboutSatellite({ ...s, regime: 'GEO', inclination: 0.1 }, { owner: 'Japan' }), /same place on the equator\. Owner: Japan\.$/);
});
