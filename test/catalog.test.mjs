import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCatalog } from '../src/main/catalog.js';

const omm = Array.from({ length: 200 }, (_, i) => ({ NORAD_CAT_ID: i }));
const setup = async (reply) => {
  const s = { time: 1e12, calls: 0 };
  s.dir = await mkdtemp(path.join(tmpdir(), 'orbit-'));
  s.reply = reply;
  s.cat = createCatalog({ dir: s.dir, now: () => s.time, fetch: async () => { s.calls++; return s.reply(); } });
  return s;
};
const ok = () => new Response(JSON.stringify(omm));

test('downloads once, then waits two hours before asking again', async () => {
  const s = await setup(ok);
  assert.equal((await s.cat.load()).status, 'updated');
  assert.equal((await s.cat.load()).status, 'fresh');
  assert.equal(s.calls, 1);
  s.time += 2 * 3600000 + 1;
  assert.equal((await s.cat.load()).status, 'updated');
  assert.equal(s.calls, 2);
});

test('a refusal or bad answer keeps the saved copy and explains why', async () => {
  const s = await setup(ok);
  await s.cat.load();
  for (const reply of [() => new Response('Blocked', { status: 403 }), () => new Response('GP data has not updated'), () => new Response('[]'), () => { throw new Error('offline'); }]) {
    s.time += 3 * 3600000; s.reply = reply;
    const r = await s.cat.load();
    assert.equal(r.status, 'stale'); assert.equal(r.omm.length, 200); assert.ok(r.error);
  }
});

test('first run offline, and a damaged saved file', async () => {
  const s = await setup(() => { throw new Error('offline'); });
  assert.deepEqual(await s.cat.load(), { omm: [], fetchedAt: null, status: 'failed', error: 'offline' });
  await writeFile(path.join(s.dir, 'active-satellites.json'), '{"omm":[');
  assert.equal(await s.cat.cached(), null);
});

test('simultaneous loads share one download; details ignore bad ids', async () => {
  const s = await setup(ok);
  await Promise.all([s.cat.load(), s.cat.load()]);
  assert.equal(s.calls, 1);
  assert.equal(await s.cat.details('1&x=2'), null);
  assert.equal(s.calls, 1);
});
