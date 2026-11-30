// Flat drawings as primitives (line, arc, text, dot) in y-up mm, written out as SVG or DXF.

import { D } from './geometry.js';

export const fmt = v => (Math.round(v * 10) / 10).toFixed(1);

export function bounds(prims) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const ext = (x, y) => { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); };
  prims.forEach(p => {
    if (p.t === 'line') { ext(...p.a); ext(...p.b); }
    else if (p.t === 'arc') {
      for (let s = 0; s <= 8; s++) { const a = (p.a0 + (p.a1 - p.a0) * s / 8) * D; ext(p.c[0] + p.r * Math.cos(a), p.c[1] + p.r * Math.sin(a)); }
    } else if (p.t === 'text') { ext(p.p[0] - p.s.length * p.h * 0.3, p.p[1] - p.h); ext(p.p[0] + p.s.length * p.h * 0.3, p.p[1] + p.h); }
    else if (p.t === 'dot') ext(...p.c);
  });
  return b;
}
export const shift = (prims, dx, dy) => prims.map(p => {
  const m = q => [q[0] + dx, q[1] + dy];
  if (p.t === 'line') return { ...p, a: m(p.a), b: m(p.b) };
  if (p.t === 'arc' || p.t === 'dot') return { ...p, c: m(p.c) };
  return { ...p, p: m(p.p) };
});

// Prims use y-up (DXF convention); SVG flips y.
export function toSVG(prims, { mm = false, styles, pad = 10, dotR = 1 }) {
  const b = bounds(prims), w = b[2] - b[0] + 2 * pad, h = b[3] - b[1] + 2 * pad;
  const X = x => (x - b[0] + pad).toFixed(3), Y = y => (b[3] - y + pad).toFixed(3);
  const out = prims.map(p => {
    const st = styles[p.layer] || styles.CUT;
    if (p.t === 'line') return `<line x1="${X(p.a[0])}" y1="${Y(p.a[1])}" x2="${X(p.b[0])}" y2="${Y(p.b[1])}" ${st}/>`;
    if (p.t === 'arc') {
      const a0 = p.a0 * D, a1 = p.a1 * D;
      const s = [p.c[0] + p.r * Math.cos(a0), p.c[1] + p.r * Math.sin(a0)], e = [p.c[0] + p.r * Math.cos(a1), p.c[1] + p.r * Math.sin(a1)];
      return `<path d="M${X(s[0])} ${Y(s[1])} A${p.r.toFixed(3)} ${p.r.toFixed(3)} 0 ${Math.abs(p.a1 - p.a0) > 180 ? 1 : 0} 0 ${X(e[0])} ${Y(e[1])}" fill="none" ${st}/>`;
    }
    if (p.t === 'dot') return `<circle cx="${X(p.c[0])}" cy="${Y(p.c[1])}" r="${dotR.toFixed(2)}" ${styles.DOT || ''}/>`;
    return `<text x="${X(p.p[0])}" y="${Y(p.p[1] - p.h * 0.35)}" font-size="${p.h.toFixed(2)}" text-anchor="middle" ${styles.TEXT}>${p.s.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`;
  });
  const size = mm ? `width="${w.toFixed(2)}mm" height="${h.toFixed(2)}mm"` : '';
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">${out.join('')}</svg>`, w, h };
}

export function toDXF(prims) {
  const L = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const n = v => v.toFixed(4);
  prims.forEach(p => {
    if (p.t === 'line') L.push('0', 'LINE', '8', p.layer, '10', n(p.a[0]), '20', n(p.a[1]), '11', n(p.b[0]), '21', n(p.b[1]));
    else if (p.t === 'arc') L.push('0', 'ARC', '8', p.layer, '10', n(p.c[0]), '20', n(p.c[1]), '40', n(p.r), '50', n(p.a0), '51', n(p.a1));
    else if (p.t === 'text') L.push('0', 'TEXT', '8', p.layer, '10', n(p.p[0]), '20', n(p.p[1] - p.h / 2), '40', n(p.h), '1', p.s.replace(/°/g, '%%d'),
      '72', '1', '11', n(p.p[0]), '21', n(p.p[1] - p.h / 2));
  });
  L.push('0', 'ENDSEC', '0', 'EOF');
  return L.join('\n');
}
