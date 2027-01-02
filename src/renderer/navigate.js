// Moving around the globe: drag the ground, and zoom towards whatever is under the pointer.
import * as THREE from 'three';
import { surfaceRadius } from './earth.js';

const MIN_ALT = 7 / 6378, MAX_ALT = 60; // 7 km, in world units
const ORIGIN = new THREE.Vector3();
const clampPhi = (p) => Math.min(3.12, Math.max(0.02, p));

export class Navigator {
  constructor(camera, canvas) {
    Object.assign(this, { camera, canvas, enabled: true, goal: null, spin: { t: 0, p: 0 }, held: false, ray: new THREE.Raycaster(), ball: new THREE.Sphere(ORIGIN, 1) });
  }

  get altitude() { const p = this.camera.position; return p.length() - surfaceRadius(p.clone().normalize()); }

  #radiansPerPixel() { return Math.min(0.0052, (this.altitude * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) / this.canvas.clientHeight); }

  #turn(dTheta, dPhi) {
    const s = new THREE.Spherical().setFromVector3(this.camera.position);
    s.theta += dTheta; s.phi = clampPhi(s.phi + dPhi);
    this.camera.position.setFromSpherical(s);
  }

  drag(dx, dy) {
    const k = this.#radiansPerPixel(), sin = Math.max(0.15, Math.sin(new THREE.Spherical().setFromVector3(this.camera.position).phi));
    this.#turn((-dx * k) / sin, -dy * k);
    this.goal = null;
    this.spin = { t: ((-dx * k) / sin) * 0.6 + this.spin.t * 0.4, p: -dy * k * 0.6 + this.spin.p * 0.4 };
    this.moved = performance.now();
  }

  release() { this.held = false; if (performance.now() - (this.moved ?? 0) > 60) this.spin = { t: 0, p: 0 }; }

  zoom(delta, x, y) {
    const from = this.goal?.altitude ?? this.altitude;
    const altitude = Math.min(MAX_ALT, Math.max(MIN_ALT, from * Math.exp(Math.min(240, Math.max(-240, delta)) * 0.0021)));
    this.goal = { altitude, x, y };
    this.spin = { t: 0, p: 0 };
  }

  stop() { this.goal = null; this.spin = { t: 0, p: 0 }; }

  #ground(x, y) {
    this.camera.updateMatrixWorld();
    this.ray.setFromCamera(new THREE.Vector2((x / this.canvas.clientWidth) * 2 - 1, 1 - (y / this.canvas.clientHeight) * 2), this.camera);
    this.ball.radius = surfaceRadius(this.camera.position.clone().normalize()); // Earth is slightly flattened
    const hit = this.ray.ray.intersectSphere(this.ball, new THREE.Vector3());
    return hit && new THREE.Spherical().setFromVector3(hit);
  }

  update(ms) {
    const c = this.camera;
    if (!this.held && Math.abs(this.spin.t) + Math.abs(this.spin.p) > 1e-9) {
      this.#turn(this.spin.t * (ms / 16.7), this.spin.p * (ms / 16.7));
      const k = Math.exp(-ms / 130); this.spin.t *= k; this.spin.p *= k;
    }
    c.lookAt(ORIGIN);
    if (this.goal) {
      const now = this.altitude, g = this.goal, f = 1 - Math.exp(-ms / 90);
      const next = now * (g.altitude / now) ** f, before = this.#ground(g.x, g.y);
      c.position.setLength(c.position.length() + next - now);
      // Keep the same place under the pointer, like an online map.
      if (before) { const after = this.#ground(g.x, g.y); if (after) { let d = before.theta - after.theta; d = Math.atan2(Math.sin(d), Math.cos(d)); if (Math.abs(d) < 0.5) this.#turn(d, before.phi - after.phi); } }
      if (Math.abs(Math.log(next / g.altitude)) < 0.002) this.goal = null;
      c.lookAt(ORIGIN);
    }
  }
}
