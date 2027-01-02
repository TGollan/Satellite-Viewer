// Earth: a whole-globe picture from far away, and map tiles streamed in as the camera gets closer.
import * as THREE from 'three';

export const FLATTEN = 6356.752 / 6378.137;
const E2 = 1 - FLATTEN * FLATTEN;
const DAY_MAX = 14; // about 10 m per pixel: motorways are clear
const NIGHT_MAX = 8; // about 500 m per pixel, the sharpest there is
const MAX_LAT = 85.0511;

/** Radius of the ellipsoid, in world units, under a direction. */
export const surfaceRadius = (dir) => 1 / Math.sqrt(dir.x ** 2 + dir.z ** 2 + (dir.y / FLATTEN) ** 2);

function onSurface(lat, lon, out) { // radians, Earth-fixed axes
  const s = Math.sin(lat), c = Math.cos(lat), N = 1 / Math.sqrt(1 - E2 * s * s);
  return out.set(N * c * Math.cos(lon), N * (1 - E2) * s, -N * c * Math.sin(lon));
}

/* ---------- Shading shared by the globe and the tiles ---------- */
const shade = /* glsl */`
  uniform vec3 sun; uniform float near, low;
  vec3 shadeEarth(vec3 ground, vec3 lights, vec3 N, vec3 B, vec3 V, float cloud, float water) {
    float sunUp = dot(N, sun);
    float lit = max(dot(mix(B, N, cloud), sun), 0.0);
    float dayMix = smoothstep(-0.12, 0.16, sunUp);
    vec3 day = mix(ground, vec3(0.92), cloud) * (lit * 1.55 + 0.035 + 0.55 * near);
    day *= mix(vec3(1.0, 0.62, 0.42), vec3(1.0), smoothstep(0.0, 0.32, sunUp) * (1.0 - 0.5 * near) + 0.5 * near);
    vec3 H = normalize(V + sun);
    day += water * vec3(1.0, 0.9, 0.75) * pow(max(dot(N, H), 0.0), 130.0) * 0.38 * step(0.0, sunUp) * (1.0 - near);
    // Hold back highlights without shifting their colour, or deserts and snow burn out.
    float top = max(day.r, max(day.g, day.b));
    if (top > 0.5) day *= (0.5 + 0.45 * (1.0 - exp((0.5 - top) / 0.6))) / top;
    // Lower still, city glow lights up the ground instead of covering it, because the night picture has no street detail.
    // At night the land is nearly black from far away; close up it is lit as if by a bright Moon, so roads and coasts still show.
    vec3 moonlit = ground * mix(vec3(0.006), vec3(0.26, 0.31, 0.42), near);
    vec3 night = lights * (1.0 - 0.75 * cloud) * mix(1.0, 0.02, low) + ground * lights * 1.5 * low + moonlit + cloud * vec3(0.006, 0.008, 0.012);
    vec3 col = mix(night, day, dayMix);
    float rim = pow(1.0 - max(dot(N, V), 0.0), 3.2);
    vec3 air = mix(vec3(0.75, 0.34, 0.16), vec3(0.28, 0.55, 1.0), smoothstep(-0.05, 0.3, sunUp));
    return mix(col, air, rim * 0.75 * smoothstep(-0.22, 0.28, sunUp));
  }`;

const globeVertex = /* glsl */`
  varying vec2 vUv; varying vec3 vN; varying vec3 vP; varying vec3 vEast;
  void main() {
    vUv = uv;
    vN = normalize(mat3(modelMatrix) * normalize(normal / vec3(1.0, ${FLATTEN.toFixed(6)}, 1.0)));
    vEast = mat3(modelMatrix) * vec3(normal.z, 0.0, -normal.x);
    vP = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const globeFragment = /* glsl */`
  uniform sampler2D dayMap, nightMap, surfaceMap; uniform float clouds;
  varying vec2 vUv; varying vec3 vN; varying vec3 vP; varying vec3 vEast;
  ${shade}
  void main() {
    vec3 N = normalize(vN), V = normalize(cameraPosition - vP);
    vec3 surf = texture2D(surfaceMap, vUv).rgb; // height, roughness, cloud cover
    vec2 px = vec2(1.0 / 4096.0, 1.0 / 2048.0);
    float hx = texture2D(surfaceMap, vUv + vec2(px.x, 0.0)).r - texture2D(surfaceMap, vUv - vec2(px.x, 0.0)).r;
    float hy = texture2D(surfaceMap, vUv + vec2(0.0, px.y)).r - texture2D(surfaceMap, vUv - vec2(0.0, px.y)).r;
    vec3 E = length(vEast) > 1e-4 ? normalize(vEast) : vec3(1.0, 0.0, 0.0);
    vec3 B = normalize(N - 1.6 * (hx * E + hy * cross(N, E)));
    float cloud = smoothstep(0.18, 0.95, surf.b) * clouds;
    float water = (1.0 - smoothstep(0.35, 0.75, surf.g)) * (1.0 - cloud);
    vec3 lights = texture2D(nightMap, vUv).rgb * vec3(1.0, 0.82, 0.58) * 1.7;
    gl_FragColor = vec4(shadeEarth(texture2D(dayMap, vUv).rgb, lights, N, B, V, cloud, water), 1.0);
    #include <colorspace_fragment>
  }`;
const airFragment = /* glsl */`
  uniform vec3 sun; varying vec3 vN; varying vec3 vP;
  void main() {
    vec3 N = normalize(vN), V = normalize(cameraPosition - vP);
    float edge = clamp(-dot(N, V), 0.0, 1.0), sunUp = dot(N, sun);
    vec3 c = mix(vec3(0.85, 0.36, 0.16), vec3(0.3, 0.58, 1.0), smoothstep(-0.08, 0.28, sunUp));
    float a = pow(smoothstep(0.0, 0.36, edge), 2.6) * smoothstep(-0.28, 0.22, sunUp);
    gl_FragColor = vec4(c, a * 0.85);
    #include <colorspace_fragment>
  }`;
// Tile vertices are relative to the tile's own centre, so positions stay exact at street scale.
const tileVertex = /* glsl */`
  attribute vec2 globeUv; varying vec2 vUv, vG; varying vec3 vN; varying vec3 vP;
  void main() {
    vUv = uv; vG = globeUv;
    vN = mat3(modelMatrix) * normal;
    vP = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const tileFragment = /* glsl */`
  uniform sampler2D dayTile, nightTile, nightMap, surfaceMap; uniform vec3 dayPart, nightPart;
  uniform float clouds, fade, hasNight; varying vec2 vUv, vG; varying vec3 vN; varying vec3 vP;
  ${shade}
  vec4 cubic(float v) { vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v, s = n * n * n; float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x; return vec4(x, y, z, 6.0 - x - y - z) / 6.0; }
  // Smooth enlargement, so city lights stay round instead of turning into blocks.
  vec3 smoothSample(sampler2D t, vec2 uv) {
    vec2 size = vec2(256.0), p = uv * size - 0.5, f = fract(p); p -= f;
    vec4 xc = cubic(f.x), yc = cubic(f.y), c = p.xxyy + vec2(-0.5, 1.5).xyxy;
    vec4 s = vec4(xc.xz + xc.yw, yc.xz + yc.yw), o = (c + vec4(xc.yw, yc.yw) / s) / size.xxyy;
    float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
    return mix(mix(texture2D(t, o.yw).rgb, texture2D(t, o.xw).rgb, sx), mix(texture2D(t, o.yz).rgb, texture2D(t, o.xz).rgb, sx), sy);
  }
  void main() {
    vec3 N = normalize(vN), V = normalize(cameraPosition - vP);
    vec3 ground = texture2D(dayTile, vUv * dayPart.z + dayPart.xy).rgb;
    ground *= 1.25 - 0.75 * max(ground.r, max(ground.g, ground.b));
    vec3 surf = texture2D(surfaceMap, vG).rgb;
    float cloud = smoothstep(0.18, 0.95, surf.b) * clouds;
    float water = (1.0 - smoothstep(0.35, 0.75, surf.g)) * (1.0 - cloud);
    vec3 lights = smoothSample(nightTile, vUv * nightPart.z + nightPart.xy);
    lights *= smoothstep(0.012, 0.07, lights.r) * 1.05; // drop the blue tint this picture gives unlit land
    if (hasNight < 0.5) lights = texture2D(nightMap, vG).rgb * vec3(1.0, 0.82, 0.58) * 1.7;
    gl_FragColor = vec4(shadeEarth(ground, lights, N, N, V, cloud, water * 0.3), fade);
    #include <colorspace_fragment>
  }`;

/* ---------- Tile pictures ---------- */
class TileStore {
  constructor(kind, limit, onload) { Object.assign(this, { kind, limit, onload, items: new Map(), queue: [], active: 0, failures: 0, pausedUntil: 0 }); }

  /** The texture if it has arrived; otherwise asks for it. Lower priority numbers load first. */
  get(key, frame, priority) {
    let t = this.items.get(key);
    if (!t) this.items.set(key, t = { key, state: 'new' });
    t.used = frame; t.priority = priority;
    if (t.state === 'new' || (t.state === 'failed' && performance.now() > t.retry)) { t.state = 'queued'; this.queue.push(t); }
    return t.state === 'ready' ? t : null;
  }
  peek(key, frame) { const t = this.items.get(key); if (t?.state !== 'ready') return null; t.used = frame; return t; }

  pump(frame) {
    // Forget requests for places that have already scrolled out of view.
    this.queue = this.queue.filter((t) => { if (frame - t.used < 3) return true; t.state = 'new'; return false; });
    if (performance.now() < this.pausedUntil) return;
    this.queue.sort((a, b) => b.priority - a.priority);
    while (this.active < 10 && this.queue.length) this.#load(this.queue.pop());
    if (this.items.size > this.limit) {
      const old = [...this.items.values()].filter((t) => frame - t.used > 120 && t.state !== 'loading').sort((a, b) => a.used - b.used).slice(0, this.items.size - this.limit);
      for (const t of old) { t.texture?.dispose(); t.texture?.image?.close?.(); this.items.delete(t.key); }
    }
  }

  async #load(t) {
    t.state = 'loading'; this.active++;
    try {
      const r = await fetch(`tiles/${this.kind}/${t.key}`);
      if (!r.ok) throw new Error(r.status);
      const image = await createImageBitmap(await r.blob(), { imageOrientation: 'flipY', colorSpaceConversion: 'none' });
      const x = t.texture = new THREE.Texture(image);
      x.flipY = false; x.colorSpace = THREE.SRGBColorSpace; x.anisotropy = 8; x.needsUpdate = true;
      t.state = 'ready'; t.at = performance.now(); this.failures = 0;
      this.onload();
    } catch {
      t.state = 'failed'; t.retry = performance.now() + 20000;
      if (++this.failures > 5) { this.pausedUntil = performance.now() + 15000; this.failures = 0; } // probably offline
    } finally { this.active--; }
  }
}

/* ---------- Earth ---------- */
export class Earth extends THREE.Group {
  constructor(sun) {
    super();
    const loader = new THREE.TextureLoader();
    const tex = (name, srgb) => { const t = loader.load(`assets/${name}`); t.anisotropy = 8; t.wrapS = THREE.RepeatWrapping; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return { value: t }; };
    this.clouds = true;
    this.common = {
      sun, near: { value: 0 }, low: { value: 0 }, clouds: { value: 1 },
      nightMap: tex('earth_night_4096.jpg', true), surfaceMap: tex('earth_bump_roughness_clouds_4096.jpg', false),
    };
    const geo = new THREE.SphereGeometry(1, 256, 160);
    const ball = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: globeVertex, fragmentShader: globeFragment, uniforms: { ...this.common, dayMap: tex('earth_day_4096.jpg', true) } }));
    ball.scale.y = FLATTEN;
    const air = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: globeVertex, fragmentShader: airFragment, uniforms: { sun }, side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    air.scale.set(1.045, 1.045 * FLATTEN, 1.045);
    this.tiles = new THREE.Group();
    this.add(ball, air, this.tiles);
    this.day = new TileStore('day', 420, () => {});
    this.night = new TileStore('night', 160, () => {});
    this.nodes = new Map();
    this.frameNo = 0;
    this.sharp = false; // whether streamed pictures are on screen (they need a credit)
    this.blank = new THREE.Texture();
  }

  #node(z, x, y) {
    const key = `${z}/${x}/${y}`;
    let n = this.nodes.get(key);
    if (n) return n;
    const k = 2 ** z, lon = (i) => (i / k) * 2 * Math.PI - Math.PI, lat = (j) => Math.atan(Math.sinh(Math.PI * (1 - (2 * j) / k)));
    const centre = onSurface(lat(y + 0.5), lon(x + 0.5), new THREE.Vector3());
    let radius = 0; const v = new THREE.Vector3();
    for (const a of [0, 0.5, 1]) for (const b of [0, 0.5, 1]) radius = Math.max(radius, onSurface(lat(y + b), lon(x + a), v).distanceTo(centre));
    n = { key, z, x, y, centre, radius, lon, lat, normal: centre.clone().normalize(), texel: (2 * Math.PI * Math.cos(lat(y + 0.5))) / k / 256 };
    this.nodes.set(key, n);
    return n;
  }

  #mesh(n) {
    if (n.mesh) return n.mesh;
    const s = n.z < 4 ? 32 : n.z < 7 ? 16 : 8, pos = [], nor = [], uv = [], guv = [], index = [], v = new THREE.Vector3();
    for (let j = 0; j <= s; j++) for (let i = 0; i <= s; i++) {
      const la = n.lat(n.y + j / s), lo = n.lon(n.x + i / s);
      onSurface(la, lo, v).sub(n.centre); pos.push(v.x, v.y, v.z);
      nor.push(Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo));
      uv.push(i / s, 1 - j / s);
      guv.push(lo / (2 * Math.PI) + 0.5, Math.asin(v.add(n.centre).y / Math.hypot(v.x, v.y / FLATTEN, v.z) / FLATTEN) / Math.PI + 0.5);
      if (i < s && j < s) { const a = j * (s + 1) + i, b = a + s + 1; index.push(a, b, a + 1, b, b + 1, a + 1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('globeUv', new THREE.Float32BufferAttribute(guv, 2)); g.setIndex(index);
    // Only tiles facing the camera are drawn, straight over the globe, so they need no depth test and can't flicker against it.
    const m = n.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      vertexShader: tileVertex, fragmentShader: tileFragment, transparent: true, depthTest: false, depthWrite: false,
      uniforms: { ...this.common, dayTile: { value: this.blank }, nightTile: { value: this.blank }, dayPart: { value: new THREE.Vector3() }, nightPart: { value: new THREE.Vector3() }, hasNight: { value: 0 }, fade: { value: 1 } },
    }));
    m.position.copy(n.centre); m.frustumCulled = false;
    m.renderOrder = -0.5 + n.z * 0.001;
    return m;
  }

  /** Best picture on hand for a tile: its own, or the part of a parent that covers it. */
  #picture(store, n, max, part) {
    const z0 = Math.min(n.z, max);
    for (let z = z0; z >= 2; z--) {
      const d = n.z - z, k = 2 ** d, x = n.x >> d, y = n.y >> d, key = `${z}/${x}/${y}`;
      const t = z === z0 ? store.get(key, this.frameNo, n.rank) : store.peek(key, this.frameNo);
      if (t) { part.set((n.x - x * k) / k, 1 - (n.y - y * k + 1) / k, 1 / k); return t; }
    }
    // Nothing yet: get a coarse one quickly so something sharp-ish appears soon.
    if (z0 > 4) { const d = n.z - Math.max(3, z0 - 3); store.get(`${n.z - d}/${n.x >> d}/${n.y >> d}`, this.frameNo, n.rank - 5); }
    return null;
  }

  /** camera: world camera; altitude: height above ground in world units; height: canvas height in real pixels. */
  update(camera, altitude, height) {
    this.frameNo++;
    const smooth = THREE.MathUtils.smoothstep;
    this.common.near.value = 1 - smooth(Math.log10(altitude * 6378), 1.9, 2.75); // 80 to 560 km
    this.common.low.value = 1 - smooth(Math.log10(altitude * 6378), 1.9, 2.6); // 80 to 400 km
    this.common.clouds.value = this.clouds ? smooth(Math.log10(altitude * 6378), 2.3, 3.5) : 0; // the cloud picture is too coarse to use close up
    const layer = 1 - smooth(altitude, 0.9, 1.7);
    this.tiles.clear();
    this.sharp = false;
    if (layer <= 0) return;

    this.updateMatrixWorld();
    camera.updateMatrixWorld();
    const eye = this.worldToLocal(camera.position.clone()), toClip = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.matrixWorld);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(toClip), ball = new THREE.Sphere();
    const eyeLen = eye.length(), horizon = Math.acos(Math.min(1, 0.9966 / eyeLen)), eyeDir = eye.clone().normalize();
    const perPixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height;
    const leaves = [];
    const visit = (z, x, y) => {
      const n = this.#node(z, x, y);
      const size = 2 * Math.asin(Math.min(1, n.radius / 2));
      if (z > 1 && Math.acos(Math.min(1, Math.max(-1, n.normal.dot(eyeDir)))) > horizon + size) return;
      ball.set(n.centre, n.radius);
      if (!frustum.intersectsSphere(ball)) return;
      const d = Math.max(altitude, eye.distanceTo(n.centre) - n.radius);
      if (z < 2 || (z < DAY_MAX && n.texel > d * perPixel * 1.15)) { for (const i of [0, 1]) for (const j of [0, 1]) visit(z + 1, x * 2 + i, y * 2 + j); return; }
      n.rank = eye.distanceTo(n.centre) / altitude; n.seen = this.frameNo;
      leaves.push(n);
    };
    visit(0, 0, 0);
    const now = performance.now();
    for (const n of leaves) {
      const m = this.#mesh(n), u = m.material.uniforms;
      const day = this.#picture(this.day, n, DAY_MAX, u.dayPart.value), night = this.#picture(this.night, n, NIGHT_MAX, u.nightPart.value);
      if (!day) continue;
      u.dayTile.value = day.texture; u.nightTile.value = night?.texture ?? this.blank; u.hasNight.value = night ? 1 : 0;
      u.fade.value = layer * Math.min(1, (now - day.at) / 350);
      this.tiles.add(m);
      this.sharp = true;
    }
    this.day.pump(this.frameNo); this.night.pump(this.frameNo);
    if (this.nodes.size > 1500 && this.frameNo % 60 === 0) for (const [k, n] of this.nodes) if (this.frameNo - (n.seen ?? 0) > 300) { n.mesh?.geometry.dispose(); n.mesh?.material.dispose(); this.nodes.delete(k); }
  }
}
