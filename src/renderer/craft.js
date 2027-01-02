// Loads or builds the 3D model of one satellite, centred on the origin and sized in metres.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

const metal = (color, roughness = 0.5, metalness = 0.3) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const box = (x, y, z, mat, px = 0, py = 0, pz = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(x, y, z), mat); m.position.set(px, py, pz); return m; };
const tube = (r, len, mat, axis = 'x', r2 = r) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r2, len, 32), mat);
  if (axis === 'x') m.rotation.z = -Math.PI / 2;
  if (axis === 'z') m.rotation.x = Math.PI / 2;
  return m;
};
const at = (m, x, y, z) => { m.position.set(x, y, z); return m; };

/** Solar panel w (x) by l (z), with a grid of cells on its face. */
function panel(w, l, cols, rows, bothSides = false) {
  const c = document.createElement('canvas'); c.width = cols * 32; c.height = rows * 32;
  const g = c.getContext('2d');
  g.fillStyle = '#9aa3b0'; g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) { g.fillStyle = (i + j) % 2 ? '#16244f' : '#1a2a5a'; g.fillRect(i * 32 + 1, j * 32 + 1, 30, 30); }
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const face = new THREE.MeshStandardMaterial({ map, roughness: 0.32, metalness: 0.35 }), edge = metal('#c9ced6');
  return new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, l), [edge, edge, face, bothSides ? face : metal('#b9b5aa', 0.8, 0), edge, edge]);
}

const BUILD = {
  starlink1() {
    const g = new THREE.Group();
    g.add(box(2.8, 0.2, 1.4, metal('#c7ccd3')), box(2.6, 0.04, 1.25, metal('#eef0f2', 0.7, 0), 0, -0.12, 0));
    for (const x of [-0.9, -0.3, 0.3, 0.9]) g.add(box(0.5, 0.05, 1.1, metal('#f5f6f7', 0.8, 0), x, -0.15, 0));
    for (const z of [-0.45, 0.45]) g.add(at(tube(0.22, 0.2, metal('#8c929b'), 'y', 0.14), -1.2, 0.2, z));
    const p = panel(2.8, 8.1, 6, 18, true); p.rotation.x = Math.PI / 2; p.position.set(0, 4.2, 0.7);
    g.add(p, box(0.5, 0.4, 0.15, metal('#8c929b'), 0, 0.2, 0.7));
    return g;
  },
  starlink2() {
    const g = new THREE.Group();
    g.add(box(4.1, 0.25, 2.7, metal('#c2c7cf')), box(3.9, 0.05, 2.5, metal('#eef0f2', 0.7, 0), 0, -0.15, 0));
    for (const x of [-1.35, -0.45, 0.45, 1.35]) g.add(box(0.78, 0.05, 2.2, metal('#f7f8f9', 0.8, 0), x, -0.19, 0));
    for (const s of [-1, 1]) {
      const p = panel(4.1, 12.8, 8, 26); p.position.set(0, 0.1, s * 8.3);
      g.add(p, at(tube(0.08, 1.2, metal('#8c929b'), 'z'), 0, 0.1, s * 1.7), at(tube(0.28, 0.25, metal('#8c929b'), 'y', 0.18), s * 1.5, 0.25, 0.7));
    }
    return g;
  },
  oneweb() {
    const g = new THREE.Group(), foil = metal('#cfd2d6', 0.35, 0.6);
    g.add(box(1, 1.3, 1, foil), box(1.04, 0.3, 1.04, metal('#2b2f36'), 0, 0.3, 0));
    for (let i = 0; i < 8; i++) g.add(box(0.1, 0.06, 1.3, metal('#f0f1f3', 0.8, 0), -0.49 + i * 0.14, -0.7, 0));
    for (const s of [-1, 1]) {
      const p = panel(0.95, 1.5, 5, 8); p.position.set(0, 0.2, s * 1.55);
      g.add(p, at(tube(0.03, 0.4, foil, 'z'), 0, 0.2, s * 0.65), at(tube(0.2, 0.2, metal('#e7e9ec', 0.6, 0.1), 'y', 0.05), s * 0.3, -0.85, 0));
    }
    return g;
  },
  gps() {
    const g = new THREE.Group(), foil = metal('#d8b25e', 0.35, 0.65);
    g.add(box(1.9, 2.2, 1.9, foil), box(2.0, 0.12, 2.0, metal('#e9ebee', 0.7, 0), 0, -1.15, 0));
    for (const r of [0.28, 0.72]) for (let i = 0, n = r < 0.5 ? 4 : 8; i < n; i++) { const a = (i / n) * Math.PI * 2; g.add(at(tube(0.09, 0.75, metal('#f4f4f2', 0.6, 0), 'y', 0.12), r * Math.cos(a), -1.55, r * Math.sin(a))); }
    for (const s of [-1, 1]) {
      g.add(at(tube(0.05, 1.5, metal('#9aa1ab'), 'z'), 0, 0, s * 1.6));
      for (const k of [0, 1, 2]) { const p = panel(2.1, 1.85, 8, 7); p.position.set(0, 0, s * (3.15 + k * 1.95)); g.add(p); }
    }
    return g;
  },
  tiangong() {
    const g = new THREE.Group(), white = metal('#eceae4', 0.65, 0.05), grey = metal('#9ba1aa');
    const wing = (len, w) => panel(w, len, 8, Math.round(len * 2));
    // Tianhe core: living quarters, then the narrower section and docking hub at the front (+x).
    g.add(at(tube(2.1, 9, white), -4.5, 0, 0), at(tube(2.1, 1, white, 'x', 1.4), 0.5, 0, 0), at(tube(1.4, 4.6, white), 3.2, 0, 0), at(new THREE.Mesh(new THREE.SphereGeometry(1.45, 32, 20), white), 6.6, 0, 0), at(tube(0.8, 1, grey), 8.2, 0, 0), at(tube(0.9, 1, grey), -9.4, 0, 0));
    for (const s of [-1, 1]) { const p = wing(10, 3); p.position.set(3, 0, s * 7); g.add(p); }
    // Wentian and Mengtian laboratories to either side of the hub, each ending in long wings.
    for (const s of [-1, 1]) {
      g.add(at(tube(2.1, 9.5, white, 'z'), 6.6, 0, s * 6.6), at(tube(1.5, 6, white, 'z'), 6.6, 0, s * 14.2), at(tube(0.5, 3.2, grey, 'z'), 6.6, 0, s * 18.6));
      for (const d of [-1, 1]) { const p = wing(23, 4.4); p.rotation.y = Math.PI / 2; p.position.set(6.6 + d * 13, 0, s * 19.5); g.add(p); }
    }
    // A crew ship docked at the front and a cargo ship at the back.
    g.add(at(tube(1.4, 7.5, metal('#b9bdb4', 0.7, 0.1)), 12.4, 0, 0), at(tube(1.67, 9.5, white), -14.6, 0, 0));
    for (const s of [-1, 1]) { const a = wing(6, 2), b = wing(5, 2.2); a.position.set(14.5, 0, s * 4.6); b.position.set(-17, 0, s * 4.3); g.add(a, b); }
    return g;
  },
};

/** Resolves to a group centred on the origin whose longest side is info.size metres. */
export async function makeCraft(info) {
  const inner = info.source === 'simple' ? BUILD[info.key]() : (await loader.loadAsync(`assets/models/${info.key}.glb`)).scene;
  const bounds = new THREE.Box3().setFromObject(inner), size = bounds.getSize(new THREE.Vector3());
  const scale = info.size / Math.max(size.x, size.y, size.z);
  inner.position.sub(bounds.getCenter(new THREE.Vector3()));
  const group = new THREE.Group();
  group.add(inner);
  group.scale.setScalar(scale);
  inner.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [o.material].flat()) { m.side = THREE.DoubleSide; if (m.map) m.map.anisotropy = 8; }
  });
  return group;
}

export function disposeCraft(group) {
  group.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    for (const m of [o.material].flat()) { for (const v of Object.values(m)) if (v?.isTexture) v.dispose(); m.dispose(); }
  });
}
