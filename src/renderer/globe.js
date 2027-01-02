// The 3D scene: Earth, sky, satellites and orbit lines.
// World axes: x = inertial x, y = inertial z (north), z = -inertial y. One unit = one Earth radius.
import * as THREE from 'three';
import { EARTH_RADIUS_KM as R, sunDirection, gmstAt, isSunlit } from '../shared/orbits.js';
import { Closeup } from './closeup.js';
import { Earth, FLATTEN, surfaceRadius } from './earth.js';
import { Navigator } from './navigate.js';

const MU = 398600.4418;
const DEG = Math.PI / 180;

export const toWorld = (x, y, z, out = new THREE.Vector3()) => out.set(x / R, z / R, -y / R);

/** Earth-fixed point at a latitude/longitude, in the Earth mesh's own axes. */
export function surfacePoint(lat, lon, lift = 1, out = new THREE.Vector3()) {
  const la = lat * DEG, lo = lon * DEG;
  const e2 = 1 - FLATTEN * FLATTEN, N = 1 / Math.sqrt(1 - e2 * Math.sin(la) ** 2);
  return out.set(N * Math.cos(la) * Math.cos(lo), N * (1 - e2) * Math.sin(la), -N * Math.cos(la) * Math.sin(lo)).multiplyScalar(lift);
}

const satVertex = /* glsl */`
  attribute vec3 vel; attribute vec3 tint; attribute float size;
  uniform float dt, scale; varying vec3 vC; varying float vOn;
  void main() {
    vC = tint;
    float r2 = dot(position, position);
    vOn = size > 0.0 && r2 > 1.0 ? 1.0 : 0.0;
    // Carry the last computed state forward to this frame, including gravity's pull.
    vec3 acc = vOn > 0.0 ? -${MU.toFixed(4)} * position / (r2 * sqrt(r2)) : vec3(0.0);
    vec3 p = (position + vel * dt + 0.5 * acc * dt * dt) / ${R.toFixed(3)};
    vec4 mv = viewMatrix * vec4(p.x, p.z, -p.y, 1.0);
    gl_Position = vOn > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = size * scale * clamp(3.4 / -mv.z, 0.75, 2.4);
  }`;
const satFragment = /* glsl */`
  varying vec3 vC; varying float vOn;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0 || vOn < 0.5) discard;
    gl_FragColor = vec4(vC, smoothstep(1.0, 0.55, d));
    #include <colorspace_fragment>
  }`;

export class Globe {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x05070b);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 400);
    this.camera.position.set(0, 1.3, 4.2);
    this.nav = new Navigator(this.camera, canvas);

    this.sun = { value: new THREE.Vector3(1, 0, 0) };
    this.dt = { value: 0 };
    this.epoch = 0;
    this.n = 0;
    this.gmst = null;
    this.lockToEarth = false;
    this.follow = false;
    this.selected = -1;
    this.closeup = new Closeup(this.renderer);
    this.hidden = new Set(); // dots replaced by the close-up model
    this.earth = new Earth(this.sun); // spins with sidereal time
    this.scene.add(this.earth);
    this.#buildSky();
    this.#buildMarkers();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
  }

  #buildSky() {
    // Decorative star field (not a star chart). Seeded so it looks the same every time.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const n = 5200, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - z * z);
      pos.set([r * Math.cos(a) * 200, z * 200, r * Math.sin(a) * 200], i * 3);
      const b = 0.08 + 0.75 * rnd() ** 7, warm = rnd();
      col.set([b * (0.85 + 0.15 * warm), b * 0.92, b * (1.05 - 0.2 * warm)], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, depthWrite: false }));
    this.stars.renderOrder = -1;
    this.stars.onBeforeRender = () => {};
    this.scene.add(this.stars);
  }

  #buildMarkers() {
    const line = (color, opacity, dashed) => {
      const M = dashed ? THREE.LineDashedMaterial : THREE.LineBasicMaterial;
      const l = new THREE.Line(new THREE.BufferGeometry(), new M({ color, opacity, transparent: true, depthWrite: false, ...(dashed && { dashSize: 0.02, gapSize: 0.014 }) }));
      l.visible = false; l.frustumCulled = false; l.userData.opacity = opacity;
      return l;
    };
    this.orbitLine = line(0x9ecbff, 0.9);
    this.scene.add(this.orbitLine);
    this.groundLine = line(0xffffff, 0.55, true);
    this.footprint = line(0x9ecbff, 0.55);
    this.earth.add(this.groundLine);
    this.scene.add(this.footprint);
    this.nadir = line(0x9ecbff, 0.4);
    this.scene.add(this.nadir);
    this.home = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff5d4a, transparent: true }));
    this.home.renderOrder = 1;
    this.home.visible = false;
    this.earth.add(this.home);
  }

  setSatellites(meta) {
    this.leaveCloseup();
    if (this.sats) { this.scene.remove(this.sats); this.sats.geometry.dispose(); this.sats.material.dispose(); }
    this.n = meta.length;
    const g = new THREE.BufferGeometry();
    const attr = (name, size) => {
      const a = new THREE.BufferAttribute(new Float32Array(this.n * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
      return a;
    };
    this.aPos = attr('position', 3); this.aVel = attr('vel', 3);
    this.aTint = attr('tint', 3); this.aSize = attr('size', 1);
    this.sats = new THREE.Points(g, new THREE.ShaderMaterial({
      vertexShader: satVertex, fragmentShader: satFragment, transparent: true, depthWrite: false,
      uniforms: { dt: this.dt, scale: { value: this.renderer.getPixelRatio() } },
    }));
    this.sats.frustumCulled = false;
    this.scene.add(this.sats);
  }

  /** colors: CSS colour per satellite; sizes: 0 hides it. */
  setStyle(colors, sizes) {
    const c = new THREE.Color(), cache = new Map();
    for (let i = 0; i < this.n; i++) {
      let v = cache.get(colors[i]);
      if (!v) { c.set(colors[i]); cache.set(colors[i], v = [c.r, c.g, c.b]); }
      this.aTint.array.set(v, i * 3);
    }
    this.sizes = sizes;
    this.aSize.array.set(sizes);
    for (const i of this.hidden) this.aSize.array[i] = 0;
    this.aTint.needsUpdate = this.aSize.needsUpdate = true;
  }

  setStates({ t, pos, vel }) {
    if (pos.length !== this.n * 3) return;
    this.aPos.array.set(pos); this.aVel.array.set(vel);
    this.aPos.needsUpdate = this.aVel.needsUpdate = true;
    this.epoch = t;
    this.dt.value = ((this.time ?? t) - t) / 1000;
  }

  /** Inertial position (km) of a satellite at the frame's time, or null when unavailable. */
  positionKm(i, out = new THREE.Vector3()) {
    const p = this.aPos?.array, v = this.aVel?.array;
    if (!p || i < 0 || i >= this.n) return null;
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2], r2 = x * x + y * y + z * z;
    if (r2 < 1) return null;
    const dt = this.dt.value, k = (-0.5 * MU * dt * dt) / (r2 * Math.sqrt(r2));
    return out.set(x + v[i * 3] * dt + k * x, y + v[i * 3 + 1] * dt + k * y, z + v[i * 3 + 2] * dt + k * z);
  }

  speed(i) { const v = this.aVel.array; return Math.hypot(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]); }

  setOrbit(orbit) {
    const ok = Boolean(orbit?.eci?.length);
    this.orbitLine.visible = this.groundLine.visible = ok;
    if (!ok) return;
    const a = [], b = [], v = new THREE.Vector3();
    for (let i = 0; i < orbit.eci.length; i += 3) { toWorld(orbit.eci[i], orbit.eci[i + 1], orbit.eci[i + 2], v); a.push(v.x, v.y, v.z); }
    const q = new THREE.Vector3(), prev = new THREE.Vector3();
    for (let i = 0; i < orbit.ground.length; i += 2) {
      surfacePoint(orbit.ground[i], orbit.ground[i + 1], 1.0008, v);
      // Follow the surface between samples so fast ground tracks don't cut through the ground.
      if (i) for (let k = 1; k < 4; k++) { q.copy(prev).lerp(v, k / 4).setLength(1.0008); b.push(q.x, q.y, q.z); }
      b.push(v.x, v.y, v.z); prev.copy(v);
    }
    const set = (l, arr) => { l.geometry.dispose(); l.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); };
    set(this.orbitLine, a); set(this.groundLine, b);
    this.groundLine.computeLineDistances();
  }

  setHome(loc) {
    this.home.visible = Boolean(loc);
    if (loc) surfacePoint(loc.lat, loc.lon, 1.0001, this.home.position);
  }

  /** Start the zoom towards a satellite from the current view. False if it can't be seen from here. */
  enterCloseup(i, info) {
    const s = this.#worldState(i);
    if (!s || !this.project(i)) return false;
    this.fly = this.blend = null;
    this.nav.stop();
    this.closeup.prepare(info).catch(() => {});
    this.closeup.enter(info, { ...s, sun: this.sun.value, camera: this.camera });
    // Dots for other parts of the same craft (the station has five) would sit inside the model.
    const here = this.positionKm(i), p = new THREE.Vector3();
    this.siblings = [];
    for (let j = 0; j < this.n; j++) if (j !== i && this.positionKm(j, p) && p.distanceTo(here) < 3) this.siblings.push(j);
    return true;
  }

  /** The same zoom, run automatically. Flies round first if the satellite is out of sight. */
  travelTo(i, info) {
    if (this.enterCloseup(i, info)) this.closeup.travel('in');
    else { this.lookAtSatellite(i); if (this.fly) this.fly.then = () => { if (this.selected === i && this.enterCloseup(i, info)) this.closeup.travel('in'); }; }
  }

  leaveCloseup() {
    if (!this.closeup.active) return;
    this.blend = { q: this.camera.quaternion.clone(), start: performance.now(), ms: this.closeup.out > 0.97 ? 250 : 900 };
    this.closeup.leave();
    this.nav.stop();
    this.hidden.clear();
    this.dotGone = 0;
    this.#applySizes();
    this.lastDir = null;
  }

  #applySizes() {
    if (!this.sizes || this.sizes.length !== this.n) return;
    this.aSize.array.set(this.sizes);
    for (const i of this.hidden) this.aSize.array[i] = 0;
    this.aSize.needsUpdate = true;
  }

  // The dot shrinks away as the model becomes big enough to see.
  #handOver() {
    const ready = this.closeup.craft && performance.now() - this.closeup.arrived > 250, i = this.selected;
    const gone = ready ? THREE.MathUtils.smoothstep(this.closeup.pixels(this.canvas.clientHeight), 5, 26) : 0;
    if (gone === this.dotGone) return;
    this.dotGone = gone;
    this.hidden = new Set(gone > 0.3 ? this.siblings : []);
    if (gone === 1) this.hidden.add(i);
    this.#applySizes();
    this.aSize.array[i] *= 1 - gone;
  }

  #worldState(i) {
    const p = this.positionKm(i);
    if (!p) return null;
    const v = this.aVel.array;
    return { sat: toWorld(p.x, p.y, p.z), vel: toWorld(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]) };
  }

  select(i) {
    this.leaveCloseup();
    this.selected = i;
    this.setOrbit(null);
    this.footprint.visible = this.nadir.visible = false;
    this.lastDir = null;
  }

  lookAtPlace(lat, lon, distance, t = this.time) {
    const p = surfacePoint(lat, lon).applyAxisAngle(new THREE.Vector3(0, 1, 0), t ? gmstAt(t) : 0);
    this.flyTo(p, distance);
  }

  lookAtSatellite(i) {
    const p = this.positionKm(i);
    if (p) { const w = toWorld(p.x, p.y, p.z); this.flyTo(w, Math.max(3.2, Math.min(w.length() * 1.9, 24))); }
  }

  flyTo(direction, distance = this.camera.position.length()) {
    const to = direction.clone().normalize();
    // Stay clear of the poles, where "up" is undefined.
    if (Math.abs(to.y) > 0.985) { const s = Math.sign(to.y); to.y = 0; if (to.lengthSq() < 1e-6) to.x = 1; to.setLength(0.17); to.y = s * 0.985; to.normalize(); }
    this.fly = { from: this.camera.position.clone(), to, distance, start: performance.now(), ms: matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 900 };
  }

  #turnCamera(angle) { this.camera.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), angle); }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(t) {
    this.time = t;
    const s = sunDirection(t);
    this.sun.value.set(s.x, s.z, -s.y);
    const g = gmstAt(t);
    if (this.gmst !== null && (this.lockToEarth || this.nav.altitude < 0.35) && !this.follow && !this.closeup.active) this.#turnCamera(g - this.gmst);
    this.gmst = g;
    this.earth.rotation.y = g;
    this.dt.value = (t - this.epoch) / 1000;

    const p = this.positionKm(this.selected);
    if (p) {
      const w = toWorld(p.x, p.y, p.z);
      const dir = w.clone().normalize();
      if (this.follow && this.lastDir && !this.fly && !this.closeup.active) {
        // Keep the satellite at the same place on screen by turning with it.
        const a = new THREE.Spherical().setFromVector3(this.lastDir), b = new THREE.Spherical().setFromVector3(dir);
        const c = new THREE.Spherical().setFromVector3(this.camera.position);
        c.theta += b.theta - a.theta; c.phi += b.phi - a.phi; c.makeSafe();
        this.camera.position.setFromSpherical(c);
      }
      this.lastDir = dir;
      this.#drawFootprint(w, dir);
    } else { this.footprint.visible = this.nadir.visible = false; this.lastDir = null; }

    if (this.fly) {
      const f = this.fly, k = Math.min(1, (performance.now() - f.start) / f.ms), e = 1 - (1 - k) ** 3;
      const target = this.follow && this.lastDir ? this.lastDir : f.to;
      const a = new THREE.Spherical().setFromVector3(f.from), b = new THREE.Spherical().setFromVector3(target);
      let d = b.theta - a.theta; d = Math.atan2(Math.sin(d), Math.cos(d));
      this.camera.position.setFromSpherical(new THREE.Spherical(a.radius + (f.distance - a.radius) * e, Math.min(2.97, Math.max(0.17, a.phi + (b.phi - a.phi) * e)), a.theta + d * e));
      if (k === 1) { this.fly = null; f.then?.(); }
    }
    const now = performance.now(), ms = Math.min(100, now - (this.last ?? now)); this.last = now;
    if (this.closeup.active && !p) this.leaveCloseup();
    if (this.closeup.active) {
      const w = this.#worldState(this.selected);
      const stay = this.closeup.update(this.camera, w.sat, w.vel, this.sun.value, isSunlit(p, s), THREE.MathUtils.smoothstep(w.sat.clone().normalize().dot(this.sun.value), -0.25, 0.4));
      if (stay) this.#handOver(); else this.leaveCloseup();
    }
    if (!this.closeup.active) this.nav.update(ms);
    if (this.blend) {
      const k = Math.min(1, (now - this.blend.start) / this.blend.ms);
      this.camera.quaternion.slerpQuaternions(this.blend.q, this.camera.quaternion.clone(), k * k * (3 - 2 * k));
      if (k === 1) this.blend = null;
    }
    // Lines and dots step back as the model takes over.
    const out = this.closeup.active ? this.closeup.out : 1, altitude = this.nav.altitude;
    for (const l of [this.orbitLine, this.groundLine, this.footprint, this.nadir]) l.material.opacity = l.userData.opacity * THREE.MathUtils.smoothstep(out, 0.3, 0.7);
    if (this.sats) this.sats.material.uniforms.scale.value = this.renderer.getPixelRatio() * (0.6 + 0.4 * out);
    this.camera.near = Math.min(0.01, Math.max(0.00035, altitude * 0.4));
    if (this.closeup.active) this.camera.near = Math.min(this.camera.near, Math.max(5e-6, this.closeup.distance / 1.3e7)); // keep the dot in view
    this.camera.updateProjectionMatrix();
    this.earth.update(this.camera, Math.max(altitude, 1e-4), this.canvas.height);
    this.home.scale.setScalar(Math.max(0.00001, (altitude + 0.03 * Math.min(1, altitude * 4)) * 0.0045));
    this.stars.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
    this.closeup.render(this.camera);
  }

  #drawFootprint(w, dir) {
    // Circle on the ground inside which the satellite is above the horizon.
    const r = w.length();
    const c = Math.acos(Math.min(1, 1 / r));
    const side = new THREE.Vector3(0, 1, 0).cross(dir);
    if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
    side.normalize();
    const up = dir.clone().cross(side), pts = new Float32Array(97 * 3), v = new THREE.Vector3();
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      v.copy(dir).multiplyScalar(Math.cos(c)).addScaledVector(side, Math.sin(c) * Math.cos(a)).addScaledVector(up, Math.sin(c) * Math.sin(a)).multiplyScalar(1.0008);
      pts.set([v.x, v.y, v.z], i * 3);
    }
    const put = (l, arr) => {
      const at = l.geometry.getAttribute('position');
      if (at?.array.length === arr.length) { at.array.set(arr); at.needsUpdate = true; }
      else l.geometry.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      l.visible = true;
    };
    put(this.footprint, pts);
    put(this.nadir, new Float32Array([w.x, w.y, w.z, dir.x, dir.y, dir.z]));
  }

  /** Screen position (CSS pixels) of a satellite, or null if off screen or behind Earth. */
  project(i, out = {}) {
    const p = this.positionKm(i);
    if (!p) return null;
    const w = toWorld(p.x, p.y, p.z), cam = this.camera.position;
    const d = w.clone().sub(cam), len = d.length();
    d.divideScalar(len);
    const b = cam.dot(d), disc = b * b - (cam.lengthSq() - 1);
    if (disc > 0) { const hit = -b - Math.sqrt(disc); if (hit > 0 && hit < len - 1e-4) return null; }
    w.project(this.camera);
    if (w.z > 1 || Math.abs(w.x) > 1.05 || Math.abs(w.y) > 1.05) return null;
    out.x = ((w.x + 1) / 2) * this.canvas.clientWidth;
    out.y = ((1 - w.y) / 2) * this.canvas.clientHeight;
    return out;
  }

  /** True when the pointer is at the selected satellite, or it is being kept in the middle of the view. */
  aimingAtSelected(x, y) {
    const s = this.project(this.selected);
    if (!s) return false;
    const middle = Math.hypot(s.x - this.canvas.clientWidth / 2, s.y - this.canvas.clientHeight / 2) < 70;
    return Math.hypot(s.x - x, s.y - y) < (middle ? 200 : 90);
  }

  pickSatellite(x, y, radius = 11) {
    let best = -1, bestD = radius * radius;
    const s = {};
    for (let i = 0; i < this.n; i++) {
      if (!this.aSize.array[i]) continue;
      if (!this.project(i, s)) continue;
      const d = (s.x - x) ** 2 + (s.y - y) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  pickGround(x, y) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((x / this.canvas.clientWidth) * 2 - 1, 1 - (y / this.canvas.clientHeight) * 2), this.camera);
    const hit = ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), surfaceRadius(this.camera.position.clone().normalize())), new THREE.Vector3());
    if (!hit) return null;
    hit.applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.gmst);
    const lat = Math.atan(Math.tan(Math.asin(hit.y / hit.length())) / FLATTEN ** 2) / DEG;
    return { lat, lon: Math.atan2(-hit.z, hit.x) / DEG };
  }
}
