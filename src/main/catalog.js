// Downloads satellite data from CelesTrak and keeps a copy on disk.
const fs = require('node:fs/promises');
const path = require('node:path');

const BASE = 'https://celestrak.org';
// CelesTrak updates every two hours and blocks clients that download more often than that.
const MIN_AGE = 2 * 3600 * 1000;

function createCatalog({ dir, fetch, base = BASE, now = Date.now }) {
  const file = path.join(dir, 'active-satellites.json');
  const satcatFile = path.join(dir, 'satcat-cache.json');
  let satcat = null;
  let inflight = null;
  let lastAttempt = 0;

  async function writeAtomic(target, text) {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(target + '.tmp', text);
    await fs.rename(target + '.tmp', target);
  }

  async function cached() {
    try {
      const d = JSON.parse(await fs.readFile(file, 'utf8'));
      return Array.isArray(d.omm) && d.omm.length ? d : null;
    } catch { return null; }
  }

  async function getText(url, timeout) {
    const res = await fetch(url, { headers: { 'User-Agent': 'OrbitViewer/1.0' }, signal: AbortSignal.timeout(timeout) });
    const text = await res.text();
    if (!res.ok) throw new Error(`CelesTrak answered ${res.status}${text.length < 300 ? ': ' + text.replace(/<[^>]*>/g, ' ').trim() : ''}`);
    return text;
  }

  async function update() {
    const old = await cached();
    // The floor covers failed tries too, so a retry button can't hammer the server when there is a copy to show.
    if (old && now() - old.fetchedAt < MIN_AGE) return { ...old, status: 'fresh' };
    if (old && now() - lastAttempt < 60000) return { ...old, status: 'stale', error: 'Just tried. Wait a minute before trying again.' };
    lastAttempt = now();
    try {
      const text = await getText(`${base}/NORAD/elements/gp.php?GROUP=active&FORMAT=json`, 90000);
      let omm;
      try { omm = JSON.parse(text); } catch { throw new Error('CelesTrak sent something other than satellite data: ' + text.slice(0, 160)); }
      if (!Array.isArray(omm) || omm.length < 100) throw new Error('CelesTrak sent an incomplete satellite list');
      const data = { fetchedAt: now(), omm };
      // A full disk shouldn't stop the app from showing what it just downloaded.
      await writeAtomic(file, JSON.stringify(data)).catch(() => {});
      return { ...data, status: 'updated' };
    } catch (e) {
      const error = e.name === 'TimeoutError' ? 'CelesTrak took too long to answer' : e.message;
      return old ? { ...old, status: 'stale', error } : { omm: [], fetchedAt: null, status: 'failed', error };
    }
  }

  return {
    cached,
    load: () => (inflight ??= update().finally(() => { inflight = null; })),
    async details(id) {
      if (!Number.isInteger(id) || id <= 0) return null;
      if (!satcat) { try { satcat = JSON.parse(await fs.readFile(satcatFile, 'utf8')); } catch { satcat = {}; } }
      if (satcat[id]) return satcat[id];
      try {
        const rows = JSON.parse(await getText(`${base}/satcat/records.php?CATNR=${id}&FORMAT=json`, 20000));
        if (!rows[0]) return null;
        satcat[id] = rows[0];
        await writeAtomic(satcatFile, JSON.stringify(satcat)).catch(() => {});
        return rows[0];
      } catch { return null; }
    },
  };
}

module.exports = { createCatalog, MIN_AGE };
