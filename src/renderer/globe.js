// The 3D scene: Earth, sky, satellites and orbit lines.
// World axes: x = inertial x, y = inertial z (north), z = -inertial y. One unit = one Earth radius.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EARTH_RADIUS_KM as R, sunDirection, gmstAt, isSunlit } from '../shared/orbits.js';
import { Closeup } from './closeup.js';

const FLATTEN = 6356.752 / 6378.137;
const MU = 398600.4418;
const DEG = Math.PI / 180;

export const toWorld = (x, y, z, out = new THREE.Vector3()) => out.set(x / R, z / R, -y / R);

/** Earth-fixed point at a latitude/longitude, in the Earth mesh's own axes. */
export function surfacePoint(lat, lon, lift = 1, out = new THREE.Vector3()) {
  const la = lat * DEG, lo = lon * DEG;
  const e2 = 1 - FLATTEN * FLATTEN, N = 1 / Math.sqrt(1 - e2 * Math.sin(la) ** 2);
  return out.set(N * Math.cos(la) * Math.cos(lo), N * (1 - e2) * Math.sin(la), -N * Math.cos(la) * Math.sin(lo)).multiplyScalar(lift);
}

const earthVertex = /* glsl */`
  varying vec2 vUv; varying vec3 vN; varying vec3 vP; varying vec3 vEast;
  void main() {
    vUv = uv;
    vN = normalize(mat3(modelMatrix) * normalize(normal / vec3(1.0, ${FLATTEN.toFixed(6)}, 1.0)));
    vEast = mat3(modelMatrix) * vec3(normal.z, 0.0, -normal.x);
    vec4 w = modelMatrix * vec4(position, 1.0);
    vP = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;
const earthFragment = /* glsl */`
  uniform sampler2D dayMap, nightMap, surfaceMap;
  uniform vec3 sun; uniform float clouds;
  varying vec2 vUv; varying vec3 vN; varying vec3 vP; varying vec3 vEast;
  void main() {
    vec3 N = normalize(vN);
    vec3 V = normalize(cameraPosition - vP);
    vec3 surf = texture2D(surfaceMap, vUv).rgb; // height, roughness, cloud cover
    vec2 px = vec2(1.0 / 4096.0, 1.0 / 2048.0);
    float hx = texture2D(surfaceMap, vUv + vec2(px.x, 0.0)).r - texture2D(surfaceMap, vUv - vec2(px.x, 0.0)).r;
    float hy = texture2D(surfaceMap, vUv + vec2(0.0, px.y)).r - texture2D(surfaceMap, vUv - vec2(0.0, px.y)).r;
    vec3 E = length(vEast) > 1e-4 ? normalize(vEast) : vec3(1.0, 0.0, 0.0);
    vec3 north = cross(N, E);
    vec3 B = normalize(N - 1.6 * (hx * E + hy * north));
    float cloud = smoothstep(0.18, 0.95, surf.b) * clouds;
    float sunUp = dot(N, sun);
    float lit = max(dot(mix(B, N, cloud), sun), 0.0);
    float dayMix = smoothstep(-0.12, 0.16, sunUp);

    vec3 ground = texture2D(dayMap, vUv).rgb;
    vec3 day = mix(ground, vec3(0.92), cloud) * (lit * 1.55 + 0.035);
    // Warm light where the Sun is low.
    day *= mix(vec3(1.0, 0.62, 0.42), vec3(1.0), smoothstep(0.0, 0.32, sunUp));
    float water = (1.0 - smoothstep(0.35, 0.75, surf.g)) * (1.0 - cloud);
    vec3 H = normalize(V + sun);
    day += water * vec3(1.0, 0.9, 0.75) * pow(max(dot(N, H), 0.0), 130.0) * 0.38 * step(0.0, sunUp);

    vec3 lights = texture2D(nightMap, vUv).rgb;
    vec3 night = lights * vec3(1.0, 0.82, 0.58) * 1.7 * (1.0 - 0.75 * cloud) + ground * 0.006 + cloud * vec3(0.006, 0.008, 0.012);

    vec3 col = mix(night, day, dayMix);
    float rim = pow(1.0 - max(dot(N, V), 0.0), 3.2);
    vec3 air = mix(vec3(0.75, 0.34, 0.16), vec3(0.28, 0.55, 1.0), smoothstep(-0.05, 0.3, sunUp));
    col = mix(col, air, rim * 0.75 * smoothstep(-0.22, 0.28, sunUp));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }`;
const airFragment = /* glsl */`
  uniform vec3 sun; varying vec3 vN; varying vec3 vP;
  void main() {
    vec3 N = normalize(vN), V = normalize(cameraPosition - vP);
    float edge = clamp(-dot(N, V), 0.0, 1.0);
    float sunUp = dot(N, sun);
    vec3 c = mix(vec3(0.85, 0.36, 0.16), vec3(0.3, 0.58, 1.0), smoothstep(-0.08, 0.28, sunUp));
    float a = pow(smoothstep(0.0, 0.36, edge), 2.6) * smoothstep(-0.28, 0.22, sunUp);
    gl_FragColor = vec4(c, a * 0.85);
    #include <colorspace_fragment>
  }`;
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
    this.controls = new OrbitControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.09, enablePan: false, minDistance: 1.12, maxDistance: 60 });

    this.sun = { value: new THREE.Vector3(1, 0, 0) };
    this.cloudAmount = { value: 1 };
    this.dt = { value: 0 };
    this.epoch = 0;
    this.n = 0;
    this.gmst = null;
    this.lockToEarth = false;
    this.follow = false;
    this.selected = -1;
    this.closeup = new Closeup(this.renderer);
    this.hidden = new Set(); // dots replaced by the close-up model
    this.#buildEarth();
    this.#buildSky();
    this.#buildMarkers();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
  }

  #buildEarth() {
    const loader = new THREE.TextureLoader();
    const tex = (name, srgb) => {
      const t = loader.load(`assets/${name}`);
      t.anisotropy = 8;
      t.wrapS = THREE.RepeatWrapping;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    this.earth = new THREE.Group(); // spins with sidereal time
    const geo = new THREE.SphereGeometry(1, 192, 128);
    const ball = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      vertexShader: earthVertex, fragmentShader: earthFragment,
      uniforms: {
        dayMap: { value: tex('earth_day_4096.jpg', true) },
        nightMap: { value: tex('earth_night_4096.jpg', true) },
        surfaceMap: { value: tex('earth_bump_roughness_clouds_4096.jpg', false) },
        sun: this.sun, clouds: this.cloudAmount,
      },
    }));
    ball.scale.y = FLATTEN;
    const air = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      vertexShader: earthVertex, fragmentShader: airFragment, uniforms: { sun: this.sun },
      side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    air.scale.set(1.045, 1.045 * FLATTEN, 1.045);
    this.earth.add(ball, air);
    this.scene.add(this.earth);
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
      l.visible = false; l.frustumCulled = false;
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
    this.home = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff5d4a }));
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
      surfacePoint(orbit.ground[i], orbit.ground[i + 1], 1.004, v);
      // Follow the surface between samples so fast ground tracks don't cut through the ground.
      if (i) for (let k = 1; k < 4; k++) { q.copy(prev).lerp(v, k / 4).setLength(1.004); b.push(q.x, q.y, q.z); }
      b.push(v.x, v.y, v.z); prev.copy(v);
    }
    const set = (l, arr) => { l.geometry.dispose(); l.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); };
    set(this.orbitLine, a); set(this.groundLine, b);
    this.groundLine.computeLineDistances();
  }

  setHome(loc) {
    this.home.visible = Boolean(loc);
    if (loc) surfacePoint(loc.lat, loc.lon, 1.002, this.home.position);
  }

  /** Ride along with a satellite. Resolves false if it was left before the model arrived. */
  async enterCloseup(i, info) {
    const s = this.#worldState(i);
    if (!s) return false;
    const seen = this.project(i);
    this.fly = null;
    this.#blendFrom();
    this.controls.enabled = false;
    // Dots for other parts of the same craft (the station has five) would sit inside the model.
    const here = this.positionKm(i), p = new THREE.Vector3();
    this.hidden = new Set([i]);
    for (let j = 0; j < this.n; j++) if (this.positionKm(j, p) && p.distanceTo(here) < 3) this.hidden.add(j);
    const ready = await this.closeup.enter(info, { ...s, sun: this.sun.value, from: seen ? this.camera.position.clone().sub(s.sat) : null });
    if (ready) this.#applySizes();
    return ready;
  }

  leaveCloseup() {
    if (!this.closeup.active) return;
    this.#blendFrom();
    this.closeup.leave();
    this.controls.enabled = true;
    this.hidden.clear();
    this.#applySizes();
    this.lastDir = null;
  }

  #applySizes() {
    if (!this.sizes || this.sizes.length !== this.n) return;
    this.aSize.array.set(this.sizes);
    for (const i of this.hidden) this.aSize.array[i] = 0;
    this.aSize.needsUpdate = true;
  }

  // Turn smoothly from the current direction of view to whatever the next camera mode wants.
  #blendFrom() { this.blend = { q: this.camera.quaternion.clone(), start: performance.now(), ms: 900 }; }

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
    if (this.gmst !== null && this.lockToEarth && !this.follow && !this.closeup.active) this.#turnCamera(g - this.gmst);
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
      if (k === 1) this.fly = null;
    }
    const close = this.closeup.active && p;
    if (this.closeup.active && !p) this.leaveCloseup();
    if (this.sats) this.sats.material.uniforms.scale.value = this.renderer.getPixelRatio() * (close ? 0.6 : 1);
    if (close) {
      const w = this.#worldState(this.selected);
      this.closeup.update(this.camera, w.sat, w.vel, this.sun.value, isSunlit(p, s), THREE.MathUtils.smoothstep(w.sat.clone().normalize().dot(this.sun.value), -0.25, 0.4));
    }
    this.controls.rotateSpeed = Math.min(1, 0.12 + (this.camera.position.length() - 1) * 0.28);
    if (!close) this.controls.update();
    if (this.blend) {
      const k = Math.min(1, (performance.now() - this.blend.start) / this.blend.ms);
      this.camera.quaternion.slerpQuaternions(this.blend.q, this.camera.quaternion.clone(), k * k * (3 - 2 * k));
      if (k === 1) this.blend = null;
    }
    this.home.scale.setScalar(Math.max(0.0012, (this.camera.position.length() - 0.95) * 0.0042));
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
      v.copy(dir).multiplyScalar(Math.cos(c)).addScaledVector(side, Math.sin(c) * Math.cos(a)).addScaledVector(up, Math.sin(c) * Math.sin(a)).multiplyScalar(1.003);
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

  /** True when the camera is close to the selected satellite and it is near the pointer or mid-screen. */
  nearSelected(x, y) {
    const s = this.project(this.selected), w = this.#worldState(this.selected);
    if (!s || this.camera.position.distanceTo(w.sat) > Math.max(1.3, w.sat.length() * 0.45)) return false;
    return Math.min(Math.hypot(s.x - x, s.y - y), Math.hypot(s.x - this.canvas.clientWidth / 2, s.y - this.canvas.clientHeight / 2)) < 130;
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
    const hit = ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1), new THREE.Vector3());
    if (!hit) return null;
    hit.applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.gmst);
    const lat = Math.atan(Math.tan(Math.asin(hit.y)) / FLATTEN ** 2) / DEG;
    return { lat, lon: Math.atan2(-hit.z, hit.x) / DEG };
  }
}
