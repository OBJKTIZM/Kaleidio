// Mirror geometry: vectors, the three mirror families, and the chamber they make. No DOM, no rendering.

// ---------- Vector helpers ----------
export const D = Math.PI / 180;
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const norm = a => mul(a, 1 / len(a));
export const lerp = (a, b, s) => add(mul(a, 1 - s), mul(b, s));
export const angle2 = (p, at, q) => {   // inside angle at `at` (2D), degrees
  const u = [p[0] - at[0], p[1] - at[1]], v = [q[0] - at[0], q[1] - at[1]];
  return Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v))))) / D;
};

// ---------- Families ----------
// Mirror edges: E1 = 2-fold, E2 = 3-fold, E3 = n-fold. Mirrors meet at 90° on E1, 60° on E2, 180°/n on E3.
// Panels: 10 spans E1–E2, 30 spans E2–E3, 20 spans E3–E1 (patent numbering).
export const FAMILIES = {
  tetra: {
    n: 3, label: 'Tetrahedral', order: 24, planes: 6, folds: [2, 3, 3],
    corner: ['Cube', 'Tetrahedron', 'Tetrahedron (turned)'],
    arc: { '01': 'Triakis tetrahedron', '12': 'Deltoidal dodecahedron', '02': 'Triakis tetrahedron (turned)' },
    inside: 'Hexakis tetrahedron', start: 1,
  },
  octa: {
    n: 4, label: 'Octahedral', order: 48, planes: 9, folds: [2, 3, 4],
    corner: ['Rhombic dodecahedron', 'Octahedron', 'Cube'],
    arc: { '01': 'Triakis octahedron', '12': 'Deltoidal icositetrahedron', '02': 'Tetrakis hexahedron' },
    inside: 'Disdyakis dodecahedron', start: 2,
  },
  icosa: {
    n: 5, label: 'Icosahedral', order: 120, planes: 15, folds: [2, 3, 5],
    corner: ['Rhombic triacontahedron', 'Icosahedron', 'Dodecahedron'],
    arc: { '01': 'Triakis icosahedron', '12': 'Deltoidal hexecontahedron', '02': 'Pentakis dodecahedron' },
    inside: 'Disdyakis triacontahedron', start: 2,
  },
};
export const PANEL_NAMES = ['10', '30', '20'];
const PAIRS = [[0, 1, 2], [1, 2, 0], [2, 0, 1]];

// Sides of the (2,3,n) spherical triangle = panel apex angles.
function exactAngles(n) {
  const B = Math.PI / 3, C = Math.PI / n;
  return {
    a: Math.acos(Math.cos(C) / Math.sin(B)),
    b: Math.acos(Math.cos(B) * Math.cos(C) / (Math.sin(B) * Math.sin(C))),
    g: Math.acos(Math.cos(B) / Math.sin(C)),
  };
}
const PATENT = { a: 21.0 * D, b: 37.75 * D, g: 32.0 * D };

// ---------- Hand-traced patent layout (Fig. 8, icosahedral), in drawing points; only its angles are used ----------
const RAW = {
  apex: [490.72, 404.45], seamTop: [192.53, 121.43], j18: [83.21, 235.46],
  j26: [154.12, 493.87], seamBot: [212.56, 705.46],
};
const LINES = (() => {
  const A = RAW.apex;
  const unit = p => { const dx = p[0] - A[0], dy = p[1] - A[1], L = Math.hypot(dx, dy); return [dx / L, dy / L]; };
  const ang = (u, v) => Math.acos(u[0] * v[0] + u[1] * v[1]);
  const uT = unit(RAW.seamTop), u18 = unit(RAW.j18), u26 = unit(RAW.j26), uB = unit(RAW.seamBot);
  return { a: ang(uT, u18), b: ang(u18, u26), g: ang(u26, uB) };
})();

// Fold three apex angles into a trihedral corner with apex at the origin.
function fold(a, b, g) {
  const e1 = [0, 0, 1];
  const e2 = [Math.sin(a), 0, Math.cos(a)];
  const x = (Math.cos(b) - Math.cos(g) * Math.cos(a)) / Math.sin(a), z = Math.cos(g);
  const e3 = [x, Math.sqrt(Math.max(0, 1 - x * x - z * z)), z];
  return [e1, e2, e3];
}

function checkAngles({ a, b, g }) {
  if (![a, b, g].every(v => v > 0.5 * D && v < 89 * D)) return 'Each apex angle must be between 0.5° and 89°.';
  if (a >= b + g || b >= a + g || g >= a + b) return 'Each angle must be smaller than the other two combined, or the panels cannot close.';
  return '';
}

// ---------- Chamber ----------
export const STOCK = 0.12;   // object-plate build: rear end of the mirror stock (axial depth; front = 1)

export function anglesFor(s) {
  if (s.geom === 'custom' && s.custom) return s.custom;
  if (s.family === 'icosa' && s.geom === 'patent') return PATENT;
  if (s.family === 'icosa' && s.geom === 'lines') return LINES;
  return exactAngles(FAMILIES[s.family].n);
}

export function computeGeometry(s) {
  const fam = FAMILIES[s.family];
  const ang = anglesFor(s);
  const aErr = checkAngles(ang);
  if (aErr) return { err: aErr, kind: 'angles' };
  const E = fold(ang.a, ang.b, ang.g);
  const axis = norm(add(add(E[0], E[1]), E[2]));
  const mirrors = PAIRS.map(([i, j, k]) => {
    const n = norm(cross(E[i], E[j]));
    return dot(n, E[k]) < 0 ? mul(n, -1) : n;
  });

  // Front cut: perpendicular to the chosen corner edge, crossing the axis at depth 1
  const nf = E[s.frontCorner], df = dot(axis, nf);
  const frontDist = E.map(e => df / dot(e, nf));
  const F = E.map((e, i) => mul(e, frontDist[i]));

  // Rear cut: plane with normal from the pad weights, or a sphere around the apex.
  // Liquid build: the level surface of a fixed volume in the sealed tip; the pad sets which way is up.
  const liquid = s.build === 'liquid';
  const sphere = s.rearSurface === 'sphere' && !liquid;
  let nr = axis, dr = s.depth, up = null;
  if (liquid) {
    if (s.cutW.some(x => x < -1e-9)) return { err: 'Tilted that far the liquid runs out of the tip. Keep the point inside the triangle.', kind: 'cut' };
    up = norm(E.reduce((acc, e, i) => add(acc, mul(e, s.cutW[i])), [0, 0, 0]));
    nr = s.liquidN || up;
    if (E.some(e => dot(nr, e) < 0.02)) return { err: 'The liquid sloshed out of the tip.', kind: 'cut' };
    // Volume of the tip below dot(n, p) = d is d³·|det E| / (6·Π dot(n, Ei)); hold it at the volume for "up" = axis, level = depth.
    const prod = n => E.reduce((acc, e) => acc * dot(n, e), 1);
    dr = s.depth * Math.cbrt(prod(nr) / prod(axis));
  } else if (!sphere) {
    const raw = E.reduce((acc, e, i) => add(acc, mul(e, s.cutW[i])), [0, 0, 0]);
    if (len(raw) < 1e-3 || E.some(e => dot(e, norm(raw)) < 0.03)) return { err: 'That cut would miss a mirror edge.', kind: 'cut' };
    nr = norm(raw);
    dr = s.depth * dot(axis, nr);
  }
  const rearDist = sphere ? E.map(() => s.depth) : E.map(e => dr / dot(e, nr));
  const stockDist = E.map(e => STOCK / dot(e, axis));
  const plate = s.build === 'plate' || liquid;   // liquid also uses long stock, sealed at its end
  if (rearDist.some((r, i) => r > 0.95 * frontDist[i])) return { err: liquid ? 'At this tilt the liquid would reach the front opening. Use less liquid.' : 'The cut would reach the front opening. Lower the depth or tilt less.', kind: 'cut' };
  if (plate && rearDist.some((r, i) => r < 1.15 * stockDist[i])) return { err: liquid ? 'At this tilt the liquid would uncover the sealed end. Use more liquid.' : 'The plate would hit the end of the mirror stock. Raise the depth.', kind: 'cut' };

  const rearPts = E.map((e, i) => mul(e, rearDist[i]));
  const panelRearDist = plate ? stockDist : rearDist;
  const panelRear = E.map((e, i) => mul(e, panelRearDist[i]));
  const rp = { n: nr, d: dr };
  const fp = { n: nf, d: df };

  // Panel slots (the patent's second object image). A slot is the cage solid's edge line on each mirror
  // that creases it: the cage plane dot(n, p) = d meets mirror k in the line dot(n̂k, p) = ck.
  const mmK = s.panelMM / Math.max(...frontDist.map((f, i) => f - panelRearDist[i]));
  let slot = null;
  if (s.slot !== 'off') {
    const sph = s.slot === 'sphere';
    const w = s.slot === 'solid' ? s.cutW : [0, 1, 2].map(i => 'c' + i === s.slot ? 1 : 0);
    const n = sph ? null : norm(E.reduce((acc, e, i) => add(acc, mul(e, w[i])), [0, 0, 0]));
    const d = sph ? s.slotDepth : s.slotDepth * dot(axis, n);
    const planes = mirrors.map(m => {
      if (sph) return { on: 1, n: [0, 0, 0], c: 0 };
      // n lying in mirror k means the cage's faces cross it flat: no edge there, so no slot
      if (Math.abs(dot(n, m)) < 1e-4) return { on: 0, n: [0, 0, 0], c: 0 };
      const np = sub(n, mul(m, dot(n, m))), L = len(np);
      return { on: 1, n: mul(np, 1 / L), c: d / L };
    });
    slot = { sphere: sph, r: d, n, planes, hw: s.slotMM / 2 / mmK };
  }

  const basis = (n, center, pts) => {
    const u = norm(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    return { o: center, u, v: cross(n, u), s: Math.max(...pts.map(p => len(sub(p, center)))) };
  };

  return {
    fam, angles: ang, exact: exactAngles(fam.n), E, axis, mirrors, pairs: PAIRS,
    F, frontDist, rearPts, rearDist, panelRear, panelRearDist, stockDist,
    sphere, sphereR: s.depth, plate, liquid, up, rp, fp, mmK, slot,
    rearB: basis(nr, mul(axis, dr / dot(axis, nr)), rearPts),
    frontB: basis(nf, mul(add(add(F[0], F[1]), F[2]), 1 / 3), F),
    // planes as (inward normal, c): inside means dot(N,p) >= c
    N: [...mirrors, nr, mul(nf, -1)],
    C: [0, 0, 0, dr, -df],
    dihedral: [
      180 - Math.acos(dot(mirrors[0], mirrors[2])) / D,
      180 - Math.acos(dot(mirrors[0], mirrors[1])) / D,
      180 - Math.acos(dot(mirrors[1], mirrors[2])) / D,
    ],
  };
}
