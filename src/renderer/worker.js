// Runs SGP4 for the whole catalogue off the main thread.
import { json2satrec } from 'satellite.js';
import { stateAt, gmstAt, geodetic, elevationFactory, makeObserver, findPasses } from '../shared/orbits.js';

let recs = [];

const handlers = {
  load({ omm }) {
    recs = omm.map((o) => { try { return json2satrec(o); } catch { return null; } });
    return [{ count: recs.length }];
  },
  tick({ t, observer }) {
    const n = recs.length;
    const pos = new Float32Array(n * 3), vel = new Float32Array(n * 3), el = new Float32Array(n);
    const elevation = observer && elevationFactory(makeObserver(observer));
    const g = gmstAt(t), c = Math.cos(g), s = Math.sin(g);
    for (let i = 0; i < n; i++) {
      const st = recs[i] && stateAt(recs[i], t);
      if (!st) { pos[i * 3] = pos[i * 3 + 1] = pos[i * 3 + 2] = 0; el[i] = -90; continue; }
      const p = st.position, v = st.velocity;
      pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
      vel[i * 3] = v.x; vel[i * 3 + 1] = v.y; vel[i * 3 + 2] = v.z;
      el[i] = elevation ? elevation(p, c, s) : -90;
    }
    return [{ t, pos, vel, el }, [pos.buffer, vel.buffer, el.buffer]];
  },
  orbit({ index, t }) {
    const rec = recs[index];
    if (!rec) return [{ eci: null }];
    const period = ((2 * Math.PI) / rec.no) * 60000;
    const n = 360;
    const eci = [], ground = [];
    for (let i = 0; i <= n; i++) {
      const at = t + period * (i / n - 0.5);
      const st = stateAt(rec, at);
      if (!st) continue;
      eci.push(st.position.x, st.position.y, st.position.z);
      const g = geodetic(st.position, gmstAt(at));
      ground.push(g.lat, g.lon);
    }
    return [{ eci, ground, t, period }];
  },
  passes({ index, observer, t, days }) {
    const rec = recs[index];
    return [rec ? findPasses(rec, makeObserver(observer), t, days) : { passes: [], failed: true }];
  },
};

self.onmessage = ({ data }) => {
  try {
    const [result, transfer = []] = handlers[data.type](data);
    self.postMessage({ seq: data.seq, result }, transfer);
  } catch (e) {
    self.postMessage({ seq: data.seq, error: String(e?.message || e) });
  }
};
