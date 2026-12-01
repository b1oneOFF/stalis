// Mesures à l'échelle : géométrie, échelles, libellés, rendu SVG et contenu PDF.
// Aucune dépendance vers annots.js (évite les imports circulaires).

export const PT_MM = 25.4 / 72; // 1 point PDF en millimètres
export const UNITS = { mm: { per: 1, label: 'mm' }, cm: { per: 10, label: 'cm' }, m: { per: 1000, label: 'm' }, in: { per: 25.4, label: 'po' }, ft: { per: 304.8, label: 'pi' } };
export const DEFAULT_SCALE = { k: PT_MM, unit: 'mm', label: '1:1' };

// échelle « 1:N » exprimée dans une unité
export function ratioScale(N, unit) {
  return { k: (PT_MM * N) / UNITS[unit].per, unit, label: `1:${N}` };
}
// échelle à partir d'une longueur tracée (en points) correspondant à une longueur réelle
export function calibratedScale(lenPt, real, unit) {
  return { k: real / lenPt, unit, label: 'Étalonnée' };
}
export function scaleText(s) {
  s = s || DEFAULT_SCALE;
  return s.label === 'Étalonnée' ? `Étalonnée (${UNITS[s.unit].label})` : `${s.label} · ${UNITS[s.unit].label}`;
}

const nf = (v) => {
  const a = Math.abs(v);
  const d = a >= 1000 ? 0 : a >= 100 ? 1 : 2;
  return v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }).replace(/[  ]/g, ' ');
};
export function polyLength(pts, closed = false) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (closed && pts.length > 2) L += Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]);
  return L;
}
export function polyArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
}
function centroid(pts) {
  let A = 0, cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    const c = x0 * y1 - x1 * y0;
    A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
  }
  if (Math.abs(A) < 1e-6) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  return [cx / (3 * A), cy / (3 * A)];
}
export function measureValue(a) {
  const s = a.scale || DEFAULT_SCALE;
  const u = UNITS[s.unit].label;
  if (a.kind === 'area') {
    const area = polyArea(a.points) * s.k * s.k;
    return { main: `${nf(area)} ${u}²`, sub: `périmètre ${nf(polyLength(a.points, true) * s.k)} ${u}` };
  }
  return { main: `${nf(polyLength(a.points) * s.k)} ${u}` };
}

// position et orientation du libellé
const mctx = document.createElement('canvas').getContext('2d');
export function labelGeom(a) {
  const fs = a.fontSize || 10;
  mctx.font = `bold ${fs * 10}px Arial`;
  const v = measureValue(a);
  const w = mctx.measureText(v.main).width / 10 + fs * 0.9;
  const h = fs * 1.5;
  const P = a.points;
  if (a.kind === 'area' && P.length > 2) {
    const [cx, cy] = centroid(P);
    return { cx, cy, angle: 0, w, h, text: v.main };
  }
  // distance / longueur : au milieu du plus long segment, parallèle au trait, au-dessus
  let best = 0, bl = -1;
  for (let i = 1; i < P.length; i++) { const l = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); if (l > bl) { bl = l; best = i; } }
  const [x0, y0] = P[Math.max(0, best - 1)], [x1, y1] = P[best] || P[0];
  let ang = Math.atan2(y1 - y0, x1 - x0);
  if (ang > Math.PI / 2) ang -= Math.PI; else if (ang <= -Math.PI / 2) ang += Math.PI;
  const off = h / 2 + (a.width || 1.5) + 1;
  const nx = Math.sin(ang), ny = -Math.cos(ang);
  return { cx: (x0 + x1) / 2 + nx * off, cy: (y0 + y1) / 2 + ny * off, angle: ang, w, h, text: v.main };
}
// petites barres aux extrémités d'une distance
export function endTicks(a) {
  const P = a.points;
  if (a.kind !== 'distance' || P.length < 2) return [];
  const L = 5 + (a.width || 1.5) * 1.5;
  const [x0, y0] = P[0], [x1, y1] = P[P.length - 1];
  const ang = Math.atan2(y1 - y0, x1 - x0);
  const nx = -Math.sin(ang) * L, ny = Math.cos(ang) * L;
  return [[x0 - nx, y0 - ny, x0 + nx, y0 + ny], [x1 - nx, y1 - ny, x1 + nx, y1 + ny]];
}

const f = (n) => (Math.round(n * 100) / 100).toString();
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
export function measureSvg(a, idAttr = '') {
  const P = a.points;
  const op = a.opacity ?? 1;
  const pts = P.map((p) => `${f(p[0])},${f(p[1])}`).join(' ');
  let s = `<g ${idAttr} class="measure">`;
  if (a.kind === 'area') s += `<polygon points="${pts}" fill="${a.color}" fill-opacity="0.13" stroke="${a.color}" stroke-opacity="${op}" stroke-width="${a.width}" stroke-linejoin="round"/>`;
  else s += `<polyline points="${pts}" fill="none" stroke="${a.color}" stroke-opacity="${op}" stroke-width="${a.width}" stroke-linejoin="round" stroke-linecap="round"/>`;
  for (const [x0, y0, x1, y1] of endTicks(a)) s += `<line x1="${f(x0)}" y1="${f(y0)}" x2="${f(x1)}" y2="${f(y1)}" stroke="${a.color}" stroke-width="${a.width}" stroke-linecap="round"/>`;
  if (a.kind !== 'distance') for (const p of P) s += `<circle cx="${f(p[0])}" cy="${f(p[1])}" r="${f(Math.max(1.6, a.width * 1.1))}" fill="${a.color}"/>`;
  if (P.length >= 2) {
    const L = labelGeom(a);
    const fs = a.fontSize || 10;
    s += `<g transform="translate(${f(L.cx)},${f(L.cy)}) rotate(${f((L.angle * 180) / Math.PI)})">
      <rect x="${f(-L.w / 2)}" y="${f(-L.h / 2)}" width="${f(L.w)}" height="${f(L.h)}" rx="${f(L.h / 2)}" fill="#ffffff" fill-opacity="0.92" stroke="${a.color}" stroke-width="0.8"/>
      <text x="0" y="${f(fs * 0.36)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="bold" font-size="${fs}" fill="${a.color}">${esc(L.text)}</text></g>`;
  }
  return s + '</g>';
}
