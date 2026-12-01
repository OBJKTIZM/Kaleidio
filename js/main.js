import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { D, add, sub, mul, dot, cross, len, norm, lerp, angle2, FAMILIES, PANEL_NAMES, STOCK, anglesFor, computeGeometry } from './geometry.js';
import { EYE_FS, LOCAL_VS, WINDOW_FS, OBJECT_FS } from './shaders.js';
import { fmt, bounds, shift, toSVG, toDXF } from './drawing.js';

const V = a => new THREE.Vector3(a[0], a[1], a[2]);

// ---------- State ----------
const state = {
  family: 'octa', geom: 'exact', custom: null,
  cutW: [0, 0, 1], frontCorner: 2, rearSurface: 'flat', depth: 0.32, build: 'liquid',
  view: 'device', yaw: 0, pitch: 0, eyeU: 0, eyeV: 0, fov: 75,
  animate: true, finish: 'painted', panelMM: 200, thickMM: 3,
  slot: 'off', slotDepth: 0.62, slotMM: 3,
  rock: 'off', liquid: 'water', liquidN: null,   // liquidN: the sloshing surface normal, null when settled
};

function slotName() {
  const fam = FAMILIES[state.family];
  if (state.slot === 'off') return '';
  if (state.slot === 'sphere') return 'Wire sphere';
  if (state.slot === 'solid') return `${describeCut().name} cage`;
  return `${fam.corner[+state.slot[1]]} cage`;
}

function describeCut() {
  const fam = FAMILIES[state.family], w = state.cutW, eps = 1e-9;
  if (state.rearSurface === 'sphere') return { name: 'Sphere', faces: `${fam.order} curved triangles` };
  const zero = w.map(x => Math.abs(x) < eps);
  const nz = zero.filter(Boolean).length;
  if (w.some(x => x < -eps)) {
    // Points stick out along the edge the cut reaches farthest, and sink along the nearest one.
    const r = G.rearDist, out = r.indexOf(Math.max(...r)), inn = r.indexOf(Math.min(...r));
    const count = m => fam.order / (2 * fam.folds[m]);
    const star = m => `${count(m)}-point star ${fam.corner[m].toLowerCase()}`;
    const name = out > 0 ? star(out) : inn > 0 ? `Reverse ${star(inn)}` : 'Star';
    const alt = out > 0 && inn > 0 ? ` · also reads as reverse ${star(inn)}` : '';
    return { name: name[0].toUpperCase() + name.slice(1), faces: `${fam.order} facets, non-convex${alt}` };
  }
  if (nz === 2) {
    const m = zero.indexOf(false), f = fam.folds[m];
    return { name: fam.corner[m], faces: `${fam.order / (2 * f)} faces × ${2 * f} triangles` };
  }
  if (nz === 1) {
    const key = [0, 1, 2].filter(i => !zero[i]).join('');
    return { name: fam.arc[key], faces: `${fam.order / 2} faces × 2 triangles` };
  }
  return { name: fam.inside, faces: `${fam.order} faces × 1 triangle` };
}

// ---------- Renderer ----------
const stage = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
stage.prepend(renderer.domElement);
const canvas = renderer.domElement;

const whiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
whiteTex.needsUpdate = true;
// Liquid waves: slope in RG, height in B (128 = flat), over the same uv square as the object
const WN = 64, WAVE_MM = 6, KNEE = WAVE_MM / 2;   // grid size; height range ±6 mm
const grid = () => new Float32Array(WN * WN);
const wave = {
  cur: grid(), prev: grid(), next: grid(), ext: grid(),       // heights in mm; ext runs on past the walls for the texture
  mask: new Uint8Array(WN * WN), known: new Uint8Array(WN * WN),
  wide: grid(), corner: grid(),                                // how hard the walls push; nearness to a sharp corner
  pix: new Uint8Array(WN * WN * 4).fill(128),
};
const waveTex = new THREE.DataTexture(wave.pix, WN, WN);
waveTex.magFilter = waveTex.minFilter = THREE.LinearFilter;
waveTex.needsUpdate = true;

const v3u = () => ({ value: new THREE.Vector3() });
const v3 = () => new THREE.Vector3();
// Raw hex straight into the shader, like its other literal colours (no colour management).
const hexVec = (hex, out = new THREE.Vector3()) => {
  const h = parseInt(hex.slice(1), 16);
  return out.set((h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255);
};
const shared = {
  uN: { value: Array.from({ length: 5 }, () => new THREE.Vector3()) },
  uC: { value: [0, 0, 0, 0, 0] },
  uRearSphere: { value: 0 }, uRearR: { value: 1 },
  uRearO: v3u(), uRearU: v3u(), uRearV: v3u(), uRearN: v3u(), uRearS: { value: 1 }, uRearD: { value: 1 },
  uFrontO: v3u(), uFrontU: v3u(), uFrontV: v3u(), uFrontS: { value: 1 },
  uTime: { value: 0 }, uRefl: { value: 0.75 }, uSeams: { value: 1 }, uMaxRefl: { value: 15 },
  uObject: { value: 0 }, uFront: { value: 1 }, uView: { value: 0 },
  uImg: { value: whiteTex }, uImgAspect: { value: 1 },
  uEdgeCol: { value: hexVec('#1f4fd8') }, uEdgeW: { value: 0.012 }, uEdgeMask: { value: new THREE.Vector3(1, 1, 1) },
  uSlotN: { value: [v3(), v3(), v3()] }, uSlotC: { value: [0, 0, 0] }, uSlotMask: { value: v3() },
  uSlotCol: { value: hexVec('#ffb02e') }, uSlotSphere: { value: 0 }, uSlotDome: { value: 1 }, uSlotR: { value: 1 }, uSlotHW: { value: 0.01 },
  uLiquid: { value: 0 }, uLiquidCol: { value: hexVec('#1aa7a0') }, uWave: { value: waveTex }, uWaveH: { value: 0 }, uMM: { value: 0.005 },
};

// Eyepiece scene: one full-screen quad
const eyeUniforms = { ...shared, uRes: { value: new THREE.Vector2() }, uEye: v3u(), uFw: v3u(),
  uRight: v3u(), uUp: v3u(), uTanHalf: { value: 1 } };
const eyeScene = new THREE.Scene();
const eyeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: eyeUniforms, fragmentShader: EYE_FS,
  vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0., 1.); }',
}));
quad.frustumCulled = false;
eyeScene.add(quad);

// Device scene: studio set
const devScene = new THREE.Scene();
devScene.background = new THREE.Color('#e7e4df');
devScene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(renderer), 0.04).texture;
const devCam = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
devCam.position.set(1.5, 0.75, 1.35);
const controls = new OrbitControls(devCam, canvas);
controls.enableDamping = true;
controls.autoRotateSpeed = 1.2;
controls.enabled = false;

// Locked view: a second camera fixed to the device, so the free orbit camera is left untouched
const lockCam = new THREE.PerspectiveCamera(45, 1, 0.005, 50);
const LOCK_FOV = 45;
const lock = { on: false, t: 0, yaw: 0, pitch: 0, zoom: 1 };   // t: 0 = free camera, 1 = locked

const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(0.8, 2.2, 1.2);
devScene.add(sun);
// The panels taper downward, away from the sun, so a light over the viewer's left shoulder keeps their form readable.
const fill = new THREE.DirectionalLight(0xffffff, 1.1);
devScene.add(fill, fill.target);

const device = new THREE.Group();
devScene.add(device);

const windowUniforms = { ...shared, uCamLocal: v3u() };
const MAT = {
  painted: new THREE.MeshPhysicalMaterial({ color: '#42454b', roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.25, side: THREE.DoubleSide }),
  mirror: new THREE.MeshStandardMaterial({ color: '#c9ccce', metalness: 1, roughness: 0.06, side: THREE.DoubleSide }),
  inner: new THREE.MeshStandardMaterial({ color: '#d8dadb', metalness: 1, roughness: 0.02, side: THREE.DoubleSide }),
  edge: new THREE.MeshPhysicalMaterial({ color: '#9fd3bf', roughness: 0.15, metalness: 0, clearcoat: 1, side: THREE.DoubleSide }),
  joint: new THREE.MeshStandardMaterial({ color: '#83878e', roughness: 0.65, side: THREE.DoubleSide }),
  rim: new THREE.MeshStandardMaterial({ color: '#b9b3a8', metalness: 1, roughness: 0.32, side: THREE.DoubleSide }),
  window: new THREE.ShaderMaterial({ uniforms: windowUniforms, vertexShader: LOCAL_VS, fragmentShader: WINDOW_FS, side: THREE.DoubleSide }),
  object: new THREE.ShaderMaterial({ uniforms: { ...shared }, vertexShader: LOCAL_VS, fragmentShader: OBJECT_FS, side: THREE.DoubleSide }),
  slot: new THREE.MeshBasicMaterial({ color: '#ffb02e', toneMapped: false, side: THREE.DoubleSide }),
};

let G = null, statsTimer = 0, framed = false;
const t0 = performance.now();

// ---------- Device mesh ----------
function geo(tris) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(2), 3));
  g.computeVertexNormals();
  return g;
}
const quadTris = (a, b, c, d) => [[a, b, c], [a, c, d]];

function mmPerUnit() {
  return state.panelMM / Math.max(...G.frontDist.map((f, i) => f - G.panelRearDist[i]));
}

// Triangle (or spherical cap) filling the rear cut, front face toward the chamber.
function cutSurfaceTris() {
  const N = G.sphere ? 24 : 1, tris = [];
  const pt = (i, j) => {
    const w = [i / N, j / N, 1 - (i + j) / N];
    return G.sphere
      ? mul(norm(add(add(mul(G.E[0], w[0]), mul(G.E[1], w[1])), mul(G.E[2], w[2]))), G.sphereR)
      : add(add(mul(G.rearPts[0], w[0]), mul(G.rearPts[1], w[1])), mul(G.rearPts[2], w[2]));
  };
  for (let i = 0; i < N; i++) for (let j = 0; j < N - i; j++) {
    tris.push([pt(i, j), pt(i + 1, j), pt(i, j + 1)]);
    if (i + j < N - 1) tris.push([pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1)]);
  }
  const [a, b, c] = tris[0];
  if (dot(cross(sub(b, a), sub(c, a)), G.axis) < 0) tris.forEach(t => t.reverse());
  return tris;
}

// Is p (on mirror k) on that panel's glass: inside the wedge, behind the front, past the panel's rear end?
function onPanel(k, p) {
  if (G.mirrors.some((m, o) => o !== k && dot(m, p) < -1e-9)) return false;
  if (dot(G.fp.n, p) > G.fp.d + 1e-9) return false;
  if (G.plate) return dot(G.axis, p) >= STOCK;
  return G.sphere ? len(p) >= G.sphereR - 1e-9 : dot(G.rp.n, p) >= G.rp.d - 1e-9;
}

// The slot's two outlines on panel k as 3D polylines, clipped to the panel; null if it misses the panel.
function slotCurves(k) {
  const S = G.slot;
  if (!S || !S.planes[k].on) return null;
  const [i, j] = G.pairs[k], m = G.mirrors[k], reach = 2 * Math.max(...G.frontDist);
  const curve = off => {
    let at;
    if (S.sphere) at = s => mul(norm(lerp(G.E[i], G.E[j], s)), S.r + off);
    else {
      const P = S.planes[k], u = norm(cross(m, P.n)), base = mul(P.n, P.c + off);
      at = s => add(base, mul(u, (2 * s - 1) * reach));
    }
    const M = 400, ins = q => onPanel(k, at(q));
    let q0 = -1, q1 = -1;
    for (let q = 0; q <= M; q++) if (ins(q / M)) { if (q0 < 0) q0 = q; q1 = q; }
    if (q0 < 0 || q1 === q0) return null;
    const edge = (a, b) => {   // bisect between an inside sample a and an outside sample b
      for (let n = 0; n < 40; n++) { const c = (a + b) / 2; if (ins(c)) a = c; else b = c; }
      return a;
    };
    const s0 = q0 > 0 ? edge(q0 / M, (q0 - 1) / M) : 0, s1 = q1 < M ? edge(q1 / M, (q1 + 1) / M) : 1;
    return Array.from({ length: 65 }, (_, q) => at(s0 + (s1 - s0) * q / 64));
  };
  const a = curve(-S.hw), b = curve(S.hw);
  return a && b ? [a, b] : null;
}

// Point on panel k → that panel's flat frame (apex at origin, first edge along +x).
function panel2D(k, p) {
  const [i, j] = G.pairs[k], g = dot(G.E[i], G.E[j]), th = Math.acos(g);
  const pi = dot(p, G.E[i]), pj = dot(p, G.E[j]);
  const a = (pi - g * pj) / (1 - g * g), b = (pj - g * pi) / (1 - g * g);
  return [a + b * Math.cos(th), b * Math.sin(th)];
}

function slotPrims2D(k) {
  const c = slotCurves(k);
  if (!c) return [];
  const [A, B] = c.map(cv => cv.map(p => panel2D(k, p)));
  const prims = [], last = A.length - 1;
  if (G.slot.sphere) {
    const ang = q => Math.atan2(q[1], q[0]) / D;
    [A, B].forEach(cv => prims.push({ t: 'arc', c: [0, 0], r: Math.hypot(...cv[0]), a0: ang(cv[0]), a1: ang(cv[last]), layer: 'SLOT' }));
  } else [A, B].forEach(cv => prims.push({ t: 'line', a: cv[0], b: cv[last], layer: 'SLOT' }));
  prims.push({ t: 'line', a: A[0], b: B[0], layer: 'SLOT' }, { t: 'line', a: A[last], b: B[last], layer: 'SLOT' });
  return prims;
}

// Where the slot centreline crosses panel k: distance from the apex along each side, and the angle it meets them at.
function slotSpec(k) {
  const S = G.slot;
  if (!S || !S.planes[k].on || !slotCurves(k)) return null;
  const [i, j] = G.pairs[k];
  if (S.sphere) return { along: [S.r, S.r], meet: [90, 90] };
  const P = S.planes[k], u = norm(cross(G.mirrors[k], P.n));
  const t = e => { const v = dot(P.n, G.E[e]); return v > 1e-6 ? P.c / v : Infinity; };
  const ti = t(i), tj = t(j);
  if (!isFinite(ti) || !isFinite(tj)) {
    const meet = e => Math.acos(Math.abs(dot(u, G.E[e]))) / D;
    return { along: [ti, tj], meet: [meet(i), meet(j)] };
  }
  // corners of the triangle apex–Xi–Xj, measured on the apex side of the slot
  const Xi = mul(G.E[i], ti), Xj = mul(G.E[j], tj), ang = (o, a, b) => {
    const u1 = sub(a, o), v1 = sub(b, o);
    return Math.acos(dot(u1, v1) / (len(u1) * len(v1))) / D;
  };
  return { along: [ti, tj], meet: [ang(Xi, [0, 0, 0], Xj), ang(Xj, [0, 0, 0], Xi)] };
}

function buildDevice() {
  device.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  device.clear();
  const t = state.thickMM / mmPerUnit();
  const arcRear = G.sphere && !G.plate;
  const steps = arcRear ? 32 : 1;
  const rearAt = (i, j, s) => arcRear
    ? mul(norm(lerp(G.E[i], G.E[j], s)), G.sphereR)
    : lerp(G.panelRear[i], G.panelRear[j], s);

  const outer = [], inner = [], edges = [], joints = [];
  G.pairs.forEach(([i, j], k) => {
    const off = mul(G.mirrors[k], -t);   // glass sits outside the mirror plane
    for (let n = 0; n < steps; n++) {
      const s0 = n / steps, s1 = (n + 1) / steps;
      const r0 = rearAt(i, j, s0), r1 = rearAt(i, j, s1);
      const f0 = lerp(G.F[i], G.F[j], s0), f1 = lerp(G.F[i], G.F[j], s1);
      inner.push(...quadTris(r0, r1, f1, f0));
      outer.push(...quadTris(add(r0, off), add(r1, off), add(f1, off), add(f0, off)));
      edges.push(...quadTris(f0, f1, add(f1, off), add(f0, off)));
      edges.push(...quadTris(r0, r1, add(r1, off), add(r0, off)));
    }
  });
  // Fill the V-groove outside each joint (silicone bead)
  [[0, 0, 2], [1, 0, 1], [2, 1, 2]].forEach(([e, a, b]) => {
    const r = arcRear ? mul(G.E[e], G.sphereR) : G.panelRear[e], f = G.F[e];
    const oa = mul(G.mirrors[a], -t), ob = mul(G.mirrors[b], -t);
    joints.push(...quadTris(add(r, oa), add(f, oa), add(f, ob), add(r, ob)));
    joints.push([r, add(r, oa), add(r, ob)], [f, add(f, oa), add(f, ob)]);
  });

  const mesh = (g, m) => {
    const o = new THREE.Mesh(g, m);
    device.add(o); return o;
  };
  mesh(geo(outer), MAT[state.finish]).name = 'outer';
  mesh(geo(inner), MAT.inner);
  mesh(geo(edges), MAT.edge);
  mesh(geo(joints), MAT.joint);
  mesh(geo([G.F]), MAT.window);

  // Slots, seen lit from behind on the outside of the glass
  const slotTris = [];
  [0, 1, 2].forEach(k => {
    const c = slotCurves(k);
    if (!c) return;
    const off = mul(G.mirrors[k], -t - 0.0015);
    for (let q = 0; q < c[0].length - 1; q++)
      slotTris.push(...quadTris(add(c[0][q], off), add(c[0][q + 1], off), add(c[1][q + 1], off), add(c[1][q], off)));
  });
  if (slotTris.length) mesh(geo(slotTris), MAT.slot);

  if (G.liquid) {
    mesh(geo(cutSurfaceTris()), MAT.object);   // level surface
    const [a, b, c] = G.panelRear, cap = [[a, b, c]];
    if (dot(cross(sub(b, a), sub(c, a)), G.axis) > 0) cap[0].reverse();
    mesh(geo(cap), MAT.joint);   // sealed end of the stock
  } else if (G.plate) {
    mesh(geo(cutSurfaceTris()), MAT.object);   // the plate sits inside the mirror stock
  } else {
    // Object wheel just behind the rear opening
    const n = G.rp.n;
    const dw = Math.min(...G.rearPts.map(p => dot(p, n))) - 0.012;
    const c = add(sub(G.rearB.o, mul(n, dot(G.rearB.o, n))), mul(n, dw));
    const rw = 1.25 * Math.max(...G.rearPts.map(p => len(sub(sub(p, mul(n, dot(p, n) - dw)), c))));
    const depth = 0.03;
    const orient = new THREE.Matrix4().compose(V(c), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), V(n)), new THREE.Vector3(1, 1, 1));
    mesh(new THREE.CircleGeometry(rw, 96).applyMatrix4(orient), MAT.object);
    mesh(new THREE.CircleGeometry(rw, 96).translate(0, 0, -depth).applyMatrix4(orient), MAT.object);
    mesh(new THREE.CylinderGeometry(rw * 1.02, rw * 1.02, depth, 96, 1, true)
      .rotateX(Math.PI / 2).translate(0, 0, -depth / 2).applyMatrix4(orient), MAT.rim);
  }
  poseDevice();
}

// Rest the device on its widest panel, front end toward +X.
function poseDevice() {
  const area = k => {
    const [i, j] = G.pairs[k];
    return len(cross(sub(G.F[j], G.panelRear[i]), sub(G.F[i], G.panelRear[j])));
  };
  const k = [0, 1, 2].reduce((best, m) => area(m) > area(best) ? m : best, 0);
  // Liquid: held with its level surface horizontal, so the device tilts while the liquid stays flat.
  const Y = G.liquid ? G.up : G.mirrors[k];   // pose by true "up", so the liquid (not the device) sloshes
  const ref = G.liquid ? G.mirrors[k] : G.axis;
  const X = norm(sub(ref, mul(Y, dot(ref, Y))));
  const Z = cross(X, Y);
  device.position.set(0, 0, 0);
  device.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(X), V(Y), V(Z)).invert());
  device.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(device, true);
  const c = box.getCenter(new THREE.Vector3());
  device.position.set(-c.x, -box.min.y + 0.04, -c.z);
  device.updateMatrixWorld(true);
  const target = new THREE.Vector3(0, (box.max.y - box.min.y) / 2 + 0.04, 0);
  const offset = devCam.position.clone().sub(controls.target);
  controls.target.copy(target);
  if (!framed) {
    const r = box.getSize(new THREE.Vector3()).length();
    const dir = G.liquid ? new THREE.Vector3(0.8, 1.5, 0.7) : new THREE.Vector3(1.05, 0.5, 0.95);   // look down into a liquid tip
    devCam.position.copy(target).add(dir.normalize().multiplyScalar(r * 2.1 * Math.max(1, 1 / devCam.aspect)));   // fit narrow views too
    framed = stage.clientWidth > 0 && stage.clientHeight > 0;
  }
  else devCam.position.copy(target).add(offset);
}

// ---------- Flat panel shapes (shared by preview, tables and exports) ----------
// Each panel in its own plane: apex at origin, its first edge along +x, second edge at +apex angle.
function panelShape(k) {
  const [i, j] = G.pairs[k];
  const th = Math.acos(dot(G.E[i], G.E[j]));
  const P = (d, a) => [d * Math.cos(a), d * Math.sin(a)];
  const ri = G.panelRearDist[i], rj = G.panelRearDist[j], fi = G.frontDist[i], fj = G.frontDist[j];
  const pts = [P(ri, 0), P(rj, th), P(fj, th), P(fi, 0)];   // rear i, rear j, front j, front i
  const arc = G.sphere && !G.plate;
  const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  return {
    name: PANEL_NAMES[k], apex: th / D, pts, arc: arc ? { r: ri, a0: 0, a1: th / D } : null,
    corners: arc ? [90, 90, angle2(pts[1], pts[2], pts[3]), angle2(pts[2], pts[3], pts[0])]
      : [angle2(pts[3], pts[0], pts[1]), angle2(pts[0], pts[1], pts[2]), angle2(pts[1], pts[2], pts[3]), angle2(pts[2], pts[3], pts[0])],
    sides: [fi - ri, fj - rj], front: d2(pts[2], pts[3]), rear: arc ? ri * th : d2(pts[0], pts[1]),
  };
}

// The traced rear opening (= object plate when used), flat cuts only.
function cutTriangle(R = G.rearPts) {
  if (G.sphere) return null;
  const l = [len(sub(R[1], R[2])), len(sub(R[2], R[0])), len(sub(R[0], R[1]))];
  const ang = [0, 1, 2].map(i => {
    const u = sub(R[(i + 1) % 3], R[i]), v = sub(R[(i + 2) % 3], R[i]);
    return Math.acos(dot(u, v) / (len(u) * len(v))) / D;
  });
  // 2D: corner 0 at origin, corner 1 on +x
  const p2 = [[0, 0], [l[2], 0], [l[1] * Math.cos(ang[0] * D), l[1] * Math.sin(ang[0] * D)]];
  return { lengths: l, angles: ang, pts: p2 };
}

function panelPrims(k, scale, off, prims) {
  const s = panelShape(k);
  const P = p => [p[0] * scale + off[0], p[1] * scale + off[1]];
  const [r0, r1, f1, f0] = s.pts.map(P);
  prims.push({ t: 'line', a: r0, b: f0, layer: 'CUT' }, { t: 'line', a: r1, b: f1, layer: 'CUT' }, { t: 'line', a: f0, b: f1, layer: 'CUT' });
  if (s.arc) prims.push({ t: 'arc', c: P([0, 0]), r: s.arc.r * scale, a0: s.arc.a0, a1: s.arc.a1, layer: 'CUT' });
  else prims.push({ t: 'line', a: r0, b: r1, layer: 'CUT' });
  slotPrims2D(k).forEach(q => prims.push(q.t === 'arc'
    ? { ...q, c: P(q.c), r: q.r * scale }
    : { ...q, a: P(q.a), b: P(q.b) }));
  const cen = [(r0[0] + r1[0] + f0[0] + f1[0]) / 4, (r0[1] + r1[1] + f0[1] + f1[1]) / 4];
  const h = Math.max(2.5, Math.min(5, s.front * scale * 0.06));
  prims.push({ t: 'text', p: [cen[0], cen[1] + h * 0.8], h: h * 1.2, s: `Panel ${s.name}`, layer: 'NOTES' });
  prims.push({ t: 'text', p: [cen[0], cen[1] - h * 0.8], h, s: `apex ${s.apex.toFixed(3)}°`, layer: 'NOTES' });
  [r0, r1, f1, f0].forEach((p, m) => {
    const q = [p[0] + (cen[0] - p[0]) * 0.22, p[1] + (cen[1] - p[1]) * 0.22];
    prims.push({ t: 'text', p: q, h: h * 0.8, s: `${s.corners[m].toFixed(2)}°`, layer: 'NOTES' });
  });
  const mid = (a, b, lab) => {
    const q = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    prims.push({ t: 'text', p: [q[0] + (cen[0] - q[0]) * 0.18, q[1] + (cen[1] - q[1]) * 0.18], h: h * 0.75, s: lab, layer: 'NOTES' });
  };
  mid(r0, f0, `${fmt(s.sides[0] * scale)}`); mid(r1, f1, `${fmt(s.sides[1] * scale)}`);
  mid(f0, f1, `${fmt(s.front * scale)}`); mid(r0, r1, `${fmt(s.rear * scale)}${s.arc ? ' arc' : ''}`);
}

function unfoldedPrims(scale, textH = 5) {
  const prims = [], seq = [0, 1, 2, 0], phis = [0];
  G.pairs.forEach(([i, j]) => phis.push(phis[phis.length - 1] + Math.acos(dot(G.E[i], G.E[j]))));
  const rot = Math.PI - phis[3] / 2;   // bisector points left, apex on the right like the patent's Fig. 8
  const P = (d, a) => [d * scale * Math.cos(a + rot), d * scale * Math.sin(a + rot)];
  for (let m = 0; m < 4; m++) {
    const e = seq[m], a = phis[m];
    prims.push({ t: 'line', a: P(0, a), b: P(G.panelRearDist[e], a), layer: 'REF' });
    prims.push({ t: 'line', a: P(G.panelRearDist[e], a), b: P(G.frontDist[e], a), layer: 'CUT' });
  }
  const arcRear = G.sphere && !G.plate;
  G.pairs.forEach(([i, j], m) => {
    prims.push({ t: 'line', a: P(G.frontDist[i], phis[m]), b: P(G.frontDist[j], phis[m + 1]), layer: 'CUT' });
    if (arcRear) prims.push({ t: 'arc', c: P(0, 0), r: G.sphereR * scale, a0: (phis[m] + rot) / D, a1: (phis[m + 1] + rot) / D, layer: 'CUT' });
    else prims.push({ t: 'line', a: P(G.panelRearDist[i], phis[m]), b: P(G.panelRearDist[j], phis[m + 1]), layer: 'CUT' });
    if (G.plate) {
      if (G.sphere) prims.push({ t: 'arc', c: P(0, 0), r: G.sphereR * scale, a0: (phis[m] + rot) / D, a1: (phis[m + 1] + rot) / D, layer: 'PLATE' });
      else prims.push({ t: 'line', a: P(G.rearDist[i], phis[m]), b: P(G.rearDist[j], phis[m + 1]), layer: 'PLATE' });
    }
    slotPrims2D(m).forEach(q => {
      const pol = v => P(Math.hypot(v[0], v[1]), Math.atan2(v[1], v[0]) + phis[m]);
      prims.push(q.t === 'arc'
        ? { ...q, c: P(0, 0), r: q.r * scale, a0: q.a0 + (phis[m] + rot) / D, a1: q.a1 + (phis[m] + rot) / D }
        : { ...q, a: pol(q.a), b: pol(q.b) });
    });
    const am = (phis[m] + phis[m + 1]) / 2, dm = (G.panelRearDist[i] + G.frontDist[i] + G.panelRearDist[j] + G.frontDist[j]) / 4;
    const c = P(dm, am), h = textH;
    prims.push({ t: 'text', p: [c[0], c[1] + h * 0.6], h: h * 1.1, s: PANEL_NAMES[m], layer: 'NOTES' });
    prims.push({ t: 'text', p: [c[0], c[1] - h * 0.9], h: h * 0.8, s: `${(Math.acos(dot(G.E[i], G.E[j])) / D).toFixed(2)}°`, layer: 'NOTES' });
  });
  prims.push({ t: 'dot', c: P(0, 0), layer: 'CUT' });
  return prims;
}

// Full-size template sheet in mm.
function templatePrims() {
  const k = mmPerUnit(), gap = 20, all = [];
  let x = 0, top = 0;
  for (let m = 0; m < 3; m++) {
    const p = []; panelPrims(m, k, [0, 0], p);
    const b = bounds(p);
    all.push(...shift(p, x - b[0], -b[1]));
    x += b[2] - b[0] + gap; top = Math.max(top, b[3] - b[1]);
  }
  const tri = G.liquid ? cutTriangle(G.panelRear) : G.plate ? cutTriangle() : null;
  if (tri) {
    const pts = tri.pts.map(q => [q[0] * k, q[1] * k]), p = [];
    for (let i = 0; i < 3; i++) p.push({ t: 'line', a: pts[i], b: pts[(i + 1) % 3], layer: 'CUT' });
    const c = [(pts[0][0] + pts[1][0] + pts[2][0]) / 3, (pts[0][1] + pts[1][1] + pts[2][1]) / 3];
    const h = Math.max(2.5, Math.min(5, tri.lengths[0] * k * 0.06));
    p.push({ t: 'text', p: [c[0], c[1] + h], h: h * 1.2, s: G.liquid ? 'Sealed end cap' : 'Object plate', layer: 'NOTES' });
    pts.forEach((q, i) => p.push({ t: 'text', p: [q[0] + (c[0] - q[0]) * 0.3, q[1] + (c[1] - q[1]) * 0.3], h: h * 0.8, s: `${tri.angles[i].toFixed(2)}°`, layer: 'NOTES' }));
    for (let i = 0; i < 3; i++) {
      const a = pts[(i + 1) % 3], bb = pts[(i + 2) % 3], q = [(a[0] + bb[0]) / 2, (a[1] + bb[1]) / 2];
      p.push({ t: 'text', p: [q[0] + (c[0] - q[0]) * 0.2, q[1] + (c[1] - q[1]) * 0.2], h: h * 0.75, s: fmt(tri.lengths[i] * k), layer: 'NOTES' });
    }
    const b = bounds(p);
    all.push(...shift(p, x - b[0], -b[1]));
    top = Math.max(top, b[3] - b[1]);
  }
  const u = unfoldedPrims(k), ub = bounds(u);
  all.push(...shift(u, -ub[0], -ub[3] - gap * 2));
  const cut = describeCut();
  const title = `Kaleidio · ${G.fam.label} mirrors · ${cut.name} · ${state.geom === 'exact' ? 'exact' : state.geom} angles · ${G.liquid ? 'liquid-tilt build' : G.plate ? 'object-plate build' : 'cut-panel build'} · mm`;
  all.push({ t: 'text', p: [ub[2] - ub[0] > 0 ? (ub[2] - ub[0]) / 2 : 100, top + 14], h: 6, s: title, layer: 'NOTES' });
  if (G.slot) all.push({ t: 'text', p: [ub[2] - ub[0] > 0 ? (ub[2] - ub[0]) / 2 : 100, top + 6], h: 4, layer: 'NOTES',
    s: `SLOT (${slotName()}, ${state.slotMM} mm): strip the mirror backing inside the outline, or cut it out of acrylic. Cutting glass through would split the panel.` });
  return all;
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const fileBase = () => `kaleidio-${state.family}-${describeCut().name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${state.panelMM}mm`;

// ---------- Cut pad ----------
const PAD = [[72, 192], [228, 192], [150, 52]];   // E1, E2, E3
const padSvg = document.getElementById('pad');
function padPoint(w) {
  const s = w[0] + w[1] + w[2];
  return [0, 1].map(c => (w[0] * PAD[0][c] + w[1] * PAD[1][c] + w[2] * PAD[2][c]) / s);
}
function baryOf(p) {
  const [a, b, c] = PAD;
  const v0 = [b[0] - a[0], b[1] - a[1]], v1 = [c[0] - a[0], c[1] - a[1]], v2 = [p[0] - a[0], p[1] - a[1]];
  const d00 = v0[0] * v0[0] + v0[1] * v0[1], d01 = v0[0] * v1[0] + v0[1] * v1[1], d11 = v1[0] * v1[0] + v1[1] * v1[1];
  const d20 = v2[0] * v0[0] + v2[1] * v0[1], d21 = v2[0] * v1[0] + v2[1] * v1[1], den = d00 * d11 - d01 * d01;
  const v = (d11 * d20 - d01 * d21) / den, w = (d00 * d21 - d01 * d20) / den;
  return [1 - v - w, v, w];
}
function snap(p) {
  for (let m = 0; m < 3; m++) if (Math.hypot(p[0] - PAD[m][0], p[1] - PAD[m][1]) < 12) return [0, 1, 2].map(i => i === m ? 1 : 0);
  const w = baryOf(p);
  for (let m = 0; m < 3; m++) {
    const [a, b] = [PAD[(m + 1) % 3], PAD[(m + 2) % 3]];
    const h = Math.abs((b[0] - a[0]) * (PAD[m][1] - a[1]) - (b[1] - a[1]) * (PAD[m][0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
    const others = [0, 1, 2].filter(i => i !== m);
    if (Math.abs(w[m]) * h < 6 && others.every(i => w[i] >= 0)) {
      const s = w[others[0]] + w[others[1]];
      return [0, 1, 2].map(i => i === m ? 0 : w[i] / s);
    }
  }
  return w;
}
function drawPad() {
  const fam = FAMILIES[state.family];
  const [A, B, C] = PAD;
  const short = n => n.replace('Rhombic ', 'Rh. ').replace(' (turned)', ' ↻');
  const lab = (p, t, sub, dy) => `<text x="${p[0]}" y="${p[1] + dy}" fill="#e4e2dd" font-size="12" text-anchor="middle">${short(t)}</text>
    <text x="${p[0]}" y="${p[1] + dy + 12}" fill="#8d8a85" font-size="10" text-anchor="middle">${sub}</text>`;
  const sphere = state.rearSurface === 'sphere';
  const dot = sphere ? '' : (() => { const p = padPoint(state.cutW); return `<circle cx="${p[0]}" cy="${p[1]}" r="7" fill="#ee1b4e" stroke="#fff" stroke-width="2"/>`; })();
  padSvg.innerHTML = `
    <rect x="0" y="0" width="300" height="228" fill="#101014"/>
    <text x="8" y="16" fill="#5c5a57" font-size="10">${state.build === 'liquid' ? 'dot = which way is up' : 'outside = stars'}</text>
    <polygon points="${A} ${B} ${C}" fill="${sphere ? '#141418' : '#1c1c24'}" stroke="#3a3a46" stroke-width="1.5"/>
    ${lab(A, fam.corner[0], '2-fold · 90°', 18)}
    ${lab(B, fam.corner[1], '3-fold · 60°', 18)}
    ${lab(C, fam.corner[2], `${fam.n}-fold · ${(180 / fam.n).toFixed(0)}°`, -22)}
    ${dot}`;
  // shape chips
  const chips = document.getElementById('chips');
  chips.innerHTML = fam.corner.map((n, m) => `<button data-m="${m}" class="${!sphere && state.cutW[m] === 1 ? 'on' : ''}">${n}</button>`).join('') +
    (state.build === 'liquid' ? '' : `<button data-m="sphere" class="${sphere ? 'on' : ''}">Sphere</button>`);
  chips.querySelectorAll('button').forEach(b => b.onclick = () => {
    if (b.dataset.m === 'sphere') { tryUpdate({ rearSurface: 'sphere' }); return; }
    const w = [0, 1, 2].map(i => i === +b.dataset.m ? 1 : 0);
    if (state.build === 'liquid') { stopRock(); tiltTo(w); return; }
    if (state.rearSurface === 'sphere') state.rearSurface = 'flat';
    tryUpdate({ cutW: w, rearSurface: 'flat' });
  });
  const d = describeCut();
  document.getElementById('shapeName').textContent = d.name;
  document.getElementById('shapeFaces').textContent = d.faces;
  document.querySelector('#shapeTag b').textContent = d.name;
  document.querySelector('#shapeTag span').textContent = `${fam.label} · ${d.faces}` + (G.slot ? ` · + ${slotName().toLowerCase()}` : '');
}
let padDrag = false;
const padPos = e => { const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(padSvg.getScreenCTM().inverse()); return [pt.x, pt.y]; };
// Liquid only pools in the tip while "up" points inside the cone: keep the dot inside the triangle.
const padW = e => {
  const w = snap(padPos(e));
  if (state.build !== 'liquid') return w;
  const c = w.map(x => Math.max(0, x)), t = c[0] + c[1] + c[2];
  return c.map(x => x / t);
};
padSvg.addEventListener('pointerdown', e => {
  padDrag = true; padSvg.setPointerCapture(e.pointerId);
  stopRock(); tween = null;
  tryUpdate({ cutW: padW(e), rearSurface: 'flat' });
});
padSvg.addEventListener('pointermove', e => { if (padDrag) tryUpdate({ cutW: padW(e), rearSurface: 'flat' }); });
padSvg.addEventListener('pointerup', () => { padDrag = false; });

// ---------- Eyepiece camera ----------
function eyePos() {
  const b = G.frontB;
  return sub(add(add(b.o, mul(b.u, state.eyeU)), mul(b.v, state.eyeV)), mul(G.fp.n, 0.002));
}
function insideMirrors(p) { return G.mirrors.every(n => dot(n, p) > 0.012 * len(p)); }

function eyeCamera() {
  const eye = eyePos();
  const base = norm(mul(eye, -1));                  // look toward the apex
  let right = norm(cross(base, G.E[2]));            // keep the n-fold edge "up"
  let up = cross(right, base);
  const fw = add(mul(base, Math.cos(state.yaw)), mul(right, Math.sin(state.yaw)));
  right = norm(cross(fw, up));
  const fw2 = add(mul(fw, Math.cos(state.pitch)), mul(up, Math.sin(state.pitch)));
  up = cross(right, fw2);
  return { eye, fw: fw2, right, up, tanHalf: Math.tan(state.fov * D / 2) };
}

// ---------- Locked device camera ----------
// Outside the front opening, looking in at the apex, with the n-fold edge up as in the eyepiece.
// Worked out in the device's own frame, so it turns with the device.
function lockPose() {
  const c = G.frontB.o, base = norm(mul(c, -1));
  const right0 = norm(cross(base, G.E[2])), up0 = cross(right0, base);
  let fw = add(mul(base, Math.cos(lock.yaw)), mul(right0, Math.sin(lock.yaw)));
  const right = norm(cross(fw, up0));
  fw = add(mul(fw, Math.cos(lock.pitch)), mul(up0, Math.sin(lock.pitch)));
  const up = cross(right, fw);
  // Back off until the whole opening fits; zooming goes from there to just outside the opening.
  const tan = Math.tan(LOCK_FOV * D / 2) * 0.88, aspect = devCam.aspect;
  const fit = Math.max(...G.F.map(f => {
    const p = sub(f, c);
    return Math.max(Math.abs(dot(p, right)) / (tan * aspect), Math.abs(dot(p, up)) / tan) - dot(p, fw);
  }));
  const eye = sub(c, mul(fw, Math.max(0.03, fit * lock.zoom)));
  return { eye, fw, right, up, c };
}

function stepLock(dt) {
  lock.t = Math.max(0, Math.min(1, lock.t + (lock.on ? dt : -dt) / 0.7));
}

// Camera for this frame: the free one, the locked one, or a glide between them round the opening.
function deviceCamera() {
  if (lock.t <= 0) { if (!lock.on) controls.update(); return devCam; }
  const P = lockPose(), x = ease(lock.t);
  const c = device.localToWorld(V(P.c)), off = device.localToWorld(V(P.eye)).sub(c);
  const q = device.quaternion.clone().multiply(new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(V(P.right), V(P.up), V(mul(P.fw, -1)))));
  const from = devCam.position.clone().sub(c), r = from.length() + (off.length() - from.length()) * x;
  lockCam.position.copy(from.normalize().lerp(off.normalize(), x).normalize().multiplyScalar(r).add(c));
  lockCam.quaternion.copy(devCam.quaternion).slerp(q, x);
  lockCam.fov = devCam.fov + (LOCK_FOV - devCam.fov) * x;
  lockCam.aspect = devCam.aspect;
  lockCam.updateProjectionMatrix();
  return lockCam;
}

function updateShared() {
  G.N.forEach((n, i) => shared.uN.value[i].set(...n));
  shared.uC.value = G.C.slice();
  shared.uRearSphere.value = G.sphere ? 1 : 0;
  shared.uRearR.value = G.sphereR;
  shared.uRearN.value.set(...G.rp.n); shared.uRearD.value = G.rp.d;
  shared.uRearO.value.set(...G.rearB.o); shared.uRearU.value.set(...G.rearB.u);
  shared.uRearV.value.set(...G.rearB.v); shared.uRearS.value = G.rearB.s;
  shared.uFrontO.value.set(...G.frontB.o); shared.uFrontU.value.set(...G.frontB.u);
  shared.uFrontV.value.set(...G.frontB.v); shared.uFrontS.value = G.frontB.s;
  shared.uMaxRefl.value = G.fam.planes;
  shared.uLiquid.value = G.liquid ? 1 : 0; shared.uMM.value = 1 / G.mmK;
  // A window edge is a true edge of the solid only where its mirror creases the surface,
  // i.e. the cut normal is not in that mirror plane (otherwise the reflection is coplanar).
  const crease = G.mirrors.map(m => G.sphere || Math.abs(dot(m, G.rp.n)) > 1e-4 ? 1 : 0);
  const mask = state.edgeCrease ? crease : [1, 1, 1];
  shared.uEdgeMask.value.set(...mask);

  const S = G.slot;
  shared.uSlotMask.value.set(...[0, 1, 2].map(k => S && S.planes[k].on ? 1 : 0));
  if (S) {
    S.planes.forEach((P, k) => { shared.uSlotN.value[k].set(...P.n); shared.uSlotC.value[k] = P.c; });
    shared.uSlotSphere.value = S.sphere ? 1 : 0;
    shared.uSlotR.value = S.r;
    shared.uSlotHW.value = S.hw;
  }
}

// Apply a state change only if the resulting geometry is buildable.
function tryUpdate(patch) {
  if (['family', 'geom', 'custom', 'build'].some(k => k in patch)) { patch = { ...patch, liquidN: null }; resetLiquid(); }
  const next = { ...state, ...patch };
  const g = computeGeometry(next);
  const errEl = document.getElementById(g.kind === 'angles' ? 'geomErr' : 'cutErr');
  document.getElementById('geomErr').textContent = '';
  document.getElementById('cutErr').textContent = '';
  if (g.err) { errEl.textContent = g.err; return false; }
  Object.assign(state, patch);
  G = g;
  if (!insideMirrors(eyePos())) { state.eyeU = 0; state.eyeV = 0; }
  updateShared();
  buildDevice();
  drawPad();
  syncControls();
  updateTables();
  scheduleStats();
  return true;
}

// ---------- Liquid tilt animation ----------
let tween = null, rockT0 = 0, lastTables = 0;
const CORNER = m => [0, 1, 2].map(i => i === m ? 1 : 0);
const ease = x => x * x * (3 - 2 * x);
const rockPath = () => state.rock === 'all' ? [2, 1, 0, 2] : [+state.rock[0], +state.rock[1], +state.rock[0]];
function stopRock() { state.rock = 'off'; $('rock').value = 'off'; }
function tiltTo(w) { tween = { from: state.cutW.slice(), to: w, t0: performance.now(), dur: 1400 }; }

// Light per-frame update (no control rebuilds); tables refresh a few times a second.
function applyTilt(w) {
  const g = computeGeometry({ ...state, cutW: w });
  $('cutErr').textContent = g.err || '';
  if (g.err) return false;
  state.cutW = w; G = g;
  updateShared(); buildDevice(); drawPad();
  const now = performance.now();
  if (now - lastTables > 300) { lastTables = now; updateTables(); scheduleStats(); }
  return true;
}

function stepTilt(now) {
  if (tween) {
    const x = Math.min(1, (now - tween.t0) / tween.dur);
    const w = tween.from.map((f, i) => f + (tween.to[i] - f) * ease(x));
    if (!applyTilt(w) || x >= 1) { tween = null; updateTables(); }
    return;
  }
  if (state.build !== 'liquid' || state.rock === 'off' || now < rockT0) return;
  const path = rockPath(), legs = path.length - 1, u = (now - rockT0) / 2600;
  const leg = Math.floor(u) % legs, x = ease(Math.min(1, (u % 1) * 1.3));   // brief hold at each shape
  const a = CORNER(path[leg]), b = CORNER(path[leg + 1]);
  if (!applyTilt(a.map((f, i) => f + (b[i] - f) * x))) stopRock();
}

// ---------- Liquid dynamics ----------
// The surface's lowest slosh mode is a damped spring on its tilt (the liquid lags, overshoots, settles).
// Finer ripples run a wave equation on a grid over the surface triangle; the mirror walls reflect them
// (zero-slope edges), which is exactly what keeps the mirror images seamless.
const LIQUIDS = {
  water: { label: 'Water', zeta: 0.03, tau: 3, nu: 35, lap: 1 },
  oil: { label: 'Light oil', zeta: 0.09, tau: 0.9, nu: 40, lap: 0.8 },
  glycerin: { label: 'Glycerin', zeta: 0.45, tau: 0.25, nu: 62, lap: 0.5 },
};
const WAVE_SPEED = 160;   // mm/s, a gravity wave a few cm long
// Nobody holds a liquid perfectly still: a slow, smooth sway of the hand keeps it lapping.
const slosh = { n: null, v: [0, 0, 0], up: null, t: 0 };
const pokes = [];   // fingertips on the surface: { p: where, t: seconds since }
const POKE_MM = 1.2, POKE_S = 0.12;   // how deep and how long a poke presses

function resetLiquid() {
  slosh.n = null; slosh.v = [0, 0, 0]; slosh.up = null; pokes.length = 0;
  wave.cur.fill(0); wave.prev.fill(0); wave.next.fill(0); wave.pix.fill(128);
  waveTex.needsUpdate = true;
}

// Rebuild with the sloshing surface; skips a frame the geometry can't take (e.g. a wave over the front).
function applySlosh(n) {
  const g = computeGeometry({ ...state, liquidN: n });
  if (g.err) return;
  state.liquidN = n; G = g;
  updateShared(); buildDevice();
}

function stepLiquid(dt) {
  if (!G || !G.liquid) return;
  const P = LIQUIDS[state.liquid], up = G.up;
  if (!slosh.n) slosh.n = up.slice();
  // first slosh mode of a basin this wide and deep: ω² = g·k·tanh(k·h), k = π / width
  const W = 2 * G.rearB.s * G.mmK / 1000, H = G.rp.d * G.mmK / 1000, k = Math.PI / W;
  const w = Math.sqrt(9.81 * k * Math.tanh(k * H));
  const steps = Math.ceil(dt / 0.004), h = dt / steps;
  let acc = [0, 0, 0];
  for (let i = 0; i < steps; i++) {
    // a big jump of the shape pad would fling the liquid around: the further it lags, the more it's damped
    const zeta = Math.max(P.zeta, 0.9 * Math.min(1, len(sub(up, slosh.n)) / 0.31));
    acc = sub(mul(sub(up, slosh.n), w * w), mul(slosh.v, 2 * zeta * w));
    slosh.v = add(slosh.v, mul(acc, h));
    slosh.n = norm(add(slosh.n, mul(slosh.v, h)));
    slosh.v = sub(slosh.v, mul(slosh.n, dot(slosh.v, slosh.n)));
    // a real surface can't swing far as a flat sheet: past ~18° it breaks up, so cap the lag and bleed the swing
    const e = sub(slosh.n, up), lag = len(e);
    if (lag > 0.31) {
      slosh.n = norm(add(up, mul(e, 0.31 / lag)));
      const out = dot(slosh.v, e) / lag;
      if (out > 0) slosh.v = sub(slosh.v, mul(e, out / lag));
    }
  }
  // how fast the device is turning: its walls sweep through the liquid
  // (capped: a drag across the shape pad turns it far faster than a hand would)
  let turn = slosh.up ? mul(sub(up, slosh.up), 1 / dt) : [0, 0, 0];
  if (len(turn) > 0.8) turn = mul(turn, 0.8 / len(turn));
  slosh.up = up.slice();
  stepWaves(dt, acc, turn, P);
  if (len(sub(up, slosh.n)) > 2e-4 || len(slosh.v) > 2e-3) applySlosh(slosh.n);
  else if (state.liquidN) {   // settled: snap to level and refresh the numbers
    slosh.n = up.slice(); slosh.v = [0, 0, 0];
    applySlosh(null); updateTables(); scheduleStats();
  }
}

// Which grid cells lie on the surface triangle, and how close each is to a mirror.
function waveMask() {
  const B = G.rearB, N = WN, cellMM = 2 * B.s * G.mmK / N, { mask } = wave;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = j * N + i, x = (i + 0.5) / N * 2 - 1, y = (j + 0.5) / N * 2 - 1;
    const p = add(B.o, add(mul(B.u, x * B.s), mul(B.v, y * B.s)));
    const dWall = Math.min(...G.mirrors.map(n => dot(n, p))) * G.mmK / cellMM;   // in cells
    mask[c] = dWall >= 0 ? 1 : 0;
    if (!mask[c]) wave.cur[c] = wave.prev[c] = wave.next[c] = 0;
    wave.wide[c] = 0.25 + 0.75 * Math.exp(-dWall / 10);   // a broad push: long waves that live
    // waves pile into the window's sharp corners and ring there: extra friction where two walls meet
    const d2 = G.mirrors.map(n => dot(n, p)).sort((a, b) => a - b)[1] * G.mmK / cellMM;
    wave.corner[c] = Math.exp(-Math.max(0, d2) / 6);
  }
}

function stepWaves(dt, acc, turn, P) {
  const B = G.rearB, N = WN, cellMM = 2 * B.s * G.mmK / N;
  const { mask, wide, corner } = wave;
  waveMask();
  // As the surface swings, liquid piles up against the walls it swings toward: feed that in, strongest
  // along the mirrors, and let it run inward as long waves. The hand's sway adds a slow wandering push.
  const widthMM = B.s * G.mmK, t = slosh.t += dt, tau = 2 * Math.PI, sw = 0.015 * P.lap;
  const aU = 0.003 * dot(acc, B.u) + 0.15 * dot(turn, B.u) + sw * (Math.sin(tau * 0.43 * t) + 0.6 * Math.sin(tau * 0.71 * t + 1.3));
  const aV = 0.003 * dot(acc, B.v) + 0.15 * dot(turn, B.v) + sw * (Math.sin(tau * 0.37 * t + 2.1) + 0.6 * Math.sin(tau * 0.89 * t + 0.4));
  // a third of a cell per substep: with the viscosity term the explicit step goes unstable much past that
  const subs = Math.min(60, Math.ceil(WAVE_SPEED * dt / (0.35 * cellMM))), h = dt / subs;
  const C2 = (WAVE_SPEED * h / cellMM) ** 2, damp = Math.exp(-h / P.tau);
  // viscosity (mm²/s) damps short waves much faster than long ones, so the surface stays smooth
  const visc = Math.min(0.15, P.nu * h / cellMM ** 2);
  const press = pokeShapes(cellMM);
  let { cur, prev, next: nx } = wave, peak = 0;
  for (let s = 0; s < subs; s++) {
    const push = press.map(k => k.a * h * h * Math.max(0, Math.sin(Math.PI * (k.t + s * h) / POKE_S)) * (k.t + s * h < POKE_S));
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const c = j * N + i;
      if (!mask[c]) continue;
      const v = cur[c], u = v - prev[c];
      const nb = q => mask[q] ? cur[q] : v;   // outside → mirror the cell: zero slope at the wall
      const nu = q => mask[q] ? cur[q] - prev[q] : u;
      const lap = nb(c - 1) + nb(c + 1) + nb(c - N) + nb(c + N) - 4 * v;
      const lapU = nu(c - 1) + nu(c + 1) + nu(c - N) + nu(c + N) - 4 * u;
      let next = v + u * damp * (1 - 0.04 * corner[c]) + C2 * lap + visc * lapU;
      next += widthMM * h * (aU * ((i + 0.5) / N * 2 - 1) + aV * ((j + 0.5) / N * 2 - 1)) * wide[c] * (1 - 0.7 * corner[c]);
      for (let q = 0; q < press.length; q++) next -= push[q] * press[q].g[c];
      const big = Math.abs(next) - KNEE;   // soft limit past the knee: crests round off instead of flattening
      nx[c] = big > 0 ? Math.sign(next) * (KNEE + KNEE * Math.tanh(big / KNEE)) : next;
    }
    [prev, cur, nx] = [cur, nx, prev];
  }
  wave.cur = cur; wave.prev = prev; wave.next = nx;
  pokes.forEach(k => { k.t += dt; });
  while (pokes.length && pokes[0].t >= POKE_S) pokes.shift();
  // waves carry no net volume (the level plane already holds it): keep their mean at zero
  let sum = 0, cnt = 0;
  for (let c = 0; c < N * N; c++) if (mask[c]) { sum += cur[c]; cnt++; }
  if (cnt) {
    const m = sum / cnt, cl = v => Math.max(-WAVE_MM, Math.min(WAVE_MM, v));
    for (let c = 0; c < N * N; c++) if (mask[c]) { cur[c] = cl(cur[c] - m); prev[c] = cl(prev[c] - m); }
  }
  // Carry the surface a few cells past the walls (each outside cell takes its inside neighbours' mean), so
  // the texture's filtering doesn't drag the waterline toward zero along the grid's staircase edge.
  const ext = wave.ext, known = wave.known;
  for (let c = 0; c < N * N; c++) { ext[c] = mask[c] ? cur[c] : 0; known[c] = mask[c]; }
  for (let ring = 0; ring < 3; ring++) {
    const add = [];
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const c = j * N + i;
      if (known[c]) continue;
      let s = 0, n = 0;
      for (const q of [c - 1, c + 1, c - N, c + N]) if (known[q]) { s += ext[q]; n++; }
      if (n) add.push(c, s / n);
    }
    for (let a = 0; a < add.length; a += 2) { ext[add[a]] = add[a + 1]; known[add[a]] = 1; }
  }
  // pack slope and height for the shader
  const px = wave.pix, q8 = v => Math.max(0, Math.min(255, Math.round(128 + v * 127)));
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = j * N + i, o = c * 4;
    if (!known[c] || i === 0 || j === 0 || i === N - 1 || j === N - 1) { px[o] = px[o + 1] = px[o + 2] = 128; continue; }
    const v = ext[c], at = q => known[q] ? ext[q] : v;
    const sx = (at(c + 1) - at(c - 1)) / (2 * cellMM), sy = (at(c + N) - at(c - N)) / (2 * cellMM);
    if (mask[c]) peak = Math.max(peak, Math.abs(v));
    px[o] = q8(sx / 0.6); px[o + 1] = q8(sy / 0.6); px[o + 2] = q8(v / WAVE_MM);
  }
  waveTex.needsUpdate = true;
  shared.uWaveH.value = WAVE_MM / G.mmK;
}

// Each poke presses a soft dimple (never finer than the viscosity lets live), doubled by its reflections in
// the walls (within the surface) so it stays seamless where it's poked close to one.
function pokeShapes(cellMM) {
  const B = G.rearB, N = WN, sig = Math.max(2.5, Math.min(5, 0.12 * B.s * G.mmK));
  return pokes.map(({ p, t }) => {
    const g = grid();
    const images = G.mirrors.map(m => {
      const w = sub(m, mul(G.rp.n, dot(m, G.rp.n)));   // the wall's direction along the surface
      return sub(p, mul(w, 2 * dot(m, p) / dot(w, w)));
    });
    [p, ...images].forEach(q => {
      const d = sub(q, B.o), x = dot(d, B.u) * G.mmK, y = dot(d, B.v) * G.mmK;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const dx = (i + 0.5 - N / 2) * cellMM - x, dy = (j + 0.5 - N / 2) * cellMM - y;
        g[j * N + i] += Math.exp(-(dx * dx + dy * dy) / (2 * sig * sig));
      }
    });
    const top = Math.max(1, ...g);   // the images add up near a wall: press no deeper there
    for (let c = 0; c < N * N; c++) g[c] /= top;
    return { g, t, a: POKE_MM * (WAVE_SPEED / sig) ** 2 };   // the push that holds a dimple this deep against the wave's pull
  });
}

// Touch the liquid at p, a point on its surface.
function pokeLiquid(p) {
  pokes.push({ p, t: 0 });
  if (pokes.length > 6) pokes.shift();
}

// The point on the liquid seen at a canvas position, directly or in the mirrors; null if it isn't liquid.
function liquidAt(clientX, clientY) {
  if (!G || !G.liquid) return null;
  const r = canvas.getBoundingClientRect();
  const x = (clientX - r.left) / r.width * 2 - 1, y = 1 - (clientY - r.top) / r.height * 2;
  let ro, rd;
  if (state.view === 'eyepiece') {
    const cam = eyeCamera();
    ro = cam.eye;
    rd = norm(add(add(cam.fw, mul(cam.right, x * r.width / r.height * cam.tanHalf)), mul(cam.up, y * cam.tanHalf)));
  } else {
    const o = device.worldToLocal(viewCam.position.clone()).toArray();
    rd = norm(sub(device.worldToLocal(new THREE.Vector3(x, y, 0.5).unproject(viewCam)).toArray(), o));
    const t = (G.fp.d - dot(G.fp.n, o)) / dot(G.fp.n, rd);   // in through the front opening
    ro = add(o, mul(rd, t));
    if (!(t > 0) || dot(G.fp.n, rd) >= 0 || G.mirrors.some(m => dot(m, ro) < 0)) return null;
  }
  const hit = traceCPU(ro, rd);
  return hit.hit === 3 && shared.uRefl.value ** hit.b > 0.02 ? hit.p : null;   // not in mirrors too dim to show it
}

// A knock on the side: kick the slosh and set the liquid rocking against the walls.
function shakeLiquid() {
  if (!G || !G.liquid) return;
  const r = () => Math.random() * 2 - 1;
  slosh.n = slosh.n || G.up.slice();
  const kick = [r(), r(), r()];
  slosh.v = add(slosh.v, mul(norm(sub(kick, mul(slosh.n, dot(kick, slosh.n)))), 0.6));
  // the knock slams liquid up against the walls on one side (it runs back as waves)
  waveMask(); nudgeWalls(6);
}

// Push liquid up the walls on one side (mm at the far wall), as a hand or a knock would.
function nudgeWalls(mm) {
  const N = WN, ang = Math.random() * 2 * Math.PI, dx = Math.cos(ang), dy = Math.sin(ang);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = j * N + i;
    if (!wave.mask[c]) continue;
    const h = mm * wave.wide[c] * (dx * ((i + 0.5) / N * 2 - 1) + dy * ((j + 0.5) / N * 2 - 1));
    wave.cur[c] += h; wave.prev[c] += h;
  }
}

// ---------- Render loop ----------
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight, pr = renderer.getPixelRatio();
  if (!w || !h) return;   // loaded in a hidden pane: wait for a size
  if (canvas.width !== Math.round(w * pr) || canvas.height !== Math.round(h * pr)) {
    renderer.setSize(w, h, false);
    devCam.aspect = w / h; devCam.updateProjectionMatrix();
    if (G && !framed) poseDevice();
  }
}

let lastFrame = performance.now(), viewCam = devCam;
function frame() {
  requestAnimationFrame(frame);
  resize();
  const now = performance.now(), dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  stepTilt(now);
  stepLiquid(dt);
  stepLock(dt);
  if (state.animate) shared.uTime.value = (performance.now() - t0) / 1000;
  render();
}

function render() {
  if (state.view === 'eyepiece') {
    const cam = eyeCamera();
    renderer.getDrawingBufferSize(eyeUniforms.uRes.value);
    eyeUniforms.uEye.value.set(...cam.eye); eyeUniforms.uFw.value.set(...cam.fw);
    eyeUniforms.uRight.value.set(...cam.right); eyeUniforms.uUp.value.set(...cam.up);
    eyeUniforms.uTanHalf.value = cam.tanHalf;
    renderer.render(eyeScene, eyeCam);
  } else {
    const cam = viewCam = deviceCamera();
    fill.position.set(-1.2, 0.6, 1).applyQuaternion(cam.quaternion);   // from the camera's upper left
    windowUniforms.uCamLocal.value.copy(device.worldToLocal(cam.position.clone()));
    renderer.render(devScene, cam);
  }
}

// ---------- CPU trace for statistics (mirrors the shader) ----------
function traceCPU(ro, rd) {
  for (let b = 0; b < 96; b++) {
    let tMin = 1e9, hit = -1;
    for (let k = 0; k < 5; k++) {
      if (k === 3 && G.sphere) continue;
      const dn = dot(G.N[k], rd);
      if (dn < -1e-9) {
        const t = (G.C[k] - dot(G.N[k], ro)) / dn;
        if (t > 1e-7 && t < tMin) { tMin = t; hit = k; }
      }
    }
    if (G.sphere) {
      const bb = dot(ro, rd), cc = dot(ro, ro) - G.sphereR ** 2, disc = bb * bb - cc;
      if (disc > 0) { const t = -bb - Math.sqrt(disc); if (t > 1e-7 && t < tMin) { tMin = t; hit = 3; } }
    }
    if (hit < 0) return { b, hit: -1 };
    const p = add(ro, mul(rd, tMin));
    if (hit < 3) {
      const S = G.slot;
      if (S && S.planes[hit].on) {
        const d = S.sphere ? len(p) - S.r : dot(S.planes[hit].n, p) - S.planes[hit].c;
        if (Math.abs(d) < S.hw) return { b, hit: 5 };
      }
      const n = G.N[hit]; rd = sub(rd, mul(n, 2 * dot(rd, n))); ro = p; continue;
    }
    return { b, hit, p };
  }
  return { b: 96, hit: -1 };
}

function scheduleStats() { clearTimeout(statsTimer); statsTimer = setTimeout(updateStats, 150); }
function updateStats() {
  if (!G || state.view !== 'eyepiece') return;
  const cam = eyeCamera(), n = 90, aspect = stage.clientWidth / Math.max(1, stage.clientHeight);
  let max = 0, sum = 0, rear = 0, front = 0, slot = 0, lost = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n * 2 - 1) * aspect, y = (j + 0.5) / n * 2 - 1;
    const rd = norm(add(add(cam.fw, mul(cam.right, x * cam.tanHalf)), mul(cam.up, y * cam.tanHalf)));
    const r = traceCPU(cam.eye, rd);
    if (r.hit < 0) { lost++; continue; }
    max = Math.max(max, r.b); sum += r.b;
    if (r.hit === 3) rear++; else if (r.hit === 5) slot++; else front++;
  }
  const tot = n * n, ok = tot - lost;
  document.getElementById('stats').innerHTML = `
    <tr><td>Max reflections (limit ${G.fam.planes})</td><td class="${max > G.fam.planes ? 'bad' : 'good'}">${max}</td></tr>
    <tr><td>Mean reflections</td><td>${(sum / Math.max(1, ok)).toFixed(1)}</td></tr>
    <tr><td>Rays ending at object</td><td>${(100 * rear / tot).toFixed(1)}%</td></tr>
    <tr><td>Rays ending at eyepiece end</td><td>${(100 * front / tot).toFixed(1)}%</td></tr>
    ${G.slot ? `<tr><td>Rays ending at a slot</td><td>${(100 * slot / tot).toFixed(1)}%</td></tr>` : ''}
    <tr><td>Rays unresolved (&gt;96)</td><td class="${lost ? 'bad' : ''}">${lost}</td></tr>`;
}

function updateTables() {
  const deg = r => (r / D).toFixed(2) + '°';
  const a = G.angles, ex = G.exact;
  const sum = a.a + a.b + a.g, exSum = ex.a + ex.b + ex.g;
  const cls = (v, t) => Math.abs(v - t) < 0.05 ? 'good' : 'bad';
  const want = [90, 60, 180 / G.fam.n];
  const tri = cutTriangle();
  document.getElementById('angles').innerHTML = `
    <tr><th></th><th>current</th><th>exact</th></tr>
    <tr><td>Panel 10 apex</td><td class="${cls(a.a / D, ex.a / D)}">${deg(a.a)}</td><td>${deg(ex.a)}</td></tr>
    <tr><td>Panel 30 apex</td><td class="${cls(a.b / D, ex.b / D)}">${deg(a.b)}</td><td>${deg(ex.b)}</td></tr>
    <tr><td>Panel 20 apex</td><td class="${cls(a.g / D, ex.g / D)}">${deg(a.g)}</td><td>${deg(ex.g)}</td></tr>
    <tr><td>Sum</td><td class="${cls(sum / D, exSum / D)}">${deg(sum)}</td><td>${deg(exSum)}</td></tr>
    <tr><td>Joint on 2-fold edge</td><td class="${cls(G.dihedral[0], want[0])}">${G.dihedral[0].toFixed(2)}°</td><td>${want[0].toFixed(0)}°</td></tr>
    <tr><td>Joint on 3-fold edge</td><td class="${cls(G.dihedral[1], want[1])}">${G.dihedral[1].toFixed(2)}°</td><td>${want[1].toFixed(0)}°</td></tr>
    <tr><td>Joint on ${G.fam.n}-fold edge</td><td class="${cls(G.dihedral[2], want[2])}">${G.dihedral[2].toFixed(2)}°</td><td>${want[2].toFixed(0)}°</td></tr>
    <tr><td>Rear opening traced</td><td colspan="2">${tri ? tri.angles.map(v => v.toFixed(2) + '°').join(' · ') : 'curved'}</td></tr>`;

  const k = mmPerUnit(), mm = v => (v * k).toFixed(1);
  const rows = [0, 1, 2].map(m => {
    const s = panelShape(m);
    return `<tr><td>Panel ${s.name}</td><td>${mm(s.sides[0])}</td><td>${mm(s.sides[1])}</td><td>${mm(s.front)}</td><td>${mm(s.rear)}${s.arc ? '⌒' : ''}</td></tr>`;
  });
  if (G.liquid) {
    const cap = cutTriangle(G.panelRear);
    rows.push(`<tr><td>End cap sides</td><td colspan="4">${cap.lengths.map(mm).join(' · ')}</td></tr>`);
    rows.push(`<tr><td>Liquid level</td><td colspan="4">${G.rearDist.map(mm).join(' · ')} up each edge</td></tr>`);
  } else if (G.plate && tri) rows.push(`<tr><td>Plate sides</td><td colspan="4">${tri.lengths.map(mm).join(' · ')}</td></tr>`);
  if (G.plate && !tri) rows.push(`<tr><td>Plate</td><td colspan="4">spherical cap, r ${mm(G.sphereR)}</td></tr>`);
  [0, 1, 2].forEach(m => {
    const sp = slotSpec(m);
    if (!sp) return;
    const at = v => isFinite(v) ? mm(v) : '–';
    rows.push(`<tr><td>Slot ${PANEL_NAMES[m]}</td><td>${at(sp.along[0])}</td><td>${at(sp.along[1])}</td><td colspan="2">${G.slot.sphere ? 'arc r ' + mm(G.slot.r) : sp.meet.map(v => v.toFixed(1) + '°').join(' / ')}</td></tr>`);
  });
  document.getElementById('dims').innerHTML = `<tr><th>mm</th><th>side</th><th>side</th><th>front</th><th>rear</th></tr>` + rows.join('');

  const prev = toSVG(unfoldedPrims(100, 4.5), {
    pad: 6, dotR: 2.2,
    styles: {
      CUT: 'stroke="#ee1b4e" stroke-width="1.4"', REF: 'stroke="#55535a" stroke-width="1" stroke-dasharray="3 3"',
      PLATE: 'stroke="#8be0a4" stroke-width="1.4" stroke-dasharray="4 3"', TEXT: 'fill="#e4e2dd"', DOT: 'fill="#ee1b4e"',
      SLOT: 'stroke="#ffb02e" stroke-width="1.2"',
    },
  });
  const layout = document.getElementById('layout');
  layout.setAttribute('viewBox', prev.svg.match(/viewBox="([^"]+)"/)[1]);
  layout.innerHTML = prev.svg.replace(/^<svg[^>]*>|<\/svg>$/g, '');
}

// ---------- Controls ----------
const $ = id => document.getElementById(id);
const HINTS = {
  eyepiece: 'Drag: look around · Shift/right-drag: move eye in eyepiece · Wheel: zoom',
  device: 'Drag: orbit · Right-drag: pan · Wheel: zoom',
  locked: 'View locked to the eyepiece · Drag: shift your eye · Wheel: closer or further',
};
function showHint() {
  $('hint').textContent = HINTS[state.view === 'device' && lock.on ? 'locked' : state.view] + (state.build === 'liquid' ? ' · Click the liquid: ripple' : '');
}
function setView(v) {
  state.view = v;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  stage.classList.toggle('device', v === 'device');
  const locked = v === 'device' && lock.on;
  controls.enabled = v === 'device' && !locked;
  $('lock').classList.toggle('on', locked);
  $('lock').setAttribute('aria-pressed', locked);
  $('lock').title = locked ? 'Unlock: go back to free orbit' : 'Lock the view looking into the kaleidoscope, so it turns with the device';
  $('eyeOnly').hidden = v === 'device';
  $('statsBox').hidden = v === 'device';
  showHint();
  if (v === 'eyepiece') scheduleStats();
}

function syncControls() {
  const fam = FAMILIES[state.family];
  document.querySelectorAll('#famSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === state.family));
  document.querySelectorAll('#buildSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === state.build));
  document.querySelectorAll('#geomSeg button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === state.geom);
    b.disabled = state.family !== 'icosa' && (b.dataset.v === 'patent' || b.dataset.v === 'lines');
  });
  $('customBox').hidden = state.geom !== 'custom';
  $('frontCorner').innerHTML = fam.corner.map((n, m) => `<option value="${m}" ${m === state.frontCorner ? 'selected' : ''}>${n} dome</option>`).join('');
  $('slotShape').innerHTML = [['off', 'Off'], ...fam.corner.map((n, m) => ['c' + m, `${n} cage`]),
    ['solid', 'Cage matching the solid'], ['sphere', 'Wire sphere (arc slots)']]
    .map(([v, t]) => `<option value="${v}" ${v === state.slot ? 'selected' : ''}>${t}</option>`).join('');
  $('slotBox').hidden = state.slot === 'off';
  $('slotDepth').value = state.slotDepth;
  $('slotDepthV').textContent = state.slotDepth.toFixed(2);
  if (G && G.slot) {
    const want = [0, 1, 2].filter(k => G.slot.planes[k].on), got = want.filter(k => slotCurves(k));
    const names = ks => ks.map(k => PANEL_NAMES[k]).join(', ');
    $('slotNote').textContent = !got.length
      ? 'The slot misses the panels at this size. Move it between the rear cut and the front.'
      : `Slot across panel${got.length > 1 ? 's' : ''} ${names(got)}.` +
        (got.length < want.length ? ` Panel${want.length - got.length > 1 ? 's' : ''} ${names(want.filter(k => !got.includes(k)))} miss${want.length - got.length > 1 ? '' : 'es'} it at this size, so the cage is incomplete.` : ' Its reflections draw the cage.');
  }
  const liq = state.build === 'liquid';
  showHint();
  $('rearRow').hidden = liq;
  $('liquidBox').hidden = !liq;
  $('depthLab').textContent = liq ? 'Fill' : 'Depth';
  $('rock').innerHTML = [['off', 'Off (drag the dot)'], ...[[2, 1], [2, 0], [1, 0]].map(([a, b]) => [`${a}${b}`, `${fam.corner[a]} ↔ ${fam.corner[b]}`]), ['all', 'Round all three']]
    .map(([v, t]) => `<option value="${v}" ${v === state.rock ? 'selected' : ''}>${t}</option>`).join('');
  $('rearSurface').value = state.rearSurface;
  $('depth').value = state.depth;
  $('depthV').textContent = state.depth.toFixed(2);
  $('buildNote').textContent = {
    plate: 'Long mirror stock with a removable object plate inside. The plate\'s tilt is the cut, so one mirror set makes every shape in the family.',
    liquid: 'Sealed tip with coloured liquid. The surface stays level, so tilting the device changes the shape. Fill sets the amount of liquid.',
    cut: 'Each panel is cut to the shape (as in the patent), with an object wheel behind the rear opening.',
  }[state.build];
  $('buildSeg').title = $('buildNote').textContent;   // the note is hidden on short screens
}

document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => setView(b.dataset.v));
document.querySelectorAll('.fold').forEach(b => b.onclick = () => {
  const min = b.parentElement.classList.toggle('min');
  b.setAttribute('aria-expanded', String(!min));
  b.title = `${min ? 'Show' : 'Minimize'} ${b.dataset.side} panel`;
  b.setAttribute('aria-label', b.title);
});
$('lock').onclick = () => {
  lock.on = !(lock.on && state.view === 'device');   // from the eyepiece it opens the device, locked
  if (lock.on) Object.assign(lock, { yaw: 0, pitch: 0, zoom: 1 });
  setView('device');
};
document.querySelectorAll('#rtabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#rtabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('#right .pane').forEach(p => p.classList.toggle('on', p.id === 'p-' + b.dataset.p));
  if (b.dataset.p === 'chk') scheduleStats();
});
document.querySelectorAll('#famSeg button').forEach(b => b.onclick = () => {
  stopRock(); tween = null;
  const fam = FAMILIES[b.dataset.v];
  const w = [0, 1, 2].map(i => i === fam.start ? 1 : 0);
  const geom = (b.dataset.v !== 'icosa' && (state.geom === 'patent' || state.geom === 'lines')) || state.geom === 'custom' ? 'exact' : state.geom;
  tryUpdate({ family: b.dataset.v, cutW: w, frontCorner: fam.start, geom, custom: null });
});
document.querySelectorAll('#buildSeg button').forEach(b => b.onclick = () => {
  stopRock(); tween = null;
  const patch = { build: b.dataset.v };
  if (b.dataset.v === 'liquid') {
    patch.rearSurface = 'flat';
    patch.depth = 0.32;   // every core shape in every family fits at this fill
    if (state.cutW.some(x => x < 0)) patch.cutW = [0, 1, 2].map(i => i === FAMILIES[state.family].start ? 1 : 0);
  }
  framed = false;   // the builds differ a lot in size and pose
  if (!tryUpdate(patch)) syncControls();
});
$('rock').onchange = e => {
  state.rock = e.target.value;
  if (state.rock === 'off') { tween = null; updateTables(); return; }
  tiltTo(CORNER(rockPath()[0]));   // glide to the start, then rock
  rockT0 = tween.t0 + tween.dur;
};
$('liquidType').onchange = e => { state.liquid = e.target.value; };
$('shake').onclick = () => shakeLiquid();
$('liquidCol').oninput = e => { hexVec(e.target.value, shared.uLiquidCol.value); };
document.querySelectorAll('#geomSeg button').forEach(btn => btn.onclick = () => {
  if (btn.disabled) return;
  const patch = { geom: btn.dataset.v };
  if (btn.dataset.v === 'custom' && state.geom !== 'custom') {
    patch.custom = { ...anglesFor(state) };
    $('cA').value = (patch.custom.a / D).toFixed(3);
    $('cB').value = (patch.custom.b / D).toFixed(3);
    $('cG').value = (patch.custom.g / D).toFixed(3);
  }
  tryUpdate(patch);
});
['cA', 'cB', 'cG'].forEach((id, i) => $(id).oninput = e => {
  const custom = { ...state.custom, [['a', 'b', 'g'][i]]: parseFloat(e.target.value) * D };
  if (!tryUpdate({ custom })) state.custom = custom;
});
$('frontCorner').onchange = e => { if (!tryUpdate({ frontCorner: +e.target.value })) syncControls(); };
$('rearSurface').onchange = e => { if (!tryUpdate({ rearSurface: e.target.value })) syncControls(); };
$('depth').oninput = e => { if (!tryUpdate({ depth: +e.target.value })) syncControls(); };
$('slotShape').onchange = e => { if (!tryUpdate({ slot: e.target.value })) syncControls(); };
$('slotDepth').oninput = e => { if (!tryUpdate({ slotDepth: +e.target.value })) syncControls(); };
$('slotMM').oninput = e => { const v = parseFloat(e.target.value); if (v > 0) tryUpdate({ slotMM: v }); };
$('slotDome').onchange = e => { shared.uSlotDome.value = +e.target.value; };
$('slotCol').oninput = e => { hexVec(e.target.value, shared.uSlotCol.value); MAT.slot.color.set(e.target.value); };
$('front').onchange = e => { shared.uFront.value = +e.target.value; };
$('object').onchange = e => {
  shared.uObject.value = +e.target.value;
  $('file').hidden = shared.uObject.value !== 2;
  $('edgeBox').hidden = shared.uObject.value !== 3;
  if (shared.uObject.value === 2 && shared.uImg.value === whiteTex) $('file').click();
};
$('file').onchange = e => {
  const f = e.target.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const tex = new THREE.Texture(img);
    tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
    tex.needsUpdate = true;
    if (shared.uImg.value !== whiteTex) shared.uImg.value.dispose();
    shared.uImg.value = tex;
    shared.uImgAspect.value = img.width / img.height;
    URL.revokeObjectURL(img.src);
  };
  img.src = URL.createObjectURL(f);
};
$('edgeCol').oninput = e => { hexVec(e.target.value, shared.uEdgeCol.value); };
$('edgeW').oninput = e => { shared.uEdgeW.value = +e.target.value; $('edgeWV').textContent = (+e.target.value * 1000).toFixed(0); };
$('edgeWV').textContent = '12';
$('edgeCrease').onchange = e => { state.edgeCrease = e.target.checked; updateShared(); };
$('animate').onchange = e => { state.animate = e.target.checked; };
$('seams').onchange = e => { shared.uSeams.value = e.target.checked ? 1 : 0; };
const syncVals = () => { $('reflV').textContent = shared.uRefl.value.toFixed(3); $('fovV').textContent = state.fov + '°'; };
$('refl').oninput = e => { shared.uRefl.value = +e.target.value; syncVals(); };
$('fov').oninput = e => { state.fov = +e.target.value; syncVals(); scheduleStats(); };
$('viewMode').onchange = e => { shared.uView.value = +e.target.value; };
$('reset').onclick = () => {
  if (state.view === 'device' && lock.on) { Object.assign(lock, { yaw: 0, pitch: 0, zoom: 1 }); return; }
  if (state.view === 'device') { framed = false; poseDevice(); return; }
  Object.assign(state, { yaw: 0, pitch: 0, eyeU: 0, eyeV: 0, fov: 75 });
  $('fov').value = 75; syncVals(); scheduleStats();
};
$('finish').onchange = e => {
  state.finish = e.target.value;
  const o = device.getObjectByName('outer'); if (o) o.material = MAT[state.finish];
};
$('panelMM').oninput = e => { const v = parseFloat(e.target.value); if (v > 0) tryUpdate({ panelMM: v }); };   // slot width is in mm
$('thickMM').oninput = e => { const v = parseFloat(e.target.value); if (v > 0) { state.thickMM = v; buildDevice(); } };
$('spin').onchange = e => { controls.autoRotate = e.target.checked; };
$('dlSvg').onclick = () => download(fileBase() + '.svg', toSVG(templatePrims(), {
  mm: true, pad: 10, dotR: 0.8,
  styles: {
    CUT: 'stroke="#ff0000" stroke-width="0.1"', REF: 'stroke="#999999" stroke-width="0.1" stroke-dasharray="2 2"',
    PLATE: 'stroke="#00a050" stroke-width="0.1" stroke-dasharray="3 2"', SLOT: 'stroke="#0060ff" stroke-width="0.1"', TEXT: 'fill="#000000" font-family="Helvetica, Arial, sans-serif"', DOT: 'fill="#ff0000"',
  },
}).svg, 'image/svg+xml');
$('dlDxf').onclick = () => download(fileBase() + '.dxf', toDXF(templatePrims()), 'application/dxf');

// Eyepiece look / eye-move dragging
let drag = null;
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => {
  if (state.view !== 'eyepiece' && !lock.on) return;
  drag = { x: e.clientX, y: e.clientY, move: e.shiftKey || e.button === 2 };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (state.view === 'device') {
    const k = LOCK_FOV * D / canvas.clientHeight, lim = x => Math.max(-0.6, Math.min(0.6, x));
    lock.yaw = lim(lock.yaw + dx * k); lock.pitch = lim(lock.pitch - dy * k);
    return;
  }
  if (drag.move) {
    const k = G.frontB.s / canvas.clientHeight;
    const prev = [state.eyeU, state.eyeV];
    state.eyeU -= dx * k; state.eyeV += dy * k;
    if (!insideMirrors(eyePos())) [state.eyeU, state.eyeV] = prev;
  } else {
    const k = state.fov * D / canvas.clientHeight;
    state.yaw += dx * k; state.pitch = Math.max(-1.4, Math.min(1.4, state.pitch - dy * k));
  }
  scheduleStats();
});
canvas.addEventListener('pointerup', () => { drag = null; });
canvas.addEventListener('wheel', e => {
  if (state.view !== 'eyepiece' && !lock.on) return;
  e.preventDefault();
  if (state.view === 'device') { lock.zoom = Math.max(0.1, Math.min(2.5, lock.zoom * Math.exp(e.deltaY * 0.001))); return; }
  state.fov = Math.round(Math.max(20, Math.min(120, state.fov * Math.exp(e.deltaY * 0.001))));
  $('fov').value = state.fov; syncVals(); scheduleStats();
}, { passive: false });
// A click (not a drag) on the liquid ripples it
let tap = null;
canvas.addEventListener('pointerdown', e => {
  tap = e.isPrimary && e.button === 0 && !e.shiftKey ? { x: e.clientX, y: e.clientY, t: e.timeStamp } : null;
});
canvas.addEventListener('pointerup', e => {
  if (!tap || !e.isPrimary) return;
  const click = Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 5 && e.timeStamp - tap.t < 500;
  tap = null;
  const p = click && liquidAt(e.clientX, e.clientY);
  if (p) pokeLiquid(p);
});
window.addEventListener('resize', scheduleStats);

window.kaleidio = { THREE, state, device, devCam, controls, tryUpdate, templatePrims, toSVG, toDXF, geometry: () => G, slosh, wave, shakeLiquid, liquidAt, pokeLiquid, nudge: mm => { waveMask(); nudgeWalls(mm); },
  advance: sec => { for (let t = 0; t < sec; t += 1 / 60) { stepLiquid(1 / 60); stepLock(1 / 60); } render(); }, lock, lockPose, deviceCamera };   // console access

syncVals();
setView('device');
resize();
tryUpdate({});
frame();
