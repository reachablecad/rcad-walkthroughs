// RCAD Walkthrough viewer v2 – Reachable CAD
// Same file runs inside the desktop app and in exported web packages.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const BASE = (params.get('data') || './').replace(/\/?$/, '/');
const APP = window.rcad || null;   // present only inside the desktop app

// ---------------------------------------------------------------- units
const UNIT = { m: { f: 1, s: 'm' }, usft: { f: 3937 / 1200, s: 'sft' }, ft: { f: 1 / 0.3048, s: 'ft' } };
let units = 'm';
const fmt = (v, d = 3) => (v * UNIT[units].f).toFixed(d);
const fmtL = (v) => `${fmt(v)} ${UNIT[units].s}`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- worker
const worker = new Worker(new URL('./decode-worker.js', import.meta.url));
let jobSeq = 0; const pending = new Map();
worker.onmessage = (e) => {
  const m = e.data, p = pending.get(m.id); if (!p) return;
  if (m.progress) { p.onProgress && p.onProgress(m.progress); return; }
  pending.delete(m.id); m.ok ? p.res(m) : p.rej(new Error(m.error));
};
function work(msg, onProgress) {
  const id = ++jobSeq;
  return new Promise((res, rej) => { pending.set(id, { res, rej, onProgress }); worker.postMessage({ ...msg, id }); });
}

// ---------------------------------------------------------------- renderer
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.autoClear = false;
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 3000);
camera.up.set(0, 0, 1);
const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true; orbit.dampingFactor = 0.12; orbit.screenSpacePanning = false;
orbit.addEventListener('change', () => invalidate());
const BG = new THREE.Color(0x0d1015);

const pointsScene = new THREE.Scene();
const panoScene = new THREE.Scene();
const overlayScene = new THREE.Scene();
const meshSceneA = new THREE.Scene(), meshSceneB = new THREE.Scene();

let rtPts = null, rtA = null, rtB = null;
function makeRT(depth) {
  const s = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(s.x, s.y, { type: THREE.HalfFloatType });
  if (depth) { rt.depthTexture = new THREE.DepthTexture(s.x, s.y); rt.depthTexture.type = THREE.FloatType; }
  return rt;
}
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  for (const rt of [rtPts, rtA, rtB]) rt && rt.dispose();
  rtPts = makeRT(true); rtA = makeRT(false); rtB = makeRT(false);
  invalidate();
}
addEventListener('resize', resize);

// ---------------------------------------------------------------- fullscreen passes
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);
const edlMat = new THREE.ShaderMaterial({
  uniforms: { tColor: { value: null }, tDepth: { value: null }, near: { value: 0.05 }, far: { value: 3000 },
              px: { value: new THREE.Vector2() }, strength: { value: 1.0 }, bg: { value: BG }, keepBg: { value: 1 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tColor; uniform sampler2D tDepth; uniform float near, far, strength, keepBg; uniform vec2 px; uniform vec3 bg;
    varying vec2 vUv;
    float lz(vec2 uv){ float d = texture2D(tDepth, uv).x; if (d >= 1.0) return -1.0;
      float z = d * 2.0 - 1.0; return log2((2.0 * near * far) / (far + near - z * (far - near))); }
    void main(){
      float d = texture2D(tDepth, vUv).x;
      if (d >= 1.0) { if (keepBg < 0.5) discard; gl_FragColor = vec4(bg, 1.0); gl_FragDepth = 1.0; return; }
      float c = lz(vUv), s = 0.0;
      for (int i = 0; i < 8; i++) {
        float a = float(i) * 0.7853982; vec2 o = vec2(cos(a), sin(a)) * px * 1.5;
        float n = lz(vUv + o);
        s += (n < 0.0) ? 1.5 : max(0.0, c - n);
      }
      float shade = exp(-s / 8.0 * 300.0 * strength * 0.004 * 60.0);
      vec4 col = texture2D(tColor, vUv);
      gl_FragColor = vec4(col.rgb * shade, 1.0);
      gl_FragDepth = d;
      #include <colorspace_fragment>
    }`,
  depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth,
});
const edlQuad = new THREE.Mesh(quadGeo, edlMat); edlQuad.frustumCulled = false;
const edlScene = new THREE.Scene(); edlScene.add(edlQuad);

const mixMat = new THREE.ShaderMaterial({
  uniforms: { a: { value: null }, b: { value: null }, k: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: `uniform sampler2D a, b; uniform float k; varying vec2 vUv;
    void main(){ gl_FragColor = mix(texture2D(a, vUv), texture2D(b, vUv), k);
      #include <colorspace_fragment>
    }`,
  depthTest: false, depthWrite: false,
});
const mixScene = new THREE.Scene(); const mixQuad = new THREE.Mesh(quadGeo, mixMat); mixQuad.frustumCulled = false; mixScene.add(mixQuad);

// ---------------------------------------------------------------- points (round, size-attenuated, LOD by draw range)
const ptsMat = new THREE.ShaderMaterial({
  uniforms: { size: { value: 0.02 }, scale: { value: 500 }, minPx: { value: 1.5 }, maxPx: { value: 12 } },
  vertexShader: `
    uniform float size, scale, minPx, maxPx; attribute vec3 color; varying vec3 vC;
    void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
      gl_PointSize = clamp(size * scale / -mv.z, minPx, maxPx); vC = pow(color, vec3(2.2)); }`,
  fragmentShader: `varying vec3 vC; void main(){ vec2 p = gl_PointCoord * 2.0 - 1.0; if (dot(p, p) > 1.0) discard;
      gl_FragColor = vec4(vC, 1.0);
      #include <colorspace_fragment>
    }`,
});
const cells = [];
let budget = 2_500_000, ptBase = 0.02, ptMul = 1.2;
const frustum = new THREE.Frustum(), projView = new THREE.Matrix4(), tmpBox = new THREE.Box3();
let lastLodKey = '';
function updateLOD(force) {
  const key = camera.position.toArray().map((v) => v.toFixed(2)).join() + camera.quaternion.toArray().map((v) => v.toFixed(3)).join() + budget;
  if (!force && key === lastLodKey) return; lastLodKey = key;
  projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); frustum.setFromProjectionMatrix(projView);
  let sum = 0;
  for (const c of cells) {
    c.vis = frustum.intersectsBox(c.box);
    const d = Math.max(1, c.box.distanceToPoint(camera.position));
    c.w = c.vis ? c.count / Math.pow(d, 1.6) : 0; sum += c.w;
  }
  let drawn = 0;
  for (const c of cells) {
    const n = c.vis ? Math.min(c.count, Math.max(2000, Math.round(budget * c.w / (sum || 1)))) : 0;
    c.obj.visible = n > 0; c.obj.geometry.setDrawRange(0, n); drawn += n;
  }
  $('perf').textContent = `Drawing ${drawn.toLocaleString()} of ${totalPts.toLocaleString()} points`;
}
let totalPts = 0;

// ---------------------------------------------------------------- panorama (cube) materials
const panoVS = `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const panoFS = `uniform samplerCube map; uniform mat3 Rinv; uniform vec3 center; uniform float opacity; varying vec3 vW;
  void main(){ vec3 d = Rinv * normalize(vW - center); gl_FragColor = vec4(textureCube(map, d).rgb, opacity);
    #include <colorspace_fragment>
  }`;
function panoSphere(order) {
  const mat = new THREE.ShaderMaterial({ uniforms: { map: { value: null }, Rinv: { value: new THREE.Matrix3() }, center: { value: new THREE.Vector3() }, opacity: { value: 1 } },
    vertexShader: panoVS, fragmentShader: panoFS, side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1500, 64, 32), mat); m.renderOrder = order; m.frustumCulled = false; m.visible = false;
  panoScene.add(m); return m;
}
const sphere = panoSphere(1);
// backdrop spheres for transitions (fill no-return areas like glass and screens)
const bgSphA = panoSphere(0), bgSphB = panoSphere(0); panoScene.remove(bgSphA, bgSphB);
const bgSceneA = new THREE.Scene(), bgSceneB = new THREE.Scene(); bgSceneA.add(bgSphA); bgSceneB.add(bgSphB);
function setSph(m, s) { m.material.uniforms.map.value = tex(s); m.material.uniforms.Rinv.value.copy(s.Rinv); m.material.uniforms.center.value.copy(s.pos); m.position.copy(s.pos); m.visible = true; m.material.uniforms.opacity.value = 1; }
const meshMat = (tex) => new THREE.ShaderMaterial({ uniforms: { map: { value: tex } },
  vertexShader: `varying vec3 vL; void main(){ vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `uniform samplerCube map; varying vec3 vL; void main(){ gl_FragColor = vec4(textureCube(map, normalize(vL)).rgb, 1.0);
    #include <colorspace_fragment>
  }`, side: THREE.DoubleSide });

// ---------------------------------------------------------------- state
let M, OFF, bbMin, bbMax, siteFrame;
const setups = [];
let cur = null, mode = 'overview', tool = null, measA = null, showPts = false, useEDL = true, morph = true;
const measures = [];
let dirty = true; const invalidate = () => { dirty = true; };

// ---------------------------------------------------------------- loading per setup (cached, LRU on hi-res)
function cubeTexture(faces) {
  const t = new THREE.CubeTexture(faces);
  t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter; t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy()); t.needsUpdate = true;
  return t;
}
const hiLRU = [];
function loadLo(s) {
  return s.loP ||= work({ kind: 'cube', url: BASE + `setups/${s.id}/cube_lo.jpg` }).then((m) => (s.lo = cubeTexture(m.faces)));
}
function loadHi(s) {
  if (s.hi) { touchHi(s); return Promise.resolve(s.hi); }
  return s.hiP ||= work({ kind: 'cube', url: BASE + `setups/${s.id}/cube.jpg` }).then((m) => {
    s.hi = cubeTexture(m.faces); s.hiP = null; touchHi(s);
    if (s.mesh) s.mesh.material.uniforms.map.value = s.hi;
    if (sphere.userData.s === s) { sphere.material.uniforms.map.value = s.hi; invalidate(); }
    return s.hi;
  });
}
function touchHi(s) {
  const i = hiLRU.indexOf(s); if (i >= 0) hiLRU.splice(i, 1); hiLRU.push(s);
  while (hiLRU.length > 3) { const old = hiLRU.shift(); if (old !== cur && old.hi) { old.hi.dispose(); old.hi = null; if (old.mesh) old.mesh.material.uniforms.map.value = old.lo; } }
}
function loadDepth(s) {
  return s.depthP ||= work({ kind: 'depth', url: BASE + `setups/${s.id}/depth.png`, scale: s.depthScale, meshW: 256 }).then((m) => {
    s.depth = { w: m.w, h: m.h, r: m.r };
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3)); g.setIndex(new THREE.BufferAttribute(m.index, 1));
    const mesh = new THREE.Mesh(g, meshMat(s.hi || s.lo || null));
    mesh.matrixAutoUpdate = false; mesh.matrix.copy(s.M4); mesh.matrixWorld.copy(s.M4); mesh.matrixWorldNeedsUpdate = true; mesh.frustumCulled = false;
    s.mesh = mesh; return s.depth;
  });
}
const tex = (s) => s.hi || s.lo;

// ---------------------------------------------------------------- geometry helpers
function depthAlong(s, dW) {
  const D = s.depth; if (!D) return 0;
  const d = dW.clone().applyMatrix3(s.Rinv).normalize();
  let u = 0.5 - Math.atan2(d.y, d.x) / (2 * Math.PI); u -= Math.floor(u);
  const v = 0.5 - Math.asin(Math.max(-1, Math.min(1, d.z))) / Math.PI;
  const cx = Math.min(D.w - 1, Math.floor(u * D.w)), cy = Math.max(0, Math.min(D.h - 1, Math.floor(v * D.h)));
  let r = D.r[cy * D.w + cx]; if (r > 0) return r;
  for (let k = 1; k <= 2; k++) for (let dy = -k; dy <= k; dy++) for (let dx = -k; dx <= k; dx++) {
    const x = (cx + dx + D.w) % D.w, y = cy + dy; if (y < 0 || y >= D.h) continue;
    const rr = D.r[y * D.w + x]; if (rr > 0 && (r === 0 || rr < r)) r = rr;
  }
  return r;
}
const ray = new THREE.Raycaster();
const ndcOf = (e) => { const b = canvas.getBoundingClientRect(); return new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1); };
function pickWalk(ndc) {
  if (!cur) return null; camera.updateMatrixWorld(); ray.setFromCamera(ndc, camera);
  const dW = ray.ray.direction.clone().normalize(), r = depthAlong(cur, dW);
  return r ? cur.pos.clone().addScaledVector(dW, r) : null;
}
const toWorld = (p) => [p.x + OFF[0], p.y + OFF[1], p.z + OFF[2]];
function visibleFrom(s, target) {
  const v = target.clone().sub(s.pos), dist = v.length(); v.normalize();
  const r = depthAlong(s, v); return !r || r > dist - 0.35;
}

// ---------------------------------------------------------------- walk look
const look = { yaw: 0, pitch: 0 };
function applyLook() {
  const cp = Math.cos(look.pitch);
  camera.lookAt(camera.position.clone().add(new THREE.Vector3(cp * Math.cos(look.yaw), cp * Math.sin(look.yaw), Math.sin(look.pitch))));
  camera.updateMatrixWorld(); invalidate();
}
const setLookDir = (d) => { look.yaw = Math.atan2(d.y, d.x); look.pitch = Math.asin(Math.max(-1, Math.min(1, d.z))); };
const angDiff = (a, b) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

// ---------------------------------------------------------------- overlays
const ringGeo = new THREE.RingGeometry(0.2, 0.28, 48), discGeo = new THREE.CircleGeometry(0.2, 48);
const flat = (color, opacity) => new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const markerGroup = new THREE.Group(), nodeGroup = new THREE.Group(), measGroup = new THREE.Group();
overlayScene.add(markerGroup, nodeGroup, measGroup);
const cursor = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.075, 32), flat(0xffffff, 0.9)); cursor.visible = false; overlayScene.add(cursor);
function updateMarkers() {
  markerGroup.clear();
  if (mode !== 'walk' || !cur) return;
  for (const s of setups) {
    if (s === cur || s.floor.distanceTo(cur.pos) > 25 || !visibleFrom(cur, s.floor)) continue;
    for (const [g, m] of [[ringGeo, flat(0xffffff, 0.9)], [discGeo, flat(0xffffff, 0.18)]]) {
      const o = new THREE.Mesh(g, m); o.position.copy(s.floor).z += 0.01; o.userData.setup = s; o.renderOrder = 5; markerGroup.add(o);
    }
  }
}

// ---------------------------------------------------------------- moving between setups
let anim = null, debugK = null;
async function goTo(s, opts = {}) {
  if (!s || anim) return;
  const first = mode !== 'walk';
  const from = camera.position.clone();
  // need lo cube + depth (+ mesh) before moving; hi follows
  await Promise.all([loadLo(s), loadDepth(s)]);
  loadHi(s);
  const old = cur;
  if (first) {
    mode = 'walk'; orbit.enabled = false; nodeGroup.visible = false;
    const cd = new THREE.Vector3(); camera.getWorldDirection(cd); setLookDir(cd);
    camera.fov = +$('fov').value; camera.updateProjectionMatrix();
  }
  const start = { ...look };
  if (opts.lookDir) setLookDir(opts.lookDir);
  else if (first) { const d = s.pos.clone().sub(from); d.z = 0; if (d.length() > 0.01) setLookDir(d.normalize()); else setLookDir(new THREE.Vector3(1, 0, 0).applyMatrix3(s.R)); look.pitch = -0.05; }
  const end = { ...look };
  cur = s; markerGroup.clear(); cursor.visible = false;
  const useMorph = morph && !first && old && old.mesh && s.mesh;
  const T = first ? 1000 : (useMorph ? 850 : 700), t0 = performance.now();
  if (useMorph) {
    old.mesh.material.uniforms.map.value = tex(old); s.mesh.material.uniforms.map.value = tex(s);
    meshSceneA.clear(); meshSceneB.clear(); meshSceneA.add(old.mesh); meshSceneB.add(s.mesh);
    setSph(bgSphA, old); setSph(bgSphB, s);
  }
  await new Promise((done) => {
    anim = { useMorph, first, step(now) {
      const k = debugK !== null ? debugK : Math.min(1, (now - t0) / T), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      camera.position.lerpVectors(from, s.pos, e);
      look.yaw = start.yaw + angDiff(start.yaw, end.yaw) * e; look.pitch = start.pitch + (end.pitch - start.pitch) * e; applyLook();
      this.k = e;
      if (k >= 1 && debugK === null) { anim = null; done(); }
    } };
  });
  camera.position.copy(s.pos);
  sphere.material.uniforms.map.value = tex(s); sphere.material.uniforms.Rinv.value.copy(s.Rinv);
  sphere.material.uniforms.center.value.copy(s.pos); sphere.position.copy(s.pos); sphere.userData.s = s; sphere.visible = true;
  updateMarkers(); refreshUI(); invalidate();
  prefetchNeighbors(s);
}
function prefetchNeighbors(s) {
  const near = setups.filter((o) => o !== s && o.pos.distanceTo(s.pos) < 20).sort((a, b) => a.pos.distanceTo(s.pos) - b.pos.distanceTo(s.pos)).slice(0, 4);
  let i = 0;
  const next = () => { if (i >= near.length) return; const o = near[i++]; Promise.all([loadLo(o), loadDepth(o)]).then(() => setTimeout(next, 30)).catch(() => {}); };
  setTimeout(next, 250);
  if (near[0]) setTimeout(() => loadHi(near[0]), 1500);
}
function toOverview() {
  if (anim) return;
  mode = 'overview'; sphere.visible = false; markerGroup.clear(); cursor.visible = false;
  nodeGroup.visible = true; orbit.enabled = true;
  const { center, span } = siteFrame;
  orbit.target.copy(cur ? cur.pos : center);
  camera.position.copy(orbit.target).add(new THREE.Vector3(-0.55, -0.8, 0.95).normalize().multiplyScalar(span * 0.62));
  camera.fov = 55; camera.updateProjectionMatrix(); orbit.update();
  refreshUI(); invalidate();
}
function stepForward() {
  if (mode !== 'walk' || !cur) return;
  const dir = new THREE.Vector3(Math.cos(look.yaw), Math.sin(look.yaw), 0);
  let best = null, bs = -1;
  for (const s of setups) {
    if (s === cur) continue;
    const v = s.pos.clone().sub(cur.pos); v.z = 0; const d = v.length(); v.normalize();
    const a = v.dot(dir); if (a < 0.5 || !visibleFrom(cur, s.floor)) continue;
    const score = a / Math.sqrt(d); if (score > bs) { bs = score; best = s; }
  }
  if (best) goTo(best); else toast('No setup in that direction');
}

// ---------------------------------------------------------------- input
let down = null; const touches = new Map(); let pinch0 = null;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId); touches.set(e.pointerId, e);
  if (touches.size === 2 && mode === 'walk') { const [a, b] = [...touches.values()]; pinch0 = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), fov: camera.fov }; down = null; return; }
  down = { x: e.clientX, y: e.clientY, yaw: look.yaw, pitch: look.pitch, moved: false };
});
canvas.addEventListener('pointermove', (e) => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, e);
  if (pinch0 && touches.size === 2) {
    const [a, b] = [...touches.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    camera.fov = Math.max(20, Math.min(100, pinch0.fov * pinch0.d / Math.max(d, 1))); camera.updateProjectionMatrix(); invalidate(); return;
  }
  if (down) {
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (Math.hypot(dx, dy) > 4) down.moved = true;
    if (mode === 'walk' && down.moved && !anim) {
      const k = (camera.fov * Math.PI / 180) / canvas.clientHeight;
      look.yaw = down.yaw + dx * k; look.pitch = Math.max(-1.5, Math.min(1.5, down.pitch + dy * k)); applyLook();
    }
  }
  if (mode === 'walk' && !anim && e.pointerType === 'mouse') hover(e);
});
const endPtr = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch0 = null; };
canvas.addEventListener('pointerup', (e) => { const d = down; down = null; endPtr(e); if (d && !d.moved) click(e); });
canvas.addEventListener('pointercancel', (e) => { down = null; endPtr(e); });
canvas.addEventListener('wheel', (e) => {
  if (mode !== 'walk') return; e.preventDefault();
  camera.fov = Math.max(20, Math.min(100, camera.fov * (1 + Math.sign(e.deltaY) * 0.08))); camera.updateProjectionMatrix(); invalidate();
}, { passive: false });

function hover(e) {
  const p = pickWalk(ndcOf(e));
  if (!p) { cursor.visible = false; $('sXYZ').textContent = ''; invalidate(); return; }
  cursor.visible = true; cursor.position.copy(p); cursor.lookAt(cur.pos);
  const dist = cur.pos.distanceTo(p); cursor.scale.setScalar(Math.max(0.4, dist * 0.25));
  const w = toWorld(p);
  $('sXYZ').innerHTML = `E(X) <b>${fmt(w[0])}</b> &nbsp; N(Y) <b>${fmt(w[1])}</b> &nbsp; Z <b>${fmt(w[2])}</b> &nbsp; range ${fmtL(dist)}`;
  invalidate();
}
function click(e) {
  const ndc = ndcOf(e);
  if (mode === 'overview') {
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(nodeGroup.children, false)[0];
    if (hit) goTo(hit.object.userData.setup);
    return;
  }
  if (anim) return;
  if (tool) {
    const p = pickWalk(ndc); if (!p) return toast('No scan data there');
    if (tool === 'point') { addPoint(p); return; }
    if (!measA) { measA = { p, mark: dot(p) }; measGroup.add(measA.mark); invalidate(); }
    else { measGroup.remove(measA.mark); addDistance(measA.p, p); measA = null; }
    return;
  }
  ray.setFromCamera(ndc, camera);
  const mh = ray.intersectObjects(markerGroup.children, false)[0];
  if (mh) return goTo(mh.object.userData.setup);
  const p = pickWalk(ndc); if (!p) return;
  let best = null, bd = 1e9;
  for (const s of setups) {
    if (s === cur || !visibleFrom(cur, s.floor)) continue;
    const dd = Math.hypot(s.pos.x - p.x, s.pos.y - p.y); if (dd < bd) { bd = dd; best = s; }
  }
  if (best && bd < Math.max(3, 0.5 * cur.pos.distanceTo(p))) goTo(best);
}

// ---------------------------------------------------------------- measuring
function dot(p) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), flat(0xf2b01e, 1)); m.position.copy(p); m.userData.dot = true; m.renderOrder = 9; return m;
}
function addDistance(a, b) {
  const g = new THREE.Group();
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0xf2b01e, depthTest: false, transparent: true }));
  line.renderOrder = 9; g.add(line, dot(a), dot(b)); measGroup.add(g);
  measures.push({ type: 'dist', a, b, g, n: measures.length + 1 }); renderMeasures(); invalidate();
}
function addPoint(p) {
  const g = new THREE.Group(); g.add(dot(p)); measGroup.add(g);
  measures.push({ type: 'pt', a: p, g, n: measures.length + 1 }); renderMeasures(); invalidate();
}
function renderMeasures() {
  $('meas').style.display = (measures.length || tool) ? 'block' : 'none';
  $('mlist').innerHTML = measures.map((m, i) => {
    const A = toWorld(m.a);
    if (m.type === 'pt') return `<div class="m"><div class="r"><b>P${m.n}</b><button class="x" data-i="${i}" title="Remove">✕</button></div>
      <div class="r"><span class="k">E(X) N(Y) Z</span><span>${fmt(A[0])}, ${fmt(A[1])}, ${fmt(A[2])}</span></div></div>`;
    const d = m.b.clone().sub(m.a), B = toWorld(m.b);
    return `<div class="m"><div class="r"><b>D${m.n}</b><span>slope <b>${fmtL(d.length())}</b> <button class="x" data-i="${i}" title="Remove">✕</button></span></div>
      <div class="r"><span class="k">Horizontal</span><span>${fmtL(Math.hypot(d.x, d.y))}</span></div>
      <div class="r"><span class="k">Vertical (ΔZ)</span><span>${fmtL(d.z)}</span></div>
      <div class="r k"><span>A</span><span>${fmt(A[0])}, ${fmt(A[1])}, ${fmt(A[2])}</span></div>
      <div class="r k"><span>B</span><span>${fmt(B[0])}, ${fmt(B[1])}, ${fmt(B[2])}</span></div></div>`;
  }).join('') || `<div class="m k">${tool === 'point' ? 'Click a spot to drop a coordinate point.' : 'Click two points on the panorama.'}</div>`;
}
$('mlist').addEventListener('click', (e) => {
  const b = e.target.closest('.x'); if (!b) return;
  const m = measures.splice(+b.dataset.i, 1)[0]; measGroup.remove(m.g); renderMeasures(); invalidate();
});
function measuresCSV() {
  const u = UNIT[units].s, rows = [`id,type,E_${u},N_${u},Z_${u},E2_${u},N2_${u},Z2_${u},slope_${u},horizontal_${u},dZ_${u},setup`];
  for (const m of measures) {
    const A = toWorld(m.a).map((v) => fmt(v));
    if (m.type === 'pt') rows.push(`P${m.n},point,${A.join(',')},,,,,,,${M.title}`);
    else { const B = toWorld(m.b).map((v) => fmt(v)), d = m.b.clone().sub(m.a);
      rows.push(`D${m.n},distance,${A.join(',')},${B.join(',')},${fmt(d.length())},${fmt(Math.hypot(d.x, d.y))},${fmt(d.z)},${M.title}`); }
  }
  return rows.join('\n');
}
function scaleDots() {
  measGroup.traverse((o) => { if (o.userData.dot) o.scale.setScalar(Math.max(0.008, camera.position.distanceTo(o.position) * 0.006)); });
}

// ---------------------------------------------------------------- minimap
const mc = $('mc'), mctx = mc.getContext('2d'); let miniBase = null, miniXf = null;
function robustFrame() {
  // 2nd–98th percentile of a point sample, plus all setups: ignores stray points through windows
  const xs = [], ys = [], zs = [];
  for (const c of cells) { const step = Math.max(1, Math.floor(c.count / 4000)); for (let i = 0; i < c.count; i += step) { xs.push(c.pos[i * 3]); ys.push(c.pos[i * 3 + 1]); zs.push(c.pos[i * 3 + 2]); } }
  const q = (a, f) => { const b = Float32Array.from(a).sort(); return b[Math.min(b.length - 1, Math.floor(f * b.length))] || 0; };
  const lo = new THREE.Vector3(q(xs, 0.04), q(ys, 0.04), q(zs, 0.02)), hi = new THREE.Vector3(q(xs, 0.96), q(ys, 0.96), q(zs, 0.98));
  for (const s of setups) { lo.min(s.pos); hi.max(s.pos); }
  lo.subScalar(1); hi.addScalar(1);
  return { lo, hi, center: lo.clone().add(hi).multiplyScalar(0.5), span: Math.max(8, hi.clone().sub(lo).length()) };
}
function buildMini() {
  const pad = 14, W = mc.width, H = mc.height, lo = siteFrame.lo, hi = siteFrame.hi, sx = hi.x - lo.x || 1, sy = hi.y - lo.y || 1;
  const k = Math.min((W - 2 * pad) / sx, (H - 2 * pad) / sy);
  miniXf = (x, y) => [pad + (x - lo.x) * k + ((W - 2 * pad) - sx * k) / 2, H - pad - (y - lo.y) * k - ((H - 2 * pad) - sy * k) / 2];
  const acc = new Float32Array(W * H);
  for (const c of cells) { const n = Math.min(c.count, 60000), p = c.pos;
    for (let i = 0; i < n; i++) { const [x, y] = miniXf(p[i * 3], p[i * 3 + 1]); const xi = x | 0, yi = y | 0; if (xi >= 0 && yi >= 0 && xi < W && yi < H) acc[yi * W + xi]++; } }
  let mx = 0; for (const v of acc) mx = Math.max(mx, v);
  const img = mctx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) { const v = acc[i] ? 70 + 185 * Math.min(1, Math.sqrt(acc[i] / (mx * 0.2))) : 0; img.data.set([v, v, v, acc[i] ? 255 : 0], i * 4); }
  miniBase = img;
}
function drawMini() {
  if (!miniBase) return;
  mctx.clearRect(0, 0, mc.width, mc.height); mctx.putImageData(miniBase, 0, 0);
  for (const s of setups) { const [x, y] = miniXf(s.pos.x, s.pos.y);
    mctx.beginPath(); mctx.arc(x, y, s === cur ? 7 : 5, 0, Math.PI * 2); mctx.fillStyle = s === cur ? '#f2b01e' : (s.warn ? '#e5534b' : '#3fbf7f'); mctx.fill(); }
  if (mode === 'walk' && cur) { const [x, y] = miniXf(cur.pos.x, cur.pos.y), half = camera.fov * Math.PI / 360 * camera.aspect;
    mctx.beginPath(); mctx.moveTo(x, y); mctx.arc(x, y, 34, -look.yaw - half, -look.yaw + half); mctx.closePath(); mctx.fillStyle = 'rgba(242,176,30,.3)'; mctx.fill(); }
}
mc.addEventListener('click', (e) => {
  const b = mc.getBoundingClientRect(), x = (e.clientX - b.left) * mc.width / b.width, y = (e.clientY - b.top) * mc.height / b.height;
  let best = null, bd = 1e9; for (const s of setups) { const [sx, sy] = miniXf(s.pos.x, s.pos.y), d = Math.hypot(sx - x, sy - y); if (d < bd) { bd = d; best = s; } }
  if (best && bd < 24) goTo(best);
});

// ---------------------------------------------------------------- UI
function toast(t) { const el = $('toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => (el.style.display = 'none'), 1800); }
function refreshUI() {
  $('bOverview').classList.toggle('on', mode === 'overview'); $('bWalk').classList.toggle('on', mode === 'walk');
  $('bMeasure').classList.toggle('on', tool === 'dist'); $('bPoint').classList.toggle('on', tool === 'point'); $('bPts').classList.toggle('on', showPts);
  for (const s of setups) s.el.classList.toggle('cur', s === cur && mode === 'walk');
  $('sSetup').innerHTML = (mode === 'walk' && cur) ? `Setup <b>${esc(cur.name)}</b>` : `<b>${setups.length}</b> setups · click one to enter`;
  const notes = [];
  if (mode === 'walk' && cur && cur.warn) notes.push('⚠ low image-alignment score on this setup – verify');
  $('sNote').textContent = notes.join(' · ');
  canvas.style.cursor = tool ? 'crosshair' : 'default';
  renderMeasures(); invalidate();
}
function setTool(t) { tool = tool === t ? null : t; if (measA) { measGroup.remove(measA.mark); measA = null; } if (tool && mode !== 'walk') goTo(cur || setups[0]); refreshUI(); }
$('bOverview').onclick = toOverview;
$('bWalk').onclick = () => goTo(cur || setups[0]);
$('bMeasure').onclick = () => setTool('dist');
$('bPoint').onclick = () => setTool('point');
$('bPts').onclick = () => { showPts = !showPts; refreshUI(); };
$('bClear').onclick = () => { for (const m of measures) measGroup.remove(m.g); measures.length = 0; renderMeasures(); invalidate(); };
$('bCopy').onclick = async () => { try { await navigator.clipboard.writeText(measuresCSV()); toast('Measurements copied as CSV'); } catch { toast('Copy not allowed here'); } };
$('units').onchange = (e) => { units = e.target.value; renderMeasures(); };
$('bSet').onclick = () => { const s = $('settings'); s.style.display = s.style.display === 'block' ? 'none' : 'block'; };
$('budget').onchange = (e) => { budget = +e.target.value; updateLOD(true); invalidate(); };
$('psize').oninput = (e) => { ptMul = +e.target.value; ptsMat.uniforms.size.value = ptBase * ptMul; invalidate(); };
$('edl').onchange = (e) => { useEDL = e.target.checked; invalidate(); };
$('morph').onchange = (e) => { morph = e.target.checked; };
$('fov').oninput = (e) => { if (mode === 'walk') { camera.fov = +e.target.value; camera.updateProjectionMatrix(); invalidate(); } };
// inside an embed (e.g. Google Sites) full screen is usually blocked: open the walkthrough in its own tab instead
const EMBEDDED = (() => { try { return window.self !== window.top; } catch { return true; } })();
if (EMBEDDED && !APP) { $('bFull').title = 'Open in a new tab'; $('bFull').textContent = '⛶ Open'; $('bFull').classList.remove('hide-sm'); }
$('bFull').onclick = () => {
  if (EMBEDDED && !APP) { window.open(location.href, '_blank', 'noopener'); return; }
  document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
};
if (APP) { $('back').style.display = 'inline-block'; $('back').onclick = () => APP.goLibrary(); }
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  const k = e.key.toLowerCase();
  if (k === 'escape') { if (measA) { measGroup.remove(measA.mark); measA = null; invalidate(); } else if (tool) setTool(tool); }
  else if (k === 'o') toOverview(); else if (k === 'w') goTo(cur || setups[0]);
  else if (k === 'm') setTool('dist'); else if (k === 'k') setTool('point'); else if (k === 'p') $('bPts').onclick();
  else if (k === 'f') $('bFull').onclick();
  else if (k === 'arrowup') stepForward();
  else if (k === 'arrowleft' && mode === 'walk') { look.yaw += Math.PI / 8; applyLook(); }
  else if (k === 'arrowright' && mode === 'walk') { look.yaw -= Math.PI / 8; applyLook(); }
});

// ---------------------------------------------------------------- render loop (renders only when something changed)
function renderPointsTo(target, withEDL, keepBg) {
  updateLOD();
  ptsMat.uniforms.scale.value = renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan(camera.fov * Math.PI / 360));
  if (withEDL) {
    renderer.setRenderTarget(rtPts); renderer.setClearColor(BG, 1); renderer.clear(); renderer.render(pointsScene, camera);
    renderer.setRenderTarget(target);
    const s = renderer.getDrawingBufferSize(new THREE.Vector2());
    edlMat.uniforms.tColor.value = rtPts.texture; edlMat.uniforms.tDepth.value = rtPts.depthTexture;
    edlMat.uniforms.px.value.set(1 / s.x, 1 / s.y); edlMat.uniforms.near.value = camera.near; edlMat.uniforms.far.value = camera.far;
    edlMat.uniforms.keepBg.value = keepBg ? 1 : 0;
    renderer.render(edlScene, quadCam);
  } else {
    renderer.setRenderTarget(target); renderer.render(pointsScene, camera);
  }
}
function frame(now) {
  requestAnimationFrame(frame);
  if (anim) { anim.step(now); dirty = true; }
  if (mode === 'overview' && orbit.enabled) orbit.update();
  if (!dirty) return;
  dirty = false; window.__frames = (window.__frames || 0) + 1; const tf0 = performance.now();
  scaleDots();
  renderer.setClearColor(BG, 1);
  if (anim && anim.useMorph) {
    // smooth transition: both setups as depth meshes, cross-blended
    for (const [rt, sc, bg] of [[rtA, meshSceneA, bgSceneA], [rtB, meshSceneB, bgSceneB]]) {
      renderer.setRenderTarget(rt); renderer.clear(); renderer.render(bg, camera); renderer.clearDepth();
      renderer.render(pointsScene, camera); renderer.clearDepth(); renderer.render(sc, camera);
    }
    renderer.setRenderTarget(null); renderer.clear();
    mixMat.uniforms.a.value = rtA.texture; mixMat.uniforms.b.value = rtB.texture; mixMat.uniforms.k.value = anim.k;
    renderer.render(mixScene, quadCam);
  } else if (anim) {
    // entering from overview / no mesh: fly through the shaded cloud, fade the panorama in
    renderer.setRenderTarget(null); renderer.clear();
    renderPointsTo(null, useEDL, true);
    if (cur && tex(cur)) {
      sphere.material.uniforms.map.value = tex(cur); sphere.material.uniforms.Rinv.value.copy(cur.Rinv);
      sphere.material.uniforms.center.value.copy(cur.pos); sphere.position.copy(cur.pos); sphere.visible = true;
      sphere.material.uniforms.opacity.value = Math.max(0, (anim.k - 0.55) / 0.45);
      renderer.clearDepth(); renderer.render(panoScene, camera);
    }
  } else if (mode === 'overview') {
    renderer.setRenderTarget(null); renderer.clear();
    renderPointsTo(null, useEDL, true);
    renderer.render(overlayScene, camera);
  } else {
    renderer.setRenderTarget(null); renderer.clear();
    sphere.material.uniforms.opacity.value = 1;
    renderer.render(panoScene, camera);
    if (showPts) { renderer.clearDepth(); renderPointsTo(null, false, false); }
    renderer.clearDepth(); renderer.render(overlayScene, camera);
  }
  drawMini(); window.__lastFrameMs = performance.now() - tf0;
}

// ---------------------------------------------------------------- boot
async function boot() {
  const r = await fetch(BASE + 'manifest.json'); if (!r.ok) throw new Error('manifest.json not found');
  M = await r.json();
  if (M.format !== 'rcad-walkthrough/2') throw new Error('This package was made with an older converter. Please convert it again.');
  OFF = M.offset;
  document.title = M.title || document.title; $('tname').textContent = M.title || 'Scan Walkthrough';
  $('crs').textContent = M.crsLabel || 'coordinates as registered';
  units = M.displayUnits || 'm'; $('units').value = units;
  bbMin = new THREE.Vector3(...M.cloud.bboxMin); bbMax = new THREE.Vector3(...M.cloud.bboxMax);
  ptBase = Math.max(0.01, M.cloud.voxel * 1.1); ptsMat.uniforms.size.value = ptBase * ptMul;

  for (const sd of M.setups) {
    const R = new THREE.Matrix3(), q = sd.rotation;
    R.set(q[0][0], q[0][1], q[0][2], q[1][0], q[1][1], q[1][2], q[2][0], q[2][1], q[2][2]);
    const pos = new THREE.Vector3(sd.position[0] - OFF[0], sd.position[1] - OFF[1], sd.position[2] - OFF[2]);
    const M4 = new THREE.Matrix4().setFromMatrix3(R).setPosition(pos);
    const s = { ...sd, R, Rinv: R.clone().transpose(), pos, M4, floor: pos.clone().add(new THREE.Vector3(0, 0, sd.floorDz)),
      warn: sd.report && sd.report.alignment_score !== undefined && sd.report.alignment_score < 0.25 };
    const node = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 12), new THREE.MeshBasicMaterial({ color: s.warn ? 0xe5534b : 0x3fbf7f }));
    node.position.copy(pos); node.userData.setup = s; nodeGroup.add(node);
    const el = document.createElement('div'); el.className = 'setup';
    el.innerHTML = `<span class="dot ${s.warn ? 'warn' : ''}"></span><span>${esc(s.name)}</span>`;
    el.onclick = () => goTo(s); $('list').appendChild(el); s.el = el; setups.push(s);
  }

  const total = M.cloud.files.reduce((a, f) => a + f.bytes, 0);
  $('loadMsg').textContent = `Loading point cloud (${(total / 1e6).toFixed(0)} MB)…`;
  const res = await work({ kind: 'cloud', base: BASE, cloud: M.cloud }, (p) => { $('bar').firstElementChild.style.width = `${(p.loaded / p.total * 100).toFixed(0)}%`; });
  for (const c of res.cells) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(c.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(c.col, 3, true));
    const obj = new THREE.Points(g, ptsMat); obj.frustumCulled = false;
    pointsScene.add(obj);
    cells.push({ obj, pos: c.pos, count: c.count, box: new THREE.Box3(new THREE.Vector3(...c.min), new THREE.Vector3(...c.max)) });
    totalPts += c.count;
  }
  siteFrame = robustFrame(); buildMini(); resize(); toOverview();
  $('load').style.display = 'none';
  const deep = params.get('setup');
  if (deep) { const s = setups.find((x) => x.id === deep || x.name === deep); if (s) goTo(s); }
  // warm the first setup in the background
  if (setups[0]) { loadLo(setups[0]); loadDepth(setups[0]); }
}
boot().then(() => requestAnimationFrame(frame)).catch((err) => { $('loadMsg').textContent = 'Could not load walkthrough: ' + err.message; console.error(err); });

// test / embedding hooks
window.RCAD = {
  goTo: (id) => goTo(setups.find((s) => s.id === id || s.name === id)),
  look: (y, p) => { look.yaw = y * Math.PI / 180; look.pitch = p * Math.PI / 180; applyLook(); },
  pickCenter: () => { const p = pickWalk(new THREE.Vector2(0, 0)); return p ? toWorld(p) : null; },
  current: () => cur && cur.id, mode: () => mode, busy: () => !!anim, animK: () => (anim ? anim.k || 0 : -1), morphing: () => !!(anim && anim.useMorph),
  freezeTransition: (k) => { debugK = k; invalidate(); }, release: () => { debugK = null; invalidate(); },
  setPts: (v) => { showPts = v; refreshUI(); }, hiLoaded: () => !!(cur && cur.hi),
  setSphere: (v) => { sphere.visible = v; invalidate(); },
};
