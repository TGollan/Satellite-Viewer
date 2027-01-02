import { Globe } from './globe.js';
import { CATEGORIES, REGIMES, describe, geodetic, gmstAt, isSunlit, sunDirection, compass } from '../shared/orbits.js';
import { modelFor } from '../shared/models.js';
import { aboutSatellite } from '../shared/about.js';

const $ = (id) => document.getElementById(id);
const CAT = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
const ISS = 25544;
const DAY = 86400000;

/** Build an element: h('p', {class:'x', onclick}, 'text', child). Text is never parsed as HTML. */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}

/* ---------- Saved preferences ---------- */
const prefs = { off: [], regimesOff: [], home: null, clouds: true, lock: false };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('prefs') || '{}')); } catch { /* start fresh */ }
const save = () => localStorage.setItem('prefs', JSON.stringify(prefs));

/* ---------- Worker ---------- */
const worker = new Worker('worker.js', { type: 'module' });
const waiting = new Map();
let seq = 0;
worker.onmessage = ({ data }) => {
  const w = waiting.get(data.seq);
  waiting.delete(data.seq);
  if (data.error) w?.reject(new Error(data.error)); else w?.resolve(data.result);
};
const ask = (type, args = {}) => new Promise((resolve, reject) => { waiting.set(++seq, { resolve, reject }); worker.postMessage({ seq, type, ...args }); });

/* ---------- Clock ---------- */
const clock = {
  base: Date.now(), at: performance.now(), rate: 1, live: true,
  now() { return this.live ? Date.now() : this.base + (performance.now() - this.at) * this.rate; },
  set(t, rate = this.rate) { this.base = t; this.at = performance.now(); this.rate = rate; this.live = false; },
  goLive() { this.live = true; this.rate = 1; },
};
const RATES = [[-600, '−600×'], [-60, '−60×'], [0, 'Pause'], [1, '1×'], [10, '10×'], [60, '60×'], [600, '600×'], [3600, '1h/s']];

/* ---------- State ---------- */
const globe = new Globe($('globe'));
let sats = [], omms = [], byId = new Map();
let elevations = null, selected = -1, hovered = -1, query = '';
let generation = 0; // bumped when the catalogue is replaced, so late answers about the old one are dropped
let orbitInfo = null, passInfo = null, openPass = -1, fetchedAt = null, dataError = '', loading = true;
let choosingHome = !prefs.home, picking = false, cities = null;

/* ---------- Formatting ---------- */
const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const km = (v) => `${nf.format(v)} km`;
const timeF = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const shortF = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayF = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const dateF = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const whenF = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const coord = (v, pos, neg) => `${Math.abs(v).toFixed(2)}° ${v >= 0 ? pos : neg}`;
const places = new Intl.DisplayNames(undefined, { type: 'region' });
const country = (c) => { try { return places.of(c); } catch { return c; } };
const ago = (ms) => ms < 90000 ? 'just now' : ms < 5400000 ? `${Math.round(ms / 60000)} min ago` : ms < 2 * DAY ? `${Math.round(ms / 3600000)} hours ago` : `${Math.round(ms / DAY)} days ago`;
const duration = (min) => min < 100 ? `${min.toFixed(1)} min` : `${Math.floor(Math.round(min) / 60)} h ${Math.round(min) % 60} min`;

/* ---------- Catalogue ---------- */
async function adopt(data) {
  const keepId = sats[selected]?.id, wasClose = globe.closeup.active;
  const rows = [];
  for (const o of data.omm) { const d = describe(o); if (d) { d.model = modelFor(d); rows.push([d, o]); } }
  generation++;
  sats = rows.map((r) => r[0]); omms = rows.map((r) => r[1]);
  byId = new Map(sats.map((s, i) => [s.id, i]));
  fetchedAt = data.fetchedAt;
  elevations = null; orbitInfo = null; passInfo = null;
  await ask('load', { omm: omms });
  globe.setSatellites(sats);
  // A calculation for the old catalogue may still be running, so wait for one that fits this catalogue.
  for (let i = 0; i < 5 && !elevations; i++) await tick();
  selected = preview = -1;
  renderFilters();
  refresh();
  select(byId.get(keepId) ?? byId.get(ISS) ?? -1, { fly: keepId === undefined });
  if (wasClose && selected >= 0) openCloseup();
}

async function loadData() {
  loading = true; renderData();
  try {
    if (!sats.length) { const old = await window.orbitData.cached(); if (old) await adopt(old); }
    const d = await window.orbitData.load();
    dataError = d.error || '';
    if (d.omm.length && d.fetchedAt !== fetchedAt) await adopt(d);
  } catch (e) { dataError = e.message; }
  loading = false;
  renderData(); renderList();
}

function renderData() {
  const box = $('data');
  const text = loading ? 'Getting the latest data from CelesTrak…' : fetchedAt ? `CelesTrak data downloaded ${ago(Date.now() - fetchedAt)}` : 'No satellite data yet';
  box.replaceChildren(h('span', {}, text));
  if (dataError) box.append(h('span', { class: 'bad' }, `Couldn't update. ${dataError}`));
  if (!loading && (dataError || !fetchedAt || Date.now() - fetchedAt > 2 * 3600000)) box.append(h('button', { class: 'link', type: 'button', onclick: loadData }, dataError ? 'Try again' : 'Update now'));
}

/* ---------- Filters and list ---------- */
const passesFilter = (s, i) => !prefs.off.includes(s.category) && !prefs.regimesOff.includes(s.regime)
  && (!$('modelled').checked || s.model) && (!$('overhead').checked || (elevations && elevations[i] > 0));

function renderFilters() {
  const n = {};
  for (const s of sats) n[s.category] = (n[s.category] || 0) + 1;
  const toggle = (list, id) => { const a = prefs[list]; prefs[list] = a.includes(id) ? a.filter((x) => x !== id) : [...a, id]; save(); renderFilters(); refresh(); };
  if (!$('cats').children.length) {
    $('cats').append(...CATEGORIES.map((c) => h('label', { class: 'cat' },
      h('input', { type: 'checkbox', onchange: () => toggle('off', c.id) }), h('i', { style: `background:${c.color}` }), h('span', {}, c.label), h('span', { class: 'n' }))));
    $('regimes').append(...REGIMES.map((r) => h('button', { type: 'button', title: r.hint, onclick: () => toggle('regimesOff', r.id) }, r.label)));
  }
  CATEGORIES.forEach((c, i) => { const row = $('cats').children[i]; row.querySelector('input').checked = !prefs.off.includes(c.id); row.querySelector('.n').textContent = sats.length ? nf.format(n[c.id] || 0) : ''; });
  REGIMES.forEach((r, i) => $('regimes').children[i].setAttribute('aria-pressed', !prefs.regimesOff.includes(r.id)));
  $('reset').hidden = !(prefs.off.length || prefs.regimesOff.length || $('overhead').checked || $('modelled').checked);
}

function refresh() {
  const sizes = new Float32Array(sats.length), colors = new Array(sats.length);
  sats.forEach((s, i) => {
    const on = passesFilter(s, i) || i === selected;
    colors[i] = i === selected ? '#9ecbff' : CAT[s.category].color;
    sizes[i] = !on ? 0 : i === selected ? 7 : s.category === 'station' ? 5 : s.category === 'starlink' ? 2.4 : 3.1;
  });
  if (globe.n === sats.length && sats.length) globe.setStyle(colors, sizes);
  renderList();
}

function renderList() {
  const list = $('list');
  const q = query.trim().toUpperCase();
  const over = $('overhead').checked;
  let hits = [], hidden = 0;
  sats.forEach((s, i) => {
    const match = !q || s.name.toUpperCase().includes(q) || String(s.id).startsWith(q) || s.intl.startsWith(q);
    if (!match) return;
    if (passesFilter(s, i)) hits.push(i); else hidden++;
  });
  const rank = (i) => { const s = sats[i]; return q ? (String(s.id) === q ? 0 : s.name.toUpperCase().startsWith(q) ? 1 : 2) : s.category === 'station' ? 0 : s.category === 'starlink' ? 2 : 1; };
  if (over && !q) hits.sort((a, b) => elevations[b] - elevations[a]);
  else { const r = new Map(hits.map((i) => [i, rank(i)])); hits.sort((a, b) => r.get(a) - r.get(b) || sats[a].name.localeCompare(sats[b].name, undefined, { numeric: true })); }
  $('count').textContent = !sats.length ? (loading ? 'Loading satellites' : 'No satellites loaded')
    : `${nf.format(hits.length)} ${hits.length === 1 ? 'satellite' : 'satellites'}${over ? ' overhead, highest first' : ''}`;
  const focused = document.activeElement?.closest?.('#list button')?.dataset.i;
  const top = list.scrollTop;
  list.replaceChildren(...hits.slice(0, 150).map((i) => {
    const s = sats[i];
    return h('li', {}, h('button', { type: 'button', 'data-i': i, 'aria-current': i === selected && 'true', onclick: () => select(i, { fly: true }) },
      h('i', { style: `background:${CAT[s.category].color}` }), h('span', { class: 'nm', title: s.name }, s.name),
      h('span', { class: 'id' }, over ? `${elevations[i].toFixed(0)}°` : s.id)));
  }));
  if (hits.length > 150) list.append(h('p', {}, 'Showing the first 150. Search to narrow it down.'));
  if (q && hidden) list.append(h('p', {}, `${nf.format(hidden)} more hidden by filters. `, h('button', { class: 'link', type: 'button', style: 'display:inline;width:auto;padding:0', onclick: resetFilters }, 'Show all')));
  if (!hits.length && !hidden && sats.length) list.append(h('p', {}, q ? 'Nothing matches that name or number.' : 'No satellites match these filters.'));
  list.scrollTop = top;
  if (focused) list.querySelector(`[data-i="${focused}"]`)?.focus({ preventScroll: true });
}

function resetFilters() {
  prefs.off = []; prefs.regimesOff = []; $('overhead').checked = $('modelled').checked = false;
  save(); renderFilters(); refresh();
}

/* ---------- Selection and details ---------- */
const OWNERS = { US: 'United States', PRC: 'China', CIS: 'Russia / former USSR', UK: 'United Kingdom', JPN: 'Japan', IND: 'India', FR: 'France', GER: 'Germany', IT: 'Italy', CA: 'Canada', ESA: 'European Space Agency', EUME: 'EUMETSAT', EUTE: 'Eutelsat', ITSO: 'Intelsat', SES: 'SES', ISS: 'International partners', GLOB: 'Globalstar', ORB: 'Orbcomm', IRID: 'Iridium', O3B: 'O3b Networks', SKOR: 'South Korea', NKOR: 'North Korea', SPN: 'Spain', AUS: 'Australia', BRAZ: 'Brazil', ISRA: 'Israel', TURK: 'Türkiye', UAE: 'United Arab Emirates', SAUD: 'Saudi Arabia', ARGN: 'Argentina', INDO: 'Indonesia', IRAN: 'Iran', LUXE: 'Luxembourg', NETH: 'Netherlands', NOR: 'Norway', SWED: 'Sweden', FIN: 'Finland', POL: 'Poland', SING: 'Singapore', THAI: 'Thailand', MALA: 'Malaysia', MEX: 'Mexico', EGYP: 'Egypt', AB: 'Arabsat', NATO: 'NATO', TWN: 'Taiwan', IM: 'Inmarsat' };
const SITES = { AFETR: 'Cape Canaveral', AFWTR: 'Vandenberg', KSC: 'Kennedy Space Center', TYMSC: 'Baikonur', TTMTR: 'Baikonur', PKMTR: 'Plesetsk', PLMSC: 'Plesetsk', FRGUI: 'Kourou, French Guiana', JSC: 'Jiuquan', XICLF: 'Xichang', TAISC: 'Taiyuan', WSC: 'Wenchang', SRILR: 'Sriharikota', TANSC: 'Tanegashima', KSCUT: 'Uchinoura', VOSTO: 'Vostochny', RLLB: 'Mahia, New Zealand', WLPIS: 'Wallops Island', KODAK: 'Kodiak, Alaska', DLS: 'Dombarovsky', YSLA: 'Yellow Sea (ship)', SNMLP: 'San Marco platform' };

function select(i, { fly = false } = {}) {
  selected = i;
  orbitInfo = null; passInfo = null; openPass = -1;
  if (i < 0) globe.follow = false;
  globe.select(i);
  preview = -1;
  renderCloseup();
  if (i >= 0) globe.closeup.prepare(sats[i].model).catch(() => notify('That 3D model couldn\'t be opened.'));
  if (fly && i >= 0) globe.lookAtSatellite(i);
  refresh();
  renderDetail(); renderPasses();
  if (i < 0) return;
  loadOrbit(); loadPasses();
  const s = sats[i];
  window.orbitData.details(s.id).then((d) => { if (d && sats[selected] === s) { s.record = d; renderDetail(); } });
}

/* ---------- Close-up with a 3D model ---------- */
function openCloseup() {
  const s = sats[selected];
  if (!s?.model) return;
  if (globe.closeup.active) globe.closeup.travel('in'); else globe.travelTo(selected, s.model);
}
function closeCloseup() { if (globe.closeup.active) globe.closeup.travel('out'); }
function renderCloseup() {
  const on = globe.closeup.active && globe.closeup.out < 0.52, m = sats[selected]?.model;
  $('closebar').hidden = !on;
  if ($('zoom-in')) $('zoom-in').textContent = on ? 'Back to globe' : 'See it in 3D';
  closeShown = on;
  if (!on || !m) return;
  $('close-title').textContent = sats[selected].name;
  $('close-note').textContent = (m.source === 'simple' ? `Simplified shape: ${m.title}` : m.similar ? `NASA model of a close relative: ${m.title}` : 'NASA model')
    + '. Which way it points is approximate.';
}
let closeShown = false;
let noticeTimer;
function notify(text) {
  clearTimeout(noticeTimer);
  $('notice').replaceChildren(text); $('notice').hidden = false;
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5000);
}

async function loadOrbit() {
  const i = selected, g = generation, t = clock.now();
  if (i < 0 || orbitInfo?.pending) return;
  orbitInfo = { t, period: sats[i].periodMin * 60000, pending: true };
  const o = await ask('orbit', { index: i, t });
  if (i !== selected || g !== generation) return;
  orbitInfo = { t, period: o.period || DAY };
  globe.setOrbit(o);
}

function renderDetail() {
  const box = $('detail'), hovering = preview >= 0, s = sats[hovering ? preview : selected];
  box.classList.toggle('preview', hovering);
  if (!s) {
    box.replaceChildren(h('h2', {}, 'No satellite selected'), h('p', { class: 'dim', style: 'margin-top:6px' }, 'Click one on the globe, or search for it by name.'));
    return;
  }
  const r = s.record;
  const fact = (k, v) => v ? [h('dt', {}, k), h('dd', {}, v)] : [];
  const live = (id, label) => h('div', {}, h('b', { id }, '–'), h('span', {}, label));
  box.replaceChildren(...[
    h('div', { class: 'head' }, h('h2', {}, s.name), hovering ? h('span', { class: 'dim' }, 'Click to select') : h('button', { class: 'link', type: 'button', onclick: () => select(-1) }, 'Clear')),
    h('p', { class: 'kind' }, h('i', { style: `background:${CAT[s.category].color}` }), CAT[s.category].label),
    h('p', { class: 'about' }, aboutSatellite(s, r && { owner: OWNERS[r.OWNER] || r.OWNER })),
    !hovering && h('div', { class: 'row' },
      s.model && h('button', { type: 'button', id: 'zoom-in', class: 'main', onclick: () => (closeShown ? closeCloseup() : openCloseup()) }, closeShown ? 'Back to globe' : 'See it in 3D'),
      h('button', { type: 'button', onclick: () => { globe.leaveCloseup(); renderCloseup(); globe.lookAtSatellite(selected); } }, 'Centre'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'follow', ...(globe.follow && { checked: true }), onchange: (e) => { globe.follow = e.target.checked; if (globe.follow) globe.lookAtSatellite(selected); } }), 'Follow')),
    !s.model && !hovering && h('p', { class: 'dim', style: 'margin-top:10px' }, 'There\'s no 3D model of this one.'),
    h('div', { class: 'live' }, live('l-alt', 'Altitude'), live('l-speed', 'Speed'), live('l-lat', 'Latitude'), live('l-lon', 'Longitude')),
    h('p', { class: 'dim', id: 'l-sun' }),
    h('dl', {},
      fact('Orbit time', duration(s.periodMin)),
      fact('Lowest / highest', `${nf.format(s.perigee)} / ${nf.format(s.apogee)} km`),
      fact('Inclination', `${s.inclination.toFixed(1)}°`),
      fact('Owner', r?.OWNER && (OWNERS[r.OWNER] || r.OWNER)),
      fact('Launched', r?.LAUNCH_DATE ? dateF.format(new Date(r.LAUNCH_DATE)) : s.intl.slice(0, 4)),
      fact('Launch site', r?.LAUNCH_SITE && (SITES[r.LAUNCH_SITE] || r.LAUNCH_SITE)),
      fact('Catalogue number', s.id), fact('International ID', s.intl)),
    h('p', { class: 'old', id: 'l-old', hidden: true }),
  ].filter(Boolean));
  updateLive();
}

// Pointing at a satellite shows it in the details panel; moving away brings back the selected one.
let preview = -1, previewTimer, recordTimer;
function setPreview(i) {
  clearTimeout(previewTimer);
  const next = i === selected ? -1 : i;
  if (next === preview) return;
  previewTimer = setTimeout(() => {
    preview = next; clearTimeout(recordTimer); renderDetail();
    const s = sats[next];
    // Only look up the owner and launch of ones that are lingered on.
    if (s && !s.record) recordTimer = setTimeout(() => window.orbitData.details(s.id).then((d) => { if (d) { s.record = d; if (sats[preview] === s) renderDetail(); } }), 700);
  }, next < 0 ? 250 : 90);
}

function updateLive() {
  const i = preview >= 0 ? preview : selected, s = sats[i];
  if (!s || !$('l-alt')) return;
  const t = clock.now(), p = globe.positionKm(i);
  const put = (id, v) => { $(id).textContent = v; };
  if (!p) {
    for (const id of ['l-alt', 'l-speed', 'l-lat', 'l-lon']) put(id, '–');
    put('l-sun', 'Its position can\'t be worked out for this time.');
  } else {
    const g = geodetic(p, gmstAt(t));
    put('l-alt', km(g.alt)); put('l-speed', `${globe.speed(i).toFixed(2)} km/s`);
    put('l-lat', coord(g.lat, 'N', 'S')); put('l-lon', coord(g.lon, 'E', 'W'));
    const e = elevations?.[i];
    put('l-sun', (isSunlit(p, sunDirection(t)) ? 'In sunlight' : 'In Earth\'s shadow')
      + (prefs.home && e != null ? (e > 0 ? `, ${e.toFixed(0)}° above your horizon` : ', below your horizon') : ''));
  }
  const age = Math.abs(t - s.epoch) / DAY;
  $('l-old').hidden = age < 7;
  put('l-old', `This is ${Math.round(age)} days from the last orbit measurement, so the position is only approximate.`);
}

/* ---------- Passes over the user's location ---------- */
async function loadPasses() {
  const i = selected, g = generation, home = prefs.home, t = clock.now();
  if (i < 0 || !home) return;
  passInfo = { pending: true }; openPass = -1; renderPasses();
  const stamp = passInfo;
  const r = await ask('passes', { index: i, observer: home, t, days: 7 });
  if (passInfo !== stamp || g !== generation) return;
  passInfo = { ...r, from: t };
  renderPasses();
}

function setHome(loc) {
  prefs.home = loc; choosingHome = !loc; save();
  setPicking(false);
  globe.setHome(loc);
  if (loc) { globe.leaveCloseup(); renderCloseup(); globe.lookAtPlace(loc.lat, loc.lon, 3.2); }
  passInfo = null; renderPasses(); loadPasses(); tick();
}

function setPicking(on) {
  picking = on;
  if (on) closeCloseup();
  clearTimeout(noticeTimer);
  $('stage').classList.toggle('picking', on);
  const n = $('notice');
  n.hidden = !on;
  if (on) n.replaceChildren('Click your location on the globe', h('button', { type: 'button', onclick: () => setPicking(false) }, 'Cancel'));
}

const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
function locationChooser() {
  const out = h('ul');
  const find = async (text) => {
    const nums = text.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (nums) {
      const lat = +nums[1], lon = +nums[2];
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) { out.replaceChildren(h('li', { class: 'dim' }, 'Latitude goes up to 90 and longitude up to 180.')); return; }
      const name = `${coord(lat, 'N', 'S')}, ${coord(lon, 'E', 'W')}`;
      out.replaceChildren(h('li', {}, h('button', { type: 'button', onclick: () => setHome({ name, lat, lon }) }, `Use ${name}`)));
      return;
    }
    const q = plain(text.trim());
    if (q.length < 2) { out.replaceChildren(); return; }
    cities ??= (await (await fetch('cities.json')).json()).map((c) => [...c, plain(c[0])]);
    const hits = [];
    for (const c of cities) { if (c[5].startsWith(q)) hits.push(c); if (hits.length === 7) break; }
    out.replaceChildren(...hits.map(([name, cc, state, lat, lon]) => {
      const where = [state, country(cc)].filter(Boolean).join(', ');
      return h('li', {}, h('button', { type: 'button', onclick: () => setHome({ name: `${name}, ${state || country(cc)}`, lat, lon }) }, name, ' ', h('span', { class: 'dim' }, where)));
    }));
    if (!hits.length) out.replaceChildren(h('li', { class: 'dim' }, 'No town by that name. Try a bigger one nearby, or type coordinates like 51.5, -0.12.'));
  };
  const input = h('input', { type: 'text', id: 'town', placeholder: 'Town, or latitude, longitude', 'aria-label': 'Your location', autocomplete: 'off', oninput: (e) => find(e.target.value), onkeydown: (e) => { if (e.key === 'Enter') out.querySelector('button')?.click(); } });
  return h('div', { class: 'chooser' }, input, out,
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => setPicking(true) }, 'Pick on globe'),
      prefs.home && h('button', { type: 'button', onclick: () => { choosingHome = false; setPicking(false); renderPasses(); } }, 'Cancel')));
}

function renderPasses() {
  const box = $('passes'), s = sats[selected], kids = [h('h3', {}, 'Passes over your location')];
  if (choosingHome) {
    if (!prefs.home) kids.push(h('p', { class: 'dim', style: 'margin-top:6px' }, 'Set where you are to see when satellites cross your sky. It stays on this computer.'));
    kids.push(locationChooser());
  } else {
    kids.push(h('div', { class: 'place' }, h('span', {}, prefs.home.name),
      h('button', { class: 'link', type: 'button', onclick: () => { choosingHome = true; renderPasses(); $('town').focus(); } }, 'Change')));
    if (!s) kids.push(h('p', { class: 'dim' }, 'Select a satellite to see its passes.'));
    else if (!passInfo || passInfo.pending) kids.push(h('p', { class: 'dim' }, 'Working out the next 7 days…'));
    else if (passInfo.failed) kids.push(h('p', { class: 'dim' }, 'Passes can\'t be worked out for this satellite at this time.'));
    else if (passInfo.always) kids.push(h('p', {}, 'Always above your horizon. It keeps pace with Earth\'s rotation, so it doesn\'t rise or set.'));
    else if (!passInfo.passes.length) kids.push(h('p', {}, 'It doesn\'t get more than 10° above your horizon in the next 7 days.'));
    else kids.push(...passList());
  }
  box.replaceChildren(...kids);
}

function passList() {
  const ps = passInfo.passes, seen = ps.filter((p) => p.visible).length;
  const head = h('p', { class: 'dim' }, `From ${dayF.format(passInfo.from)}: ${ps.length}${ps.length === 40 ? '+' : ''} ${ps.length === 1 ? 'pass' : 'passes'} in 7 days, ${seen || 'none'} in a dark sky while the satellite is sunlit.`);
  return [head, h('ul', { class: 'passlist' }, ps.map((p, i) => h('li', {},
    h('button', { class: 'pass', type: 'button', 'aria-expanded': String(i === openPass), onclick: () => { openPass = openPass === i ? -1 : i; renderPasses(); } },
      h('b', {}, `${dayF.format(p.rise ?? p.peak)}, ${shortF.format(p.rise ?? p.peak)}`), h('span', { class: 'r' }, `${p.maxEl.toFixed(0)}° high`),
      h('span', { class: 'dim' }, `${compass(p.riseAz)} to ${compass(p.setAz)}${p.rise && p.set ? `, ${duration((p.set - p.rise) / 60000)}` : ''}`),
      p.visible ? h('span', { class: 'r seen' }, 'May be visible') : h('span', { class: 'r dim' }, 'Not visible')),
    i === openPass && skyView(p))))];
}

function skyView(p) {
  const svg = (tag, a, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in a) e.setAttribute(k, a[k]); if (text) e.textContent = text; return e; };
  const at = (az, el) => { const r = (90 - Math.max(0, el)) / 90 * 88, a = az * Math.PI / 180; return [(-r * Math.sin(a)).toFixed(1), (-r * Math.cos(a)).toFixed(1)]; };
  // East is on the left because this is the view looking up.
  const pic = svg('svg', { viewBox: '-105 -105 210 210', role: 'img', 'aria-label': `Path across the sky from ${compass(p.riseAz)} to ${compass(p.setAz)}, peaking ${p.maxEl.toFixed(0)} degrees up in the ${compass(p.peakAz)}` });
  for (const r of [88, 58.7, 29.3]) pic.append(svg('circle', { r, fill: 'none', stroke: '#2b3646' }));
  for (const [t, x, y] of [['N', 0, -94], ['E', -97, 4], ['S', 0, 102], ['W', 97, 4]]) pic.append(svg('text', { x, y, fill: '#8b97a8', 'font-size': 11, 'text-anchor': 'middle' }, t));
  const line = (pts, stroke, w) => pts.length > 1 && pic.append(svg('polyline', { points: pts.map((q) => at(q.az, q.el).join()).join(' '), fill: 'none', stroke, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  line(p.track, '#64748a', 2);
  line(p.track.filter((q) => q.lit), '#f2b84b', 3.5);
  const end = at(p.setAz, p.set ? 0 : p.track.at(-1).el), a = at(p.track.at(-2).az, p.track.at(-2).el);
  const ang = Math.atan2(end[1] - a[1], end[0] - a[0]) * 180 / Math.PI;
  pic.append(svg('path', { d: 'M0 0L-9 -5L-9 5Z', fill: '#dfe5ee', transform: `translate(${end}) rotate(${ang})` }));
  return h('div', { class: 'sky' }, pic,
    h('p', {}, `Looking up, with the horizon at the edge. Highest at ${timeF.format(p.peak)} in the ${compass(p.peakAz)}.`,
      p.visible ? ` The yellow part, from ${timeF.format(p.visibleFrom)} to ${timeF.format(p.visibleTo)}, is sunlit against a dark sky. Space stations are easy to see; small satellites usually need binoculars.` : ''),
    h('button', { type: 'button', onclick: () => { clock.set(p.peak, 1); renderRates(); globe.leaveCloseup(); renderCloseup(); globe.lookAtPlace(prefs.home.lat, prefs.home.lon, 2.9, p.peak); tick(); loadOrbit(); } }, 'Show this on the globe'));
}

/* ---------- Time bar ---------- */
function renderRates() {
  if (!$('rates').children.length) {
    $('rates').append(...RATES.map(([r, label]) => h('button', { type: 'button', title: r === 0 ? 'Pause' : r < 0 ? `Run backwards at ${-r} times normal speed` : `${nf.format(r)} times normal speed`, onclick: () => { if (r !== 1 || !clock.live) clock.set(clock.now(), r); renderRates(); tick(); } }, label)));
  }
  RATES.forEach(([r], i) => $('rates').children[i].setAttribute('aria-pressed', clock.rate === r));
  $('now').setAttribute('aria-pressed', clock.live);
  $('now').title = clock.live ? 'Showing the present moment' : 'Return to the present moment';
}
function jumped() { renderRates(); tick(); if (selected >= 0) { orbitInfo = null; loadOrbit(); loadPasses(); } }

/* ---------- Main loop ---------- */
let ticking = null;
const tick = () => (ticking ??= computeStates().finally(() => { ticking = null; }));
async function computeStates() {
  if (!sats.length) return;
  const g = generation;
  // Aim slightly ahead, so the answer is centred on when it will be shown.
  const t = clock.now() + clock.rate * 40;
  const r = await ask('tick', { t, observer: prefs.home });
  if (g === generation && globe.n === sats.length && r.el.length === sats.length) { globe.setStates(r); elevations = r.el; }
}

let nextTick = 0, nextSlow = 0, nextList = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const t = clock.now();
  if (now > nextTick) { nextTick = now + (Math.abs(clock.rate) > 30 ? 60 : 800); tick(); }
  globe.render(t);
  if (closeShown !== (globe.closeup.active && globe.closeup.out < 0.52)) renderCloseup();
  if ($('credit').hidden === globe.earth.sharp) $('credit').hidden = !globe.earth.sharp;
  label($('tag'), globe.closeup.active && globe.closeup.out < 0.48 ? -1 : selected, 22, sats[selected]?.name);
  label($('tip'), hovered === selected ? -1 : hovered, 12, sats[hovered]?.name);
  if (now > nextSlow) {
    nextSlow = now + 200;
    $('t-main').textContent = timeF.format(t);
    $('t-sub').textContent = `${whenF.format(t)}${clock.live ? '' : t > Date.now() ? ', future' : ', past'}`;
    updateLive();
    // Redraw the orbit once the satellite nears the end of the drawn loop.
    if (orbitInfo && !orbitInfo.pending && Math.abs(t - orbitInfo.t) > orbitInfo.period * 0.3) loadOrbit();
  }
  if (now > nextList) {
    nextList = now + 2500;
    if ($('overhead').checked) refresh();
    if (passInfo && !passInfo.pending && passInfo.from && (t - passInfo.from > DAY || t < passInfo.from - 60000) && Math.abs(clock.rate) <= 60) loadPasses();
  }
}
function label(e, i, dx, text) {
  const p = i >= 0 ? globe.project(i) : null;
  e.hidden = !p;
  if (!p) return;
  if (e.textContent !== text) e.textContent = text;
  e.style.transform = `translate(${(p.x + dx).toFixed(1)}px, ${(p.y - 12).toFixed(1)}px)`;
}

/* ---------- Input ---------- */
$('q').addEventListener('input', (e) => { query = e.target.value; renderList(); $('list').scrollTop = 0; });
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('list').querySelector('button[data-i]')?.click(); });
$('reset').addEventListener('click', (e) => { e.preventDefault(); resetFilters(); });
$('overhead').addEventListener('change', (e) => {
  if (e.target.checked && !prefs.home) { e.target.checked = false; choosingHome = true; renderPasses(); $('town').focus(); return; }
  renderFilters(); refresh();
});
$('modelled').addEventListener('change', () => { renderFilters(); refresh(); });
$('close-exit').addEventListener('click', closeCloseup);
$('clouds').checked = prefs.clouds; $('lock').checked = prefs.lock;
const view = () => { prefs.clouds = $('clouds').checked; prefs.lock = $('lock').checked; globe.earth.clouds = prefs.clouds; globe.lockToEarth = prefs.lock; save(); };
$('clouds').addEventListener('change', view); $('lock').addEventListener('change', view); view();

$('now').addEventListener('click', () => { if (clock.live) return; clock.goLive(); jumped(); });
$('clock').addEventListener('click', () => {
  $('jump').hidden = !$('jump').hidden;
  if ($('jump').hidden) return;
  const d = new Date(clock.now());
  $('jump-at').value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  $('jump-at').focus();
});
$('jump').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = new Date($('jump-at').value).getTime();
  if (Number.isFinite(t)) { clock.set(t, clock.rate); $('jump').hidden = true; jumped(); }
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (picking || !$('jump').hidden) { $('jump').hidden = true; setPicking(false); } else closeCloseup(); }
  if (e.target.closest('input, button, summary')) return;
  if (e.key === ' ') { e.preventDefault(); clock.set(clock.now(), clock.rate ? 0 : 1); renderRates(); tick(); }
  if (e.key === '/') { e.preventDefault(); $('q').focus(); }
});

let down = null, last = null, moveQueued = false;
const canvas = $('globe');
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  down = last = [e.offsetX, e.offsetY]; globe.fly = null;
  globe.nav.stop(); globe.nav.held = true;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const delta = e.deltaMode === 1 ? e.deltaY * 40 : e.ctrlKey ? e.deltaY * 6 : e.deltaY;
  globe.fly = null;
  hovered = -1; setPreview(-1);
  // Scrolling at the selected satellite zooms in to it; anywhere else zooms in to the ground.
  if (!globe.closeup.active && delta < 0 && !picking && sats[selected]?.model && globe.aimingAtSelected(e.offsetX, e.offsetY)) globe.enterCloseup(selected, sats[selected].model);
  if (globe.closeup.active) globe.closeup.zoom(delta); else globe.nav.zoom(delta, e.offsetX, e.offsetY);
}, { passive: false });
canvas.addEventListener('pointercancel', () => { down = null; globe.nav.release(); });
canvas.addEventListener('dblclick', (e) => {
  if (picking || closeShown) return;
  if (globe.closeup.active) { openCloseup(); return; } // part way through the zoom: finish it
  const i = globe.pickSatellite(e.offsetX, e.offsetY);
  if (i >= 0) { if (i !== selected) select(i); openCloseup(); }
});
canvas.addEventListener('pointerup', (e) => {
  globe.nav.release();
  const still = down && Math.hypot(e.offsetX - down[0], e.offsetY - down[1]) < 5;
  down = null;
  if (!still || e.button !== 0) return;
  if (picking) {
    const g = globe.pickGround(e.offsetX, e.offsetY);
    if (g) setHome({ name: `${coord(g.lat, 'N', 'S')}, ${coord(g.lon, 'E', 'W')}`, lat: g.lat, lon: g.lon });
    return;
  }
  if (globe.closeup.active) return;
  const i = globe.pickSatellite(e.offsetX, e.offsetY);
  if (i >= 0 && i !== selected) select(i);
});
canvas.addEventListener('pointermove', (e) => {
  if (down) { (globe.closeup.active ? globe.closeup : globe.nav).drag(e.offsetX - last[0], e.offsetY - last[1]); last = [e.offsetX, e.offsetY]; }
  if (down || moveQueued || globe.closeup.active) return;
  moveQueued = true;
  const { offsetX: x, offsetY: y } = e;
  setTimeout(() => { moveQueued = false; hovered = picking ? -1 : globe.pickSatellite(x, y); $('stage').classList.toggle('hovering', hovered >= 0); setPreview(hovered); }, 40);
});
canvas.addEventListener('pointerleave', () => { hovered = -1; setPreview(-1); });

/* ---------- Start ---------- */
globe.setHome(prefs.home);
renderFilters(); renderRates(); renderDetail(); renderPasses();
requestAnimationFrame(frame);
loadData();
setInterval(() => { renderData(); if (fetchedAt && Date.now() - fetchedAt > 6 * 3600000 && !loading) loadData(); }, 15 * 60000);
