// One continuous zoom from the globe to a satellite's 3D model.
//
// Everything is at true scale the whole way: the model is exactly as big as the real craft would look from the camera.
// From far off that is less than a pixel, so the dot marks the spot until the craft is near enough to make out.
// `range` is the zoom position. Near the craft it is the log of the distance in model lengths, so each turn of the wheel
// makes the model bigger by the same ratio. Further out, where there is nothing to see of it yet, the same turn covers more ground.
//
// The model has its own render pass, in metres around the satellite, so precision never depends on orbit size.
import * as THREE from 'three';
import { EARTH_RADIUS_KM } from '../shared/orbits.js';
import { makeCraft, disposeCraft } from './craft.js';

const UNIT_M = EARTH_RADIUS_KM * 1000; // metres in one world unit
const SPECK = 300, NEAR = 1.85, CLOSEST = 0.55; // in model lengths: a few pixels wide, filling the view, and as close as it goes
const APPROACH = 3.9; // zoom travel from the globe view to where the craft is a speck
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], '-x': [-1, 0, 0], '-y': [0, -1, 0], '-z': [0, 0, -1] };
const axis = (n) => new THREE.Vector3(...AXES[n]);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (t) => t * t * (3 - 2 * t);
const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0);

export class Closeup {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    this.sunLight = new THREE.DirectionalLight(0xfff4e6, 3.4);
    this.fill = new THREE.HemisphereLight(0xffffff, 0xffffff, 0.3);
    this.scene.add(this.sunLight, this.fill);
    this.scene.environment = this.#surroundings();
    this.active = false;
    this.frame = new THREE.Matrix4();
    this.key = null;
  }

  // What shiny surfaces reflect: bright Earth below, black sky above.
  #surroundings() {
    const s = new THREE.Scene();
    const g = new THREE.SphereGeometry(10, 32, 24), c = [], p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const b = THREE.MathUtils.smoothstep(-p.getY(i) / 10, 0.1, 0.5); c.push(0.03 + 0.55 * b, 0.035 + 0.7 * b, 0.05 + 0.95 * b); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    s.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    const gen = new THREE.PMREMGenerator(this.renderer), t = gen.fromScene(s, 0.02).texture;
    gen.dispose();
    return t;
  }

  /** Gets a model ready ahead of time, so zooming never has to wait for it. */
  async prepare(info) {
    const key = info?.key ?? null;
    if (key === this.key) return this.loading;
    this.key = key;
    if (this.craft) { this.scene.remove(this.craft); disposeCraft(this.craft); this.craft = null; }
    if (!info) return;
    this.loading = makeCraft(info).then((craft) => {
      if (key !== this.key) { disposeCraft(craft); return; }
      this.craft = craft; this.arrived = performance.now();
      craft.userData.scale = craft.scale.x;
      this.scene.add(craft);
      this.renderer.compile(this.scene, this.camera);
    });
    this.loading.catch(() => { if (key === this.key) this.key = null; });
    return this.loading;
  }

  // Local axes: y away from Earth, x roughly along the direction of travel.
  #setFrame(sat, vel) {
    const up = sat.clone().normalize(), fwd = vel.clone().addScaledVector(up, -vel.dot(up)).normalize();
    this.frame.makeBasis(fwd, up, fwd.clone().cross(up));
    this.frameQ = new THREE.Quaternion().setFromRotationMatrix(this.frame);
  }

  enter(info, { sat, vel, sun, camera }) {
    this.info = info;
    this.active = true;
    this.#setFrame(sat, vel);
    const local = this.frameQ.clone().invert(), off = camera.position.clone().sub(sat), dir = off.clone().normalize().applyQuaternion(local);
    const far = Math.log((off.length() * UNIT_M) / info.size);
    this.speck = Math.min(Math.log(SPECK), far - 1);
    this.far = this.speck + APPROACH;
    this.stretch = (far - this.speck) / APPROACH;
    // Start: looking at the satellite from where the globe camera is, plus the turn that recovers its exact view.
    const camUp = Y.clone().applyQuaternion(camera.quaternion).applyQuaternion(local);
    const start = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(dir, new THREE.Vector3(), camUp));
    this.offAxis = start.clone().invert().multiply(local.clone().multiply(camera.quaternion));
    // Arrival: a little above it, on the sunlit side, by whichever way round is the smaller turn.
    const light = sun.clone().applyQuaternion(local), az = Math.atan2(light.x, light.z), el = 0.33;
    const ends = [0.65, -0.65].map((a) => {
      const d = new THREE.Vector3(Math.sin(az + a) * Math.cos(el), Math.sin(el), Math.cos(az + a) * Math.cos(el));
      return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(d, new THREE.Vector3(), Y));
    });
    this.start = start;
    this.end = ends[0].angleTo(start) < ends[1].angleTo(start) ? ends[0] : ends[1];
    this.yaw = this.pitch = 0; this.goalYaw = this.goalPitch = 0;
    this.range = this.goal = this.far;
    this.glide = null;
    this.last = performance.now();
  }

  leave() { this.active = false; }

  /** Progress out from the satellite: 0 beside it, 1 back at the globe view. */
  get out() { return clamp((this.range - Math.log(NEAR)) / (this.far - Math.log(NEAR)), 0, 1); }

  /** True distance to the craft, in metres. */
  get distance() { return this.info.size * Math.exp(Math.min(this.range, this.speck) + Math.max(0, this.range - this.speck) * this.stretch); }

  /** How many screen pixels long the craft is. */
  pixels(height) { return ((this.info.size / this.distance) * height) / (2 * Math.tan((this.camera.fov * Math.PI) / 360)); }

  drag(dx, dy) { this.goalYaw -= dx * 0.006; this.goalPitch -= dy * 0.006; }

  zoom(delta) {
    this.glide = null;
    this.goal = clamp(this.goal + clamp(delta, -240, 240) * 0.0036, Math.log(CLOSEST), this.far + 0.2);
  }

  /** Runs the whole zoom by itself, for the buttons. */
  travel(where) {
    const to = where === 'in' ? Math.log(NEAR) : this.far + 0.02;
    this.glide = { from: this.range, to, start: performance.now(), ms: matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 500 + 480 * Math.abs(to - this.range) };
  }

  /** Places the world camera. Returns false once it has zoomed all the way out to the globe view. */
  update(world, sat, vel, sun, lit, daylight) {
    this.#setFrame(sat, vel);
    const now = performance.now(), ms = Math.min(100, now - this.last); this.last = now;
    if (this.glide) {
      const k = clamp((now - this.glide.start) / this.glide.ms, 0, 1);
      this.range = this.goal = this.glide.from + (this.glide.to - this.glide.from) * smooth(k);
      if (k === 1) this.glide = null;
    } else this.range += (this.goal - this.range) * (1 - Math.exp(-ms / 110));
    const u = this.out, turn = smooth(u), hold = 1 - turn;
    if (this.range >= this.far + 0.01 && this.goal >= this.far) return false;

    const base = this.end.clone().slerp(this.start, turn);
    const el = Math.asin(clamp(new THREE.Vector3(0, 0, 1).applyQuaternion(base).y, -1, 1));
    this.goalPitch = clamp(this.goalPitch, el - 1.5, el + 1.5);
    const f = 1 - Math.exp(-ms / 70);
    this.yaw += (this.goalYaw - this.yaw) * f; this.pitch += (this.goalPitch - this.pitch) * f;
    const q = new THREE.Quaternion().setFromAxisAngle(Y, this.yaw * hold).multiply(base).multiply(new THREE.Quaternion().setFromAxisAngle(X, this.pitch * hold));
    q.premultiply(this.frameQ);
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(q);

    const metres = this.distance;
    world.position.copy(sat).addScaledVector(back, metres / UNIT_M);
    if (world.position.length() < 1.002) world.position.setLength(1.002);
    world.quaternion.copy(q).multiply(new THREE.Quaternion().slerp(this.offAxis, turn));

    this.camera.position.copy(back).multiplyScalar(metres);
    this.sunLight.position.copy(sun).multiplyScalar(1000);
    this.sunLight.visible = lit;
    const up = Y.clone().applyQuaternion(this.frameQ);
    // Enough light is kept in Earth's shadow to make out the shape.
    this.fill.intensity = lit ? 0.35 : 1.5;
    this.fill.position.copy(up);
    this.fill.groundColor.setRGB(0.55, 0.7, 1);
    this.scene.environmentIntensity = 0.3 + 0.9 * daylight;
    this.scene.environmentRotation.setFromQuaternion(this.frameQ);
    if (this.craft) this.#aim(sun);
    return true;
  }

  #aim(sun) {
    const i = this.info, c = this.craft;
    c.scale.setScalar(c.userData.scale * smooth(clamp((performance.now() - this.arrived) / 300, 0.01, 1)));
    if (i.point === 'stars') { c.quaternion.setFromEuler(new THREE.Euler(0.5, 0.6, 0.35)); return; }
    if (i.point === 'sun') { c.quaternion.setFromUnitVectors(axis(i.up), sun); return; }
    // Rotation taking the model's (forward, up) axes onto the local frame.
    const up = axis(i.down).negate(), fwd = axis(i.fwd);
    const model = new THREE.Matrix4().makeBasis(fwd, up, fwd.clone().cross(up));
    c.quaternion.setFromRotationMatrix(this.frame.clone().multiply(model.transpose()));
  }

  get showing() { return Boolean(this.active && this.craft); }

  render(worldCamera) {
    if (!this.showing || this.pixels(this.renderer.domElement.clientHeight) < 1.5) return;
    const c = this.camera, d = c.position.length(), size = this.info.size;
    c.fov = worldCamera.fov; c.aspect = worldCamera.aspect;
    c.quaternion.copy(worldCamera.quaternion);
    c.near = Math.max(0.02, d - size); c.far = d + size * 2;
    c.updateProjectionMatrix();
    const r = this.renderer;
    r.autoClear = false;
    r.clearDepth();
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.render(this.scene, c);
    r.toneMapping = THREE.NoToneMapping;
    r.autoClear = true;
  }
}
