// Reconnaissance de formes dessinées à main levée (trait maintenu immobile -> forme parfaite)

function distSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  let idx = 0, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distSeg(pts[i], pts[0], pts[pts.length - 1]);
    if (d > max) { max = d; idx = i; }
  }
  if (max > eps) {
    const l = rdp(pts.slice(0, idx + 1), eps);
    const r = rdp(pts.slice(idx), eps);
    return l.slice(0, -1).concat(r);
  }
  return [pts[0], pts[pts.length - 1]];
}
function hull(pts) {
  const p = pts.map((q) => [q[0], q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
const area = (poly) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
};

export function recognize(points) {
  if (points.length < 4) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, len = 0;
  points.forEach((p, i) => {
    x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    if (i) len += Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]);
  });
  const w = x1 - x0, h = y1 - y0, diag = Math.hypot(w, h);
  if (diag < 10) return null;
  const s = points[0], e = points[points.length - 1];
  const se = Math.hypot(e[0] - s[0], e[1] - s[1]);

  // ligne droite
  let maxDev = 0;
  for (const p of points) maxDev = Math.max(maxDev, distSeg(p, s, e));
  if (se > diag * 0.8 && maxDev < Math.max(5, se * 0.07)) {
    let [ax, ay, bx, by] = [s[0], s[1], e[0], e[1]];
    // alignement horizontal / vertical / 45°
    const ang = Math.atan2(by - ay, bx - ax);
    const snap = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
    if (Math.abs(ang - snap) < 0.07) {
      const L = Math.hypot(bx - ax, by - ay);
      bx = ax + Math.cos(snap) * L; by = ay + Math.sin(snap) * L;
    }
    return { type: 'line', x1: ax, y1: ay, x2: bx, y2: by };
  }

  const closed = se < Math.max(18, diag * 0.32) && len > diag * 1.6;
  if (closed) {
    const H = hull(points);
    const A = area(H);
    const fill = A / (w * h || 1);
    const cx = x0 + w / 2, cy = y0 + h / 2, rx = w / 2, ry = h / 2;
    let err = 0;
    for (const p of points) err += Math.abs(Math.hypot((p[0] - cx) / rx, (p[1] - cy) / ry) - 1);
    err /= points.length;

    // triangle : 3 sommets de l'enveloppe qui maximisent l'aire
    const simp = rdp(H.concat([H[0]]), diag * 0.06).slice(0, -1);
    if (fill > 0.3 && fill < 0.66 && simp.length >= 3 && simp.length <= 4) {
      let best = null, bestA = 0;
      for (let i = 0; i < H.length; i++) for (let j = i + 1; j < H.length; j++) for (let k = j + 1; k < H.length; k++) {
        const a = area([H[i], H[j], H[k]]);
        if (a > bestA) { bestA = a; best = [H[i], H[j], H[k]]; }
      }
      if (best && bestA / A > 0.86) return { type: 'polygon', points: best, closed: true };
    }
    if (err < 0.16 && fill > 0.65 && fill < 0.9) {
      let W = w, Hh = h;
      if (Math.abs(w / h - 1) < 0.16) { const m = (w + h) / 2; W = m; Hh = m; }
      return { type: 'ellipse', x: cx - W / 2, y: cy - Hh / 2, w: W, h: Hh };
    }
    if (fill >= 0.8) return { type: 'rect', x: x0, y: y0, w, h };
    if (simp.length >= 4 && simp.length <= 6) return { type: 'polygon', points: simp, closed: true };
    if (err < 0.22) return { type: 'ellipse', x: x0, y: y0, w, h };
    return null;
  }

  // ligne brisée ouverte (2 à 4 segments)
  const simp = rdp(points, Math.max(6, diag * 0.06));
  if (simp.length >= 3 && simp.length <= 5) return { type: 'polygon', points: simp.map((p) => [p[0], p[1]]), closed: false };
  return null;
}
