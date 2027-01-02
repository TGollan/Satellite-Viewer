// The close-up view: the camera rides along with one satellite, drawn to scale above the real Earth behind it.
// The model is rendered in its own pass, in metres around the satellite, so precision never depends on orbit size.
import * as THREE from 'three';
import { EARTH_RADIUS_KM } from '../shared/orbits.js';
import { makeCraft, disposeCraft } from './craft.js';

const UNIT_M = EARTH_RADIUS_KM * 1000; // metres in one world unit
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], '-x': [-1, 0, 0], '-y': [0, -1, 0], '-z': [0, 0, -1] };
const axis = (n) => new THREE.Vector3(...AXES[n]);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (k) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);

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
    this.request = 0;
    this.frame = new THREE.Matrix4();
    this.q = new THREE.Quaternion();
  }

  // What shiny surfaces reflect: bright Earth below, black sky above.
  #surroundings() {
    const s = new THREE.Scene();
    const g = new THREE.SphereGeometry(10, 32, 24), c = [], p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i) / 10, b = THREE.MathUtils.smoothstep(-y, 0.1, 0.5); c.push(0.03 + 0.55 * b, 0.035 + 0.7 * b, 0.05 + 0.95 * b); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    s.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    const gen = new THREE.PMREMGenerator(this.renderer), t = gen.fromScene(s, 0.02).texture;
    gen.dispose();
    return t;
  }

  /** from: camera position relative to the satellite (world units), or null to start from a default distance. */
  async enter(info, { sat, vel, from, sun }) {
    const turn = ++this.request;
    this.#clear();
    this.info = info;
    this.active = true;
    this.#setFrame(sat, vel);
    const o = from ? from.clone().applyMatrix4(this.frame.clone().transpose()) : new THREE.Vector3(-0.3, 0.3, 0.3);
    const d = o.length();
    this.start = { az: Math.atan2(o.x, o.z), el: Math.asin(clamp(o.y / d, -1, 1)), dist: d * UNIT_M };
    this.view = { ...this.start };
    // Arrive on the sunlit side, a little round from face-on so the shape has some shading.
    const light = sun.clone().applyMatrix4(this.frame.clone().transpose());
    const az = Math.atan2(light.x, light.z) + 0.65, turnBy = az - this.start.az;
    this.goal = { az: this.start.az + Math.atan2(Math.sin(turnBy), Math.cos(turnBy)), el: 0.33, dist: info.size * 1.85 };
    this.began = performance.now();
    this.ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 1800;
    const craft = await makeCraft(info);
    if (turn !== this.request) { disposeCraft(craft); return false; }
    this.craft = craft;
    this.scene.add(craft);
    return true;
  }

  leave() { this.request++; this.active = false; this.#clear(); }

  #clear() { if (this.craft) { this.scene.remove(this.craft); disposeCraft(this.craft); this.craft = null; } }

  // Local axes: y away from Earth, x roughly along the direction of travel.
  #setFrame(sat, vel) {
    const up = sat.clone().normalize();
    const fwd = vel.clone().addScaledVector(up, -vel.dot(up)).normalize();
    this.frame.makeBasis(fwd, up, fwd.clone().cross(up));
  }

  drag(dx, dy) {
    if (this.#flying()) return;
    this.goal.az -= dx * 0.006;
    this.goal.el = clamp(this.goal.el + dy * 0.006, -1.5, 1.5);
  }

  /** Returns false when zoomed out far enough to leave. */
  zoom(delta) {
    if (this.#flying()) return true;
    this.goal.dist = Math.max(this.info.size * 0.55, this.goal.dist * Math.exp(clamp(delta, -240, 240) * 0.002));
    return this.goal.dist < this.info.size * 60;
  }

  #flying() { return performance.now() - this.began < this.ms; }

  /** Moves the world camera beside the satellite. */
  update(worldCamera, sat, vel, sun, lit, daylight) {
    this.#setFrame(sat, vel);
    const k = Math.min(1, (performance.now() - this.began) / this.ms), v = this.view, g = this.goal, s = this.start;
    if (k < 1) {
      const e = ease(k);
      v.az = s.az + (g.az - s.az) * e; v.el = s.el + (g.el - s.el) * e; v.dist = s.dist * (g.dist / s.dist) ** e;
    } else {
      const now = performance.now(), f = 1 - Math.exp(-(now - (this.last ?? now)) / 70);
      v.az += (g.az - v.az) * f; v.el += (g.el - v.el) * f; v.dist *= (g.dist / v.dist) ** f;
    }
    this.last = performance.now();
    const off = new THREE.Vector3(Math.sin(v.az) * Math.cos(v.el), Math.sin(v.el), Math.cos(v.az) * Math.cos(v.el)).applyMatrix4(this.frame);
    const up = new THREE.Vector3().setFromMatrixColumn(this.frame, 1);
    worldCamera.position.copy(sat).addScaledVector(off, v.dist / UNIT_M);
    if (worldCamera.position.length() < 1.008) worldCamera.position.setLength(1.008);
    const look = new THREE.Matrix4().lookAt(off, new THREE.Vector3(), up);
    worldCamera.quaternion.setFromRotationMatrix(look);

    this.camera.position.copy(off).multiplyScalar(v.dist);
    this.sunLight.position.copy(sun).multiplyScalar(1000);
    this.sunLight.visible = lit;
    // Enough light is kept in Earth's shadow to make out the shape.
    this.fill.intensity = lit ? 0.35 : 1.5;
    this.fill.position.copy(up);
    this.fill.groundColor.setRGB(0.55, 0.7, 1);
    this.scene.environmentIntensity = 0.3 + 0.9 * daylight;
    this.scene.environmentRotation.setFromRotationMatrix(this.frame);
    if (this.craft) this.#aim(sun);
  }

  #aim(sun) {
    const i = this.info;
    if (i.point === 'stars') { this.craft.quaternion.setFromEuler(new THREE.Euler(0.5, 0.6, 0.35)); return; }
    if (i.point === 'sun') { this.craft.quaternion.setFromUnitVectors(axis(i.up), sun); return; }
    // Rotation taking the model's (forward, up) axes onto the local frame.
    const up = axis(i.down).negate(), fwd = axis(i.fwd);
    const model = new THREE.Matrix4().makeBasis(fwd, up, fwd.clone().cross(up));
    this.craft.quaternion.setFromRotationMatrix(this.frame.clone().multiply(model.transpose()));
  }

  get showing() { return Boolean(this.active && this.craft); }

  render(worldCamera) {
    if (!this.showing) return;
    const c = this.camera;
    c.fov = worldCamera.fov; c.aspect = worldCamera.aspect;
    c.quaternion.copy(worldCamera.quaternion);
    c.near = Math.max(0.02, this.view.dist - this.info.size); c.far = this.view.dist + this.info.size * 2;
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
