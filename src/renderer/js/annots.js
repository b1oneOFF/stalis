// Annotations : modèle, géométrie, rendu SVG.
// Toutes les coordonnées sont en « points vue » : page affichée (avec rotation), échelle 1, origine en haut à gauche.
import { getStroke } from 'perfect-freehand';
import { measureSvg, labelGeom, measureValue } from './measure.js';

let idSeq = 0;
export const uid = (p = 'a') => `${p}${Date.now().toString(36)}${(idSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const FONTS = {
  sans: { css: 'Arial, Helvetica, sans-serif', pdf: 'Helvetica', pdfBold: 'Helvetica-Bold', label: 'Sans' },
  serif: { css: '"Times New Roman", Times, serif', pdf: 'Times-Roman', pdfBold: 'Times-Bold', label: 'Serif' },
  mono: { css: '"Courier New", Courier, monospace', pdf: 'Courier', pdfBold: 'Courier-Bold', label: 'Mono' },
};
export const TEXT_PAD = 4;
export const LINE_H = 1.22;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f = (n) => (Math.round(n * 100) / 100).toString();

// ---------- tracé à main levée
export function inkOptions(a) {
  const hl = !!a.highlighter;
  return {
    size: a.width,
    thinning: hl || !a.pressure ? 0 : 0.62,
    smoothing: 0.55,
    streamline: hl ? 0.55 : 0.42,
    simulatePressure: !!a.sim && !!a.pressure,
    easing: (t) => t,
    start: { cap: true, taper: 0 },
    end: { cap: true, taper: 0 },
    last: true,
  };
}
export function inkOutline(points, a) {
  if (!points.length) return [];
  const pts = points.map((p) => [p[0], p[1], p[2] ?? 0.5]);
  return getStroke(pts, inkOptions(a));
}
// outline -> chemin lissé (quadratiques par points milieux)
export function outlineToPath(pts) {
  const len = pts.length;
  if (len < 4) {
    if (!len) return '';
    return `M${pts.map((p) => `${f(p[0])},${f(p[1])}`).join('L')}Z`;
  }
  let a = pts[0], b = pts[1];
  const c = pts[2];
  let d = `M${f(a[0])},${f(a[1])} Q${f(b[0])},${f(b[1])} ${f((b[0] + c[0]) / 2)},${f((b[1] + c[1]) / 2)} T`;
  for (let i = 2; i < len - 1; i++) {
    a = pts[i]; b = pts[i + 1];
    d += `${f((a[0] + b[0]) / 2)},${f((a[1] + b[1]) / 2)} `;
  }
  return d + 'Z';
}

// ---------- mesure et retour à la ligne du texte (Arial ≡ Helvetica en métriques)
const mctx = document.createElement('canvas').getContext('2d');
export function measureFn(a) {
  const fam = FONTS[a.font || 'sans'].css;
  mctx.font = `${a.bold ? 'bold ' : ''}${a.italic ? 'italic ' : ''}100px ${fam}`;
  return (s) => (mctx.measureText(s).width / 100) * a.size;
}
export function wrapText(text, maxW, measure) {
  const out = [];
  for (const para of String(text).split('\n')) {
    if (para === '') { out.push(''); continue; }
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (line && measure(test.trimEnd()) > maxW) {
        out.push(line.trimEnd());
        line = w.trimStart();
        // mot plus long que la ligne : on coupe
        while (line && measure(line) > maxW && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && measure(line.slice(0, k)) > maxW) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      } else line = test;
    }
    out.push(line.trimEnd());
  }
  return out;
}
export function textLayout(a, measure = measureFn(a)) {
  const inner = Math.max(4, a.w - TEXT_PAD * 2);
  const lines = wrapText(a.text || '', inner, measure);
  const lh = a.size * LINE_H;
  const h = Math.max(a.h || 0, lines.length * lh + TEXT_PAD * 2);
  return { lines, lh, h, inner, measure };
}

export const textBaseline = (a, L, i) => a.y + TEXT_PAD + i * L.lh + (L.lh - a.size) / 2 + a.size * 0.8;

// ---------- boîtes englobantes
export function bbox(a) {
  switch (a.type) {
    case 'ink': {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of a.points) { if (p[0] < x0) x0 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[0] > x1) x1 = p[0]; if (p[1] > y1) y1 = p[1]; }
      const r = a.width / 2;
      return { x: x0 - r, y: y0 - r, w: x1 - x0 + 2 * r, h: y1 - y0 + 2 * r };
    }
    case 'highlight': {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y, w, h] of a.rects) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h); }
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    case 'line': case 'arrow': {
      const r = a.width * (a.type === 'arrow' ? 3 : 1) + 2;
      const x0 = Math.min(a.x1, a.x2), y0 = Math.min(a.y1, a.y2);
      return { x: x0 - r, y: y0 - r, w: Math.abs(a.x2 - a.x1) + 2 * r, h: Math.abs(a.y2 - a.y1) + 2 * r };
    }
    case 'polygon': {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of a.points) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
      const r = a.width / 2;
      return { x: x0 - r, y: y0 - r, w: x1 - x0 + 2 * r, h: y1 - y0 + 2 * r };
    }
    case 'measure': {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of a.points) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
      if (a.points.length >= 2) { const L = labelGeom(a); const r = Math.max(L.w, L.h) / 2; x0 = Math.min(x0, L.cx - r); y0 = Math.min(y0, L.cy - r); x1 = Math.max(x1, L.cx + r); y1 = Math.max(y1, L.cy + r); }
      const r = (a.width || 1.5) + 6;
      return { x: x0 - r, y: y0 - r, w: x1 - x0 + 2 * r, h: y1 - y0 + 2 * r };
    }
    case 'note': return { x: a.x, y: a.y, w: 22, h: 22 };
    case 'text': return { x: a.x, y: a.y, w: a.w, h: textLayout(a).h };
    default: return { x: a.x, y: a.y, w: a.w, h: a.h };
  }
}

// ---------- déplacement / redimensionnement (retournent un nouvel objet)
export function translated(a, dx, dy) {
  const b = { ...a };
  switch (a.type) {
    case 'ink': b.points = a.points.map((p) => [p[0] + dx, p[1] + dy, p[2]]); break;
    case 'highlight': b.rects = a.rects.map(([x, y, w, h]) => [x + dx, y + dy, w, h]); break;
    case 'line': case 'arrow': b.x1 += dx; b.y1 += dy; b.x2 += dx; b.y2 += dy; break;
    case 'polygon': case 'measure': b.points = a.points.map((p) => [p[0] + dx, p[1] + dy]); break;
    default: b.x += dx; b.y += dy;
  }
  return b;
}
// from : bbox d'origine, to : nouvelle bbox
export function resized(a, from, to) {
  const sx = from.w ? to.w / from.w : 1, sy = from.h ? to.h / from.h : 1;
  const mx = (x) => to.x + (x - from.x) * sx;
  const my = (y) => to.y + (y - from.y) * sy;
  const b = { ...a };
  switch (a.type) {
    case 'ink': b.points = a.points.map((p) => [mx(p[0]), my(p[1]), p[2]]); break;
    case 'highlight': b.rects = a.rects.map(([x, y, w, h]) => [mx(x), my(y), w * sx, h * sy]); break;
    case 'line': case 'arrow': b.x1 = mx(a.x1); b.y1 = my(a.y1); b.x2 = mx(a.x2); b.y2 = my(a.y2); break;
    case 'polygon': case 'measure': b.points = a.points.map((p) => [mx(p[0]), my(p[1])]); break;
    case 'note': b.x = to.x; b.y = to.y; break;
    case 'text': b.x = to.x; b.y = to.y; b.w = Math.max(20, to.w); b.h = Math.max(10, to.h); break;
    case 'sign': b.x = to.x; b.y = to.y; b.w = Math.max(4, to.w); b.h = Math.max(4, to.h); b.width = a.width * Math.sqrt(Math.abs(sx * sy)); break;
    default: b.x = to.x; b.y = to.y; b.w = Math.max(2, to.w); b.h = Math.max(2, to.h);
  }
  return b;
}

// ---------- détection de clic
function distSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
export function hitTest(a, x, y, tol = 4) {
  const bb = bbox(a);
  if (x < bb.x - tol || y < bb.y - tol || x > bb.x + bb.w + tol || y > bb.y + bb.h + tol) return false;
  switch (a.type) {
    case 'ink': {
      const r = a.width / 2 + tol;
      const p = a.points;
      if (p.length === 1) return Math.hypot(x - p[0][0], y - p[0][1]) <= r;
      for (let i = 1; i < p.length; i++) if (distSeg(x, y, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]) <= r) return true;
      return false;
    }
    case 'highlight':
      return a.rects.some(([rx, ry, w, h]) => x >= rx - tol && x <= rx + w + tol && y >= ry - tol && y <= ry + h + tol);
    case 'line': case 'arrow':
      return distSeg(x, y, a.x1, a.y1, a.x2, a.y2) <= a.width / 2 + tol + 2;
    case 'rect': {
      if (a.fill) return true;
      const r = a.width / 2 + tol;
      const inOuter = x >= a.x - r && x <= a.x + a.w + r && y >= a.y - r && y <= a.y + a.h + r;
      const inInner = x > a.x + r && x < a.x + a.w - r && y > a.y + r && y < a.y + a.h - r;
      return inOuter && !inInner;
    }
    case 'ellipse': {
      const cx = a.x + a.w / 2, cy = a.y + a.h / 2, rx = a.w / 2, ry = a.h / 2;
      if (rx < 1 || ry < 1) return true;
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
      if (a.fill) return d <= 1 + tol / Math.min(rx, ry);
      return Math.abs(d - 1) * Math.min(rx, ry) <= a.width / 2 + tol + 1;
    }
    case 'polygon': {
      const p = a.points;
      const n = p.length;
      for (let i = 0; i < n - (a.closed ? 0 : 1); i++) {
        const q = p[(i + 1) % n];
        if (distSeg(x, y, p[i][0], p[i][1], q[0], q[1]) <= a.width / 2 + tol) return true;
      }
      if (a.fill && a.closed) {
        let inside = false;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
        }
        return inside;
      }
      return false;
    }
    case 'measure': {
      const p = a.points, n = p.length, closed = a.kind === 'area';
      for (let i = 0; i < n - (closed ? 0 : 1); i++) { const q = p[(i + 1) % n]; if (distSeg(x, y, p[i][0], p[i][1], q[0], q[1]) <= (a.width || 1.5) / 2 + tol + 1) return true; }
      if (n >= 2) {
        const L = labelGeom(a), c = Math.cos(-L.angle), s2 = Math.sin(-L.angle);
        const u = (x - L.cx) * c - (y - L.cy) * s2, v = (x - L.cx) * s2 + (y - L.cy) * c;
        if (Math.abs(u) <= L.w / 2 + tol && Math.abs(v) <= L.h / 2 + tol) return true;
      }
      if (closed && n > 2) {
        let inside = false;
        for (let i = 0, j = n - 1; i < n; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
        return inside;
      }
      return false;
    }
    default: return true; // boîtes pleines : texte, image, note, tampon, signature
  }
}
export function intersectsRect(a, r) {
  const b = bbox(a);
  return b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;
}

// ---------- formes des tampons
export function markPath(kind, x, y, w, h) {
  if (kind === 'check') return `M${f(x + w * 0.08)},${f(y + h * 0.55)} L${f(x + w * 0.38)},${f(y + h * 0.88)} L${f(x + w * 0.94)},${f(y + h * 0.12)}`;
  if (kind === 'cross') return `M${f(x + w * 0.12)},${f(y + h * 0.12)} L${f(x + w * 0.88)},${f(y + h * 0.88)} M${f(x + w * 0.88)},${f(y + h * 0.12)} L${f(x + w * 0.12)},${f(y + h * 0.88)}`;
  return '';
}
export function arrowHead(a) {
  const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
  const L = Math.max(8, a.width * 3.6 + 4), W = L * 0.55;
  const bx = a.x2 - Math.cos(ang) * L, by = a.y2 - Math.sin(ang) * L;
  const nx = -Math.sin(ang) * W, ny = Math.cos(ang) * W;
  return { tip: [a.x2, a.y2], left: [bx + nx, by + ny], right: [bx - nx, by - ny], base: [bx, by] };
}
export function signStrokes(a) {
  return a.strokes.map((s) => s.map((p) => [a.x + p[0] * a.w, a.y + p[1] * a.h, p[2]]));
}

// ---------- rendu SVG
export function annotSvg(a, opts = {}) {
  const id = `data-id="${a.id}"`;
  const op = a.opacity ?? 1;
  switch (a.type) {
    case 'ink': {
      const d = outlineToPath(inkOutline(a.points, a));
      return `<path ${id} d="${d}" fill="${a.color}" fill-opacity="${op}"/>`;
    }
    case 'highlight':
      if (a.mode === 'underline' || a.mode === 'strike') {
        return `<g ${id} fill="${a.color}" fill-opacity="${op}"><g fill-opacity="0">${a.rects.map(([x, y, w, h]) => `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}"/>`).join('')}</g>${markupLines(a).map(([x, y, w, t]) => `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(t)}"/>`).join('')}</g>`;
      }
      return `<g ${id} fill="${a.color}" fill-opacity="${op}">${a.rects.map(([x, y, w, h]) => `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="1.5"/>`).join('')}</g>`;
    case 'rect': case 'ellipse': {
      const fill = a.fill ? `fill="${a.fill}" fill-opacity="${a.fillOpacity ?? 1}"` : 'fill="none"';
      const stroke = a.width > 0 ? `stroke="${a.color}" stroke-opacity="${op}" stroke-width="${a.width}"${a.dash ? ` stroke-dasharray="${a.width * 3} ${a.width * 2}"` : ''}` : '';
      if (a.type === 'rect') return `<rect ${id} x="${f(a.x)}" y="${f(a.y)}" width="${f(a.w)}" height="${f(a.h)}" rx="${a.radius || 0}" ${fill} ${stroke} stroke-linejoin="round"/>`;
      return `<ellipse ${id} cx="${f(a.x + a.w / 2)}" cy="${f(a.y + a.h / 2)}" rx="${f(Math.abs(a.w / 2))}" ry="${f(Math.abs(a.h / 2))}" ${fill} ${stroke}/>`;
    }
    case 'line': case 'arrow': {
      const dash = a.dash ? ` stroke-dasharray="${a.width * 3} ${a.width * 2}"` : '';
      if (a.type === 'line') return `<line ${id} x1="${f(a.x1)}" y1="${f(a.y1)}" x2="${f(a.x2)}" y2="${f(a.y2)}" stroke="${a.color}" stroke-opacity="${op}" stroke-width="${a.width}" stroke-linecap="round"${dash}/>`;
      const h = arrowHead(a);
      return `<g ${id} stroke="${a.color}" stroke-opacity="${op}" fill="${a.color}" fill-opacity="${op}" stroke-linecap="round" stroke-linejoin="round"><line x1="${f(a.x1)}" y1="${f(a.y1)}" x2="${f(h.base[0])}" y2="${f(h.base[1])}" stroke-width="${a.width}"${dash}/><path d="M${f(h.tip[0])},${f(h.tip[1])} L${f(h.left[0])},${f(h.left[1])} L${f(h.right[0])},${f(h.right[1])}Z" stroke-width="${Math.max(1, a.width * 0.6)}"/></g>`;
    }
    case 'polygon': {
      const pts = a.points.map((p) => `${f(p[0])},${f(p[1])}`).join(' ');
      const fill = a.fill && a.closed ? `fill="${a.fill}" fill-opacity="${a.fillOpacity ?? 1}"` : 'fill="none"';
      const tag = a.closed ? 'polygon' : 'polyline';
      return `<${tag} ${id} points="${pts}" ${fill} stroke="${a.color}" stroke-opacity="${op}" stroke-width="${a.width}" stroke-linejoin="round" stroke-linecap="round"${a.dash ? ` stroke-dasharray="${a.width * 3} ${a.width * 2}"` : ''}/>`;
    }
    case 'text': {
      const L = textLayout(a);
      let s = `<g ${id}>`;
      if (a.bg) s += `<rect x="${f(a.x)}" y="${f(a.y)}" width="${f(a.w)}" height="${f(L.h)}" fill="${a.bg}"/>`;
      if (a.border) s += `<rect x="${f(a.x + 1)}" y="${f(a.y + 1)}" width="${f(a.w - 2)}" height="${f(L.h - 2)}" fill="none" stroke="${a.color}" stroke-width="2" rx="4"/>`;
      if (!opts.hideText) {
        const fam = FONTS[a.font || 'sans'].css.replace(/"/g, "'");
        s += `<g fill="${a.color}" font-family="${fam}" font-size="${a.size}"${a.bold ? ' font-weight="bold"' : ''}${a.italic ? ' font-style="italic"' : ''} style="white-space:pre">`;
        L.lines.forEach((line, i) => {
          const bl = textBaseline(a, L, i);
          let x = a.x + TEXT_PAD;
          let anchor = '';
          if (a.align === 'center') { x = a.x + a.w / 2; anchor = ' text-anchor="middle"'; }
          else if (a.align === 'right') { x = a.x + a.w - TEXT_PAD; anchor = ' text-anchor="end"'; }
          s += `<text x="${f(x)}" y="${f(bl)}"${anchor}>${esc(line)}</text>`;
        });
        s += '</g>';
      }
      if (!a.text && !opts.hideText && !a.bg) s += `<rect x="${f(a.x)}" y="${f(a.y)}" width="${f(a.w)}" height="${f(L.h)}" fill="none" stroke="#7c8cff" stroke-dasharray="3 3" stroke-width="0.8"/>`;
      return s + '</g>';
    }
    case 'note':
      return `<g ${id} class="note-icon" transform="translate(${f(a.x)},${f(a.y)})"><path d="M3,2 h16 a2,2 0 0 1 2,2 v11 a2,2 0 0 1 -2,2 h-9 l-5,4 v-4 h-2 a2,2 0 0 1 -2,-2 v-11 a2,2 0 0 1 2,-2z" fill="${a.color}" stroke="rgba(0,0,0,.45)" stroke-width="0.8"/><path d="M6,7 h10 M6,10.5 h10 M6,14 h6" stroke="rgba(0,0,0,.55)" stroke-width="1.2" stroke-linecap="round"/></g>`;
    case 'mark': {
      if (a.kind === 'dot') return `<circle ${id} cx="${f(a.x + a.w / 2)}" cy="${f(a.y + a.h / 2)}" r="${f(Math.min(a.w, a.h) / 2.6)}" fill="${a.color}"/>`;
      return `<g ${id}><rect x="${f(a.x)}" y="${f(a.y)}" width="${f(a.w)}" height="${f(a.h)}" fill="transparent"/><path d="${markPath(a.kind, a.x, a.y, a.w, a.h)}" fill="none" stroke="${a.color}" stroke-width="${f(a.width)}" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    }
    case 'sign': {
      const paths = signStrokes(a).map((s) => `<path d="${outlineToPath(inkOutline(s, { width: a.width, pressure: true }))}"/>`).join('');
      return `<g ${id} fill="${a.color}"><rect x="${f(a.x)}" y="${f(a.y)}" width="${f(a.w)}" height="${f(a.h)}" fill="transparent"/>${paths}</g>`;
    }
    case 'measure':
      return measureSvg(a, id);
    case 'image':
      return `<image ${id} href="${a.src}" x="${f(a.x)}" y="${f(a.y)}" width="${f(a.w)}" height="${f(a.h)}" preserveAspectRatio="none"/>`;
  }
  return '';
}
// traits de soulignement / barré : [x, y, largeur, épaisseur]
export function markupLines(a) {
  return a.rects.map(([x, y, w, h]) => {
    const t = Math.max(0.8, h * 0.075);
    return a.mode === 'strike' ? [x, y + h * 0.52 - t / 2, w, t] : [x, y + h * 0.9 - t, w, t];
  });
}
export const isHighlightLayer = (a) => (a.type === 'highlight' && !a.mode) || (a.type === 'highlight' && a.mode === 'highlight') || (a.type === 'ink' && a.highlighter);

export function describe(a) {
  const n = {
    ink: a.highlighter ? 'Surligneur' : 'Trait', highlight: a.mode === 'underline' ? 'Soulignement' : a.mode === 'strike' ? 'Texte barré' : 'Surlignage', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Ligne', arrow: 'Flèche',
    measure: a.kind === 'area' ? 'Surface' : a.kind === 'path' ? 'Longueur' : 'Distance', polygon: 'Polygone', text: a.bg ? 'Texte remplacé' : 'Texte', note: 'Note', mark: 'Coche', sign: 'Signature', image: 'Image',
  }[a.type] || a.type;
  const t = a.type === 'measure' ? measureValue(a).main : a.type === 'text' || a.type === 'note' ? (a.text || '').trim().slice(0, 60) : '';
  return { name: n, text: t };
}
